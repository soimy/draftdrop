import fs from "node:fs/promises";
import path from "node:path";
import { inspectImage, isSupportedImagePath, sha256File, type ImageInfo } from "./image.js";

export interface ManifestEntry {
  archivedAt: string;
  projectSlug: string;
  originalFile: string;
  originalSha256: string;
  derivedFiles: string[];
  itemIds: string[];
  note: string;
}

export interface InboxScanItem extends ImageInfo {
  relativePath: string;
  alreadyArchived: boolean;
}

export interface InboxScanResult {
  workspaceDir: string;
  inboxDir: string;
  files: InboxScanItem[];
  pendingCount: number;
  archivedCount: number;
}

export interface ArchiveOptions {
  projectSlug: string;
  originalPaths: string[];
  derivedPaths?: string[];
  itemIds?: string[];
  note?: string;
  date?: string;
}

export interface ArchiveResult {
  archiveDir: string;
  manifestPath: string;
  archivedOriginals: string[];
  archivedDerived: string[];
}

export interface ProjectConfig {
  projectSlug?: string;
  baseUrl?: string;
  workspace?: string;
}

export interface LoadedProjectConfig {
  config: ProjectConfig;
  configPath: string;
  configDir: string;
}

export interface DirScanItem extends ImageInfo {
  relativePath: string;
  alreadyArchived: boolean;
}

export interface DirScanResult {
  targetDir: string;
  files: DirScanItem[];
  totalCount: number;
  alreadyArchivedCount: number;
}

export const PROJECT_CONFIG_NAME = ".draftdrop.json";
const SECRET_KEY_RE = /api.?key|secret|token|password|authorization/i;
const SECRET_VALUE_RE = /\bdd_(?:master|k)_[a-zA-Z0-9_-]+/i;
const DEFAULT_IGNORE_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  "archive",
  "staging",
  "draftdrop-workspace",
]);

export function resolveWorkspaceDir(explicit?: string): string {
  return path.resolve(explicit || process.env.DRAFTDROP_WORKSPACE || "draftdrop-workspace");
}

function validateNoSecretKeys(value: unknown, configPath: string): void {
  if (typeof value === "string") {
    if (SECRET_VALUE_RE.test(value)) {
      throw new Error(
        `Refusing to load ${configPath}: detected a DraftDrop API key value. Keep API keys in environment variables only.`,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) validateNoSecretKeys(item, configPath);
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(key)) {
        throw new Error(
          `Refusing to load ${configPath}: forbidden secret-like key "${key}". Keep API keys in environment variables only.`,
        );
      }
      validateNoSecretKeys(val, configPath);
    }
  }
}

async function parseProjectConfigFile(candidate: string, configDir: string): Promise<LoadedProjectConfig> {
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(candidate, "utf8"));
  } catch {
    throw new Error(`Invalid JSON in ${candidate}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid ${candidate}: expected a JSON object`);
  }
  validateNoSecretKeys(raw, candidate);
  const obj = raw as Record<string, unknown>;
  const config: ProjectConfig = {};
  if (typeof obj.projectSlug === "string" && obj.projectSlug.trim()) {
    config.projectSlug = obj.projectSlug.trim();
  }
  if (typeof obj.baseUrl === "string" && obj.baseUrl.trim()) {
    config.baseUrl = obj.baseUrl.trim().replace(/\/+$/, "");
  }
  if (typeof obj.workspace === "string" && obj.workspace.trim()) {
    config.workspace = obj.workspace.trim();
  }
  return { config, configPath: candidate, configDir };
}

export async function loadProjectConfigExact(dir: string): Promise<LoadedProjectConfig | null> {
  const absDir = path.resolve(dir);
  const candidate = path.join(absDir, PROJECT_CONFIG_NAME);
  if (!(await exists(candidate))) return null;
  return parseProjectConfigFile(candidate, absDir);
}

