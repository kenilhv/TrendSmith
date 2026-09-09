# ⚡ Trendsmith

**Your product. Today's trends. Ready-to-post campaigns.**

Trendsmith is an AI creative studio for people who already have a product and need
content for it — designers, indie brands, marketers. Paste a product (or just your
website link), and a pipeline of specialist AI agents scouts what's trending in your
category *right now*, shapes a campaign angle, writes platform-native posts, renders
visuals that keep your product **pixel-exact**, and reviews its own work before you
ever see it.

Built end-to-end on **[GMI Cloud](https://www.gmicloud.ai)** — one API key drives
the LLM (DeepSeek-V3), image generation (Seedream), text-to-speech (Inworld), and
music (MiniMax). Ships with a Dockerfile that builds it into a single
self-contained container.

---

## Why this exists

Template tools don't know your brand. Generative tools redraw your product into
something you don't sell. And neither knows what the internet cares about *today*.

Trendsmith's answer is a pipeline with three rules:

1. **Work from the real brand.** Given your URL, it pulls your actual name, story,
   products, tone, and logo — it never invents a brand you didn't ask for.
2. **Never redesign the product.** Visuals run image-to-image from your real
   product photo. When perfect fidelity can't be guaranteed, the UI says so
   honestly instead of hoping you won't notice.
3. **Ride the trend, don't copy it.** The Trend Scout searches live sources for
   how *your category* is being marketed right now, then adapts those styles
   uniquely to your product.

## What a run produces

| Asset | Details |
|---|---|
| **Campaign plan** | Angle, positioning, palette — built on your real brand |
| **Trend hooks** | 3 current marketing styles for your category, each with a concrete adaptation |
| **Landing copy** | Headline, subhead, body, CTA — hand-editable in place |
| **Social posts** | X, LinkedIn, Instagram — each with 2 alternative takes, a platform-tuned hashtag block, and one-click copy |
| **Hero visual** | Product-faithful via image-to-image; downloadable in 4:5, 9:16, 1:1, 16:9 |
| **Alt text** | Accessibility + SEO description of the hero |
| **Review score** | The Art Director agent critiques the kit and auto-revises the weakest asset once |
| *Optional extras* | Logo (reuses yours if found), voiceover ad, 10s jingle, 8s vertical **reel** |

Everything is revisable per-asset after the run: hit **⟳ REVISE** on any asset,
type a note ("make it more gen-z"), and only that asset regenerates as a new
version — the rest of the kit is never gambled on a re-run.

## The pipeline

```mermaid
flowchart LR
    A["🌐 Site Scout<br/><i>your brand, logo,<br/>products, tone</i>"] --> B["📡 Trend Scout<br/><i>live category<br/>marketing trends</i>"]
    B --> C["✨ Strategist<br/><i>campaign angle</i>"]
    C --> D["✍️ Copywriter<br/><i>posts + variants<br/>+ hashtags</i>"]
    C --> E["🎨 Visual Designer<br/><i>image-to-image,<br/>product locked</i>"]
    C -.optional.-> F["🔷 Logo · 🎙 Voice<br/>🎵 Jingle · 🎬 Reel"]
    D --> G["👁 Art Director<br/><i>score + one<br/>targeted revision</i>"]
    E --> G
    F --> G
```

- **Site Scout** *(runs when a URL is given — pasted anywhere, even inside the brief)*:
  scrapes your site (no headless browser; the URL is screened against a hostname
  denylist for `localhost` and private-IP patterns — a string check that does not
  resolve DNS, so a public hostname pointing at a private address passes, and
  redirects are followed without re-checking each hop), extracts brand name, story,
  products, tone, palette hints, and your real logo, then distills it with one LLM call.
  Product-page `og:image`s become visual references automatically; logo-looking images
  are routed to the logo slot, not the product slot. Those image URLs come from the
  remote page's own markup, and the asset ingester fetches them without applying the
  denylist at all — worth tightening before a fully public deploy.
- **Trend Scout**: classifies the product → targeted searches on Google News RSS and
  Reddit (keys-free, ToS-friendly) for how that category is marketed *today* → distills
  3 adaptable styles. Every layer fails soft to evergreen angles; the pipeline never
  stalls on its newest stage.
- **Strategist**: campaign plan from *your* brand + the trend hooks. If the brief names
  a real product, that name is used verbatim — never replaced.
- **Producers** run in parallel. Copy and hero always; logo/voice/jingle/reel are
  opt-in toggles so the default run stays fast and cheap.
- **Art Director**: scores brand + trend fit 0–100; below threshold (default 85) the
  weakest asset is regenerated once with the critique notes, then re-scored.

## Product fidelity: generate vs compose

The hard rule: **the product must never change.**

- **Stills** run Seedream **image-to-image** with your product photo (uploaded file,
  pasted URL, or scraped from your product page). The fidelity contract leads the
  prompt and ends with: *if the text conflicts with the reference image, the
  reference image wins.* Uploaded photos are inlined as base64 (GMI can't fetch
  localhost).
- **The reel is composed, not generated** — the way a video editor would cut it.
  The server assembles a `ReelSpec` from real components (product photo/hero, logo,
  copy, palette, trend hook, jingle); the browser renders it on a canvas as an
  8-second, 4-scene 9:16 ad (hook → Ken Burns product → message → CTA) and exports
  it to video via `MediaRecorder`, jingle mixed in. Zero video-model cost, zero
  drift — the product scene *is* the photograph. (A generative video path via
  `wan2.6` exists behind `GMI_AI_REEL=true` for comparison demos.)
- **Honesty when fidelity breaks**: if no product photo exists, the kit shows a
  coral **"⚠ HEADS-UP — PRODUCT ACCURACY"** panel and an **"≈ AI-STAGED"** badge on
  the affected visual, with the one-step fix. Mock/demo runs are never flagged.

## Durable by design

Runs are **jobs, not HTTP requests**. Closing the tab, refreshing, or losing your
connection loses nothing:

- **SQLite + Drizzle** (`runs`, `run_events`, `assets`, `gmi_calls`) on a mounted
  volume — one container, zero ops, self-migrating on boot.
- **Event sourcing**: every agent event is appended to the run's log.
  `GET /api/runs/[id]/events` replays the full timeline as NDJSON, then live-tails —
  which is what makes the UI refresh-proof (`?run=<id>` rebuilds everything).
- **Asset ingestion**: GMI returns *temporary* URLs. Every produced asset is
  downloaded immediately, stored on disk, versioned, and served forever from
  `/api/assets/[id]`.
- **Call tracing**: every model call (model, latency, success) is recorded per-run
  in `gmi_calls` via AsyncLocalStorage — the raw data for a cost dashboard.
- **Cancellation**: `■ CANCEL` marks the run in the DB and stops it at the next
  stage boundary. Runs interrupted by a restart are marked honestly instead of
  spinning forever.

## Privacy

Every run is scoped to an **anonymous per-browser owner cookie** (unguessable
UUID, httpOnly — no accounts, no personal data). Listing and mutating
(revise / edit / cancel) are owner-only. Reading a run by its direct URL is open
on purpose: run ids are unguessable UUIDs, so a link is private until you share it.

## Quickstart

```bash
npm install
npm run dev        # http://localhost:3000
```

**Zero-key demo:** leave `GMI_API_KEY` unset and everything runs in **mock mode** —
polished canned assets, no network, no cost. This is also the guaranteed fallback:
any live call that fails degrades to mock instead of killing the run.

**Go live:** create `.env.local`:

```bash
GMI_API_KEY=your-gmi-key        # one key: LLM + image + TTS + music
NEBIUS_API_KEY=optional         # text-only LLM fallback
```

### Environment reference

| Variable | Default | Purpose |
|---|---|---|
| `GMI_API_KEY` / `GMI_MAAS_API_KEY` | — | The one key. Unset = mock mode |
| `NEBIUS_API_KEY` | — | Optional LLM fallback (text only) |
| `DATA_DIR` | `./data` | SQLite + ingested assets (mount a volume in prod) |
| `CRITIQUE_THRESHOLD` | `85` | Score below which the critic triggers a revision |
| `GMI_LLM_MODEL` | `deepseek-ai/DeepSeek-V3-0324` | Chat model |
| `GMI_IMAGE_MODEL` | `seedream-4-0-250828` | Image model (text + image-to-image) |
| `GMI_TTS_MODEL` | `inworld-tts-1.5-mini` | Voiceover model |
| `GMI_MUSIC_MODEL` | `minimax-music-2.5` | Jingle model |
| `GMI_TTS_VOICE` | `Ashley` | Voiceover voice |
| `GMI_FAST_MUSIC` | — | `true` = instant mock jingle (fast demos) |
| `GMI_AI_REEL` | — | `true` = also generate an AI video reel (wan2.6) |
| `GMI_MAAS_LLM_URL` / `GMI_MAAS_BASE_URL` | GMI defaults | Endpoint overrides (injected by AgentBox) |

## API

### Campaigns (v2 — durable, owner-scoped)

| Route | Body | Returns |
|---|---|---|
| `POST /api/runs` | `{ brief, details?, url?, imageUrl?, logo?, voice?, music?, reel? }` | `{ id }` — executes server-side, detached from the request |
| `GET /api/runs` | — | your campaigns (owner cookie scoped) |
| `GET /api/runs/[id]` | — | run + final kit |
| `GET /api/runs/[id]/events` | — | **NDJSON** replay + live tail until terminal |
| `POST /api/runs/[id]/revise` | `{ target, note }` | regenerate ONE asset (`copy · image · logo · voice · music`) as a new version |
| `PATCH /api/runs/[id]/kit` | `{ headline?, …, social? }` | persist hand edits |
| `POST /api/runs/[id]/cancel` | — | cancel at the next stage boundary |
| `POST /api/uploads` | multipart `file` | product photo → permanent asset URL |
| `GET /api/assets/[id]` | — | ingested asset (permanent) |
| `GET /api/assets/[id]/rendition?preset=` | — | `portrait` 4:5 · `story` 9:16 · `square` 1:1 · `wide` 16:9 |

### Single-shot endpoints (v1, kept for direct use)

`POST /api/plan · /api/copy · /api/image · /api/logo · /api/voice · /api/music ·
/api/critique · /api/run` — each proves one capability standalone;
`GET /api/status` reports mode and call counts. Every endpoint works in mock mode
and reports which `provider` actually did the work (`GMI · Nebius · web · mock`).

## What a campaign costs

Typical **default run** (trends + plan + copy + hero): ~4 LLM calls + 1 image ≈
**$0.05, ~30s**. With all extras (logo, voiceover, 10s jingle, reel): ≈ **$0.10–0.15** —
the reel itself is **$0** because it's composed client-side, not generated.
Every call's model, latency, and outcome is in the `gmi_calls` table per run.

## Project layout

```
src/
  lib/
    gmi.ts        GMI client: LLM, image (i2i), TTS, music, video + mock assets
    nebius.ts     OpenAI-compatible text fallback
    site.ts       Site Scout: scrape (hostname denylist) + brand distillation
    trends.ts     Trend Scout: classify → category search → adaptable styles
    agents.ts     Strategist, Copywriter, Art Director + asset producers
    runner.ts     The job runner: orchestration, revision, cancellation
    events.ts     Durable event log: append, replay, subscribe
    assets.ts     Asset ingestion, uploads, base64 refs, versioning
    trace.ts      Per-run model-call tracing (AsyncLocalStorage)
    owner.ts      Anonymous per-browser ownership
    db/           SQLite + Drizzle schema, self-migrating bootstrap
  app/
    page.tsx      The studio UI: composer, live pipeline, kit workspace
    reel-studio.tsx  Canvas reel: 4-scene timeline, play + video export
    api/          Route handlers (thin: validate → runner/DB)
tests/            32 tests: JSON extraction, mocks, agents, orchestrator,
                  durable core end-to-end (runs in mock mode, no keys)
```

## Testing

```bash
npm test           # vitest — all suites run keyless in mock mode
npx tsc --noEmit   # strict types
npm run lint
```

## Deploy (AgentBox / Docker)

```bash
docker build -t trendsmith .
docker run -p 3000:3000 -e GMI_API_KEY=... -v trendsmith-data:/app/data trendsmith
```

The Dockerfile produces a standalone Next.js server (native deps compiled for
Alpine). On AgentBox: set `GMI_API_KEY` in the deploy wizard and mount a volume at
`/app/data` so campaigns and assets survive restarts.

## Roadmap

- **Next**: shareable kit pages · cost/trace dashboard (data already collecting) ·
  landing-page example campaign · trend hooks with source links
- **Later**: MP4 reel export + reel templates · collection fan-out (one run → posts
  per item) · persistent Brand Kit · scheduling integrations · real auth +
  per-owner rate limiting (required before a fully public deploy)

---

Built by **Kenil & Aarsh**, on GMI Cloud. Started at the Beta Fund AI Agents
Hackathon; rebuilt into what you're reading.
