import { extractJson, isMock } from "./gmi";
import type { ChatMessage } from "./gmi";
import type { Produced, Provider, SiteProfile } from "./types";

// ───────────────────────────────────────────────────────────────────────────
// Site Scout. Given the user's website, pull what a marketer would otherwise
// retype: brand name, story, products, tone — plus the real logo and hero
// image URLs. Plain fetch + tag extraction (no headless browser, no keys),
// then one LLM call to distill the page into a usable brand profile.
// ───────────────────────────────────────────────────────────────────────────

const FETCH_TIMEOUT = 10_000;
const MAX_HTML = 600_000; // bytes of HTML we bother reading
const MAX_TEXT = 3_500; // chars of page text handed to the LLM

/** Reject anything that could point the server at itself or the LAN. */
export function isSafeUrl(input: string): boolean {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^127\.|^10\.|^0\.|^169\.254\.|^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === "::1" ||
    host === "[::1]"
  ) {
    return false;
  }
  return true;
}

const pick = (html: string, res: RegExp[]): string => {
  for (const re of res) {
    const m = html.match(re);
    if (m) {
      // First non-empty capture group (quoted and unquoted variants).
      const v = m.slice(1).find((g) => g);
      if (v) return decodeEntities(v.trim());
    }
  }
  return "";
};

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

// Real-world HTML uses quoted AND unquoted attribute values
// (<meta property=og:image content=https://…>) — match both.
const CONTENT = `content=(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`;
const meta = (name: string) => [
  new RegExp(
    `<meta[^>]+(?:property|name)=["']?${name}["']?[^>]*?${CONTENT}`,
    "i"
  ),
  new RegExp(
    `<meta[^>]+${CONTENT}[^>]*?(?:property|name)=["']?${name}["']?`,
    "i"
  ),
];

export type ScrapedSite = {
  url: string;
  title: string;
  description: string;
  siteName: string;
  logoUrl: string | null;
  imageUrl: string | null;
  themeColor: string | null;
  text: string;
};

export async function scrapeSite(url: string): Promise<ScrapedSite> {
  if (!isSafeUrl(url)) throw new Error("URL must be a public http(s) address");
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; TrendsmithBot/1.0)",
      Accept: "text/html,application/xhtml+xml",
    },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`Site returned ${res.status}`);
  const html = (await res.text()).slice(0, MAX_HTML);
  const base = new URL(res.url || url);
  const abs = (u: string | null): string | null => {
    if (!u) return null;
    try {
      return new URL(u, base).toString();
    } catch {
      return null;
    }
  };

  // Logo: prefer the crisp app icons brands actually maintain.
  const logo =
    pick(html, [
      /<link[^>]+rel=["']apple-touch-icon(?:-precomposed)?["'][^>]+href=["']([^"']+)["']/i,
      /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']apple-touch-icon(?:-precomposed)?["']/i,
      ...meta("og:logo"),
      /<link[^>]+rel=["'](?:shortcut )?icon["'][^>]+href=["']([^"']+)["']/i,
      /<link[^>]+href=["']([^"']+)["'][^>]+rel=["'](?:shortcut )?icon["']/i,
    ]) || null;

  // Visible text: drop script/style/nav noise, collapse whitespace.
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TEXT);

  // Product image: JSON-LD Product schema first (e-commerce pages carry the
  // real product photo there), then og:image/twitter:image. An "image" whose
  // filename screams logo/icon is routed to the logo slot instead — using a
  // store's logo as the product reference would be worse than no reference.
  const jsonLdImage = pick(html, [
    /"image"\s*:\s*\[\s*"(https?:[^"]+)"/i,
    /"image"\s*:\s*"(https?:[^"]+)"/i,
  ]);
  const metaImage = pick(html, [...meta("og:image"), ...meta("twitter:image")]);
  const looksLikeLogo = (u: string) => /logo|favicon|icon|sticky/i.test(u.split("/").pop() || "");
  let imageUrl: string | null = null;
  let extraLogo: string | null = null;
  for (const cand of [jsonLdImage, metaImage]) {
    if (!cand) continue;
    if (looksLikeLogo(cand)) extraLogo = extraLogo || cand;
    else if (!imageUrl) imageUrl = cand;
  }

  return {
    url: base.toString(),
    title: pick(html, [/<title[^>]*>([^<]+)<\/title>/i]),
    description: pick(html, [...meta("description"), ...meta("og:description")]),
    siteName: pick(html, [...meta("og:site_name"), ...meta("og:title")]),
    logoUrl: abs(logo || extraLogo),
    imageUrl: abs(imageUrl),
    themeColor: pick(html, [...meta("theme-color")]) || null,
    text: decodeEntities(text),
  };
}

