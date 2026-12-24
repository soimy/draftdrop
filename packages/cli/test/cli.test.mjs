import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { runDoctor } from "../dist/client.js";
import { cropSplitImage, inspectImage, prepareForUpload } from "../dist/image.js";

const execFileAsync = promisify(execFile);
const CLI_PATH = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const MCP_PATH = fileURLToPath(new URL("../dist/mcp.js", import.meta.url));
import {
  archiveInboxFiles,
  loadProjectConfig,
  scanDirectory,
  scanInbox,
  writeProjectConfig,
} from "../dist/inbox.js";

async function createSyntheticMultiSketchSheet(filePath) {
  // White 800x600 sheet with 2 distinct dark geometric drawings (left and right)
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">
      <rect width="800" height="600" fill="#f2f1ec"/>
      <rect x="70" y="140" width="220" height="220" fill="#222"/>
      <circle cx="580" cy="300" r="110" fill="#1a1a1a"/>
    </svg>
  `;
  await sharp(Buffer.from(svg)).png().toFile(filePath);
}

test("sharp image tools: autoDetect multi-sketch split, explicit crop, enhanceSketch, WebP/thumb prep", async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "dd-cli-img-"));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const sheetPath = path.join(tmp, "sheet.png");
  await createSyntheticMultiSketchSheet(sheetPath);

  const info = await inspectImage(sheetPath);
  assert.equal(info.width, 800);
  assert.equal(info.height, 600);
  assert.equal(info.mimeType, "image/png");
  assert.match(info.sha256, /^[a-f0-9]{64}$/);

  // 1. autoDetect should find 2 distinct drawings without modifying original
  const autoDir = path.join(tmp, "out-auto");
  const autoCrops = await cropSplitImage(sheetPath, {
    outputDir: autoDir,
    autoDetect: true,
    enhanceSketch: true,
    trim: true,
    format: "webp",
  });
  assert.equal(autoCrops.length, 2, "autoDetect should split 2 separated sketches");
  assert.ok(autoCrops[0].width > 100 && autoCrops[1].width > 100);

  // Original remains intact
  const afterInfo = await inspectImage(sheetPath);
  assert.equal(afterInfo.sha256, info.sha256);

  // 2. Explicit normalized boxes crop
  const boxDir = path.join(tmp, "out-box");
  const boxCrops = await cropSplitImage(sheetPath, {
    outputDir: boxDir,
    boxes: [{ x: 0.05, y: 0.2, w: 0.4, h: 0.5, label: "left_logo" }],
    format: "png",
  });
  assert.equal(boxCrops.length, 1);
  assert.match(path.basename(boxCrops[0].path), /left_logo\.png$/);

  // 3. Large raster prepareForUpload generates thumbnail + preserves contentHash
  const bigPath = path.join(tmp, "big.png");
  await sharp({
    create: { width: 1600, height: 1200, channels: 3, background: { r: 240, g: 240, b: 240 } },
  })
    .png()
    .toFile(bigPath);
  const prep = await prepareForUpload(bigPath);
  assert.ok(prep.thumbBuffer && prep.thumbBuffer.byteLength > 0, "should generate 800px WebP thumbnail");
  assert.equal(prep.thumbMime, "image/webp");
  assert.match(prep.contentHash, /^[a-f0-9]{64}$/);
});

test("inbox scan & archive: preserves originals, detects already-archived hash, idempotent, zero secrets", async (t) => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "dd-cli-ws-"));
  t.after(() => fs.rm(ws, { recursive: true, force: true }));

  const inboxDir = path.join(ws, "inbox");
  const stagingDir = path.join(ws, "staging");
  await fs.mkdir(inboxDir, { recursive: true });
  await fs.mkdir(stagingDir, { recursive: true });

  const origPath = path.join(inboxDir, "sketch_page_01.png");
  const derivedPath = path.join(stagingDir, "sketch_crop_01.webp");
  await createSyntheticMultiSketchSheet(origPath);
  await sharp(origPath).webp({ quality: 80 }).toFile(derivedPath);

  const scan1 = await scanInbox(ws);
  assert.equal(scan1.pendingCount, 1);
  assert.equal(scan1.archivedCount, 0);
  const origHash = scan1.files[0].sha256;

  // Archive once
  const arch1 = await archiveInboxFiles(ws, {
    projectSlug: "demo-zhixun",
    originalPaths: [origPath],
    derivedPaths: [derivedPath],
    itemIds: ["itm_test01"],
    note: "Hand sketch split",
    date: "2026-12-23",
  });

  // Original moved out of inbox into archive/original
  await assert.rejects(() => fs.access(origPath));
  await fs.access(arch1.archivedOriginals[0]);

  // Manifest contains mapping & zero secret keys
  const manifestText = await fs.readFile(arch1.manifestPath, "utf8");
  assert.doesNotMatch(manifestText, /dd_master_|dd_k_|API_KEY/i);
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.entries.length, 1);
  assert.equal(manifest.entries[0].originalSha256, origHash);
  assert.deepEqual(manifest.entries[0].itemIds, ["itm_test01"]);

  // Archive second time (idempotency check — must succeed cleanly!)
  const arch2 = await archiveInboxFiles(ws, {
    projectSlug: "demo-zhixun",
    originalPaths: [origPath],
    derivedPaths: [derivedPath],
    itemIds: ["itm_test02"],
    date: "2026-12-23",
  });
  const manifest2 = JSON.parse(await fs.readFile(arch2.manifestPath, "utf8"));
  assert.equal(manifest2.entries.length, 1);
  assert.deepEqual(manifest2.entries[0].itemIds, ["itm_test01", "itm_test02"]);

  // If user copies the exact same file back into inbox, scan flags alreadyArchived = true
  await fs.copyFile(arch1.archivedOriginals[0], origPath);
  const scan2 = await scanInbox(ws);
  assert.equal(scan2.files.length, 1);
  assert.equal(scan2.files[0].alreadyArchived, true);
  assert.equal(scan2.pendingCount, 0);

  // External file outside inbox/ must ONLY be copied (never moved/deleted)
  const extDir = await fs.mkdtemp(path.join(os.tmpdir(), "dd-cli-ext-"));
  t.after(() => fs.rm(extDir, { recursive: true, force: true }));
  const extFile = path.join(extDir, "design_master.png");
  await createSyntheticMultiSketchSheet(extFile);
  const extArch = await archiveInboxFiles(ws, {
    projectSlug: "demo-zhixun",
    originalPaths: [extFile],
    date: "2026-12-23",
  });
  await fs.access(extFile); // Original in design repo remains untouched!
  await fs.access(extArch.archivedOriginals[0]);
});

test("dir_scan & .draftdrop.json: read-only directory scan, ignores hidden/build dirs, rejects secret keys", async (t) => {
  const proj = await fs.mkdtemp(path.join(os.tmpdir(), "dd-cli-proj-"));
  t.after(() => fs.rm(proj, { recursive: true, force: true }));

  const subDir = path.join(proj, "sketches");
  const nestedDir = path.join(proj, "a", "b");
  const ignoredNodeModules = path.join(proj, "node_modules", "pkg");
  const ignoredHidden = path.join(proj, ".git");
  const ignoredStaging = path.join(proj, "staging");
  await Promise.all([
    fs.mkdir(subDir, { recursive: true }),
    fs.mkdir(nestedDir, { recursive: true }),
    fs.mkdir(ignoredNodeModules, { recursive: true }),
    fs.mkdir(ignoredHidden, { recursive: true }),
    fs.mkdir(ignoredStaging, { recursive: true }),
  ]);

  const img1 = path.join(subDir, "logo_v1.png");
  const img2 = path.join(nestedDir, "ref_01.png");
  await createSyntheticMultiSketchSheet(img1);
  await createSyntheticMultiSketchSheet(img2);
  await createSyntheticMultiSketchSheet(path.join(ignoredNodeModules, "skip.png"));
  await createSyntheticMultiSketchSheet(path.join(ignoredHidden, "skip.png"));
  await createSyntheticMultiSketchSheet(path.join(ignoredStaging, "skip.png"));

  const scan = await scanDirectory(proj);
  assert.equal(scan.totalCount, 2);
  assert.deepEqual(
    scan.files.map((f) => f.relativePath),
    ["a/b/ref_01.png", "sketches/logo_v1.png"],
  );
  // Must NOT create inbox/ or .draftdrop/ side-effect directories
  await assert.rejects(() => fs.access(path.join(proj, "inbox")));
  await assert.rejects(() => fs.access(path.join(proj, ".draftdrop")));

  // writeProjectConfig stores non-secret metadata only; loadProjectConfig walks upward
  const { configPath: cfgPath, config: writtenCfg } = await writeProjectConfig(proj, {
    projectSlug: "zhixun-logo",
    baseUrl: "https://draftdrop.example/",
    workspace: ".draftdrop",
  });
  assert.equal(writtenCfg.baseUrl, "https://draftdrop.example");
  const loaded = await loadProjectConfig(nestedDir);
  assert.ok(loaded);
  assert.equal(loaded.configPath, cfgPath);
  assert.equal(loaded.config.projectSlug, "zhixun-logo");
  assert.equal(loaded.config.baseUrl, "https://draftdrop.example");
  assert.equal(loaded.config.workspace, ".draftdrop");

  // maxDepth cutoff, nonexistent dir, file path, corrupted image resilience, and .draftdrop/archive detection
  const shallowScan = await scanDirectory(proj, { maxDepth: 1 });
  assert.deepEqual(
    shallowScan.files.map((f) => f.relativePath),
    ["sketches/logo_v1.png"],
  );
  await assert.rejects(() => scanDirectory(path.join(proj, "does-not-exist")), /Directory not found/i);
  await assert.rejects(() => scanDirectory(img1), /Not a directory/i);

  const emptyPng = path.join(subDir, "empty_corrupt.png");
  await fs.writeFile(emptyPng, Buffer.alloc(0));
  const corruptScan = await scanDirectory(proj);
  const corruptItem = corruptScan.files.find((f) => f.fileName === "empty_corrupt.png");
  assert.ok(corruptItem);
  assert.equal(corruptItem.width, 0);

  await archiveInboxFiles(path.join(proj, ".draftdrop"), {
    projectSlug: "zhixun-logo",
    originalPaths: [img1],
    date: "2026-12-23",
  });
  await fs.access(img1); // Copy-archived only
  const postArchiveScan = await scanDirectory(proj);
  assert.equal(
    postArchiveScan.files.find((f) => f.relativePath === "sketches/logo_v1.png")?.alreadyArchived,
    true,
  );

  // Reject top-level, nested secret keys, raw key values, and sanitize malformed JSON errors
  await fs.writeFile(
    cfgPath,
    JSON.stringify({ projectSlug: "zhixun-logo", apiKey: "dd_k_should_fail" }),
    "utf8",
  );
  await assert.rejects(() => loadProjectConfig(proj), /forbidden secret-like key/i);

  await fs.writeFile(
    cfgPath,
    JSON.stringify({ projectSlug: "zhixun-logo", nested: { auth: { token: "xyz" } } }),
    "utf8",
  );
  await assert.rejects(() => loadProjectConfig(proj), /forbidden secret-like key/i);

  await fs.writeFile(
    cfgPath,
    JSON.stringify({ projectSlug: "zhixun-logo", note: "dd_k_raw_value_12345" }),
    "utf8",
  );
  await assert.rejects(() => loadProjectConfig(proj), /detected a DraftDrop API key value/i);

  await fs.writeFile(cfgPath, "dd_k_unquoted_malformed_secret_777", "utf8");
  await assert.rejects(
    () => loadProjectConfig(proj),
    (err) => {
      assert.match(err.message, /Invalid JSON/i);
      assert.doesNotMatch(err.message, /dd_k_unquoted_malformed_secret_777/);
      return true;
    },
  );
});

test("doctor diagnostics: verifies health/auth, reports invalid .draftdrop.json, never leaks API keys", async (t) => {
  const prevUrl = process.env.DRAFTDROP_URL;
  const prevKey = process.env.DRAFTDROP_API_KEY;
  delete process.env.DRAFTDROP_URL;
  delete process.env.DRAFTDROP_API_KEY;
  t.after(() => {
    if (prevUrl === undefined) delete process.env.DRAFTDROP_URL;
    else process.env.DRAFTDROP_URL = prevUrl;
    if (prevKey === undefined) delete process.env.DRAFTDROP_API_KEY;
    else process.env.DRAFTDROP_API_KEY = prevKey;
  });

  const proj = await fs.mkdtemp(path.join(os.tmpdir(), "dd-cli-doc-"));
  t.after(() => fs.rm(proj, { recursive: true, force: true }));

  const validKey = "dd_k_secret_do_not_leak_9999";
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/health") {
      res.end(JSON.stringify({ ok: true, service: "draftdrop" }));
      return;
    }
    if (req.url === "/api/auth/me") {
      if (req.headers.authorization === `Bearer ${validKey}`) {
        res.end(
          JSON.stringify({
            authenticated: true,
            kind: "scoped",
            keyId: "key_123",
            scope: "project:upload",
            projectId: "prj_123",
          }),
        );
      } else {
        res.end(JSON.stringify({ authenticated: false }));
      }
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "Not found" }));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  await writeProjectConfig(proj, { projectSlug: "brand-x", baseUrl });

  // 1. Valid key -> ready = true, never leaks key string
  const okReport = await runDoctor({ cwd: proj, apiKey: validKey });
  assert.equal(okReport.ready, true);
  assert.equal(okReport.apiKeyPresent, true);
  assert.equal(okReport.baseUrlSource, "project-config");
  assert.equal(okReport.remoteHealth?.reachable, true);
  assert.equal(okReport.auth?.authenticated, true);
  assert.equal(okReport.auth?.scope, "project:upload");
  assert.doesNotMatch(JSON.stringify(okReport), /dd_k_secret_do_not_leak_9999/);

  // 2. Rejected key -> ready = false
  const badReport = await runDoctor({ cwd: proj, apiKey: "dd_k_wrong" });
  assert.equal(badReport.ready, false);
  assert.equal(badReport.auth?.authenticated, false);
  assert.doesNotMatch(JSON.stringify(badReport), /dd_k_wrong/);

  // 3. Offline mode with forbidden key in .draftdrop.json -> reports projectConfigError cleanly
  await fs.writeFile(
    path.join(proj, ".draftdrop.json"),
    JSON.stringify({ projectSlug: "brand-x", apiKey: "oops" }),
    "utf8",
  );
  const errReport = await runDoctor({ cwd: proj, apiKey: validKey, offline: true });
  assert.equal(errReport.ready, false);
  assert.match(errReport.projectConfigError || "", /forbidden secret-like key/i);

  // 4. Non-DraftDrop 200 HTML response on /api/health must be rejected
  const htmlServer = http.createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end("<html><body>Captive portal</body></html>");
  });
  await new Promise((resolve) => htmlServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => htmlServer.close(resolve)));
  const htmlAddr = htmlServer.address();
  const htmlReport = await runDoctor({
    cwd: os.tmpdir(),
    baseUrl: `http://127.0.0.1:${htmlAddr.port}`,
    apiKey: validKey,
  });
  assert.equal(htmlReport.ready, false);
  assert.equal(htmlReport.remoteHealth?.reachable, false);
  assert.match(htmlReport.remoteHealth?.error || "", /Unexpected non-DraftDrop/i);
});

