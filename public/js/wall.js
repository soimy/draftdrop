import { api } from "./api.js";
import { getItemComments, state } from "./state.js";
import {
  $,
  buildProjectGraph,
  copyText,
  escapeHtml,
  mediaPair,
  RELATION_TAG_PRESETS,
  runButtonAction,
  showToast,
  STAGE_META,
} from "./utils.js";

let handlers = {
  navigate: () => {},
  openLightboxWithList: () => {},
  reloadProject: async () => {},
};

export function configureWallHandlers(h) {
  handlers = { ...handlers, ...h };
}

function matchesSearchAndFilters(item, graph) {
  if (!state.showHidden && item.isHidden) return false;
  if (state.starredOnly && !item.isStarred) return false;
  if (state.minRating > 0 && (item.rating || 0) < state.minRating) return false;

  const q = state.query.trim().toLowerCase();
  if (!q) return true;
  const cmts = getItemComments(item.id)
    .map((c) => `${c.author} ${c.text}`)
    .join(" ");
  const refTags = (graph.refsOf.get(item.id) || [])
    .flatMap((r) => r.relationTags || [])
    .join(" ");
  const hay = [
    item.title,
    item.description,
    STAGE_META[item.stage]?.label || item.stage,
    ...(item.tags || []),
    refTags,
    cmts,
  ]
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

function sortItems(list) {
  const arr = [...list];
  if (state.sort === "rating") {
    arr.sort((a, b) => (b.rating || 0) - (a.rating || 0) || a.sortOrder - b.sortOrder);
  } else if (state.sort === "newest") {
    arr.sort((a, b) => b.createdAt - a.createdAt);
  } else if (state.sort === "stage") {
    arr.sort(
      (a, b) =>
        (STAGE_META[b.stage]?.rank ?? 0) - (STAGE_META[a.stage]?.rank ?? 0) ||
        a.sortOrder - b.sortOrder,
    );
  } else if (state.sort === "starred") {
    arr.sort((a, b) => Number(b.isStarred) - Number(a.isStarred) || (b.rating || 0) - (a.rating || 0));
  } else {
    arr.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  }
  return arr;
}

function sortTracks(tracks) {
  const arr = [...tracks];
  if (state.sort === "rating") {
    arr.sort((a, b) => b.maxRating - a.maxRating || a.sortOrder - b.sortOrder);
  } else if (state.sort === "newest") {
    arr.sort((a, b) => b.latestAt - a.latestAt);
  } else if (state.sort === "stage") {
    arr.sort((a, b) => b.maxStageRank - a.maxStageRank || a.sortOrder - b.sortOrder);
  } else if (state.sort === "starred") {
    arr.sort((a, b) => Number(b.hasStarred) - Number(a.hasStarred) || b.maxRating - a.maxRating);
  } else {
    arr.sort((a, b) => a.sortOrder - b.sortOrder);
  }
  return arr;
}

function renderStarsControl(item, interactive) {
  const wrap = document.createElement("div");
  wrap.className = "star-rating";
  wrap.title = interactive ? "点击打分（再点同星清零）" : `评分 ${item.rating || 0}/5`;
  for (let n = 1; n <= 5; n++) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "star-btn" + ((item.rating || 0) >= n ? " on" : "");
    b.textContent = "★";
    b.disabled = !interactive;
    if (interactive) {
      b.addEventListener("click", async (e) => {
        e.stopPropagation();
        const prev = item.rating;
        const next = item.rating === n ? 0 : n;
        item.rating = next;
        renderWall();
        try {
          await api.patchItemQueued(state.project.slug, item.id, { rating: next });
          if (item.rating === next) showToast(next ? `已打分 ${next}★` : "已清除评分");
        } catch (err) {
          if (item.rating === next) {
            item.rating = prev;
            renderWall();
            showToast(err.message || "评分保存失败，请重试");
          }
        }
      });
    }
    wrap.appendChild(b);
  }
  return wrap;
}

