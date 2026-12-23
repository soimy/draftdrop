import fs from "node:fs/promises";
import path from "node:path";
import { DraftDropClient, type Stage } from "./client.js";

interface LegacyConfigItem {
  id: string;
  cat: string;
  path?: string;
  file?: string;
  title: string;
  desc?: string;
  tags?: string[];
  darkPlate?: boolean;
}

interface LegacyWallConfig {
  project?: {
    mark?: string;
    title?: string;
    subtitle?: string;
  };
  brief?: Record<string, unknown>;
  items?: LegacyConfigItem[];
}

// Known evolution & reference links for the bundled Zhixun VI demo wall
const DEMO_EVOLUTION_LINKS: Array<[string, string, string]> = [
  ["sk_04", "c_p1", "源自立体堡垒手绘草图"],
  ["sk_05", "c_p2", "源自硬派锐角连体手绘草图"],
  ["sk_02", "c_p3", "源自负形五星勋纹手绘草图"],
  ["sk_06", "c_p4", "源自破框锋芒五星手绘草图"],
  ["sk_10", "c_p5c", "从双矩形 45° 斜切手绘稿提纯为粗线框桁架"],
  ["c_p5c", "c_p5a", "演进为实心负空间斜切块面"],
  ["c_p5a", "c_p5b", "强化汉字可读性落地版本"],
  ["c_p5a", "c_p5a_eq1", "单标等宽三斜线纯矢量精修"],
  ["c_p5a", "c_p5a_eq2", "完整双块统一模数精修"],
];

const DEMO_REFERENCE_LINKS: Array<[string, string, string[], string]> = [
  ["01_fcb", "c_p5b", ["45°切角", "造型骨架"], "借鉴几何斜切与微断笔"],
  ["01_jishi", "c_p5a", ["造型骨架", "正负形"], "借鉴块面结构与稳重比例"],
  ["02_qax", "c_p3", ["正负形", "造型骨架"], "借鉴国家队稳重字标与负空间符号"],
];

function inferStage(it: LegacyConfigItem): Stage {
  if (it.cat === "sketch") return "sketch";
  if (it.cat === "concept") {
    if (it.id.includes("eq") || it.id === "c_p5b") return "final";
    if (it.id === "c_p5a") return "revision";
    return "draft";
  }
  return "reference";
}

export interface ImportDemoOptions {
  configPath: string;
  slug?: string;
  pinCode?: string;
  keepOriginal?: boolean;
  limit?: number;
}

export async function importWallConfig(client: DraftDropClient, opts: ImportDemoOptions) {
  const absConfig = path.resolve(opts.configPath);
  const baseDir = path.dirname(absConfig);
  const raw = JSON.parse(await fs.readFile(absConfig, "utf8")) as LegacyWallConfig;

  let projectSlug = opts.slug;
  let projectInfo: Record<string, unknown>;

  if (projectSlug) {
    try {
      const boot = await client.bootstrapProject(projectSlug);
      projectInfo = boot.project as Record<string, unknown>;
    } catch {
      const created = await client.createProject({
        slug: projectSlug,
        title: raw.project?.title || "Imported DraftDrop Wall",
        mark: raw.project?.mark || "DraftDrop",
        subtitle: raw.project?.subtitle || "",
        pinCode: opts.pinCode,
        brief: raw.brief,
      });
      projectInfo = created.project;
    }
  } else {
    const created = await client.createProject({
      title: raw.project?.title || "Imported DraftDrop Wall",
      mark: raw.project?.mark || "DraftDrop",
      subtitle: raw.project?.subtitle || "",
      pinCode: opts.pinCode,
      brief: raw.brief,
    });
    projectInfo = created.project;
    projectSlug = String(projectInfo.slug);
  }

  const allItems = Array.isArray(raw.items) ? raw.items : [];
  const slice = opts.limit && opts.limit > 0 ? allItems.slice(0, opts.limit) : allItems;

  const idMap = new Map<string, string>();
  let uploadedCount = 0;
  let deduplicatedCount = 0;
  let skippedCount = 0;

  for (const it of slice) {
    const rel = it.path || (it.file ? `./assets/${it.file}` : "");
    if (!rel) {
      skippedCount++;
      continue;
    }
    const imgPath = path.resolve(baseDir, rel);
    try {
      await fs.access(imgPath);
    } catch {
      skippedCount++;
      continue;
    }

    const res = await client.uploadFile(projectSlug, imgPath, {
      stage: inferStage(it),
      title: it.title,
      description: it.desc || "",
      tags: it.tags || [],
      darkPlate: Boolean(it.darkPlate),
      source: "import",
      keepOriginal: opts.keepOriginal,
    });

    idMap.set(it.id, String(res.item.id));
    if (res.deduplicated) deduplicatedCount++;
    else uploadedCount++;
  }

  let relationsCreated = 0;
  for (const [srcOld, tgtOld, note] of DEMO_EVOLUTION_LINKS) {
    const src = idMap.get(srcOld);
    const tgt = idMap.get(tgtOld);
    if (!src || !tgt) continue;
    await client.createRelation(projectSlug, {
      sourceItemId: src,
      targetItemId: tgt,
      relationType: "evolved_from",
      note,
    });
    relationsCreated++;
  }

  for (const [srcOld, tgtOld, tags, note] of DEMO_REFERENCE_LINKS) {
    const src = idMap.get(srcOld);
    const tgt = idMap.get(tgtOld);
    if (!src || !tgt) continue;
    await client.createRelation(projectSlug, {
      sourceItemId: src,
      targetItemId: tgt,
      relationType: "inspired_by",
      relationTags: tags,
      note,
    });
    relationsCreated++;
  }

  return {
    project: projectInfo,
    uploadedCount,
    deduplicatedCount,
    skippedCount,
    relationsCreated,
    shareUrl: `${client.baseUrl}/p/${projectSlug}`,
    sketchesUrl: `${client.baseUrl}/p/${projectSlug}/sketches`,
  };
}
