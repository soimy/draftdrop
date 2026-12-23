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

export function resolveWorkspaceDir(explicit?: string): string {
  return path.resolve(explicit || process.env.DRAFTDROP_WORKSPACE || "draftdrop-workspace");
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function collectFiles(dir: string, maxDepth = 2, depth = 0): Promise<string[]> {
  if (!(await exists(dir))) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory() && depth < maxDepth) {
      out.push(...(await collectFiles(full, maxDepth, depth + 1)));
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
  const safeSlug = opts.projectSlug.replace(/[^a-zA-Z0-9_-]/g, "_");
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
