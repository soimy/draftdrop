#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import {
  DEFAULT_DEPLOY_CONFIG,
  loadLocalDeployConfig,
  resolveDeployConfigPath,
  writeLocalDeployConfig,
} from "./deploy-config.mjs";

const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 18;
const PROD_VARS_FILE = path.resolve(process.cwd(), ".prod.vars");

function checkNodeVersion() {
  const [maj, min] = process.versions.node.split(".").map(Number);
  const ok = maj > MIN_NODE_MAJOR || (maj === MIN_NODE_MAJOR && min >= MIN_NODE_MINOR);
  if (!ok) {
    throw new Error(
      `Node.js >= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR} is required by Cloudflare 'cf' CLI (current: ${process.version}).`,
    );
  }
}

function runCf(args, opts = {}) {
  const res = spawnSync("npx", ["cf", ...args], {
    stdio: opts.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    env: { ...process.env, ...opts.env },
  });
  if (res.error) throw res.error;
  return {
    status: res.status ?? 1,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
  };
}

function runCfJson(args, opts = {}) {
  const res = runCf(args, opts);
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout).trim().slice(0, 600);
    throw new Error(`cf ${args.join(" ")} failed (exit ${res.status}): ${detail}`);
  }
  const text = res.stdout.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Unexpected non-JSON output from cf ${args.join(" ")}: ${text.slice(0, 300)}`);
  }
}

function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const map = {};
  const raw = fs.readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (k) map[k] = v;
  }
  return map;
}

function writeProdVars(filePath, entries) {
  const lines = [
    "# DraftDrop production secrets (gitignored, chmod 0600).",
    "# NEVER commit this file or paste its values into chat.",
    ...Object.entries(entries).map(([k, v]) => `${k}=${v}`),
    "",
  ];
  fs.writeFileSync(filePath, lines.join("\n"), { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

function ensureSecrets(rotate) {
  const existing = parseEnvFile(PROD_VARS_FILE);
  let changed = false;
  const next = { ...existing };

  // Use hex only so dotenv parsing in `cf deploy --secrets-file` never expands `$VAR`.
  if (rotate || !next.MASTER_API_KEY) {
    next.MASTER_API_KEY = `dd_master_${crypto.randomBytes(24).toString("hex")}`;
    changed = true;
  }
  if (rotate || !next.SESSION_SECRET) {
    next.SESSION_SECRET = crypto.randomBytes(32).toString("hex");
    changed = true;
  }

  for (const [k, v] of Object.entries(next)) {
    if (v.includes("$")) {
      throw new Error(
        `Secret ${k} in .prod.vars contains '$'. Escape it or rotate secrets before using 'cf deploy --secrets-file'.`,
      );
    }
  }

  if (changed) {
    writeProdVars(PROD_VARS_FILE, next);
  } else if (fs.existsSync(PROD_VARS_FILE)) {
    fs.chmodSync(PROD_VARS_FILE, 0o600);
  }
  return {
    path: PROD_VARS_FILE,
    changed,
    keyNames: Object.keys(next),
  };
}

function normalizeOrigin(raw) {
  const s = (raw || "").trim();
  if (!s) return "";
  const u = new URL(s);
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error(`Invalid origin protocol: ${s}`);
  }
  return u.origin;
}

function findMatchingZone(hostnameOrDomain, zones) {
  const clean = hostnameOrDomain.trim().toLowerCase().replace(/\.$/, "");
  const matches = zones
    .filter((z) => z?.name && (clean === z.name.toLowerCase() || clean.endsWith(`.${z.name.toLowerCase()}`)))
    .sort((a, b) => b.name.length - a.name.length);
  return matches[0] || null;
}

function isAlreadyExistsError(msg) {
  return /already exists|duplicate|conflict|already registered|already enabled/i.test(msg);
}

function printHelp() {
  process.stdout.write(`DraftDrop Cloudflare setup script (powered by 'cf' CLI)

Usage:
  node scripts/setup-cf.mjs [options]

