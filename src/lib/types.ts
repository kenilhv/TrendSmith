// ───────────────────────────────────────────────────────────────────────────
// §5 Integration contract — the law both frontend (Kenil) and backend (Aarsh)
// code against. Changes here happen together, never silently.
// ───────────────────────────────────────────────────────────────────────────

export type SocialPost = {
  platform: "X" | "LinkedIn" | "Instagram";
  text: string;
  // 2 alternative takes — real posting workflows pick from options, not verdicts.
  alts?: string[];
  hashtags?: string;
};

export type Plan = {
  brand: string;
  positioning: string;
  palette: string[]; // hex values, 3–5
  imagePrompt: string;
  logoPrompt: string;
  adScript: string;
  musicPrompt: string;
};

export type Critique = {
  score: number; // 0–100 brand-consistency
  notes: string;
  revisedAsset: "copy" | "image" | "logo" | null;
};

// A trend the Scout found and matched to the product: the raw topic plus the
// hook — how this product rides that trend in a post.
export type Trend = {
  topic: string;
  hook: string;
  source: string; // "google-trends" | "reddit" | "evergreen"
};

// What the Site Scout pulls from the user's own website so the pipeline works
// from their real brand instead of inventing one.
export type SiteProfile = {
  url: string;
  name: string;
  description: string;
  products: string[];
  tone: string;
  logoUrl: string | null; // their actual logo (remote; ingested during the run)
  imageUrl: string | null; // og:image / hero
  palette: string[]; // theme-color hints
};

export type LaunchKit = {
  plan: Plan;
  site: SiteProfile | null;
  trends: Trend[];
  headline: string;
  subhead: string;
  body: string;
  cta: string;
  social: SocialPost[];
  heroUrl: string | null;
  logoUrl: string | null;
  audioUrl: string | null;
  musicUrl: string | null;
  imageAlt?: string;
  videoUrl: string | null;
  reelSpec: ReelSpec | null;
  critique: Critique | null;
  // Honest-tooling notes: set when a visual could NOT be fidelity-locked to
  // the client's real product (no reference photo, or the image-to-video
  // backend fell back to text-to-video). Shown prominently in the UI.
  warnings: string[];
};

// The reel is COMPOSED, not generated: like a video editor, we take the real
// assets (product photo, logo, copy, palette, jingle) and assemble them into
// a 9:16 motion-graphics ad client-side. Pure data — no video model, no cost,
// and the product is pixel-exact because it IS the product photo.
export type ReelSpec = {
  brand: string;
  headline: string;
  subhead: string;
  cta: string;
  palette: string[];
  hook: string; // the trend hook that opens the reel
  productImage: string; // real product photo (or the fidelity-locked hero)
  logoUrl: string | null;
  musicUrl: string | null;
  staged: boolean; // true when the only visual available was an AI-staged hero
};

// Extras are opt-in: the default pipeline is trends → plan → copy + hero →
// critique. details carries product/collection specs pasted by the user.
export type RunOptions = {
  details?: string;
  url?: string; // user's website — triggers the Site Scout stage
  imageUrl?: string; // the client's real product photo — visuals run image-to-image so the design is never altered
  logo?: boolean;
  voice?: boolean;
  music?: boolean;
  reel?: boolean; // 5s vertical product ad video (wan2.6 on GMI)
};

export type AgentId =
  | "site"
  | "trends"
  | "director"
  | "copy"
  | "image"
  | "logo"
  | "voice"
  | "music"
  | "reel"
  | "critic";

export type AgentStatus = "idle" | "working" | "done" | "error";

export type Provider = "GMI" | "Nebius" | "web" | "mock";

// Newline-delimited JSON events streamed from POST /api/run so the UI feed is live.
export type AgentEvent =
  | {
      type: "status";
      agent: AgentId;
      status: AgentStatus;
      provider?: Provider;
      note?: string;
    }
  | { type: "asset"; key: keyof LaunchKit; value: unknown; provider: Provider }
  | { type: "log"; agent: AgentId; message: string }
  | { type: "done"; kit: LaunchKit }
  | { type: "cancelled" }
  | { type: "error"; agent?: AgentId; message: string };

// A run is the durable unit of work: created by POST /api/runs, executed by
// the in-process runner, replayable via GET /api/runs/[id]/events.
export type RunStatus = "queued" | "running" | "done" | "error" | "cancelled";

export type RunSummary = {
  id: string;
  brief: string;
  status: RunStatus;
  brand: string | null;
  score: number | null;
  createdAt: number;
};

// The copywriter's structured output (subset of LaunchKit text fields).
export type CopyResult = {
  headline: string;
  subhead: string;
  body: string;
  cta: string;
  social: SocialPost[];
  imageAlt?: string; // accessibility + IG SEO alt text for the hero
};

// Generic wrapper every inference helper returns so the UI can attribute work.
export type Produced<T> = {
  value: T;
  provider: Provider;
};
