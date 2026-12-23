import type { ProjectRow } from "./auth";

export type Stage = "reference" | "sketch" | "draft" | "revision" | "final";
export type RelationType = "evolved_from" | "inspired_by";
export type CommentTag = "fix" | "praise" | "idea" | "question";
export type ItemSource = "web" | "cli" | "mcp" | "import";

export const VALID_STAGES: readonly Stage[] = ["reference", "sketch", "draft", "revision", "final"];
export const VALID_RELATION_TYPES: readonly RelationType[] = ["evolved_from", "inspired_by"];
export const VALID_COMMENT_TAGS: readonly CommentTag[] = ["fix", "praise", "idea", "question"];

export interface ItemRow {
  id: string;
  project_id: string;
  stage: Stage;
  title: string;
  description: string;
  tags_json: string;
  r2_key: string;
  thumb_r2_key: string | null;
  mime_type: string;
  width: number;
  height: number;
  size_bytes: number;
  content_hash: string;
  dark_plate: number;
  rating: number;
  sort_order: number;
  is_starred: number;
  is_hidden: number;
  is_track_cover: number;
  source: ItemSource;
  created_at: number;
  updated_at: number;
}

export interface RelationRow {
  id: string;
  project_id: string;
  source_item_id: string;
  target_item_id: string;
  relation_type: RelationType;
  relation_tags_json: string;
  note: string;
  created_at: number;
}

export interface CommentRow {
  id: string;
  project_id: string;
  item_id: string;
  author_name: string;
  is_author: number;
  tag: CommentTag;
  text: string;
  x_pct: number | null;
  y_pct: number | null;
  resolved: number;
  created_at: number;
}

export function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function serializeProject(row: ProjectRow, includeAuthorFields: boolean) {
  const base = {
    id: row.id,
    slug: row.slug,
    title: row.title,
    mark: row.mark,
    subtitle: row.subtitle,
    brief: safeJsonParse<Record<string, unknown>>(row.brief_json, {}),
    pinRequired: row.pin_required === 1,
    allowGuestComments: row.allow_guest_comments === 1,
    status: row.status,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (!includeAuthorFields) return base;
  return {
    ...base,
    pinCode: row.pin_code,
    pinVersion: row.pin_version,
    purgeGraceDays: row.purge_grace_days,
    isProtected: row.is_protected === 1,
    storageBytes: row.storage_bytes,
  };
}

export function serializeItem(row: ItemRow) {
  return {
    id: row.id,
    projectId: row.project_id,
    stage: row.stage,
    title: row.title,
    description: row.description,
    tags: safeJsonParse<string[]>(row.tags_json, []),
    mediaUrl: `/media/${row.project_id}/${row.id}/main`,
    thumbUrl: row.thumb_r2_key
      ? `/media/${row.project_id}/${row.id}/thumb`
      : `/media/${row.project_id}/${row.id}/main`,
    mimeType: row.mime_type,
    w: row.width,
    h: row.height,
    sizeBytes: row.size_bytes,
    contentHash: row.content_hash,
    darkPlate: row.dark_plate === 1,
    rating: row.rating,
    sortOrder: row.sort_order,
    isStarred: row.is_starred === 1,
    isHidden: row.is_hidden === 1,
    isTrackCover: row.is_track_cover === 1,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function serializeRelation(row: RelationRow) {
  return {
    id: row.id,
    projectId: row.project_id,
    sourceItemId: row.source_item_id,
    targetItemId: row.target_item_id,
    relationType: row.relation_type,
    relationTags: safeJsonParse<string[]>(row.relation_tags_json, []),
    note: row.note,
    createdAt: row.created_at,
  };
}

export function serializeComment(row: CommentRow) {
  return {
    id: row.id,
    itemId: row.item_id,
    author: row.author_name,
    isAuthor: row.is_author === 1,
    tag: row.tag,
    text: row.text,
    x: row.x_pct,
    y: row.y_pct,
    resolved: row.resolved === 1,
    createdAt: row.created_at,
  };
}