function bindCardDragSort(card, item, orderedList) {
  if (!state.role.canManage || state.sort !== "custom" || state.batchMode) return;
  card.draggable = true;
  card.addEventListener("dragstart", (e) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/x-draftdrop-item", item.id);
  });
  card.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes("text/x-draftdrop-item")) return;
    e.preventDefault();
    card.classList.add("drag-over");
  });
  card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
  card.addEventListener("drop", async (e) => {
    card.classList.remove("drag-over");
    const draggedId = e.dataTransfer.getData("text/x-draftdrop-item");
    if (!draggedId || draggedId === item.id) return;
    e.preventDefault();

    const targetIdx = orderedList.findIndex((x) => x.id === item.id);
    if (targetIdx < 0) return;
    const prevItem = orderedList[targetIdx - 1];
    const nextOrder = prevItem
      ? (prevItem.sortOrder + item.sortOrder) / 2
      : item.sortOrder - 1000;

    const dragged = state.items.find((x) => x.id === draggedId);
    const prevOrder = dragged?.sortOrder;
    if (dragged) dragged.sortOrder = nextOrder;
    renderWall();
    try {
      await api.patchItemQueued(state.project.slug, draggedId, { sortOrder: nextOrder }, 120);
      showToast("已更新自定义排序");
    } catch (err) {
      if (dragged && prevOrder !== undefined) dragged.sortOrder = prevOrder;
      renderWall();
      showToast(err.message || "排序保存失败，请重试");
    }
  });
}

const MAX_IMAGE_AUTO_RETRIES = 2;
const SLOW_HINT_DELAY_MS = 8000;

let trackStripObserver = null;

