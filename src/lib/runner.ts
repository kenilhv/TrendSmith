import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import {
  creativeDirector,
  copywriter,
  produceImage,
  produceLogo,
  produceVoice,
  produceMusic,
  produceReel,
  artDirector,
  jingleLyrics,
  llmChat,
} from "./agents";
import { trendScout } from "./trends";
import { siteScout, siteContextBlock, isSafeUrl } from "./site";
import { db, raw, schema } from "./db";
import { appendEvent } from "./events";
import { ingestAsset, assetDataUri, type AssetKind } from "./assets";
import { withRunContext, setTraceSink } from "./trace";
import type {
  AgentEvent,
  LaunchKit,
  Plan,
  Provider,
  RunOptions,
  RunSummary,
  SiteProfile,
  Trend,
} from "./types";

// ───────────────────────────────────────────────────────────────────────────
// The job runner. Orchestration lives here — decoupled from any HTTP request —
// so a run survives the client closing the tab and can be replayed after a
// refresh. Pipeline: trend scout → strategist → [copy ∥ hero ∥ opt-in extras]
// → critic → (one revision) → done. Every event is persisted via appendEvent.
// ───────────────────────────────────────────────────────────────────────────

const REVISION_THRESHOLD = Number(process.env.CRITIQUE_THRESHOLD || 85);

// Route every gmi.ts call into the gmi_calls trace table.
setTraceSink((rec) => {
  db()
    .insert(schema.gmiCalls)
    .values({
      runId: rec.runId,
      kind: rec.kind,
      model: rec.model,
      ok: rec.ok ? 1 : 0,
      latencyMs: rec.latencyMs,
      error: rec.error ?? null,
      createdAt: Date.now(),
    })
    .run();
});

// In-process cancellation registry. Model calls in flight can't be aborted,
// so cancellation lands at the next stage boundary — fast enough in practice
// (stages are seconds apart) and always durable (status goes to the DB first).
const gCancel = globalThis as unknown as { __cancelledRuns?: Set<string> };
const cancelled = () => (gCancel.__cancelledRuns ??= new Set<string>());

class CancelledError extends Error {
  constructor() {
    super("cancelled");
  }
}

function checkCancel(runId: string) {
  if (cancelled().has(runId)) throw new CancelledError();
}

/** Cancel a queued/running run. Returns false if it already finished. */
export function cancelRun(id: string): boolean {
  const run = getRun(id);
  if (!run || (run.status !== "running" && run.status !== "queued")) return false;
  cancelled().add(id);
  db()
    .update(schema.runs)
    .set({ status: "cancelled", updatedAt: Date.now() })
    .where(eq(schema.runs.id, id))
    .run();
  appendEvent(id, { type: "log", agent: "director", message: "Run cancelled by user." });
  appendEvent(id, { type: "cancelled" });
  return true;
}

export function createRun(
  brief: string,
  options: RunOptions = {},
  owner: string | null = null
): string {
  const id = crypto.randomUUID();
  const now = Date.now();
  db()
    .insert(schema.runs)
    .values({
      id,
      owner,
      brief,
      status: "queued",
      options: JSON.stringify(options),
      createdAt: now,
      updatedAt: now,
    })
    .run();
  // Fire-and-forget: the run continues even if the creating request dies.
  void executeRun(id, brief, options).catch(() => {});
  return id;
}

