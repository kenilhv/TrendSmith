import { getRun, reviseAsset, type ReviseTarget } from "@/lib/runner";
import { canMutate } from "@/lib/owner";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const TARGETS: ReviseTarget[] = ["copy", "image", "logo", "voice", "music"];
const MAX_NOTE = 500;

/** Regenerate ONE asset of a finished run, guided by the user's note. */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const run = getRun(id);
  if (!run) return Response.json({ error: "Run not found" }, { status: 404 });
  if (!canMutate(req, run.owner)) {
    return Response.json({ error: "Only the campaign's owner can revise it" }, { status: 403 });
  }
  let target = "";
  let note = "";
  try {
    const body = await req.json();
    target = (body?.target ?? "").toString();
    note = (body?.note ?? "").toString().trim();
  } catch {
    /* validated below */
  }
  if (!TARGETS.includes(target as ReviseTarget)) {
    return Response.json({ error: "Invalid revision target" }, { status: 400 });
  }
  if (!note) {
    return Response.json({ error: "Tell the agent what to change" }, { status: 400 });
  }
  if (note.length > MAX_NOTE) {
    return Response.json({ error: `Note too long (max ${MAX_NOTE} chars)` }, { status: 400 });
  }
  try {
    const kit = await reviseAsset(id, target as ReviseTarget, note);
    return Response.json({ kit });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Revision failed";
    const status = /not found/i.test(message) ? 404 : /in progress|finished/i.test(message) ? 409 : 500;
    return Response.json({ error: message }, { status });
  }
}