export async function loadProjectConfig(startDir?: string): Promise<LoadedProjectConfig | null> {
  let cur = path.resolve(startDir || process.cwd());
  while (true) {
    const candidate = path.join(cur, PROJECT_CONFIG_NAME);
    if (await exists(candidate)) {
      return parseProjectConfigFile(candidate, cur);
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

export async function writeProjectConfig(
  targetDir: string,
  cfg: ProjectConfig,
): Promise<{ configPath: string; config: ProjectConfig }> {
  const absDir = path.resolve(targetDir);
  await fs.mkdir(absDir, { recursive: true });
  const configPath = path.join(absDir, PROJECT_CONFIG_NAME);
  // Strictly persist only non-secret metadata fields
  const clean: ProjectConfig = {};
  if (cfg.projectSlug?.trim()) clean.projectSlug = cfg.projectSlug.trim();
  if (cfg.baseUrl?.trim()) clean.baseUrl = cfg.baseUrl.trim().replace(/\/+$/, "");
  if (cfg.workspace?.trim()) clean.workspace = cfg.workspace.trim();
  await fs.writeFile(configPath, JSON.stringify(clean, null, 2) + "\n", "utf8");
  return { configPath, config: clean };
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function collectFiles(
  dir: string,
  maxDepth = 2,
  depth = 0,
  ignoreDirs: Set<string> = DEFAULT_IGNORE_DIRS,
): Promise<string[]> {
  if (!(await exists(dir))) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (ignoreDirs.has(e.name)) continue;
      if (depth < maxDepth) {
        out.push(...(await collectFiles(full, maxDepth, depth + 1, ignoreDirs)));
      }
    } else if (e.isFile() && isSupportedImagePath(full)) {
      out.push(full);
    }
  }
  return out.sort();
}

async function loadArchivedHashes(archiveRoot: string): Promise<Set<string>> {
  const hashes = new Set<string>();
  if (!(await exists(archiveRoot))) return hashes;

  async function walk(dir: string, depth: number) {
    if (depth > 4) return;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        await walk(full, depth + 1);
      } else if (e.isFile() && e.name === "manifest.json") {
        try {
          const parsed = JSON.parse(await fs.readFile(full, "utf8"));
          const list = Array.isArray(parsed.entries) ? parsed.entries : [];
          for (const item of list) {
            if (typeof item?.originalSha256 === "string") hashes.add(item.originalSha256);
          }
        } catch {
          // ignore corrupted manifest
        }
      }
    }
  }

  await walk(archiveRoot, 0);
  return hashes;
}

export async function scanInbox(workspaceDir: string): Promise<InboxScanResult> {
  const ws = resolveWorkspaceDir(workspaceDir);
  const inboxDir = path.join(ws, "inbox");
  const archiveDir = path.join(ws, "archive");
  await fs.mkdir(inboxDir, { recursive: true });

  const [filePaths, archivedHashes] = await Promise.all([
    collectFiles(inboxDir, 2),
    loadArchivedHashes(archiveDir),
  ]);

  const files: InboxScanItem[] = [];
  for (const fp of filePaths) {
    const info = await inspectImage(fp);
    files.push({
      ...info,
      relativePath: path.relative(inboxDir, fp),
      alreadyArchived: archivedHashes.has(info.sha256),
    });
  }

  const archivedCount = files.filter((f) => f.alreadyArchived).length;
  return {
    workspaceDir: ws,
    inboxDir,
    files,
    pendingCount: files.length - archivedCount,
    archivedCount,
  };
}

/**
 * Read-only scan of any design project directory. Never creates directories or moves/modifies files.
 */
export async function scanDirectory(
  targetDir: string,
  opts: { maxDepth?: number; workspaceDir?: string } = {},
): Promise<DirScanResult> {
  const absDir = path.resolve(targetDir);
  let st: Awaited<ReturnType<typeof fs.stat>>;
  try {
    st = await fs.stat(absDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new Error(`Directory not found: ${absDir}`);
    }
    throw err;
  }
  if (!st.isDirectory()) {
    throw new Error(`Not a directory: ${absDir}`);
  }
  const maxDepth = Number.isFinite(opts.maxDepth) ? Math.max(0, Math.min(8, Math.floor(opts.maxDepth!))) : 4;
  const archiveRoots: string[] = [];
  if (opts.workspaceDir) {
    archiveRoots.push(path.join(path.resolve(opts.workspaceDir), "archive"));
  }
  const localDotArchive = path.join(absDir, ".draftdrop", "archive");
  if (!archiveRoots.includes(localDotArchive)) {
    archiveRoots.push(localDotArchive);
  }

  const [filePaths, ...hashSets] = await Promise.all([
    collectFiles(absDir, maxDepth),
    ...archiveRoots.map((r) => loadArchivedHashes(r)),
  ]);
  const archivedHashes = new Set<string>();
  for (const s of hashSets) {
    for (const h of s) archivedHashes.add(h);
  }

  const files: DirScanItem[] = [];
  for (const fp of filePaths) {
    const info = await inspectImage(fp);
    files.push({
      ...info,
      relativePath: path.relative(absDir, fp),
      alreadyArchived: archivedHashes.has(info.sha256),
    });
  }

  const alreadyArchivedCount = files.filter((f) => f.alreadyArchived).length;
  return {
    targetDir: absDir,
    files,
    totalCount: files.length,
    alreadyArchivedCount,
  };
}

