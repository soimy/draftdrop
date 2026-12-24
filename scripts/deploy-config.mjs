import fs from "node:fs";
import path from "node:path";

export const DEFAULT_CONFIG_FILENAME = "deploy.local.json";

export const DEFAULT_DEPLOY_CONFIG = Object.freeze({
  workerName: "draftdrop",
  d1Name: "draftdrop-db",
  d1Id: "",
  r2BucketName: "draftdrop-media",
  domains: [],
  authorEmail: "",
  senderEmail: "",
  appOrigin: "",
  mediaCdnOrigin: "",
});

export function resolveDeployConfigPath(explicitPath) {
  const fromEnv = process.env.DRAFTDROP_DEPLOY_CONFIG?.trim();
  const target = explicitPath?.trim() || fromEnv || DEFAULT_CONFIG_FILENAME;
  return path.resolve(process.cwd(), target);
}

export function loadLocalDeployConfig(explicitPath) {
  const configPath = resolveDeployConfigPath(explicitPath);
  if (!fs.existsSync(configPath)) return {};
  const raw = fs.readFileSync(configPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${path.basename(configPath)} must be a JSON object`);
  }
  return parsed;
}

export function writeLocalDeployConfig(config, explicitPath) {
  const configPath = resolveDeployConfigPath(explicitPath);
  const clean = {};
  const strFields = [
    "accountId",
    "workerName",
    "d1Name",
    "d1Id",
    "r2BucketName",
    "authorEmail",
    "senderEmail",
    "appOrigin",
    "mediaCdnOrigin",
  ];
  for (const key of strFields) {
    if (typeof config[key] === "string" && config[key].trim()) {
      clean[key] = config[key].trim();
    } else if (key !== "accountId" && key in DEFAULT_DEPLOY_CONFIG) {
      clean[key] = config[key] ?? "";
    }
  }
  clean.domains = Array.isArray(config.domains)
    ? config.domains.map((d) => String(d).trim()).filter(Boolean)
    : [];
  fs.writeFileSync(configPath, JSON.stringify(clean, null, 2) + "\n", "utf8");
  return { configPath, config: clean };
}
