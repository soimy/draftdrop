import { Hono } from "hono";
import {
  canAdmin,
  canManageProject,
  canUploadProject,
  checkRateLimit,
  createPinCookie,
  getClientIpHash,
  hasValidPinCookie,
  isProjectExpired,
  resolveActor,
  type ProjectRow,
} from "../lib/auth";
import { sendAccessRequestEmail } from "../lib/email";
import {
  serializeComment,
  serializeItem,
  serializeProject,
  serializeRelation,
  type CommentRow,
  type ItemRow,
  type RelationRow,
} from "../lib/format";
import { genId, genPin, genSlug, timingSafeEqualStr } from "../lib/ids";
import {
  deleteR2Prefix,
  getGlobalStorageStatus,
  purgeProjectMedia,
} from "../lib/storage";
import { createMediaCdnSigner } from "./media";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;
const PIN_RE = /^\d{4}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export const projectRoutes = new Hono<{ Bindings: Env }>();

export async function findProjectBySlug(env: Env, slug: string): Promise<ProjectRow | null> {
  return env.DB.prepare("SELECT * FROM projects WHERE slug = ? LIMIT 1")
    .bind(slug)
    .first<ProjectRow>();
}

projectRoutes.get("/", async (c) => {
  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canAdmin(actor)) {
    return c.json({ error: "Admin authorization required" }, 403);
  }

  const [projectsRes, countsRes, reqCountsRes, storage] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all<ProjectRow>(),
    c.env.DB.prepare(
      `SELECT project_id,
              COUNT(*) AS total,
              SUM(CASE WHEN is_hidden = 1 THEN 1 ELSE 0 END) AS hidden_count
       FROM items GROUP BY project_id`,
    ).all<{ project_id: string; total: number; hidden_count: number }>(),
    c.env.DB.prepare(
      `SELECT project_id, COUNT(*) AS pending_count
       FROM access_requests WHERE status = 'pending' GROUP BY project_id`,
    ).all<{ project_id: string; pending_count: number }>(),
    getGlobalStorageStatus(c.env),
  ]);

  const countMap = new Map(countsRes.results.map((r) => [r.project_id, r]));
  const reqMap = new Map(reqCountsRes.results.map((r) => [r.project_id, r.pending_count]));

  return c.json({
    storage,
    projects: projectsRes.results.map((p) => {
      const counts = countMap.get(p.id);
      return {
        ...serializeProject(p, true),
        itemCount: counts?.total ?? 0,
        hiddenCount: counts?.hidden_count ?? 0,
        pendingAccessRequests: reqMap.get(p.id) ?? 0,
      };
    }),
  });
});

projectRoutes.post("/", async (c) => {
  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canAdmin(actor)) {
    return c.json({ error: "Admin authorization required" }, 403);
  }

  let body: {
    title?: string;
    mark?: string;
    subtitle?: string;
    slug?: string;
    pinCode?: string;
    pinRequired?: boolean;
    allowGuestComments?: boolean;
    expiresInDays?: number;
    expiresAt?: number;
    purgeGraceDays?: number;
    isProtected?: boolean;
    brief?: Record<string, unknown>;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const title = (body.title || "").trim().slice(0, 120);
  if (!title) return c.json({ error: "title is required" }, 400);

  let slug = typeof body.slug === "string" && body.slug.trim() ? body.slug.trim().toLowerCase() : "";
  if (slug) {
    if (!SLUG_RE.test(slug)) {
      return c.json({ error: "slug must match ^[a-z0-9][a-z0-9-]{2,47}$" }, 400);
    }
    const existing = await findProjectBySlug(c.env, slug);
    if (existing) return c.json({ error: "slug already exists" }, 409);
  } else {
    for (let i = 0; i < 6; i++) {
      const candidate = genSlug(8);
      if (!(await findProjectBySlug(c.env, candidate))) {
        slug = candidate;
        break;
      }
    }
    if (!slug) return c.json({ error: "Failed to allocate unique slug" }, 500);
  }

  const pinCode = typeof body.pinCode === "string" && body.pinCode.trim()
    ? body.pinCode.trim()
    : genPin();
  if (!PIN_RE.test(pinCode)) {
    return c.json({ error: "pinCode must be 4 digits" }, 400);
  }

  const now = Date.now();
  const expiresInDays = Number.isFinite(body.expiresInDays)
    ? Math.min(3650, Math.max(1, Math.floor(body.expiresInDays!)))
    : 30;
  const expiresAt = Number.isFinite(body.expiresAt) && body.expiresAt! > now
    ? Math.floor(body.expiresAt!)
    : now + expiresInDays * DAY_MS;
  const purgeGraceDays = Number.isFinite(body.purgeGraceDays)
    ? Math.min(365, Math.max(0, Math.floor(body.purgeGraceDays!)))
    : 14;

  const id = genId("prj");
  const mark = (body.mark || "DraftDrop").trim().slice(0, 32) || "DraftDrop";
  const subtitle = (body.subtitle || "").trim().slice(0, 180);
  const briefJson = JSON.stringify(body.brief && typeof body.brief === "object" ? body.brief : {});
  const pinRequired = body.pinRequired === false ? 0 : 1;
  const allowGuestComments = body.allowGuestComments === true ? 1 : 0;
  const isProtected = body.isProtected === true ? 1 : 0;

  await c.env.DB.prepare(
    `INSERT INTO projects (
       id, slug, title, mark, subtitle, brief_json,
       pin_code, pin_version, pin_required, allow_guest_comments,
       status, expires_at, purge_grace_days, is_protected, storage_bytes,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'active', ?, ?, ?, 0, ?, ?)`,
  )
    .bind(
      id,
      slug,
      title,
      mark,
      subtitle,
      briefJson,
      pinCode,
      pinRequired,
      allowGuestComments,
      expiresAt,
      purgeGraceDays,
      isProtected,
      now,
      now,
    )
    .run();

  const created = await findProjectBySlug(c.env, slug);
  return c.json({ project: serializeProject(created!, true) }, 201);
});

