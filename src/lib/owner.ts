import crypto from "node:crypto";

// ───────────────────────────────────────────────────────────────────────────
// Anonymous ownership. Each browser gets an unguessable uuid in an httpOnly
// cookie; runs are scoped to it. No accounts, no personal data — just "your
// campaigns are yours". Real auth can replace this later without a schema
// change (the owner column simply starts holding user ids).
// ───────────────────────────────────────────────────────────────────────────

const COOKIE = "ts_owner";
const MAX_AGE = 60 * 60 * 24 * 365; // 1 year

export function readOwner(req: Request): string | null {
  const cookie = req.headers.get("cookie") ?? "";
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f-]{36})`, "i"));
  return m ? m[1] : null;
}

/** Existing owner, or a fresh one plus the Set-Cookie header to persist it. */
export function ensureOwner(req: Request): { owner: string; setCookie?: string } {
  const existing = readOwner(req);
  if (existing) return { owner: existing };
  const owner = crypto.randomUUID();
  return {
    owner,
    setCookie: `${COOKIE}=${owner}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; SameSite=Lax`,
  };
}

/** May this request mutate this run? Legacy rows (no owner) stay editable. */
export function canMutate(req: Request, runOwner: string | null): boolean {
  if (!runOwner) return true;
  return readOwner(req) === runOwner;
}
