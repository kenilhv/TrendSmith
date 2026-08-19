import fs from "node:fs";
import { getAsset } from "@/lib/assets";

export const runtime = "nodejs";

/** Serve an ingested asset from disk. Asset ids are immutable — cache hard. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  // Asset ids are UUIDs we generated; reject anything else defensively.
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return Response.json({ error: "Bad asset id" }, { status: 400 });
  }
  const asset = getAsset(id);
  if (!asset) return Response.json({ error: "Asset not found" }, { status: 404 });

  const body = fs.readFileSync(asset.file);
  return new Response(new Uint8Array(body), {
    headers: {
      "Content-Type": asset.mime,
      "Content-Length": String(asset.bytes),
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
