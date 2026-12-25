import { api } from "./api.js";
import { state } from "./state.js";
import {
  $,
  copyText,
  daysUntil,
  escapeHtml,
  formatBytes,
  formatDate,
  formatTime,
  runButtonAction,
  showToast,
} from "./utils.js";

function isDefaultMark(mark) {
  const m = String(mark || "").trim().toLowerCase();
  return !m || m === "draftdrop";
}

export async function renderHomeView({ navigate, onOpenAuthorLogin, onAuthChanged }) {
  const root = $("viewHome");
  root.hidden = false;

  if (!state.auth.authenticated || state.auth.scope !== "admin") {
    root.innerHTML = `
      <div class="center-shell">
        <div class="gate-card hero-card">
          <div class="hero-stage">
            <div class="hero-logo-frame">
              <span class="dd-logo-wide" style="--logo-h:76px" role="img" aria-label="DraftDrop"></span>
              <span class="hero-pin-dot" aria-hidden="true"></span>
            </div>
          </div>
          <div class="hero-body">
            <div class="hero-heading">
              <h1 class="gate-title">设计稿投递与演进评审</h1>
              <p class="gate-sub">轻量多项目设计墙 · 默认 PIN 防爬虫保护</p>
            </div>

            <form id="jumpProjectForm" style="display:flex;flex-direction:column;gap:10px;" novalidate>
              <div class="field">
                <label for="jumpSlugInput">输入项目短码或链接直达</label>
                <input id="jumpSlugInput" class="input" type="text" required placeholder="例如：k7m9x2qp 或 /p/k7m9x2qp/sketches" />
              </div>
              <button type="submit" class="icon-btn primary" style="height:38px;">打开项目</button>
            </form>

            <div class="gate-divider"></div>
            <div class="gate-footer-links">
              <span>创作者 / Agent 管理入口</span>
              <button id="homeAuthorBtn" type="button" class="icon-btn sm">🔑 作者登录</button>
            </div>
          </div>
        </div>
      </div>
    `;

    $("jumpProjectForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const raw = $("jumpSlugInput").value.trim();
      if (!raw) return;
      const m = raw.match(/\/p\/([^?#]+)/);
      if (m) {
        navigate(`/p/${m[1]}`);
      } else {
        navigate(`/p/${raw.replace(/^\/+/, "")}`);
      }
    });
    $("homeAuthorBtn").addEventListener("click", onOpenAuthorLogin);
    return;
  }

  root.innerHTML = `<div class="dash-wrap"><p class="loading-inline"><progress class="dd-spinner" aria-hidden="true"></progress><span>正在加载项目控制台…</span></p></div>`;
  try {
    const data = await api.listProjects();
    state.projects = data.projects || [];
    state.globalStorage = data.storage;
  } catch (err) {
    root.innerHTML = `<div class="dash-wrap"><p class="gate-status">加载失败：${escapeHtml(err.message)}</p></div>`;
    return;
  }

  const st = state.globalStorage || { totalBytes: 0, warnBytes: 7e9, hardCapBytes: 8.5e9, level: "ok" };
  const pct = Math.min(100, (st.totalBytes / st.hardCapBytes) * 100);
  const fillCls = st.level === "full" ? "full" : st.level === "warn" ? "warn" : "";

  root.innerHTML = `
    <div class="dash-wrap">
      <header class="dash-header">
        <div class="brand">
          <span class="dd-logo-wide" style="--logo-h:40px" role="img" aria-label="DraftDrop"></span>
          <div>
            <h1 class="brand-title">项目管理台</h1>
            <span class="brand-sub">共 ${state.projects.length} 个独立隔离项目</span>
          </div>
        </div>
        <div class="controls">
          <button id="dashNewProjBtn" class="icon-btn accent" type="button">+ 新建项目</button>
          <button id="dashKeysBtn" class="icon-btn" type="button">API Keys</button>
          <button id="dashMaintBtn" class="icon-btn" type="button" title="立即执行过期清理与容量对账">执行清理</button>
          <button id="dashLogoutBtn" class="icon-btn" type="button">退出作者</button>
        </div>
      </header>

      <section class="storage-bar-card">
        <div class="storage-bar-head">
          <strong>R2 空间安全水位（Cloudflare 10 GB Free 上限）</strong>
          <span>
            已用 <strong>${formatBytes(st.totalBytes)}</strong> / 8.5 GB 硬熔断（7.0 GB 预警）
            ${st.level === "warn" ? " · ⚠ 接近上限，建议清理过期项目" : ""}
            ${st.level === "full" ? " · ⛔ 已触发熔断，暂停新上传" : ""}
          </span>
        </div>
        <div class="storage-track">
          <div class="storage-fill ${fillCls}" style="width:${pct.toFixed(2)}%"></div>
        </div>
      </section>

      <section id="dashProjGrid" class="proj-grid"></section>
    </div>
  `;

  const grid = $("dashProjGrid");
  if (!state.projects.length) {
    grid.innerHTML = `<div class="empty-state">还没有项目。点击右上角 <strong>+ 新建项目</strong> 创建首个隔离设计墙。</div>`;
  } else {
    for (const p of state.projects) {
      const remDays = daysUntil(p.expiresAt);
      const statusLabel =
        p.status === "purged"
          ? "已清理"
          : p.status === "expired" || remDays <= 0
            ? "已过期"
            : `剩余 ${remDays} 天`;
      const statusCls =
        p.status === "purged"
          ? "purged"
          : p.status === "expired" || remDays <= 0
            ? "expired"
            : "active";

      const card = document.createElement("article");
      card.className = "proj-card";
      card.innerHTML = `
        <div class="proj-card-head">
          <div>
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
              ${
                isDefaultMark(p.mark)
                  ? `<span class="dd-mark-badge sm" aria-hidden="true"><span class="dd-logo-mark" style="--logo-size:17px"></span></span>`
                  : `<span class="brand-mark" style="height:22px;font-size:11px;padding:0 7px;">${escapeHtml(p.mark)}</span>`
              }
              <h2 class="proj-card-title">${escapeHtml(p.title)}</h2>
            </div>
            <div class="field-hint">${escapeHtml(p.subtitle || `/p/${p.slug}`)}</div>
          </div>
          <span class="status-pill ${statusCls}">${statusLabel}</span>
        </div>

        <div class="proj-meta">
          <span>/p/${escapeHtml(p.slug)}</span>
          <span>PIN: <strong>${p.pinRequired ? escapeHtml(p.pinCode) : "关闭"}</strong></span>
          <span>${p.itemCount} 稿件${p.hiddenCount ? ` (${p.hiddenCount} 隐藏)` : ""}</span>
          <span>${formatBytes(p.storageBytes)}</span>
          ${p.isProtected ? "<span>🔒 长期保护</span>" : ""}
        </div>

        <div class="proj-actions">
          <button type="button" class="icon-btn sm primary" data-act="open">进入</button>
          <button type="button" class="icon-btn sm" data-act="open-sketches">草稿区</button>
          <button type="button" class="icon-btn sm" data-act="copy-share">复制分享</button>
          <button type="button" class="icon-btn sm" data-act="edit">设置</button>
          ${p.pendingAccessRequests ? `<button type="button" class="icon-btn sm accent" data-act="reqs">申请 (${p.pendingAccessRequests})</button>` : `<button type="button" class="icon-btn sm" data-act="reqs">申请</button>`}
          <button type="button" class="icon-btn sm" data-act="extend">+30天</button>
          ${p.status !== "purged" ? `<button type="button" class="icon-btn sm danger" data-act="purge">清图</button>` : ""}
          <button type="button" class="icon-btn sm danger" data-act="delete">删除</button>
        </div>
      `;

      card.addEventListener("click", async (e) => {
        const btn = e.target.closest("[data-act]");
        if (!btn) return;
        const act = btn.dataset.act;
        if (act === "open") {
          navigate(`/p/${p.slug}`);
        } else if (act === "open-sketches") {
          navigate(`/p/${p.slug}/sketches`);
        } else if (act === "copy-share") {
          const url = `${location.origin}/p/${p.slug}`;
          const text = p.pinRequired
            ? `${p.title}\n链接：${url}\n访问码（PIN）：${p.pinCode}`
            : `${p.title}\n链接：${url}`;
          await copyText(text, "已复制分享链接与 PIN");
        } else if (act === "edit") {
          openProjectDialog(p, () => renderHomeView({ navigate, onOpenAuthorLogin, onAuthChanged }));
        } else if (act === "reqs") {
          openRequestsDialog(p);
        } else if (act === "extend") {
          await runButtonAction(
            btn,
            async () => {
              try {
                await api.updateProject(p.slug, { extendDays: 30 });
                showToast("已续期 30 天");
                await renderHomeView({ navigate, onOpenAuthorLogin, onAuthChanged });
              } catch (err) {
                showToast(err.message || "续期失败，请重试");
              }
            },
            { busyText: "续期中…" },
          );
        } else if (act === "purge") {
          if (btn.classList.contains("is-busy")) return;
          if (!confirm(`确定清理「${p.title}」在 R2 中的全部图片释放空间吗？此操作不可撤销。`)) return;
          await runButtonAction(
            btn,
            async () => {
              try {
                await api.deleteProject(p.slug, "purge");
                showToast("已释放该项目 R2 空间");
                await renderHomeView({ navigate, onOpenAuthorLogin, onAuthChanged });
              } catch (err) {
                showToast(err.message || "清理失败，请重试");
              }
            },
            { busyText: "清理中…" },
          );
        } else if (act === "delete") {
          if (btn.classList.contains("is-busy")) return;
          if (!confirm(`确定彻底删除项目「${p.title}」及其全部图片与评论吗？`)) return;
          await runButtonAction(
            btn,
            async () => {
              try {
                await api.deleteProject(p.slug, "delete");
                showToast("项目已删除");
                await renderHomeView({ navigate, onOpenAuthorLogin, onAuthChanged });
              } catch (err) {
                showToast(err.message || "删除失败，请重试");
              }
            },
            { busyText: "删除中…" },
          );
        }
      });

      grid.appendChild(card);
    }
  }

  $("dashNewProjBtn").addEventListener("click", () => {
    openProjectDialog(null, () => renderHomeView({ navigate, onOpenAuthorLogin, onAuthChanged }));
  });
  $("dashKeysBtn").addEventListener("click", () => openKeysDialog(state.projects));
  const maintBtn = $("dashMaintBtn");
  maintBtn.addEventListener("click", () =>
    runButtonAction(
      maintBtn,
      async () => {
        try {
          const res = await api.runMaintenance();
          const s = res.summary;
          showToast(`清理完成：过期 ${s.markedExpired}，释放 ${s.purgedProjects} 项目 / ${s.purgedObjects + s.orphansDeleted} 对象`);
          await renderHomeView({ navigate, onOpenAuthorLogin, onAuthChanged });
        } catch (err) {
          showToast(err.message || "清理执行失败，请重试");
        }
      },
      { busyText: "清理中…" },
    ),
  );
  const logoutBtn = $("dashLogoutBtn");
  logoutBtn.addEventListener("click", () =>
    runButtonAction(
      logoutBtn,
      async () => {
        try {
          await api.logoutSession();
          state.auth = { authenticated: false, scope: null, projectId: null };
          showToast("已退出作者模式");
          await onAuthChanged();
        } catch (err) {
          showToast(err.message || "退出失败，请重试");
        }
      },
      { busyText: "退出中…" },
    ),
  );
}

export function openProjectDialog(project, onSaved) {
  const dialog = $("projectDialog");
  const form = $("projectForm");
  const isEdit = Boolean(project);
  $("projectDialogTitle").textContent = isEdit ? `项目设置 · ${project.title}` : "新建设计项目";

  form.innerHTML = `
    <div class="form-grid-2">
      <div class="field">
        <label for="pfTitle">项目标题</label>
        <input id="pfTitle" class="input" type="text" required value="${escapeHtml(project?.title || "")}" placeholder="如：致训品牌 LOGO 演进" />
      </div>
      <div class="field">
        <label for="pfMark">品牌角标</label>
        <input id="pfMark" class="input" type="text" value="${escapeHtml(project?.mark || "DraftDrop")}" maxlength="32" />
      </div>
    </div>

    <div class="form-grid-2">
      <div class="field">
        <label for="pfSubtitle">副标题（可选）</label>
        <input id="pfSubtitle" class="input" type="text" value="${escapeHtml(project?.subtitle || "")}" placeholder="品牌设计演进与评审" />
      </div>
      ${
        isEdit
          ? `<div class="field">
               <label>短链接</label>
               <input class="input" type="text" value="/p/${escapeHtml(project.slug)}" disabled />
             </div>`
          : `<div class="field">
               <label for="pfSlug">自定义短码（留空自动生成 8 位随机码）</label>
               <input id="pfSlug" class="input" type="text" pattern="[a-z0-9][a-z0-9-]{2,47}" placeholder="留空自动生成，防遍历更安全" />
             </div>`
      }
    </div>

    <div class="form-grid-2">
      <div class="field">
        <label for="pfPin">4 位访问码 PIN（${isEdit ? "修改后会作废旧访客 Cookie" : "留空自动随机生成"}）</label>
        <input id="pfPin" class="input" type="text" inputmode="numeric" pattern="\\d{4}" maxlength="4" value="${escapeHtml(project?.pinCode || "")}" placeholder="4 位数字，如 4829" />
      </div>
      <div class="field">
        <label for="pfExpiry">${isEdit ? "到期日期（或点下方续期）" : "初始有效期（天）"}</label>
        ${
          isEdit
            ? `<input id="pfExpiry" class="input" type="date" value="${formatDate(project.expiresAt)}" />`
            : `<input id="pfExpiry" class="input" type="number" min="1" max="3650" value="30" />`
        }
      </div>
    </div>

    <div class="form-grid-2">
      <div class="field">
        <label for="pfGrace">过期后 R2 自动清理宽限期（天）</label>
        <input id="pfGrace" class="input" type="number" min="0" max="365" value="${project?.purgeGraceDays ?? 14}" />
      </div>
      <div class="field" style="justify-content:center;gap:8px;">
        <label class="check-row"><input id="pfPinReq" type="checkbox" ${project ? (project.pinRequired ? "checked" : "") : "checked"} /> 启用 4 位 PIN 防爬虫门禁</label>
        <label class="check-row"><input id="pfGuestCmt" type="checkbox" ${project?.allowGuestComments ? "checked" : ""} /> 允许外部访客发表评论</label>
        <label class="check-row"><input id="pfProtected" type="checkbox" ${project?.isProtected ? "checked" : ""} /> 长期保护（免于 Cron 自动清理）</label>
      </div>
    </div>

    <div id="pfError" class="gate-status"></div>

    <div class="modal-foot" style="padding:0;border:0;">
      ${isEdit ? `<button id="pfRotatePin" type="button" class="icon-btn">随机换 PIN</button>` : ""}
      <button type="button" class="icon-btn" data-close-dialog>取消</button>
      <button type="submit" class="icon-btn primary">${isEdit ? "保存设置" : "创建项目"}</button>
    </div>
  `;

  form.querySelectorAll("[data-close-dialog]").forEach((b) => b.addEventListener("click", () => dialog.close()));

  if (isEdit) {
    const rotateBtn = $("pfRotatePin");
    rotateBtn.addEventListener("click", () =>
      runButtonAction(
        rotateBtn,
        async () => {
          try {
            const res = await api.updateProject(project.slug, { rotatePin: true });
            $("pfPin").value = res.project.pinCode;
            showToast(`已轮换新 PIN：${res.project.pinCode}`);
            if (onSaved) await onSaved(res.project);
          } catch (err) {
            showToast(err.message || "轮换 PIN 失败");
          }
        },
        { busyText: "更换中…" },
      ),
    );
  }

  form.onsubmit = (e) => {
    e.preventDefault();
    const submitBtn = form.querySelector('[type="submit"]');
    const errEl = $("pfError");
    errEl.textContent = "";
    const title = $("pfTitle").value.trim();
    if (!title) {
      errEl.textContent = "请输入项目标题";
      return;
    }

    const payload = {
      title,
      mark: $("pfMark").value.trim() || "DraftDrop",
      subtitle: $("pfSubtitle").value.trim(),
      pinRequired: $("pfPinReq").checked,
      allowGuestComments: $("pfGuestCmt").checked,
      isProtected: $("pfProtected").checked,
      purgeGraceDays: Number($("pfGrace").value) || 14,
    };

    const pinVal = $("pfPin").value.trim();
    if (pinVal && (!isEdit || pinVal !== project.pinCode)) {
      if (!/^\d{4}$/.test(pinVal)) {
        errEl.textContent = "PIN 必须是 4 位数字";
        return;
      }
      payload.pinCode = pinVal;
    }

    if (isEdit) {
      const d = $("pfExpiry").value;
      if (d) payload.expiresAt = new Date(`${d}T23:59:59`).getTime();
    } else {
      const slugVal = $("pfSlug").value.trim();
      if (slugVal) payload.slug = slugVal;
      payload.expiresInDays = Number($("pfExpiry").value) || 30;
    }

    runButtonAction(
      submitBtn,
      async () => {
        try {
          const res = isEdit
            ? await api.updateProject(project.slug, payload)
            : await api.createProject(payload);
          dialog.close();
          showToast(isEdit ? "项目设置已更新" : `已创建项目 /p/${res.project.slug}（PIN: ${res.project.pinCode}）`);
          if (onSaved) await onSaved(res.project);
        } catch (err) {
          errEl.textContent = err.message;
        }
      },
      { busyText: isEdit ? "保存中…" : "创建中…" },
    );
  };

  dialog.showModal();
}

export async function openKeysDialog(projects) {
  const dialog = $("keysDialog");
  const body = $("keysDialogBody");
  body.innerHTML = `<p class="loading-inline"><progress class="dd-spinner" aria-hidden="true"></progress><span>正在加载 API Keys…</span></p>`;
  dialog.showModal();

  async function refresh(newPlaintextKey = null) {
    let data;
    try {
      data = await api.listKeys();
    } catch (err) {
      body.innerHTML = `<p class="gate-status">加载失败：${escapeHtml(err.message)}</p>`;
      return;
    }
    const keys = data.keys || [];
    body.innerHTML = `
      ${
        newPlaintextKey
          ? `<div class="code-box">
               <div style="font-weight:700;margin-bottom:4px;">新密钥已生成（仅显示一次，请立即保存）：</div>
               <div>${escapeHtml(newPlaintextKey)}</div>
               <button id="copyNewKeyBtn" type="button" class="icon-btn sm primary" style="margin-top:8px;">复制密钥</button>
             </div>`
          : ""
      }

      <form id="createKeyForm" class="form-grid-2" style="align-items:end;padding-bottom:12px;border-bottom:1px solid var(--border);">
        <div class="field">
          <label for="ckName">名称备注</label>
          <input id="ckName" class="input" type="text" required placeholder="如：mac-cli / claude-agent" />
        </div>
        <div class="field">
          <label for="ckScope">权限范围</label>
          <select id="ckScope" class="select">
            <option value="project:upload">project:upload（仅上传，适合 Agent）</option>
            <option value="project:manage">project:manage（单项目全管理）</option>
            <option value="admin">admin（全局管理员）</option>
          </select>
        </div>
        <div class="field" id="ckProjWrap">
          <label for="ckProject">限定项目</label>
          <select id="ckProject" class="select">
            ${projects.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)} (/p/${escapeHtml(p.slug)})</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <button type="submit" class="icon-btn primary" style="height:36px;">签发新 Key</button>
        </div>
      </form>

      <div style="display:flex;flex-direction:column;gap:8px;">
        ${
          keys.length
            ? keys
                .map(
                  (k) => `
              <div class="key-row">
                <div>
                  <strong>${escapeHtml(k.name)}</strong>
                  <span class="field-hint" style="margin-left:6px;font-family:var(--font-mono);">${escapeHtml(k.keyPrefix)}…</span>
                  <div class="field-hint">${escapeHtml(k.scope)}${k.projectSlug ? ` · /p/${escapeHtml(k.projectSlug)}` : ""} · 创建 ${formatTime(k.createdAt)}${k.revokedAt ? " · 已吊销" : ""}</div>
                </div>
                ${
                  k.revokedAt
                    ? `<span class="status-pill purged">已吊销</span>`
                    : `<button type="button" class="icon-btn sm danger" data-revoke="${escapeHtml(k.id)}">吊销</button>`
                }
              </div>`,
                )
                .join("")
            : `<p class="field-hint">尚未签发子 Key（当前仅使用 MASTER_API_KEY）。</p>`
        }
      </div>
    `;

    if (newPlaintextKey) {
      $("copyNewKeyBtn").addEventListener("click", () => copyText(newPlaintextKey, "已复制 API Key"));
    }

    const scopeEl = $("ckScope");
    const projWrap = $("ckProjWrap");
    const syncProjVis = () => {
      projWrap.hidden = scopeEl.value === "admin";
    };
    scopeEl.addEventListener("change", syncProjVis);
    syncProjVis();

    $("createKeyForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const submitBtn = e.currentTarget.querySelector('[type="submit"]');
      const name = $("ckName").value.trim();
      if (!name) return;
      const scope = scopeEl.value;
      const payload = { name, scope };
      if (scope !== "admin") payload.projectId = $("ckProject").value;
      runButtonAction(
        submitBtn,
        async () => {
          try {
            const res = await api.createKey(payload);
            showToast("已签发新 API Key");
            await refresh(res.apiKey);
          } catch (err) {
            showToast(err.message);
          }
        },
        { busyText: "签发中…" },
      );
    });

    body.querySelectorAll("[data-revoke]").forEach((btn) => {
      btn.addEventListener("click", () =>
        runButtonAction(
          btn,
          async () => {
            try {
              await api.revokeKey(btn.dataset.revoke);
              showToast("已吊销密钥");
              await refresh();
            } catch (err) {
              showToast(err.message || "吊销失败，请重试");
            }
          },
          { busyText: "吊销中…" },
        ),
      );
    });
  }

  await refresh();
}

export async function openRequestsDialog(project) {
  const dialog = $("requestsDialog");
  const body = $("requestsDialogBody");
  $("requestsDialogTitle").textContent = `访问申请 · ${project.title} (PIN: ${project.pinCode})`;
  body.innerHTML = `<p class="loading-inline"><progress class="dd-spinner" aria-hidden="true"></progress><span>正在加载申请记录…</span></p>`;
  dialog.showModal();

  async function refresh() {
    let data;
    try {
      data = await api.listAccessRequests(project.slug);
    } catch (err) {
      body.innerHTML = `<p class="gate-status">加载失败：${escapeHtml(err.message)}</p>`;
      return;
    }
    const list = data.requests || [];
    if (!list.length) {
      body.innerHTML = `<p class="field-hint">暂无访客申请记录。</p>`;
      return;
    }
    body.innerHTML = list
      .map(
        (r) => `
      <div class="req-row">
        <div>
          <strong>${escapeHtml(r.email)}</strong>
          <span class="status-pill ${r.status === "handled" ? "active" : "expired"}" style="margin-left:6px;">${r.status === "handled" ? "已处理" : "待处理"}</span>
          <div class="field-hint">${escapeHtml(r.note || "无备注")} · ${formatTime(r.createdAt)} · ${r.emailSent ? "邮件已投递" : "仅站内记录"}</div>
        </div>
        <div class="controls">
          <button type="button" class="icon-btn sm" data-copy-reply="${escapeHtml(r.email)}">复制回复</button>
          <button type="button" class="icon-btn sm" data-toggle-req="${escapeHtml(r.id)}" data-next="${r.status === "handled" ? "pending" : "handled"}">${r.status === "handled" ? "重开" : "标记已处理"}</button>
        </div>
      </div>`,
      )
      .join("");

    body.querySelectorAll("[data-copy-reply]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const url = `${location.origin}/p/${project.slug}`;
        copyText(`你好，这是「${project.title}」的访问链接与访问码：\n链接：${url}\nPIN：${project.pinCode}`, "已复制回复文案");
      });
    });

    body.querySelectorAll("[data-toggle-req]").forEach((btn) => {
      btn.addEventListener("click", () =>
        runButtonAction(
          btn,
          async () => {
            try {
              await api.updateAccessRequest(project.slug, btn.dataset.toggleReq, btn.dataset.next);
              await refresh();
            } catch (err) {
              showToast(err.message || "更新失败，请重试");
            }
          },
          { busyText: "更新中…" },
        ),
      );
    });
  }

  await refresh();
}
