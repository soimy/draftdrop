import { api } from "./api.js";
import { $, escapeHtml, formatDate, runButtonAction, showToast } from "./utils.js";

function isDefaultMark(mark) {
  const m = String(mark || "").trim().toLowerCase();
  return !m || m === "draftdrop";
}

function renderGateMark(mark) {
  if (isDefaultMark(mark)) {
    return `<span class="dd-mark-badge" aria-hidden="true"><span class="dd-logo-mark" style="--logo-size:22px"></span></span>`;
  }
  return `<span class="brand-mark">${escapeHtml(mark)}</span>`;
}

function renderGateColophon(mark) {
  if (isDefaultMark(mark)) return "";
  return `<a href="/" class="gate-colophon" aria-label="Powered by DraftDrop"><span class="dd-logo-wide" style="--logo-h:16px" aria-hidden="true"></span></a>`;
}

export function renderPinGate({ slug, projectMeta, requestedPath, onUnlocked, onOpenAuthorLogin }) {
  const root = $("viewGate");
  root.hidden = false;
  root.innerHTML = `
    <div class="gate-card">
      <div class="gate-brand">
        ${renderGateMark(projectMeta?.mark)}
        <div>
          <h1 class="gate-title">${escapeHtml(projectMeta?.title || "受保护的设计项目")}</h1>
          ${projectMeta?.subtitle ? `<p class="gate-sub">${escapeHtml(projectMeta.subtitle)}</p>` : ""}
        </div>
      </div>

      <form id="pinGateForm" novalidate>
        <p class="gate-sub" style="margin-bottom:12px;">请输入 4 位数字访问码（PIN）继续查看</p>
        <div class="pin-row" id="pinDigitsRow">
          <input class="pin-digit" inputmode="numeric" pattern="[0-9]" maxlength="1" aria-label="第 1 位" autocomplete="one-time-code" />
          <input class="pin-digit" inputmode="numeric" pattern="[0-9]" maxlength="1" aria-label="第 2 位" />
          <input class="pin-digit" inputmode="numeric" pattern="[0-9]" maxlength="1" aria-label="第 3 位" />
          <input class="pin-digit" inputmode="numeric" pattern="[0-9]" maxlength="1" aria-label="第 4 位" />
        </div>
        <div id="pinStatus" class="gate-status" role="alert" style="margin-top:10px;"></div>
        <button id="pinSubmitBtn" type="submit" class="icon-btn primary" style="width:100%;height:38px;margin-top:6px;">验证并进入</button>
      </form>

      <div id="reqToggleWrap">
        <div class="gate-divider" style="margin-bottom:12px;"></div>
        <div class="gate-footer-links">
          <button id="showReqFormBtn" type="button" class="link-btn">没有访问码？输入邮箱向作者申请</button>
          <button id="gateAuthorBtn" type="button" class="link-btn">作者登录</button>
        </div>
      </div>

      <form id="accessReqForm" hidden novalidate style="display:flex;flex-direction:column;gap:10px;">
        <div class="gate-divider"></div>
        <div class="field">
          <label for="reqEmailInput">你的邮箱</label>
          <input id="reqEmailInput" class="input" type="email" required autocomplete="email" placeholder="you@example.com" />
          <span class="field-error">请输入有效的邮箱地址</span>
        </div>
        <div class="field">
          <label for="reqNoteInput">简短说明（可选，例如你的称呼或评审目的）</label>
          <input id="reqNoteInput" class="input" type="text" maxlength="200" placeholder="例如：甲方市场部，看初期草图方案" />
        </div>
        <!-- Honeypot field -->
        <div class="visually-hidden" aria-hidden="true">
          <label for="reqWebsiteHp">Website</label>
          <input id="reqWebsiteHp" type="text" tabindex="-1" autocomplete="off" />
        </div>
        <div id="reqStatus" class="gate-status" role="status"></div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button id="cancelReqBtn" type="button" class="icon-btn">返回输入 PIN</button>
          <button id="submitReqBtn" type="submit" class="icon-btn accent">发送访问申请</button>
        </div>
      </form>
    </div>
    ${renderGateColophon(projectMeta?.mark)}
  `;

  const inputs = [...root.querySelectorAll(".pin-digit")];
  const pinForm = $("pinGateForm");
  const pinStatus = $("pinStatus");
  const pinSubmitBtn = $("pinSubmitBtn");

  const getPin = () => inputs.map((el) => el.value.replace(/\D/g, "")).join("");

  function submitPin() {
    const pin = getPin();
    if (pin.length !== 4) {
      pinStatus.className = "gate-status";
      pinStatus.textContent = "请输入完整的 4 位数字访问码";
      return;
    }
    return runButtonAction(
      pinSubmitBtn,
      async () => {
        pinStatus.textContent = "";
        try {
          await api.unlockProject(slug, pin);
          showToast("验证通过");
          await onUnlocked();
        } catch (err) {
          pinStatus.className = "gate-status";
          pinStatus.textContent =
            err.status === 429
              ? "尝试次数过多，请稍后再试"
              : err.status === 401
                ? "访问码不正确，请检查后重试"
                : err.message;
          inputs.forEach((el) => (el.value = ""));
          queueMicrotask(() => inputs[0].focus());
        }
      },
      { busyText: "验证中…", disableEls: inputs },
    );
  }

  inputs.forEach((input, idx) => {
    input.addEventListener("input", () => {
      const digits = input.value.replace(/\D/g, "");
      if (digits.length > 1) {
        digits.slice(0, 4).split("").forEach((d, i) => {
          if (inputs[i]) inputs[i].value = d;
        });
        inputs[Math.min(3, digits.length - 1)].focus();
      } else {
        input.value = digits;
        if (digits && idx < 3) inputs[idx + 1].focus();
      }
      if (getPin().length === 4) submitPin();
    });

    input.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && !input.value && idx > 0) {
        inputs[idx - 1].focus();
        inputs[idx - 1].value = "";
      }
    });

    input.addEventListener("paste", (e) => {
      const pasted = (e.clipboardData?.getData("text") || "").replace(/\D/g, "");
      if (pasted.length >= 4) {
        e.preventDefault();
        pasted.slice(0, 4).split("").forEach((d, i) => (inputs[i].value = d));
        submitPin();
      }
    });
  });

  inputs[0].focus();

  pinForm.addEventListener("submit", (e) => {
    e.preventDefault();
    submitPin();
  });

  const reqForm = $("accessReqForm");
  const reqToggleWrap = $("reqToggleWrap");
  $("showReqFormBtn").addEventListener("click", () => {
    reqForm.hidden = false;
    reqToggleWrap.hidden = true;
    $("reqEmailInput").focus();
  });
  $("cancelReqBtn").addEventListener("click", () => {
    reqForm.hidden = true;
    reqToggleWrap.hidden = false;
    inputs[0].focus();
  });
  $("gateAuthorBtn").addEventListener("click", onOpenAuthorLogin);

  reqForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const emailEl = $("reqEmailInput");
    const noteEl = $("reqNoteInput");
    const statusEl = $("reqStatus");
    const btn = $("submitReqBtn");
    if (!emailEl.checkValidity()) {
      emailEl.reportValidity();
      return;
    }
    runButtonAction(
      btn,
      async () => {
        statusEl.textContent = "";
        try {
          await api.requestAccess(slug, {
            email: emailEl.value.trim(),
            note: noteEl.value.trim(),
            website: $("reqWebsiteHp").value,
            requestedPath,
          });
          statusEl.className = "gate-status ok";
          statusEl.textContent = "申请已发送至作者邮箱，请留意回复。";
          emailEl.value = "";
          noteEl.value = "";
        } catch (err) {
          statusEl.className = "gate-status";
          statusEl.textContent =
            err.status === 429 ? "你刚刚已发送过申请，请稍后再试" : err.message;
        }
      },
      { busyText: "发送中…", disableEls: [emailEl, noteEl, $("cancelReqBtn")] },
    );
  });
}