Modes:
  --check                   Read-only preflight check (Node, cf auth, local config, CF resources)
  --migrate-local           Apply D1 migrations locally using deploy.local.json d1Id (or --d1-id)
  --migrate-remote          Apply D1 migrations remotely using deploy.local.json d1Id (or --d1-id)
  --dry-run                 Plan all actions without creating resources, writing files, or deploying

Deployment options:
  --tier <0|1|2>            0: *.workers.dev only (default)
                            1: Custom domain + Email Sending
                            2: Tier 1 + China mainland Aliyun ESA origins
  --name <workerName>       Worker name (default: draftdrop)
  --d1-name <name>          D1 database name (default: draftdrop-db)
  --d1-id <uuid>            Existing D1 database ID (optional)
  --r2-name <name>          R2 bucket name (default: draftdrop-media)
  --domain <hostname>       Tier 1/2 CF custom domain (e.g. draftdrop.example.com)
  --author-email <email>    Tier 1/2 verified author recipient email
  --sender-email <email>    Tier 1/2 onboarded sender email (e.g. noreply@example.com)
  --app-origin <url>        Tier 2 China app origin (e.g. https://draftdrop.example.cn)
  --media-cdn-origin <url>  Tier 2 China media CDN origin (e.g. https://media.example.cn)
  --rotate-secrets          Regenerate MASTER_API_KEY and SESSION_SECRET in .prod.vars
  --skip-deploy             Provision/configure/migrate only, skip 'cf deploy'
  --non-interactive         Fail instead of prompting for missing inputs
  --force                   Overwrite existing deploy.local.json fields even if previously set
  -h, --help                Show help
`);
}

async function promptIfMissing(rl, current, question, fallback = "") {
  if (current) return current;
  if (!rl) return fallback;
  const suffix = fallback ? ` [${fallback}]` : "";
  const answer = (await rl.question(`${question}${suffix}: `)).trim();
  return answer || fallback;
}

function getAuthStatus() {
  try {
    return runCfJson(["auth", "whoami"]);
  } catch (err) {
    return { authenticated: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function runCheck() {
  checkNodeVersion();
  const auth = getAuthStatus();
  const configPath = resolveDeployConfigPath();
  const hasDeployConfig = fs.existsSync(configPath);
  const localCfg = hasDeployConfig ? loadLocalDeployConfig() : {};
  const prodVarsExists = fs.existsSync(PROD_VARS_FILE);
  const prodVarKeys = prodVarsExists ? Object.keys(parseEnvFile(PROD_VARS_FILE)) : [];

  const report = {
    nodeVersion: process.version,
    cfAuthenticated: Boolean(auth?.authenticated),
    cfAccountCount: Array.isArray(auth?.accounts) ? auth.accounts.length : 0,
    deployConfigPath: configPath,
    deployConfigExists: hasDeployConfig,
    deployConfigSummary: hasDeployConfig
      ? {
          workerName: localCfg.workerName || DEFAULT_DEPLOY_CONFIG.workerName,
          d1Name: localCfg.d1Name || DEFAULT_DEPLOY_CONFIG.d1Name,
          hasD1Id: Boolean(localCfg.d1Id),
          r2BucketName: localCfg.r2BucketName || DEFAULT_DEPLOY_CONFIG.r2BucketName,
          domains: localCfg.domains || [],
          emailConfigured: Boolean(localCfg.authorEmail && localCfg.senderEmail),
          appOrigin: localCfg.appOrigin || null,
          mediaCdnOrigin: localCfg.mediaCdnOrigin || null,
        }
      : null,
    prodVarsExists,
    prodVarKeys,
    resources: null,
    nextSteps: [],
  };

  if (!auth?.authenticated) {
    report.nextSteps.push("Run `cf auth login` in your own terminal, then re-run `npm run setup:cf -- --check`.");
  } else {
    try {
      const [d1List, r2Res, zones, emailAddrs] = [
        runCfJson(["d1", "list"]),
        runCfJson(["r2", "buckets", "list"]),
        runCfJson(["zones", "list"]),
        runCfJson(["email-routing", "addresses", "list"]),
      ];
      report.resources = {
        d1Databases: Array.isArray(d1List) ? d1List.map((d) => ({ name: d.name, id: d.uuid })) : [],
        r2Buckets: Array.isArray(r2Res?.buckets) ? r2Res.buckets.map((b) => b.name) : [],
        activeZones: Array.isArray(zones)
          ? zones.filter((z) => z.status === "active").map((z) => ({ name: z.name, id: z.id }))
          : [],
        verifiedEmailAddresses: Array.isArray(emailAddrs)
          ? emailAddrs.filter((e) => e.status === "verified").map((e) => e.email)
          : [],
      };
    } catch (err) {
      report.nextSteps.push(`Resource lookup warning: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}

function runMigrateOnly(mode, explicitD1Id) {
  checkNodeVersion();
  const localCfg = loadLocalDeployConfig();
  const d1Id = explicitD1Id?.trim() || localCfg.d1Id?.trim() || "";
  if (!d1Id) {
    throw new Error(
      "Missing D1 database ID. Run `npm run setup:cf` first, set `d1Id` in deploy.local.json, or pass --d1-id <uuid>.",
    );
  }
  const args = ["d1", "migrations", "apply", d1Id, "--dir", "worker/migrations"];
  if (mode === "local") args.push("--local");
  const res = runCf(args, { inherit: true });
  if (res.status !== 0) process.exit(res.status);
}

async function main() {
  const { values } = parseArgs({
    strict: false,
    options: {
      help: { type: "boolean", short: "h" },
      check: { type: "boolean" },
      "migrate-local": { type: "boolean" },
      "migrate-remote": { type: "boolean" },
      "dry-run": { type: "boolean" },
      tier: { type: "string" },
      name: { type: "string" },
      "d1-name": { type: "string" },
      "d1-id": { type: "string" },
      "r2-name": { type: "string" },
      domain: { type: "string" },
      "author-email": { type: "string" },
      "sender-email": { type: "string" },
      "app-origin": { type: "string" },
      "media-cdn-origin": { type: "string" },
      "rotate-secrets": { type: "boolean" },
      "skip-deploy": { type: "boolean" },
      "non-interactive": { type: "boolean" },
      force: { type: "boolean" },
    },
  });

  if (values.help) {
    printHelp();
    return;
  }

  if (values.check) {
    await runCheck();
    return;
  }
  if (values["migrate-local"]) {
    runMigrateOnly("local", typeof values["d1-id"] === "string" ? values["d1-id"] : undefined);
    return;
  }
  if (values["migrate-remote"]) {
    runMigrateOnly("remote", typeof values["d1-id"] === "string" ? values["d1-id"] : undefined);
    return;
  }

  checkNodeVersion();
  const dryRun = Boolean(values["dry-run"]);
  const interactive = !values["non-interactive"] && process.stdin.isTTY && process.stdout.isTTY;
  const rl = interactive ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;

  try {
    const configPath = resolveDeployConfigPath();
    const existingCfg = fs.existsSync(configPath) ? loadLocalDeployConfig() : {};

    if (fs.existsSync(configPath) && !values.force && !dryRun) {
      // Allow idempotent re-runs on the same deploy.local.json; only guard if explicitly requested?
      // Still safer: warn clearly and keep existing fields unless overridden by flags.
      process.stderr.write(`Found existing ${path.basename(configPath)}; reusing configured values unless overridden.\n`);
    }

    const tierRaw = typeof values.tier === "string" ? values.tier.trim() : "";
    const tier = tierRaw
      ? Number(tierRaw)
      : Number(await promptIfMissing(rl, "", "Deployment tier (0=workers.dev, 1=custom domain+email, 2=China ESA)", "0"));
    if (![0, 1, 2].includes(tier)) {
      throw new Error("--tier must be 0, 1, or 2");
    }

    let auth = null;
    let zones = [];
    if (!dryRun) {
      auth = getAuthStatus();
      if (!auth?.authenticated) {
        throw new Error("Not authenticated with Cloudflare `cf` CLI. Run `cf auth login` in your terminal first.");
      }
      try {
        const z = runCfJson(["zones", "list"]);
        if (Array.isArray(z)) zones = z.filter((item) => item.status === "active");
      } catch {
        zones = [];
      }
    }

    const workerName = await promptIfMissing(
      rl,
      typeof values.name === "string" ? values.name.trim() : existingCfg.workerName || "",
      "Worker name",
      DEFAULT_DEPLOY_CONFIG.workerName,
    );
    const d1Name = await promptIfMissing(
      rl,
      typeof values["d1-name"] === "string" ? values["d1-name"].trim() : existingCfg.d1Name || "",
      "D1 database name",
      DEFAULT_DEPLOY_CONFIG.d1Name,
    );
    const r2BucketName = await promptIfMissing(
      rl,
      typeof values["r2-name"] === "string" ? values["r2-name"].trim() : existingCfg.r2BucketName || "",
      "R2 bucket name",
      DEFAULT_DEPLOY_CONFIG.r2BucketName,
    );

    let domain = typeof values.domain === "string" ? values.domain.trim() : existingCfg.domains?.[0] || "";
    let authorEmail = typeof values["author-email"] === "string" ? values["author-email"].trim() : existingCfg.authorEmail || "";
    let senderEmail = typeof values["sender-email"] === "string" ? values["sender-email"].trim() : existingCfg.senderEmail || "";
    let appOrigin = typeof values["app-origin"] === "string" ? values["app-origin"].trim() : existingCfg.appOrigin || "";
    let mediaCdnOrigin =
      typeof values["media-cdn-origin"] === "string" ? values["media-cdn-origin"].trim() : existingCfg.mediaCdnOrigin || "";

    if (tier >= 1) {
      const zoneHint = zones[0]?.name ? `draftdrop.${zones[0].name}` : "";
      if (zones.length > 0 && !domain && rl) {
        process.stderr.write(`Detected active Cloudflare zones: ${zones.map((z) => z.name).join(", ")}\n`);
      }
      domain = await promptIfMissing(rl, domain, "Cloudflare custom domain (e.g. draftdrop.example.com)", zoneHint);
      authorEmail = await promptIfMissing(rl, authorEmail, "Author email for visitor PIN requests", "");
      const matchedZone = domain ? findMatchingZone(domain, zones) : null;
      const defaultSender = matchedZone ? `noreply@${matchedZone.name}` : "";
      senderEmail = await promptIfMissing(rl, senderEmail, "Sender email on onboarded CF domain", defaultSender);
      if (!domain || !authorEmail || !senderEmail) {
        throw new Error("Tier 1/2 requires --domain, --author-email, and --sender-email.");
      }
    }

    if (tier === 2) {
      appOrigin = normalizeOrigin(
        await promptIfMissing(rl, appOrigin, "China mainland APP_ORIGIN (e.g. https://draftdrop.example.cn)", ""),
      );
      mediaCdnOrigin = normalizeOrigin(
        await promptIfMissing(rl, mediaCdnOrigin, "China mainland MEDIA_CDN_ORIGIN (e.g. https://media.example.cn)", ""),
      );
      if (!appOrigin || !mediaCdnOrigin) {
        throw new Error("Tier 2 requires --app-origin and --media-cdn-origin.");
      }
    } else if (tier === 0) {
      domain = "";
      authorEmail = "";
      senderEmail = "";
      appOrigin = "";
      mediaCdnOrigin = "";
    }

    const plan = {
      dryRun,
      tier,
      deployConfigPath: configPath,
      workerName,
      d1Name,
      r2BucketName,
      domains: domain ? [domain] : [],
      authorEmail,
      senderEmail,
      appOrigin,
      mediaCdnOrigin,
      steps: [
        `Ensure D1 database '${d1Name}' exists`,
        `Ensure R2 bucket '${r2BucketName}' exists`,
        ...(tier >= 1
          ? [
              `Ensure Email Routing destination '${authorEmail}' exists (triggers verification email if new)`,
              `Ensure Email Sending subdomain is configured on Cloudflare zone for '${senderEmail}'`,
            ]
          : []),
        `Write ${path.basename(configPath)} and run 'cf workers types'`,
        `Apply D1 migrations under worker/migrations remotely`,
        `Ensure .prod.vars (0600) has MASTER_API_KEY and SESSION_SECRET (never printed)`,
        `Run 'npm run typecheck' and 'cf deploy --dry-run'`,
        ...(values["skip-deploy"] ? ["Skip live deploy (--skip-deploy)"] : ["Deploy via 'cf deploy --provision --secrets-file .prod.vars'"]),
      ],
    };

    if (dryRun) {
      process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
      return;
    }

    const warnings = [];

    // 1. Ensure D1 database (idempotent)
    let d1Id = typeof values["d1-id"] === "string" ? values["d1-id"].trim() : existingCfg.d1Id || "";
    const d1List = runCfJson(["d1", "list"]);
    const foundD1 = Array.isArray(d1List)
      ? d1List.find((d) => (d1Id && d.uuid === d1Id) || d.name === d1Name)
      : null;
    if (foundD1?.uuid) {
      d1Id = foundD1.uuid;
      process.stderr.write(`Reusing existing D1 database '${d1Name}' (${d1Id}).\n`);
    } else {
      const created = runCfJson(["d1", "create", "--name", d1Name]);
      d1Id = created?.uuid || created?.id || "";
      if (!d1Id) throw new Error(`Created D1 database '${d1Name}' but could not read its UUID.`);
      process.stderr.write(`Created D1 database '${d1Name}' (${d1Id}).\n`);
    }

    // 2. Ensure R2 bucket (idempotent)
    const r2Res = runCfJson(["r2", "buckets", "list"]);
    const foundR2 = Array.isArray(r2Res?.buckets) ? r2Res.buckets.find((b) => b.name === r2BucketName) : null;
    if (foundR2) {
      process.stderr.write(`Reusing existing R2 bucket '${r2BucketName}'.\n`);
    } else {
      const createR2 = runCf(["r2", "buckets", "create", "--name", r2BucketName]);
      if (createR2.status !== 0) {
        const errText = (createR2.stderr || createR2.stdout).trim();
        if (/enable r2|10042|billing|subscription|payment/i.test(errText)) {
          throw new Error(
            "R2 is not enabled on this Cloudflare account yet. Enable R2 in Cloudflare Dashboard (requires a payment method; 10 GB-month Free tier is $0), then re-run `npm run setup:cf`.",
          );
        }
        throw new Error(`Failed to create R2 bucket '${r2BucketName}': ${errText}`);
      }
      process.stderr.write(`Created R2 bucket '${r2BucketName}'.\n`);
    }

    // 3. Tier 1/2 Email automation (best-effort; never hard-fail before deploy if awaiting inbox click)
    if (tier >= 1) {
      const emailAddrs = runCfJson(["email-routing", "addresses", "list"]);
      const existingAddr = Array.isArray(emailAddrs)
        ? emailAddrs.find((a) => String(a.email || "").toLowerCase() === authorEmail.toLowerCase())
        : null;
      if (existingAddr) {
        if (existingAddr.status !== "verified") {
          warnings.push(
            `Email destination '${authorEmail}' exists but is not verified yet. Click the verification link in your inbox.`,
          );
        }
      } else {
        const createdAddr = runCf(["email-routing", "addresses", "create", "--email", authorEmail]);
        if (createdAddr.status === 0) {
          warnings.push(
            `Sent Cloudflare Email Routing verification email to '${authorEmail}'. Click the link in your inbox to enable email notifications.`,
          );
        } else {
          warnings.push(
            `Could not auto-create Email Routing destination '${authorEmail}': ${(createdAddr.stderr || createdAddr.stdout).trim().slice(0, 200)}`,
          );
        }
      }

      const senderDomain = senderEmail.includes("@") ? senderEmail.split("@")[1].toLowerCase() : "";
      const emailZone = senderDomain ? findMatchingZone(senderDomain, zones) : null;
      if (!emailZone) {
        warnings.push(
          `Sender domain '${senderDomain}' was not found as an active zone in this Cloudflare account. Onboard it under Email Service -> Email Sending in the dashboard.`,
        );
      } else {
        const sendCreate = runCf([
          "email-sending",
          "subdomains",
          "create",
          "--zone",
          emailZone.name,
          "--name",
          senderDomain,
        ]);
        if (sendCreate.status !== 0) {
          const msg = (sendCreate.stderr || sendCreate.stdout).trim();
          if (!isAlreadyExistsError(msg)) {
            warnings.push(
              `Email Sending onboarding for '${senderDomain}' needs manual check in Cloudflare Dashboard (Email Service -> Email Sending): ${msg.slice(0, 200)}`,
            );
          }
        }
      }
    }

    // 4. Write deploy.local.json + generate types
    const nextCfg = {
      ...(existingCfg.accountId ? { accountId: existingCfg.accountId } : {}),
      workerName,
      d1Name,
      d1Id,
      r2BucketName,
      domains: domain ? [domain] : [],
      authorEmail,
      senderEmail,
      appOrigin,
      mediaCdnOrigin,
    };
    writeLocalDeployConfig(nextCfg, configPath);

    if (runCf(["workers", "types"], { inherit: true }).status !== 0) {
      throw new Error("`cf workers types` failed");
    }

    // 5. Remote D1 migration
    if (runCf(["d1", "migrations", "apply", d1Id, "--dir", "worker/migrations"], { inherit: true }).status !== 0) {
      throw new Error("Remote D1 migration failed");
    }

    // 6. Secrets in .prod.vars (0600, never logged)
    const secretsInfo = ensureSecrets(Boolean(values["rotate-secrets"]));

    // 7. Typecheck & deploy
    const tc = spawnSync("npm", ["run", "typecheck"], { stdio: "inherit" });
    if (tc.status !== 0) throw new Error("TypeScript typecheck failed");

    let deployedUrl = domain ? `https://${domain}` : null;
    if (!values["skip-deploy"]) {
      const dry = runCf(["deploy", "--dry-run"], { inherit: true });
      if (dry.status !== 0) throw new Error("`cf deploy --dry-run` failed");

      const deployRes = runCf(["deploy", "--provision", "--secrets-file", secretsInfo.path]);
      if (deployRes.stdout) process.stderr.write(deployRes.stdout);
      if (deployRes.stderr) process.stderr.write(deployRes.stderr);
      if (deployRes.status !== 0) throw new Error("`cf deploy` failed");

      if (!deployedUrl) {
        const match = `${deployRes.stdout}\n${deployRes.stderr}`.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/i);
        if (match) deployedUrl = match[0];
      }
    }

    const summary = {
      ok: true,
      tier,
      deployConfigPath: configPath,
      workerName,
      d1Name,
      d1Id,
      r2BucketName,
      deployedUrl,
      appOrigin: appOrigin || deployedUrl,
      mediaCdnOrigin: mediaCdnOrigin || null,
      secretsFile: secretsInfo.path,
      secretsUpdated: secretsInfo.changed,
      secretsStored: secretsInfo.keyNames,
      warnings,
      nextSteps: [
        ...(deployedUrl ? [`Verify deployment: npm run verify:deploy -- --url ${deployedUrl}`] : []),
        ...(tier === 2
          ? ["Complete Aliyun ESA setup per docs/deploy/china-esa.md, then run npm run verify:deploy."]
          : []),
        "Back up .prod.vars safely (it is gitignored with chmod 0600; never commit or paste its values in chat).",
        ...(deployedUrl ? [`Configure local CLI: export DRAFTDROP_URL="${appOrigin || deployedUrl}"`] : []),
      ],
    };
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
  } finally {
    rl?.close();
  }
}

main().catch((err) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
