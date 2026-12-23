#!/usr/bin/env node
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { DraftDropClient, runDoctor } from "./client.js";
import { cropSplitImage } from "./image.js";
import { importWallConfig } from "./import-demo.js";
import {
  archiveInboxFiles,
  loadProjectConfig,
  resolveWorkspaceDir,
  scanDirectory,
  scanInbox,
} from "./inbox.js";

const server = new McpServer({
  name: "draftdrop-mcp",
  version: "0.2.0",
});

function jsonResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function getClient(baseUrl?: string) {
  return new DraftDropClient({ baseUrl });
}

server.tool(
  "env_doctor",
  "Check DraftDrop CLI/MCP readiness: Node version, .draftdrop.json validity (zero secrets), DRAFTDROP_URL health, and DRAFTDROP_API_KEY auth scope without ever printing secrets.",
  {
    dir: z.string().optional().describe("Design project directory to inspect for .draftdrop.json (defaults to cwd)"),
    baseUrl: z.string().optional(),
    offline: z.boolean().optional().describe("Skip remote network checks"),
  },
  async ({ dir, baseUrl, offline }) => {
    const report = await runDoctor({ cwd: dir, baseUrl, offline });
    return jsonResult(report);
  },
);

server.tool(
  "dir_scan",
  "Read-only scan of any design project directory for images (skips hidden and build directories; returns relative/absolute paths, dimensions, SHA-256, and alreadyArchived flags). Never creates directories or modifies files.",
  {
    dir: z.string().min(1).describe("Design project directory to scan"),
    maxDepth: z.number().int().min(0).max(8).optional().describe("Maximum subdirectory depth (default: 4)"),
    workspace: z.string().optional().describe("Optional workspace directory containing archive/manifest.json for alreadyArchived checks"),
  },
  async ({ dir, maxDepth, workspace }) => {
    let workspaceDir: string | undefined;
    if (workspace?.trim()) {
      workspaceDir = resolveWorkspaceDir(workspace);
    } else if (process.env.DRAFTDROP_WORKSPACE?.trim()) {
      workspaceDir = resolveWorkspaceDir(process.env.DRAFTDROP_WORKSPACE);
    } else {
      try {
        const cfg = await loadProjectConfig(dir);
        if (cfg?.config.workspace) {
          workspaceDir = path.resolve(cfg.configDir, cfg.config.workspace);
        }
      } catch {
        // Ignore broken .draftdrop.json during read-only scan; env_doctor surfaces config errors
      }
    }
    const res = await scanDirectory(dir, {
      maxDepth,
      workspaceDir,
    });
    return jsonResult(res);
  },
);

server.tool(
  "inbox_scan",
  "Scan local inbox/ directory for unprocessed design images (returns absolute paths, dimensions, SHA-256, and alreadyArchived flags so the calling Agent can inspect them visually).",
  {
    workspace: z.string().optional().describe("Workspace directory containing inbox/ and archive/"),
  },
  async ({ workspace }) => {
    const res = await scanInbox(resolveWorkspaceDir(workspace));
    return jsonResult(res);
  },
);

server.tool(
  "image_crop_split",
  "Crop/split a photo or screenshot into one or more clean images using sharp (supports normalized [0..1] boxes from the calling Agent, autoDetect for multi-sketch sheets, trim, rotation, and pencil sketch enhancement). Never modifies the original file.",
  {
    inputPath: z.string().describe("Absolute or relative path to source image"),
    outputDir: z.string().optional().describe("Output directory (defaults to <workspace>/staging/<stem>)"),
    workspace: z.string().optional().describe("Workspace directory for default staging path"),
    boxes: z
      .array(
        z.object({
          x: z.number().min(0).max(1),
          y: z.number().min(0).max(1),
          w: z.number().min(0.01).max(1),
          h: z.number().min(0.01).max(1),
          label: z.string().optional(),
        }),
      )
      .optional()
      .describe("Normalized crop boxes in 0..1 coordinates"),
    autoDetect: z.boolean().optional().describe("Auto-detect separated sketches on light paper background"),
    rotate: z.number().optional().describe("Extra rotation angle in degrees (e.g. 90, 180, 270)"),
    trim: z.boolean().optional().describe("Automatically trim uniform outer margins"),
    enhanceSketch: z.boolean().optional().describe("Enhance pencil/pen paper sketches (grayscale + contrast + sharpen)"),
    format: z.enum(["webp", "png"]).optional().describe("Output image format (default: webp)"),
  },
  async ({ inputPath, outputDir, workspace, boxes, autoDetect, rotate, trim, enhanceSketch, format }) => {
    const ws = resolveWorkspaceDir(workspace);
    const dest =
      outputDir || path.join(ws, "staging", path.basename(inputPath, path.extname(inputPath)));
    const crops = await cropSplitImage(inputPath, {
      outputDir: dest,
      boxes,
      autoDetect,
      rotate,
      trim,
      enhanceSketch,
      format,
    });
    return jsonResult({ inputPath: path.resolve(inputPath), outputDir: path.resolve(dest), crops });
  },
);

server.tool(
  "inbox_archive",
  "Archive processed inbox originals and derived crops into archive/<projectSlug>/<YYYY-MM-DD>/ and record mapping in manifest.json (idempotent; never writes secrets).",
  {
    projectSlug: z.string().min(1).describe("Target DraftDrop project slug"),
    originalPaths: z.array(z.string()).min(1).describe("Original image paths to archive"),
    derivedPaths: z.array(z.string()).optional().describe("Derived cropped/processed image paths"),
    itemIds: z.array(z.string()).optional().describe("Uploaded DraftDrop item IDs"),
    note: z.string().optional().describe("Optional processing note"),
    workspace: z.string().optional().describe("Workspace directory"),
  },
  async ({ projectSlug, originalPaths, derivedPaths, itemIds, note, workspace }) => {
    const res = await archiveInboxFiles(resolveWorkspaceDir(workspace), {
      projectSlug,
      originalPaths,
      derivedPaths,
      itemIds,
      note,
    });
    return jsonResult(res);
  },
);

