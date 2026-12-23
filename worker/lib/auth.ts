import { fromBase64Url, sha256Hex, timingSafeEqualStr, toBase64Url } from "./ids";

export type ApiKeyScope = "admin" | "project:manage" | "project:upload";

export interface Actor {
  kind: "master" | "api_key" | "cookie";
  keyId: string;
  scope: ApiKeyScope;
  projectId: string | null;
}

export interface ProjectRow {
  id: string;
  slug: string;
  title: string;
  mark: string;
  subtitle: string;
  brief_json: string;
  pin_code: string;
  pin_version: number;
  pin_required: number;
  allow_guest_comments: number;
  status: "active" | "expired" | "purged";
  expires_at: number;
  purge_grace_days: number;
  is_protected: number;
  storage_bytes: number;
  created_at: number;
  updated_at: number;
}

interface AuthorCookiePayload {
  role: ApiKeyScope;
  keyId: string;
  projectId: string | null;
  exp: number;
}

interface PinCookiePayload {
  slug: string;
  pinVersion: number;
  exp: number;
}

const AUTHOR_COOKIE_NAME = "dd_author";
const PIN_COOKIE_PREFIX = "dd_pin_";

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signToken(payload: object, secret: string): Promise<string> {
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
  const payloadB64 = toBase64Url(payloadBytes);
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64));
  return `${payloadB64}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifyToken<T>(token: string, secret: string): Promise<T | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  const sigBytes = fromBase64Url(sigB64);
  const payloadBytes = fromBase64Url(payloadB64);
  if (!sigBytes || !payloadBytes) return null;

  const key = await importHmacKey(secret);
  const expectedSig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64)),
  );
  if (sigBytes.byteLength !== expectedSig.byteLength) return null;
  if (!crypto.subtle.timingSafeEqual(sigBytes, expectedSig)) return null;

  try {
    return JSON.parse(new TextDecoder().decode(payloadBytes)) as T;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function buildCookieHeader(
  name: string,
  value: string,
  opts: { maxAge: number; requestUrl: string; path?: string },
): string {
  const isHttps = new URL(opts.requestUrl).protocol === "https:";
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${opts.path ?? "/"}`,
    `Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

export interface WaitUntilCtx {
  waitUntil(promise: Promise<unknown>): void;
}

export async function verifyApiKey(
  rawKey: string,
  env: Env,
  ctx?: WaitUntilCtx,
): Promise<Actor | null> {
  const trimmed = rawKey.trim();
  if (!trimmed) return null;

  if (env.MASTER_API_KEY && (await timingSafeEqualStr(trimmed, env.MASTER_API_KEY))) {
    return {
      kind: "master",
      keyId: "master",
      scope: "admin",
      projectId: null,
    };
  }

  const keyHash = await sha256Hex(trimmed);
  const row = await env.DB.prepare(
    "SELECT id, scope, project_id, revoked_at FROM api_keys WHERE key_hash = ? LIMIT 1",
  )
    .bind(keyHash)
    .first<{ id: string; scope: ApiKeyScope; project_id: string | null; revoked_at: number | null }>();

  if (!row || row.revoked_at !== null) return null;

  const touch = env.DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?")
    .bind(Date.now(), row.id)
    .run();
  if (ctx) ctx.waitUntil(touch);
  else await touch;

  return {
    kind: "api_key",
    keyId: row.id,
    scope: row.scope,
    projectId: row.project_id,
  };
}

export async function resolveActor(
  request: Request,
  env: Env,
  ctx?: WaitUntilCtx,
): Promise<Actor | null> {
  const authHeader = request.headers.get("Authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return verifyApiKey(authHeader.slice(7), env, ctx);
  }

  const cookies = parseCookies(request.headers.get("Cookie"));
  const rawCookie = cookies[AUTHOR_COOKIE_NAME];
  if (!rawCookie || !env.SESSION_SECRET) return null;

  const payload = await verifyToken<AuthorCookiePayload>(rawCookie, env.SESSION_SECRET);
  if (!payload || payload.exp <= Date.now()) return null;

  if (payload.keyId !== "master") {
    const row = await env.DB.prepare(
      "SELECT id, scope, project_id, revoked_at FROM api_keys WHERE id = ? LIMIT 1",
    )
      .bind(payload.keyId)
      .first<{ id: string; scope: ApiKeyScope; project_id: string | null; revoked_at: number | null }>();
    if (!row || row.revoked_at !== null) return null;
    return {
      kind: "cookie",
      keyId: row.id,
      scope: row.scope,
      projectId: row.project_id,
    };
  }

  return {
    kind: "cookie",
    keyId: "master",
    scope: "admin",
    projectId: null,
  };
}

export async function createAuthorSessionCookie(
  actor: Actor,
  env: Env,
  requestUrl: string,
): Promise<string> {
  const ttlSec = 30 * 24 * 60 * 60;
  const token = await signToken(
    {
      role: actor.scope,
      keyId: actor.keyId,
      projectId: actor.projectId,
      exp: Date.now() + ttlSec * 1000,
    } satisfies AuthorCookiePayload,
    env.SESSION_SECRET,
  );
  return buildCookieHeader(AUTHOR_COOKIE_NAME, token, { maxAge: ttlSec, requestUrl });
}

export function clearAuthorSessionCookie(requestUrl: string): string {
  return buildCookieHeader(AUTHOR_COOKIE_NAME, "", { maxAge: 0, requestUrl });
}

export function pinCookieName(slug: string): string {
  return `${PIN_COOKIE_PREFIX}${slug}`;
}

export async function createPinCookie(
  project: Pick<ProjectRow, "slug" | "pin_version" | "expires_at">,
  env: Env,
  requestUrl: string,
): Promise<string> {
  const now = Date.now();
  const maxMs = Math.min(7 * 24 * 60 * 60 * 1000, Math.max(60_000, project.expires_at - now));
  const token = await signToken(
    {
      slug: project.slug,
      pinVersion: project.pin_version,
      exp: now + maxMs,
    } satisfies PinCookiePayload,
    env.SESSION_SECRET,
  );
  return buildCookieHeader(pinCookieName(project.slug), token, {
    maxAge: Math.floor(maxMs / 1000),
    requestUrl,
  });
}

export async function hasValidPinCookie(
  request: Request,
  env: Env,
  project: Pick<ProjectRow, "slug" | "pin_version">,
): Promise<boolean> {
  if (!env.SESSION_SECRET) return false;
  const cookies = parseCookies(request.headers.get("Cookie"));
  const raw = cookies[pinCookieName(project.slug)];
  if (!raw) return false;
  const payload = await verifyToken<PinCookiePayload>(raw, env.SESSION_SECRET);
  if (!payload || payload.exp <= Date.now()) return false;
  return payload.slug === project.slug && payload.pinVersion === project.pin_version;
}

export function canAdmin(actor: Actor | null): boolean {
  return actor !== null && actor.scope === "admin";
}

export function canManageProject(actor: Actor | null, projectId: string): boolean {
  if (!actor) return false;
  if (actor.scope === "admin") return true;
  return actor.scope === "project:manage" && actor.projectId === projectId;
}

export function canUploadProject(actor: Actor | null, projectId: string): boolean {
  if (!actor) return false;
  if (actor.scope === "admin") return true;
  return (
    (actor.scope === "project:manage" || actor.scope === "project:upload") &&
    actor.projectId === projectId
  );
}

export function isProjectExpired(project: Pick<ProjectRow, "status" | "expires_at">, now = Date.now()): boolean {
  return project.status !== "active" || project.expires_at <= now;
}

export async function getClientIpHash(request: Request): Promise<string> {
  const ip =
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "local";
  return (await sha256Hex(ip)).slice(0, 24);
}

export async function checkRateLimit(
  env: Env,
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ allowed: boolean; remaining: number; retryAfterSec: number }> {
  const now = Date.now();
  const row = await env.DB.prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?")
    .bind(key)
    .first<{ count: number; reset_at: number }>();

  if (!row || row.reset_at <= now) {
    const resetAt = now + windowMs;
    await env.DB.prepare(
      "INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, reset_at = excluded.reset_at",
    )
      .bind(key, resetAt)
      .run();
    return { allowed: true, remaining: Math.max(0, limit - 1), retryAfterSec: 0 };
  }

  if (row.count >= limit) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil((row.reset_at - now) / 1000)),
    };
  }

  await env.DB.prepare("UPDATE rate_limits SET count = count + 1 WHERE key = ?")
    .bind(key)
    .run();
  return { allowed: true, remaining: Math.max(0, limit - row.count - 1), retryAfterSec: 0 };
}
