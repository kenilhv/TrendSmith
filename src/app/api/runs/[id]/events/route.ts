import { getRun } from "@/lib/runner";
import { replayEvents, subscribe } from "@/lib/events";
import type { AgentEvent } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

/**
 * The refresh-proof stream: NDJSON replay of every persisted event, then a
 * live tail until the run finishes. Reconnecting mid-run loses nothing —
 * the replay rebuilds the whole timeline before the tail takes over.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const run = getRun(id);
  if (!run) return Response.json({ error: "Run not found" }, { status: 404 });

  const encoder = new TextEncoder();
  const isTerminal = (e: AgentEvent) =>
    e.type === "done" || e.type === "error" || e.type === "cancelled";

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let unsubscribe = () => {};
      const timers: { heartbeat?: ReturnType<typeof setInterval> } = {};

      const close = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        if (timers.heartbeat) clearInterval(timers.heartbeat);
        try {
          controller.close();
        } catch {
          /* already closed by the client */
        }
      };
      const write = (e: AgentEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
        } catch {
          close();
        }
      };

      // Subscribe BEFORE replaying so no event slips between the two.
      // Replayed ids aren't tracked; instead buffer live events during replay.
      const buffer: AgentEvent[] = [];
      let replaying = true;
      unsubscribe = subscribe(id, (e) => {
        if (replaying) buffer.push(e);
        else {
          write(e);
          if (isTerminal(e)) close();
        }
      });

      const past = replayEvents(id);
      for (const e of past) write(e);
      replaying = false;

      // Deduplicate: anything that arrived live during replay was also just
      // persisted, so it's already in `past` if the insert beat the read.
      const replayed = new Set(past.map((e) => JSON.stringify(e)));
      for (const e of buffer) {
        if (!replayed.has(JSON.stringify(e))) {
          write(e);
          if (isTerminal(e)) close();
        }
      }

      // Run already finished (or died with the process) → nothing to tail.
      const current = getRun(id);
      if (
        past.some(isTerminal) ||
        current?.status === "done" ||
        current?.status === "error" ||
        current?.status === "cancelled"
      ) {
        // A run interrupted by a restart has no terminal event in the log;
        // synthesize one so the client stops waiting.
        if (!past.some(isTerminal) && current?.status === "error") {
          write({ type: "error", message: current.error || "run interrupted" });
        }
        close();
        return;
      }

      // Keep proxies from timing the stream out; blank lines are skipped by
      // the NDJSON reader on the client.
      timers.heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode("\n"));
        } catch {
          close();
        }
      }, 15_000);

      req.signal.addEventListener("abort", close);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
