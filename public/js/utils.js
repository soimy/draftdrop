export const STAGE_META = {
  reference: { label: "参考点子", short: "参考", rank: 0 },
  sketch: { label: "草稿", short: "草稿", rank: 1 },
  draft: { label: "初稿", short: "初稿", rank: 2 },
  revision: { label: "修改", short: "修改", rank: 3 },
  final: { label: "完稿", short: "完稿", rank: 4 },
};

export const RELATION_TAG_PRESETS = [
  "造型骨架",
  "45°切角",
  "正负形",
  "色彩情绪",
  "字体风格",
  "材质质感",
  "版式构图",
  "动势锐度",
];

export const COMMENT_TAGS = {
  fix: { label: "🔧 待优化", short: "待优化" },
  praise: { label: "👍 亮点", short: "亮点" },
  idea: { label: "💡 建议", short: "建议" },
  question: { label: "❓ 疑问", short: "疑问" },
};

export const $ = (id) => document.getElementById(id);

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatTime(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDate(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function daysUntil(ts) {
  return Math.ceil((ts - Date.now()) / (24 * 60 * 60 * 1000));
}

let toastTimer = null;
export function showToast(msg) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

export async function copyText(text, successMsg = "已复制到剪贴板") {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
    return true;
  } catch {
    showToast("复制失败，请手动复制");
    return false;
  }
}

/**
 * Safari fallback for <dialog closedby="any"> per Modern Web Guidance.
 */
export function enableDialogLightDismiss(dialog) {
  if (!dialog || "closedBy" in HTMLDialogElement.prototype) return;
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    const inside =
      rect.top <= event.clientY &&
      event.clientY <= rect.top + rect.height &&
      rect.left <= event.clientX &&
      event.clientX <= rect.left + rect.width;
    if (!inside) dialog.close();
  });
}

export function bindImeSafeEnterSubmit(textarea, form) {
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (event.isComposing || event.keyCode === 229) return;
      form.requestSubmit();
    }
  });
}

const busyButtons = new WeakSet();

/**
 * Single-flight lock + inline spinner feedback for async button/form actions.
 * Prevents duplicate requests when users double-click under high network latency.
 */
export async function runButtonAction(btn, fn, { busyText = null, disableEls = [] } = {}) {
  if (btn && busyButtons.has(btn)) return undefined;
  if (btn) busyButtons.add(btn);

  const prevNodes = btn ? [...btn.childNodes] : null;
  const prevDisabled = btn ? btn.disabled : false;
  const extraStates = disableEls.filter(Boolean).map((el) => [el, el.disabled]);

  if (btn) {
    btn.disabled = true;
    btn.classList.add("is-busy");
    btn.setAttribute("aria-busy", "true");
    const spinner = document.createElement("progress");
    spinner.className = "dd-spinner";
    spinner.setAttribute("aria-hidden", "true");
    if (busyText !== null) {
      btn.replaceChildren(spinner, document.createTextNode(busyText));
    } else {
      btn.prepend(spinner);
    }
  }
  for (const [el] of extraStates) el.disabled = true;

  try {
    return await fn();
  } finally {
    if (btn) {
      busyButtons.delete(btn);
      btn.classList.remove("is-busy");
      btn.removeAttribute("aria-busy");
      btn.disabled = prevDisabled;
      if (prevNodes) btn.replaceChildren(...prevNodes);
    }
    for (const [el, wasDisabled] of extraStates) el.disabled = wasDisabled;
  }
}

/**
 * Debounces and serializes partial updates per key so rapid clicks coalesce
 * into a single PATCH and never race out of order under high latency.
 */
export function createKeyedPatchQueue(executor, defaultDelayMs = 220) {
  const entries = new Map();

  function scheduleFlush(key, entry, delayMs) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      flush(key, entry);
    }, delayMs);
  }

  async function flush(key, entry) {
    if (entry.inFlight || !entry.pending) return;
    const payload = entry.pending;
    const waiters = entry.waiters;
    entry.pending = null;
    entry.waiters = [];
    entry.inFlight = true;
    try {
      const result = await executor(key, payload);
      for (const w of waiters) w.resolve(result);
    } catch (err) {
      for (const w of waiters) w.reject(err);
    } finally {
      entry.inFlight = false;
      if (entry.pending) {
        flush(key, entry);
      } else if (!entry.timer) {
        entries.delete(key);
      }
    }
  }

  return function enqueue(key, patch, delayMs = defaultDelayMs) {
    let entry = entries.get(key);
    if (!entry) {
      entry = { pending: null, waiters: [], timer: null, inFlight: false };
      entries.set(key, entry);
    }
    entry.pending = entry.pending ? { ...entry.pending, ...patch } : { ...patch };
    return new Promise((resolve, reject) => {
      entry.waiters.push({ resolve, reject });
      if (!entry.inFlight) {
        scheduleFlush(key, entry, delayMs);
      }
    });
  };
}

/**
 * Group non-reference items into Evolution Tracks (connected components of `evolved_from`)
 * and isolate standalone `sketch` items into Scattered Sketches.
 */
