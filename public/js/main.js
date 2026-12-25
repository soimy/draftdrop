import { api } from "./api.js";
import { openProjectDialog, openRequestsDialog, renderHomeView } from "./dashboard.js";
import { initDrawer, renderDrawerContent } from "./drawer.js";
import { renderExpiredGate, renderNotFoundGate, renderPinGate } from "./gate.js";
import { initLightbox, openLightboxWithList } from "./lightbox.js";
import { loadLocalPrefs, saveLocalPrefs, state } from "./state.js";
import { initUpload, openUploadDialog } from "./upload.js";
import {
  $,
  copyText,
  daysUntil,
  enableDialogLightDismiss,
  formatBytes,
  runButtonAction,
  showToast,
} from "./utils.js";
import { configureWallHandlers, renderWall, updateBatchBar } from "./wall.js";

const VALID_SECTIONS = new Set(["tracks", "sketches", "references", "stages"]);

function parseRoute(pathname) {
  const clean = pathname.replace(/\/+$/, "") || "/";
  const m = clean.match(/^\/p\/([^/]+)(?:\/([^/]+))?$/);
  if (m) {
    const slug = decodeURIComponent(m[1]);
    const rawSec = m[2] ? decodeURIComponent(m[2]) : "main";
    const section = VALID_SECTIONS.has(rawSec) ? rawSec : "main";
    return { page: "project", slug, section };
  }
  return { page: "home", slug: null, section: "main" };
}

function hideAllViews() {
  const boot = $("viewBoot");
  if (boot) boot.hidden = true;
  $("viewHome").hidden = true;
  $("viewGate").hidden = true;
  $("viewProject").hidden = true;
}

export function navigate(path, replace = false) {
  if (replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  return renderRoute();
}

function updateThemeButton() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const sysDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const renderedDark = meta.content === "dark" || (meta.content === "light dark" && sysDark);
  $("themeBtn").textContent = renderedDark ? "浅色" : "深色";
}

function toggleColorScheme() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const sysDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const renderedDark = meta.content === "dark" || (meta.content === "light dark" && sysDark);
  const target = renderedDark ? "light" : "dark";
  const matchesSystem = (target === "dark") === sysDark;
  if (matchesSystem) {
    try { localStorage.removeItem("dd_color_scheme"); } catch {}
    meta.content = "light dark";
  } else {
    try { localStorage.setItem("dd_color_scheme", target); } catch {}
    meta.content = target;
  }
  updateThemeButton();
}

function openAuthorLogin() {
  const dialog = $("authorLoginDialog");
  const submitBtn = $("authorLoginSubmitBtn");
  if (!submitBtn?.classList.contains("is-busy")) {
    $("authorLoginError").textContent = "";
    $("authorKeyInput").value = "";
  }
  if (!dialog.open) dialog.showModal();
  $("authorKeyInput").focus();
}

let authChecked = false;
let routeSeq = 0;

async function refreshAuthState() {
  try {
    const me = await api.me();
    state.auth = me;
  } catch {
    state.auth = { authenticated: false, scope: null, projectId: null };
  } finally {
    authChecked = true;
  }
}

