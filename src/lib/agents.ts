import {
  gmiChat,
  gmiImage,
  gmiTts,
  gmiMusic,
  extractJson,
  isMock,
  gmiVideo,
  mockImageDataUri,
  mockLogoDataUri,
  mockAudioDataUri,
  mockReelDataUri,
  type ChatMessage,
} from "./gmi";
import { nebiusChat, hasNebius } from "./nebius";
import type {
  Plan,
  CopyResult,
  Critique,
  LaunchKit,
  Produced,
  Provider,
  Trend,
} from "./types";

// ───────────────────────────────────────────────────────────────────────────
// The agent layer. LLM agents (director, copywriter, critic) reason via GMI
// with a Nebius text-only fallback. Asset producers (image/logo/voice/music)
// are GMI-only. Every function returns Produced<T> so the UI can attribute work.
// In mock mode (no GMI key) every function returns polished canned output.
// ───────────────────────────────────────────────────────────────────────────

// Unified chat: GMI primary → Nebius fallback on failure. Returns the provider
// that actually produced the text so the UI badge is honest.
export async function llmChat(
  messages: ChatMessage[],
  opts: { temperature?: number; maxTokens?: number } = {}
): Promise<{ text: string; provider: Provider }> {
  try {
    const text = await gmiChat(messages, opts);
    return { text, provider: "GMI" };
  } catch (gmiErr) {
    if (hasNebius()) {
      try {
        const text = await nebiusChat(messages, opts);
        return { text, provider: "Nebius" };
      } catch {
        /* fall through to throw the original GMI error */
      }
    }
    throw gmiErr;
  }
}

// ── Strategist (planner) ──────────────────────────────────────────────────────
const DIRECTOR_SYSTEM = `You are the Strategist of a social campaign studio.
You get a product brief — often an EXISTING product or collection with its own
name and specs — plus today's trend hooks. Produce a tight campaign plan as
STRICT JSON. IMPORTANT: if the brief names a real product/brand, use that name
verbatim as "brand" — never invent a replacement. Only coin a name when the
brief has none. Weave the trend hooks into the campaign angle.
Return ONLY a JSON object with exactly these keys:
{
  "brand": string,               // the product/brand name (keep the user's if given)
  "positioning": string,         // one punchy sentence: the campaign angle
  "palette": string[],           // 3-5 hex colors that fit the brand, e.g. "#0EA5E9"
  "imagePrompt": string,         // vivid prompt for a hero product image (no text in image)
  "logoPrompt": string,          // prompt for a clean, minimal logo mark
  "adScript": string,            // 25-40 word spoken voiceover ad script, warm and confident
  "musicPrompt": string          // short description of a background jingle mood
}
No markdown, no commentary, no <think>. JSON only.`;

export async function creativeDirector(
  brief: string,
  details = "",
  trends: Trend[] = []
): Promise<Produced<Plan>> {
  if (isMock()) return { value: mockPlan(brief), provider: "mock" };
  const trendBlock =
    trends.length > 0
      ? `\n\nToday's trend hooks:\n${trends.map((t) => `- ${t.topic}: ${t.hook}`).join("\n")}`
      : "";
  const { text, provider } = await llmChat(
    [
      { role: "system", content: DIRECTOR_SYSTEM },
      {
        role: "user",
        content: `Product brief: ${brief}${details ? `\n\nProduct details / collection:\n${details}` : ""}${trendBlock}`,
      },
    ],
    { temperature: 0.9, maxTokens: 900 }
  );
  const raw = extractJson<Partial<Plan>>(text);
  return { value: normalizePlan(raw, brief), provider };
}