projectRoutes.get("/:slug/bootstrap", async (c) => {
  const slug = c.req.param("slug");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) {
    return c.json({ error: "Project not found" }, 404);
  }

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  const isManager = canManageProject(actor, project.id);
  const canUpload = canUploadProject(actor, project.id);
  const isAuthor = isManager || canUpload;

  if (!isAuthor) {
    if (isProjectExpired(project)) {
      return c.json(
        {
          code: "PROJECT_EXPIRED",
          error: "This project link has expired",
          project: {
            slug: project.slug,
            title: project.title,
            mark: project.mark,
            status: project.status,
            expiresAt: project.expires_at,
          },
        },
        410,
      );
    }

    if (project.pin_required === 1) {
      const unlocked = await hasValidPinCookie(c.req.raw, c.env, project);
      if (!unlocked) {
        return c.json(
          {
            code: "PIN_REQUIRED",
            error: "PIN required to view this project",
            project: {
              slug: project.slug,
              title: project.title,
              mark: project.mark,
              subtitle: project.subtitle,
            },
          },
          401,
        );
      }
    }
  }

  const itemsQuery = isAuthor
    ? c.env.DB.prepare("SELECT * FROM items WHERE project_id = ? ORDER BY sort_order ASC, created_at ASC").bind(project.id)
    : c.env.DB.prepare(
        "SELECT * FROM items WHERE project_id = ? AND is_hidden = 0 ORDER BY sort_order ASC, created_at ASC",
      ).bind(project.id);

  const [itemsRes, relsRes, commentsRes, storage, pendingReqRow] = await Promise.all([
    itemsQuery.all<ItemRow>(),
    c.env.DB.prepare("SELECT * FROM item_relations WHERE project_id = ? ORDER BY created_at ASC")
      .bind(project.id)
      .all<RelationRow>(),
    c.env.DB.prepare("SELECT * FROM comments WHERE project_id = ? ORDER BY created_at ASC")
      .bind(project.id)
      .all<CommentRow>(),
    isManager ? getGlobalStorageStatus(c.env) : Promise.resolve(null),
    isManager
      ? c.env.DB.prepare(
          "SELECT COUNT(*) AS cnt FROM access_requests WHERE project_id = ? AND status = 'pending'",
        )
          .bind(project.id)
          .first<{ cnt: number }>()
      : Promise.resolve(null),
  ]);

  const visibleIds = new Set(itemsRes.results.map((i) => i.id));
  const relations = isAuthor
    ? relsRes.results
    : relsRes.results.filter((r) => visibleIds.has(r.source_item_id) && visibleIds.has(r.target_item_id));
  const comments = isAuthor
    ? commentsRes.results
    : commentsRes.results.filter((cm) => visibleIds.has(cm.item_id));

  const signCdn = await createMediaCdnSigner(c.env, project);
  const items = await Promise.all(
    itemsRes.results.map(async (row) => {
      const cdn = await signCdn(row);
      return {
        ...serializeItem(row),
        ...cdn,
      };
    }),
  );

  return c.json({
    project: serializeProject(project, isManager),
    role: {
      isAuthor,
      canManage: isManager,
      canUpload,
      canAdmin: canAdmin(actor),
    },
    expired: isProjectExpired(project),
    items,
    relations: relations.map(serializeRelation),
    comments: comments.map(serializeComment),
    ...(isManager
      ? {
          storage,
          pendingAccessRequests: pendingReqRow?.cnt ?? 0,
        }
      : {}),
  });
});