function isInsideDir(targetPath: string, parentDir: string): boolean {
  const rel = path.relative(parentDir, targetPath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function moveOrCopySafely(
  srcPath: string,
  destDir: string,
  allowMove: boolean,
): Promise<{ destPath: string; sha256: string }> {
  const absSrc = path.resolve(srcPath);
  const baseName = path.basename(absSrc);
  const directDest = path.join(destDir, baseName);

  // Idempotency: if source is already gone but dest exists, keep existing archived file
  if (!(await exists(absSrc))) {
    if (await exists(directDest)) {
      return { destPath: directDest, sha256: await sha256File(directDest) };
    }
    throw new Error(`File not found: ${absSrc}`);
  }

  const srcHash = await sha256File(absSrc);
  let destPath = directDest;

  if (await exists(destPath)) {
    const existingHash = await sha256File(destPath);
    if (existingHash === srcHash) {
      if (allowMove && absSrc !== destPath) {
        await fs.unlink(absSrc);
      }
      return { destPath, sha256: srcHash };
    }
    const ext = path.extname(baseName);
    const stem = path.basename(baseName, ext);
    destPath = path.join(destDir, `${stem}_${srcHash.slice(0, 8)}${ext}`);
  }

  if (allowMove) {
    try {
      await fs.rename(absSrc, destPath);
    } catch {
      await fs.copyFile(absSrc, destPath);
      await fs.unlink(absSrc);
    }
  } else {
    await fs.copyFile(absSrc, destPath);
  }

  return { destPath, sha256: srcHash };
}

export async function archiveInboxFiles(
  workspaceDir: string,
  opts: ArchiveOptions,
): Promise<ArchiveResult> {
  const ws = resolveWorkspaceDir(workspaceDir);
  const inboxDir = path.join(ws, "inbox");
  const stagingDir = path.join(ws, "staging");
  const dateStr = opts.date || new Date().toISOString().slice(0, 10);
  const safeSlug = opts.projectSlug.trim().replace(/[^a-zA-Z0-9_-]/g, "_");
  if (!safeSlug || /^_+$/.test(safeSlug)) {
    throw new Error("Valid projectSlug is required for archiving");
  }
  const archiveDir = path.join(ws, "archive", safeSlug, dateStr);
  const origDir = path.join(archiveDir, "original");
  const derivedDir = path.join(archiveDir, "derived");

  await Promise.all([
    fs.mkdir(origDir, { recursive: true }),
    fs.mkdir(derivedDir, { recursive: true }),
  ]);

  const archivedDerived: string[] = [];
  for (const dp of opts.derivedPaths || []) {
    const absDp = path.resolve(dp);
    // Move derived files only if they live under workspace staging; otherwise copy safely
    const allowMove = isInsideDir(absDp, stagingDir);
    const res = await moveOrCopySafely(absDp, derivedDir, allowMove);
    archivedDerived.push(path.relative(archiveDir, res.destPath));
  }

  const manifestPath = path.join(archiveDir, "manifest.json");
  let manifest: { schemaVersion: number; projectSlug: string; entries: ManifestEntry[] } = {
    schemaVersion: 1,
    projectSlug: opts.projectSlug,
    entries: [],
  };
  if (await exists(manifestPath)) {
    try {
      const parsed = JSON.parse(await fs.readFile(manifestPath, "utf8"));
      if (Array.isArray(parsed.entries)) manifest = parsed;
    } catch {
      // start fresh if malformed
    }
  }

  const archivedOriginals: string[] = [];
  for (const op of opts.originalPaths) {
    const absOp = path.resolve(op);
    // Only move files that are inside inbox/; files outside inbox are copied to prevent data loss
    const allowMove = isInsideDir(absOp, inboxDir);
    const res = await moveOrCopySafely(absOp, origDir, allowMove);
    const relOrig = path.relative(archiveDir, res.destPath);
    archivedOriginals.push(res.destPath);

    const existingIdx = manifest.entries.findIndex(
      (e) => e.originalSha256 === res.sha256 && e.originalFile === relOrig,
    );
    const entry: ManifestEntry = {
      archivedAt: new Date().toISOString(),
      projectSlug: opts.projectSlug,
      originalFile: relOrig,
      originalSha256: res.sha256,
      derivedFiles: archivedDerived,
      itemIds: opts.itemIds || [],
      note: opts.note || "",
    };
    if (existingIdx >= 0) {
      const prev = manifest.entries[existingIdx];
      manifest.entries[existingIdx] = {
        ...entry,
        derivedFiles: [...new Set([...prev.derivedFiles, ...entry.derivedFiles])],
        itemIds: [...new Set([...prev.itemIds, ...entry.itemIds])],
      };
    } else {
      manifest.entries.push(entry);
    }
  }

  // Strictly never persist any API key or secret into local manifest.json
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  return {
    archiveDir,
    manifestPath,
    archivedOriginals,
    archivedDerived,
  };
}