function normalizePlan(raw: Partial<Plan>, brief: string): Plan {
  const fallback = mockPlan(brief);
  let palette = Array.isArray(raw.palette)
    ? raw.palette.filter((c) => typeof c === "string" && /^#/.test(c))
    : [];
  if (palette.length < 3) palette = fallback.palette;
  palette = palette.slice(0, 5);
  return {
    brand: (raw.brand || fallback.brand).toString().trim(),
    positioning: (raw.positioning || fallback.positioning).toString().trim(),
    palette,
    imagePrompt: (raw.imagePrompt || fallback.imagePrompt).toString().trim(),
    logoPrompt: (raw.logoPrompt || fallback.logoPrompt).toString().trim(),
    adScript: (raw.adScript || fallback.adScript).toString().trim(),
    musicPrompt: (raw.musicPrompt || fallback.musicPrompt).toString().trim(),
  };
}

// ── Copywriter ────────────────────────────────────────────────────────────────
const COPY_SYSTEM = `You are a world-class social Copywriter.
Given a campaign plan (and trend hooks when provided), write landing copy and
social posts as STRICT JSON. Each social post should ride ONE of the trend
hooks — puns and format-native writing welcome — while staying on brand.
Real posting workflows pick from options: give each platform a primary take
plus 2 genuinely different alternatives (different angle/format, not rewords).
Return ONLY:
{
  "headline": string,            // punchy hero headline (<= 8 words)
  "subhead": string,             // supporting sentence
  "body": string,                // 2-3 sentence value paragraph
  "cta": string,                 // 2-4 word call to action
  "imageAlt": string,            // one-sentence alt text describing the hero product image (accessibility + SEO)
  "social": [                    // exactly 3 platforms
    { "platform": "X", "text": string, "alts": [string, string], "hashtags": string },
    { "platform": "LinkedIn", "text": string, "alts": [string, string], "hashtags": string },
    { "platform": "Instagram", "text": string, "alts": [string, string], "hashtags": string }
  ]
}
"hashtags" is a space-separated block tuned per platform (X: 1-2, LinkedIn: 3,
Instagram: 5-8). Keep hashtags OUT of the post text.
Match the brand voice and positioning. No markdown, no <think>. JSON only.`;

export async function copywriter(
  plan: Plan,
  extraNote?: string,
  trends: Trend[] = []
): Promise<Produced<CopyResult>> {
  if (isMock()) return { value: mockCopy(plan), provider: "mock" };
  const note = extraNote ? `\n\nArt Director revision note: ${extraNote}` : "";
  const trendBlock =
    trends.length > 0
      ? `\n\nTrend hooks to ride (one per post):\n${trends.map((t) => `- ${t.topic}: ${t.hook}`).join("\n")}`
      : "";
  const { text, provider } = await llmChat(
    [
      { role: "system", content: COPY_SYSTEM },
      {
        role: "user",
        content: `Campaign plan:\n${JSON.stringify(plan, null, 2)}${trendBlock}${note}`,
      },
    ],
    { temperature: 0.85, maxTokens: 900 }
  );
  const raw = extractJson<Partial<CopyResult>>(text);
  return { value: normalizeCopy(raw, plan), provider };
}

function normalizeCopy(raw: Partial<CopyResult>, plan: Plan): CopyResult {
  const fallback = mockCopy(plan);
  const social = Array.isArray(raw.social)
    ? raw.social
        .filter((p) => p && typeof p.text === "string")
        .map((p) => ({
          platform: (["X", "LinkedIn", "Instagram"].includes(p.platform as string)
            ? p.platform
            : "X") as CopyResult["social"][number]["platform"],
          text: p.text,
          alts: Array.isArray(p.alts)
            ? p.alts.filter((a) => typeof a === "string" && a.trim()).slice(0, 2)
            : [],
          hashtags: typeof p.hashtags === "string" ? p.hashtags.trim() : "",
        }))
    : [];
  return {
    headline: (raw.headline || fallback.headline).toString().trim(),
    subhead: (raw.subhead || fallback.subhead).toString().trim(),
    body: (raw.body || fallback.body).toString().trim(),
    cta: (raw.cta || fallback.cta).toString().trim(),
    imageAlt: (raw.imageAlt || fallback.imageAlt || "").toString().trim(),
    social: social.length === 3 ? social : fallback.social,
  };
}

// ── Asset producers (GMI-only) ────────────────────────────────────────────────
// When reference images are given (the client's real product photos), the
// prompt gets a hard fidelity clause and seedream runs image-to-image — the
// product design must survive the shoot untouched.
// Fidelity language leads the prompt (models weight early tokens hardest):
// the referenced product must survive the shoot completely untouched.
const FIDELITY =
  "PRODUCT FIDELITY IS THE TOP PRIORITY: the product in the reference image must appear IDENTICAL — same garment/item color, same design, same print/patch at the same size and placement, same materials. Change ONLY the scene, model, lighting, and camera. If the text below describes the product differently from the reference image, THE REFERENCE IMAGE WINS. ";

export async function produceImage(
  prompt: string,
  palette: string[] = [],
  opts: { refImages?: string[] } = {}
): Promise<Produced<string>> {
  if (isMock()) return { value: mockImageDataUri(prompt, palette), provider: "mock" };
  const refs = (opts.refImages ?? []).filter(Boolean);
  try {
    return {
      value: await gmiImage(refs.length > 0 ? FIDELITY + prompt : prompt, {
        refImages: refs,
      }),
      provider: "GMI",
    };
  } catch {
    return { value: mockImageDataUri(prompt, palette), provider: "mock" };
  }
}

export async function produceLogo(
  prompt: string,
  brand = "Launch",
  palette: string[] = []
): Promise<Produced<string>> {
  if (isMock()) return { value: mockLogoDataUri(brand, palette), provider: "mock" };
  try {
    // seedream rejects sizes < 1024; use a square 1024 for the logo mark.
    return { value: await gmiImage(prompt, { size: "1024x1024" }), provider: "GMI" };
  } catch {
    return { value: mockLogoDataUri(brand, palette), provider: "mock" };
  }
}

export async function produceVoice(script: string): Promise<Produced<string>> {
  if (isMock()) return { value: mockAudioDataUri(320), provider: "mock" };
  try {
    return { value: await gmiTts(script), provider: "GMI" };
  } catch {
    return { value: mockAudioDataUri(320), provider: "mock" };
  }
}

// Build a short, valid jingle lyric from the brand so minimax-music has the
// required `lyrics` field even though our brief is product-, not song-, shaped.
// Kept deliberately short — minimax-music's clip length tracks lyric content,
// so one tight verse + chorus keeps the bed to ~20s (see MUSIC_SECONDS).
export function jingleLyrics(plan: Plan): string {
  const tag = plan.positioning.split(/[.—-]/)[0].trim().slice(0, 60);
  return `[Verse]\n${plan.brand}, lead the way\n[Chorus]\n${plan.brand}, launch today\n${tag}`;
}

export async function produceMusic(
  style: string,
  lyrics: string,
  opts: { forceMock?: boolean; seconds?: number } = {}
): Promise<Produced<string>> {
  // The jingle is opt-in, so opting in means the real thing (minimax, slow but
  // worth it). `seconds` keeps the bed as long as the reel it plays under; the
  // mock fallback matches that duration so demo timing is honest too.
  const seconds = opts.seconds ?? 10;
  if (isMock() || opts.forceMock) {
    return { value: mockAudioDataUri(180, seconds), provider: "mock" };
  }
  try {
    return { value: await gmiMusic(style, lyrics, seconds), provider: "GMI" };
  } catch {
    return { value: mockAudioDataUri(180, seconds), provider: "mock" };
  }
}

// ── Reel producer (video) ─────────────────────────────────────────────────────
// A short vertical product ad for stories/reels/shorts. With a reference image
// the product is literally the first frame (image-to-video); without one the
// prompt carries the same fidelity language as the stills.
export async function produceReel(
  plan: Plan,
  opts: { refImage?: string } = {}
): Promise<Produced<string> & { faithful: boolean }> {
  if (isMock()) {
    return { value: mockReelDataUri(plan.brand, plan.palette), provider: "mock", faithful: false };
  }
  const prompt =
    `Vertical 9:16 social media product ad for ${plan.brand}. ${plan.imagePrompt} ` +
    `Slow cinematic camera movement, premium ad energy, no on-screen text.` +
    (opts.refImage
      ? " The product shown in the reference image is the hero — keep its design, print, and colors exactly as they are."
      : ` Show the product exactly as described — do not redesign or invent a different product.`);
  try {
    const { url, usedRef } = await gmiVideo(prompt, { imgUrl: opts.refImage, duration: 5 });
    return { value: url, provider: "GMI", faithful: usedRef };
  } catch {
    return { value: mockReelDataUri(plan.brand, plan.palette), provider: "mock", faithful: false };
  }
}

// ── Art Director (critic) ─────────────────────────────────────────────────────
const CRITIC_SYSTEM = `You are the Art Director, a sharp critic reviewing a FIRST DRAFT.
Given an assembled campaign kit (plan + trend hooks + copy), judge two things:
BRAND CONSISTENCY (does the copy match the positioning and voice?) and TREND
FIT (do the posts actually ride the given hooks, or just name-drop them?).
Return STRICT JSON only:
{
  "score": number,               // 0-100 brand-consistency score
  "notes": string,               // 1-2 sentences: the single biggest weakness, with a concrete fix
  "revisedAsset": "copy" | "image" | "logo" | null  // weakest asset to redo, or null if exceptional
}
Be a tough first-pass critic: reserve scores of 85+ only for truly polished,
fully-consistent kits. A first draft almost always has one weakest asset — name it
in "revisedAsset" (usually "copy") unless the kit is genuinely exceptional.
No markdown, no <think>. JSON only.`;

const CRITIC_REVISED_HINT = `\n\nNOTE: This is the REVISED kit — the weakest asset was just reworked using your earlier notes. Score the improved result; reward the fix if it now reads as one consistent brand.`;

export async function artDirector(
  kit: LaunchKit,
  opts: { revised?: boolean } = {}
): Promise<Produced<Critique>> {
  if (isMock()) return { value: mockCritique(opts.revised), provider: "mock" };
  const summary = {
    plan: kit.plan,
    trends: kit.trends,
    headline: kit.headline,
    subhead: kit.subhead,
    body: kit.body,
    cta: kit.cta,
    social: kit.social,
  };
  const userMsg =
    `Launch kit:\n${JSON.stringify(summary, null, 2)}` +
    (opts.revised ? CRITIC_REVISED_HINT : "");
  const { text, provider } = await llmChat(
    [
      { role: "system", content: CRITIC_SYSTEM },
      { role: "user", content: userMsg },
    ],
    { temperature: 0.4, maxTokens: 500 }
  );
  const raw = extractJson<Partial<Critique>>(text);
  const score = Math.max(
    0,
    Math.min(100, Math.round(Number(raw.score) || 72))
  );
  const allowed = ["copy", "image", "logo"];
  const revisedAsset =
    raw.revisedAsset && allowed.includes(raw.revisedAsset)
      ? (raw.revisedAsset as Critique["revisedAsset"])
      : null;
  return {
    value: {
      score,
      notes: (raw.notes || "Solid and on-brand.").toString().trim(),
      revisedAsset,
    },
    provider,
  };
}

// ───────────────────────────────────────────────────────────────────────────
// Mock generators — polished canned output for zero-key runs and demo fallback.
// ───────────────────────────────────────────────────────────────────────────
export function mockPlan(brief: string): Plan {
  const seed = brief.trim() || "a bold new product";
  const brand = titleCaseBrand(seed);
  return {
    brand,
    positioning: `The effortless way to ${shorten(seed)} — built for people who move fast.`,
    palette: ["#0EA5E9", "#6366F1", "#EC4899", "#F8FAFC"],
    imagePrompt: `Premium product hero shot for ${brand}: ${seed}. Studio lighting, soft gradients, cinematic depth of field, modern and aspirational, no text.`,
    logoPrompt: `Minimal geometric logo mark for ${brand}, clean lines, electric blue to indigo gradient, flat vector, on white.`,
    adScript: `Meet ${brand}. ${capitalize(shorten(seed))}, without the friction. Smarter, faster, beautifully simple. ${brand} — launch like you mean it.`,
    musicPrompt: `Upbeat, optimistic synth-pop bed, warm and modern, building energy, 15 seconds.`,
  };
}

export function mockCopy(plan: Plan): CopyResult {
  const tag = plan.brand.replace(/\s+/g, "");
  return {
    headline: `${plan.brand}: Launch Without Limits`,
    subhead: plan.positioning,
    body: `${plan.brand} brings everything you need into one beautiful, fast experience. Set up in minutes, look like a pro from day one, and let the work feel effortless.`,
    cta: "Get Started Free",
    imageAlt: `Hero product shot of ${plan.brand} in a clean studio setting.`,
    social: [
      {
        platform: "X",
        text: `🚀 Introducing ${plan.brand} — ${plan.positioning} Try it today.`,
        alts: [
          `${plan.brand} just dropped. ${plan.positioning}`,
          `We built the thing we wished existed: ${plan.brand}. ${plan.positioning}`,
        ],
        hashtags: `#${tag} #launch`,
      },
      {
        platform: "LinkedIn",
        text: `Excited to launch ${plan.brand}. ${plan.positioning} We built it for teams who want to move fast without the busywork. Would love your feedback.`,
        alts: [
          `After months of building: ${plan.brand} is live. ${plan.positioning}`,
          `The problem: busywork. The fix: ${plan.brand}. ${plan.positioning}`,
        ],
        hashtags: `#${tag} #productlaunch #building`,
      },
      {
        platform: "Instagram",
        text: `✨ ${plan.brand} is here. ${plan.positioning} Tap the link in bio.`,
        alts: [
          `POV: you found ${plan.brand} before everyone else. Link in bio.`,
          `Save this one. ${plan.brand} — ${plan.positioning}`,
        ],
        hashtags: `#${tag} #launch #new #musthave #discover`,
      },
    ],
  };
}

export function mockCritique(revised = false): Critique {
  if (revised) {
    return {
      score: 92,
      notes:
        "Revision locked the voice to the premium positioning — palette, tone, and CTA now read as one brand. Ship it.",
      revisedAsset: null,
    };
  }
  return {
    score: 74,
    notes:
      "Strong concept, but the social voice drifts more casual than the premium positioning. Tighten the copy to match the brand's confident tone.",
    revisedAsset: "copy",
  };
}

// ── small text helpers ────────────────────────────────────────────────────────
function shorten(s: string, words = 8): string {
  const w = s.replace(/[.?!]+$/, "").split(/\s+/);
  return w.slice(0, words).join(" ");
}
function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function titleCaseBrand(seed: string): string {
  const words = seed.split(/\s+/).filter(Boolean);
  const noun = words.find((w) => w.length > 3) || words[0] || "Nova";
  return capitalize(noun.replace(/[^a-zA-Z]/g, "")) || "Nova";
}
