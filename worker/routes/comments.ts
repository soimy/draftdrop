import { Hono } from "hono";
import {
  canManageProject,
  canUploadProject,
  checkRateLimit,
  getClientIpHash,
  hasValidPinCookie,
  isProjectExpired,
  resolveActor,
} from "../lib/auth";
import {
  serializeComment,
  VALID_COMMENT_TAGS,
  type CommentRow,
  type CommentTag,
} from "../lib/format";
import { genId } from "../lib/ids";
import { findProjectBySlug } from "./projects";

export const commentRoutes = new Hono<{ Bindings: Env }>();

commentRoutes.post("/:slug/items/:itemId/comments", async (c) => {
  const slug = c.req.param("slug");
  const itemId = c.req.param("itemId");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  const isAuthor = canUploadProject(actor, project.id);

  if (!isAuthor) {
    if (isProjectExpired(project)) {
      return c.json({ error: "Project has expired" }, 410);
    }
    if (project.allow_guest_comments !== 1) {
      return c.json({ error: "Guest comments are disabled for this project" }, 403);
    }
    if (project.pin_required === 1 && !(await hasValidPinCookie(c.req.raw, c.env, project))) {
      return c.json({ error: "PIN required" }, 401);
    }
    const ipHash = await getClientIpHash(c.req.raw);
    const rl = await checkRateLimit(c.env, `cmt:${project.id}:${ipHash}`, 20, 10 * 60 * 1000);
    if (!rl.allowed) {
      c.header("Retry-After", String(rl.retryAfterSec));
      return c.json({ error: "Too many comments, slow down" }, 429);
    }
  }

  const item = await c.env.DB.prepare(
    "SELECT id, is_hidden FROM items WHERE id = ? AND project_id = ?",
  )
    .bind(itemId, project.id)
    .first<{ id: string; is_hidden: number }>();

  if (!item || (!isAuthor && item.is_hidden === 1)) {
    return c.json({ error: "Item not found" }, 404);
  }

  let body: { text?: string; author?: string; tag?: CommentTag; x?: number | null; y?: number | null };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const text = (body.text || "").trim().slice(0, 1000);
  if (!text) return c.json({ error: "text is required" }, 400);

  const author = (body.author || (isAuthor ? "作者" : "评审")).trim().slice(0, 40) || "评审";
  const tag: CommentTag = body.tag && VALID_COMMENT_TAGS.includes(body.tag) ? body.tag : "idea";

  let xPct: number | null = null;
  let yPct: number | null = null;
  if (typeof body.x === "number" && typeof body.y === "number" && Number.isFinite(body.x) && Number.isFinite(body.y)) {
    xPct = Math.round(Math.min(100, Math.max(0, body.x)) * 10) / 10;
    yPct = Math.round(Math.min(100, Math.max(0, body.y)) * 10) / 10;
  }

  const id = genId("cmt");
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO comments (id, project_id, item_id, author_name, is_author, tag, text, x_pct, y_pct, resolved, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
  )
    .bind(id, project.id, item.id, author, isAuthor ? 1 : 0, tag, text, xPct, yPct, now)
    .run();

  const row = await c.env.DB.prepare("SELECT * FROM comments WHERE id = ?").bind(id).first<CommentRow>();
  return c.json({ comment: serializeComment(row!) }, 201);
});

commentRoutes.patch("/:slug/comments/:commentId", async (c) => {
  const slug = c.req.param("slug");
  const commentId = c.req.param("commentId");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canManageProject(actor, project.id)) {
    return c.json({ error: "Project manage permission required" }, 403);
  }

  let body: { text?: string; resolved?: boolean; x?: number | null; y?: number | null };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const updates: string[] = [];
  const binds: unknown[] = [];
  if (typeof body.text === "string" && body.text.trim()) {
    updates.push("text = ?");
    binds.push(body.text.trim().slice(0, 1000));
  }
  if (typeof body.resolved === "boolean") {
    updates.push("resolved = ?");
    binds.push(body.resolved ? 1 : 0);
  }
  if (typeof body.x === "number" && typeof body.y === "number" && Number.isFinite(body.x) && Number.isFinite(body.y)) {
    updates.push("x_pct = ?", "y_pct = ?");
    binds.push(
      Math.round(Math.min(100, Math.max(0, body.x)) * 10) / 10,
      Math.round(Math.min(100, Math.max(0, body.y)) * 10) / 10,
    );
  }
  if (updates.length === 0) return c.json({ error: "No updatable fields" }, 400);

  binds.push(commentId, project.id);
  const res = await c.env.DB.prepare(
    `UPDATE comments SET ${updates.join(", ")} WHERE id = ? AND project_id = ?`,
  )
    .bind(...binds)
    .run();
  if ((res.meta.changes ?? 0) === 0) return c.json({ error: "Comment not found" }, 404);

  const row = await c.env.DB.prepare("SELECT * FROM comments WHERE id = ?").bind(commentId).first<CommentRow>();
  return c.json({ comment: serializeComment(row!) });
});

commentRoutes.delete("/:slug/comments/:commentId", async (c) => {
  const slug = c.req.param("slug");
  const commentId = c.req.param("commentId");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canManageProject(actor, project.id)) {
    return c.json({ error: "Project manage permission required" }, 403);
  }

  const res = await c.env.DB.prepare("DELETE FROM comments WHERE id = ? AND project_id = ?")
    .bind(commentId, project.id)
    .run();
  if ((res.meta.changes ?? 0) === 0) return c.json({ error: "Comment not found" }, 404);
  return c.json({ ok: true });
});
