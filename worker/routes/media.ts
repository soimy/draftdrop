import { Hono } from "hono";
import {
  canUploadProject,
  hasValidPinCookie,
  isProjectExpired,
  resolveActor,
} from "../lib/auth";

export const mediaRoutes = new Hono<{ Bindings: Env }>();

mediaRoutes.get("/:projectId/:itemId/:variant", async (c) => {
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
  const obj = await c.env.MEDIA.get(r2Key);
  if (!obj) {
    return c.json({ error: "Media object missing" }, 404);
  }

  const etag = obj.httpEtag;
  const ifNoneMatch = c.req.header("If-None-Match");
  if (ifNoneMatch && ifNoneMatch === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag } });
  }

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  if (!headers.get("Content-Type")) {
    headers.set("Content-Type", row.mime_type);
  }
  headers.set("ETag", etag);
  headers.set("Cache-Control", row.pin_required === 1 ? "private, max-age=86400" : "public, max-age=86400");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("X-Content-Type-Options", "nosniff");

  return new Response(obj.body, { status: 200, headers });
});
