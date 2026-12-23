import { getItemComments, state } from "./state.js";
import { $, COMMENT_TAGS, copyText, escapeHtml, mediaPair, showToast, STAGE_META } from "./utils.js";

let openItemCb = () => {};

function sketchStorageKey() {
  return `dd_sketchpad_${state.project?.slug || "default"}`;
}

export function renderDrawerContent() {
  if (!state.project) return;
  const brief = state.project.brief || {};
  const briefEl = $("tabBrief");
  briefEl.innerHTML = "";

  const sections = Array.isArray(brief.sections) ? brief.sections : [];
  const routes = Array.isArray(brief.routes) ? brief.routes : [];

  if (!sections.length && !routes.length) {
    briefEl.innerHTML = `<div class="field-hint">当前项目尚未配置需求红线与设计路线（可通过 API / CLI 导入 <code>brief</code>）。</div>`;
  } else {
    for (const sec of sections) {
      const block = document.createElement("div");
      block.className = "brief-block";
      block.innerHTML = `<h4>${escapeHtml(sec.title || "")}</h4>`;
      if (Array.isArray(sec.bullets) && sec.bullets.length) {
        const ul = document.createElement("ul");
        for (const b of sec.bullets) {
          const li = document.createElement("li");
          if (typeof b === "string") li.textContent = b;
          else li.innerHTML = `${b.lead ? `<strong>${escapeHtml(b.lead)}</strong>` : ""}${escapeHtml(b.text || "")}`;
          ul.appendChild(li);
        }
        block.appendChild(ul);
      }
      briefEl.appendChild(block);
    }
    for (const r of routes) {
      const card = document.createElement("div");
      card.className = "route-card";
      card.innerHTML = `<strong>${escapeHtml(r.title || "")}</strong><p>${escapeHtml(r.desc || "")}</p>`;
      briefEl.appendChild(card);
    }
  }

  try {
    $("sketchPad").value = localStorage.getItem(sketchStorageKey()) || "";
  } catch {
    $("sketchPad").value = "";
  }

  const tracked = state.items.filter(
    (it) =>
      (state.showHidden || !it.isHidden) &&
      (it.isStarred || it.rating > 0 || it.description || getItemComments(it.id).length > 0),
  );
  $("savedBadge").textContent = String(tracked.length);

  const listEl = $("savedList");
  listEl.innerHTML = "";
  if (!tracked.length) {
    listEl.innerHTML = `<div class="field-hint">暂无精选、已打分、有说明或有点评的稿件。</div>`;
    return;
  }

  for (const it of tracked) {
    const cmts = getItemComments(it.id).length;
    const div = document.createElement("div");
    div.className = "saved-item";
    div.innerHTML = `
      <img src="${escapeHtml(mediaPair(it, "thumb").primary)}" alt="" />
      <div class="saved-item-text">
        <div class="saved-item-title">${it.isStarred ? "★ " : ""}[${STAGE_META[it.stage]?.short || it.stage}] ${escapeHtml(it.title)}</div>
        <div class="saved-item-note">${[it.rating ? `${it.rating}★` : "", cmts ? `💬 ${cmts}` : "", it.description].filter(Boolean).join(" · ")}</div>
      </div>
    `;
    div.addEventListener("click", () => {
      closeDrawer();
      openItemCb(it);
    });
    listEl.appendChild(div);
  }
}

function buildMarkdownReport() {
  const p = state.project;
  const lines = [
    `# ${p.title} · 设计演进与评审记录`,
    "",
    `导出时间：${new Date().toLocaleString("zh-CN")}`,
    `项目链接：${location.origin}/p/${p.slug}`,
    "",
  ];
  const padText = $("sketchPad").value.trim();
  if (padText) {
    lines.push("## 一、草图构思便签", "", padText, "");
  }
  const items = state.items.filter((it) => state.showHidden || !it.isHidden);
  if (items.length) {
    lines.push("## 二、稿件与评审汇总", "");
    for (const it of items) {
      const star = it.isStarred ? "★ " : "";
      const rate = it.rating ? ` [${it.rating}/5★]` : "";
      lines.push(`### ${star}[${STAGE_META[it.stage]?.label || it.stage}] ${it.title}${rate}`);
      if (it.description) lines.push(`- **设计说明**：${it.description.replace(/\n/g, " ")}`);
      const refs = state.relations.filter(
        (r) => r.targetItemId === it.id && r.relationType === "inspired_by",
      );
      if (refs.length) {
        const refNames = refs
          .map((r) => {
            const src = state.items.find((x) => x.id === r.sourceItemId);
            const t = (r.relationTags || []).join("/");
            return src ? `${src.title}${t ? `(${t})` : ""}` : "";
          })
          .filter(Boolean);
        if (refNames.length) lines.push(`- **参考点子**：${refNames.join("、")}`);
      }
      const cmts = getItemComments(it.id);
      if (cmts.length) {
        lines.push(`- **点评记录（${cmts.length} 条）**：`);
        for (const c of cmts) {
          const pos = typeof c.x === "number" ? `定位 (${c.x}%, ${c.y}%)` : "整体";
          const tag = COMMENT_TAGS[c.tag]?.short || "";
          const done = c.resolved ? "（已处理）" : "";
          lines.push(`  - ${pos} [${tag}] **${c.author}**：${c.text.replace(/\n/g, " ")}${done}`);
        }
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

export function openDrawer(tab) {
  $("drawer").classList.add("open");
  $("drawerBackdrop").classList.add("open");
  if (tab) switchTab(tab);
  renderDrawerContent();
}

export function closeDrawer() {
  $("drawer").classList.remove("open");
  $("drawerBackdrop").classList.remove("open");
}

function switchTab(tab) {
  document.querySelectorAll(".drawer-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  $("tabBrief").hidden = tab !== "brief";
  $("tabNotes").hidden = tab !== "notes";
}

export function initDrawer(onOpenItem) {
  openItemCb = onOpenItem;
  $("drawerBtn").addEventListener("click", () => openDrawer());
  $("drawerClose").addEventListener("click", closeDrawer);
  $("drawerBackdrop").addEventListener("click", closeDrawer);

  document.querySelectorAll(".drawer-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  $("sketchPad").addEventListener("input", () => {
    try {
      localStorage.setItem(sketchStorageKey(), $("sketchPad").value);
    } catch {
      // ignore
    }
  });

  $("copyNotesBtn").addEventListener("click", () => {
    copyText(buildMarkdownReport(), "已复制 Markdown 评审报告");
  });

  $("exportNotesBtn").addEventListener("click", () => {
    const blob = new Blob([buildMarkdownReport()], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `draftdrop-${state.project?.slug || "review"}.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("已导出 Markdown 报告");
  });

  $("exportJsonBtn").addEventListener("click", () => {
    const payload = {
      version: 3,
      exportedAt: new Date().toISOString(),
      project: state.project,
      items: state.items,
      relations: state.relations,
      comments: state.comments,
      sketchPad: $("sketchPad").value,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `draftdrop-${state.project?.slug || "backup"}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("已导出 JSON 备份");
  });
}
