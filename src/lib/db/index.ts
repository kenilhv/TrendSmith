import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema";

// ───────────────────────────────────────────────────────────────────────────
// SQLite singleton. DATA_DIR is a mounted volume on AgentBox; defaults to
// ./data locally. Bootstrap DDL is idempotent so the container needs no
// separate migration step — one process, one file, zero ops.
// ───────────────────────────────────────────────────────────────────────────

export const DATA_DIR =
  process.env.DATA_DIR?.trim() || path.join(process.cwd(), "data");
export const ASSETS_DIR = path.join(DATA_DIR, "assets");

const BOOTSTRAP = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  brief TEXT NOT NULL,
  status TEXT NOT NULL,
  options TEXT,
  kit TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_run_events_run ON run_events(run_id, id);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  version INTEGER NOT NULL,
  provider TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  source_url TEXT,
  filename TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assets_run ON assets(run_id, kind, version);
CREATE TABLE IF NOT EXISTS gmi_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT,
  kind TEXT NOT NULL,
  model TEXT NOT NULL,
  ok INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gmi_calls_run ON gmi_calls(run_id);
`;

type Db = BetterSQLite3Database<typeof schema>;

// Bump when adding a migration. The version is checked on every db() reuse,
// not just on open — dev HMR keeps the sqlite handle on globalThis across
// code reloads, so open-time-only migrations would silently never run.
const MIGRATION_VERSION = 3;

// globalThis singleton so Next dev HMR doesn't open a new handle per reload.
const g = globalThis as unknown as {
  __launchDb?: Db;
  __launchSqlite?: Database.Database;
  __launchDbMigration?: number;
  __launchDbRecovered?: boolean;
};

function migrate(sqlite: Database.Database) {
  if (g.__launchDbMigration === MIGRATION_VERSION) return;
  sqlite.exec(BOOTSTRAP);
  // Additive migrations for DBs created before a column existed.
  try {
    sqlite.exec("ALTER TABLE runs ADD COLUMN options TEXT");
  } catch {
    /* column already present */
  }
  try {
    sqlite.exec("ALTER TABLE runs ADD COLUMN owner TEXT");
  } catch {
    /* column already present */
  }
  g.__launchDbMigration = MIGRATION_VERSION;
}

function open(): void {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  const sqlite = new Database(path.join(DATA_DIR, "launch.db"));
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("busy_timeout = 5000");
  g.__launchSqlite = sqlite;
  g.__launchDb = drizzle(sqlite, { schema });
}

export function db(): Db {
  if (!g.__launchDb) {
    open();
    migrate(g.__launchSqlite!);
    recoverInterrupted();
  } else {
    migrate(g.__launchSqlite!);
  }
  return g.__launchDb!;
}

/** Raw better-sqlite3 handle for prepared statements outside drizzle. */
export function raw(): Database.Database {
  db();
  return g.__launchSqlite!;
}

// Runs execute in-process; if the process died mid-run, those rows are stuck
// in queued/running forever. Mark them failed once per process boot so the UI
// tells the truth instead of showing an eternal spinner.
function recoverInterrupted() {
  if (g.__launchDbRecovered) return;
  g.__launchDbRecovered = true;
  g.__launchSqlite!
    .prepare(
      `UPDATE runs SET status='error', error='interrupted by restart', updated_at=?
       WHERE status IN ('queued','running')`
    )
    .run(Date.now());
}

export { schema };
