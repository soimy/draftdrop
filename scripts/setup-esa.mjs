#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { loadLocalDeployConfig } from "./deploy-config.mjs";

const DEFAULT_PROFILE = "draftdrop-esa";

function runAliyun(args, profile) {
  const fullArgs = [...args, "--profile", profile];
  const res = spawnSync("aliyun", fullArgs, {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  if (res.error) {
    if (res.error.code === "ENOENT") {
      throw new Error(
        "Alibaba Cloud 'aliyun' CLI is not installed. Install it first (e.g. `brew install aliyun-cli`), then run `aliyun configure --mode OAuth --profile " +
          profile +
          "`.",
      );
    }
    throw res.error;
  }
  return {
    status: res.status ?? 1,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
  };
}

function runAliyunJson(args, profile) {
  const res = runAliyun(args, profile);
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout).trim().slice(0, 600);
    throw new Error(`aliyun ${args.join(" ")} failed (exit ${res.status}): ${detail}`);
  }
  const text = res.stdout.trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Unexpected non-JSON output from aliyun ${args.join(" ")}: ${text.slice(0, 300)}`);
  }
}

function normalizeHost(raw) {
  const s = (raw || "").trim();
  if (!s) return "";
  if (s.includes("://")) return new URL(s).hostname.toLowerCase();
  return s.replace(/\/.*$/, "").replace(/\.$/, "").toLowerCase();
}

function deriveRootDomain(host) {
  const parts = host.split(".").filter(Boolean);
  if (parts.length < 2) return host;
  // Simple heuristic; users with multi-label public suffixes (e.g. .com.cn) should pass --root-domain explicitly.
  if (parts.length >= 3 && ["com", "net", "org", "gov", "edu"].includes(parts[parts.length - 2]) && parts[parts.length - 1] === "cn") {
    return parts.slice(-3).join(".");
  }
  return parts.slice(-2).join(".");
}

function printHelp() {
  process.stdout.write(`DraftDrop Aliyun ESA setup script (uses local 'aliyun' CLI, zero extra npm deps)

Usage:
  node scripts/setup-esa.mjs [options]

Modes:
  --check                  Read-only preflight check (aliyun login, ESA instances, existing sites)
  --dry-run                Print full idempotent plan without calling mutating ESA APIs

Options:
  --profile <name>         aliyun CLI profile name (default: ${DEFAULT_PROFILE})
  --region <id>            ESA control plane region (default: cn-hangzhou; intl: ap-southeast-1)
  --instance-id <id>       ESA plan instance ID (auto-detected if omitted)
  --root-domain <domain>   Root ICP-filed domain hosted in ESA (e.g. example.cn)
  --app-sub <label>        App subdomain label (default: draftdrop)
  --media-sub <label>      Media CDN subdomain label (default: media)
  --origin <hostname>      Cloudflare custom domain origin (defaults to deploy.local.json domains[0])
  --coverage <mode>        global | domestic | overseas (default: global)
  --access-type <mode>     CNAME | NS (default: CNAME)
  --apply-certs            Request individual free Let's Encrypt certs per subdomain (avoid wildcard timeout)
  -h, --help               Show help
`);
}

function buildPlan({ rootDomain, appHost, mediaHost, originHost, coverage, accessType, applyCerts }) {
  return {
    rootDomain,
    appHost,
    mediaHost,
    originHost,
    coverage,
    accessType,
    records: [
      {
        RecordName: appHost,
        Type: "CNAME",
        Value: originHost,
        Ttl: 1,
        Proxied: true,
        BizName: "web",
        HostPolicy: "follow_origin_domain",
      },
      {
        RecordName: mediaHost,
        Type: "CNAME",
        Value: originHost,
        Ttl: 1,
        Proxied: true,
        BizName: "web",
        HostPolicy: "follow_origin_domain",
      },
    ],
    globalCacheRule: {
      EdgeCacheMode: "follow_origin",
      QueryStringMode: "reserve_all",
    },
    cacheRules: [
      {
        RuleName: "draftdrop-bypass",
        Sequence: 1,
        RuleEnable: "on",
        BypassCache: "bypass_all",
        Rule: `http.host eq "${appHost}" and (starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/media/"))`,
      },
      {
        RuleName: "draftdrop-static",
        Sequence: 2,
        RuleEnable: "on",
        BypassCache: "cache_all",
        EdgeCacheMode: "follow_origin",
        BrowserCacheMode: "follow_origin",
        Rule: `http.host eq "${appHost}" and (http.request.uri.path eq "/" or starts_with(http.request.uri.path, "/p/") or starts_with(http.request.uri.path, "/css/") or starts_with(http.request.uri.path, "/js/"))`,
      },
      {
        RuleName: "draftdrop-media",
        Sequence: 3,
        RuleEnable: "on",
        BypassCache: "cache_all",
        EdgeCacheMode: "follow_origin",
        BrowserCacheMode: "follow_origin",
        Rule: `(http.host eq "${mediaHost}" and starts_with(http.request.uri.path, "/cdn-media/"))`,
      },
    ],
    originRules: [
      {
        RuleName: "draftdrop-origin",
        Sequence: 1,
        RuleEnable: "on",
        OriginScheme: "https",
        OriginHttpsPort: "443",
        OriginReadTimeout: "60",
        OriginSni: originHost,
        Rule: `(http.host eq "${appHost}" or http.host eq "${mediaHost}")`,
      },
    ],
    compressionRules: [
      {
        RuleName: "draftdrop-no-zstd",
        Sequence: 1,
        RuleEnable: "on",
        Gzip: "on",
        Brotli: "on",
        Zstd: "off",
        Rule: `(http.host eq "${appHost}" or http.host eq "${mediaHost}")`,
      },
    ],
    applyCerts: applyCerts ? [appHost, mediaHost] : [],
  };
}

