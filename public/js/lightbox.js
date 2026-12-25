import { api } from "./api.js";
import { getItemComments, saveLocalPrefs, state } from "./state.js";
import {
  $,
  bindImeSafeEnterSubmit,
  buildProjectGraph,
  clamp,
  COMMENT_TAGS,
  escapeHtml,
  formatTime,
  mediaPair,
  runButtonAction,
  showToast,
  STAGE_META,
} from "./utils.js";
import { openRelationDialog, renderWall } from "./wall.js";

let onDrawerRefresh = () => {};
let descSaveSeq = 0;
let lbLoadToken = 0;
let lbRetryTimer = null;
const LB_MAX_AUTO_RETRIES = 2;

function clearLbLoadTimers() {
  if (lbRetryTimer) {
    clearTimeout(lbRetryTimer);
    lbRetryTimer = null;
  }
}

function withRetryParam(url, token) {
  if (!token) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}_r=${encodeURIComponent(String(token))}`;
}

function loadLightboxMedia(item, manualBust = "") {
  const token = ++lbLoadToken;
  clearLbLoadTimers();

  const img = $("lbImg");
  const box = $("lbCanvasBox");
  const hint = $("lbLoadHint");
  const retryBtn = $("lbRetryBtn");

  img.alt = item.title;
  img.style.aspectRatio = item.w && item.h ? `${item.w} / ${item.h}` : "";
  hint.hidden = true;
  retryBtn.hidden = true;
  retryBtn.onclick = () => loadLightboxMedia(item, `m${Date.now()}`);

  const thumbPair = mediaPair(item, "thumb");
  const mainPair = mediaPair(item, "main");
  const hasSeparateThumb = Boolean(thumbPair.fallback && thumbPair.fallback !== mainPair.fallback);
  const hasMainFallback = Boolean(mainPair.fallback && mainPair.fallback !== mainPair.primary);
  let retryCount = 0;

  const startFullPreload = (targetUrl = mainPair.primary, bustToken = "") => {
    const loader = new Image();
    loader.decoding = "async";
    loader.onload = () => {
      if (token !== lbLoadToken) return;
      clearLbLoadTimers();
      img.src = loader.src;
      img.classList.remove("is-preview");
      box.classList.remove("is-loading");
      hint.hidden = true;
      retryBtn.hidden = true;
    };
    loader.onerror = () => {
      if (token !== lbLoadToken) return;
      clearLbLoadTimers();
      if (retryCount < LB_MAX_AUTO_RETRIES) {
        retryCount += 1;
        const delayMs = retryCount === 1 ? 1200 : 3000;
        const nextUrl = hasMainFallback ? mainPair.fallback : mainPair.primary;
        const nextBust = retryCount === 1 && hasMainFallback ? "" : `${retryCount}-${Date.now()}`;
        hint.textContent = `加载波动，重试中 (${retryCount}/${LB_MAX_AUTO_RETRIES})…`;
        hint.hidden = false;
        lbRetryTimer = setTimeout(() => {
          if (token !== lbLoadToken) return;
          startFullPreload(nextUrl, nextBust);
        }, delayMs);
        return;
      }
      hint.hidden = true;
      retryBtn.textContent = hasSeparateThumb ? "高清加载失败 · 点击重试" : "加载失败 · 点击重试";
      retryBtn.hidden = false;
    };
    loader.src = withRetryParam(targetUrl, bustToken);
  };

  if (hasSeparateThumb && !manualBust) {
    // Show cached/fast thumbnail immediately while HD streams in background.
    box.classList.remove("is-loading");
    img.classList.add("is-preview");
    img.src = thumbPair.primary;
    hint.textContent = "高清加载中…";
    hint.hidden = false;
    startFullPreload(mainPair.primary, "");
  } else if (hasSeparateThumb && manualBust) {
    // Keep preview visible during manual HD retry.
    box.classList.remove("is-loading");
    img.classList.add("is-preview");
    hint.textContent = "正在重试高清图…";
    hint.hidden = false;
    startFullPreload(mainPair.primary, manualBust);
  } else {
    box.classList.add("is-loading");
    img.classList.remove("is-preview");
    hint.textContent = "加载中…";
    hint.hidden = false;
    startFullPreload(mainPair.primary, manualBust);
  }
}

function currentItem() {
  return state.lbList[state.lbIndex] || null;
}

function canComment() {
  return Boolean(state.role.canUpload || state.project?.allowGuestComments);
}

function getPinnedNumberMap(comments) {
  const map = new Map();
  let idx = 1;
  for (const c of comments) {
    if (typeof c.x === "number" && typeof c.y === "number") map.set(c.id, idx++);
  }
  return map;
}

function applyTransform() {
  const wrap = $("lbImgWrap");
  wrap.style.transform = `translate3d(${state.panX}px, ${state.panY}px, 0) scale(${state.zoom})`;
  wrap.style.setProperty("--lb-zoom", String(state.zoom));
  wrap.classList.toggle("zoomed", state.zoom > 1.01 && !state.lbPinMode);
  $("zoomResetBtn").textContent = `${Math.round(state.zoom * 100)}%`;
}

function resetTransform() {
  state.zoom = 1;
  state.panX = 0;
  state.panY = 0;
  applyTransform();
}

function setZoom(next) {
  state.zoom = clamp(next, 0.5, 4.5);
  if (state.zoom <= 1.01) {
    state.panX = 0;
    state.panY = 0;
  }
  applyTransform();
}

function setStageBg(bg, manual = true) {
  if (manual) state.lbUserPickedBg = true;
  state.lbBg = bg;
  $("lbStage").dataset.bg = bg;
  document.querySelectorAll(".bg-opt").forEach((b) => b.classList.toggle("active", b.dataset.bg === bg));
}

function closePinComposer() {
  state.lbPendingPin = null;
  $("pinComposer").classList.remove("open");
  renderPins();
}

function setPinMode(enabled) {
  if (enabled && !canComment()) {
    showToast("该项目仅作者可添加定位点评");
    return;
  }
  state.lbPinMode = enabled;
  if (enabled) {
    state.lbCompareMode = null;
    if (!state.lbShowPins) state.lbShowPins = true;
  } else {
    closePinComposer();
  }
  syncLightboxControls();
  renderCompareStage();
}

function renderAuthorMeta(item) {
  const sec = $("lbAuthorMeta");
  if (!state.role.canManage) {
    sec.hidden = true;
    return;
  }
  sec.hidden = false;
  sec.innerHTML = `
    <div class="lb-sec-head">
      <h3 class="lb-sec-title">⚙ 作者管理</h3>
      <button id="lbDeleteItemBtn" type="button" class="lb-mini-btn" style="color:#fca5a5;">删除稿件</button>
    </div>
    <input id="lbTitleInput" class="lb-dark-input" type="text" value="${escapeHtml(item.title)}" placeholder="稿件标题" />
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
      <select id="lbStageSel" class="lb-dark-select">
        ${Object.entries(STAGE_META)
          .map(
            ([k, v]) =>
              `<option value="${k}" ${item.stage === k ? "selected" : ""}>${v.label}</option>`,
          )
          .join("")}
      </select>
      <select id="lbRatingSel" class="lb-dark-select">
        <option value="0" ${!item.rating ? "selected" : ""}>未打分</option>
        ${[5, 4, 3, 2, 1]
          .map((n) => `<option value="${n}" ${item.rating === n ? "selected" : ""}>${"★".repeat(n)} (${n}分)</option>`)
          .join("")}
      </select>
    </div>
    <input id="lbTagsInput" class="lb-dark-input" type="text" value="${escapeHtml((item.tags || []).join(", "))}" placeholder="标签（逗号分隔）" />
    <div style="display:flex;gap:6px;flex-wrap:wrap;">
      <button id="lbToggleHideBtn" type="button" class="lb-mini-btn">${item.isHidden ? "👁 取消隐藏" : "⊘ 隐藏（访客不可见）"}</button>
      <button id="lbCoverBtn" type="button" class="lb-mini-btn">${item.isTrackCover ? "✓ 已设方案封面" : "设为方案封面"}</button>
      <button id="lbDarkPlateBtn" type="button" class="lb-mini-btn">${item.darkPlate ? "深色底板 ✓" : "默认白底"}</button>
    </div>
  `;

  $("lbTitleInput").addEventListener("change", async (e) => {
    const title = e.target.value.trim();
    if (!title) return;
    const prev = item.title;
    item.title = title;
    $("lbTitle").textContent = title;
    try {
      await api.patchItemQueued(state.project.slug, item.id, { title }, 120);
      renderWall();
      showToast("标题已保存");
    } catch (err) {
      item.title = prev;
      $("lbTitle").textContent = prev;
      e.target.value = prev;
      showToast(err.message || "标题保存失败");
    }
  });

  $("lbStageSel").addEventListener("change", async (e) => {
    const prev = item.stage;
    const next = e.target.value;
    item.stage = next;
    try {
      await api.patchItemQueued(state.project.slug, item.id, { stage: next }, 120);
      renderWall();
      showLightboxItem(state.lbIndex);
      showToast(`阶段已改为「${STAGE_META[next]?.label}」`);
    } catch (err) {
      item.stage = prev;
      e.target.value = prev;
      showToast(err.message || "阶段更新失败");
    }
  });

  $("lbRatingSel").addEventListener("change", async (e) => {
    const prev = item.rating;
    const next = Number(e.target.value);
    item.rating = next;
    renderWall();
    try {
      await api.patchItemQueued(state.project.slug, item.id, { rating: next });
      showToast(next ? `已打分 ${next}★` : "已清除评分");
    } catch (err) {
      item.rating = prev;
      e.target.value = String(prev || 0);
      renderWall();
      showToast(err.message || "评分保存失败");
    }
  });

  $("lbTagsInput").addEventListener("change", async (e) => {
    const prev = item.tags;
    const tags = e.target.value
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    item.tags = tags;
    try {
      await api.patchItemQueued(state.project.slug, item.id, { tags }, 120);
      renderWall();
      showToast("标签已更新");
    } catch (err) {
      item.tags = prev;
      e.target.value = (prev || []).join(", ");
      showToast(err.message || "标签保存失败");
    }
  });

  const hideBtn = $("lbToggleHideBtn");
  hideBtn.addEventListener("click", async () => {
    const next = !item.isHidden;
    let ok = false;
    await runButtonAction(
      hideBtn,
      async () => {
        try {
          await api.updateItem(state.project.slug, item.id, { isHidden: next });
          item.isHidden = next;
          ok = true;
        } catch (err) {
          showToast(err.message || "操作失败，请重试");
        }
      },
      { busyText: "保存中…" },
    );
    if (ok) {
      renderWall();
      renderAuthorMeta(item);
      showToast(next ? "已隐藏（访客不可见）" : "已恢复公开");
    }
  });

  const coverBtn = $("lbCoverBtn");
  coverBtn.addEventListener("click", async () => {
    const next = !item.isTrackCover;
    let ok = false;
    await runButtonAction(
      coverBtn,
      async () => {
        try {
          await api.updateItem(state.project.slug, item.id, { isTrackCover: next });
          item.isTrackCover = next;
          ok = true;
        } catch (err) {
          showToast(err.message || "操作失败，请重试");
        }
      },
      { busyText: "保存中…" },
    );
    if (ok) {
      renderWall();
      renderAuthorMeta(item);
      showToast(next ? "已设为当前方案封面" : "已取消指定封面");
    }
  });

  const plateBtn = $("lbDarkPlateBtn");
  plateBtn.addEventListener("click", async () => {
    const next = !item.darkPlate;
    let ok = false;
    await runButtonAction(
      plateBtn,
      async () => {
        try {
          await api.updateItem(state.project.slug, item.id, { darkPlate: next });
          item.darkPlate = next;
          ok = true;
        } catch (err) {
          showToast(err.message || "操作失败，请重试");
        }
      },
      { busyText: "保存中…" },
    );
    if (ok) {
      renderWall();
      renderAuthorMeta(item);
    }
  });

  const delBtn = $("lbDeleteItemBtn");
  delBtn.addEventListener("click", () => {
    if (delBtn.classList.contains("is-busy")) return;
    if (!confirm(`确定删除稿件「${item.title}」吗？R2 图片将一并释放。`)) return;
    runButtonAction(
      delBtn,
      async () => {
        try {
          await api.deleteItem(state.project.slug, item.id);
          state.items = state.items.filter((x) => x.id !== item.id);
          state.relations = state.relations.filter(
            (r) => r.sourceItemId !== item.id && r.targetItemId !== item.id,
          );
          state.comments = state.comments.filter((c) => c.itemId !== item.id);
          state.lbList = state.lbList.filter((x) => x.id !== item.id);
          renderWall();
          onDrawerRefresh();
          if (!state.lbList.length) closeLightbox();
          else {
            renderFilmstrip();
            showLightboxItem(Math.min(state.lbIndex, state.lbList.length - 1));
          }
          showToast("稿件已删除");
        } catch (err) {
          showToast(err.message || "删除失败，请重试");
        }
      },
      { busyText: "删除中…" },
    );
  });
}

function renderEvolutionAndRefs(item) {
  const graph = buildProjectGraph(state.items, state.relations);
  const canManage = state.role.canManage;

  $("lbAddEvoBtn").hidden = !state.role.canUpload;
  $("lbAddRefBtn").hidden = !state.role.canUpload;

  // Evolution track containing this item
  const track = graph.tracks.find((tr) => tr.items.some((x) => x.id === item.id));
  const evoList = $("lbEvoList");
  const parents = graph.parentsOf.get(item.id) || [];

  if (!track || track.items.length <= 1) {
    evoList.innerHTML = `<div class="field-hint" style="font-size:11.5px;">暂无上下游演进关系</div>`;
  } else {
    evoList.innerHTML = "";
    for (const node of track.items) {
      const parentEdge = parents.find((e) => e.sourceItemId === node.id);
      const card = document.createElement("div");
      card.className = "rel-card" + (node.id === item.id ? " current" : "");
      const nodePair = mediaPair(node, "thumb");
      card.innerHTML = `
        <img src="${escapeHtml(nodePair.primary)}" alt="" />
        <div class="rel-card-info">
          <div class="rel-card-title">[${escapeHtml(STAGE_META[node.stage]?.short || node.stage)}] ${escapeHtml(node.title)}</div>
          ${parentEdge?.note ? `<div class="field-hint">${escapeHtml(parentEdge.note)}</div>` : ""}
        </div>
        ${
          node.id !== item.id
            ? `<button type="button" class="lb-mini-btn" data-cmp="${escapeHtml(node.id)}" title="与当前稿件对比">对比</button>`
            : ""
        }
        ${
          canManage && parentEdge
            ? `<button type="button" class="lb-mini-btn" data-unrel="${escapeHtml(parentEdge.id)}" title="移除演进关联">✕</button>`
            : ""
        }
      `;
      card.addEventListener("click", (e) => {
        const cmpBtn = e.target.closest("[data-cmp]");
        if (cmpBtn) {
          e.stopPropagation();
          state.lbCompareTargetId = cmpBtn.dataset.cmp;
          state.lbCompareMode = state.lbCompareMode || "side";
          syncLightboxControls();
          renderCompareStage();
          return;
        }
        const delBtn = e.target.closest("[data-unrel]");
        if (delBtn) {
          e.stopPropagation();
          removeRelation(delBtn.dataset.unrel, delBtn);
          return;
        }
        jumpToItemInLightbox(node.id);
      });
      evoList.appendChild(card);
    }
  }

  // References (inspired_by): for normal items show refs it's inspired by; for reference items show items inspired by it
  const refList = $("lbRefList");
  const isRefItem = item.stage === "reference";
  const rels = isRefItem ? graph.usedByOf.get(item.id) || [] : graph.refsOf.get(item.id) || [];
  $("lbRefSection").querySelector(".lb-sec-title").textContent = isRefItem
    ? `💡 被以下方案借鉴 (${rels.length})`
    : `💡 关联参考点子 (${rels.length})`;

  if (!rels.length) {
    refList.innerHTML = `<div class="field-hint" style="font-size:11.5px;">${isRefItem ? "尚未被设计稿引用" : "未关联参考点子"}</div>`;
  } else {
    refList.innerHTML = "";
    for (const rel of rels) {
      const otherId = isRefItem ? rel.targetItemId : rel.sourceItemId;
      const other = graph.byId.get(otherId);
      if (!other) continue;
      const card = document.createElement("div");
      card.className = "rel-card";
      const otherPair = mediaPair(other, "thumb");
      card.innerHTML = `
        <img src="${escapeHtml(otherPair.primary)}" alt="" />
        <div class="rel-card-info">
          <div class="rel-card-title">${escapeHtml(other.title)}</div>
          <div class="rel-tags">
            ${(rel.relationTags || []).map((t) => `<span class="rel-tag">${escapeHtml(t)}</span>`).join("")}
          </div>
          ${rel.note ? `<div class="field-hint">${escapeHtml(rel.note)}</div>` : ""}
        </div>
        ${
          canManage
            ? `<button type="button" class="lb-mini-btn" data-unrel="${escapeHtml(rel.id)}" title="取消关联">✕</button>`
            : ""
        }
      `;
      card.addEventListener("click", (e) => {
        const delBtn = e.target.closest("[data-unrel]");
        if (delBtn) {
          e.stopPropagation();
          removeRelation(delBtn.dataset.unrel, delBtn);
          return;
        }
        jumpToItemInLightbox(other.id);
      });
      refList.appendChild(card);
    }
  }
}

async function removeRelation(relId, btn = null) {
  await runButtonAction(
    btn,
    async () => {
      try {
        await api.deleteRelation(state.project.slug, relId);
        state.relations = state.relations.filter((r) => r.id !== relId);
        renderWall();
        const item = currentItem();
        if (item) renderEvolutionAndRefs(item);
        showToast("已移除关联");
      } catch (err) {
        showToast(err.message || "移除关联失败");
      }
    },
    { busyText: "" },
  );
}

function jumpToItemInLightbox(itemId) {
  let idx = state.lbList.findIndex((x) => x.id === itemId);
  if (idx < 0) {
    const found = state.items.find((x) => x.id === itemId);
    if (!found) return;
    state.lbList = [found, ...state.lbList];
    renderFilmstrip();
    idx = 0;
  }
  showLightboxItem(idx);
}

function renderCompareStage() {
  const item = currentItem();
  const imgWrap = $("lbImgWrap");
  const cmpWrap = $("lbCompareWrap");
  if (!item || !state.lbCompareMode) {
    imgWrap.hidden = false;
    cmpWrap.hidden = true;
    return;
  }

  const graph = buildProjectGraph(state.items, state.relations);
  const parents = graph.parentsOf.get(item.id) || [];
  let target = state.items.find((x) => x.id === state.lbCompareTargetId);
  if (!target || target.id === item.id) {
    target =
      (parents[0] && graph.byId.get(parents[0].sourceItemId)) ||
      state.lbList[state.lbIndex - 1] ||
      state.items.find((x) => x.id !== item.id) ||
      null;
    state.lbCompareTargetId = target?.id || null;
  }

  if (!target) {
    state.lbCompareMode = null;
    imgWrap.hidden = false;
    cmpWrap.hidden = true;
    showToast("暂无可对比的其他稿件");
    return;
  }

  imgWrap.hidden = true;
  cmpWrap.hidden = false;
  const candidates = state.items.filter((x) => x.id !== item.id && (state.showHidden || !x.isHidden));

  cmpWrap.innerHTML = `
    <div class="lb-compare-bar">
      <span>对比：</span>
      <select id="cmpTargetSel" class="lb-dark-select" style="width:auto;height:24px;padding:0 6px;font-size:11.5px;">
        ${candidates
          .map(
            (x) =>
              `<option value="${escapeHtml(x.id)}" ${x.id === target.id ? "selected" : ""}>[${STAGE_META[x.stage]?.short}] ${escapeHtml(x.title)}</option>`,
          )
          .join("")}
      </select>
      <button type="button" class="lb-mini-btn ${state.lbCompareMode === "side" ? "accent" : ""}" data-cmode="side">左右并排</button>
      <button type="button" class="lb-mini-btn ${state.lbCompareMode === "slider" ? "accent" : ""}" data-cmode="slider">滑块叠比</button>
      <button type="button" class="lb-mini-btn" id="cmpExitBtn">退出对比</button>
    </div>
    ${
      state.lbCompareMode === "side"
        ? `<div class="lb-compare-side">
             <div class="lb-compare-pane">
               <span class="lb-compare-label">参照 · ${escapeHtml(target.title)}</span>
               <img src="${escapeHtml(mediaPair(target, "main").primary)}" class="${state.lbGray ? "grayscale" : ""}" alt="" />
             </div>
             <div class="lb-compare-pane">
               <span class="lb-compare-label">当前 · ${escapeHtml(item.title)}</span>
               <img src="${escapeHtml(mediaPair(item, "main").primary)}" class="${state.lbGray ? "grayscale" : ""}" alt="" />
             </div>
           </div>`
        : `<div class="lb-compare-slider-box" id="cmpSliderBox" style="--split:${state.lbCompareSplit}%">
             <img src="${escapeHtml(mediaPair(item, "main").primary)}" class="${state.lbGray ? "grayscale" : ""}" alt="" />
             <div class="lb-compare-overlay">
               <img src="${escapeHtml(mediaPair(target, "main").primary)}" class="${state.lbGray ? "grayscale" : ""}" alt="" />
             </div>
             <div class="lb-compare-divider" aria-hidden="true"></div>
           </div>
           <input id="cmpRange" class="lb-compare-range" type="range" min="0" max="100" value="${state.lbCompareSplit}" aria-label="对比滑块位置" />`
    }
  `;

  $("cmpTargetSel").addEventListener("change", (e) => {
    state.lbCompareTargetId = e.target.value;
    renderCompareStage();
  });
  cmpWrap.querySelectorAll("[data-cmode]").forEach((b) => {
    b.addEventListener("click", () => {
      state.lbCompareMode = b.dataset.cmode;
      renderCompareStage();
    });
  });
  $("cmpExitBtn").addEventListener("click", () => {
    state.lbCompareMode = null;
    syncLightboxControls();
    renderCompareStage();
  });
  const range = $("cmpRange");
  if (range) {
    range.addEventListener("input", () => {
      state.lbCompareSplit = Number(range.value);
      $("cmpSliderBox").style.setProperty("--split", `${state.lbCompareSplit}%`);
    });
  }
}

function renderPins() {
  const layer = $("lbPinLayer");
  layer.innerHTML = "";
  const item = currentItem();
  if (!item) return;

  const comments = getItemComments(item.id);
  const numMap = getPinnedNumberMap(comments);

  for (const c of comments) {
    if (typeof c.x !== "number" || typeof c.y !== "number") continue;
    const num = numMap.get(c.id);
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className =
      "pin-dot" +
      (c.tag ? ` tag-${c.tag}` : "") +
      (c.resolved ? " resolved" : "") +
      (state.lbActiveCommentId === c.id ? " active" : "");
    pin.style.left = `${c.x}%`;
    pin.style.top = `${c.y}%`;
    pin.setAttribute("aria-label", `定位点评 #${num}: ${c.text}`);

    const span = document.createElement("span");
    span.textContent = String(num);
    const tip = document.createElement("div");
    tip.className = "pin-tooltip";
    const tagMeta = COMMENT_TAGS[c.tag];
    tip.textContent = `${c.author || "评审"} · ${tagMeta ? tagMeta.label + "\n" : ""}${c.text}`;
    pin.append(span, tip);

    pin.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      const startX = e.clientX;
      const startY = e.clientY;
      let moved = false;
      if (state.role.canManage) pin.setPointerCapture(e.pointerId);

      const onMove = (ev) => {
        if (!state.role.canManage) return;
        if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        moved = true;
        const rect = $("lbImg").getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        c.x = Math.round(clamp(((ev.clientX - rect.left) / rect.width) * 100, 0, 100) * 10) / 10;
        c.y = Math.round(clamp(((ev.clientY - rect.top) / rect.height) * 100, 0, 100) * 10) / 10;
        pin.style.left = `${c.x}%`;
        pin.style.top = `${c.y}%`;
      };

      const onUp = async () => {
        pin.removeEventListener("pointermove", onMove);
        pin.removeEventListener("pointerup", onUp);
        pin.removeEventListener("pointercancel", onUp);
        if (moved && state.role.canManage) {
          try {
            await api.updateComment(state.project.slug, c.id, { x: c.x, y: c.y });
            renderCommentList();
            showToast(`已调整标点 #${num} 位置`);
          } catch (err) {
            showToast(err.message || "标点位置保存失败");
          }
        } else {
          selectComment(c.id, true);
        }
      };

      pin.addEventListener("pointermove", onMove);
      pin.addEventListener("pointerup", onUp);
      pin.addEventListener("pointercancel", onUp);
    });

    layer.appendChild(pin);
  }

  if (state.lbPendingPin) {
    const draft = document.createElement("div");
    draft.className = "pin-dot draft";
    draft.style.left = `${state.lbPendingPin.x}%`;
    draft.style.top = `${state.lbPendingPin.y}%`;
    draft.innerHTML = "<span>+</span>";
    layer.appendChild(draft);
  }
}