export function getRun(id: string) {
  const row = db().select().from(schema.runs).where(eq(schema.runs.id, id)).get();
  if (!row) return null;
  return {
    id: row.id,
    owner: row.owner,
    brief: row.brief,
    options: row.options ? (JSON.parse(row.options) as RunOptions) : {},
    status: row.status,
    kit: row.kit ? (JSON.parse(row.kit) as LaunchKit) : null,
    error: row.error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// Scoped to the anonymous owner — on a public deployment nobody browses
// anyone else's work. No owner cookie → nothing to list.
export function listRuns(owner: string | null, limit = 20): RunSummary[] {
  if (!owner) return [];
  const rows = raw()
    .prepare(
      "SELECT id, brief, status, kit, created_at FROM runs WHERE owner = ? ORDER BY created_at DESC LIMIT ?"
    )
    .all(owner, limit) as {
    id: string;
    brief: string;
    status: string;
    kit: string | null;
    created_at: number;
  }[];
  return rows.map((r) => {
    let brand: string | null = null;
    let score: number | null = null;
    if (r.kit) {
      try {
        const kit = JSON.parse(r.kit) as LaunchKit;
        brand = kit.plan?.brand ?? null;
        score = kit.critique?.score ?? null;
      } catch {
        /* corrupt kit JSON — list the run anyway */
      }
    }
    return {
      id: r.id,
      brief: r.brief,
      status: r.status as RunSummary["status"],
      brand,
      score,
      createdAt: r.created_at,
    };
  });
}

function setStatus(id: string, status: "running" | "done" | "error", patch: { kit?: LaunchKit; error?: string } = {}) {
  db()
    .update(schema.runs)
    .set({
      status,
      updatedAt: Date.now(),
      ...(patch.kit ? { kit: JSON.stringify(patch.kit) } : {}),
      ...(patch.error ? { error: patch.error } : {}),
    })
    .where(eq(schema.runs.id, id))
    .run();
}

async function executeRun(
  runId: string,
  brief: string,
  options: RunOptions = {}
): Promise<void> {
  const send = (e: AgentEvent) => appendEvent(runId, e);
  // Persist the produced asset, then report the permanent local URL.
  const keep = (kind: AssetKind, url: string, provider: Provider) =>
    ingestAsset(runId, kind, url, provider);
  const userDetails = options.details?.trim() ?? "";
  let siteUrl = options.url?.trim() ?? "";

  // People paste product-page links straight into the brief — that's the best
  // possible input, so treat any URL found there as the site to scout. A
  // product page's og:image IS the product photo, which then locks the visual.
  if (!siteUrl) {
    const inBrief = brief.match(/https?:\/\/[^\s"'<>]+/i)?.[0];
    if (inBrief && isSafeUrl(inBrief)) siteUrl = inBrief;
  }

  setStatus(runId, "running");

  await withRunContext(runId, async () => {
    try {
      if (!brief.trim()) throw new Error("Missing brief");

      // ── 0. Site Scout pulls the user's real brand ──────────────────────
      // Optional stage: given their website, extract name, story, products,
      // tone — and their actual logo, which beats anything we'd generate.
      let site: SiteProfile | null = null;
      let siteLogoUrl: string | null = null;
      if (siteUrl) {
        send({ type: "status", agent: "site", status: "working" });
        send({
          type: "log",
          agent: "site",
          message: `Reading ${siteUrl} — pulling brand, product, images, and logo…`,
        });
        try {
          const scouted = await siteScout(siteUrl, llmChat);
          site = scouted.value;
          if (site.logoUrl) {
            // Their real logo, preserved through the asset pipeline.
            const kept = await keep("logo", site.logoUrl, "web");
            if (kept.startsWith("/api/assets/")) siteLogoUrl = kept;
          }
          send({ type: "asset", key: "site", value: site, provider: scouted.provider });
          if (siteLogoUrl) {
            send({ type: "asset", key: "logoUrl", value: siteLogoUrl, provider: "web" });
          }
          send({
            type: "log",
            agent: "site",
            message: `Found "${site.name}"${site.products.length > 0 ? ` — ${site.products.length} products` : ""}${siteLogoUrl ? ", logo captured" : ""}.`,
          });
          send({ type: "status", agent: "site", status: "done", provider: scouted.provider, note: site.name });
        } catch (err) {
          // The scout is additive — a dead or odd site never blocks the run.
          send({ type: "status", agent: "site", status: "error", note: errMsg(err) });
          send({ type: "log", agent: "site", message: `Skipping site: ${errMsg(err)}` });
        }
      }
      const details = [userDetails, site ? siteContextBlock(site) : ""]
        .filter(Boolean)
        .join("\n\n");

      // The client's real product photos: user-supplied first, then the site's
      // og:image. When present, visuals run image-to-image — the product design
      // is reproduced exactly, never re-imagined. Uploaded photos live on our
      // local asset store, which GMI can't fetch — inline them as data URIs.
      const refImages = buildRefImages(options, site);
      if (refImages.length > 0) {
        send({
          type: "log",
          agent: "image",
          message: "Product photo locked as reference — the design will not be altered.",
        });
      } else if (siteUrl) {
        send({
          type: "log",
          agent: "image",
          message:
            "No product photo found on the page (some shops load images client-side) — paste a product photo URL to lock the exact design into the visuals.",
        });
      }

      checkCancel(runId);
      // ── 1. Trend Scout reads the room ──────────────────────────────────
      send({ type: "status", agent: "trends", status: "working" });
      send({
        type: "log",
        agent: "trends",
        message: "Scanning today's trends for angles this product can ride…",
      });
      let trends: Trend[] = [];
      try {
        const scouted = await trendScout(brief, details, llmChat);
        trends = scouted.value;
        send({ type: "asset", key: "trends", value: trends, provider: scouted.provider });
        for (const t of trends) {
          send({ type: "log", agent: "trends", message: `[${t.source}] ${t.topic} — ${t.hook}` });
        }
        send({ type: "status", agent: "trends", status: "done", provider: scouted.provider });
      } catch (err) {
        // The scout is additive — a failure must never block the campaign.
        send({ type: "status", agent: "trends", status: "error", note: errMsg(err) });
        send({ type: "log", agent: "trends", message: `Skipping trends: ${errMsg(err)}` });
      }

      checkCancel(runId);
      // ── 2. Strategist shapes the campaign ──────────────────────────────
      send({ type: "status", agent: "director", status: "working" });
      send({
        type: "log",
        agent: "director",
        message: "Reading the product and shaping the campaign angle…",
      });
      const planned = await creativeDirector(brief, details, trends);
      const plan: Plan = planned.value;
      send({ type: "asset", key: "plan", value: plan, provider: planned.provider });
      send({
        type: "log",
        agent: "director",
        message: `Campaign: "${plan.brand}" — ${plan.positioning}`,
      });
      send({
        type: "status",
        agent: "director",
        status: "done",
        provider: planned.provider,
        note: plan.brand,
      });

      const kit: LaunchKit = {
        plan,
        site,
        trends,
        headline: "",
        subhead: "",
        body: "",
        cta: "",
        social: [],
        heroUrl: null,
        logoUrl: siteLogoUrl,
        audioUrl: null,
        musicUrl: null,
        videoUrl: null,
        reelSpec: null,
        critique: null,
        warnings: [],
      };
      const warn = (msg: string) => {
        kit.warnings.push(msg);
        send({ type: "log", agent: "critic", message: `⚠ ${msg}` });
      };

      checkCancel(runId);
      // ── 3. Producers work in PARALLEL ──────────────────────────────────
      // Copy + hero always run; logo, voiceover, and jingle are opt-in extras
      // so the default path stays fast and cheap.
      send({ type: "status", agent: "copy", status: "working" });
      send({ type: "status", agent: "image", status: "working" });
      if (options.logo) send({ type: "status", agent: "logo", status: "working" });
      if (options.voice) send({ type: "status", agent: "voice", status: "working" });
      if (options.music) send({ type: "status", agent: "music", status: "working" });
      if (options.reel) send({ type: "status", agent: "reel", status: "working" });
      send({
        type: "log",
        agent: "director",
        message: "Briefing the producers — copy and visuals in parallel…",
      });

      const copyTask = (async () => {
        try {
          const { value, provider } = await copywriter(plan, undefined, trends);
          kit.headline = value.headline;
          kit.subhead = value.subhead;
          kit.body = value.body;
          kit.cta = value.cta;
          kit.social = value.social;
          kit.imageAlt = value.imageAlt;
          send({ type: "asset", key: "headline", value: value.headline, provider });
          send({ type: "asset", key: "social", value: value.social, provider });
          send({
            type: "log",
            agent: "copy",
            message: `Wrote the landing copy & 3 social posts — “${value.headline}”`,
          });
          send({ type: "status", agent: "copy", status: "done", provider });
        } catch (err) {
          send({ type: "status", agent: "copy", status: "error", note: errMsg(err) });
          send({ type: "log", agent: "copy", message: `Failed: ${errMsg(err)}` });
        }
      })();

      const imageTask = (async () => {
        try {
          const { value, provider } = await produceImage(plan.imagePrompt, plan.palette, {
            refImages,
          });
          kit.heroUrl = await keep("hero", value, provider);
          send({ type: "asset", key: "heroUrl", value: kit.heroUrl, provider });
          send({ type: "log", agent: "image", message: "Rendered the hero product image." });
          if (provider === "GMI" && refImages.length === 0) {
            warn(
              "Hero image is AI-staged from the description — it may not match your exact product. Paste a product photo URL and re-run to lock the design."
            );
          }
          send({ type: "status", agent: "image", status: "done", provider });
        } catch (err) {
          send({ type: "status", agent: "image", status: "error", note: errMsg(err) });
          send({ type: "log", agent: "image", message: `Failed: ${errMsg(err)}` });
        }
      })();

      const logoTask = (async () => {
        if (!options.logo) return;
        // The toggle means "make sure I have a logo" — if the Site Scout
        // already captured the client's real one, that IS the logo. Only
        // generate when nothing exists.
        if (siteLogoUrl) {
          kit.logoUrl = siteLogoUrl;
          send({ type: "asset", key: "logoUrl", value: siteLogoUrl, provider: "web" });
          send({
            type: "log",
            agent: "logo",
            message: "You already have a logo (found on your site) — using it, skipping generation.",
          });
          send({ type: "status", agent: "logo", status: "done", provider: "web", note: "yours" });
          return;
        }
        try {
          const { value, provider } = await produceLogo(
            plan.logoPrompt,
            plan.brand,
            plan.palette
          );
          kit.logoUrl = await keep("logo", value, provider);
          send({ type: "asset", key: "logoUrl", value: kit.logoUrl, provider });
          send({ type: "log", agent: "logo", message: "Designed the logo mark." });
          send({ type: "status", agent: "logo", status: "done", provider });
        } catch (err) {
          send({ type: "status", agent: "logo", status: "error", note: errMsg(err) });
          send({ type: "log", agent: "logo", message: `Failed: ${errMsg(err)}` });
        }
      })();

      const voiceTask = (async () => {
        if (!options.voice) return;
        try {
          const { value, provider } = await produceVoice(plan.adScript);
          kit.audioUrl = await keep("voice", value, provider);
          send({ type: "asset", key: "audioUrl", value: kit.audioUrl, provider });
          send({ type: "log", agent: "voice", message: "Recorded the voiceover ad." });
          send({ type: "status", agent: "voice", status: "done", provider });
        } catch (err) {
          send({ type: "status", agent: "voice", status: "error", note: errMsg(err) });
          send({ type: "log", agent: "voice", message: `Failed: ${errMsg(err)}` });
        }
      })();

      // The jingle toggle means intent — go live (30-110s, opt-in) at the
      // reel's length. GMI_FAST_MUSIC=true keeps the instant mock for demos.
      const musicTask = (async () => {
        if (!options.music) return;
        try {
          const { value, provider } = await produceMusic(
            plan.musicPrompt,
            jingleLyrics(plan),
            { forceMock: process.env.GMI_FAST_MUSIC === "true", seconds: 10 }
          );
          kit.musicUrl = await keep("music", value, provider);
          send({ type: "asset", key: "musicUrl", value: kit.musicUrl, provider });
          send({ type: "log", agent: "music", message: "Composed the background jingle." });
          send({ type: "status", agent: "music", status: "done", provider });
        } catch (err) {
          send({ type: "status", agent: "music", status: "error", note: errMsg(err) });
          send({ type: "log", agent: "music", message: `Failed: ${errMsg(err)}` });
        }
      })();

      // The AI-generated reel (wan2.6) is dormant behind a flag — composition
      // below replaced it: real assets, zero cost, zero product drift.
      const aiReelTask = (async () => {
        if (!options.reel || process.env.GMI_AI_REEL !== "true") return;
        try {
          const { value, provider } = await produceReel(plan, { refImage: refImages[0] });
          kit.videoUrl = await keep("video", value, provider);
          send({ type: "asset", key: "videoUrl", value: kit.videoUrl, provider });
        } catch {
          /* optional path — composition still delivers the reel */
        }
      })();

      await Promise.allSettled([copyTask, imageTask, logoTask, voiceTask, musicTask, aiReelTask]);

      // ── 3b. Reel assembly — how a video editor would do it ─────────────
      // No generation: compose the REAL assets (product photo, logo, copy,
      // palette, trend hook, jingle) into a 9:16 motion spec the client
      // renders and exports. The product is pixel-exact by construction.
      if (options.reel) {
        try {
          send({
            type: "log",
            agent: "reel",
            message: "Assembling the reel from your real assets — no AI re-imagining…",
          });
          // The generated hero leads — it's fidelity-locked to the client's
          // photo whenever one existed, and it's shot like an ad. The raw
          // photo is the fallback when the hero failed to render.
          let productImage = kit.heroUrl;
          let staged = kit.heroUrl != null && refImages.length === 0;
          if (!productImage && options.imageUrl?.trim()) {
            const kept = await keep("hero", options.imageUrl.trim(), "web");
            if (kept.startsWith("/api/assets/")) {
              productImage = kept;
              staged = false;
            }
          }
          if (!productImage) throw new Error("no product visual to compose with");
          kit.reelSpec = {
            brand: plan.brand,
            headline: kit.headline || plan.brand,
            subhead: kit.subhead || plan.positioning,
            cta: kit.cta || "Shop now",
            palette: plan.palette,
            hook: trends[0]?.hook || plan.positioning,
            productImage,
            logoUrl: kit.logoUrl,
            musicUrl: kit.musicUrl,
            staged,
          };
          send({ type: "asset", key: "reelSpec", value: kit.reelSpec, provider: "web" });
          send({
            type: "log",
            agent: "reel",
            message: "Reel cut from real components — play it in the kit, export as video.",
          });
          if (staged) {
            warn(
              "Reel uses the AI-staged hero as its product shot — paste a product photo URL and re-run to make it pixel-exact."
            );
          }
          send({ type: "status", agent: "reel", status: "done", provider: "web" });
        } catch (err) {
          send({ type: "status", agent: "reel", status: "error", note: errMsg(err) });
          send({ type: "log", agent: "reel", message: `Failed: ${errMsg(err)}` });
        }
      }

      checkCancel(runId);
      // ── 3. Art Director critiques the assembled kit ────────────────────
      send({ type: "status", agent: "critic", status: "working" });
      send({
        type: "log",
        agent: "critic",
        message: "Reviewing the kit for brand consistency…",
      });
      const firstCrit = await artDirector(kit);
      kit.critique = firstCrit.value;
      send({
        type: "asset",
        key: "critique",
        value: kit.critique,
        provider: firstCrit.provider,
      });
      send({
        type: "log",
        agent: "critic",
        message: `Score ${kit.critique.score}/100 — ${kit.critique.notes}`,
      });

      // ── 4. ONE revision round on the weakest asset ─────────────────────
      if (kit.critique.score < REVISION_THRESHOLD && kit.critique.revisedAsset) {
        const target = kit.critique.revisedAsset;
        const notes = kit.critique.notes;
        send({
          type: "log",
          agent: "critic",
          message: `Sending the ${target} back for one revision…`,
        });
        const reviseAgent =
          target === "image" ? "image" : target === "logo" ? "logo" : "copy";
        send({ type: "status", agent: reviseAgent, status: "working", note: "revising" });

        try {
          if (target === "copy") {
            const { value, provider } = await copywriter(plan, notes, trends);
            kit.headline = value.headline;
            kit.subhead = value.subhead;
            kit.body = value.body;
            kit.cta = value.cta;
            kit.social = value.social;
            send({ type: "asset", key: "headline", value: value.headline, provider });
            send({ type: "asset", key: "social", value: value.social, provider });
          } else if (target === "image") {
            const { value, provider } = await produceImage(
              `${plan.imagePrompt} — refined, premium. Note: ${notes}`,
              plan.palette,
              { refImages }
            );
            kit.heroUrl = await keep("hero", value, provider);
            send({ type: "asset", key: "heroUrl", value: kit.heroUrl, provider });
          } else if (target === "logo") {
            const { value, provider } = await produceLogo(
              `${plan.logoPrompt} — refined. Note: ${notes}`,
              plan.brand,
              plan.palette
            );
            kit.logoUrl = await keep("logo", value, provider);
            send({ type: "asset", key: "logoUrl", value: kit.logoUrl, provider });
          }
          send({
            type: "log",
            agent: reviseAgent,
            message: "Reworked the asset using the critique notes.",
          });
          send({ type: "status", agent: reviseAgent, status: "done", note: "revised ✦" });

          const second = await artDirector(kit, { revised: true });
          kit.critique = second.value;
          send({
            type: "asset",
            key: "critique",
            value: kit.critique,
            provider: second.provider,
          });
          send({
            type: "log",
            agent: "critic",
            message: `Revised score ${kit.critique.score}/100 — ${kit.critique.notes}`,
          });
        } catch (err) {
          send({ type: "log", agent: reviseAgent, message: `Revision failed: ${errMsg(err)}` });
        }
      }

      send({
        type: "status",
        agent: "critic",
        status: "done",
        provider: firstCrit.provider,
        note: `score ${kit.critique.score}`,
      });

      // ── 5. Done — persist the kit, then close the event stream ─────────
      checkCancel(runId);
      setStatus(runId, "done", { kit });
      send({ type: "done", kit });
    } catch (err) {
      if (err instanceof CancelledError) {
        // cancelRun already set the status and emitted the terminal event.
        cancelled().delete(runId);
        return;
      }
      setStatus(runId, "error", { error: errMsg(err) });
      send({ type: "error", message: errMsg(err) });
    }
  });
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : "unknown error";
}

// The client's real product photos: user-supplied first, then the site's
// og:image. Uploaded photos live on our local asset store, which GMI can't
// fetch — inline them as data URIs.
function buildRefImages(options: RunOptions, site: SiteProfile | null): string[] {
  return [options.imageUrl?.trim(), site?.imageUrl]
    .filter((u): u is string => !!u)
    .map((u) => (u.startsWith("/api/assets/") ? assetDataUri(u) : u))
    .filter((u): u is string => !!u)
    .slice(0, 2);
}

// ───────────────────────────────────────────────────────────────────────────
// Per-asset revision. A finished kit is 90% right; this regenerates JUST the
// asset the user flagged, guided by their note, as a new version — the rest
// of the kit is never gambled on a re-run. Events append to the same run log
// so the revision is part of the campaign's durable history.
// ───────────────────────────────────────────────────────────────────────────

export type ReviseTarget = "copy" | "image" | "logo" | "voice" | "music";

const gRevise = globalThis as unknown as { __revisingRuns?: Set<string> };
const revising = () => (gRevise.__revisingRuns ??= new Set<string>());

export async function reviseAsset(
  runId: string,
  target: ReviseTarget,
  note: string
): Promise<LaunchKit> {
  const run = getRun(runId);
  if (!run) throw new Error("Run not found");
  if (run.status !== "done") throw new Error("Only finished runs can be revised");
  if (!run.kit) throw new Error("Run has no kit");
  if (revising().has(runId)) throw new Error("A revision is already in progress");

  revising().add(runId);
  const kit = run.kit;
  const options = run.options;
  const send = (e: AgentEvent) => appendEvent(runId, e);
  const keep = (kind: AssetKind, url: string, provider: Provider) =>
    ingestAsset(runId, kind, url, provider);
  const agent = target === "copy" ? "copy" : target === "image" ? "image" : target === "logo" ? "logo" : target === "voice" ? "voice" : "music";

  try {
    return await withRunContext(runId, async () => {
      send({ type: "status", agent, status: "working", note: "revising" });
      send({ type: "log", agent, message: `Revision requested: "${note}"` });

      if (target === "copy") {
        const { value, provider } = await copywriter(kit.plan, note, kit.trends);
        kit.headline = value.headline;
        kit.subhead = value.subhead;
        kit.body = value.body;
        kit.cta = value.cta;
        kit.social = value.social;
        kit.imageAlt = value.imageAlt;
        send({ type: "asset", key: "headline", value: value.headline, provider });
        send({ type: "asset", key: "social", value: value.social, provider });
        // The reel narrates the copy — keep it in sync.
        if (kit.reelSpec) {
          kit.reelSpec = {
            ...kit.reelSpec,
            headline: value.headline,
            subhead: value.subhead,
            cta: value.cta,
          };
          send({ type: "asset", key: "reelSpec", value: kit.reelSpec, provider: "web" });
        }
      } else if (target === "image") {
        const refImages = buildRefImages(options, kit.site);
        const { value, provider } = await produceImage(
          `${kit.plan.imagePrompt} — revision note: ${note}`,
          kit.plan.palette,
          { refImages }
        );
        kit.heroUrl = await keep("hero", value, provider);
        send({ type: "asset", key: "heroUrl", value: kit.heroUrl, provider });
        if (kit.reelSpec) {
          kit.reelSpec = { ...kit.reelSpec, productImage: kit.heroUrl };
          send({ type: "asset", key: "reelSpec", value: kit.reelSpec, provider: "web" });
        }
      } else if (target === "logo") {
        const { value, provider } = await produceLogo(
          `${kit.plan.logoPrompt} — revision note: ${note}`,
          kit.plan.brand,
          kit.plan.palette
        );
        kit.logoUrl = await keep("logo", value, provider);
        send({ type: "asset", key: "logoUrl", value: kit.logoUrl, provider });
        if (kit.reelSpec) {
          kit.reelSpec = { ...kit.reelSpec, logoUrl: kit.logoUrl };
          send({ type: "asset", key: "reelSpec", value: kit.reelSpec, provider: "web" });
        }
      } else if (target === "voice") {
        const { value, provider } = await produceVoice(
          `${kit.plan.adScript}\n\n(Delivery note: ${note})`
        );
        kit.audioUrl = await keep("voice", value, provider);
        send({ type: "asset", key: "audioUrl", value: kit.audioUrl, provider });
      } else if (target === "music") {
        const { value, provider } = await produceMusic(
          `${kit.plan.musicPrompt} — revision note: ${note}`,
          jingleLyrics(kit.plan),
          { forceMock: process.env.GMI_FAST_MUSIC === "true", seconds: 10 }
        );
        kit.musicUrl = await keep("music", value, provider);
        send({ type: "asset", key: "musicUrl", value: kit.musicUrl, provider });
        if (kit.reelSpec) {
          kit.reelSpec = { ...kit.reelSpec, musicUrl: kit.musicUrl };
          send({ type: "asset", key: "reelSpec", value: kit.reelSpec, provider: "web" });
        }
      }

      db()
        .update(schema.runs)
        .set({ kit: JSON.stringify(kit), updatedAt: Date.now() })
        .where(eq(schema.runs.id, runId))
        .run();
      send({ type: "log", agent, message: "Revision applied — new version saved." });
      send({ type: "status", agent, status: "done", note: "revised ✦" });
      return kit;
    });
  } catch (err) {
    send({ type: "status", agent, status: "error", note: errMsg(err) });
    throw err;
  } finally {
    revising().delete(runId);
  }
}
