import { extractJson, isMock } from "./gmi";
import type { Plan, Produced, Trend } from "./types";
import type { ChatMessage } from "./gmi";

// ───────────────────────────────────────────────────────────────────────────
// Trend Scout. Pulls live trending topics from free public sources (no keys,
// no scraping-ToS gray zones), then the LLM picks the few that actually fit
// the product and turns each into a usable hook. Every layer fails soft:
// no network → evergreen angles; bad LLM output → raw topics.
// ───────────────────────────────────────────────────────────────────────────

const TRENDS_RSS = "https://trends.google.com/trending/rss?geo=US";
const REDDIT_TOP = "https://www.reddit.com/r/popular/top.json?limit=25&t=day";
const FETCH_TIMEOUT = 6_000;

export type RawTrend = { topic: string; source: string };

async function fromGoogleTrends(): Promise<RawTrend[]> {
  const res = await fetch(TRENDS_RSS, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
    headers: { "User-Agent": "trendsmith/1.0" },
  });
  if (!res.ok) throw new Error(`trends rss ${res.status}`);
  const xml = await res.text();
  const topics = [...xml.matchAll(/<title>(?:<!\[CDATA\[)?([^<\]]+)/g)]
    .map((m) => m[1].trim())
    .filter((t) => t && !/trending/i.test(t))
    .slice(0, 20);
  return topics.map((topic) => ({ topic, source: "google-trends" }));
}

async function fromReddit(): Promise<RawTrend[]> {
  const res = await fetch(REDDIT_TOP, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
    headers: { "User-Agent": "trendsmith/1.0 (trend scout)" },
  });
  if (!res.ok) throw new Error(`reddit ${res.status}`);
  const data = await res.json();
  const posts: { data?: { title?: string } }[] = data?.data?.children ?? [];
  return posts
    .map((p) => p.data?.title?.trim() || "")
    .filter(Boolean)
    .slice(0, 20)
    .map((topic) => ({ topic, source: "reddit" }));
}

/** Best-effort live signal; both sources down → empty list (LLM goes evergreen). */
export async function fetchRawTrends(): Promise<RawTrend[]> {
  const results = await Promise.allSettled([fromGoogleTrends(), fromReddit()]);
  const merged: RawTrend[] = [];
  for (const r of results) if (r.status === "fulfilled") merged.push(...r.value);
  return merged;
}

// ── Category-aware search ───────────────────────────────────────────────────
// The scout first classifies the product ("glow tees" → apparel/streetwear),
// then searches how THAT category is being marketed right now — news + social
// chatter — instead of skimming generic trending topics.

const CLASSIFY_SYSTEM = `You classify a product for marketing-trend research.
Return STRICT JSON only:
{
  "category": string,          // the product's marketing category, e.g. "t-shirt / streetwear apparel"
  "queries": [string, string]  // 2 short web search queries to find CURRENT marketing/content trends for this category, e.g. "t-shirt brand marketing trends" and "streetwear social media content ideas"
}
No markdown, no <think>. JSON only.`;

async function fromGoogleNews(query: string): Promise<RawTrend[]> {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
    headers: { "User-Agent": "trendsmith/1.0" },
  });
  if (!res.ok) throw new Error(`news rss ${res.status}`);
  const xml = await res.text();
  return [...xml.matchAll(/<title>(?:<!\[CDATA\[)?([^<\]]+)/g)]
    .map((m) => m[1].trim())
    .filter((t) => t && !/^Google News/i.test(t))
    .slice(0, 12)
    .map((topic) => ({ topic, source: "news" }));
}

async function fromRedditSearch(query: string): Promise<RawTrend[]> {
  const url = `https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&sort=top&t=month&limit=12`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
    headers: { "User-Agent": "trendsmith/1.0 (trend scout)" },
  });
  if (!res.ok) throw new Error(`reddit search ${res.status}`);
  const data = await res.json();
  const posts: { data?: { title?: string } }[] = data?.data?.children ?? [];
  return posts
    .map((p) => p.data?.title?.trim() || "")
    .filter(Boolean)
    .map((topic) => ({ topic, source: "reddit" }));
}