test("draftdrop CLI spawn: init --dir isolation/repair, scan, and doctor --offline", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dd-cli-e2e-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const projA = path.join(root, "proj-a");
  const projB = path.join(root, "proj-b");
  await Promise.all([fs.mkdir(projA, { recursive: true }), fs.mkdir(projB, { recursive: true })]);

  // Project A has its own .draftdrop.json; Project B has a broken secret-bearing .draftdrop.json
  await writeProjectConfig(projA, { projectSlug: "proj-a", baseUrl: "https://a.example", workspace: ".ws-a" });
  await fs.writeFile(path.join(projB, ".draftdrop.json"), "dd_k_broken_secret", "utf8");
  await createSyntheticMultiSketchSheet(path.join(projB, "hero.png"));

  // Running init --dir projB from inside projA must NOT inherit projA settings and must repair projB
  const initOut = await execFileAsync(process.execPath, [CLI_PATH, "init", "--dir", projB, "--project", "proj-b"], {
    cwd: projA,
  });
  const initJson = JSON.parse(initOut.stdout);
  assert.deepEqual(initJson.config, { projectSlug: "proj-b" });

  // Running scan projB from inside projA works cleanly
  const scanOut = await execFileAsync(process.execPath, [CLI_PATH, "scan", projB], { cwd: projA });
  const scanJson = JSON.parse(scanOut.stdout);
  assert.equal(scanJson.totalCount, 1);
  assert.equal(scanJson.files[0].relativePath, "hero.png");

  // doctor --offline --dir projB loads projB config cleanly and reports unset baseUrl without hardcoded fallback
  const docOut = await execFileAsync(process.execPath, [CLI_PATH, "doctor", "--offline", "--dir", projB], {
    cwd: projA,
    env: { ...process.env, DRAFTDROP_API_KEY: "", DRAFTDROP_URL: "" },
  });
  const docJson = JSON.parse(docOut.stdout);
  assert.equal(docJson.projectConfig?.config?.projectSlug, "proj-b");
  assert.equal(docJson.projectConfigError, null);
  assert.equal(docJson.baseUrl, null);
  assert.equal(docJson.baseUrlSource, "unset");
  assert.equal(docJson.ready, false);

  // online doctor with unset URL must not hit any hardcoded author domain
  const unsetOnlineOut = await execFileAsync(process.execPath, [CLI_PATH, "doctor", "--dir", projB], {
    cwd: projA,
    env: { ...process.env, DRAFTDROP_API_KEY: "", DRAFTDROP_URL: "" },
  });
  const unsetOnline = JSON.parse(unsetOnlineOut.stdout);
  assert.equal(unsetOnline.baseUrl, null);
  assert.equal(unsetOnline.baseUrlSource, "unset");
  assert.equal(unsetOnline.remoteHealth?.reachable, false);
  assert.match(unsetOnline.remoteHealth?.error || "", /DRAFTDROP_URL is not set/);
});

test("draftdrop-mcp stdio server responds to initialize and tools/list", async () => {
  const child = spawn(process.execPath, [MCP_PATH], { stdio: ["pipe", "pipe", "pipe"] });

  const responses = [];
  let buf = "";
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      if (line.trim()) responses.push(JSON.parse(line));
    }
  });

  const send = (msg) => child.stdin.write(JSON.stringify(msg) + "\n");

  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    },
  });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });

  const deadline = Date.now() + 8000;
  while (responses.length < 2 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
  }
  child.kill("SIGTERM");

  const initRes = responses.find((r) => r.id === 1);
  const listRes = responses.find((r) => r.id === 2);
  assert.ok(initRes?.result?.serverInfo?.name === "draftdrop-mcp");
  assert.ok(Array.isArray(listRes?.result?.tools));
  const names = listRes.result.tools.map((t) => t.name);
  for (const expected of [
    "env_doctor",
    "dir_scan",
    "inbox_scan",
    "image_crop_split",
    "inbox_archive",
    "project_list",
    "project_get",
    "project_create",
    "draft_upload",
    "draft_link",
    "draft_manage",
    "import_wall_config",
  ]) {
    assert.ok(names.includes(expected), `MCP tools must include ${expected}`);
  }
});
