import { AsyncLocalStorage } from "node:async_hooks";

// ───────────────────────────────────────────────────────────────────────────
// Model-call tracing. gmi.ts reports every call here; the runner binds a runId
// via AsyncLocalStorage and registers a DB sink. Kept import-free of the DB so
// unit tests that touch gmi.ts stay hermetic (no data dir, no sqlite).
// ───────────────────────────────────────────────────────────────────────────

export type GmiCallRecord = {
  runId: string | null;
  kind: "llm" | "image" | "tts" | "music" | "video";
  model: string;
  ok: boolean;
  latencyMs: number;
  error?: string;
};

type Sink = (rec: GmiCallRecord) => void;

const g = globalThis as unknown as {
  __traceAls?: AsyncLocalStorage<{ runId: string }>;
  __traceSink?: Sink;
};

function als(): AsyncLocalStorage<{ runId: string }> {
  if (!g.__traceAls) g.__traceAls = new AsyncLocalStorage();
  return g.__traceAls;
}

export function withRunContext<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  return als().run({ runId }, fn);
}

export function setTraceSink(sink: Sink) {
  g.__traceSink = sink;
}

export function traceCall(rec: Omit<GmiCallRecord, "runId">) {
  const runId = als().getStore()?.runId ?? null;
  try {
    g.__traceSink?.({ ...rec, runId });
  } catch {
    /* tracing must never break inference */
  }
}
