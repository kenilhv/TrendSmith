import { createRun, listRuns } from "@/lib/runner";
import { isSafeUrl } from "@/lib/site";
import { ensureOwner, readOwner } from "@/lib/owner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Generous but bounded: briefs carry real product descriptions and URLs,
// details carry whole collection specs. Caps exist only to keep abuse and
// LLM cost sane, not to cramp real input.
const MAX_BRIEF = 2000;
const MAX_DETAILS = 10000;

/** Create a run. The run executes in-process, detached from this request. */
export async function POST(req: Request) {
  let brief = "";
  let details = "";
  let url = "";
  let imageUrl = "";
  let logo = false;
  let voice = false;
  let music = false;
  let reel = false;
  try {
    const body = await req.json();
    brief = (body?.brief ?? "").toString().trim();
    details = (body?.details ?? "").toString().trim();
    url = (body?.url ?? "").toString().trim();
    imageUrl = (body?.imageUrl ?? "").toString().trim();
    logo = body?.logo === true;
    voice = body?.voice === true;
    music = body?.music === true;
    reel = body?.reel === true;
  } catch {
    /* fall through to validation */
  }
  if (!brief) {
    return Response.json({ error: "Missing brief" }, { status: 400 });
  }
  if (brief.length > MAX_BRIEF) {
    return Response.json(
      { error: `Brief too long (max ${MAX_BRIEF} chars)` },
      { status: 400 }
    );
  }
  if (details.length > MAX_DETAILS) {
    return Response.json(
      { error: `Details too long (max ${MAX_DETAILS} chars)` },
      { status: 400 }
    );
  }
  if (url) {
    // Accept bare domains ("mybrand.com") — normalize before validating.
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    if (url.length > 300 || !isSafeUrl(url)) {
      return Response.json(
        { error: "Site URL must be a public http(s) address" },
        { status: 400 }
      );
    }
  }
  if (imageUrl) {
    // Uploaded photos arrive as our own /api/assets/<uuid> paths.
    const isLocalAsset = /^\/api\/assets\/[0-9a-f-]{36}$/i.test(imageUrl);
    if (!isLocalAsset && (imageUrl.length > 500 || !isSafeUrl(imageUrl))) {
      return Response.json(
        { error: "Product image URL must be a public http(s) address" },
        { status: 400 }
      );
    }
  }
  const { owner, setCookie } = ensureOwner(req);
  const id = createRun(brief, { details, url, imageUrl, logo, voice, music, reel }, owner);
  const headers: Record<string, string> = {};
  if (setCookie) headers["Set-Cookie"] = setCookie;
  return Response.json({ id }, { status: 201, headers });
}

/** Only the requester's own campaigns — never anyone else's work. */
export async function GET(req: Request) {
  return Response.json({ runs: listRuns(readOwner(req)) });
}
