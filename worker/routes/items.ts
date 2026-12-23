import { Hono } from "hono";
import { canManageProject, canUploadProject, resolveActor } from "../lib/auth";
import {
  serializeItem,
  VALID_STAGES,
  type ItemRow,
  type ItemSource,
  type Stage,
} from "../lib/format";
import { genId, sha256Hex } from "../lib/ids";
import {
  ALLOWED_MIME_EXT,
  getGlobalStorageStatus,
  MAX_UPLOAD_FILE_BYTES,
  STORAGE_HARD_CAP_BYTES,
} from "../lib/storage";
import { findProjectBySlug } from "./projects";

const VALID_SOURCES: readonly ItemSource[] = ["web", "cli", "mcp", "import"];

function parseTagsInput(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((t) => String(t).trim()).filter(Boolean))].slice(0, 20);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parseTagsInput(parsed);
      } catch {
        // fall through to comma split
      }
    }
    return [...new Set(trimmed.split(",").map((t) => t.trim()).filter(Boolean))].slice(0, 20);
  }
  return [];
}

function parseBoolField(raw: unknown, fallback = false): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if (v === "1" || v === "true") return true;
    if (v === "0" || v === "false") return false;
  }
  return fallback;
}

export const itemRoutes = new Hono<{ Bindings: Env }>();

