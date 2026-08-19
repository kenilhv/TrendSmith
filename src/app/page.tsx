"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import Link from "next/link";
import ReelStudio from "./reel-studio";
import type { AgentEvent, AgentId, AgentStatus, LaunchKit, Provider, SiteProfile, SocialPost, Trend } from "@/lib/types";

const EXAMPLES = [
  "Glow-in-the-dark constellation tees — 6-design astronomy collection",
  "Hand-roasted single-origin coffee subscription",
];

type Stage = { id: AgentId; name: string; role: string; icon: string; extra?: boolean };

const STAGES: Stage[] = [
  { id: "site", name: "Site Scout", role: "your brand", icon: "globe" },
  { id: "trends", name: "Trend Scout", role: "live trends", icon: "radar" },
  { id: "director", name: "Strategist", role: "campaign angle", icon: "sparkles" },
  { id: "copy", name: "Copywriter", role: "posts & copy", icon: "pen" },
  { id: "image", name: "Visual Designer", role: "hero visual", icon: "image" },
  { id: "logo", name: "Logo", role: "logo mark", icon: "hex", extra: true },
  { id: "voice", name: "Voiceover", role: "spoken ad", icon: "mic", extra: true },
  { id: "music", name: "Jingle", role: "music bed", icon: "music", extra: true },
  { id: "reel", name: "Reel Editor", role: "9:16 assembly", icon: "film", extra: true },
  { id: "critic", name: "Art Director", role: "review & revise", icon: "eye" },
];

type Statuses = Record<AgentId, AgentStatus>;
const IDLE: Statuses = { site: "idle", trends: "idle", director: "idle", copy: "idle", image: "idle", logo: "idle", voice: "idle", music: "idle", reel: "idle", critic: "idle" };