function withRetryParam(url, token) {
  if (!token) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}_r=${encodeURIComponent(String(token))}`;
}

function hydrateTrackStrip(strip) {
  if (!strip || strip.dataset.hydrated === "1") return;
  strip.dataset.hydrated = "1";
  strip.querySelectorAll("img[data-src]").forEach((img) => {
    const src = img.dataset.src;
    const fallback = img.dataset.fallback || "";
    if (!src || img.getAttribute("src")) return;
    img.addEventListener("load", () => img.classList.add("is-ready"), { once: true });
    if (fallback && fallback !== src) {
      img.addEventListener(
        "error",
        () => {
          if (img.dataset.fellBack === "1") return;
          img.dataset.fellBack = "1";
          img.src = fallback;
        },
        { once: true },
      );
    }
    img.src = src;
    if (img.complete && img.naturalWidth > 0) img.classList.add("is-ready");
  });
}

function observeTrackStrip(strip) {
  if (typeof IntersectionObserver !== "function") {
    hydrateTrackStrip(strip);
    return;
  }
  if (!trackStripObserver) {
    trackStripObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          trackStripObserver.unobserve(entry.target);
          hydrateTrackStrip(entry.target);
        }
      },
      { rootMargin: "120px 0px" },
    );
  }
  trackStripObserver.observe(strip);
}

function attachResilientCardImage(media, img, baseUrl, opts = {}) {
  const { priority = false, lazy = true, onReady = null, fallbackUrl = baseUrl } = opts;
  const hasFallback = Boolean(fallbackUrl && fallbackUrl !== baseUrl);
  let retryCount = 0;
  let retryTimer = null;
  let slowTimer = null;
  let slowHintEl = null;
  let errorBtn = null;

  const clearTimers = () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (slowTimer) {
      clearTimeout(slowTimer);
      slowTimer = null;
    }
  };

  const removeStatusUi = () => {
    if (slowHintEl) {
      slowHintEl.remove();
      slowHintEl = null;
    }
    if (errorBtn) {
      errorBtn.remove();
      errorBtn = null;
    }
  };

  const scheduleSlowHint = () => {
    if (slowTimer) clearTimeout(slowTimer);
    slowTimer = setTimeout(() => {
      if (!img.isConnected || media.classList.contains("is-loaded") || media.classList.contains("is-error")) {
        return;
      }
      if (!slowHintEl) {
        slowHintEl = document.createElement("span");
        slowHintEl.className = "card-media-status";
        slowHintEl.textContent = "弱网加载中…";
        media.appendChild(slowHintEl);
      }
    }, SLOW_HINT_DELAY_MS);
  };

  const startLoad = (url = baseUrl, cacheBustToken = "") => {
    clearTimers();
    removeStatusUi();
    media.classList.remove("is-loaded", "is-error");
    media.classList.add("is-loading");
    media.setAttribute("aria-busy", "true");
    img.src = withRetryParam(url, cacheBustToken);
    if (img.complete && img.naturalWidth > 0) {
      markLoaded();
      return;
    }
    scheduleSlowHint();
  };

  const markLoaded = () => {
    clearTimers();
    removeStatusUi();
    media.classList.remove("is-loading", "is-error");
    media.classList.add("is-loaded");
    media.removeAttribute("aria-busy");
    if (onReady) onReady();
  };

  const showError = () => {
    clearTimers();
    if (slowHintEl) {
      slowHintEl.remove();
      slowHintEl = null;
    }
    media.classList.remove("is-loading", "is-loaded");
    media.classList.add("is-error");
    media.removeAttribute("aria-busy");
    if (!errorBtn) {
      errorBtn = document.createElement("button");
      errorBtn.type = "button";
      errorBtn.className = "card-media-error";
      errorBtn.innerHTML = `<span>加载失败 · 点击重试</span><span class="card-media-error-sub">网络超时或连接中断</span>`;
      errorBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        retryCount = 0;
        startLoad(baseUrl, `m${Date.now()}`);
      });
      media.appendChild(errorBtn);
    }
  };

  img.alt = opts.alt || "";
  img.decoding = "async";
  if (priority) {
    img.fetchPriority = "high";
  } else if (lazy) {
    img.loading = "lazy";
  }

  img.addEventListener("load", () => {
    if (!img.isConnected) return;
    markLoaded();
  });

  img.addEventListener("error", () => {
    clearTimers();
    if (!img.isConnected) return;
    if (retryCount < MAX_IMAGE_AUTO_RETRIES) {
      retryCount += 1;
      const delayMs = retryCount === 1 ? 1200 : 3000;
      const targetUrl = hasFallback ? fallbackUrl : baseUrl;
      const bust = retryCount === 1 && hasFallback ? "" : `${retryCount}-${Date.now()}`;
      retryTimer = setTimeout(() => {
        if (!img.isConnected) return;
        startLoad(targetUrl, bust);
      }, delayMs);
      return;
    }
    showError();
  });

  media.appendChild(img);
  startLoad(baseUrl, "");
}

function buildItemCard(item, opts) {
  const { graph, openList, track = null, extraBadge = "", cardIndex = 99 } = opts;
  const canManage = state.role.canManage;
  const comments = getItemComments(item.id);
  const refs = graph.refsOf.get(item.id) || [];
  const usedBy = graph.usedByOf.get(item.id) || [];
  const selected = state.selectedIds.has(item.id);
  const mainPair = mediaPair(item, "thumb");
  const mainSrc = mainPair.primary;
  let activeStripImgs = [];

  const card = document.createElement("article");
  card.className =
    "card" +
    (item.isHidden ? " is-hidden-item" : "") +
    (selected ? " is-selected" : "");

  const media = document.createElement("div");
  media.className = "card-media is-loading" + (item.darkPlate ? " dark-plate" : "");
  media.addEventListener("click", () => {
    if (state.batchMode) {
      toggleSelect(item.id);
      return;
    }
    const idx = openList.findIndex((x) => x.id === item.id);
    handlers.openLightboxWithList(openList, Math.max(0, idx));
  });

  const img = document.createElement("img");
  attachResilientCardImage(media, img, mainSrc, {
    fallbackUrl: mainPair.fallback,
    alt: item.title,
    priority: cardIndex === 0,
    lazy: cardIndex >= 2,
    onReady: () => {
      const resolvedSrc = img.currentSrc || mainSrc;
      for (const sImg of activeStripImgs) {
        if (!sImg.isConnected || sImg.getAttribute("src")) continue;
        sImg.addEventListener("load", () => sImg.classList.add("is-ready"), { once: true });
        sImg.src = resolvedSrc;
        if (sImg.complete && sImg.naturalWidth > 0) sImg.classList.add("is-ready");
      }
    },
  });

  const overlay = document.createElement("div");
  overlay.className = "card-overlay-top";

  const leftTags = document.createElement("div");
  leftTags.className = "card-tag-group";
  const stageInfo = STAGE_META[item.stage] || { short: item.stage };
  leftTags.innerHTML = `<span class="stage-tag stage-${escapeHtml(item.stage)}">${escapeHtml(stageInfo.short)}</span>`;
  if (track && track.items.length > 1) {
    leftTags.innerHTML += `<span class="track-count-tag">${track.items.length} 版演进</span>`;
  }
  if (item.isHidden) {
    leftTags.innerHTML += `<span class="track-count-tag">已隐藏</span>`;
  }
  if (extraBadge) {
    leftTags.innerHTML += `<span class="track-count-tag">${escapeHtml(extraBadge)}</span>`;
  }

  const actions = document.createElement("div");
  actions.className = "card-actions";

  if (state.batchMode && canManage) {
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.className = "card-select-check";
    chk.checked = selected;
    chk.addEventListener("click", (e) => e.stopPropagation());
    chk.addEventListener("change", () => toggleSelect(item.id));
    actions.appendChild(chk);
  } else if (canManage) {
    const starBtn = document.createElement("button");
    starBtn.type = "button";
    starBtn.className = "card-action-btn" + (item.isStarred ? " starred pinned-visible" : "");
    starBtn.title = item.isStarred ? "取消精选" : "标记精选";
    starBtn.textContent = item.isStarred ? "★" : "☆";
    starBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const next = !item.isStarred;
      item.isStarred = next;
      renderWall();
      try {
        await api.patchItemQueued(state.project.slug, item.id, { isStarred: next });
        if (item.isStarred === next) showToast(next ? "已加入精选 ★" : "已取消精选");
      } catch (err) {
        if (item.isStarred === next) {
          item.isStarred = !next;
          renderWall();
          showToast(err.message || "操作失败，请重试");
        }
      }
    });

    const hideBtn = document.createElement("button");
    hideBtn.type = "button";
    hideBtn.className = "card-action-btn" + (item.isHidden ? " pinned-visible" : "");
    hideBtn.title = item.isHidden ? "恢复对访客显示" : "隐藏（访客不可见）";
    hideBtn.textContent = item.isHidden ? "👁" : "⊘";
    hideBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const next = !item.isHidden;
      item.isHidden = next;
      renderWall();
      try {
        await api.patchItemQueued(state.project.slug, item.id, { isHidden: next });
        if (item.isHidden === next) showToast(next ? "已隐藏（访客不可见）" : "已恢复公开展示");
      } catch (err) {
        if (item.isHidden === next) {
          item.isHidden = !next;
          renderWall();
          showToast(err.message || "操作失败，请重试");
        }
      }
    });

    const linkBtn = document.createElement("button");
    linkBtn.type = "button";
    linkBtn.className = "card-action-btn";
    linkBtn.title = "关联演进父稿或参考点子";
    linkBtn.textContent = "🔗";
    linkBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openRelationDialog(item);
    });

    actions.append(starBtn, linkBtn, hideBtn);
  } else if (item.isStarred) {
    const badge = document.createElement("span");
    badge.className = "card-action-btn starred pinned-visible";
    badge.textContent = "★";
    badge.title = "作者精选";
    actions.appendChild(badge);
  }

  overlay.append(leftTags, actions);
  media.appendChild(overlay);

  const body = document.createElement("div");
  body.className = "card-body";
  body.style.cursor = "pointer";
  body.addEventListener("click", () => {
    if (state.batchMode) {
      toggleSelect(item.id);
      return;
    }
    const idx = openList.findIndex((x) => x.id === item.id);
    handlers.openLightboxWithList(openList, Math.max(0, idx));
  });

  const head = document.createElement("div");
  head.className = "card-head";
  head.innerHTML = `<h3 class="card-title">${escapeHtml(item.title)}</h3><span class="card-dim">${item.w && item.h ? `${item.w}×${item.h}` : ""}</span>`;
  body.appendChild(head);

  if (item.description) {
    const desc = document.createElement("p");
    desc.className = "card-desc";
    desc.textContent = item.description;
    body.appendChild(desc);
  }

  const metaRow = document.createElement("div");
  metaRow.className = "card-meta-row";

  const kwWrap = document.createElement("div");
  kwWrap.className = "kw-list";
  for (const t of (item.tags || []).slice(0, 4)) {
    const span = document.createElement("span");
    span.className = "kw";
    span.textContent = t;
    kwWrap.appendChild(span);
  }
  if (refs.length) {
    const rc = document.createElement("span");
    rc.className = "badge-chip ref-chip";
    rc.textContent = `💡 ${refs.length} 参考`;
    kwWrap.appendChild(rc);
  }
  if (usedBy.length) {
    const uc = document.createElement("span");
    uc.className = "badge-chip ref-chip";
    uc.textContent = `被 ${usedBy.length} 方案借鉴`;
    kwWrap.appendChild(uc);
  }
  if (comments.length) {
    const cc = document.createElement("span");
    cc.className = "badge-chip";
    cc.textContent = `💬 ${comments.length}`;
    kwWrap.appendChild(cc);
  }

  metaRow.appendChild(kwWrap);
  if (canManage || item.rating > 0) {
    metaRow.appendChild(renderStarsControl(item, canManage));
  }

  body.appendChild(metaRow);
  card.append(media, body);

  // Mini Evolution Strip at bottom of Track card
  if (track && track.items.length > 1) {
    const strip = document.createElement("div");
    strip.className = "track-strip";
    track.items.forEach((node, i) => {
      if (i > 0) {
        const arr = document.createElement("span");
        arr.className = "track-arrow";
        arr.textContent = "→";
        strip.appendChild(arr);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = node.id === item.id;
      const nodePair = mediaPair(node, "thumb");
      const nodeSrc = nodePair.primary;
      btn.className = "track-node" + (isActive ? " active" : "");
      btn.title = `${STAGE_META[node.stage]?.label || node.stage}：${node.title}`;
      const thumbImg = document.createElement("img");
      thumbImg.alt = "";
      thumbImg.decoding = "async";
      if (isActive || nodeSrc === mainSrc) {
        // Reuse the main card image after it finishes loading to avoid duplicate concurrent fetches.
        if (media.classList.contains("is-loaded")) {
          thumbImg.src = img.currentSrc || nodeSrc;
          thumbImg.classList.add("is-ready");
        } else {
          activeStripImgs.push(thumbImg);
        }
      } else {
        thumbImg.loading = "lazy";
        thumbImg.fetchPriority = "low";
        thumbImg.dataset.src = nodeSrc;
        if (nodePair.fallback && nodePair.fallback !== nodeSrc) {
          thumbImg.dataset.fallback = nodePair.fallback;
        }
      }
      const label = document.createElement("span");
      label.textContent = STAGE_META[node.stage]?.short || node.stage;
      btn.append(thumbImg, label);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.trackPreviewId[track.id] = node.id;
        renderWall();
      });
      strip.appendChild(btn);
    });
    card.addEventListener("pointerenter", () => hydrateTrackStrip(strip), { once: true });
    card.addEventListener("focusin", () => hydrateTrackStrip(strip), { once: true });
    card.appendChild(strip);
    observeTrackStrip(strip);
  }

  return card;
}

function toggleSelect(itemId) {
  if (state.selectedIds.has(itemId)) state.selectedIds.delete(itemId);
  else state.selectedIds.add(itemId);
  updateBatchBar();
  renderWall();
}

export function updateBatchBar() {
  const bar = $("batchBar");
  const show = state.batchMode && state.role.canManage;
  bar.hidden = !show;
  $("batchCountText").textContent = `已选 ${state.selectedIds.size} 项`;
}

export function renderSectionNav(graph) {
  const nav = $("sectionNav");
  const slug = state.project.slug;
  const allSketches = state.items.filter((i) => i.stage === "sketch" && (state.showHidden || !i.isHidden));
  const tabs = [
    { id: "main", label: "主墙（演进 + 草稿区）", path: `/p/${slug}`, count: graph.tracks.length },
    { id: "tracks", label: "🧬 方案演进", path: `/p/${slug}/tracks`, count: graph.tracks.length },
    { id: "sketches", label: "✎ 草稿区", path: `/p/${slug}/sketches`, count: allSketches.length },
    { id: "references", label: "💡 参考点子库", path: `/p/${slug}/references`, count: graph.references.length },
    { id: "stages", label: "📊 阶段看板", path: `/p/${slug}/stages`, count: state.items.filter((i) => i.stage !== "reference" && (state.showHidden || !i.isHidden)).length },
  ];

  nav.innerHTML = "";
  for (const t of tabs) {
    const a = document.createElement("a");
    a.href = t.path;
    a.className = "pill" + (state.route.section === t.id ? " active" : "");
    a.innerHTML = `${t.label} <span class="count">${t.count}</span>`;
    a.addEventListener("click", (e) => {
      e.preventDefault();
      handlers.navigate(t.path);
    });
    nav.appendChild(a);
  }
}

export function renderWall() {
  if (!state.project) return;
  const visiblePool = state.items.filter((i) => state.showHidden || !i.isHidden);
  const graph = buildProjectGraph(visiblePool, state.relations);
  renderSectionNav(graph);

  const container = $("wallContent");
  container.innerHTML = "";

  const hiddenCount = state.items.filter((i) => i.isHidden).length;
  const showHiddenBtn = $("showHiddenBtn");
  if (state.role.canManage) {
    showHiddenBtn.hidden = false;
    showHiddenBtn.classList.toggle("active", state.showHidden);
    showHiddenBtn.textContent = `👁 隐藏稿 (${hiddenCount})`;
  }

  const section = state.route.section;

  if (section === "main" || section === "tracks") {
    const filteredTracks = sortTracks(
      graph.tracks.filter((tr) => tr.items.some((it) => matchesSearchAndFilters(it, graph))),
    );
    const trackCovers = filteredTracks.map((tr) => {
      const preferred = tr.items.find((x) => x.id === state.trackPreviewId[tr.id]);
      return preferred || tr.cover;
    });

    const trackZone = document.createElement("section");
    trackZone.className = "zone-block";

    const trackGrid = document.createElement("div");
    trackGrid.className = "grid" + (state.wallGray ? " is-grayscale" : "");
    trackGrid.style.setProperty("--cols", state.cols);

    if (!filteredTracks.length) {
      trackGrid.innerHTML = `<div class="empty-state">暂无深化方案演进卡片。${state.role.canUpload ? "拖拽图片上传初稿/完稿，或在草稿上点击 🔗 建立演进关系。" : ""}</div>`;
    } else {
      filteredTracks.forEach((tr, i) => {
        const displayItem = trackCovers[i];
        const card = buildItemCard(displayItem, {
          graph,
          openList: tr.items,
          track: tr,
          cardIndex: i,
        });
        bindCardDragSort(card, displayItem, trackCovers);
        trackGrid.appendChild(card);
      });
    }
    trackZone.appendChild(trackGrid);
    container.appendChild(trackZone);

    // Collapsible Scattered Sketches Zone below main wall (Plan Option B!)
    const scattered = sortItems(
      graph.scatteredSketches.filter((it) => matchesSearchAndFilters(it, graph)),
    );

    if (section === "main" && (scattered.length > 0 || graph.scatteredSketches.length > 0)) {
      const skZone = document.createElement("section");
      skZone.className = "zone-block";
      skZone.style.marginTop = "28px";

      const head = document.createElement("div");
      head.className = "zone-header";
      head.innerHTML = `
        <div class="zone-title-wrap">
          <button id="toggleScatteredBtn" type="button" class="icon-btn sm">${state.sketchesCollapsed ? "▸ 展开" : "▾ 收起"}</button>
          <h2 class="zone-title">✎ 发散草稿区（${scattered.length}）</h2>
          <span class="zone-sub">尚未深化为初稿的独立探索草图</span>
        </div>
        <div class="controls">
          <button id="openSketchesZoneBtn" type="button" class="icon-btn sm">独立草稿板块打开</button>
          <button id="copySketchesLinkBtn" type="button" class="icon-btn sm">复制草稿区直链</button>
        </div>
      `;
      skZone.appendChild(head);

      if (!state.sketchesCollapsed) {
        const skGrid = document.createElement("div");
        skGrid.className = "grid" + (state.wallGray ? " is-grayscale" : "");
        skGrid.style.setProperty("--cols", state.cols);
        scattered.forEach((it, i) => {
          const card = buildItemCard(it, {
            graph,
            openList: scattered,
            cardIndex: filteredTracks.length + i,
          });
          bindCardDragSort(card, it, scattered);
          skGrid.appendChild(card);
        });
        skZone.appendChild(skGrid);
      }

      container.appendChild(skZone);

      $("toggleScatteredBtn").addEventListener("click", () => {
        state.sketchesCollapsed = !state.sketchesCollapsed;
        renderWall();
      });
      $("openSketchesZoneBtn").addEventListener("click", () => {
        handlers.navigate(`/p/${state.project.slug}/sketches`);
      });
      $("copySketchesLinkBtn").addEventListener("click", () => {
        const url = `${location.origin}/p/${state.project.slug}/sketches`;
        const text =
          state.role.canManage && state.project.pinRequired
            ? `${state.project.title} · 发散草稿区\n链接：${url}\nPIN：${state.project.pinCode}`
            : url;
        copyText(text, "已复制草稿区独立链接");
      });
    }

    $("statusCount").textContent =
      `方案演进 ${filteredTracks.length} 组` +
      (section === "main" ? ` · 发散草稿 ${scattered.length} 张` : "") +
      ` · 参考点子 ${graph.references.length} 张`;
    return;
  }

  if (section === "sketches") {
    const sketches = sortItems(
      visiblePool.filter((i) => i.stage === "sketch" && matchesSearchAndFilters(i, graph)),
    );
    const grid = document.createElement("div");
    grid.className = "grid" + (state.wallGray ? " is-grayscale" : "");
    grid.style.setProperty("--cols", state.cols);
    if (!sketches.length) {
      grid.innerHTML = `<div class="empty-state">草稿区暂无匹配稿件。</div>`;
    } else {
      sketches.forEach((it, i) => {
        const evolvedCount = (graph.childrenOf.get(it.id) || []).length;
        const card = buildItemCard(it, {
          graph,
          openList: sketches,
          extraBadge: evolvedCount ? `已深化 ${evolvedCount} 版` : "",
          cardIndex: i,
        });
        bindCardDragSort(card, it, sketches);
        grid.appendChild(card);
      });
    }
    container.appendChild(grid);
    $("statusCount").textContent = `草稿区独立视图 · 共 ${sketches.length} 张草稿`;
    return;
  }

  if (section === "references") {
    const refs = sortItems(
      graph.references.filter((i) => matchesSearchAndFilters(i, graph)),
    );
    const grid = document.createElement("div");
    grid.className = "grid" + (state.wallGray ? " is-grayscale" : "");
    grid.style.setProperty("--cols", state.cols);
    if (!refs.length) {
      grid.innerHTML = `<div class="empty-state">参考灵感库暂无素材。</div>`;
    } else {
      refs.forEach((it, i) => {
        const card = buildItemCard(it, { graph, openList: refs, cardIndex: i });
        bindCardDragSort(card, it, refs);
        grid.appendChild(card);
      });
    }
    container.appendChild(grid);
    $("statusCount").textContent = `参考点子库 · 共 ${refs.length} 张参考图`;
    return;
  }

  if (section === "stages") {
    const stageOrder = ["sketch", "draft", "revision", "final"];
    const board = document.createElement("div");
    board.className = "pipeline-board" + (state.wallGray ? " is-grayscale" : "");
    const allFiltered = sortItems(
      visiblePool.filter((i) => i.stage !== "reference" && matchesSearchAndFilters(i, graph)),
    );

    for (const stg of stageOrder) {
      const col = document.createElement("section");
      col.className = "pipeline-col";
      const colItems = allFiltered.filter((i) => i.stage === stg);
      col.innerHTML = `<div class="pipeline-col-head"><span>${STAGE_META[stg].label}</span><span class="field-hint">${colItems.length}</span></div>`;

      if (state.role.canManage) {
        col.addEventListener("dragover", (e) => {
          if (!e.dataTransfer.types.includes("text/x-draftdrop-stage")) return;
          e.preventDefault();
          col.classList.add("drag-over");
        });
        col.addEventListener("dragleave", () => col.classList.remove("drag-over"));
        col.addEventListener("drop", async (e) => {
          col.classList.remove("drag-over");
          const itemId = e.dataTransfer.getData("text/x-draftdrop-stage");
          const item = state.items.find((x) => x.id === itemId);
          if (!item || item.stage === stg) return;
          const prevStage = item.stage;
          item.stage = stg;
          renderWall();
          try {
            await api.patchItemQueued(state.project.slug, item.id, { stage: stg }, 120);
            showToast(`已移至「${STAGE_META[stg].label}」`);
          } catch (err) {
            item.stage = prevStage;
            renderWall();
            showToast(err.message || "阶段更新失败，请重试");
          }
        });
      }

      for (const it of colItems) {
        const card = buildItemCard(it, { graph, openList: allFiltered });
        if (state.role.canManage) {
          card.draggable = true;
          card.addEventListener("dragstart", (e) => {
            e.dataTransfer.setData("text/x-draftdrop-stage", it.id);
          });
        }
        col.appendChild(card);
      }
      board.appendChild(col);
    }
    container.appendChild(board);
    $("statusCount").textContent = `阶段看板 · 共 ${allFiltered.length} 件设计稿${state.role.canManage ? "（可跨列拖拽改阶段）" : ""}`;
  }
}

export function openRelationDialog(targetItem, defaultType = "evolved_from", onDone = null) {
  const dialog = $("relationDialog");
  const form = $("relationForm");
  $("relationDialogTitle").textContent = `为「${targetItem.title}」添加关联`;

  const otherItems = state.items.filter((i) => i.id !== targetItem.id);
  const refs = otherItems.filter((i) => i.stage === "reference");
  const works = otherItems.filter((i) => i.stage !== "reference");

  form.innerHTML = `
    <div class="field">
      <label for="relTypeSel">关系类型</label>
      <select id="relTypeSel" class="select">
        <option value="evolved_from" ${defaultType === "evolved_from" ? "selected" : ""}>🧬 演进自（父稿件 → 当前稿件）</option>
        <option value="inspired_by" ${defaultType === "inspired_by" ? "selected" : ""}>💡 参考自（参考点子 → 当前稿件，可多对一）</option>
      </select>
    </div>

    <div class="field">
      <label for="relSourceSel">选择上游稿件 / 参考图</label>
      <select id="relSourceSel" class="select" required></select>
    </div>

    <div id="relTagsWrap" class="field">
      <label for="relTagsInput">相关性标签（逗号分隔，可点击下方快捷标签）</label>
      <input id="relTagsInput" class="input" type="text" placeholder="如：45°切角, 正负形, 造型骨架" />
      <div class="kw-list" style="margin-top:4px;">
        ${RELATION_TAG_PRESETS.map((t) => `<button type="button" class="pill" style="height:24px;font-size:11px;" data-preset-tag="${escapeHtml(t)}">+ ${escapeHtml(t)}</button>`).join("")}
      </div>
    </div>

    <div class="field">
      <label for="relNoteInput">简短说明（可选）</label>
      <input id="relNoteInput" class="input" type="text" maxlength="200" placeholder="说明借鉴点或演进改动…" />
    </div>

    <div id="relError" class="gate-status"></div>

    <div class="modal-foot" style="padding:0;border:0;">
      <button type="button" class="icon-btn" data-close-dialog>取消</button>
      <button type="submit" class="icon-btn primary">保存关联</button>
    </div>
  `;

  form.querySelectorAll("[data-close-dialog]").forEach((b) => b.addEventListener("click", () => dialog.close()));

  const typeSel = $("relTypeSel");
  const srcSel = $("relSourceSel");

  function syncOptions() {
    const isRef = typeSel.value === "inspired_by";
    const pool = isRef ? (refs.length ? refs : otherItems) : works;
    srcSel.innerHTML = pool.length
      ? pool
          .map(
            (i) =>
              `<option value="${escapeHtml(i.id)}">[${STAGE_META[i.stage]?.short || i.stage}] ${escapeHtml(i.title)}</option>`,
          )
          .join("")
      : `<option value="">暂无可选稿件</option>`;
  }
  typeSel.addEventListener("change", syncOptions);
  syncOptions();

  form.querySelectorAll("[data-preset-tag]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inp = $("relTagsInput");
      const cur = inp.value
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const tag = btn.dataset.presetTag;
      if (!cur.includes(tag)) cur.push(tag);
      inp.value = cur.join(", ");
    });
  });

  form.onsubmit = (e) => {
    e.preventDefault();
    const submitBtn = form.querySelector('[type="submit"]');
    const errEl = $("relError");
    errEl.textContent = "";
    const sourceItemId = srcSel.value;
    if (!sourceItemId) {
      errEl.textContent = "请先选择上游稿件";
      return;
    }
    const relationTags = $("relTagsInput")
      .value.split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);

    runButtonAction(
      submitBtn,
      async () => {
        try {
          const res = await api.createRelation(state.project.slug, {
            sourceItemId,
            targetItemId: targetItem.id,
            relationType: typeSel.value,
            relationTags,
            note: $("relNoteInput").value.trim(),
          });
          const idx = state.relations.findIndex((r) => r.id === res.relation.id);
          if (idx >= 0) state.relations[idx] = res.relation;
          else state.relations.push(res.relation);
          dialog.close();
          showToast("已建立关联关系");
          renderWall();
          if (onDone) onDone();
        } catch (err) {
          errEl.textContent = err.message;
        }
      },
      { busyText: "保存中…" },
    );
  };

  dialog.showModal();
}