async function loadAndRenderProject(slug, { showBoot = false, seq = ++routeSeq } = {}) {
  if (showBoot) {
    hideAllViews();
    const boot = $("viewBoot");
    if (boot) boot.hidden = false;
  }
  try {
    const data = await api.bootstrapProject(slug);
    if (seq !== routeSeq) return;
    if (!data || !data.project) {
      throw new Error("响应数据不完整，请点击重试");
    }
    hideAllViews();
    state.project = data.project;
    state.role = data.role;
    state.expired = data.expired;
    state.items = data.items || [];
    state.relations = data.relations || [];
    state.comments = data.comments || [];
    state.storage = data.storage || null;
    state.pendingAccessRequests = data.pendingAccessRequests || 0;
    state.selectedIds.clear();
    state.batchMode = false;

    $("viewProject").hidden = false;
    const rawMark = (state.project.mark || "").trim();
    const isCustomMark = rawMark && rawMark.toLowerCase() !== "draftdrop";
    document.title = `${isCustomMark ? rawMark : "DraftDrop"} · ${state.project.title} — DraftDrop`;
    const projMarkEl = $("brandProjectMark");
    if (projMarkEl) {
      projMarkEl.textContent = isCustomMark ? rawMark : "";
      projMarkEl.hidden = !isCustomMark;
    }
    $("brandTitle").textContent = state.project.title;
    $("brandSub").textContent = state.project.subtitle || "";
    $("brandSub").hidden = !state.project.subtitle;

    // Author controls visibility
    $("uploadBtn").hidden = !state.role.canUpload || state.project.status === "purged";
    $("shareSectionBtn").hidden = !state.role.canManage;
    $("projSettingsBtn").hidden = !state.role.canManage;
    $("batchToggleBtn").hidden = !state.role.canManage;
    $("showHiddenBtn").hidden = !state.role.canManage;
    $("authorModeBtn").textContent = state.role.isAuthor ? "🔑 作者 ✓" : "🔑 作者";

    // Author warning banner (expired / pending access requests / storage warning)
    const warnEl = $("projectWarnBanner");
    const warnings = [];
    let isDanger = false;
    if (state.role.canManage) {
      if (state.expired || state.project.status !== "active") {
        warnings.push(`项目状态：${state.project.status === "purged" ? "已清理释放 R2" : "已过期（外部访客已拦截）"}`);
        isDanger = true;
      } else {
        const rem = daysUntil(state.project.expiresAt);
        if (rem <= 5) warnings.push(`项目将于 ${rem} 天后到期`);
      }
      if (state.storage?.level === "warn" || state.storage?.level === "full") {
        warnings.push(`全局 R2 已用 ${formatBytes(state.storage.totalBytes)}（${state.storage.level === "full" ? "已达 8.5GB 熔断上限" : "接近免费上限"}）`);
        if (state.storage.level === "full") isDanger = true;
      }
      if (state.pendingAccessRequests > 0) {
        warnings.push(`有 ${state.pendingAccessRequests} 条待处理的访客 PIN 访问申请`);
      }
    }

    if (warnings.length) {
      warnEl.hidden = false;
      warnEl.className = "warn-banner" + (isDanger ? " danger" : "");
      warnEl.innerHTML = `
        <span>${warnings.join(" · ")}</span>
        <div class="controls">
          ${state.pendingAccessRequests ? `<button id="bannerReqsBtn" type="button" class="icon-btn sm">查看申请</button>` : ""}
          ${state.expired && state.project.status !== "purged" ? `<button id="bannerExtendBtn" type="button" class="icon-btn sm primary">一键续期 30 天</button>` : ""}
        </div>
      `;
      $("bannerReqsBtn")?.addEventListener("click", () => openRequestsDialog(state.project));
      const extendBtn = $("bannerExtendBtn");
      extendBtn?.addEventListener("click", () =>
        runButtonAction(
          extendBtn,
          async () => {
            try {
              await api.updateProject(state.project.slug, { extendDays: 30 });
              showToast("已续期 30 天");
              await loadAndRenderProject(slug);
            } catch (err) {
              showToast(err.message || "续期失败，请重试");
            }
          },
          { busyText: "续期中…" },
        ),
      );
    } else {
      warnEl.hidden = true;
    }

    updateBatchBar();
    renderWall();
    renderDrawerContent();
  } catch (err) {
    if (seq !== routeSeq) return;
    hideAllViews();
    state.project = null;
    if (err.status === 401 && err.code === "PIN_REQUIRED") {
      document.title = `${err.data?.project?.title || "访问验证"} — DraftDrop`;
      renderPinGate({
        slug,
        projectMeta: err.data?.project,
        requestedPath: location.pathname,
        onUnlocked: () => loadAndRenderProject(slug),
        onOpenAuthorLogin: openAuthorLogin,
      });
      return;
    }
    if (err.status === 410 && err.code === "PROJECT_EXPIRED") {
      renderExpiredGate({
        projectMeta: err.data?.project,
        onOpenAuthorLogin: openAuthorLogin,
      });
      return;
    }
    if (err.status === 404) {
      renderNotFoundGate({ slug, onOpenAuthorLogin: openAuthorLogin });
      return;
    }
    $("viewGate").hidden = false;
    $("viewGate").innerHTML = `
      <div class="gate-card">
        <div class="gate-brand">
          <span class="dd-mark-badge" aria-hidden="true"><span class="dd-logo-mark" style="--logo-size:22px"></span></span>
          <h1 class="gate-title">加载失败</h1>
        </div>
        <p class="gate-sub" id="gateErrorMsg"></p>
        <div class="controls" style="margin-top:8px;">
          <button id="gateRetryBtn" type="button" class="icon-btn primary">重新加载</button>
          <a href="/" class="icon-btn">返回首页</a>
        </div>
      </div>`;
    $("gateErrorMsg").textContent = err.message || "网络异常，请重试";
    $("gateRetryBtn").addEventListener("click", () => {
      loadAndRenderProject(slug, { showBoot: true });
    });
  }
}

