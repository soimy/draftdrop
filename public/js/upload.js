import { api } from "./api.js";
import { state } from "./state.js";
import { $, escapeHtml, formatBytes, runButtonAction, showToast, STAGE_META } from "./utils.js";

const ALLOWED_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/svg+xml"]);

let queuedFiles = [];
let onUploadedCallback = null;

async function readImageDimensions(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const dims = { width: img.naturalWidth || 0, height: img.naturalHeight || 0, img };
      resolve({ ...dims, revoke: () => URL.revokeObjectURL(url) });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ width: 0, height: 0, img: null, revoke: () => {} });
    };
    img.src = url;
  });
}

async function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}

async function prepareUploadPayload(file, keepOriginal) {
  if (file.type === "image/svg+xml") {
    const dims = await readImageDimensions(file);
    dims.revoke();
    return { mainFile: file, thumbFile: null, width: dims.width, height: dims.height };
  }

  const info = await readImageDimensions(file);
  if (!info.img || !info.width || !info.height) {
    info.revoke();
    return { mainFile: file, thumbFile: null, width: 0, height: 0 };
  }

  let mainFile = file;
  let width = info.width;
  let height = info.height;

  // Default WebP optimization for large PNG/JPG to stay well within 10 GB R2 Free Tier
  const maxEdge = 3840;
  const shouldOptimize =
    !keepOriginal &&
    (file.type === "image/png" || file.type === "image/jpeg") &&
    (file.size > 500 * 1024 || width > maxEdge || height > maxEdge);

  if (shouldOptimize) {
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    const tw = Math.max(1, Math.round(width * scale));
    const th = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = tw;
    canvas.height = th;
    canvas.getContext("2d").drawImage(info.img, 0, 0, tw, th);
    const blob = await canvasToBlob(canvas, "image/webp", 0.86);
    if (blob && blob.size < file.size) {
      const baseName = file.name.replace(/\.[^.]+$/, "") || "draft";
      mainFile = new File([blob], `${baseName}.webp`, { type: "image/webp" });
      width = tw;
      height = th;
    }
  }

  // Generate 800px WebP thumbnail for fast wall loading
  let thumbFile = null;
  if (Math.max(width, height) > 840) {
    const tScale = 800 / Math.max(width, height);
    const tw = Math.max(1, Math.round(width * tScale));
    const th = Math.max(1, Math.round(height * tScale));
    const tc = document.createElement("canvas");
    tc.width = tw;
    tc.height = th;
    tc.getContext("2d").drawImage(info.img, 0, 0, tw, th);
    const tBlob = await canvasToBlob(tc, "image/webp", 0.8);
    if (tBlob && tBlob.size < mainFile.size) {
      thumbFile = new File([tBlob], "thumb.webp", { type: "image/webp" });
    }
  }

  info.revoke();
  return { mainFile, thumbFile, width, height };
}

function renderQueueList() {
  const listEl = $("uploadList");
  if (!queuedFiles.length) {
    listEl.innerHTML = "";
    return;
  }
  listEl.innerHTML = queuedFiles
    .map(
      (entry, i) => `
    <div class="upload-row">
      <img src="${entry.previewUrl}" alt="" />
      <div class="upload-row-meta">
        <input class="input" style="height:28px;font-size:12px;" data-qtitle="${i}" value="${escapeHtml(entry.title)}" placeholder="稿件标题" />
        <div class="field-hint">${escapeHtml(entry.file.name)} · ${formatBytes(entry.file.size)}</div>
      </div>
      <button type="button" class="icon-btn sm" data-qdel="${i}">✕</button>
    </div>`,
    )
    .join("");

  listEl.querySelectorAll("[data-qtitle]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const idx = Number(inp.dataset.qtitle);
      if (queuedFiles[idx]) queuedFiles[idx].title = inp.value;
    });
  });
  listEl.querySelectorAll("[data-qdel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.qdel);
      const removed = queuedFiles.splice(idx, 1)[0];
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      renderQueueList();
    });
  });
}

function addFilesToQueue(fileList) {
  let added = 0;
  for (const f of fileList) {
    if (!ALLOWED_TYPES.has(f.type)) {
      showToast(`跳过不支持格式：${f.name}`);
      continue;
    }
    const title = f.name.replace(/\.[^.]+$/, "") || `稿件 ${queuedFiles.length + 1}`;
    queuedFiles.push({ file: f, title, previewUrl: URL.createObjectURL(f) });
    added += 1;
  }
  if (added) renderQueueList();
}

function clearQueue() {
  for (const q of queuedFiles) URL.revokeObjectURL(q.previewUrl);
  queuedFiles = [];
  renderQueueList();
}

