import { ingestBuffer } from "@/lib/assets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 8 * 1024 * 1024; // 8MB
const ALLOWED = new Set(["image/png", "image/jpeg", "image/webp"]);

/**
 * Product photo upload. Stored through the same asset pipeline as everything
 * else (uploads live under the pseudo-run "uploads"), served forever from
 * /api/assets/[id], and handed to seedream as an inline base64 reference.
 */
export async function POST(req: Request) {
  let file: File | null = null;
  try {
    const form = await req.formData();
    const f = form.get("file");
    if (f instanceof File) file = f;
  } catch {
    /* not multipart — handled below */
  }
  if (!file) {
    return Response.json({ error: "Missing file field" }, { status: 400 });
  }
  const mime = file.type.split(";")[0].trim();
  if (!ALLOWED.has(mime)) {
    return Response.json(
      { error: "Only PNG, JPEG, or WebP images are accepted" },
      { status: 400 }
    );
  }
  if (file.size > MAX_BYTES) {
    return Response.json({ error: "Image too large (max 8MB)" }, { status: 400 });
  }
  const buf = Buffer.from(await file.arrayBuffer());
  const url = ingestBuffer("uploads", "upload", buf, mime, "web");
  return Response.json({ url }, { status: 201 });
}
