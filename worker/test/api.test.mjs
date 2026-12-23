import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;

// Minimal valid 1x1 PNG binary
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PNG_ALT = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const SVG_SAMPLE = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#000"/></svg>',
  "utf8",
);

function readMasterKey() {
  const raw = fs.readFileSync(path.resolve(".dev.vars"), "utf8");
  const line = raw.split("\n").find((l) => l.startsWith("MASTER_API_KEY="));
  assert.ok(line, "MASTER_API_KEY must exist in .dev.vars");
  return line.slice("MASTER_API_KEY=".length).trim();
}

function extractCookies(res) {
  const list = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie")].filter(Boolean);
  return list.map((c) => c.split(";")[0]).join("; ");
}

async function waitForHealth(timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("wrangler dev did not become healthy in time");
}

function runSyncCmd(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: "pipe", env: { ...process.env, CI: "true" } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} ${args.join(" ")} exited ${code}:\n${out}`));
    });
  });
}

test("DraftDrop M1 Worker API end-to-end verification", async (t) => {
  const masterKey = readMasterKey();
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), "draftdrop-test-"));

  // Apply D1 migration to isolated temp state
  await runSyncCmd("npx", [
    "wrangler",
    "d1",
    "migrations",
    "apply",
    "draftdrop-db",
    "--local",
    "--persist-to",
    persistDir,
  ]);

  const devProc = spawn(
    "npx",
    ["wrangler", "dev", "--port", String(PORT), "--persist-to", persistDir, "--show-interactive-dev-session=false"],
    { stdio: "pipe", env: { ...process.env, CI: "true" } },
  );

  let stderrBuf = "";
  devProc.stderr.on("data", (d) => (stderrBuf += d.toString()));

  t.after(() => {
    devProc.kill("SIGTERM");
    fs.rmSync(persistDir, { recursive: true, force: true });
  });

  try {
    await waitForHealth();
  } catch (err) {
    throw new Error(`${err.message}\nwrangler stderr:\n${stderrBuf}`);
  }

  const authHeaders = { Authorization: `Bearer ${masterKey}` };

  // 1. Health & robots.txt
  {
    const r = await fetch(`${BASE}/robots.txt`);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /Disallow: \/p\//);
    assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow");
  }

  // 2. Unauthenticated admin endpoint blocked
  {
    const r = await fetch(`${BASE}/api/projects`);
    assert.equal(r.status, 403);
  }

  // 3. Author session cookie login & logout
  {
    const r = await fetch(`${BASE}/api/auth/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: masterKey }),
    });
    assert.equal(r.status, 200);
    const cookie = extractCookies(r);
    assert.match(cookie, /dd_author=/);

    const me = await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: cookie } });
    const meJson = await me.json();
    assert.equal(meJson.authenticated, true);
    assert.equal(meJson.scope, "admin");
  }

  // 4. Create two projects (for isolation checks)
  const p1Res = await fetch(`${BASE}/api/projects`, {
    method: "POST",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "致训 VI 测试", mark: "致训", expiresInDays: 30 }),
  });
  assert.equal(p1Res.status, 201);
  const { project: p1 } = await p1Res.json();
  assert.match(p1.slug, /^[a-z0-9]{8}$/);
  assert.match(p1.pinCode, /^\d{4}$/);

  const p2Res = await fetch(`${BASE}/api/projects`, {
    method: "POST",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "独立项目 B", slug: "project-b-iso", pinCode: "4321" }),
  });
  assert.equal(p2Res.status, 201);
  const { project: p2 } = await p2Res.json();

  // 5. Guest PIN gate + wrong PIN + access request + rate limit + unlock
  {
    const locked = await fetch(`${BASE}/api/projects/${p1.slug}/bootstrap`);
    assert.equal(locked.status, 401);
    const lockedBody = await locked.json();
    assert.equal(lockedBody.code, "PIN_REQUIRED");
    assert.equal(lockedBody.project.pinCode, undefined);

    const wrong = await fetch(`${BASE}/api/projects/${p1.slug}/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: p1.pinCode === "0000" ? "9999" : "0000" }),
    });
    assert.equal(wrong.status, 401);

    // Access request + cooldown rate limit
    const req1 = await fetch(`${BASE}/api/projects/${p1.slug}/access-request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "client@example.com", note: "看初期草图" }),
    });
    assert.equal(req1.status, 201);

    const req2 = await fetch(`${BASE}/api/projects/${p1.slug}/access-request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "client@example.com", note: "重复" }),
    });
    assert.equal(req2.status, 429);

    const listReq = await fetch(`${BASE}/api/projects/${p1.slug}/access-requests`, { headers: authHeaders });
    const listReqJson = await listReq.json();
    assert.equal(listReqJson.requests.length, 1);
    assert.equal(listReqJson.requests[0].email, "client@example.com");
  }

  // Unlock with valid PIN
  const unlockRes = await fetch(`${BASE}/api/projects/${p1.slug}/unlock`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: p1.pinCode }),
  });
  assert.equal(unlockRes.status, 200);
  let pinCookie = extractCookies(unlockRes);
  assert.match(pinCookie, new RegExp(`dd_pin_${p1.slug}=`));

  // 6. Scoped upload-only API key permissions
  const keyRes = await fetch(`${BASE}/api/auth/keys`, {
    method: "POST",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "agent-uploader", scope: "project:upload", projectId: p1.id }),
  });
  assert.equal(keyRes.status, 201);
  const { key: scopedKeyMeta, apiKey: uploadKey } = await keyRes.json();

  // Upload helper
  async function uploadItem(slug, buf, mime, filename, fields, token) {
    const fd = new FormData();
    fd.append("file", new Blob([buf], { type: mime }), filename);
    for (const [k, v] of Object.entries(fields)) {
      fd.append(k, String(v));
    }
    return fetch(`${BASE}/api/projects/${slug}/items`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: fd,
    });
  }

  // Scoped key can upload to p1
  const upRef = await uploadItem(p1.slug, PNG_1X1, "image/png", "ref.png", { stage: "reference", title: "参考1" }, uploadKey);
  assert.equal(upRef.status, 201);
  const { item: refItem } = await upRef.json();

  // Deduplication works on identical bytes
  const upDup = await uploadItem(p1.slug, PNG_1X1, "image/png", "ref-copy.png", { stage: "reference", title: "重复" }, uploadKey);
  assert.equal(upDup.status, 200);
  const dupJson = await upDup.json();
  assert.equal(dupJson.deduplicated, true);
  assert.equal(dupJson.item.id, refItem.id);

  // Scoped key CANNOT upload to p2
  const upWrongProj = await uploadItem(p2.slug, PNG_1X1, "image/png", "x.png", { stage: "sketch", title: "越权" }, uploadKey);
  assert.equal(upWrongProj.status, 403);

  // Scoped upload key CANNOT delete item
  const delForbidden = await fetch(`${BASE}/api/projects/${p1.slug}/items/${refItem.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${uploadKey}` },
  });
  assert.equal(delForbidden.status, 403);

  // Revoke scoped key -> immediately rejected
  const revokeRes = await fetch(`${BASE}/api/auth/keys/${scopedKeyMeta.id}`, { method: "DELETE", headers: authHeaders });
  assert.equal(revokeRes.status, 200);
  const upAfterRevoke = await uploadItem(p1.slug, PNG_ALT, "image/png", "after.png", { stage: "sketch" }, uploadKey);
  assert.equal(upAfterRevoke.status, 403);

  // Upload sketch & draft to p1, and one item to p2
  const upSketch = await uploadItem(p1.slug, PNG_ALT, "image/png", "sk1.png", { stage: "sketch", title: "草图1", source: "mcp" }, masterKey);
  assert.equal(upSketch.status, 201);
  const { item: sketchItem } = await upSketch.json();

  const upDraft = await uploadItem(p1.slug, SVG_SAMPLE, "image/svg+xml", "d1.svg", { stage: "draft", title: "初稿1", source: "cli" }, masterKey);
  assert.equal(upDraft.status, 201);
  const { item: draftItem } = await upDraft.json();

  const upP2 = await uploadItem(p2.slug, PNG_1X1, "image/png", "b1.png", { stage: "sketch", title: "B草图" }, masterKey);
  assert.equal(upP2.status, 201);
  const { item: p2Item } = await upP2.json();

  // 7. Relations: inspired_by + evolved_from + cycle/self/cross-project protection
  {
    const rInsp = await fetch(`${BASE}/api/projects/${p1.slug}/relations`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceItemId: refItem.id,
        targetItemId: draftItem.id,
        relationType: "inspired_by",
        relationTags: ["45°切角", "正负形"],
        note: "借鉴斜切结构",
      }),
    });
    assert.equal(rInsp.status, 201);

    const rEvo = await fetch(`${BASE}/api/projects/${p1.slug}/relations`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceItemId: sketchItem.id,
        targetItemId: draftItem.id,
        relationType: "evolved_from",
      }),
    });
    assert.equal(rEvo.status, 201);

    // Cycle attempt: draft -> sketch must fail 409
    const rCycle = await fetch(`${BASE}/api/projects/${p1.slug}/relations`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceItemId: draftItem.id,
        targetItemId: sketchItem.id,
        relationType: "evolved_from",
      }),
    });
    assert.equal(rCycle.status, 409);

    // Cross-project relation must fail 404
    const rCross = await fetch(`${BASE}/api/projects/${p1.slug}/relations`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceItemId: p2Item.id,
        targetItemId: draftItem.id,
        relationType: "inspired_by",
      }),
    });
    assert.equal(rCross.status, 404);
  }

  // 8. Rating, Sorting, Star, Hidden isolation (bootstrap + /media)
  {
    const patchRes = await fetch(`${BASE}/api/projects/${p1.slug}/items/${draftItem.id}`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ rating: 5, isStarred: true, sortOrder: 100 }),
    });
    assert.equal(patchRes.status, 200);
    const { item: patched } = await patchRes.json();
    assert.equal(patched.rating, 5);
    assert.equal(patched.isStarred, true);
    assert.equal(patched.sortOrder, 100);

    // Hide sketchItem
    const hideRes = await fetch(`${BASE}/api/projects/${p1.slug}/items/${sketchItem.id}`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ isHidden: true }),
    });
    assert.equal(hideRes.status, 200);

    // Guest bootstrap sees 2 visible items, NOT sketchItem, and NO pinCode
    const guestBoot = await fetch(`${BASE}/api/projects/${p1.slug}/bootstrap`, {
      headers: { Cookie: pinCookie },
    });
    assert.equal(guestBoot.status, 200);
    const gb = await guestBoot.json();
    assert.equal(gb.project.pinCode, undefined);
    assert.equal(gb.items.length, 2);
    assert.equal(gb.items.some((i) => i.id === sketchItem.id), false);

    // Media streaming: visible item allowed with PIN, blocked without PIN; hidden item 404 for guest, 200 for author
    const mediaNoPin = await fetch(`${BASE}${draftItem.mediaUrl}`);
    assert.equal(mediaNoPin.status, 401);

    const mediaWithPin = await fetch(`${BASE}${draftItem.mediaUrl}`, { headers: { Cookie: pinCookie } });
    assert.equal(mediaWithPin.status, 200);
    assert.equal(mediaWithPin.headers.get("content-type"), "image/svg+xml");

    const hiddenMediaGuest = await fetch(`${BASE}${sketchItem.mediaUrl}`, { headers: { Cookie: pinCookie } });
    assert.equal(hiddenMediaGuest.status, 404);

    const hiddenMediaAuthor = await fetch(`${BASE}${sketchItem.mediaUrl}`, { headers: authHeaders });
    assert.equal(hiddenMediaAuthor.status, 200);
  }

  // 9. Comments boundary (disabled by default for guests)
  {
    const cGuestBlocked = await fetch(`${BASE}/api/projects/${p1.slug}/items/${draftItem.id}/comments`, {
      method: "POST",
      headers: { Cookie: pinCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "访客评论", x: 50, y: 50 }),
    });
    assert.equal(cGuestBlocked.status, 403);

    const cAuthor = await fetch(`${BASE}/api/projects/${p1.slug}/items/${draftItem.id}/comments`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "切角再锐一点", tag: "fix", x: 35.5, y: 42.2 }),
    });
    assert.equal(cAuthor.status, 201);
  }

  // 10. Rotating PIN immediately invalidates old guest cookie
  {
    const rot = await fetch(`${BASE}/api/projects/${p1.slug}`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ rotatePin: true }),
    });
    assert.equal(rot.status, 200);

    const oldCookieCheck = await fetch(`${BASE}/api/projects/${p1.slug}/bootstrap`, {
      headers: { Cookie: pinCookie },
    });
    assert.equal(oldCookieCheck.status, 401);
  }

  // 11. Expiry & Maintenance Purge
  {
    const expire = await fetch(`${BASE}/api/projects/${p1.slug}`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ expiresAt: Date.now() - 1000, purgeGraceDays: 0 }),
    });
    assert.equal(expire.status, 200);

    const guestExpired = await fetch(`${BASE}/api/projects/${p1.slug}/bootstrap`);
    assert.equal(guestExpired.status, 410);

    const authorStillSees = await fetch(`${BASE}/api/projects/${p1.slug}/bootstrap`, { headers: authHeaders });
    assert.equal(authorStillSees.status, 200);
    const authorBody = await authorStillSees.json();
    assert.equal(authorBody.expired, true);

    const maint = await fetch(`${BASE}/api/admin/maintenance`, { method: "POST", headers: authHeaders });
    assert.equal(maint.status, 200);
    const maintJson = await maint.json();
    assert.equal(maintJson.summary.purgedProjects, 1);
    assert.ok(maintJson.summary.purgedObjects >= 3);

    const afterPurge = await fetch(`${BASE}/api/projects/${p1.slug}/bootstrap`, { headers: authHeaders });
    const afterJson = await afterPurge.json();
    assert.equal(afterJson.project.status, "purged");
    assert.equal(afterJson.project.storageBytes, 0);
    assert.equal(afterJson.items.length, 0);
  }
});
