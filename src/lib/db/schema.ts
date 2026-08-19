import {
  sqliteTable,
  text,
  integer,
} from "drizzle-orm/sqlite-core";

// ───────────────────────────────────────────────────────────────────────────
// Durable core schema. A run is the unit of work; its full timeline lives in
// run_events (event sourcing), its media in assets (ingested to disk so GMI's
// temp URLs can expire without breaking anything), and every model call in
// gmi_calls (the cost/latency trace).
// ───────────────────────────────────────────────────────────────────────────

export const runs = sqliteTable("runs", {
  id: text("id").primaryKey(),
  // Anonymous per-browser owner (cookie uuid). Lists and mutations are scoped
  // to the owner; reading by direct run id stays open — the id is unguessable,
  // which is what makes run URLs shareable links.
  owner: text("owner"),
  brief: text("brief").notNull(),
  status: text("status", {
    enum: ["queued", "running", "done", "error", "cancelled"],
  }).notNull(),
  options: text("options"), // JSON RunOptions (details + enabled extras)
  kit: text("kit"), // JSON LaunchKit, set when the run completes
  error: text("error"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const runEvents = sqliteTable("run_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  runId: text("run_id").notNull(),
  payload: text("payload").notNull(), // JSON AgentEvent
  createdAt: integer("created_at").notNull(),
});

export const assets = sqliteTable("assets", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull(),
  kind: text("kind", {
    enum: ["hero", "logo", "voice", "music", "video", "upload"],
  }).notNull(),
  version: integer("version").notNull(),
  provider: text("provider").notNull(),
  mime: text("mime").notNull(),
  bytes: integer("bytes").notNull(),
  sourceUrl: text("source_url"),
  filename: text("filename").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const gmiCalls = sqliteTable("gmi_calls", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  runId: text("run_id"),
  kind: text("kind").notNull(), // llm | image | tts | music
  model: text("model").notNull(),
  ok: integer("ok").notNull(), // 1 | 0
  latencyMs: integer("latency_ms").notNull(),
  error: text("error"),
  createdAt: integer("created_at").notNull(),
});

export type RunRow = typeof runs.$inferSelect;
export type AssetRow = typeof assets.$inferSelect;