async function renderRoute() {
  const seq = ++routeSeq;
  state.route = parseRoute(location.pathname);
  if (state.route.page === "home") {
    document.title = "DraftDrop · 设计稿投递与演进评审";
    if (!authChecked) {
      hideAllViews();
      const boot = $("viewBoot");
      if (boot) boot.hidden = false;
      await refreshAuthState();
    }
    if (seq !== routeSeq) return;
    hideAllViews();
    await renderHomeView({
      navigate,
      onOpenAuthorLogin: openAuthorLogin,
      onAuthChanged: () => renderRoute(),
    });
    return;
  }

  // Same project switching sections: skip redundant API fetch!
  if (state.project && state.project.slug === state.route.slug && !$("viewProject").hidden) {
    renderWall();
    return;
  }
  const showBoot = $("viewProject").hidden || state.project?.slug !== state.route.slug;
  await loadAndRenderProject(state.route.slug, { showBoot, seq });
}

function bindGlobalUi() {
  // Enable Safari light-dismiss fallback on all native <dialog> modals
  document.querySelectorAll("dialog").forEach((d) => {
    enableDialogLightDismiss(d);
    d.querySelectorAll("[data-close-dialog]").forEach((btn) => {
      btn.addEventListener("click", () => d.close());
    });
  });

  // Author login form
  $("authorLoginForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const submitBtn = $("authorLoginSubmitBtn");
    const keyInput = $("authorKeyInput");
    const cancelBtn = $("authorLoginCancelBtn");
    const errEl = $("authorLoginError");
    const key = keyInput.value.trim();
    if (!key) {
      errEl.textContent = "请输入 API Key";
      return;
    }
    runButtonAction(
      submitBtn,
      async () => {
        errEl.textContent = "";
        try {
          const res = await api.loginSession(key);
          state.auth = res;
          $("authorLoginDialog").close();
          showToast("已解锁作者模式");
          state.project = null;
          await renderRoute();
        } catch (err) {
          errEl.textContent = err.status === 401 ? "API Key 无效或已吊销" : err.message;
        }
      },
      { busyText: "解锁中…", disableEls: [keyInput, cancelBtn] },
    );
  });

  $("brandHomeLink").addEventListener("click", (e) => {
    e.preventDefault();
    navigate("/");
  });

  $("authorModeBtn").addEventListener("click", () => {
    if (state.role.isAuthor) {
      if (!confirm("当前处于作者模式。是否退出作者模式以预览普通访客视角？")) return;
      runButtonAction(
        $("authorModeBtn"),
        async () => {
          try {
            await api.logoutSession();
            state.auth = { authenticated: false, scope: null, projectId: null };
            state.project = null;
            showToast("已切回访客视角");
            await renderRoute();
          } catch (err) {
            showToast(err.message || "退出失败，请重试");
          }
        },
        { busyText: "退出中…" },
      );
    } else {
      openAuthorLogin();
    }
  });

  $("uploadBtn").addEventListener("click", () => openUploadDialog());

  $("shareSectionBtn").addEventListener("click", () => {
    if (!state.project) return;
    const url = location.href;
    const secLabel =
      state.route.section === "sketches"
        ? "草稿区"
        : state.route.section === "references"
          ? "参考点子库"
          : state.route.section === "stages"
            ? "阶段看板"
            : state.route.section === "tracks"
              ? "方案演进"
              : "项目主墙";
    const text = state.project.pinRequired
      ? `${state.project.title}（${secLabel}）\n链接：${url}\n4位访问码（PIN）：${state.project.pinCode}`
      : `${state.project.title}（${secLabel}）\n链接：${url}`;
    copyText(text, `已复制「${secLabel}」分享链接与 PIN`);
  });

  $("projSettingsBtn").addEventListener("click", () => {
    if (!state.project) return;
    openProjectDialog(state.project, async () => {
      await loadAndRenderProject(state.project.slug);
    });
  });

  // Topbar search, density, sort, filters
  const searchInput = $("searchInput");
  const searchClear = $("searchClear");
  searchInput.addEventListener("input", () => {
    state.query = searchInput.value;
    searchClear.classList.toggle("visible", Boolean(state.query));
    renderWall();
  });
  searchClear.addEventListener("click", () => {
    state.query = "";
    searchInput.value = "";
    searchClear.classList.remove("visible");
    renderWall();
  });

  document.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.cols) === state.cols);
    btn.addEventListener("click", () => {
      state.cols = Number(btn.dataset.cols);
      document.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      saveLocalPrefs();
      renderWall();
    });
  });

  $("wallGrayBtn").addEventListener("click", () => {
    state.wallGray = !state.wallGray;
    $("wallGrayBtn").classList.toggle("primary", state.wallGray);
    renderWall();
  });

  $("themeBtn").addEventListener("click", toggleColorScheme);
  updateThemeButton();

  $("sortSelect").addEventListener("change", (e) => {
    state.sort = e.target.value;
    renderWall();
  });
  $("ratingFilter").addEventListener("change", (e) => {
    state.minRating = Number(e.target.value);
    renderWall();
  });
  $("starOnlyBtn").addEventListener("click", () => {
    state.starredOnly = !state.starredOnly;
    $("starOnlyBtn").classList.toggle("active", state.starredOnly);
    renderWall();
  });
  $("showHiddenBtn").addEventListener("click", () => {
    state.showHidden = !state.showHidden;
    renderWall();
  });

  // Batch toolbar
  $("batchToggleBtn").addEventListener("click", () => {
    state.batchMode = !state.batchMode;
    if (!state.batchMode) state.selectedIds.clear();
    $("batchToggleBtn").classList.toggle("active", state.batchMode);
    updateBatchBar();
    renderWall();
  });
  $("batchCancelBtn").addEventListener("click", () => {
    state.batchMode = false;
    state.selectedIds.clear();
    $("batchToggleBtn").classList.remove("active");
    updateBatchBar();
    renderWall();
  });

  let batchBusy = false;
  async function runBatch(action, extra = {}, triggerBtn = null) {
    if (batchBusy) return;
    const ids = [...state.selectedIds];
    if (!ids.length) {
      showToast("请先勾选至少一个稿件");
      return;
    }
    const barControls = [...$("batchBar").querySelectorAll("button, select")].filter(
      (el) => el !== triggerBtn,
    );
    const countEl = $("batchCountText");
    const prevCountText = countEl.textContent;
    batchBusy = true;
    try {
      await runButtonAction(
        triggerBtn,
        async () => {
          if (!triggerBtn) {
            countEl.innerHTML = `<span class="loading-inline" style="color:inherit;"><progress class="dd-spinner" aria-hidden="true"></progress><span>正在处理 ${ids.length} 项…</span></span>`;
          }
          await api.batchItems(state.project.slug, { ids, action, ...extra });
          state.selectedIds.clear();
          updateBatchBar();
          await loadAndRenderProject(state.project.slug);
          showToast(`批量操作完成（${ids.length} 项）`);
        },
        { busyText: "处理中…", disableEls: barControls },
      );
    } catch (err) {
      countEl.textContent = prevCountText;
      showToast(err.message || "批量操作失败，请重试");
    } finally {
      batchBusy = false;
    }
  }

  $("batchHideBtn").addEventListener("click", (e) => runBatch("hide", {}, e.currentTarget));
  $("batchUnhideBtn").addEventListener("click", (e) => runBatch("unhide", {}, e.currentTarget));
  $("batchStageSelect").addEventListener("change", async (e) => {
    const stage = e.target.value;
    e.target.value = "";
    if (!stage) return;
    await runBatch("set_stage", { stage });
  });
  $("batchTagBtn").addEventListener("click", async (e) => {
    if (batchBusy) return;
    const tag = prompt("输入要批量添加的标签：");
    if (!tag || !tag.trim()) return;
    await runBatch("add_tag", { tag: tag.trim() }, e.currentTarget);
  });
  $("batchDeleteBtn").addEventListener("click", async (e) => {
    if (batchBusy || !state.selectedIds.size) return;
    if (!confirm(`确定永久删除所选 ${state.selectedIds.size} 件稿件并释放 R2 空间吗？`)) return;
    await runBatch("delete", {}, e.currentTarget);
  });

  // Global keyboard shortcuts (outside modals)
  document.addEventListener("keydown", (e) => {
    const tag = e.target?.tagName || "";
    const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    if (typing) return;
    if (e.shiftKey && (e.key === "A" || e.key === "a") && !$("lightbox").open) {
      e.preventDefault();
      openAuthorLogin();
    } else if (e.key === "/" && !$("lightbox").open && !$("viewProject").hidden) {
      e.preventDefault();
      searchInput.focus();
    }
  });

  window.addEventListener("popstate", () => renderRoute());
}

async function bootstrap() {
  loadLocalPrefs();
  configureWallHandlers({
    navigate,
    openLightboxWithList,
    reloadProject: () => loadAndRenderProject(state.project.slug),
  });
  initLightbox(renderDrawerContent);
  initDrawer((item) => openLightboxWithList([item], 0));
  initUpload(() => loadAndRenderProject(state.project.slug));
  bindGlobalUi();
  await renderRoute();
}

bootstrap();