server.tool(
  "project_list",
  "List DraftDrop projects and global R2 storage quota status.",
  {
    baseUrl: z.string().optional(),
  },
  async ({ baseUrl }) => {
    const res = await getClient(baseUrl).listProjects();
    return jsonResult(res);
  },
);

server.tool(
  "project_get",
  "Fetch a DraftDrop project's metadata, existing items (with IDs, stages, titles, tags, hashes), evolution/reference relations, and comments so the Agent can avoid duplicates and link new uploads accurately.",
  {
    projectSlug: z.string().min(1).describe("Target DraftDrop project slug"),
    baseUrl: z.string().optional(),
  },
  async ({ projectSlug, baseUrl }) => {
    const res = await getClient(baseUrl).bootstrapProject(projectSlug);
    return jsonResult(res);
  },
);

server.tool(
  "project_create",
  "Create an isolated DraftDrop project and return its short link, sketches section link, 4-digit PIN, and expiry.",
  {
    title: z.string().min(1),
    mark: z.string().optional(),
    subtitle: z.string().optional(),
    slug: z.string().optional(),
    pinCode: z.string().regex(/^\d{4}$/).optional(),
    expiresInDays: z.number().int().min(1).max(3650).optional(),
    baseUrl: z.string().optional(),
  },
  async ({ title, mark, subtitle, slug, pinCode, expiresInDays, baseUrl }) => {
    const client = getClient(baseUrl);
    const res = await client.createProject({ title, mark, subtitle, slug, pinCode, expiresInDays });
    const s = String(res.project.slug);
    return jsonResult({
      ...res,
      shareUrl: `${client.baseUrl}/p/${s}`,
      sketchesUrl: `${client.baseUrl}/p/${s}/sketches`,
      referencesUrl: `${client.baseUrl}/p/${s}/references`,
    });
  },
);

server.tool(
  "draft_upload",
  "Optimize (WebP + 800px thumbnail via sharp) and upload a design draft or reference image with stage, title, preliminary description, and tags to a DraftDrop project.",
  {
    projectSlug: z.string().min(1),
    filePath: z.string().min(1),
    stage: z.enum(["reference", "sketch", "draft", "revision", "final"]).default("sketch"),
    title: z.string().optional(),
    description: z.string().optional().describe("Preliminary or detailed design description written by the Agent"),
    tags: z.array(z.string()).optional(),
    darkPlate: z.boolean().optional(),
    keepOriginal: z.boolean().optional(),
    baseUrl: z.string().optional(),
  },
  async ({ projectSlug, filePath, stage, title, description, tags, darkPlate, keepOriginal, baseUrl }) => {
    const res = await getClient(baseUrl).uploadFile(projectSlug, filePath, {
      stage,
      title,
      description,
      tags,
      darkPlate,
      keepOriginal,
      source: "mcp",
    });
    return jsonResult(res);
  },
);

server.tool(
  "draft_link",
  "Link two items within a DraftDrop project: either `evolved_from` (parent -> child iteration) or `inspired_by` (reference -> draft with relevance tags).",
  {
    projectSlug: z.string().min(1),
    sourceItemId: z.string().min(1).describe("Upstream parent draft or reference item ID"),
    targetItemId: z.string().min(1).describe("Downstream target draft item ID"),
    relationType: z.enum(["evolved_from", "inspired_by"]),
    relationTags: z.array(z.string()).optional().describe("Relevance tags (e.g. ['45°切角', '正负形'])"),
    note: z.string().optional(),
    baseUrl: z.string().optional(),
  },
  async ({ projectSlug, sourceItemId, targetItemId, relationType, relationTags, note, baseUrl }) => {
    const res = await getClient(baseUrl).createRelation(projectSlug, {
      sourceItemId,
      targetItemId,
      relationType,
      relationTags,
      note,
    });
    return jsonResult(res);
  },
);

server.tool(
  "draft_manage",
  "Update metadata on an existing DraftDrop item (rating 0..5, sortOrder, isStarred, isHidden, stage, title, description, isTrackCover).",
  {
    projectSlug: z.string().min(1),
    itemId: z.string().min(1),
    title: z.string().optional(),
    description: z.string().optional(),
    stage: z.enum(["reference", "sketch", "draft", "revision", "final"]).optional(),
    tags: z.array(z.string()).optional(),
    rating: z.number().int().min(0).max(5).optional(),
    sortOrder: z.number().optional(),
    isStarred: z.boolean().optional(),
    isHidden: z.boolean().optional(),
    isTrackCover: z.boolean().optional(),
    baseUrl: z.string().optional(),
  },
  async ({ projectSlug, itemId, baseUrl, ...payload }) => {
    const res = await getClient(baseUrl).updateItem(projectSlug, itemId, payload);
    return jsonResult(res);
  },
);

server.tool(
  "import_wall_config",
  "Import a legacy DraftDrop wall.config.json and its local assets into an online DraftDrop project with evolution and reference relations.",
  {
    configPath: z.string().default("examples/demo-wall/wall.config.json"),
    slug: z.string().optional(),
    pinCode: z.string().regex(/^\d{4}$/).optional(),
    limit: z.number().int().min(1).optional(),
    baseUrl: z.string().optional(),
  },
  async ({ configPath, slug, pinCode, limit, baseUrl }) => {
    const res = await importWallConfig(getClient(baseUrl), { configPath, slug, pinCode, limit });
    return jsonResult(res);
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`draftdrop-mcp error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
