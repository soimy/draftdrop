#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "node:util";
import { DraftDropClient, type RelationType, type Stage } from "./client.js";
import { cropSplitImage, type NormalizedBox } from "./image.js";
import { importWallConfig } from "./import-demo.js";
import { archiveInboxFiles, resolveWorkspaceDir, scanInbox } from "./inbox.js";

function splitCsv(val: string | undefined): string[] {
  if (!val) return [];
  return val
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function makeClient(values: Record<string, unknown>): DraftDropClient {
  return new DraftDropClient({
    baseUrl: typeof values.url === "string" ? values.url : undefined,
    apiKey: typeof values["api-key"] === "string" ? values["api-key"] : undefined,
  });
}

function printJson(data: unknown) {
  process.stdout.write(JSON.stringify(data, null, 2) + "\n");
}

function printHelp() {
  process.stdout.write(`DraftDrop CLI — local inbox, sharp image tools & remote publishing

Usage:
  draftdrop inbox scan [--workspace <dir>]
  draftdrop inbox archive --project <slug> --originals <p1,p2> [--derived <d1,d2>] [--item-ids <id1,id2>] [--note <text>] [--workspace <dir>]
  draftdrop image split <file> [--out <dir>] [--auto] [--boxes <json>] [--trim] [--enhance-sketch] [--rotate <deg>] [--format webp|png]
  draftdrop project ls
  draftdrop project create --title <title> [--mark <mark>] [--subtitle <text>] [--slug <slug>] [--pin <4digits>] [--days <30>]
  draftdrop upload <file> --project <slug> [--stage reference|sketch|draft|revision|final] [--title <title>] [--desc <desc>] [--tags <a,b>] [--parent <id>] [--ref <id>] [--ref-tags <a,b>] [--keep-original] [--dark-plate]
  draftdrop link --project <slug> --source <id> --target <id> --type <evolved_from|inspired_by> [--tags <a,b>] [--note <text>]
  draftdrop item update --project <slug> --id <itemId> [--rating <0-5>] [--star|--unstar] [--hide|--unhide] [--stage <stage>] [--title <title>] [--desc <desc>]
  draftdrop import-demo [--config examples/demo-wall/wall.config.json] [--slug <slug>] [--pin <4digits>] [--limit <n>]

Global options / env vars:
  --url <baseUrl>       (env: DRAFTDROP_URL, default: https://draftdrop.nanoo.app)
  --api-key <key>       (env: DRAFTDROP_API_KEY)
  --workspace <dir>     (env: DRAFTDROP_WORKSPACE, default: ./draftdrop-workspace)
`);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: false,
    options: {
      help: { type: "boolean", short: "h" },
      url: { type: "string" },
      "api-key": { type: "string" },
      workspace: { type: "string" },
      project: { type: "string", short: "p" },
      originals: { type: "string" },
      derived: { type: "string" },
      "item-ids": { type: "string" },
      note: { type: "string" },
      out: { type: "string" },
      auto: { type: "boolean" },
      boxes: { type: "string" },
      trim: { type: "boolean" },
      "enhance-sketch": { type: "boolean" },
      rotate: { type: "string" },
      format: { type: "string" },
      title: { type: "string" },
      mark: { type: "string" },
      subtitle: { type: "string" },
      slug: { type: "string" },
      pin: { type: "string" },
      days: { type: "string" },
      stage: { type: "string" },
      desc: { type: "string" },
      tags: { type: "string" },
      parent: { type: "string" },
      ref: { type: "string" },
      "ref-tags": { type: "string" },
      "keep-original": { type: "boolean" },
      "dark-plate": { type: "boolean" },
      source: { type: "string" },
      target: { type: "string" },
      type: { type: "string" },
      id: { type: "string" },
      rating: { type: "string" },
      star: { type: "boolean" },
      unstar: { type: "boolean" },
      hide: { type: "boolean" },
      unhide: { type: "boolean" },
      config: { type: "string" },
      limit: { type: "string" },
    },
  });

  if (values.help || positionals.length === 0) {
    printHelp();
    return;
  }

  const [cmd, sub, arg3] = positionals;

  if (cmd === "inbox" && sub === "scan") {
    const res = await scanInbox(resolveWorkspaceDir(typeof values.workspace === "string" ? values.workspace : undefined));
    printJson(res);
    return;
  }

  if (cmd === "inbox" && sub === "archive") {
    const projectSlug = String(values.project || "").trim();
    const originalPaths = splitCsv(typeof values.originals === "string" ? values.originals : "");
    if (!projectSlug || !originalPaths.length) {
      throw new Error("--project and --originals are required");
    }
    const res = await archiveInboxFiles(
      resolveWorkspaceDir(typeof values.workspace === "string" ? values.workspace : undefined),
      {
        projectSlug,
        originalPaths,
        derivedPaths: splitCsv(typeof values.derived === "string" ? values.derived : ""),
        itemIds: splitCsv(typeof values["item-ids"] === "string" ? values["item-ids"] : ""),
        note: typeof values.note === "string" ? values.note : "",
      },
    );
    printJson(res);
    return;
  }

  if (cmd === "image" && sub === "split") {
    const inputFile = arg3;
    if (!inputFile) throw new Error("Input image file path is required");
    const ws = resolveWorkspaceDir(typeof values.workspace === "string" ? values.workspace : undefined);
    const outDir =
      typeof values.out === "string"
        ? values.out
        : path.join(ws, "staging", path.basename(inputFile, path.extname(inputFile)));
    const boxes =
      typeof values.boxes === "string" ? (JSON.parse(values.boxes) as NormalizedBox[]) : undefined;
    const res = await cropSplitImage(inputFile, {
      outputDir: outDir,
      boxes,
      autoDetect: Boolean(values.auto),
      trim: Boolean(values.trim),
      enhanceSketch: Boolean(values["enhance-sketch"]),
      rotate: typeof values.rotate === "string" ? Number(values.rotate) : undefined,
      format: values.format === "png" ? "png" : "webp",
    });
    printJson({ inputFile: path.resolve(inputFile), outputDir: path.resolve(outDir), crops: res });
    return;
  }

  if (cmd === "project" && sub === "ls") {
    const client = makeClient(values);
    printJson(await client.listProjects());
    return;
  }

  if (cmd === "project" && sub === "create") {
    const client = makeClient(values);
    const title = String(values.title || "").trim();
    if (!title) throw new Error("--title is required");
    const res = await client.createProject({
      title,
      mark: typeof values.mark === "string" ? values.mark : undefined,
      subtitle: typeof values.subtitle === "string" ? values.subtitle : undefined,
      slug: typeof values.slug === "string" ? values.slug : undefined,
      pinCode: typeof values.pin === "string" ? values.pin : undefined,
      expiresInDays: typeof values.days === "string" ? Number(values.days) : undefined,
    });
    const slug = String(res.project.slug);
    printJson({
      ...res,
      shareUrl: `${client.baseUrl}/p/${slug}`,
      sketchesUrl: `${client.baseUrl}/p/${slug}/sketches`,
    });
    return;
  }

  if (cmd === "upload") {
    const filePath = sub;
    const slug = String(values.project || "").trim();
    if (!filePath || !slug) throw new Error("Usage: draftdrop upload <file> --project <slug>");
    const client = makeClient(values);
    const res = await client.uploadFile(slug, filePath, {
      stage: (typeof values.stage === "string" ? values.stage : "sketch") as Stage,
      title: typeof values.title === "string" ? values.title : undefined,
      description: typeof values.desc === "string" ? values.desc : undefined,
      tags: splitCsv(typeof values.tags === "string" ? values.tags : ""),
      keepOriginal: Boolean(values["keep-original"]),
      darkPlate: Boolean(values["dark-plate"]),
      source: "cli",
    });

    const itemId = String(res.item.id);
    if (typeof values.parent === "string" && values.parent.trim()) {
      await client.createRelation(slug, {
        sourceItemId: values.parent.trim(),
        targetItemId: itemId,
        relationType: "evolved_from",
      });
    }
    if (typeof values.ref === "string" && values.ref.trim()) {
      await client.createRelation(slug, {
        sourceItemId: values.ref.trim(),
        targetItemId: itemId,
        relationType: "inspired_by",
        relationTags: splitCsv(typeof values["ref-tags"] === "string" ? values["ref-tags"] : ""),
      });
    }
    printJson(res);
    return;
  }

  if (cmd === "link") {
    const slug = String(values.project || "").trim();
    const sourceItemId = String(values.source || "").trim();
    const targetItemId = String(values.target || "").trim();
    const relationType = String(values.type || "evolved_from").trim() as RelationType;
    if (!slug || !sourceItemId || !targetItemId) {
      throw new Error("--project, --source, and --target are required");
    }
    const client = makeClient(values);
    const res = await client.createRelation(slug, {
      sourceItemId,
      targetItemId,
      relationType,
      relationTags: splitCsv(typeof values.tags === "string" ? values.tags : ""),
      note: typeof values.note === "string" ? values.note : "",
    });
    printJson(res);
    return;
  }

  if (cmd === "item" && sub === "update") {
    const slug = String(values.project || "").trim();
    const itemId = String(values.id || "").trim();
    if (!slug || !itemId) throw new Error("--project and --id are required");
    const client = makeClient(values);
    const payload: Parameters<DraftDropClient["updateItem"]>[2] = {};
    if (typeof values.title === "string") payload.title = values.title;
    if (typeof values.desc === "string") payload.description = values.desc;
    if (typeof values.stage === "string") payload.stage = values.stage as Stage;
    if (typeof values.rating === "string") payload.rating = Number(values.rating);
    if (values.star) payload.isStarred = true;
    if (values.unstar) payload.isStarred = false;
    if (values.hide) payload.isHidden = true;
    if (values.unhide) payload.isHidden = false;
    printJson(await client.updateItem(slug, itemId, payload));
    return;
  }

  if (cmd === "import-demo") {
    const client = makeClient(values);
    const configPath = typeof values.config === "string" ? values.config : "examples/demo-wall/wall.config.json";
    const res = await importWallConfig(client, {
      configPath,
      slug: typeof values.slug === "string" ? values.slug : undefined,
      pinCode: typeof values.pin === "string" ? values.pin : undefined,
      keepOriginal: Boolean(values["keep-original"]),
      limit: typeof values.limit === "string" ? Number(values.limit) : undefined,
    });
    printJson(res);
    return;
  }

  throw new Error(`Unknown command: ${positionals.join(" ")}`);
}

main().catch((err) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
