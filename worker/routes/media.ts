import { Hono, type Context } from "hono";
import {
  canUploadProject,
  hasValidPinCookie,
  isProjectExpired,
  resolveActor,
} from "../lib/auth";
import { fromBase64Url, toBase64Url } from "../lib/ids";

export const mediaRoutes = new Hono<{ Bindings: Env }>();
export const cdnMediaRoutes = new Hono<{ Bindings: Env }>();

const CDN_SIGN_BUCKET_SEC = 12 * 60 * 60; // Share identical signed URL across visitors in each 12-hour bucket.
const CDN_SIGN_TTL_SEC = 24 * 60 * 60;
const CDN_KEY_DOMAIN = "draftdrop:cdn-media:v1";

function getCdnOrigin(env: Env): string | null {
  const raw = env.MEDIA_CDN_ORIGIN?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

async function importCdnHmacKey(env: Env): Promise<CryptoKey | null> {
  const dedicated = (env as Env & { MEDIA_SIGN_SECRET?: string }).MEDIA_SIGN_SECRET?.trim();
  const baseSecret = dedicated || env.SESSION_SECRET?.trim();
  if (!baseSecret) return null;

  const enc = new TextEncoder();
  let keyBytes: ArrayBuffer;
  if (dedicated) {
    keyBytes = enc.encode(dedicated).buffer as ArrayBuffer;
  } else {
    // Domain-separate derived signing key when sharing SESSION_SECRET.
    const rootKey = await crypto.subtle.importKey(
      "raw",
      enc.encode(baseSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    keyBytes = await crypto.subtle.sign("HMAC", rootKey, enc.encode(CDN_KEY_DOMAIN));
  }

  return crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

function buildCdnSignPayload(
  projectId: string,
  itemId: string,
  variant: "main" | "thumb",
  pinVersion: number,
  exp: number,
): string {
  return `${projectId}:${itemId}:${variant}:${pinVersion}:${exp}`;
}

function r2Ext(r2Key: string): string {
  const last = r2Key.split("/").pop() || "";
  const dot = last.lastIndexOf(".");
  if (dot <= 0) return "bin";
  const ext = last.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : "bin";
}

export type ItemCdnSigner = (
  item: { id: string; r2_key: string; thumb_r2_key: string | null; is_hidden: number },
) => Promise<{ mediaCdnUrl?: string; thumbCdnUrl?: string }>;

export async function createMediaCdnSigner(
  env: Env,
  project: { id: string; pin_version: number; status: "active" | "expired" | "purged"; expires_at: number },
  nowMs = Date.now(),
): Promise<ItemCdnSigner> {
  const noop: ItemCdnSigner = async () => ({});
  if (isProjectExpired(project, nowMs)) return noop;
  const origin = getCdnOrigin(env);
  if (!origin) return noop;
  const key = await importCdnHmacKey(env);
  if (!key) return noop;

  const nowSec = Math.floor(nowMs / 1000);
  const projectExpSec = Math.floor(project.expires_at / 1000);
  const bucketExpSec = Math.floor(nowSec / CDN_SIGN_BUCKET_SEC) * CDN_SIGN_BUCKET_SEC + CDN_SIGN_TTL_SEC;
  const exp = Math.min(bucketExpSec, projectExpSec);
  if (exp <= nowSec) return noop;

  const enc = new TextEncoder();
  const signVariant = async (itemId: string, variant: "main" | "thumb", keyPath: string): Promise<string> => {
    const payload = buildCdnSignPayload(project.id, itemId, variant, project.pin_version, exp);
    const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
    const sig = toBase64Url(new Uint8Array(sigBuf));
    const ext = r2Ext(keyPath);
    return `${origin}/cdn-media/${project.id}/${itemId}/${variant}.${ext}?exp=${exp}&pv=${project.pin_version}&sig=${sig}`;
  };

  return async (item) => {
    if (item.is_hidden === 1) return {};
    const mediaCdnUrl = await signVariant(item.id, "main", item.r2_key);
    const thumbCdnUrl = item.thumb_r2_key
      ? await signVariant(item.id, "thumb", item.thumb_r2_key)
      : mediaCdnUrl;
    return { mediaCdnUrl, thumbCdnUrl };
  };
}

function etagMatches(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === "*") return true;
  const norm = (s: string) => s.trim().replace(/^W\//i, "");
  const target = norm(etag);
  return trimmed.split(",").some((part) => norm(part) === target);
}

function applySecurityAndCacheHeaders(
  headers: Headers,
  opts: {
    contentType?: string;
    etag: string;
    cacheControl: string;
    cacheStatus: "HIT" | "MISS" | "BYPASS";
    extraHeaders?: Record<string, string>;
  },
) {
  if (opts.contentType && !headers.get("Content-Type")) {
    headers.set("Content-Type", opts.contentType);
  }
  headers.set("ETag", opts.etag);
  headers.set("Cache-Control", opts.cacheControl);
  headers.set("X-Media-Cache", opts.cacheStatus);
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("X-Content-Type-Options", "nosniff");
  if (opts.extraHeaders) {
    for (const [k, v] of Object.entries(opts.extraHeaders)) {
      headers.set(k, v);
    }
  }
}

function buildNotModifiedResponse(
  etag: string,
  cacheControl: string,
  cacheStatus: "HIT" | "MISS" | "BYPASS",
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers();
  applySecurityAndCacheHeaders(headers, { etag, cacheControl, cacheStatus, extraHeaders });
  return new Response(null, { status: 304, headers });
}

async function serveR2WithCache(
  c: Context<{ Bindings: Env }>,
  opts: {
    r2Key: string;
    pinVersion: number;
    fallbackMimeType: string;
    clientCacheControl: string;
    extraHeaders?: Record<string, string>;
  },
): Promise<Response> {
  const isHead = c.req.method === "HEAD";
  const ifNoneMatch = c.req.header("If-None-Match");

  // Internal key ignores caller cookies/query params (e.g. client retry ?_r=) and scopes by r2Key + pin_version.
  const cacheUrl = new URL(`https://draftdrop-media-cache.internal/${encodeURIComponent(opts.r2Key)}`);
  cacheUrl.searchParams.set("pv", String(opts.pinVersion));
  const cacheKey = new Request(cacheUrl.toString(), { method: "GET" });
  const cache = typeof caches !== "undefined" ? caches.default : null;

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const etag = cached.headers.get("ETag") || "";
      if (etag && etagMatches(ifNoneMatch, etag)) {
        cached.body?.cancel().catch(() => {});
        return buildNotModifiedResponse(etag, opts.clientCacheControl, "HIT", opts.extraHeaders);
      }
      const headers = new Headers(cached.headers);
      headers.delete("Set-Cookie");
      applySecurityAndCacheHeaders(headers, {
        contentType: opts.fallbackMimeType,
        etag,
        cacheControl: opts.clientCacheControl,
        cacheStatus: "HIT",
        extraHeaders: opts.extraHeaders,
      });
      if (isHead) {
        cached.body?.cancel().catch(() => {});
        return new Response(null, { status: 200, headers });
      }
      return new Response(cached.body, { status: 200, headers });
    }
  }

  if (isHead) {
    const meta = await c.env.MEDIA.head(opts.r2Key);
    if (!meta) {
      return c.json({ error: "Media object missing" }, 404);
    }
    const etag = meta.httpEtag;
    if (etagMatches(ifNoneMatch, etag)) {
      return buildNotModifiedResponse(etag, opts.clientCacheControl, "MISS", opts.extraHeaders);
    }
    const headers = new Headers();
    meta.writeHttpMetadata(headers);
    if (typeof meta.size === "number") {
      headers.set("Content-Length", String(meta.size));
    }
    applySecurityAndCacheHeaders(headers, {
      contentType: opts.fallbackMimeType,
      etag,
      cacheControl: opts.clientCacheControl,
      cacheStatus: "MISS",
      extraHeaders: opts.extraHeaders,
    });
    return new Response(null, { status: 200, headers });
  }

  const obj = await c.env.MEDIA.get(opts.r2Key);
  if (!obj) {
    return c.json({ error: "Media object missing" }, 404);
  }

  const etag = obj.httpEtag;
  if (etagMatches(ifNoneMatch, etag)) {
    obj.body?.cancel().catch(() => {});
    return buildNotModifiedResponse(etag, opts.clientCacheControl, "MISS", opts.extraHeaders);
  }

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  if (typeof obj.size === "number") {
    headers.set("Content-Length", String(obj.size));
  }
  applySecurityAndCacheHeaders(headers, {
    contentType: opts.fallbackMimeType,
    etag,
    cacheControl: opts.clientCacheControl,
    cacheStatus: cache ? "MISS" : "BYPASS",
    extraHeaders: opts.extraHeaders,
  });

  const response = new Response(obj.body, { status: 200, headers });

  if (cache) {
    // Cache API refuses private/no-store responses; store internal copy as public and rewrite on read.
    const cacheHeaders = new Headers(headers);
    cacheHeaders.set("Cache-Control", "public, max-age=86400");
    cacheHeaders.delete("X-Media-Cache");
    cacheHeaders.delete("Set-Cookie");
    const toCache = new Response(response.clone().body, {
      status: 200,
      headers: cacheHeaders,
    });
    c.executionCtx.waitUntil(
      cache.put(cacheKey, toCache).catch(() => {
        // Ignore transient Cache API write failures so media delivery stays resilient.
      }),
    );
  }

  return response;
}

mediaRoutes.on(["GET", "HEAD"], "/:projectId/:itemId/:variant", async (c) => {
  const projectId = c.req.param("projectId");
  const itemId = c.req.param("itemId");
  const variant = c.req.param("variant");

  if (variant !== "main" && variant !== "thumb") {
    return c.json({ error: "Invalid media variant" }, 400);
  }

  const row = await c.env.DB.prepare(
    `SELECT p.slug, p.pin_version, p.pin_required, p.status, p.expires_at,
            i.r2_key, i.thumb_r2_key, i.mime_type, i.is_hidden
     FROM items i
     JOIN projects p ON p.id = i.project_id
     WHERE i.id = ? AND i.project_id = ?
     LIMIT 1`,
  )
    .bind(itemId, projectId)
    .first<{
      slug: string;
      pin_version: number;
      pin_required: number;
      status: "active" | "expired" | "purged";
      expires_at: number;
      r2_key: string;
      thumb_r2_key: string | null;
      mime_type: string;
      is_hidden: number;
    }>();

  if (!row) {
    return c.json({ error: "Media not found" }, 404);
  }

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  const isAuthor = canUploadProject(actor, projectId);

  if (!isAuthor) {
    if (isProjectExpired(row)) {
      return c.json({ error: "Project has expired" }, 410);
    }
    if (row.is_hidden === 1) {
      return c.json({ error: "Media not found" }, 404);
    }
    if (row.pin_required === 1) {
      const unlocked = await hasValidPinCookie(c.req.raw, c.env, row);
      if (!unlocked) {
        return c.json({ error: "PIN required" }, 401);
      }
    }
  }

  const r2Key = variant === "thumb" && row.thumb_r2_key ? row.thumb_r2_key : row.r2_key;
  const clientCacheControl =
    row.pin_required === 1 || row.is_hidden === 1
      ? "private, max-age=86400"
      : "public, max-age=86400";

  // Use Cloudflare Cache API strictly *after* D1 lookup + auth/isolation checks.
  return serveR2WithCache(c, {
    r2Key,
    pinVersion: row.pin_version,
    fallbackMimeType: row.mime_type,
    clientCacheControl,
  });
});

function cdnErrorJson(c: Context<{ Bindings: Env }>, message: string, status: 400 | 403 | 404 | 410) {
  return c.json({ error: message }, status, { "Cache-Control": "no-store" });
}

cdnMediaRoutes.on(["GET", "HEAD"], "/:projectId/:itemId/:file", async (c) => {
  const projectId = c.req.param("projectId");
  const itemId = c.req.param("itemId");
  const file = c.req.param("file");
  const match = /^(main|thumb)(?:\.[a-z0-9]{1,8})?$/.exec(file);
  if (!match) {
    return cdnErrorJson(c, "Invalid media variant", 400);
  }
  const variant = match[1] as "main" | "thumb";

  const expRaw = c.req.query("exp") || "";
  const pvRaw = c.req.query("pv") || "";
  const sigRaw = c.req.query("sig") || "";
  if (!/^\d+$/.test(expRaw) || !/^\d+$/.test(pvRaw) || !sigRaw) {
    return cdnErrorJson(c, "Missing or invalid signature", 403);
  }

  const exp = Number(expRaw);
  const pv = Number(pvRaw);
  const nowSec = Math.floor(Date.now() / 1000);
  if (exp <= nowSec) {
    return cdnErrorJson(c, "Signed URL expired", 403);
  }

  const key = await importCdnHmacKey(c.env);
  if (!key) {
    return cdnErrorJson(c, "CDN signing unavailable", 403);
  }
  const sigBytes = fromBase64Url(sigRaw);
  if (!sigBytes) {
    return cdnErrorJson(c, "Invalid signature encoding", 403);
  }
  const payload = buildCdnSignPayload(projectId, itemId, variant, pv, exp);
  const expectedSig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)),
  );
  if (sigBytes.byteLength !== expectedSig.byteLength || !crypto.subtle.timingSafeEqual(sigBytes, expectedSig)) {
    return cdnErrorJson(c, "Invalid signature", 403);
  }

  const row = await c.env.DB.prepare(
    `SELECT p.pin_version, p.status, p.expires_at,
            i.r2_key, i.thumb_r2_key, i.mime_type, i.is_hidden
     FROM items i
     JOIN projects p ON p.id = i.project_id
     WHERE i.id = ? AND i.project_id = ?
     LIMIT 1`,
  )
    .bind(itemId, projectId)
    .first<{
      pin_version: number;
      status: "active" | "expired" | "purged";
      expires_at: number;
      r2_key: string;
      thumb_r2_key: string | null;
      mime_type: string;
      is_hidden: number;
    }>();

  if (!row || row.is_hidden === 1) {
    return cdnErrorJson(c, "Media not found", 404);
  }
  if (isProjectExpired(row)) {
    return cdnErrorJson(c, "Project has expired", 410);
  }
  if (row.pin_version !== pv) {
    return cdnErrorJson(c, "Signed URL revoked", 403);
  }

  const r2Key = variant === "thumb" && row.thumb_r2_key ? row.thumb_r2_key : row.r2_key;
  const remainingSec = Math.max(60, Math.min(CDN_SIGN_TTL_SEC, exp - nowSec));

  return serveR2WithCache(c, {
    r2Key,
    pinVersion: row.pin_version,
    fallbackMimeType: row.mime_type,
    clientCacheControl: `public, max-age=${remainingSec}`,
    extraHeaders: {
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Access-Control-Allow-Origin": "*",
    },
  });
});
