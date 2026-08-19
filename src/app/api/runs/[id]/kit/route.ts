import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getRun } from "@/lib/runner";
import { appendEvent } from "@/lib/events";
import { canMutate } from "@/lib/owner";
import type { LaunchKit, SocialPost } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TEXT_FIELDS = ["headline", "subhead", "body", "cta"] as const;
const MAX_LEN = 2000;

/**
 * Manual copy edits. The user is the final editor — inline changes to the
 * kit's text persist without any model call.
 */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const run = getRun(id);
  if (!run || !run.kit) {
    return Response.json({ error: "Run not found" }, { status: 404 });
  }
  if (!canMutate(req, run.owner)) {
    return Response.json({ error: "Only the campaign's owner can edit it" }, { status: 403 });
  }
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const kit: LaunchKit = run.kit;
  let touched = false;
  for (const f of TEXT_FIELDS) {
    const v = body[f];
    if (typeof v === "string" && v.trim() && v.length <= MAX_LEN) {
      kit[f] = v.trim();
      touched = true;
    }
  }
  // Social edits arrive as { social: [{ platform, text }] } — text only.
  if (Array.isArray(body.social)) {
    for (const edit of body.social as Partial<SocialPost>[]) {
      const post = kit.social.find((p) => p.platform === edit?.platform);
      if (post && typeof edit.text === "string" && edit.text.trim() && edit.text.length <= MAX_LEN) {
        post.text = edit.text.trim();
        touched = true;
      }
    }
  }
  if (!touched) {
    return Response.json({ error: "Nothing to update" }, { status: 400 });
  }

  // Keep the reel narrating the same words.
  if (kit.reelSpec) {
    kit.reelSpec = {
      ...kit.reelSpec,
      headline: kit.headline,
      subhead: kit.subhead,
      cta: kit.cta,
    };
  }

  db()
    .update(schema.runs)
    .set({ kit: JSON.stringify(kit), updatedAt: Date.now() })
    .where(eq(schema.runs.id, id))
    .run();
  appendEvent(id, { type: "log", agent: "copy", message: "Copy edited by hand." });
  return Response.json({ kit });
}
