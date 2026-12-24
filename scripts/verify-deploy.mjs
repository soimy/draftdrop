#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadLocalDeployConfig } from "./deploy-config.mjs";

function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const map = {};
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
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

function normalizeUrl(raw) {
  const s = (raw || "").trim();
  if (!s) return "";
  return new URL(s).origin;
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 10000, retries = 1) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      return await fetch(url, {
        ...opts,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      lastErr = err;
      if (i < retries) await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw lastErr;
}

function printHelp() {
  process.stdout.write(`DraftDrop deployment verifier (read-only smoke checks, never prints secrets)

Usage:
  node scripts/verify-deploy.mjs [options]

Options:
  --url <origin>               Cloudflare Worker origin (defaults to first domain in deploy.local.json)
  --app-origin <origin>        Optional China ESA app origin (defaults to appOrigin in deploy.local.json)
  --media-cdn-origin <origin>  Optional China ESA media origin (defaults to mediaCdnOrigin in deploy.local.json)
  --env-file <path>            Env file to read MASTER_API_KEY from (default: .prod.vars)
  --skip-auth                  Skip authenticated /api/auth/me check
  -h, --help                   Show help
`);
}

async function runCheck(name, fn) {
  try {
    const detail = await fn();
    return { name, ok: true, detail };
  } catch (err) {
    return { name, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function main() {
  const { values } = parseArgs({
    strict: false,
    options: {
      help: { type: "boolean", short: "h" },
      url: { type: "string" },
      "app-origin": { type: "string" },
      "media-cdn-origin": { type: "string" },
      "env-file": { type: "string" },
      "skip-auth": { type: "boolean" },
    },
  });

  if (values.help) {
    printHelp();
    return;
  }

  const localCfg = loadLocalDeployConfig();
  const baseUrl = normalizeUrl(
    typeof values.url === "string"
      ? values.url
      : localCfg.domains?.[0]
        ? `https://${localCfg.domains[0]}`
        : "",
  );
  const appOrigin = normalizeUrl(
    typeof values["app-origin"] === "string" ? values["app-origin"] : localCfg.appOrigin || "",
  );
  const mediaCdnOrigin = normalizeUrl(
    typeof values["media-cdn-origin"] === "string"
      ? values["media-cdn-origin"]
      : localCfg.mediaCdnOrigin || "",
  );

  if (!baseUrl) {
    throw new Error("Target --url is required (or configure domains[0] in deploy.local.json).");
  }

  const envFilePath = path.resolve(
    process.cwd(),
    typeof values["env-file"] === "string" ? values["env-file"] : ".prod.vars",
  );
  const envFromFile = parseEnvFile(envFilePath);
  const apiKey = (process.env.MASTER_API_KEY || process.env.DRAFTDROP_API_KEY || envFromFile.MASTER_API_KEY || "").trim();

  const checks = [];

  checks.push(
    await runCheck("worker:health", async () => {
      const res = await fetchWithTimeout(`${baseUrl}/api/health`);
      if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
      const json = await res.json();
      if (json?.ok !== true || json?.service !== "draftdrop") {
        throw new Error("Unexpected /api/health payload");
      }
      return { status: res.status, xRobotsTag: res.headers.get("x-robots-tag") };
    }),
  );

  checks.push(
    await runCheck("worker:robots-and-noindex", async () => {
      const res = await fetchWithTimeout(`${baseUrl}/robots.txt`);
      if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
      const body = await res.text();
      if (!body.includes("Disallow: /p/")) throw new Error("robots.txt missing 'Disallow: /p/'");
      const noindex = (res.headers.get("x-robots-tag") || "").toLowerCase();
      if (!noindex.includes("noindex")) throw new Error(`Expected X-Robots-Tag noindex, got '${noindex}'`);
      return { status: res.status, xRobotsTag: noindex };
    }),
  );

  checks.push(
    await runCheck("worker:unauth-blocked", async () => {
      const res = await fetchWithTimeout(`${baseUrl}/api/projects`);
      if (res.status !== 403) throw new Error(`Expected 403, got ${res.status}`);
      return { status: res.status };
    }),
  );

  if (!values["skip-auth"]) {
    if (apiKey) {
      checks.push(
        await runCheck("worker:auth-me", async () => {
          const res = await fetchWithTimeout(`${baseUrl}/api/auth/me`, {
            headers: { Authorization: `Bearer ${apiKey}` },
          });
          if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
          const json = await res.json();
          if (json?.authenticated !== true) throw new Error("Key rejected by /api/auth/me");
          return { status: res.status, kind: json.kind, scope: json.scope };
        }),
      );
    } else {
      checks.push({
        name: "worker:auth-me",
        ok: true,
        skipped: true,
        detail: `No MASTER_API_KEY found in env or ${path.basename(envFilePath)}; skipped.`,
      });
    }
  }

  if (appOrigin && appOrigin !== baseUrl) {
    checks.push(
      await runCheck("esa-app:health", async () => {
        const res = await fetchWithTimeout(`${appOrigin}/api/health`);
        if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
        const json = await res.json();
        if (json?.ok !== true || json?.service !== "draftdrop") {
          throw new Error("Unexpected APP_ORIGIN /api/health payload");
        }
        return { status: res.status, xRobotsTag: res.headers.get("x-robots-tag") };
      }),
    );

    checks.push(
      await runCheck("esa-app:unauth-blocked", async () => {
        const res = await fetchWithTimeout(`${appOrigin}/api/projects`);
        if (res.status !== 403) throw new Error(`Expected 403, got ${res.status}`);
        return { status: res.status };
      }),
    );
  }

  if (mediaCdnOrigin) {
    checks.push(
      await runCheck("esa-media:unsigned-blocked", async () => {
        const res = await fetchWithTimeout(`${mediaCdnOrigin}/cdn-media/probe/probe/main.webp`);
        if (res.status !== 403) throw new Error(`Expected 403, got ${res.status}`);
        return { status: res.status, cacheControl: res.headers.get("cache-control") };
      }),
    );

    checks.push(
      await runCheck("esa-media:tampered-sig-blocked", async () => {
        const res = await fetchWithTimeout(
          `${mediaCdnOrigin}/cdn-media/probe/probe/main.webp?exp=9999999999&pv=1&sig=invalid`,
        );
        if (res.status !== 403) throw new Error(`Expected 403, got ${res.status}`);
        const cc = (res.headers.get("cache-control") || "").toLowerCase();
        if (!cc.includes("no-store")) {
          throw new Error(`Expected Cache-Control to include no-store on 403, got '${cc}'`);
        }
        return { status: res.status, cacheControl: cc };
      }),
    );
  }

  const allOk = checks.every((c) => c.ok);
  const manualChecks = [];
  if (mediaCdnOrigin || (appOrigin && appOrigin !== baseUrl)) {
    manualChecks.push(
      "Upload a test image (> 5 MB if possible) via APP_ORIGIN to confirm cookies, POST passthrough, and body size limit.",
      "Load a project page over China network and verify signed /cdn-media/* responses return 200 with cache hits and CORS/CORP headers.",
    );
  }

  process.stdout.write(
    JSON.stringify(
      {
        ok: allOk,
        baseUrl,
        appOrigin: appOrigin || null,
        mediaCdnOrigin: mediaCdnOrigin || null,
        checks,
        ...(manualChecks.length > 0 ? { manualChecks } : {}),
      },
      null,
      2,
    ) + "\n",
  );
  if (!allOk) process.exit(1);
}

main().catch((err) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
