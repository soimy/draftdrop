import { Hono } from "hono";
import {
  canAdmin,
  checkRateLimit,
  clearAuthorSessionCookie,
  createAuthorSessionCookie,
  getClientIpHash,
  resolveActor,
  verifyApiKey,
  type ApiKeyScope,
} from "../lib/auth";
import { genApiKey, genId, sha256Hex } from "../lib/ids";

const VALID_SCOPES: readonly ApiKeyScope[] = ["admin", "project:manage", "project:upload"];

export const authRoutes = new Hono<{ Bindings: Env }>();

authRoutes.get("/me", async (c) => {
  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!actor) {
    return c.json({ authenticated: false });
  }
  return c.json({
    authenticated: true,
    kind: actor.kind,
    keyId: actor.keyId,
    scope: actor.scope,
    projectId: actor.projectId,
  });
});

authRoutes.post("/session", async (c) => {
  const ipHash = await getClientIpHash(c.req.raw);
  const rl = await checkRateLimit(c.env, `auth:${ipHash}`, 15, 15 * 60 * 1000);
  if (!rl.allowed) {
    c.header("Retry-After", String(rl.retryAfterSec));
    return c.json({ error: "Too many attempts, try again later" }, 429);
  }

  let body: { apiKey?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const rawKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (!rawKey) {
    return c.json({ error: "apiKey is required" }, 400);
  }

  const actor = await verifyApiKey(rawKey, c.env, c.executionCtx);
  if (!actor) {
    return c.json({ error: "Invalid API key" }, 401);
  }

  const cookie = await createAuthorSessionCookie(actor, c.env, c.req.url);
  c.header("Set-Cookie", cookie);
  return c.json({
    authenticated: true,
    kind: actor.kind,
    keyId: actor.keyId,
    scope: actor.scope,
    projectId: actor.projectId,
  });
});

authRoutes.delete("/session", async (c) => {
  c.header("Set-Cookie", clearAuthorSessionCookie(c.req.url));
  return c.json({ ok: true });
});

authRoutes.get("/keys", async (c) => {
  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canAdmin(actor)) {
    return c.json({ error: "Admin authorization required" }, 403);
  }

  const rows = await c.env.DB.prepare(
    `SELECT k.id, k.name, k.key_prefix, k.scope, k.project_id, p.slug AS project_slug,
            k.revoked_at, k.last_used_at, k.created_at
     FROM api_keys k
     LEFT JOIN projects p ON p.id = k.project_id
     ORDER BY k.created_at DESC`,
  ).all<{
    id: string;
    name: string;
    key_prefix: string;
    scope: ApiKeyScope;
    project_id: string | null;
    project_slug: string | null;
    revoked_at: number | null;
    last_used_at: number | null;
    created_at: number;
  }>();

  return c.json({
    keys: rows.results.map((r) => ({
      id: r.id,
      name: r.name,
      keyPrefix: r.key_prefix,
      scope: r.scope,
      projectId: r.project_id,
      projectSlug: r.project_slug,
      revokedAt: r.revoked_at,
      lastUsedAt: r.last_used_at,
      createdAt: r.created_at,
    })),
  });
});

authRoutes.post("/keys", async (c) => {
  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canAdmin(actor)) {
    return c.json({ error: "Admin authorization required" }, 403);
  }

  let body: { name?: string; scope?: string; projectId?: string; projectSlug?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const name = (body.name || "").trim().slice(0, 80);
  if (!name) return c.json({ error: "name is required" }, 400);

  const scope = (body.scope || "project:upload") as ApiKeyScope;
  if (!VALID_SCOPES.includes(scope)) {
    return c.json({ error: `Invalid scope; expected one of ${VALID_SCOPES.join(", ")}` }, 400);
  }

  let projectId: string | null = null;
  if (scope !== "admin") {
    const project = body.projectId
      ? await c.env.DB.prepare("SELECT id FROM projects WHERE id = ?").bind(body.projectId).first<{ id: string }>()
      : body.projectSlug
        ? await c.env.DB.prepare("SELECT id FROM projects WHERE slug = ?").bind(body.projectSlug).first<{ id: string }>()
        : null;
    if (!project) {
      return c.json({ error: "Valid projectId or projectSlug is required for project-scoped keys" }, 400);
    }
    projectId = project.id;
  }

  const rawKey = genApiKey();
  const keyHash = await sha256Hex(rawKey);
  const keyPrefix = rawKey.slice(0, 11);
  const id = genId("key");
  const now = Date.now();

  await c.env.DB.prepare(
    `INSERT INTO api_keys (id, name, key_prefix, key_hash, scope, project_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, name, keyPrefix, keyHash, scope, projectId, now)
    .run();

  return c.json(
    {
      key: {
        id,
        name,
        keyPrefix,
        scope,
        projectId,
        createdAt: now,
      },
      apiKey: rawKey,
    },
    201,
  );
});

authRoutes.delete("/keys/:id", async (c) => {
  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canAdmin(actor)) {
    return c.json({ error: "Admin authorization required" }, 403);
  }

  const id = c.req.param("id");
  const res = await c.env.DB.prepare(
    "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
  )
    .bind(Date.now(), id)
    .run();

  if ((res.meta.changes ?? 0) === 0) {
    return c.json({ error: "Key not found or already revoked" }, 404);
  }
  return c.json({ ok: true });
});
