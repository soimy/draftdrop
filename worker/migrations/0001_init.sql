-- DraftDrop Phase 1 Initial Schema
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  mark TEXT NOT NULL DEFAULT 'DraftDrop',
  subtitle TEXT NOT NULL DEFAULT '',
  brief_json TEXT NOT NULL DEFAULT '{}',
  pin_code TEXT NOT NULL,
  pin_version INTEGER NOT NULL DEFAULT 1,
  pin_required INTEGER NOT NULL DEFAULT 1,
  allow_guest_comments INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'purged')),
  expires_at INTEGER NOT NULL,
  purge_grace_days INTEGER NOT NULL DEFAULT 14,
  is_protected INTEGER NOT NULL DEFAULT 0,
  storage_bytes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_projects_status_expires ON projects(status, expires_at);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK (scope IN ('admin', 'project:manage', 'project:upload')),
  project_id TEXT NULL REFERENCES projects(id) ON DELETE CASCADE,
  revoked_at INTEGER NULL,
  last_used_at INTEGER NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_keys_project ON api_keys(project_id);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('reference', 'sketch', 'draft', 'revision', 'final')),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  r2_key TEXT NOT NULL,
  thumb_r2_key TEXT NULL,
  mime_type TEXT NOT NULL,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL,
  dark_plate INTEGER NOT NULL DEFAULT 0,
  rating INTEGER NOT NULL DEFAULT 0 CHECK (rating >= 0 AND rating <= 5),
  sort_order REAL NOT NULL,
  is_starred INTEGER NOT NULL DEFAULT 0,
  is_hidden INTEGER NOT NULL DEFAULT 0,
  is_track_cover INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'cli', 'mcp', 'import')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_items_project_query ON items(project_id, is_hidden, stage, sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS idx_items_project_hash ON items(project_id, content_hash);

CREATE TABLE IF NOT EXISTS item_relations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  target_item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL CHECK (relation_type IN ('evolved_from', 'inspired_by')),
  relation_tags_json TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(source_item_id, target_item_id, relation_type)
);

CREATE INDEX IF NOT EXISTS idx_relations_project ON item_relations(project_id, relation_type);
CREATE INDEX IF NOT EXISTS idx_relations_target ON item_relations(target_item_id);
CREATE INDEX IF NOT EXISTS idx_relations_source ON item_relations(source_item_id);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  author_name TEXT NOT NULL,
  is_author INTEGER NOT NULL DEFAULT 0,
  tag TEXT NOT NULL DEFAULT 'idea' CHECK (tag IN ('fix', 'praise', 'idea', 'question')),
  text TEXT NOT NULL,
  x_pct REAL NULL,
  y_pct REAL NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comments_project_item ON comments(project_id, item_id, created_at);

CREATE TABLE IF NOT EXISTS access_requests (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requester_email TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'handled')),
  email_sent INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_access_requests_project ON access_requests(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);
