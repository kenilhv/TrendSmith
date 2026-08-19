import { EventEmitter } from "node:events";
import { db, raw, schema } from "./db";
import type { AgentEvent } from "./types";

// ───────────────────────────────────────────────────────────────────────────
// Event log. Every AgentEvent is appended to run_events (durable replay) and
// broadcast on an in-process emitter (live tail). The stream endpoint =
// replay(runId) + subscribe(runId), which is what makes the UI refresh-proof.
// ───────────────────────────────────────────────────────────────────────────

const g = globalThis as unknown as { __runEmitter?: EventEmitter };

function emitter(): EventEmitter {
  if (!g.__runEmitter) {
    g.__runEmitter = new EventEmitter();
    g.__runEmitter.setMaxListeners(200);
  }
  return g.__runEmitter;
}

export function appendEvent(runId: string, event: AgentEvent): void {
  db()
    .insert(schema.runEvents)
    .values({ runId, payload: JSON.stringify(event), createdAt: Date.now() })
    .run();
  emitter().emit(runId, event);
}

/** All persisted events for a run, in append order. */
export function replayEvents(runId: string): AgentEvent[] {
  const rows = raw()
    .prepare(
      "SELECT payload FROM run_events WHERE run_id = ? ORDER BY id ASC"
    )
    .all(runId) as { payload: string }[];
  return rows.map((r) => JSON.parse(r.payload) as AgentEvent);
}

export function subscribe(
  runId: string,
  listener: (e: AgentEvent) => void
): () => void {
  emitter().on(runId, listener);
  return () => emitter().off(runId, listener);
}