export function openUploadDialog(initialFiles = []) {
  if (!state.project || !state.role.canUpload) return;
  const dialog = $("uploadDialog");

  // Default stage aligned with active section
  const stageEl = $("uploadStage");
  if (state.route.section === "references") stageEl.value = "reference";
  else if (state.route.section === "sketches") stageEl.value = "sketch";
  else stageEl.value = "draft";

  // Populate parent & reference selectors
  const nonRefs = state.items.filter((i) => i.stage !== "reference");
  const refs = state.items.filter((i) => i.stage === "reference");
  $("uploadParent").innerHTML =
    `<option value="">无（独立新稿）</option>` +
    nonRefs
      .map(
        (i) =>
          `<option value="${escapeHtml(i.id)}">[${STAGE_META[i.stage]?.short || i.stage}] ${escapeHtml(i.title)}</option>`,
      )
      .join("");
  $("uploadRef").innerHTML =
    `<option value="">无</option>` +
    refs.map((i) => `<option value="${escapeHtml(i.id)}">${escapeHtml(i.title)}</option>`).join("");

  $("uploadStatus").textContent = "";
  if (initialFiles.length) addFilesToQueue(initialFiles);
  if (!dialog.open) dialog.showModal();
}

export function initUpload(onUploaded) {
  onUploadedCallback = onUploaded;
  const dialog = $("uploadDialog");
  const dropzone = $("uploadDropzone");
  const fileInput = $("uploadFileInput");
  const overlay = $("dropOverlay");

  dropzone.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    if (fileInput.files?.length) addFilesToQueue(fileInput.files);
    fileInput.value = "";
  });

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("active");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("active"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("active");
    if (e.dataTransfer?.files?.length) addFilesToQueue(e.dataTransfer.files);
  });

  // Global drag-and-drop upload when viewing a project as Author
  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    if (!state.project || !state.role.canUpload || dialog.open) return;
    if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
    dragDepth += 1;
    overlay.hidden = false;
  });
  window.addEventListener("dragover", (e) => {
    if (!overlay.hidden) e.preventDefault();
  });
  window.addEventListener("dragleave", () => {
    if (dragDepth > 0) dragDepth -= 1;
    if (dragDepth === 0) overlay.hidden = true;
  });
  window.addEventListener("drop", (e) => {
    dragDepth = 0;
    overlay.hidden = true;
    if (!state.project || !state.role.canUpload || dialog.open) return;
    if (e.dataTransfer?.files?.length) {
      e.preventDefault();
      openUploadDialog([...e.dataTransfer.files]);
    }
  });

  // Global Cmd/Ctrl+V clipboard screenshot paste in Author Mode
  window.addEventListener("paste", (e) => {
    if (!state.project || !state.role.canUpload) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    const items = [...(e.clipboardData?.items || [])];
    const files = items
      .filter((it) => it.kind === "file" && ALLOWED_TYPES.has(it.type))
      .map((it) => it.getAsFile())
      .filter(Boolean);
    if (files.length) {
      e.preventDefault();
      openUploadDialog(files);
    }
  });

  dialog.addEventListener("close", () => {
    if (!$("uploadSubmitBtn").disabled) clearQueue();
  });

  $("uploadForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const submitBtn = $("uploadSubmitBtn");
    if (submitBtn.classList.contains("is-busy")) return;
    if (!queuedFiles.length) {
      showToast("请先选择或拖入至少一张图片");
      return;
    }

    const statusEl = $("uploadStatus");
    runButtonAction(
      submitBtn,
      async () => {
        const slug = state.project.slug;
        const stage = $("uploadStage").value;
        const tags = $("uploadTags").value.trim();
        const parentId = $("uploadParent").value;
        const refId = $("uploadRef").value;
        const refTags = $("uploadRefTags")
          .value.split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean);
        const keepOrig = $("uploadKeepOrig").checked;
        const darkPlate = $("uploadDarkPlate").checked;

        let uploaded = 0;
        let deduped = 0;
        try {
          for (let i = 0; i < queuedFiles.length; i++) {
            const entry = queuedFiles[i];
            statusEl.textContent = `正在处理并上传 (${i + 1}/${queuedFiles.length})：${entry.title}…`;
            const prep = await prepareUploadPayload(entry.file, keepOrig);

            const fd = new FormData();
            fd.append("file", prep.mainFile, prep.mainFile.name);
            if (prep.thumbFile) fd.append("thumb", prep.thumbFile, prep.thumbFile.name);
            fd.append("stage", stage);
            fd.append("title", entry.title.trim() || "未命名稿件");
            fd.append("tags", tags);
            fd.append("darkPlate", String(darkPlate));
            fd.append("width", String(prep.width));
            fd.append("height", String(prep.height));
            fd.append("source", "web");

            const res = await api.uploadItem(slug, fd);
            if (res.deduplicated) deduped += 1;
            else uploaded += 1;

            if (parentId && res.item?.id && parentId !== res.item.id) {
              await api.createRelation(slug, {
                sourceItemId: parentId,
                targetItemId: res.item.id,
                relationType: "evolved_from",
              }).catch(() => {});
            }
            if (refId && res.item?.id && refId !== res.item.id) {
              await api.createRelation(slug, {
                sourceItemId: refId,
                targetItemId: res.item.id,
                relationType: "inspired_by",
                relationTags: refTags,
              }).catch(() => {});
            }
          }

          clearQueue();
          dialog.close();
          showToast(
            `上传完成：新增 ${uploaded} 张${deduped ? `（跳过重复 ${deduped} 张）` : ""}`,
          );
          if (onUploadedCallback) await onUploadedCallback();
        } catch (err) {
          statusEl.textContent = `上传失败：${err.message}`;
          showToast(err.message);
        }
      },
      { busyText: "上传中…" },
    );
  });
}
