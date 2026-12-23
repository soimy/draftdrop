import { Hono } from "hono";
import { canManageProject, canUploadProject, resolveActor } from "../lib/auth";
import {
  serializeRelation,
  VALID_RELATION_TYPES,
  type RelationRow,
  type RelationType,
} from "../lib/format";
import { genId } from "../lib/ids";
import { findProjectBySlug } from "./projects";

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((s) => String(s).trim().slice(0, 40)).filter(Boolean))].slice(0, 12);
}

async function wouldCreateEvolutionCycle(
  env: Env,
  projectId: string,
  sourceItemId: string,
  targetItemId: string,
): Promise<boolean> {
  // Adding directed edge source -> target creates a cycle iff source is reachable from target.
  const rows = await env.DB.prepare(
    "SELECT source_item_id, target_item_id FROM item_relations WHERE project_id = ? AND relation_type = 'evolved_from'",
  )
    .bind(projectId)
    .all<{ source_item_id: string; target_item_id: string }>();

  const adj = new Map<string, string[]>();
  for (const r of rows.results) {
    const list = adj.get(r.source_item_id) ?? [];
    list.push(r.target_item_id);
    adj.set(r.source_item_id, list);
  }

  const visited = new Set<string>([targetItemId]);
  const queue: string[] = [targetItemId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const next of adj.get(cur) ?? []) {
      if (next === sourceItemId) return true;
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

export const relationRoutes = new Hono<{ Bindings: Env }>();

relationRoutes.post("/:slug/relations", async (c) => {
  const slug = c.req.param("slug");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canUploadProject(actor, project.id)) {
    return c.json({ error: "Project upload permission required" }, 403);
  }

  let body: {
    sourceItemId?: string;
    targetItemId?: string;
    relationType?: RelationType;
    relationTags?: string[];
    note?: string;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const sourceItemId = (body.sourceItemId || "").trim();
  const targetItemId = (body.targetItemId || "").trim();
  const relationType = body.relationType as RelationType;

  if (!sourceItemId || !targetItemId) {
    return c.json({ error: "sourceItemId and targetItemId are required" }, 400);
  }
  if (sourceItemId === targetItemId) {
    return c.json({ error: "Self-referencing relation is not allowed" }, 400);
  }
  if (!VALID_RELATION_TYPES.includes(relationType)) {
    return c.json({ error: `relationType must be one of ${VALID_RELATION_TYPES.join(", ")}` }, 400);
  }

  const itemsRes = await c.env.DB.prepare(
    "SELECT id FROM items WHERE project_id = ? AND id IN (?, ?)",
  )
    .bind(project.id, sourceItemId, targetItemId)
    .all<{ id: string }>();

  if (itemsRes.results.length !== 2) {
    return c.json({ error: "Both items must exist within the same project" }, 404);
  }

  if (relationType === "evolved_from") {
    const createsCycle = await wouldCreateEvolutionCycle(c.env, project.id, sourceItemId, targetItemId);
    if (createsCycle) {
      return c.json({ error: "Relation would create a cycle in evolution lineage" }, 409);
    }
  }

  const tagsJson = JSON.stringify(normalizeTags(body.relationTags));
  const note = (body.note || "").trim().slice(0, 300);
  const id = genId("rel");
  const now = Date.now();

  await c.env.DB.prepare(
    `INSERT INTO item_relations (
       id, project_id, source_item_id, target_item_id, relation_type,
       relation_tags_json, note, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_item_id, target_item_id, relation_type)
     DO UPDATE SET relation_tags_json = excluded.relation_tags_json, note = excluded.note`,
  )
    .bind(id, project.id, sourceItemId, targetItemId, relationType, tagsJson, note, now)
    .run();

  const saved = await c.env.DB.prepare(
    `SELECT * FROM item_relations
     WHERE project_id = ? AND source_item_id = ? AND target_item_id = ? AND relation_type = ?`,
  )
    .bind(project.id, sourceItemId, targetItemId, relationType)
    .first<RelationRow>();

  return c.json({ relation: serializeRelation(saved!) }, 201);
});

relationRoutes.patch("/:slug/relations/:relId", async (c) => {
  const slug = c.req.param("slug");
  const relId = c.req.param("relId");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canManageProject(actor, project.id)) {
    return c.json({ error: "Project manage permission required" }, 403);
  }

  let body: { relationTags?: string[]; note?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const updates: string[] = [];
  const binds: unknown[] = [];
  if (body.relationTags !== undefined) {
    updates.push("relation_tags_json = ?");
    binds.push(JSON.stringify(normalizeTags(body.relationTags)));
  }
  if (typeof body.note === "string") {
    updates.push("note = ?");
    binds.push(body.note.trim().slice(0, 300));
  }
  if (updates.length === 0) return c.json({ error: "No updatable fields" }, 400);

  binds.push(relId, project.id);
  const res = await c.env.DB.prepare(
    `UPDATE item_relations SET ${updates.join(", ")} WHERE id = ? AND project_id = ?`,
  )
    .bind(...binds)
    .run();
  if ((res.meta.changes ?? 0) === 0) return c.json({ error: "Relation not found" }, 404);

  const row = await c.env.DB.prepare("SELECT * FROM item_relations WHERE id = ?")
    .bind(relId)
    .first<RelationRow>();
  return c.json({ relation: serializeRelation(row!) });
});

relationRoutes.delete("/:slug/relations/:relId", async (c) => {
  const slug = c.req.param("slug");
  const relId = c.req.param("relId");
  const project = await findProjectBySlug(c.env, slug);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canManageProject(actor, project.id)) {
    return c.json({ error: "Project manage permission required" }, 403);
  }

  const res = await c.env.DB.prepare(
    "DELETE FROM item_relations WHERE id = ? AND project_id = ?",
  )
    .bind(relId, project.id)
    .run();

  if ((res.meta.changes ?? 0) === 0) return c.json({ error: "Relation not found" }, 404);
  return c.json({ ok: true });
});
