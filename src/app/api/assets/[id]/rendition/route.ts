import fs from "node:fs";
import path from "node:path";
import { getAsset } from "@/lib/assets";
import { ASSETS_DIR } from "@/lib/db";

export const runtime = "nodejs";

// The sizes marketers actually upload: IG feed portrait, story/reel frame,
// grid square, X/OG wide. Cover-cropped with sharp, cached to disk.
const PRESETS: Record<string, { w: number; h: number; label: string }> = {
  portrait: { w: 1080, h: 1350, label: "4:5" },
  story: { w: 1080, h: 1920, label: "9:16" },
  square: { w: 1080, h: 1080, label: "1:1" },
  wide: { w: 1200, h: 675, label: "16:9" },
};

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return Response.json({ error: "Bad asset id" }, { status: 400 });
  }
  const preset = new URL(req.url).searchParams.get("preset") ?? "";
  const spec = PRESETS[preset];
  if (!spec) {
    return Response.json(
      { error: `Unknown preset — use ${Object.keys(PRESETS).join(", ")}` },
      { status: 400 }
    );
  }
  const asset = getAsset(id);
  if (!asset) return Response.json({ error: "Asset not found" }, { status: 404 });
  if (!asset.mime.startsWith("image/")) {
    return Response.json({ error: "Renditions are for images" }, { status: 400 });
  }

  const dir = path.join(ASSETS_DIR, "renditions");
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${id}-${preset}.jpg`);
  if (!fs.existsSync(out)) {
    const sharp = (await import("sharp")).default;
    await sharp(asset.file)
      .resize(spec.w, spec.h, { fit: "cover", position: "attention" })
      .jpeg({ quality: 92 })
      .toFile(out);
  }
  const body = fs.readFileSync(out);
  return new Response(new Uint8Array(body), {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Disposition": `attachment; filename="${preset}-${spec.w}x${spec.h}.jpg"`,
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
