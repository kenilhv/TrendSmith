import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { db, raw, schema, ASSETS_DIR } from "./db";
import type { Provider } from "./types";

// ───────────────────────────────────────────────────────────────────────────
// Asset ingestion. GMI's IE returns temporary storage URLs that expire, so
// every produced asset is downloaded immediately, written under DATA_DIR, and
// served from /api/assets/[id] forever. Data-URI mock assets go through the
// same pipeline so mock and live runs are indistinguishable downstream.
// ───────────────────────────────────────────────────────────────────────────

export type AssetKind = "hero" | "logo" | "voice" | "music" | "video" | "upload";

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

function extFor(mime: string): string {
  return EXT[mime.split(";")[0].trim()] || "bin";
}

async function materialize(
  url: string
): Promise<{ buf: Buffer; mime: string }> {
  if (url.startsWith("data:")) {
    // data:<mime>[;charset][;base64],<content> — parse by first comma so all
    // header variants (";utf8", ";base64") are handled.
    const comma = url.indexOf(",");
    if (comma === -1) throw new Error("Malformed data URI");
    const header = url.slice(5, comma);
    const content = url.slice(comma + 1);
    const mime = header.split(";")[0] || "application/octet-stream";
    const buf = /;base64/i.test(header)
      ? Buffer.from(content, "base64")
      : Buffer.from(decodeURIComponent(content), "utf8");
    return { buf, mime };
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Asset fetch ${res.status}`);
  const mime =
    res.headers.get("content-type")?.split(";")[0].trim() ||
    "application/octet-stream";
  return { buf: Buffer.from(await res.arrayBuffer()), mime };
}

/**
 * Download/decode the asset, persist it, and return the permanent local URL.
 * On any failure the original URL is returned so a run never dies over storage.
 */
export async function ingestAsset(
  runId: string,
  kind: AssetKind,
  url: string,
  provider: Provider
): Promise<string> {
  try {
    // Already one of ours (e.g. an uploaded photo) — nothing to ingest.
    if (url.startsWith("/api/assets/")) return url;
    const { buf, mime } = await materialize(url);
    return ingestBuffer(runId, kind, buf, mime, provider, {
      sourceUrl: url.startsWith("data:") ? null : url,
    });
  } catch {
    return url;
  }
}

/** Store raw bytes (uploads, decoded data URIs) as a permanent asset. */
export function ingestBuffer(
  runId: string,
  kind: AssetKind,
  buf: Buffer,
  mime: string,
  provider: Provider,
  opts: { sourceUrl?: string | null } = {}
): string {
  const id = crypto.randomUUID();
  const filename = `${id}.${extFor(mime)}`;
  fs.writeFileSync(path.join(ASSETS_DIR, filename), buf);

  const prev = raw()
    .prepare(
      "SELECT COALESCE(MAX(version), 0) AS v FROM assets WHERE run_id = ? AND kind = ?"
    )
    .get(runId, kind) as { v: number };

  db()
    .insert(schema.assets)
    .values({
      id,
      runId,
      kind,
      version: prev.v + 1,
      provider,
      mime,
      bytes: buf.length,
      sourceUrl: opts.sourceUrl ?? null,
      filename,
      createdAt: Date.now(),
    })
    .run();
  return `/api/assets/${id}`;
}

/**
 * Local asset URL → base64 data URI. GMI's models fetch reference images by
 * URL, which they can't do for our local /api/assets paths — so uploaded
 * photos travel to seedream inline (verified accepted by the live API).
 */
export function assetDataUri(localUrl: string): string | null {
  const id = localUrl.split("/").pop() ?? "";
  const asset = getAsset(id);
  if (!asset) return null;
  const b64 = fs.readFileSync(asset.file).toString("base64");
  return `data:${asset.mime};base64,${b64}`;
}

export function getAsset(id: string) {
  const row = raw()
    .prepare("SELECT * FROM assets WHERE id = ?")
    .get(id) as
    | { id: string; mime: string; filename: string; bytes: number }
    | undefined;
  if (!row) return null;
  const file = path.join(ASSETS_DIR, row.filename);
  if (!fs.existsSync(file)) return null;
  return { mime: row.mime, file, bytes: row.bytes };
}