projectRoutes.patch("/:slug", async (c) => {
  const slug = c.req.param("slug");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canManageProject(actor, project.id)) {
    return c.json({ error: "Project manage permission required" }, 403);
  }

  let body: {
    title?: string;
    mark?: string;
    subtitle?: string;
    brief?: Record<string, unknown>;
    pinCode?: string;
    rotatePin?: boolean;
    pinRequired?: boolean;
    allowGuestComments?: boolean;
    isProtected?: boolean;
    purgeGraceDays?: number;
    expiresAt?: number;
    extendDays?: number;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const updates: string[] = [];
  const binds: unknown[] = [];

  if (typeof body.title === "string" && body.title.trim()) {
    updates.push("title = ?");
    binds.push(body.title.trim().slice(0, 120));
  }
  if (typeof body.mark === "string" && body.mark.trim()) {
    updates.push("mark = ?");
    binds.push(body.mark.trim().slice(0, 32));
  }
  if (typeof body.subtitle === "string") {
    updates.push("subtitle = ?");
    binds.push(body.subtitle.trim().slice(0, 180));
  }
  if (body.brief && typeof body.brief === "object") {
    updates.push("brief_json = ?");
    binds.push(JSON.stringify(body.brief));
  }
  if (body.rotatePin === true) {
    updates.push("pin_code = ?", "pin_version = pin_version + 1");
    binds.push(genPin());
  } else if (typeof body.pinCode === "string") {
    const pin = body.pinCode.trim();
    if (!PIN_RE.test(pin)) return c.json({ error: "pinCode must be 4 digits" }, 400);
    updates.push("pin_code = ?", "pin_version = pin_version + 1");
    binds.push(pin);
  }
  if (typeof body.pinRequired === "boolean") {
    updates.push("pin_required = ?");
    binds.push(body.pinRequired ? 1 : 0);
  }
  if (typeof body.allowGuestComments === "boolean") {
    updates.push("allow_guest_comments = ?");
    binds.push(body.allowGuestComments ? 1 : 0);
  }
  if (typeof body.isProtected === "boolean") {
    updates.push("is_protected = ?");
    binds.push(body.isProtected ? 1 : 0);
  }
  if (Number.isFinite(body.purgeGraceDays)) {
    updates.push("purge_grace_days = ?");
    binds.push(Math.min(365, Math.max(0, Math.floor(body.purgeGraceDays!))));
  }

  const now = Date.now();
  let nextExpiresAt: number | null = null;
  if (Number.isFinite(body.expiresAt) && body.expiresAt! > 0) {
    nextExpiresAt = Math.floor(body.expiresAt!);
  } else if (Number.isFinite(body.extendDays) && body.extendDays! > 0) {
    const base = Math.max(now, project.expires_at);
    nextExpiresAt = base + Math.min(3650, Math.floor(body.extendDays!)) * DAY_MS;
  }

  if (nextExpiresAt !== null) {
    updates.push("expires_at = ?");
    binds.push(nextExpiresAt);
    if (project.status !== "purged") {
      updates.push("status = ?");
      binds.push(nextExpiresAt > now ? "active" : "expired");
    }
  }

  if (updates.length === 0) {
    return c.json({ project: serializeProject(project, true) });
  }

  updates.push("updated_at = ?");
  binds.push(now, project.id);

  await c.env.DB.prepare(`UPDATE projects SET ${updates.join(", ")} WHERE id = ?`).bind(...binds).run();
  const refreshed = await findProjectBySlug(c.env, slug);
  return c.json({ project: serializeProject(refreshed!, true) });
});

projectRoutes.delete("/:slug", async (c) => {
  const slug = c.req.param("slug");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canAdmin(actor)) {
    return c.json({ error: "Admin authorization required" }, 403);
  }

  const mode = c.req.query("mode") === "purge" ? "purge" : "delete";
  if (mode === "purge") {
    const { deletedObjects } = await purgeProjectMedia(c.env, project.id);
    return c.json({ ok: true, mode: "purge", deletedObjects });
  }

  const deletedObjects = await deleteR2Prefix(c.env, `p/${project.id}/`);
  await c.env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(project.id).run();
  return c.json({ ok: true, mode: "delete", deletedObjects });
});