export function mediaPair(item, variant = "main") {
  if (!item) return { primary: "", fallback: "" };
  if (variant === "thumb") {
    const fallback = item.thumbUrl || item.mediaUrl || "";
    const primary = item.thumbCdnUrl || item.mediaCdnUrl || fallback;
    return { primary, fallback };
  }
  const fallback = item.mediaUrl || "";
  const primary = item.mediaCdnUrl || fallback;
  return { primary, fallback };
}

export function buildProjectGraph(items, relations) {
  const byId = new Map(items.map((it) => [it.id, it]));
  const evoEdges = relations.filter(
    (r) => r.relationType === "evolved_from" && byId.has(r.sourceItemId) && byId.has(r.targetItemId),
  );
  const refEdges = relations.filter(
    (r) => r.relationType === "inspired_by" && byId.has(r.sourceItemId) && byId.has(r.targetItemId),
  );

  // Undirected adjacency for connected components of evolved_from
  const undir = new Map();
  const parentsOf = new Map();
  const childrenOf = new Map();
  const refsOf = new Map();
  const usedByOf = new Map();

  for (const it of items) {
    undir.set(it.id, new Set());
    parentsOf.set(it.id, []);
    childrenOf.set(it.id, []);
    refsOf.set(it.id, []);
    usedByOf.set(it.id, []);
  }

  for (const e of evoEdges) {
    undir.get(e.sourceItemId).add(e.targetItemId);
    undir.get(e.targetItemId).add(e.sourceItemId);
    parentsOf.get(e.targetItemId).push(e);
    childrenOf.get(e.sourceItemId).push(e);
  }

  for (const r of refEdges) {
    refsOf.get(r.targetItemId).push(r);
    usedByOf.get(r.sourceItemId).push(r);
  }

  const references = items.filter((it) => it.stage === "reference");
  const workItems = items.filter((it) => it.stage !== "reference");

  const visited = new Set();
  const tracks = [];
  const scatteredSketches = [];

  for (const it of workItems) {
    if (visited.has(it.id)) continue;
    const comp = [];
    const queue = [it.id];
    visited.add(it.id);
    while (queue.length > 0) {
      const cur = queue.shift();
      const item = byId.get(cur);
      if (item && item.stage !== "reference") comp.push(item);
      for (const nxt of undir.get(cur) || []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }

    // Standalone sketch with no evolution lineage goes to Scattered Sketches zone
    if (comp.length === 1 && comp[0].stage === "sketch") {
      scatteredSketches.push(comp[0]);
      continue;
    }

    // Topological sort inside component (parents -> children, tie-break by stage rank & createdAt)
    const compIds = new Set(comp.map((x) => x.id));
    const inDeg = new Map(comp.map((x) => [x.id, 0]));
    for (const e of evoEdges) {
      if (compIds.has(e.sourceItemId) && compIds.has(e.targetItemId)) {
        inDeg.set(e.targetItemId, (inDeg.get(e.targetItemId) || 0) + 1);
      }
    }
    const ready = comp.filter((x) => (inDeg.get(x.id) || 0) === 0);
    const sortByStageTime = (a, b) =>
      (STAGE_META[a.stage]?.rank ?? 0) - (STAGE_META[b.stage]?.rank ?? 0) || a.createdAt - b.createdAt;
    ready.sort(sortByStageTime);

    const ordered = [];
    while (ready.length > 0) {
      const cur = ready.shift();
      ordered.push(cur);
      for (const e of childrenOf.get(cur.id) || []) {
        if (!compIds.has(e.targetItemId)) continue;
        const nextDeg = (inDeg.get(e.targetItemId) || 1) - 1;
        inDeg.set(e.targetItemId, nextDeg);
        if (nextDeg === 0) {
          ready.push(byId.get(e.targetItemId));
          ready.sort(sortByStageTime);
        }
      }
    }
    for (const x of comp) {
      if (!ordered.includes(x)) ordered.push(x);
    }

    // Pick cover: explicit isTrackCover first, else highest stage rank, then newest
    const cover =
      ordered.find((x) => x.isTrackCover) ||
      [...ordered].sort(
        (a, b) =>
          (STAGE_META[b.stage]?.rank ?? 0) - (STAGE_META[a.stage]?.rank ?? 0) ||
          b.createdAt - a.createdAt,
      )[0];

    const refIds = new Set();
    for (const x of ordered) {
      for (const r of refsOf.get(x.id) || []) refIds.add(r.sourceItemId);
    }

    tracks.push({
      id: cover.id,
      items: ordered,
      cover,
      refCount: refIds.size,
      maxRating: Math.max(...ordered.map((x) => x.rating || 0)),
      hasStarred: ordered.some((x) => x.isStarred),
      sortOrder: cover.sortOrder,
      latestAt: Math.max(...ordered.map((x) => x.createdAt)),
      maxStageRank: Math.max(...ordered.map((x) => STAGE_META[x.stage]?.rank ?? 0)),
    });
  }

  return {
    byId,
    tracks,
    scatteredSketches,
    references,
    parentsOf,
    childrenOf,
    refsOf,
    usedByOf,
  };
}