function runCheck(profile, region) {
  const versionRes = runAliyun(["version"], profile);
  const ver = versionRes.stdout.trim() || versionRes.stderr.trim();
  const instancesRes = runAliyunJson(["esa", "ListUserRatePlanInstances", "--region", region], profile);
  const sitesRes = runAliyunJson(["esa", "ListSites", "--region", region], profile);

  const instances = Array.isArray(instancesRes.InstanceInfo)
    ? instancesRes.InstanceInfo.map((i) => ({
        instanceId: i.InstanceId,
        planName: i.PlanName,
        status: i.Status,
        coverages: i.Coverages,
        siteQuota: i.SiteQuota,
        siteCount: Array.isArray(i.Sites) ? i.Sites.length : 0,
      }))
    : [];

  const sites = Array.isArray(sitesRes.Sites)
    ? sitesRes.Sites.map((s) => ({
        siteId: s.SiteId,
        siteName: s.SiteName,
        status: s.Status,
        accessType: s.AccessType,
        coverage: s.Coverage,
        planName: s.PlanName,
      }))
    : [];

  process.stdout.write(
    JSON.stringify(
      {
        ok: true,
        profile,
        region,
        aliyunCliVersion: ver,
        instances,
        sites,
      },
      null,
      2,
    ) + "\n",
  );
}