projectRoutes.post("/:slug/unlock", async (c) => {
  const slug = c.req.param("slug");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);
  if (isProjectExpired(project)) {
    return c.json({ code: "PROJECT_EXPIRED", error: "Project has expired" }, 410);
  }

  const ipHash = await getClientIpHash(c.req.raw);
  const rl = await checkRateLimit(c.env, `pin:${project.id}:${ipHash}`, 8, 15 * 60 * 1000);
  if (!rl.allowed) {
    c.header("Retry-After", String(rl.retryAfterSec));
    return c.json({ error: "Too many PIN attempts, please wait" }, 429);
  }

  let body: { pin?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const pin = typeof body.pin === "string" ? body.pin.trim() : "";
  if (!PIN_RE.test(pin)) {
    return c.json({ error: "PIN must be 4 digits" }, 400);
  }

  const ok = await timingSafeEqualStr(pin, project.pin_code);
  if (!ok) {
    return c.json({ error: "Incorrect PIN", remaining: rl.remaining }, 401);
  }

  const cookie = await createPinCookie(project, c.env, c.req.url);
  c.header("Set-Cookie", cookie);
  return c.json({ ok: true });
});

projectRoutes.post("/:slug/access-request", async (c) => {
  const slug = c.req.param("slug");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);
  if (isProjectExpired(project)) {
    return c.json({ code: "PROJECT_EXPIRED", error: "Project has expired" }, 410);
  }

  let body: { email?: string; note?: string; website?: string; requestedPath?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  // Silent honeypot trap for automated form bots
  if (typeof body.website === "string" && body.website.trim().length > 0) {
    return c.json({ ok: true });
  }

  const email = (body.email || "").trim().toLowerCase();
  if (!email || email.length > 120 || !EMAIL_RE.test(email)) {
    return c.json({ error: "Please enter a valid email address" }, 400);
  }
  const note = (body.note || "").trim().slice(0, 300);
  const requestedPath = typeof body.requestedPath === "string" ? body.requestedPath.slice(0, 120) : `/p/${slug}`;

  const ipHash = await getClientIpHash(c.req.raw);
  const [ipRl, emailRl, globalRl] = await Promise.all([
    checkRateLimit(c.env, `req:ip:${project.id}:${ipHash}`, 1, 10 * 60 * 1000),
    checkRateLimit(c.env, `req:em:${project.id}:${email}`, 1, 10 * 60 * 1000),
    checkRateLimit(c.env, "req:global", 20, 60 * 60 * 1000),
  ]);

  if (!ipRl.allowed || !emailRl.allowed || !globalRl.allowed) {
    const retry = Math.max(ipRl.retryAfterSec, emailRl.retryAfterSec, globalRl.retryAfterSec);
    c.header("Retry-After", String(retry));
    return c.json({ error: "Request already sent recently, please wait before retrying" }, 429);
  }

  const reqId = genId("req");
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO access_requests (id, project_id, requester_email, note, ip_hash, status, email_sent, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)`,
  )
    .bind(reqId, project.id, email, note, ipHash, now)
    .run();

  const mailRes = await sendAccessRequestEmail(c.env, {
    projectTitle: project.title,
    projectSlug: project.slug,
    pinCode: project.pin_code,
    requesterEmail: email,
    note,
    requestedPath,
    requestOrigin: new URL(c.req.url).origin,
  });

  if (mailRes.sent) {
    await c.env.DB.prepare("UPDATE access_requests SET email_sent = 1 WHERE id = ?")
      .bind(reqId)
      .run();
  }

  return c.json({ ok: true, id: reqId, emailSent: mailRes.sent }, 201);
});

projectRoutes.get("/:slug/access-requests", async (c) => {
  const slug = c.req.param("slug");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canManageProject(actor, project.id)) {
    return c.json({ error: "Project manage permission required" }, 403);
  }

  const rows = await c.env.DB.prepare(
    `SELECT id, requester_email, note, status, email_sent, created_at
     FROM access_requests WHERE project_id = ? ORDER BY created_at DESC LIMIT 100`,
  )
    .bind(project.id)
    .all<{
      id: string;
      requester_email: string;
      note: string;
      status: "pending" | "handled";
      email_sent: number;
      created_at: number;
    }>();

  return c.json({
    requests: rows.results.map((r) => ({
      id: r.id,
      email: r.requester_email,
      note: r.note,
      status: r.status,
      emailSent: r.email_sent === 1,
      createdAt: r.created_at,
    })),
  });
});

projectRoutes.patch("/:slug/access-requests/:reqId", async (c) => {
  const slug = c.req.param("slug");
  const reqId = c.req.param("reqId");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canManageProject(actor, project.id)) {
    return c.json({ error: "Project manage permission required" }, 403);
  }

  let body: { status?: "pending" | "handled" };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  if (body.status !== "pending" && body.status !== "handled") {
    return c.json({ error: "status must be 'pending' or 'handled'" }, 400);
  }

  const res = await c.env.DB.prepare(
    "UPDATE access_requests SET status = ? WHERE id = ? AND project_id = ?",
  )
    .bind(body.status, reqId, project.id)
    .run();

  if ((res.meta.changes ?? 0) === 0) {
    return c.json({ error: "Access request not found" }, 404);
  }
  return c.json({ ok: true });
});