itemRoutes.post("/:slug/items", async (c) => {
  const slug = c.req.param("slug");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);
  if (project.status === "purged") {
    return c.json({ error: "Cannot upload to a purged project" }, 409);
  }

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canUploadProject(actor, project.id)) {
    return c.json({ error: "Project upload permission required" }, 403);
  }

  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return c.json({ error: "Expected multipart/form-data" }, 400);
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return c.json({ error: "file field is required" }, 400);
  }

  const ext = ALLOWED_MIME_EXT[file.type];
  if (!ext) {
    return c.json({ error: `Unsupported media type: ${file.type || "unknown"}` }, 400);
  }
  if (file.size <= 0 || file.size > MAX_UPLOAD_FILE_BYTES) {
    return c.json({ error: `File size must be between 1 byte and ${MAX_UPLOAD_FILE_BYTES} bytes` }, 400);
  }

  const thumbEntry = form.get("thumb");
  const thumb = thumbEntry instanceof File && thumbEntry.size > 0 ? thumbEntry : null;
  let thumbExt: string | null = null;
  if (thumb) {
    thumbExt = ALLOWED_MIME_EXT[thumb.type] ?? null;
    if (!thumbExt || thumb.size > 2 * 1024 * 1024) {
      return c.json({ error: "Invalid thumb image (must be supported image <= 2 MB)" }, 400);
    }
  }

  const incomingBytes = file.size + (thumb?.size ?? 0);
  const storage = await getGlobalStorageStatus(c.env);
  if (storage.totalBytes + incomingBytes > STORAGE_HARD_CAP_BYTES) {
    return c.json(
      {
        code: "STORAGE_QUOTA_EXCEEDED",
        error: "Global R2 storage guardrail (8.5 GB) reached; purge expired projects before uploading",
        storage,
      },
      507,
    );
  }

  const stageRaw = String(form.get("stage") || "sketch").trim() as Stage;
  const stage: Stage = VALID_STAGES.includes(stageRaw) ? stageRaw : "sketch";

  const sourceRaw = String(form.get("source") || "web").trim() as ItemSource;
  const source: ItemSource = VALID_SOURCES.includes(sourceRaw) ? sourceRaw : "web";

  const title =
    String(form.get("title") || file.name.replace(/\.[^.]+$/, "") || "Untitled")
      .trim()
      .slice(0, 160) || "Untitled";
  const description = String(form.get("description") || "").trim().slice(0, 4000);
  const tags = parseTagsInput(form.get("tags"));
  const darkPlate = parseBoolField(form.get("darkPlate") ?? form.get("dark_plate"), false) ? 1 : 0;
  const width = Math.max(0, Math.floor(Number(form.get("width") ?? form.get("w")) || 0));
  const height = Math.max(0, Math.floor(Number(form.get("height") ?? form.get("h")) || 0));
  const forceDuplicate = parseBoolField(form.get("forceDuplicate") ?? form.get("force_duplicate"), false);

  const fileBuf = await file.arrayBuffer();
  const providedHash = String(form.get("contentHash") ?? form.get("content_hash") ?? "").trim().toLowerCase();
  const baseHash = /^[a-f0-9]{64}$/.test(providedHash) ? providedHash : await sha256Hex(fileBuf);

  if (!forceDuplicate) {
    const existing = await c.env.DB.prepare(
      "SELECT * FROM items WHERE project_id = ? AND content_hash = ? LIMIT 1",
    )
      .bind(project.id, baseHash)
      .first<ItemRow>();
    if (existing) {
      return c.json({ item: serializeItem(existing), deduplicated: true, storage }, 200);
    }
  }

  const itemId = genId("itm");
  const contentHash = forceDuplicate ? await sha256Hex(`${baseHash}:${itemId}`) : baseHash;
  const r2Key = `p/${project.id}/${itemId}/main.${ext}`;
  const thumbR2Key = thumb && thumbExt ? `p/${project.id}/${itemId}/thumb.${thumbExt}` : null;

  await c.env.MEDIA.put(r2Key, fileBuf, {
    httpMetadata: { contentType: file.type },
    customMetadata: { projectId: project.id, itemId },
  });

  if (thumb && thumbR2Key) {
    await c.env.MEDIA.put(thumbR2Key, await thumb.arrayBuffer(), {
      httpMetadata: { contentType: thumb.type },
      customMetadata: { projectId: project.id, itemId, variant: "thumb" },
    });
  }

  const now = Date.now();
  try {
    const maxRow = await c.env.DB.prepare(
      "SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM items WHERE project_id = ?",
    )
      .bind(project.id)
      .first<{ max_order: number }>();
    const sortOrder = Number(maxRow?.max_order ?? 0) + 1000;

    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO items (
           id, project_id, stage, title, description, tags_json,
           r2_key, thumb_r2_key, mime_type, width, height, size_bytes,
           content_hash, dark_plate, rating, sort_order, is_starred, is_hidden,
           is_track_cover, source, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 0, 0, ?, ?, ?)`,
      ).bind(
        itemId,
        project.id,
        stage,
        title,
        description,
        JSON.stringify(tags),
        r2Key,
        thumbR2Key,
        file.type,
        width,
        height,
        incomingBytes,
        contentHash,
        darkPlate,
        sortOrder,
        source,
        now,
        now,
      ),
      c.env.DB.prepare(
        "UPDATE projects SET storage_bytes = storage_bytes + ?, updated_at = ? WHERE id = ?",
      ).bind(incomingBytes, now, project.id),
    ]);
  } catch (err) {
    // Roll back R2 uploads on DB error to prevent orphan storage leaks
    const toDelete = thumbR2Key ? [r2Key, thumbR2Key] : [r2Key];
    await c.env.MEDIA.delete(toDelete).catch(() => {});
    throw err;
  }

  const inserted = await c.env.DB.prepare("SELECT * FROM items WHERE id = ?").bind(itemId).first<ItemRow>();
  const nextStorage = await getGlobalStorageStatus(c.env);
  if (nextStorage.level !== "ok") {
    c.header("X-DraftDrop-Storage-Level", nextStorage.level);
  }

  return c.json({ item: serializeItem(inserted!), deduplicated: false, storage: nextStorage }, 201);
});

itemRoutes.patch("/:slug/items/:id", async (c) => {
  const slug = c.req.param("slug");
  const itemId = c.req.param("id");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canManageProject(actor, project.id)) {
    return c.json({ error: "Project manage permission required" }, 403);
  }

  const existing = await c.env.DB.prepare("SELECT * FROM items WHERE id = ? AND project_id = ?")
    .bind(itemId, project.id)
    .first<ItemRow>();
  if (!existing) return c.json({ error: "Item not found" }, 404);

  let body: {
    title?: string;
    description?: string;
    stage?: Stage;
    tags?: string[];
    darkPlate?: boolean;
    rating?: number;
    sortOrder?: number;
    isStarred?: boolean;
    isHidden?: boolean;
    isTrackCover?: boolean;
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
    binds.push(body.title.trim().slice(0, 160));
  }
  if (typeof body.description === "string") {
    updates.push("description = ?");
    binds.push(body.description.slice(0, 4000));
  }
  if (typeof body.stage === "string") {
    if (!VALID_STAGES.includes(body.stage)) {
      return c.json({ error: `Invalid stage; expected ${VALID_STAGES.join(", ")}` }, 400);
    }
    updates.push("stage = ?");
    binds.push(body.stage);
  }
  if (body.tags !== undefined) {
    updates.push("tags_json = ?");
    binds.push(JSON.stringify(parseTagsInput(body.tags)));
  }
  if (typeof body.darkPlate === "boolean") {
    updates.push("dark_plate = ?");
    binds.push(body.darkPlate ? 1 : 0);
  }
  if (typeof body.rating === "number") {
    const r = Math.round(body.rating);
    if (r < 0 || r > 5) return c.json({ error: "rating must be 0..5" }, 400);
    updates.push("rating = ?");
    binds.push(r);
  }
  if (typeof body.sortOrder === "number" && Number.isFinite(body.sortOrder)) {
    updates.push("sort_order = ?");
    binds.push(body.sortOrder);
  }
  if (typeof body.isStarred === "boolean") {
    updates.push("is_starred = ?");
    binds.push(body.isStarred ? 1 : 0);
  }
  if (typeof body.isHidden === "boolean") {
    updates.push("is_hidden = ?");
    binds.push(body.isHidden ? 1 : 0);
  }
  if (typeof body.isTrackCover === "boolean") {
    updates.push("is_track_cover = ?");
    binds.push(body.isTrackCover ? 1 : 0);
  }

  if (updates.length === 0) {
    return c.json({ item: serializeItem(existing) });
  }

  const now = Date.now();
  updates.push("updated_at = ?");
  binds.push(now, itemId, project.id);

  await c.env.DB.prepare(`UPDATE items SET ${updates.join(", ")} WHERE id = ? AND project_id = ?`)
    .bind(...binds)
    .run();

  const updated = await c.env.DB.prepare("SELECT * FROM items WHERE id = ?").bind(itemId).first<ItemRow>();
  return c.json({ item: serializeItem(updated!) });
});

itemRoutes.delete("/:slug/items/:id", async (c) => {
  const slug = c.req.param("slug");
  const itemId = c.req.param("id");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canManageProject(actor, project.id)) {
    return c.json({ error: "Project manage permission required" }, 403);
  }

  const item = await c.env.DB.prepare("SELECT * FROM items WHERE id = ? AND project_id = ?")
    .bind(itemId, project.id)
    .first<ItemRow>();
  if (!item) return c.json({ error: "Item not found" }, 404);

  const r2Keys = item.thumb_r2_key ? [item.r2_key, item.thumb_r2_key] : [item.r2_key];
  await c.env.MEDIA.delete(r2Keys);

  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM items WHERE id = ? AND project_id = ?").bind(itemId, project.id),
    c.env.DB.prepare(
      "UPDATE projects SET storage_bytes = MAX(0, storage_bytes - ?), updated_at = ? WHERE id = ?",
    ).bind(item.size_bytes, now, project.id),
  ]);

  return c.json({ ok: true });
});

itemRoutes.post("/:slug/items/batch", async (c) => {
  const slug = c.req.param("slug");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canManageProject(actor, project.id)) {
    return c.json({ error: "Project manage permission required" }, 403);
  }

  let body: {
    ids?: string[];
    action?: "hide" | "unhide" | "set_stage" | "add_tag" | "delete";
    stage?: Stage;
    tag?: string;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const ids = Array.isArray(body.ids)
    ? [...new Set(body.ids.map((s) => String(s).trim()).filter(Boolean))].slice(0, 100)
    : [];
  if (ids.length === 0) return c.json({ error: "ids array is required" }, 400);

  const placeholders = ids.map(() => "?").join(",");
  const now = Date.now();

  if (body.action === "hide" || body.action === "unhide") {
    const val = body.action === "hide" ? 1 : 0;
    const res = await c.env.DB.prepare(
      `UPDATE items SET is_hidden = ?, updated_at = ? WHERE project_id = ? AND id IN (${placeholders})`,
    )
      .bind(val, now, project.id, ...ids)
      .run();
    return c.json({ ok: true, affected: res.meta.changes ?? 0 });
  }

  if (body.action === "set_stage") {
    if (!body.stage || !VALID_STAGES.includes(body.stage)) {
      return c.json({ error: "Valid stage is required" }, 400);
    }
    const res = await c.env.DB.prepare(
      `UPDATE items SET stage = ?, updated_at = ? WHERE project_id = ? AND id IN (${placeholders})`,
    )
      .bind(body.stage, now, project.id, ...ids)
      .run();
    return c.json({ ok: true, affected: res.meta.changes ?? 0 });
  }

  if (body.action === "add_tag") {
    const tag = (body.tag || "").trim().slice(0, 40);
    if (!tag) return c.json({ error: "tag is required" }, 400);
    const rows = await c.env.DB.prepare(
      `SELECT id, tags_json FROM items WHERE project_id = ? AND id IN (${placeholders})`,
    )
      .bind(project.id, ...ids)
      .all<{ id: string; tags_json: string }>();

    const stmts = rows.results.map((r) => {
      const tags = parseTagsInput(r.tags_json);
      if (!tags.includes(tag)) tags.push(tag);
      return c.env.DB.prepare("UPDATE items SET tags_json = ?, updated_at = ? WHERE id = ? AND project_id = ?")
        .bind(JSON.stringify(tags.slice(0, 20)), now, r.id, project.id);
    });
    if (stmts.length > 0) await c.env.DB.batch(stmts);
    return c.json({ ok: true, affected: stmts.length });
  }

  if (body.action === "delete") {
    const rows = await c.env.DB.prepare(
      `SELECT id, r2_key, thumb_r2_key, size_bytes FROM items WHERE project_id = ? AND id IN (${placeholders})`,
    )
      .bind(project.id, ...ids)
      .all<{ id: string; r2_key: string; thumb_r2_key: string | null; size_bytes: number }>();

    const r2Keys: string[] = [];
    let freedBytes = 0;
    for (const r of rows.results) {
      r2Keys.push(r.r2_key);
      if (r.thumb_r2_key) r2Keys.push(r.thumb_r2_key);
      freedBytes += r.size_bytes;
    }
    if (r2Keys.length > 0) await c.env.MEDIA.delete(r2Keys);

    await c.env.DB.batch([
      c.env.DB.prepare(`DELETE FROM items WHERE project_id = ? AND id IN (${placeholders})`)
        .bind(project.id, ...ids),
      c.env.DB.prepare(
        "UPDATE projects SET storage_bytes = MAX(0, storage_bytes - ?), updated_at = ? WHERE id = ?",
      ).bind(freedBytes, now, project.id),
    ]);
    return c.json({ ok: true, affected: rows.results.length, freedBytes });
  }

  return c.json({ error: "Unsupported batch action" }, 400);
});
