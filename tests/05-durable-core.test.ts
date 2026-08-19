import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Point the durable core at a throwaway dir BEFORE importing any module that
// touches the DB. Runs execute in mock mode (no GMI_API_KEY in tests).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "launch-test-"));
process.env.DATA_DIR = tmp;
delete process.env.GMI_API_KEY;
delete process.env.GMI_MAAS_API_KEY;

const { createRun, getRun, listRuns } = await import("@/lib/runner");
const { replayEvents } = await import("@/lib/events");
const { getAsset } = await import("@/lib/assets");

async function waitForDone(id: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = getRun(id);
    if (run?.status === "done" || run?.status === "error") return run;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("run did not finish in time");
}

describe("durable core (mock mode, end to end)", () => {
  let runId: string;

  beforeAll(async () => {
    // Extras on so every asset kind exercises the ingestion pipeline.
    runId = createRun(
      "A self-chilling water bottle, $39",
      { logo: true, voice: true, music: true },
      "test-owner"
    );
    await waitForDone(runId);
  });

  it("persists the run with a complete kit", () => {
    const run = getRun(runId);
    expect(run?.status).toBe("done");
    expect(run?.kit?.plan.brand).toBeTruthy();
    expect(run?.kit?.headline).toBeTruthy();
    expect(run?.kit?.critique).not.toBeNull();
    expect(run?.kit?.trends.length).toBe(3);
  });

  it("event log replays the full timeline ending in done", () => {
    const events = replayEvents(runId);
    expect(events.length).toBeGreaterThan(10);
    expect(events[0]).toMatchObject({ type: "status", agent: "trends" });
    expect(events.at(-1)?.type).toBe("done");
  });

  it("ingests every produced asset to local storage", () => {
    const run = getRun(runId);
    for (const key of ["heroUrl", "logoUrl", "audioUrl", "musicUrl"] as const) {
      const url = run?.kit?.[key];
      expect(url, key).toMatch(/^\/api\/assets\//);
      const asset = getAsset(url!.split("/").pop()!);
      expect(asset, key).not.toBeNull();
      expect(asset!.bytes).toBeGreaterThan(0);
      expect(fs.existsSync(asset!.file)).toBe(true);
    }
  });

  it("lists the run with brand and score", () => {
    const rows = listRuns("test-owner");
    const row = rows.find((r) => r.id === runId);
    expect(row).toBeTruthy();
    expect(row?.brand).toBeTruthy();
    expect(row?.score).toBeGreaterThan(0);
  });

  it("rejects nothing silently: unknown run reads as null", () => {
    expect(getRun("00000000-0000-0000-0000-000000000000")).toBeNull();
  });
});
