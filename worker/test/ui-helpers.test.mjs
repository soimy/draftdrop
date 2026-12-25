import assert from "node:assert/strict";
import test from "node:test";
import { createKeyedPatchQueue, runButtonAction } from "../../public/js/utils.js";

function createFakeElement(tagName, text = "") {
  const attrs = new Map();
  const classes = new Set();
  const el = {
    tagName: tagName.toUpperCase(),
    disabled: false,
    childNodes: text ? [{ nodeType: 3, textContent: text }] : [],
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    removeAttribute: (k) => attrs.delete(k),
    replaceChildren(...nodes) {
      this.childNodes = [...nodes];
    },
    prepend(...nodes) {
      this.childNodes = [...nodes, ...this.childNodes];
    },
  };
  return el;
}

test("createKeyedPatchQueue coalesces rapid patches and serializes in-flight updates", async () => {
  const calls = [];
  let releaseFirst;
  const firstDone = new Promise((r) => {
    releaseFirst = r;
  });

  const enqueue = createKeyedPatchQueue(async (key, payload) => {
    calls.push({ key, payload: { ...payload } });
    if (calls.length === 1) await firstDone;
    return payload;
  }, 20);

  // Rapid burst within debounce window -> coalesced into 1 PATCH
  const p1 = enqueue("p1\0itemA", { rating: 3 });
  const p2 = enqueue("p1\0itemA", { rating: 5, isStarred: true });
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].payload, { rating: 5, isStarred: true });

  // While first PATCH is in flight, enqueue two more -> wait and coalesce into 2nd PATCH
  const p3 = enqueue("p1\0itemA", { rating: 4 });
  const p4 = enqueue("p1\0itemA", { isHidden: true });
  assert.equal(calls.length, 1);

  releaseFirst();
  await Promise.all([p1, p2, p3, p4]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].payload, { rating: 4, isHidden: true });
});

test("runButtonAction enforces single-flight lock, spinner state, and restores on error", async () => {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: (tag) => createFakeElement(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: t }),
  };

  try {
    const btn = createFakeElement("button", "解锁作者模式");
    const input = createFakeElement("input");
    let runs = 0;
    let finish;
    const gate = new Promise((r) => {
      finish = r;
    });

    const first = runButtonAction(
      btn,
      async () => {
        runs += 1;
        await gate;
        return "ok";
      },
      { busyText: "解锁中…", disableEls: [input] },
    );

    // Concurrent re-click must be ignored
    const second = runButtonAction(
      btn,
      async () => {
        runs += 1;
      },
      { busyText: "解锁中…" },
    );

    assert.equal(runs, 1);
    assert.equal(btn.disabled, true);
    assert.equal(input.disabled, true);
    assert.equal(btn.classList.contains("is-busy"), true);
    assert.equal(btn.getAttribute("aria-busy"), "true");
    assert.equal(btn.childNodes[0].tagName, "SPAN");
    assert.equal(btn.childNodes[0].className, "dd-spinner");
    assert.equal(btn.childNodes[1].textContent, "解锁中…");
    assert.equal(await second, undefined);

    finish();
    assert.equal(await first, "ok");
    assert.equal(btn.disabled, false);
    assert.equal(input.disabled, false);
    assert.equal(btn.classList.contains("is-busy"), false);
    assert.equal(btn.getAttribute("aria-busy"), null);
    assert.equal(btn.childNodes[0].textContent, "解锁作者模式");

    // Restores cleanly when action throws
    await assert.rejects(
      runButtonAction(btn, async () => {
        throw new Error("boom");
      }, { busyText: "处理中…", disableEls: [input] }),
      /boom/,
    );
    assert.equal(btn.disabled, false);
    assert.equal(input.disabled, false);
    assert.equal(btn.classList.contains("is-busy"), false);
    assert.equal(btn.childNodes[0].textContent, "解锁作者模式");
  } finally {
    globalThis.document = prevDoc;
  }
});