const SCOUT_SYSTEM = `You are a Brand Scout. You get the scraped content of a company's website.
Distill it into a brand profile as STRICT JSON:
{
  "name": string,            // the brand/company name as the site presents it
  "description": string,     // 1-2 sentences: what they sell and for whom
  "products": string[],      // up to 6 concrete products/collections named on the page
  "tone": string             // 3-6 words describing the brand voice (e.g. "playful, bold, gen-z")
}
Use ONLY what the page says — no inventions. No markdown, no <think>. JSON only.`;

const MOCK_PROFILE: SiteProfile = {
  url: "https://example-brand.shop",
  name: "Nova Threads",
  description:
    "An indie apparel studio selling small-batch graphic tees and hoodies for people who like their basics loud.",
  products: ["Constellation tee collection", "Midnight hoodie", "Analog cap"],
  tone: "playful, confident, a little nerdy",
  logoUrl: null,
  imageUrl: null,
  palette: ["#0EA5E9"],
};

export async function siteScout(
  url: string,
  llm: (
    messages: ChatMessage[],
    opts?: { temperature?: number; maxTokens?: number }
  ) => Promise<{ text: string; provider: Provider }>
): Promise<Produced<SiteProfile>> {
  if (isMock()) return { value: { ...MOCK_PROFILE, url }, provider: "mock" };

  const scraped = await scrapeSite(url);
  const base: SiteProfile = {
    url: scraped.url,
    name: scraped.siteName || scraped.title,
    description: scraped.description,
    products: [],
    tone: "",
    logoUrl: scraped.logoUrl,
    imageUrl: scraped.imageUrl,
    palette: scraped.themeColor ? [scraped.themeColor] : [],
  };

  try {
    const { text, provider } = await llm(
      [
        { role: "system", content: SCOUT_SYSTEM },
        {
          role: "user",
          content:
            `URL: ${scraped.url}\nTitle: ${scraped.title}\nMeta description: ${scraped.description}\n` +
            `Site name: ${scraped.siteName}\n\nPage text:\n${scraped.text}`,
        },
      ],
      { temperature: 0.3, maxTokens: 500 }
    );
    const raw = extractJson<Partial<SiteProfile>>(text);
    return {
      value: {
        ...base,
        name: (raw.name || base.name || "").toString().trim(),
        description: (raw.description || base.description || "").toString().trim(),
        products: Array.isArray(raw.products)
          ? raw.products.filter((p) => typeof p === "string").slice(0, 6)
          : [],
        tone: (raw.tone || "").toString().trim(),
      },
      provider,
    };
  } catch {
    // Distillation is a bonus — the raw scrape alone is still useful context.
    return { value: base, provider: "mock" };
  }
}

/** Compact block injected into downstream agent prompts. */
export function siteContextBlock(site: SiteProfile): string {
  const lines = [
    `Brand (from their website ${site.url}):`,
    `- Name: ${site.name}`,
    site.description && `- What they sell: ${site.description}`,
    site.products.length > 0 && `- Products: ${site.products.join("; ")}`,
    site.tone && `- Voice: ${site.tone}`,
  ].filter(Boolean);
  return lines.join("\n");
}
