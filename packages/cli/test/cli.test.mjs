import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import sharp from "sharp";
import { cropSplitImage, inspectImage, prepareForUpload } from "../dist/image.js";
import { archiveInboxFiles, scanInbox } from "../dist/inbox.js";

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
});

test("draftdrop-mcp stdio server responds to initialize and tools/list", async () => {
  const mcpPath = path.resolve("dist/mcp.js");
  const child = spawn(process.execPath, [mcpPath], { stdio: ["pipe", "pipe", "pipe"] });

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
    "inbox_scan",
    "image_crop_split",
    "inbox_archive",
    "project_list",
    "project_create",
    "draft_upload",
    "draft_link",
    "draft_manage",
    "import_wall_config",
  ]) {
    assert.ok(names.includes(expected), `MCP tools must include ${expected}`);
  }
});