export default function Home() {
  const [brief, setBrief] = useState("");
  const [siteUrl, setSiteUrl] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const [site, setSite] = useState<SiteProfile | null>(null);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [details, setDetails] = useState("");
  const [showDetails, setShowDetails] = useState(false);
  const [extras, setExtras] = useState({ logo: false, voice: false, music: false, reel: false });
  const [running, setRunning] = useState(false);
  const [mock, setMock] = useState<boolean | null>(null);
  const [status, setStatus] = useState<Statuses>(IDLE);
  const [providers, setProviders] = useState<Partial<Record<AgentId, Provider>>>({});
  const [logs, setLogs] = useState<{ agent: AgentId; message: string }[]>([]);
  const [trends, setTrends] = useState<Trend[]>([]);
  const [headline, setHeadline] = useState<string | null>(null);
  const [heroUrl, setHeroUrl] = useState<string | null>(null);
  const [score, setScore] = useState<number | null>(null);
  const [kit, setKit] = useState<LaunchKit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [wasCancelled, setWasCancelled] = useState(false);
  const [revisingTarget, setRevisingTarget] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const kitRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch("/api/status").then((r) => r.json()).then((d) => setMock(!!d.mock)).catch(() => setMock(true));
  }, []);
  useEffect(() => { logRef.current?.scrollTo({ top: 1e9 }); }, [logs]);

  // Refresh-proof: a run id in the URL means we can rebuild the whole
  // timeline from the server's event log — mid-run or long finished.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("run");
    if (!id) return;
    (async () => {
      try {
        const r = await fetch(`/api/runs/${id}`);
        setRunId(id);
        if (r.ok) {
          const run = await r.json();
          if (run?.brief) setBrief(run.brief);
          if (run?.options?.details) { setDetails(run.options.details); setShowDetails(true); }
          if (run?.options?.url) setSiteUrl(run.options.url);
          if (run?.options?.imageUrl) setImageUrl(run.options.imageUrl);
          if (run?.options) setExtras({ logo: !!run.options.logo, voice: !!run.options.voice, music: !!run.options.music, reel: !!run.options.reel });
        }
        setRunning(true);
        await attach(id);
        // Revisions append events after "done", so the replayed kit can be
        // stale — the DB row always has the latest version.
        const fresh = await fetch(`/api/runs/${id}`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
        if (fresh?.kit) setKit(fresh.kit);
      } catch {
        /* stale/unknown run id — leave the page fresh */
      } finally {
        setRunning(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function uploadPhoto(file: File) {
    setUploading(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/uploads", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Upload failed");
      setImageUrl(data.url as string);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  function resetView() {
    setError(null); setWasCancelled(false); setStatus(IDLE); setProviders({}); setLogs([]); setTrends([]);
    setSite(null); setLogoUrl(null);
    setHeadline(null); setHeroUrl(null); setScore(null); setKit(null);
  }

  // Stream NDJSON events for a run: full replay first, then the live tail.
  async function attach(id: string) {
    const res = await fetch(`/api/runs/${id}/events`);
    if (!res.ok || !res.body) throw new Error("Run not found");
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) handle(JSON.parse(line) as AgentEvent);
      }
    }
  }

  async function run() {
    if (!brief.trim() || running) return;
    setRunning(true);
    resetView();

    try {
      const res = await fetch("/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brief, details, url: siteUrl, imageUrl, ...extras }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || "Failed to start");
      const { id } = (await res.json()) as { id: string };
      setRunId(id);
      // The run now lives server-side; the URL is the bookmark to it.
      window.history.replaceState(null, "", `?run=${id}`);
      await attach(id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  function handle(e: AgentEvent) {
    if (e.type === "status") {
      setStatus((s) => ({ ...s, [e.agent]: e.status }));
      if (e.provider) setProviders((p) => ({ ...p, [e.agent]: e.provider }));
    } else if (e.type === "log") {
      setLogs((l) => [...l, { agent: e.agent, message: e.message }].slice(-40));
    } else if (e.type === "asset") {
      if (e.key === "site") setSite((e.value as SiteProfile) ?? null);
      else if (e.key === "trends") setTrends((e.value as Trend[]) ?? []);
      else if (e.key === "headline") setHeadline(e.value as string);
      else if (e.key === "heroUrl") setHeroUrl(e.value as string);
      else if (e.key === "logoUrl") setLogoUrl(e.value as string);
      else if (e.key === "critique") { const c = e.value as { score: number } | null; if (c) setScore(c.score); }
    } else if (e.type === "done") {
      setKit(e.kit); setScore(e.kit.critique?.score ?? null);
      setTimeout(() => kitRef.current?.scrollIntoView({ behavior: "smooth" }), 150);
    } else if (e.type === "cancelled") {
      setWasCancelled(true);
    } else if (e.type === "error") {
      setError(e.message);
    }
  }

  // Regenerate ONE asset with a note — the rest of the kit is untouched.
  async function revise(target: string, note: string) {
    if (!runId || revisingTarget) return;
    setRevisingTarget(target);
    setError(null);
    try {
      const res = await fetch(`/api/runs/${runId}/revise`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target, note }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Revision failed");
      setKit(data.kit as LaunchKit);
      const k = data.kit as LaunchKit;
      if (k.heroUrl) setHeroUrl(k.heroUrl);
      if (k.logoUrl) setLogoUrl(k.logoUrl);
      if (k.headline) setHeadline(k.headline);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRevisingTarget(null);
    }
  }

  // Persist a hand edit to the kit's text — no model call.
  async function saveEdit(patch: Record<string, unknown>) {
    if (!runId) return;
    try {
      const res = await fetch(`/api/runs/${runId}/kit`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (res.ok) setKit(data.kit as LaunchKit);
    } catch {
      /* edit stays local; next successful save persists it */
    }
  }

  async function cancel() {
    if (!runId) return;
    try {
      await fetch(`/api/runs/${runId}/cancel`, { method: "POST" });
    } catch {
      /* stream closing will reflect the final state either way */
    }
  }

  const started = running || logs.length > 0 || !!kit;
  const activeStages = STAGES.filter((s) => {
    if (s.id === "site") return siteUrl.trim() !== "" || status.site !== "idle";
    return !s.extra || extras[s.id as "logo" | "voice" | "music" | "reel"] || status[s.id] !== "idle";
  });

  return (
    <main className="relative z-10 mx-auto w-full max-w-6xl px-5 pb-28 pt-8">
      {/* Header */}
      <header className="flex items-center justify-between">
        <Link href="/" className="flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center border border-acid/40 bg-acid/10 text-acid">
            <Icon name="radar" />
          </div>
          <span className="font-display text-lg font-extrabold tracking-tight">
            TREND<span className="text-acid">/</span>SMITH
          </span>
        </Link>
        <StatusPill mock={mock} />
      </header>

      {/* Hero + input */}
      <section className="mt-16 text-center">
        <motion.p initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="mono-label">
          YOUR PRODUCT · TODAY&apos;S TRENDS · READY-TO-POST
        </motion.p>
        <motion.h1
          initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 }}
          className="font-display mx-auto mt-4 max-w-3xl text-5xl font-extrabold leading-[0.98] tracking-tight sm:text-7xl"
        >
          Posts that ride <span className="text-acid">today&apos;s</span> trends.
        </motion.h1>
        <motion.p
          initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.12 }}
          className="mx-auto mt-5 max-w-xl text-[15px] leading-relaxed text-ink-dim sm:text-base"
        >
          Paste a product — or a whole collection. The pipeline scouts what&apos;s trending right now,
          shapes the angle, writes platform-native posts, renders the visual, and{" "}
          <span className="text-ink">reviews its own work</span> before you see it.
        </motion.p>
      </section>

      <motion.div
        initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.18 }}
        className="card mx-auto mt-10 max-w-2xl p-2"
      >
        <textarea
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) run(); }}
          rows={2}
          maxLength={2000}
          placeholder="Your product or collection…  e.g. glow-in-the-dark constellation tees"
          className="w-full resize-none bg-transparent px-4 py-3 text-base outline-none placeholder:text-ink-dim/60"
        />
        {brief.length > 1600 && (
          <div className="mono-label px-4 pb-1 text-right !text-ink-dim/60">{brief.length}/2000</div>
        )}
        <div className="flex items-center gap-2 border-t border-line px-4 py-2">
          <span className="text-ink-dim/60"><Icon name="globe" /></span>
          <input
            value={siteUrl}
            onChange={(e) => setSiteUrl(e.target.value)}
            placeholder="yourbrand.com — optional: we'll pull your name, logo & story"
            className="w-full bg-transparent py-1 text-sm outline-none placeholder:text-ink-dim/50"
          />
        </div>
        <div className="flex items-center gap-2 border-t border-line px-4 py-2">
          {imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={imageUrl} alt="product" className="h-8 w-8 shrink-0 border border-acid/40 object-cover" />
          ) : (
            <span className="text-ink-dim/60"><Icon name="image" /></span>
          )}
          <input
            value={imageUrl}
            onChange={(e) => setImageUrl(e.target.value)}
            placeholder="product photo — optional: your exact design goes into every visual, unchanged"
            className="w-full bg-transparent py-1 text-sm outline-none placeholder:text-ink-dim/50"
          />
          {imageUrl && (
            <button onClick={() => setImageUrl("")} title="Remove photo"
              className="mono-label shrink-0 border border-line px-2 py-1 transition hover:border-coral/50 hover:!text-coral">
              ✕
            </button>
          )}
          <label className={`mono-label shrink-0 cursor-pointer border px-2.5 py-1 transition ${uploading ? "border-line !text-ink-dim/50" : "border-acid/40 !text-acid hover:bg-acid/10"}`}>
            {uploading ? "UPLOADING…" : "⬆ UPLOAD"}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              disabled={uploading}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadPhoto(f); e.target.value = ""; }}
            />
          </label>
        </div>
        {showDetails && (
          <textarea
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            rows={4}
            maxLength={10000}
            placeholder={"Specs, designs, audience — anything the pipeline should know.\ne.g. 6 designs: Orion, Lyra, Cassiopeia… 100% organic cotton, $34, audience: stargazers & campers"}
            className="mt-1 w-full resize-y border-t border-line bg-transparent px-4 py-3 text-sm outline-none placeholder:text-ink-dim/50"
          />
        )}
        <div className="flex flex-wrap items-center gap-3 px-2 pb-1 pt-1">
          <button onClick={() => setShowDetails((v) => !v)}
            className={`mono-label border px-2.5 py-1 transition ${showDetails ? "border-acid/40 !text-acid" : "border-line hover:border-ink-dim hover:text-ink"}`}>
            {showDetails ? "− DETAILS" : "+ DETAILS / COLLECTION"}
          </button>
          <span className="mono-label hidden !text-ink-dim/60 lg:inline">DON&apos;T HAVE ONE? WE&apos;LL MAKE IT →</span>
          {(["logo", "voice", "music", "reel"] as const).map((k) => (
            <button key={k} onClick={() => setExtras((x) => ({ ...x, [k]: !x[k] }))}
              title={k === "logo" ? "Generate a logo (skip if you already have one — your site's logo is used automatically)" : k === "voice" ? "Generate a spoken voiceover ad" : k === "music" ? "Generate a jingle / music bed (skip if your brand already has one)" : "Cut a 9:16 reel from your real assets — product photo, logo, copy, palette, jingle. Composed like an editor would, not AI-generated: your product stays pixel-exact. Free and instant."}
              className={`mono-label border px-2.5 py-1 transition ${extras[k] ? "border-acid/40 !text-acid" : "border-line hover:border-ink-dim hover:text-ink"}`}>
              {extras[k] ? "✓ " : "+ "}{k === "logo" ? "LOGO" : k === "voice" ? "VOICEOVER" : k === "music" ? "JINGLE" : "REEL"}
            </button>
          ))}
          <div className="ml-auto flex items-center gap-2">
            {running && (
              <button onClick={cancel}
                className="mono-label border border-coral/50 px-3 py-2.5 !text-coral transition hover:bg-coral/10">
                ■ CANCEL
              </button>
            )}
            <button onClick={run} disabled={running || !brief.trim()}
              className="group flex items-center gap-2 bg-acid px-5 py-2.5 text-sm font-bold text-black transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40">
              {running ? "Pipeline running…" : "Run the pipeline"}
              <span className="transition group-hover:translate-x-0.5">→</span>
            </button>
          </div>
        </div>
        <div className="hidden gap-2 px-2 pb-2 sm:flex">
          {EXAMPLES.map((ex) => (
            <button key={ex} onClick={() => setBrief(ex)}
              className="mono-label border border-line px-2.5 py-1 transition hover:border-ink-dim hover:text-ink">
              {ex.length > 44 ? ex.slice(0, 44) + "…" : ex}
            </button>
          ))}
        </div>
      </motion.div>

      {error && (
        <p className="mx-auto mt-4 max-w-2xl border border-coral/40 bg-coral/10 px-4 py-2 text-center text-sm text-coral">{error}</p>
      )}
      {wasCancelled && !error && (
        <p className="mx-auto mt-4 max-w-2xl border border-line bg-white/5 px-4 py-2 text-center text-sm text-ink-dim">
          Run cancelled — tweak the brief and run again whenever you&apos;re ready.
        </p>
      )}

      {/* Pipeline */}
      <AnimatePresence>
        {started && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mt-14">
            <div className="card overflow-x-auto p-6">
              <div className="flex min-w-[560px] items-start">
                {activeStages.map((s, i) => (
                  <PipelineStage
                    key={s.id}
                    stage={s}
                    status={status[s.id]}
                    provider={providers[s.id]}
                    first={i === 0}
                    prevDone={i > 0 && (status[activeStages[i - 1].id] === "done" || status[activeStages[i - 1].id] === "error")}
                    preview={
                      s.id === "site" && site ? site.name
                      : s.id === "trends" && trends.length > 0 ? trends[0].topic
                      : s.id === "copy" && headline ? `“${headline}”`
                      : s.id === "critic" && score != null ? `${score}/100`
                      : null
                    }
                    media={s.id === "image" ? heroUrl : s.id === "site" ? logoUrl : null}
                  />
                ))}
              </div>
            </div>

            {/* The brand pulled from the user's site */}
            {site && (
              <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="card mt-4 flex items-center gap-4 p-4">
                {logoUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={logoUrl} alt="brand logo" className="h-12 w-12 border border-line object-contain" />
                )}
                <div className="min-w-0">
                  <div className="mono-label mb-0.5">FROM YOUR SITE</div>
                  <div className="text-sm font-semibold">{site.name}</div>
                  <p className="line-clamp-1 text-xs text-ink-dim">{site.description}</p>
                </div>
                {site.products.length > 0 && (
                  <div className="ml-auto hidden max-w-[40%] flex-wrap justify-end gap-1.5 md:flex">
                    {site.products.slice(0, 4).map((p) => (
                      <span key={p} className="mono-label border border-line px-2 py-0.5">{p.length > 24 ? p.slice(0, 24) + "…" : p}</span>
                    ))}
                  </div>
                )}
              </motion.div>
            )}

            {/* Trend hooks surface as soon as the Scout lands them */}
            {trends.length > 0 && (
              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                {trends.map((t) => (
                  <motion.div key={t.topic} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="card p-4">
                    <div className="mono-label mb-1 flex items-center gap-2">
                      <span className="h-1.5 w-1.5 rounded-full bg-acid" />
                      {t.source.toUpperCase()}
                    </div>
                    <div className="text-sm font-semibold">{t.topic}</div>
                    <p className="mt-1 text-xs leading-relaxed text-ink-dim">{t.hook}</p>
                  </motion.div>
                ))}
              </div>
            )}

            {/* Live feed */}
            <div className="card mt-4 flex flex-col p-0">
              <div className="flex items-center gap-2 border-b border-line px-4 py-3">
                <span className="h-2 w-2 rounded-full bg-acid pulse-acid" />
                <span className="mono-label !text-ink">PIPELINE FEED</span>
              </div>
              <div ref={logRef} className="font-mono flex-1 space-y-2 overflow-y-auto px-4 py-3 text-[12px] leading-relaxed max-h-[260px] min-h-[120px]">
                {logs.length === 0 && <span className="text-ink-dim">Warming up…</span>}
                {logs.map((l, i) => (
                  <motion.div key={i} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} className="text-ink-dim">
                    <span className="text-acid">{l.agent}&gt;</span> {l.message}
                  </motion.div>
                ))}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Campaign kit */}
      <AnimatePresence>
        {kit && (
          <motion.div ref={kitRef} initial={{ opacity: 0, y: 28 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }} className="mt-16">
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <h2 className="font-display text-3xl font-extrabold tracking-tight">The campaign</h2>
              {kit.critique && <ScoreBadge score={kit.critique.score} />}
              <button onClick={() => downloadKit(kit)}
                className="mono-label ml-auto border border-acid/50 bg-acid/10 px-3 py-1.5 !text-acid transition hover:bg-acid/20">
                ↓ DOWNLOAD ALL
              </button>
            </div>

            {/* Fidelity heads-up: the pipeline says so when a visual is staged,
                not your exact product — with the one-step fix. */}
            {(kit.warnings?.length ?? 0) > 0 && (
              <div className="mb-4 border border-coral/40 bg-coral/10 p-4">
                <div className="mono-label mb-2 !text-coral">⚠ HEADS-UP — PRODUCT ACCURACY</div>
                <ul className="space-y-1.5">
                  {kit.warnings.map((w) => (
                    <li key={w} className="text-xs leading-relaxed text-ink-dim">{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Landing preview */}
            <div className="card overflow-hidden">
              <div className="grid md:grid-cols-2">
                <div className="flex flex-col justify-center gap-4 p-8">
                  <div className="flex items-center gap-3">
                    {kit.logoUrl && <img src={kit.logoUrl} alt="logo" className="h-9 w-9 border border-line" />}
                    <span className="mono-label !text-acid">{kit.plan.brand}</span>
                  </div>
                  <h3 className="font-display text-4xl font-extrabold leading-[1.02] tracking-tight">{kit.headline}</h3>
                  <p className="text-lg text-ink-dim">{kit.subhead}</p>
                  <p className="text-sm leading-relaxed text-ink-dim/80">{kit.body}</p>
                  <button className="mt-1 w-fit bg-acid px-5 py-2.5 text-sm font-bold text-black">{kit.cta}</button>
                  {kit.plan.palette?.length > 0 && (
                    <div className="mt-1 flex gap-1.5">
                      {kit.plan.palette.map((c) => <span key={c} className="h-5 w-5 border border-line" style={{ background: c }} title={c} />)}
                    </div>
                  )}
                </div>
                {kit.heroUrl && (
                  <div className="relative min-h-60 border-t border-line bg-black/40 md:border-l md:border-t-0">
                    <img src={kit.heroUrl} alt="hero" className="absolute inset-0 h-full w-full object-cover" />
                    {kit.warnings?.some((w) => w.startsWith("Hero")) && <StagedBadge />}
                  </div>
                )}
              </div>
            </div>

            {/* Per-asset toolbar: revise with a note, download platform sizes */}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="flex items-center gap-2">
                <span className="mono-label">HERO</span>
                <Reviser target="image" busy={revisingTarget} onRevise={revise} />
              </span>
              <span className="flex items-center gap-2">
                <span className="mono-label">COPY</span>
                <Reviser target="copy" busy={revisingTarget} onRevise={revise} />
              </span>
              {kit.logoUrl && (
                <span className="flex items-center gap-2">
                  <span className="mono-label">LOGO</span>
                  <Reviser target="logo" busy={revisingTarget} onRevise={revise} />
                </span>
              )}
              {kit.heroUrl?.startsWith("/api/assets/") && (
                <span className="ml-auto flex items-center gap-1.5">
                  <span className="mono-label !text-ink-dim/60">↓ SIZES</span>
                  {[["portrait", "4:5"], ["story", "9:16"], ["square", "1:1"], ["wide", "16:9"]].map(([preset, label]) => (
                    <a key={preset} href={`${kit.heroUrl}/rendition?preset=${preset}`} download
                      className="mono-label border border-line px-2 py-1 transition hover:border-acid/40 hover:!text-acid">
                      {label}
                    </a>
                  ))}
                </span>
              )}
            </div>
            {kit.imageAlt && (
              <p className="mt-2 text-[11px] text-ink-dim/70">
                <span className="mono-label !text-[9px]">ALT TEXT</span> {kit.imageAlt}
              </p>
            )}

            {/* Social */}
            <div className="mt-4 grid gap-4 md:grid-cols-3">
              {kit.social.map((p: SocialPost) => (
                <SocialCard key={p.platform} post={p}
                  onSave={(text) => saveEdit({ social: [{ platform: p.platform, text }] })} />
              ))}
            </div>

            {(kit.audioUrl || kit.musicUrl) && (
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                {kit.audioUrl && (
                  <AudioRow label="🎙 Voiceover ad" caption={kit.plan.adScript} src={kit.audioUrl}
                    action={<Reviser target="voice" busy={revisingTarget} onRevise={revise} />} />
                )}
                {kit.musicUrl && (
                  <AudioRow label="🎵 Music bed" caption={kit.plan.musicPrompt} src={kit.musicUrl}
                    action={<Reviser target="music" busy={revisingTarget} onRevise={revise} />} />
                )}
              </div>
            )}

            {kit.reelSpec && <ReelStudio spec={kit.reelSpec} />}

            {!kit.reelSpec && kit.videoUrl && (
              <div className="card mt-4 flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
                <div className="relative w-fit">
                  <ReelPlayer src={kit.videoUrl} />
                  {kit.warnings?.some((w) => w.startsWith("Reel")) && <StagedBadge />}
                </div>
                <div className="min-w-0">
                  <div className="mono-label !text-ink">🎬 REEL — 9:16 VIDEO AD</div>
                  <p className="mt-1 text-xs leading-relaxed text-ink-dim">
                    Ready for stories, reels, and shorts. {kit.musicUrl ? "Lay the jingle under it in your editor — both are in the download." : "Add the jingle extra next run for a ready-made soundtrack."}
                  </p>
                  {kit.warnings?.some((w) => w.startsWith("Reel")) && (
                    <p className="mt-2 text-xs leading-relaxed text-coral">
                      ⚠ The product in this video is AI-staged, not your exact item — treat it as an editable draft. Paste a product photo URL above and re-run to lock your design.
                    </p>
                  )}
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <footer className="mono-label mt-20 text-center">POWERED BY GMI CLOUD</footer>
    </main>
  );
}

/* ---------------------------- subcomponents ---------------------------- */

function StatusPill({ mock }: { mock: boolean | null }) {
  if (mock === null) return null;
  return (
    <span className={`mono-label flex items-center gap-1.5 border px-2.5 py-1 ${mock ? "border-coral/40 !text-coral" : "border-acid/40 !text-acid"}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${mock ? "bg-coral" : "bg-acid"}`} />
      {mock ? "DEMO MODE" : "LIVE"}
    </span>
  );
}

function PipelineStage({ stage, status, provider, first, prevDone, preview, media }: {
  stage: Stage; status: AgentStatus; provider?: Provider;
  first: boolean; prevDone: boolean; preview: string | null; media: string | null;
}) {
  const working = status === "working";
  const done = status === "done";
  const err = status === "error";
  const lit = working || done;
  return (
    <>
      {!first && (
        <div className="mt-6 h-px flex-1 transition-colors duration-500"
          style={{ background: prevDone ? "var(--color-acid, #ccff00)" : "var(--color-line, #333)", opacity: prevDone ? 0.6 : 1 }} />
      )}
      <div className="flex w-24 shrink-0 flex-col items-center gap-2 px-1 text-center">
        <div className={`grid h-12 w-12 place-items-center border transition-all duration-500 ${
          working ? "border-acid bg-acid/15 text-acid shadow-[0_0_18px_rgba(204,255,0,0.35)]"
          : done ? "border-acid/50 bg-acid/10 text-acid"
          : err ? "border-coral/50 bg-coral/10 text-coral"
          : "border-line text-ink-dim/50"}`}>
          {media && done ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={media} alt={stage.id} className="h-full w-full object-cover" />
          ) : (
            <Icon name={stage.icon} />
          )}
        </div>
        <div className={`text-xs font-semibold leading-tight transition-colors ${lit ? "text-ink" : "text-ink-dim/60"}`}>
          {stage.name}
        </div>
        <div className="mono-label !text-[9px]">
          {working ? <span className="text-acid">working…</span>
            : done ? <span className="text-acid">✓ {provider === "mock" ? "demo" : "done"}</span>
            : err ? <span className="text-coral">error</span>
            : stage.role}
        </div>
        {preview && done && (
          <div className="font-mono line-clamp-2 max-w-full break-words text-[10px] text-ink-dim">{preview}</div>
        )}
      </div>
    </>
  );
}

function ScoreBadge({ score }: { score: number }) {
  const good = score >= 85;
  return (
    <motion.span key={score} initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
      className={`mono-label flex items-center gap-1.5 border px-2.5 py-1 ${good ? "border-acid/50 !text-acid" : "border-coral/50 !text-coral"}`}>
      {good ? "✓" : "⟳"} REVIEW SCORE {score}/100
    </motion.span>
  );
}

// One-click "regenerate this with a note" — the fix for 90%-right kits.
function Reviser({ target, busy, onRevise }: {
  target: string; busy: string | null; onRevise: (t: string, note: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const isBusy = busy === target;
  const submit = () => {
    if (!note.trim()) return;
    onRevise(target, note.trim());
    setNote("");
    setOpen(false);
  };
  if (isBusy) {
    return <span className="mono-label flex items-center gap-1.5 border border-acid/40 px-2.5 py-1 !text-acid"><span className="h-1.5 w-1.5 rounded-full bg-acid pulse-acid" />REVISING…</span>;
  }
  return open ? (
    <span className="flex items-center gap-1.5">
      <input autoFocus value={note} onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") submit(); if (e.key === "Escape") setOpen(false); }}
        placeholder="what should change?"
        className="w-48 border border-acid/40 bg-transparent px-2 py-1 text-xs outline-none placeholder:text-ink-dim/50" />
      <button onClick={submit} disabled={!note.trim() || !!busy}
        className="mono-label border border-acid/50 bg-acid/10 px-2 py-1 !text-acid disabled:opacity-40">GO</button>
      <button onClick={() => setOpen(false)} className="mono-label border border-line px-2 py-1">✕</button>
    </span>
  ) : (
    <button onClick={() => setOpen(true)} disabled={!!busy}
      className="mono-label border border-line px-2.5 py-1 transition hover:border-acid/40 hover:!text-acid disabled:opacity-40">
      ⟳ REVISE
    </button>
  );
}

// Variant picker + copy-to-clipboard + inline edit: a post you can actually use.
function SocialCard({ post, onSave }: { post: SocialPost; onSave: (text: string) => void }) {
  const variants = [post.text, ...(post.alts ?? [])];
  const [idx, setIdx] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const current = variants[Math.min(idx, variants.length - 1)] ?? post.text;

  const copy = async () => {
    const full = post.hashtags ? `${current}\n\n${post.hashtags}` : current;
    try {
      await navigator.clipboard.writeText(full);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked — user can select manually */ }
  };

  return (
    <div className="card flex flex-col p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="mono-label">{post.platform}</span>
        <span className="flex items-center gap-1">
          {variants.length > 1 && variants.map((_, i) => (
            <button key={i} onClick={() => { setIdx(i); setEditing(false); }}
              className={`mono-label h-5 w-5 border text-[9px] transition ${i === idx ? "border-acid/50 !text-acid" : "border-line hover:border-ink-dim"}`}>
              {i + 1}
            </button>
          ))}
        </span>
      </div>
      {editing ? (
        <>
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={4}
            className="w-full resize-y border border-acid/40 bg-transparent p-2 text-sm outline-none" />
          <div className="mt-2 flex gap-2">
            <button onClick={() => { onSave(draft.trim()); setEditing(false); setIdx(0); }} disabled={!draft.trim()}
              className="mono-label border border-acid/50 bg-acid/10 px-2 py-1 !text-acid disabled:opacity-40">SAVE</button>
            <button onClick={() => setEditing(false)} className="mono-label border border-line px-2 py-1">CANCEL</button>
          </div>
        </>
      ) : (
        <p className="flex-1 text-sm text-ink">{current}</p>
      )}
      {post.hashtags && !editing && (
        <p className="mt-2 text-xs text-acid/80">{post.hashtags}</p>
      )}
      {!editing && (
        <div className="mt-3 flex gap-2">
          <button onClick={copy}
            className={`mono-label border px-2.5 py-1 transition ${copied ? "border-acid/50 !text-acid" : "border-line hover:border-acid/40 hover:!text-acid"}`}>
            {copied ? "✓ COPIED" : "⧉ COPY"}
          </button>
          <button onClick={() => { setDraft(current); setEditing(true); }}
            className="mono-label border border-line px-2.5 py-1 transition hover:border-ink-dim hover:text-ink">
            ✎ EDIT
          </button>
        </div>
      )}
    </div>
  );
}

function StagedBadge() {
  return (
    <span className="mono-label absolute left-2 top-2 border border-coral/60 bg-black/70 px-2 py-0.5 !text-coral backdrop-blur-sm">
      ≈ AI-STAGED
    </span>
  );
}

function ReelPlayer({ src }: { src: string }) {
  // Live reels are mp4; the mock reel is an animated SVG that plays in <img>.
  const isVideo = !src.startsWith("data:image/");
  return isVideo ? (
    <video controls loop playsInline src={src} className="max-h-72 w-40 shrink-0 border border-line bg-black object-contain" />
  ) : (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="reel preview" className="max-h-72 w-40 shrink-0 border border-line object-cover" />
  );
}

function AudioRow({ label, caption, src, action }: { label: string; caption: string; src: string; action?: React.ReactNode }) {
  return (
    <div className="card flex flex-col gap-2 p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="mono-label !text-ink">{label}</span>
        {action}
      </div>
      <p className="line-clamp-1 text-xs italic text-ink-dim">“{caption}”</p>
      <audio controls src={src} className="mt-1 h-9 w-full" />
    </div>
  );
}

function Icon({ name }: { name: string }) {
  const common = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const paths: Record<string, React.ReactNode> = {
    radar: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /><path d="M12 12 18 5" /></>,
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
    sparkles: <><path d="M12 3v4M12 17v4M3 12h4M17 12h4" /><path d="m6 6 2 2M16 16l2 2M18 6l-2 2M8 16l-2 2" /></>,
    pen: <><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></>,
    image: <><rect x="3" y="3" width="18" height="18" rx="1" /><circle cx="9" cy="9" r="2" /><path d="m21 15-5-5L5 21" /></>,
    hex: <path d="M12 2 21 7v10l-9 5-9-5V7Z" />,
    mic: <><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10a7 7 0 0 0 14 0M12 19v3" /></>,
    music: <><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></>,
    film: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4" /></>,
    eye: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></>,
  };
  return <svg {...common}>{paths[name] ?? paths.sparkles}</svg>;
}

/* ---------------------------- download kit ---------------------------- */

async function downloadKit(kit: LaunchKit) {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  const md = `# ${kit.plan.brand} — Campaign Kit

## Angle
${kit.plan.positioning}

${(kit.trends ?? []).length > 0 ? `## Trend hooks\n${kit.trends.map((t) => `- **${t.topic}** (${t.source}): ${t.hook}`).join("\n")}\n` : ""}
## Landing
**${kit.headline}**
${kit.subhead}

${kit.body}

CTA: ${kit.cta}

## Social
${kit.social.map((s) => `### ${s.platform}\n${s.text}`).join("\n\n")}

${kit.audioUrl ? `## Voiceover script\n${kit.plan.adScript}\n` : ""}
## Palette
${kit.plan.palette.join(", ")}

${kit.critique ? `## Review\nScore ${kit.critique.score}/100 — ${kit.critique.notes}` : ""}

${(kit.warnings ?? []).length > 0 ? `## ⚠ Heads-up\n${kit.warnings.map((w) => `- ${w}`).join("\n")}` : ""}
`;
  zip.file(`${slug(kit.plan.brand)}/campaign.md`, md);
  await addAsset(zip, `${slug(kit.plan.brand)}/hero`, kit.heroUrl);
  await addAsset(zip, `${slug(kit.plan.brand)}/logo`, kit.logoUrl);
  await addAsset(zip, `${slug(kit.plan.brand)}/voiceover`, kit.audioUrl);
  await addAsset(zip, `${slug(kit.plan.brand)}/music`, kit.musicUrl);
  await addAsset(zip, `${slug(kit.plan.brand)}/reel`, kit.videoUrl);
  const blob = await zip.generateAsync({ type: "blob" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${slug(kit.plan.brand)}-campaign.zip`;
  a.click();
  URL.revokeObjectURL(a.href);
}

type Zip = InstanceType<typeof import("jszip")>;
async function addAsset(zip: Zip, path: string, url: string | null) {
  if (!url) return;
  try {
    const res = await fetch(url);
    const blob = await res.blob();
    const ext = (blob.type.split("/")[1] || "bin").split("+")[0];
    zip.file(`${path}.${ext}`, blob);
  } catch { /* skip unfetchable asset */ }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "brand";