function selectComment(commentId, scrollCard) {
  state.lbActiveCommentId = commentId;
  if (!state.lbPanelOpen) {
    state.lbPanelOpen = true;
    syncLightboxControls();
  }
  renderPins();
  renderCommentList();
  if (scrollCard) {
    const el = $("commentList").querySelector(`[data-cid="${CSS.escape(commentId)}"]`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function renderCommentList() {
  const item = currentItem();
  const listEl = $("commentList");
  if (!item) return;

  const all = getItemComments(item.id);
  const numMap = getPinnedNumberMap(all);
  $("commentCountBadge").textContent = `(${all.length})`;

  const filtered = all.filter((c) => {
    if (state.lbReviewFilter === "pinned") return typeof c.x === "number";
    if (state.lbReviewFilter === "open") return !c.resolved;
    return true;
  });

  listEl.innerHTML = "";
  if (!filtered.length) {
    listEl.innerHTML = `<div class="comment-empty">${all.length ? "当前筛选下暂无点评。" : "暂无点评记录。"}</div>`;
    return;
  }

  for (const c of filtered) {
    const isPinned = typeof c.x === "number";
    const num = numMap.get(c.id);
    const tagMeta = COMMENT_TAGS[c.tag];
    const card = document.createElement("div");
    card.dataset.cid = c.id;
    card.className =
      "comment-card" +
      (c.resolved ? " resolved" : "") +
      (state.lbActiveCommentId === c.id ? " active" : "");

    card.innerHTML = `
      <div class="comment-card-head">
        <div class="comment-left-meta">
          <span class="comment-pin-badge ${isPinned ? `tag-${c.tag || "idea"}` : "general"}">${isPinned ? `#${num}` : "整体"}</span>
          <span class="comment-author">${escapeHtml(c.author || "评审")}</span>
          ${tagMeta ? `<span class="comment-tag-pill">${tagMeta.label}</span>` : ""}
        </div>
        <span class="comment-time">${formatTime(c.createdAt)}</span>
      </div>
      <p class="comment-text">${escapeHtml(c.text)}</p>
      <div class="comment-foot">
        <span class="comment-coord">${isPinned ? `📍 ${c.x}%, ${c.y}%` : "💬 整体意见"}</span>
        ${
          state.role.canManage
            ? `<div class="comment-ops">
                 <button type="button" class="comment-op-btn" data-op="resolve">${c.resolved ? "↺ 重开" : "✓ 已处理"}</button>
                 <button type="button" class="comment-op-btn" data-op="edit">编辑</button>
                 <button type="button" class="comment-op-btn del" data-op="delete">删除</button>
               </div>`
            : ""
        }
      </div>
    `;

    card.addEventListener("click", async (e) => {
      const opBtn = e.target.closest("[data-op]");
      if (opBtn && state.role.canManage) {
        e.stopPropagation();
        await handleCommentOp(c, opBtn.dataset.op, opBtn);
        return;
      }
      if (isPinned && !state.lbShowPins) {
        state.lbShowPins = true;
        syncLightboxControls();
      }
      selectComment(c.id, false);
    });
    listEl.appendChild(card);
  }
}

async function handleCommentOp(c, op, opBtn = null) {
  if (opBtn?.classList.contains("is-busy")) return;
  let nextText = null;
  if (op === "edit") {
    const edited = prompt("编辑点评内容：", c.text);
    if (!edited || !edited.trim()) return;
    nextText = edited.trim();
  }
  await runButtonAction(
    opBtn,
    async () => {
      try {
        if (op === "resolve") {
          const next = !c.resolved;
          await api.updateComment(state.project.slug, c.id, { resolved: next });
          c.resolved = next;
          showToast(c.resolved ? "已标记已处理" : "已重开点评");
        } else if (op === "edit") {
          await api.updateComment(state.project.slug, c.id, { text: nextText });
          c.text = nextText;
          showToast("已更新点评");
        } else if (op === "delete") {
          await api.deleteComment(state.project.slug, c.id);
          state.comments = state.comments.filter((x) => x.id !== c.id);
          showToast("已删除点评");
        }
        syncLightboxControls();
        renderPins();
        renderCommentList();
        renderWall();
        onDrawerRefresh();
      } catch (err) {
        showToast(err.message || "点评操作失败，请重试");
      }
    },
    { busyText: op === "delete" ? "删除中…" : "保存中…" },
  );
}

async function addComment({ text, tag, x = null, y = null }) {
  const item = currentItem();
  if (!item) return false;
  const clean = text.trim();
  if (!clean) return false;

  try {
    const res = await api.createComment(state.project.slug, item.id, {
      text: clean,
      tag: tag || "idea",
      author: state.reviewer.trim() || (state.role.isAuthor ? "作者" : "评审"),
      x,
      y,
    });
    state.comments.push(res.comment);
    state.lbActiveCommentId = res.comment.id;
    syncLightboxControls();
    renderPins();
    renderCommentList();
    renderWall();
    onDrawerRefresh();
    showToast(typeof x === "number" ? `已添加定位点评 (${x}%, ${y}%)` : "已发布整体点评");
    return true;
  } catch (err) {
    showToast(err.message);
    return false;
  }
}

function openPinComposer(xPct, yPct, clientX, clientY) {
  const x = Math.round(clamp(xPct, 0, 100) * 10) / 10;
  const y = Math.round(clamp(yPct, 0, 100) * 10) / 10;
  state.lbPendingPin = { x, y, tag: state.lbPendingPin?.tag || "fix" };
  $("pinComposerCoord").textContent = `X ${x}%, Y ${y}%`;

  const stageRect = $("lbStage").getBoundingClientRect();
  const boxW = 304;
  const boxH = 220;
  let left = clientX - stageRect.left + 16;
  let top = clientY - stageRect.top - 24;
  if (left + boxW > stageRect.width - 12) left = clientX - stageRect.left - boxW - 16;
  left = clamp(left, 12, Math.max(12, stageRect.width - boxW - 12));
  top = clamp(top, 52, Math.max(52, stageRect.height - boxH - 12));

  const composer = $("pinComposer");
  composer.style.left = `${left}px`;
  composer.style.top = `${top}px`;
  composer.classList.add("open");
  $("pinComposerText").value = "";
  renderPins();
  $("pinComposerText").focus();
}

function syncLightboxControls() {
  const item = currentItem();
  if (!item) return;

  const starBtn = $("lbStarBtn");
  starBtn.classList.toggle("starred", item.isStarred);
  starBtn.textContent = item.isStarred ? "★ 精选" : "☆";
  starBtn.disabled = !state.role.canManage;

  $("lbCompareBtn").classList.toggle("active", Boolean(state.lbCompareMode));
  $("lbGrayBtn").classList.toggle("active", state.lbGray);
  $("lbImg").classList.toggle("grayscale", state.lbGray);
  $("lbGuideBtn").classList.toggle("active", state.lbGuide);
  $("lbGuide").classList.toggle("visible", state.lbGuide);

  const allowCmt = canComment();
  $("lbPinModeBtn").hidden = !allowCmt;
  $("panelPinTrigger").hidden = !allowCmt;
  $("panelCommentForm").hidden = !allowCmt;

  $("lbPinModeBtn").classList.toggle("active", state.lbPinMode);
  $("panelPinTrigger").classList.toggle("active", state.lbPinMode);
  $("panelPinTrigger").textContent = state.lbPinMode ? "✕ 退出定位" : "📍 图上定位";
  $("lbStage").classList.toggle("pin-mode", state.lbPinMode);

  const pinCount = getItemComments(item.id).filter((c) => typeof c.x === "number").length;
  $("lbTogglePinsBtn").classList.toggle("active", state.lbShowPins);
  $("lbTogglePinsBtn").textContent = `标点 (${pinCount})`;
  $("lbPinLayer").classList.toggle("hidden", !state.lbShowPins);

  $("lbPanelBtn").classList.toggle("active", state.lbPanelOpen);
  $("lbPanel").classList.toggle("collapsed", !state.lbPanelOpen);

  $("lbFullBtn").classList.toggle("active", Boolean(document.fullscreenElement));
}

function renderFilmstrip() {
  const el = $("lbFilmstrip");
  el.innerHTML = "";
  state.lbList.forEach((item, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "film-thumb";
    btn.title = item.title;
    const filmPair = mediaPair(item, "thumb");
    const fImg = document.createElement("img");
    fImg.alt = "";
    fImg.loading = "lazy";
    fImg.decoding = "async";
    if (filmPair.fallback && filmPair.fallback !== filmPair.primary) {
      fImg.addEventListener("error", () => { fImg.src = filmPair.fallback; }, { once: true });
    }
    fImg.src = filmPair.primary;
    btn.appendChild(fImg);
    if (item.isStarred) {
      const dot = document.createElement("span");
      dot.className = "film-star-dot";
      btn.appendChild(dot);
    }
    btn.addEventListener("click", () => showLightboxItem(idx));
    el.appendChild(btn);
  });
}

function highlightFilmstrip() {
  const thumbs = $("lbFilmstrip").querySelectorAll(".film-thumb");
  thumbs.forEach((t, i) => {
    const active = i === state.lbIndex;
    t.classList.toggle("active", active);
    if (active) t.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  });
}

export function showLightboxItem(index) {
  if (!state.lbList.length) return;
  state.lbIndex = (index + state.lbList.length) % state.lbList.length;
  const item = state.lbList[state.lbIndex];
  state.lbActiveCommentId = null;
  state.lbCompareMode = null;
  state.lbCompareTargetId = null;
  closePinComposer();
  resetTransform();

  loadLightboxMedia(item);
  $("lbIndex").textContent = `${state.lbIndex + 1} / ${state.lbList.length}`;
  const badge = $("lbStageBadge");
  badge.className = `stage-tag stage-${item.stage}`;
  badge.textContent = STAGE_META[item.stage]?.short || item.stage;
  $("lbTitle").textContent = item.title;
  $("lbSize").textContent = item.w && item.h ? `${item.w}×${item.h}` : "";

  const descRo = $("lbDescReadonly");
  const descEd = $("lbDesignDesc");
  if (state.role.canManage) {
    descRo.hidden = true;
    descEd.hidden = false;
    descEd.value = item.description || "";
    $("descSavedHint").textContent = "自动云端保存";
  } else {
    descEd.hidden = true;
    descRo.hidden = false;
    descRo.textContent = item.description || "（暂无设计说明）";
    $("descSavedHint").textContent = "";
  }

  if (item.darkPlate && state.lbBg === "white") setStageBg("dark", false);
  else if (!item.darkPlate && state.lbBg === "dark" && !state.lbUserPickedBg) setStageBg("white", false);

  renderAuthorMeta(item);
  renderEvolutionAndRefs(item);
  renderCompareStage();
  syncLightboxControls();
  renderPins();
  renderCommentList();
  highlightFilmstrip();
}

export function openLightboxWithList(list, index = 0) {
  if (!list.length) return;
  state.lbList = [...list];
  const dialog = $("lightbox");
  if (!dialog.open) dialog.showModal();
  renderFilmstrip();
  showLightboxItem(clamp(index, 0, state.lbList.length - 1));
}

export function closeLightbox() {
  lbLoadToken += 1;
  clearLbLoadTimers();
  $("lbLoadHint").hidden = true;
  $("lbRetryBtn").hidden = true;
  $("lbCanvasBox").classList.remove("is-loading");
  $("lbImg").classList.remove("is-preview");
  closePinComposer();
  state.lbPinMode = false;
  state.lbCompareMode = null;
  state.lbUserPickedBg = false;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  const dialog = $("lightbox");
  if (dialog.open) dialog.close();
}

async function toggleFullscreen() {
  const dialog = $("lightbox");
  try {
    if (!document.fullscreenElement) await dialog.requestFullscreen();
    else await document.exitFullscreen();
  } catch {
    showToast("当前环境不支持原生全屏");
  }
  syncLightboxControls();
}

export function initLightbox(drawerRefreshCb) {
  onDrawerRefresh = drawerRefreshCb;
  const dialog = $("lightbox");
  const stage = $("lbStage");
  const imgWrap = $("lbImgWrap");

  bindImeSafeEnterSubmit($("pinComposerText"), $("pinComposer"));
  bindImeSafeEnterSubmit($("panelCommentText"), $("panelCommentForm"));

  $("lbDesignDesc").addEventListener("input", () => {
    const item = currentItem();
    if (!item || !state.role.canManage) return;
    item.description = $("lbDesignDesc").value;
    const seq = ++descSaveSeq;
    const itemId = item.id;
    $("descSavedHint").textContent = "保存中…";
    api
      .patchItemQueued(state.project.slug, itemId, { description: item.description }, 500)
      .then(() => {
        if (seq === descSaveSeq && currentItem()?.id === itemId) {
          $("descSavedHint").textContent = "已保存 ✓";
        }
        renderWall();
        onDrawerRefresh();
      })
      .catch((err) => {
        if (seq === descSaveSeq && currentItem()?.id === itemId) {
          $("descSavedHint").textContent = "保存失败";
        }
        showToast(err.message || "设计说明保存失败");
      });
  });

  $("lbAddEvoBtn").addEventListener("click", () => {
    const item = currentItem();
    if (item) openRelationDialog(item, "evolved_from", () => renderEvolutionAndRefs(item));
  });
  $("lbAddRefBtn").addEventListener("click", () => {
    const item = currentItem();
    if (item) openRelationDialog(item, "inspired_by", () => renderEvolutionAndRefs(item));
  });

  $("lbCompareBtn").addEventListener("click", () => {
    state.lbCompareMode = state.lbCompareMode ? null : "side";
    if (state.lbCompareMode) state.lbPinMode = false;
    syncLightboxControls();
    renderCompareStage();
  });

  $("pinComposer").addEventListener("submit", (e) => {
    e.preventDefault();
    const submitBtn = e.currentTarget.querySelector('[type="submit"]');
    if (!state.lbPendingPin) return;
    const textEl = $("pinComposerText");
    const text = textEl.value.trim();
    if (!text) return;
    const { x, y, tag } = state.lbPendingPin;
    runButtonAction(
      submitBtn,
      async () => {
        const ok = await addComment({ text, tag, x, y });
        if (ok) closePinComposer();
      },
      { busyText: "发布中…", disableEls: [textEl, $("pinComposerCancel")] },
    );
  });
  $("pinComposerCancel").addEventListener("click", closePinComposer);

  $("pinComposerTags").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tag]");
    if (!btn) return;
    if (state.lbPendingPin) state.lbPendingPin.tag = btn.dataset.tag;
    $("pinComposerTags").querySelectorAll(".pin-tag-chip").forEach((b) => b.classList.toggle("active", b === btn));
  });

  $("panelComposerTags").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tag]");
    if (!btn) return;
    state.lbPanelTag = btn.dataset.tag;
    $("panelComposerTags").querySelectorAll(".pin-tag-chip").forEach((b) => b.classList.toggle("active", b === btn));
  });

  $("panelCommentForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const submitBtn = e.currentTarget.querySelector('[type="submit"]');
    const textEl = $("panelCommentText");
    const text = textEl.value.trim();
    if (!text) return;
    runButtonAction(
      submitBtn,
      async () => {
        const ok = await addComment({ text, tag: state.lbPanelTag });
        if (ok) textEl.value = "";
      },
      { busyText: "发布中…", disableEls: [textEl] },
    );
  });

  $("reviewerInput").value = state.reviewer;
  $("reviewerInput").addEventListener("input", () => {
    state.reviewer = $("reviewerInput").value;
    saveLocalPrefs();
  });

  document.querySelectorAll(".review-filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.lbReviewFilter = btn.dataset.rfilter;
      document.querySelectorAll(".review-filter-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderCommentList();
    });
  });

  // Zoom & Pan
  stage.addEventListener(
    "wheel",
    (e) => {
      if (!dialog.open || state.lbCompareMode || e.target.closest(".pin-composer")) return;
      e.preventDefault();
      setZoom(state.zoom * (e.deltaY < 0 ? 1.14 : 0.88));
    },
    { passive: false },
  );

  let dragging = false;
  let moved = false;
  let sx = 0;
  let sy = 0;
  let ox = 0;
  let oy = 0;

  imgWrap.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".pin-dot")) return;
    moved = false;
    sx = e.clientX;
    sy = e.clientY;
    if (state.zoom <= 1.01) return;
    dragging = true;
    ox = state.panX;
    oy = state.panY;
    imgWrap.classList.add("dragging");
    imgWrap.setPointerCapture(e.pointerId);
  });

  imgWrap.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 5) moved = true;
    state.panX = ox + (e.clientX - sx);
    state.panY = oy + (e.clientY - sy);
    applyTransform();
  });

  const endDrag = () => {
    dragging = false;
    imgWrap.classList.remove("dragging");
  };
  imgWrap.addEventListener("pointerup", endDrag);
  imgWrap.addEventListener("pointercancel", endDrag);

  $("lbCanvasBox").addEventListener("click", (e) => {
    if (e.target.closest(".pin-dot") || state.lbCompareMode) return;
    if (moved) {
      moved = false;
      return;
    }
    if (!state.lbPinMode && !e.shiftKey) return;
    if (!canComment()) return;
    e.stopPropagation();
    const rect = $("lbImg").getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const xPct = ((e.clientX - rect.left) / rect.width) * 100;
    const yPct = ((e.clientY - rect.top) / rect.height) * 100;
    if (!state.lbShowPins) {
      state.lbShowPins = true;
      syncLightboxControls();
    }
    openPinComposer(xPct, yPct, e.clientX, e.clientY);
  });

  imgWrap.addEventListener("dblclick", (e) => {
    if (state.lbPinMode || e.target.closest(".pin-dot")) return;
    if (state.zoom > 1.1) resetTransform();
    else setZoom(2.2);
  });

  stage.addEventListener("click", (e) => {
    if (e.target === stage) {
      if (state.lbPendingPin) closePinComposer();
      else if (state.zoom <= 1.01 && !state.lbPinMode && !state.lbCompareMode) closeLightbox();
    }
  });

  dialog.addEventListener("cancel", (e) => {
    if (state.lbPendingPin) {
      e.preventDefault();
      closePinComposer();
    } else if (state.lbPinMode) {
      e.preventDefault();
      setPinMode(false);
    } else if (state.lbCompareMode) {
      e.preventDefault();
      state.lbCompareMode = null;
      syncLightboxControls();
      renderCompareStage();
    }
  });

  $("lbPinModeBtn").addEventListener("click", () => setPinMode(!state.lbPinMode));
  $("panelPinTrigger").addEventListener("click", () => setPinMode(!state.lbPinMode));
  $("exitPinModeBtn").addEventListener("click", () => setPinMode(false));
  $("lbTogglePinsBtn").addEventListener("click", () => {
    state.lbShowPins = !state.lbShowPins;
    if (!state.lbShowPins) closePinComposer();
    syncLightboxControls();
  });
  $("lbPanelBtn").addEventListener("click", () => {
    state.lbPanelOpen = !state.lbPanelOpen;
    syncLightboxControls();
  });
  $("zoomInBtn").addEventListener("click", () => setZoom(state.zoom * 1.25));
  $("zoomOutBtn").addEventListener("click", () => setZoom(state.zoom / 1.25));
  $("zoomResetBtn").addEventListener("click", resetTransform);
  $("lbPrev").addEventListener("click", () => showLightboxItem(state.lbIndex - 1));
  $("lbNext").addEventListener("click", () => showLightboxItem(state.lbIndex + 1));
  $("lbCloseBtn").addEventListener("click", closeLightbox);
  $("lbFullBtn").addEventListener("click", toggleFullscreen);
  document.addEventListener("fullscreenchange", () => {
    if (dialog.open) syncLightboxControls();
  });

  document.querySelectorAll(".bg-opt").forEach((b) => {
    b.addEventListener("click", () => setStageBg(b.dataset.bg, true));
  });
  $("lbGrayBtn").addEventListener("click", () => {
    state.lbGray = !state.lbGray;
    syncLightboxControls();
    renderCompareStage();
  });
  $("lbGuideBtn").addEventListener("click", () => {
    state.lbGuide = !state.lbGuide;
    syncLightboxControls();
  });
  const lbStarBtn = $("lbStarBtn");
  lbStarBtn.addEventListener("click", async () => {
    const item = currentItem();
    if (!item || !state.role.canManage) return;
    const next = !item.isStarred;
    let ok = false;
    await runButtonAction(
      lbStarBtn,
      async () => {
        try {
          await api.updateItem(state.project.slug, item.id, { isStarred: next });
          item.isStarred = next;
          ok = true;
        } catch (err) {
          showToast(err.message || "操作失败，请重试");
        }
      },
      { busyText: "保存中…" },
    );
    if (ok) {
      syncLightboxControls();
      renderFilmstrip();
      highlightFilmstrip();
      renderWall();
      onDrawerRefresh();
      showToast(next ? "已加入精选 ★" : "已取消精选");
    }
  });

  // Keyboard shortcuts inside Lightbox
  document.addEventListener("keydown", async (e) => {
    if (!dialog.open) return;
    const tag = e.target?.tagName || "";
    const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    if (typing) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (e.target === $("pinComposerText")) closePinComposer();
        else e.target.blur();
      }
      return;
    }

    if (e.key === "ArrowLeft") { e.preventDefault(); showLightboxItem(state.lbIndex - 1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); showLightboxItem(state.lbIndex + 1); }
    else if (e.key === "+" || e.key === "=") { e.preventDefault(); setZoom(state.zoom * 1.25); }
    else if (e.key === "-") { e.preventDefault(); setZoom(state.zoom / 1.25); }
    else if (e.key === "0") {
      e.preventDefault();
      if (state.role.canManage && e.shiftKey) {
        const it = currentItem();
        if (it) {
          const prev = it.rating;
          it.rating = 0;
          renderAuthorMeta(it);
          renderWall();
          try {
            await api.patchItemQueued(state.project.slug, it.id, { rating: 0 });
            showToast("已清除评分");
          } catch (err) {
            it.rating = prev;
            renderAuthorMeta(it);
            renderWall();
            showToast(err.message || "清除评分失败");
          }
        }
      } else {
        resetTransform();
      }
    } else if (/^[1-5]$/.test(e.key) && state.role.canManage) {
      e.preventDefault();
      const it = currentItem();
      if (it) {
        const prev = it.rating;
        const next = Number(e.key);
        it.rating = next;
        renderAuthorMeta(it);
        renderWall();
        try {
          await api.patchItemQueued(state.project.slug, it.id, { rating: next });
          showToast(`已打分 ${next}★`);
        } catch (err) {
          it.rating = prev;
          renderAuthorMeta(it);
          renderWall();
          showToast(err.message || "评分保存失败");
        }
      }
    } else if (e.key === "c" || e.key === "C") { e.preventDefault(); setPinMode(!state.lbPinMode); }
    else if (e.key === "p" || e.key === "P") { e.preventDefault(); state.lbPanelOpen = !state.lbPanelOpen; syncLightboxControls(); }
    else if (e.key === "g" || e.key === "G") { e.preventDefault(); state.lbGray = !state.lbGray; syncLightboxControls(); renderCompareStage(); }
    else if (e.key === "r" || e.key === "R") { e.preventDefault(); state.lbGuide = !state.lbGuide; syncLightboxControls(); }
    else if (e.key === "f" || e.key === "F") { e.preventDefault(); toggleFullscreen(); }
    else if ((e.key === "s" || e.key === "S") && state.role.canManage) {
      e.preventDefault();
      $("lbStarBtn").click();
    }
  });
}