export function renderExpiredGate({ projectMeta, onOpenAuthorLogin }) {
  const root = $("viewGate");
  root.hidden = false;
  root.innerHTML = `
    <div class="gate-card">
      <div class="gate-brand">
        ${renderGateMark(projectMeta?.mark)}
        <div>
          <h1 class="gate-title">${escapeHtml(projectMeta?.title || "分享链接已过期")}</h1>
          <p class="gate-sub">该项目对外分享已于 ${projectMeta?.expiresAt ? formatDate(projectMeta.expiresAt) : "此前"} 到期</p>
        </div>
      </div>
      <p class="gate-sub">外部访客现已无法访问本项目。如果你是作者，请登录作者模式续期或导出备份。</p>
      <div class="gate-footer-links">
        <a href="/" class="link-btn">返回首页</a>
        <button id="expiredAuthorBtn" type="button" class="icon-btn primary">作者登录续期</button>
      </div>
    </div>
    ${renderGateColophon(projectMeta?.mark)}
  `;
  $("expiredAuthorBtn").addEventListener("click", onOpenAuthorLogin);
}

export function renderNotFoundGate({ slug, onOpenAuthorLogin }) {
  const root = $("viewGate");
  root.hidden = false;
  root.innerHTML = `
    <div class="gate-card">
      <div class="gate-brand">
        <span class="dd-logo-wide" style="--logo-h:38px" role="img" aria-label="DraftDrop"></span>
      </div>
      <h1 class="gate-title">找不到项目</h1>
      <p class="gate-sub">链接 <code>/p/${escapeHtml(slug)}</code> 对应的项目不存在或已被清理。</p>
      <div class="gate-footer-links">
        <a href="/" class="link-btn">返回首页</a>
        <button id="nfAuthorBtn" type="button" class="link-btn">作者登录</button>
      </div>
    </div>
  `;
  $("nfAuthorBtn").addEventListener("click", onOpenAuthorLogin);
}
