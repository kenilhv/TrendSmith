import { cancelRun, getRun } from "@/lib/runner";
import { canMutate } from "@/lib/owner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cancel a queued/running run. Takes effect at the next stage boundary. */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const run = getRun(id);
  if (run && !canMutate(req, run.owner)) {
    return Response.json({ error: "Only the campaign's owner can cancel it" }, { status: 403 });
  }
  const ok = cancelRun(id);
  if (!ok) {
    return Response.json(
      { error: "Run not found or already finished" },
      { status: 409 }
    );
  }
  return Response.json({ cancelled: true });
}