/** Category-targeted signal; every source fails soft. */
export async function fetchCategoryTrends(queries: string[]): Promise<RawTrend[]> {
  const jobs = queries.flatMap((q) => [fromGoogleNews(q), fromRedditSearch(q)]);
  const results = await Promise.allSettled(jobs);
  const merged: RawTrend[] = [];
  for (const r of results) if (r.status === "fulfilled") merged.push(...r.value);
  // Dedup near-identical titles, cap the prompt size.
  const seen = new Set<string>();
  return merged
    .filter((t) => {
      const k = t.topic.toLowerCase().slice(0, 60);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 30);
}

const SCOUT_SYSTEM = `You are a Trend Scout for a social media studio.
You get a product, its marketing category, and CURRENT signals: headlines and
posts about how that category is being marketed right now.
Distill 3 marketing styles/formats that are working in this category TODAY —
a content format, an aesthetic, a copy style, a meme structure — and for each
write the hook: one punchy sentence describing how THIS product adapts that
style uniquely (a pun, a moment, a format). Never copy a competitor's campaign;
adapt the pattern. If the signals are thin, fall back to proven evergreen
formats for the category and set source to "evergreen".
Return STRICT JSON only:
{ "trends": [ { "topic": string, "hook": string, "source": string } ] }
"topic" is the style/format name (short). "source" is "news" | "reddit" |
"google-trends" | "evergreen" — whichever the signal came from.
Exactly 3 entries. No markdown, no <think>. JSON only.`;

const MOCK_TRENDS: Trend[] = [
  {
    topic: "Sunday reset routines",
    hook: "Frame the product as the centerpiece of a #SundayReset — calm, organized, ready for the week.",
    source: "evergreen",
  },
  {
    topic: "Deinfluencing",
    hook: "Lean into 'the only one you actually need' — anti-hype positioning that reads as honesty.",
    source: "evergreen",
  },
  {
    topic: "POV storytelling",
    hook: "A first-person POV clip: the moment the product quietly saves the day.",
    source: "evergreen",
  },
];

/**
 * The full scout, category-aware:
 *   1. classify the product → category + targeted search queries (1 LLM call)
 *   2. search how that category is being marketed right now (news + reddit;
 *      generic Google Trends topics only as backup signal)
 *   3. distill 3 styles the product can adapt uniquely (1 LLM call)
 * `llm` is injected so this module stays testable and free of the GMI/Nebius
 * fallback plumbing.
 */
export async function trendScout(
  brief: string,
  details: string,
  llm: (
    messages: ChatMessage[],
    opts?: { temperature?: number; maxTokens?: number }
  ) => Promise<{ text: string; provider: Produced<Plan>["provider"] }>
): Promise<Produced<Trend[]>> {
  if (isMock()) return { value: MOCK_TRENDS, provider: "mock" };

  // 1. What category is this, and what should we search for?
  let category = "";
  let queries: string[] = [];
  try {
    const { text } = await llm(
      [
        { role: "system", content: CLASSIFY_SYSTEM },
        { role: "user", content: `Product: ${brief}\n${details ? `Details:\n${details.slice(0, 800)}` : ""}` },
      ],
      { temperature: 0.3, maxTokens: 200 }
    );
    const parsed = extractJson<{ category?: string; queries?: string[] }>(text);
    category = (parsed.category || "").toString().trim();
    queries = Array.isArray(parsed.queries)
      ? parsed.queries.filter((q) => typeof q === "string" && q.trim()).slice(0, 2)
      : [];
  } catch {
    /* classification is best-effort — generic sources still work below */
  }

  // 2. Category-targeted signals first; generic trending topics as backup.
  const [targeted, generic] = await Promise.all([
    queries.length > 0 ? fetchCategoryTrends(queries) : Promise.resolve([]),
    fetchRawTrends(),
  ]);
  const raw = [...targeted, ...generic.slice(0, 10)];
  const topicList =
    raw.length > 0
      ? raw.map((t) => `- [${t.source}] ${t.topic}`).join("\n")
      : "(no live signals available — use evergreen formats for the category)";

  try {
    const { text, provider } = await llm(
      [
        { role: "system", content: SCOUT_SYSTEM },
        {
          role: "user",
          content:
            `Product: ${brief}\n${details ? `Details / collection:\n${details}\n` : ""}` +
            `${category ? `Category: ${category}\n` : ""}\nCurrent signals (how this category is being marketed):\n${topicList}`,
        },
      ],
      { temperature: 0.7, maxTokens: 600 }
    );
    const parsed = extractJson<{ trends?: Partial<Trend>[] }>(text);
    const trends = (parsed.trends ?? [])
      .filter((t) => t && typeof t.topic === "string" && typeof t.hook === "string")
      .slice(0, 3)
      .map((t) => ({
        topic: t.topic!.trim(),
        hook: t.hook!.trim(),
        source: (t.source || "evergreen").toString(),
      }));
    if (trends.length === 0) throw new Error("scout returned no usable trends");
    return { value: trends, provider };
  } catch {
    // LLM or parsing failed — fall back to raw topics or evergreen angles so
    // the pipeline never stalls on its newest, least critical stage.
    if (raw.length > 0) {
      return {
        value: raw.slice(0, 3).map((t) => ({
          topic: t.topic,
          hook: `Tie the post to "${t.topic}" while it's peaking today.`,
          source: t.source,
        })),
        provider: "mock",
      };
    }
    return { value: MOCK_TRENDS, provider: "mock" };
  }
}
