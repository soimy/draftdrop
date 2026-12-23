// Cloudflare R2 Free Tier is 10 GB-month; enforce guardrails well below cap.
export const STORAGE_WARN_BYTES = 7 * 1024 * 1024 * 1024; // 7.0 GB
export const STORAGE_HARD_CAP_BYTES = Math.floor(8.5 * 1024 * 1024 * 1024); // 8.5 GB
export const MAX_UPLOAD_FILE_BYTES = 20 * 1024 * 1024; // 20 MB

export const ALLOWED_MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

export interface GlobalStorageStatus {
  totalBytes: number;
  warnBytes: number;
  hardCapBytes: number;
  level: "ok" | "warn" | "full";
}

export async function getGlobalStorageStatus(env: Env): Promise<GlobalStorageStatus> {
  const row = await env.DB.prepare("SELECT COALESCE(SUM(storage_bytes), 0) AS total FROM projects")
    .first<{ total: number }>();
  const totalBytes = Number(row?.total ?? 0);
  const level =
    totalBytes >= STORAGE_HARD_CAP_BYTES
      ? "full"
      : totalBytes >= STORAGE_WARN_BYTES
        ? "warn"
        : "ok";
  return {
    totalBytes,
    warnBytes: STORAGE_WARN_BYTES,
    hardCapBytes: STORAGE_HARD_CAP_BYTES,
    level,
  };
}

export async function deleteR2Prefix(env: Env, prefix: string): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;
  do {
    const listed = await env.MEDIA.list({ prefix, cursor, limit: 1000 });
    if (listed.objects.length > 0) {
      const keys = listed.objects.map((o) => o.key);
      await env.MEDIA.delete(keys);
      deleted += keys.length;
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return deleted;
}

export async function purgeProjectMedia(env: Env, projectId: string): Promise<{ deletedObjects: number }> {
  const deletedObjects = await deleteR2Prefix(env, `p/${projectId}/`);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM items WHERE project_id = ?").bind(projectId),
    env.DB.prepare("UPDATE projects SET status = 'purged', storage_bytes = 0, updated_at = ? WHERE id = ?")
      .bind(now, projectId),
  ]);
  return { deletedObjects };
}

export interface MaintenanceSummary {
  markedExpired: number;
  purgedProjects: number;
  purgedObjects: number;
  orphansDeleted: number;
  rateLimitsCleaned: number;
}

export async function runDailyMaintenance(env: Env, now = Date.now()): Promise<MaintenanceSummary> {
  // 1. Mark active projects past expires_at as expired
  const expRes = await env.DB.prepare(
    "UPDATE projects SET status = 'expired', updated_at = ? WHERE status = 'active' AND expires_at <= ?",
  )
    .bind(now, now)
    .run();
  const markedExpired = expRes.meta.changes ?? 0;

  // 2. Purge expired, unprotected projects past grace period
  const candidates = await env.DB.prepare(
    "SELECT id FROM projects WHERE status = 'expired' AND is_protected = 0 AND (expires_at + purge_grace_days * 86400000) <= ?",
  )
    .bind(now)
    .all<{ id: string }>();

  let purgedProjects = 0;
  let purgedObjects = 0;
  for (const row of candidates.results) {
    const { deletedObjects } = await purgeProjectMedia(env, row.id);
    purgedProjects += 1;
    purgedObjects += deletedObjects;
  }

  // 3. Clean expired rate limit buckets
  const rlRes = await env.DB.prepare("DELETE FROM rate_limits WHERE reset_at <= ?").bind(now).run();
  const rateLimitsCleaned = rlRes.meta.changes ?? 0;

  // 4. Reconcile projects.storage_bytes from items table
  await env.DB.prepare(
    `UPDATE projects
     SET storage_bytes = COALESCE((SELECT SUM(size_bytes) FROM items WHERE items.project_id = projects.id), 0)
     WHERE status != 'purged'`,
  ).run();

  // 5. Reconcile orphan R2 objects (objects older than 1 hour not referenced by D1 items)
  // shortcut: scans up to 2,000 R2 objects per daily run to stay safely inside Free Worker CPU limits; upgrade to paginated cursor in D1 if object count exceeds 2,000.
  let orphansDeleted = 0;
  const knownRows = await env.DB.prepare("SELECT r2_key, thumb_r2_key FROM items").all<{
    r2_key: string;
    thumb_r2_key: string | null;
  }>();
  const knownKeys = new Set<string>();
  for (const r of knownRows.results) {
    knownKeys.add(r.r2_key);
    if (r.thumb_r2_key) knownKeys.add(r.thumb_r2_key);
  }

  let cursor: string | undefined;
  let scanned = 0;
  const cutoff = now - 60 * 60 * 1000;
  while (scanned < 2000) {
    const listed = await env.MEDIA.list({ prefix: "p/", cursor, limit: 500 });
    const orphanKeys: string[] = [];
    for (const obj of listed.objects) {
      scanned += 1;
      if (!knownKeys.has(obj.key) && obj.uploaded.getTime() < cutoff) {
        orphanKeys.push(obj.key);
      }
    }
    if (orphanKeys.length > 0) {
      await env.MEDIA.delete(orphanKeys);
      orphansDeleted += orphanKeys.length;
    }
    if (!listed.truncated) break;
    cursor = listed.cursor;
  }

  const summary: MaintenanceSummary = {
    markedExpired,
    purgedProjects,
    purgedObjects,
    orphansDeleted,
    rateLimitsCleaned,
  };
  console.log(JSON.stringify({ event: "daily_maintenance_complete", ...summary }));
  return summary;
}