async function main() {
  const { values } = parseArgs({
    strict: false,
    options: {
      help: { type: "boolean", short: "h" },
      check: { type: "boolean" },
      "dry-run": { type: "boolean" },
      profile: { type: "string" },
      region: { type: "string" },
      "instance-id": { type: "string" },
      "root-domain": { type: "string" },
      "app-sub": { type: "string" },
      "media-sub": { type: "string" },
      origin: { type: "string" },
      coverage: { type: "string" },
      "access-type": { type: "string" },
      "apply-certs": { type: "boolean" },
    },
  });

  if (values.help) {
    printHelp();
    return;
  }

  const profile = typeof values.profile === "string" && values.profile.trim() ? values.profile.trim() : DEFAULT_PROFILE;
  const region = typeof values.region === "string" && values.region.trim() ? values.region.trim() : "cn-hangzhou";

  if (values.check) {
    runCheck(profile, region);
    return;
  }

  const localCfg = loadLocalDeployConfig();
  const appHostFromCfg = normalizeHost(localCfg.appOrigin || "");
  const mediaHostFromCfg = normalizeHost(localCfg.mediaCdnOrigin || "");
  const originHost = normalizeHost(
    typeof values.origin === "string" ? values.origin : localCfg.domains?.[0] || "",
  );
  const rootDomain = normalizeHost(
    typeof values["root-domain"] === "string"
      ? values["root-domain"]
      : appHostFromCfg
        ? deriveRootDomain(appHostFromCfg)
        : "",
  );
  const appSub = typeof values["app-sub"] === "string" && values["app-sub"].trim() ? values["app-sub"].trim() : "draftdrop";
  const mediaSub = typeof values["media-sub"] === "string" && values["media-sub"].trim() ? values["media-sub"].trim() : "media";
  const appHost = appHostFromCfg && appHostFromCfg.endsWith(`.${rootDomain}`) ? appHostFromCfg : `${appSub}.${rootDomain}`;
  const mediaHost =
    mediaHostFromCfg && mediaHostFromCfg.endsWith(`.${rootDomain}`) ? mediaHostFromCfg : `${mediaSub}.${rootDomain}`;
  const coverage = typeof values.coverage === "string" && values.coverage.trim() ? values.coverage.trim() : "global";
  const accessType = typeof values["access-type"] === "string" && values["access-type"].trim() ? values["access-type"].trim() : "CNAME";

  if (!["global", "domestic", "overseas"].includes(coverage)) {
    throw new Error("--coverage must be global, domestic, or overseas");
  }
  if (!["CNAME", "NS"].includes(accessType)) {
    throw new Error("--access-type must be CNAME or NS");
  }
  if (!rootDomain || !originHost) {
    throw new Error("Both --root-domain (e.g. example.cn) and --origin (e.g. draftdrop.example.com) are required.");
  }

  const plan = buildPlan({
    rootDomain,
    appHost,
    mediaHost,
    originHost,
    coverage,
    accessType,
    applyCerts: Boolean(values["apply-certs"]),
  });

  if (values["dry-run"]) {
    process.stdout.write(JSON.stringify({ dryRun: true, profile, region, plan }, null, 2) + "\n");
    return;
  }

  // 1. Find or create ESA Site (idempotent)
  const sitesRes = runAliyunJson(["esa", "ListSites", "--region", region], profile);
  let site = Array.isArray(sitesRes.Sites)
    ? sitesRes.Sites.find((s) => String(s.SiteName || "").toLowerCase() === rootDomain)
    : null;
  const actions = [];

  if (site?.SiteId) {
    actions.push({ step: "site", status: "reused", siteName: rootDomain, siteId: site.SiteId });
  } else {
    let instanceId = typeof values["instance-id"] === "string" ? values["instance-id"].trim() : "";
    if (!instanceId) {
      const instRes = runAliyunJson(["esa", "ListUserRatePlanInstances", "--region", region], profile);
      const online = Array.isArray(instRes.InstanceInfo)
        ? instRes.InstanceInfo.find((i) => i.Status === "online")
        : null;
      instanceId = online?.InstanceId || "";
    }
    if (!instanceId) {
      throw new Error(
        "No online ESA plan instance found. Claim/activate the ESA Entrance free plan in Aliyun console first, or pass --instance-id.",
      );
    }
    const created = runAliyunJson(
      [
        "esa",
        "CreateSite",
        "--region",
        region,
        "--SiteName",
        rootDomain,
        "--InstanceId",
        instanceId,
        "--Coverage",
        coverage,
        "--AccessType",
        accessType,
      ],
      profile,
    );
    const refreshed = runAliyunJson(["esa", "ListSites", "--region", region, "--SiteName", rootDomain], profile);
    site = Array.isArray(refreshed.Sites)
      ? refreshed.Sites.find((s) => String(s.SiteName || "").toLowerCase() === rootDomain)
      : { SiteId: created.SiteId, VerifyCode: created.VerifyCode, AccessType: accessType };
    actions.push({ step: "site", status: "created", siteName: rootDomain, siteId: site.SiteId });
  }

  const siteId = String(site.SiteId);

  // 2. Ensure CNAME records (idempotent by RecordName)
  const existingRecRes = runAliyunJson(["esa", "ListRecords", "--region", region, "--SiteId", siteId], profile);
  const existingRecords = Array.isArray(existingRecRes.Records) ? existingRecRes.Records : [];
  const dnsHints = [];

  for (const rec of plan.records) {
    const found = existingRecords.find((r) => String(r.RecordName || "").toLowerCase() === rec.RecordName);
    if (found) {
      actions.push({ step: "record", status: "reused", name: rec.RecordName });
      if (accessType === "CNAME" && found.RecordCname) {
        dnsHints.push({ type: "CNAME", host: rec.RecordName, value: found.RecordCname });
      }
      continue;
    }
    runAliyunJson(
      [
        "esa",
        "CreateRecord",
        "--region",
        region,
        "--SiteId",
        siteId,
        "--RecordName",
        rec.RecordName,
        "--Type",
        rec.Type,
        "--Data",
        JSON.stringify({ Value: rec.Value }),
        "--Ttl",
        String(rec.Ttl),
        "--Proxied",
        String(rec.Proxied),
        "--BizName",
        rec.BizName,
        "--HostPolicy",
        rec.HostPolicy,
      ],
      profile,
    );
    actions.push({ step: "record", status: "created", name: rec.RecordName });
  }

  if (accessType === "CNAME") {
    const refreshedRecs = runAliyunJson(["esa", "ListRecords", "--region", region, "--SiteId", siteId], profile);
    dnsHints.length = 0;
    for (const rec of plan.records) {
      const found = (refreshedRecs.Records || []).find(
        (r) => String(r.RecordName || "").toLowerCase() === rec.RecordName,
      );
      if (found?.RecordCname) {
        dnsHints.push({ type: "CNAME", host: rec.RecordName, value: found.RecordCname });
      }
    }
  }

  // 3. Global Cache Rule (ensure EdgeCacheMode=follow_origin & QueryStringMode=reserve_all)
  const cacheRes = runAliyunJson(["esa", "ListCacheRules", "--region", region, "--SiteId", siteId], profile);
  const cacheConfigs = Array.isArray(cacheRes.Configs) ? cacheRes.Configs : [];
  const globalCache = cacheConfigs.find((c) => c.ConfigType === "global");
  if (
    globalCache &&
    (globalCache.EdgeCacheMode !== plan.globalCacheRule.EdgeCacheMode ||
      globalCache.QueryStringMode !== plan.globalCacheRule.QueryStringMode)
  ) {
    runAliyunJson(
      [
        "esa",
        "UpdateCacheRule",
        "--region",
        region,
        "--SiteId",
        siteId,
        "--ConfigId",
        String(globalCache.ConfigId),
        "--EdgeCacheMode",
        plan.globalCacheRule.EdgeCacheMode,
        "--QueryStringMode",
        plan.globalCacheRule.QueryStringMode,
      ],
      profile,
    );
    actions.push({ step: "cache-global", status: "updated" });
  } else {
    actions.push({ step: "cache-global", status: globalCache ? "ok" : "missing-skipped" });
  }

  // 4. Named Cache Rules (idempotent by RuleName or exact Rule match)
  for (const rule of plan.cacheRules) {
    const exists = cacheConfigs.find(
      (c) => c.ConfigType === "rule" && (c.RuleName === rule.RuleName || c.Rule === rule.Rule),
    );
    if (exists) {
      actions.push({ step: "cache-rule", status: "reused", name: rule.RuleName, existingName: exists.RuleName });
      continue;
    }
    const args = [
      "esa",
      "CreateCacheRule",
      "--region",
      region,
      "--SiteId",
      siteId,
      "--SiteVersion",
      "0",
      "--RuleName",
      rule.RuleName,
      "--Rule",
      rule.Rule,
      "--RuleEnable",
      rule.RuleEnable,
      "--Sequence",
      String(rule.Sequence),
      "--BypassCache",
      rule.BypassCache,
    ];
    if (rule.EdgeCacheMode) args.push("--EdgeCacheMode", rule.EdgeCacheMode);
    if (rule.BrowserCacheMode) args.push("--BrowserCacheMode", rule.BrowserCacheMode);
    runAliyunJson(args, profile);
    actions.push({ step: "cache-rule", status: "created", name: rule.RuleName });
  }

  // 5. Origin Rules (idempotent by RuleName or exact Rule match)
  const originRes = runAliyunJson(["esa", "ListOriginRules", "--region", region, "--SiteId", siteId], profile);
  const originConfigs = Array.isArray(originRes.Configs) ? originRes.Configs : [];
  for (const rule of plan.originRules) {
    const exists = originConfigs.find(
      (c) => c.ConfigType === "rule" && (c.RuleName === rule.RuleName || c.Rule === rule.Rule),
    );
    if (exists) {
      actions.push({ step: "origin-rule", status: "reused", name: rule.RuleName, existingName: exists.RuleName });
      continue;
    }
    runAliyunJson(
      [
        "esa",
        "CreateOriginRule",
        "--region",
        region,
        "--SiteId",
        siteId,
        "--SiteVersion",
        "0",
        "--RuleName",
        rule.RuleName,
        "--Rule",
        rule.Rule,
        "--RuleEnable",
        rule.RuleEnable,
        "--Sequence",
        String(rule.Sequence),
        "--OriginScheme",
        rule.OriginScheme,
        "--OriginHttpsPort",
        rule.OriginHttpsPort,
        "--OriginReadTimeout",
        rule.OriginReadTimeout,
        "--OriginSni",
        rule.OriginSni,
      ],
      profile,
    );
    actions.push({ step: "origin-rule", status: "created", name: rule.RuleName });
  }

  // 6. Compression Rule (disable Zstd; keep Gzip + Brotli)
  const compRes = runAliyunJson(["esa", "ListCompressionRules", "--region", region, "--SiteId", siteId], profile);
  const compConfigs = Array.isArray(compRes.Configs) ? compRes.Configs : [];
  for (const rule of plan.compressionRules) {
    const exists = compConfigs.find(
      (c) =>
        c.ConfigType === "rule" &&
        (c.RuleName === rule.RuleName || (c.Zstd === "off" && (c.Rule === "true" || c.Rule === rule.Rule))),
    );
    if (exists) {
      actions.push({ step: "compression-rule", status: "reused", name: rule.RuleName, existingName: exists.RuleName });
      continue;
    }
    runAliyunJson(
      [
        "esa",
        "CreateCompressionRule",
        "--region",
        region,
        "--SiteId",
        siteId,
        "--SiteVersion",
        "0",
        "--RuleName",
        rule.RuleName,
        "--Rule",
        rule.Rule,
        "--RuleEnable",
        rule.RuleEnable,
        "--Sequence",
        String(rule.Sequence),
        "--Gzip",
        rule.Gzip,
        "--Brotli",
        rule.Brotli,
        "--Zstd",
        rule.Zstd,
      ],
      profile,
    );
    actions.push({ step: "compression-rule", status: "created", name: rule.RuleName });
  }

  // 7. Optional: request single-domain free Let's Encrypt certs (NOT wildcard, which times out under CNAME)
  if (values["apply-certs"]) {
    const certRes = runAliyunJson(["esa", "ListCertificates", "--region", region, "--SiteId", siteId], profile);
    const certs = Array.isArray(certRes.Result) ? certRes.Result : [];
    for (const host of [appHost, mediaHost]) {
      const okOrPending = certs.find(
        (c) => String(c.CommonName || "").toLowerCase() === host && ["OK", "Applying"].includes(c.Status),
      );
      if (okOrPending) {
        actions.push({ step: "cert", status: "reused", domain: host, certStatus: okOrPending.Status });
        continue;
      }
      runAliyunJson(
        [
          "esa",
          "ApplyCertificate",
          "--region",
          region,
          "--SiteId",
          siteId,
          "--Domains",
          host,
          "--Type",
          "lets_encrypt",
        ],
        profile,
      );
      actions.push({ step: "cert", status: "requested", domain: host });
    }
  }

  const nextSteps = [];
  if (dnsHints.length > 0) {
    nextSteps.push("Add/confirm the CNAME records listed in `dnsHints` at your DNS provider.");
  }
  if (!values["apply-certs"]) {
    nextSteps.push(
      `After CNAME records resolve, run \`npm run setup:esa -- --root-domain ${rootDomain} --origin ${originHost} --apply-certs\` to request free Let's Encrypt certs per subdomain (avoid wildcard certs under CNAME).`,
    );
  }
  nextSteps.push(
    `Ensure deploy.local.json has appOrigin="https://${appHost}" and mediaCdnOrigin="https://${mediaHost}", deploy Worker if changed, then run \`npm run verify:deploy\`.`,
  );

  process.stdout.write(
    JSON.stringify(
      {
        ok: true,
        profile,
        region,
        siteId: site.SiteId,
        rootDomain,
        siteStatus: site.Status || "pending",
        actions,
        dnsHints,
        nextSteps,
      },
      null,
      2,
    ) + "\n",
  );
}

main().catch((err) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
