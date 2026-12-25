import { createKeyedPatchQueue } from "./utils.js";

export class ApiError extends Error {
  constructor(status, message, data = null) {
    super(message);
    this.status = status;
    this.code = data?.code || null;
    this.data = data;
  }
}

const RETRYABLE_GET_STATUSES = new Set([502, 503, 504, 520, 522, 524, 525]);
const MAX_GET_RETRIES = 2;

async function parseJsonPayload(res, allowEmpty = false) {
  const ct = res.headers.get("content-type") || "";
  if (res.status === 204) return null;
  const text = await res.text();
  if (!text) {
    if (allowEmpty) return null;
    throw new SyntaxError("Empty response body");
  }
  if (!ct.includes("application/json")) {
    throw new SyntaxError(`Unexpected content-type: ${ct || "none"}`);
  }
  return JSON.parse(text);
}

async function request(url, opts = {}) {
  const method = (opts.method || "GET").toUpperCase();
  const canRetry = method === "GET" || method === "HEAD";

  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { credentials: "same-origin", ...opts });

      if (!res.ok) {
        if (canRetry && RETRYABLE_GET_STATUSES.has(res.status) && attempt < MAX_GET_RETRIES) {
          res.body?.cancel().catch(() => {});
          await new Promise((r) => setTimeout(r, attempt === 0 ? 400 : 1200));
          continue;
        }
        let errData = null;
        try {
          errData = await parseJsonPayload(res, true);
        } catch {
          errData = null;
        }
        throw new ApiError(res.status, errData?.error || `HTTP ${res.status}`, errData);
      }

      try {
        return await parseJsonPayload(res, method === "DELETE" || method === "HEAD");
      } catch {
        if (canRetry && attempt < MAX_GET_RETRIES) {
          await new Promise((r) => setTimeout(r, attempt === 0 ? 400 : 1200));
          continue;
        }
        throw new ApiError(502, "响应数据不完整或网络中断，请重试");
      }
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (canRetry && attempt < MAX_GET_RETRIES) {
        await new Promise((r) => setTimeout(r, attempt === 0 ? 400 : 1200));
        continue;
      }
      throw new ApiError(0, "网络请求失败或超时，请重试");
    }
  }
}

function jsonBody(method, payload) {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  };
}

export const api = {
  // Auth
  me: () => request("/api/auth/me"),
  loginSession: (apiKey) => request("/api/auth/session", jsonBody("POST", { apiKey })),
  logoutSession: () => request("/api/auth/session", { method: "DELETE" }),
  listKeys: () => request("/api/auth/keys"),
  createKey: (payload) => request("/api/auth/keys", jsonBody("POST", payload)),
  revokeKey: (id) => request(`/api/auth/keys/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // Projects
  listProjects: () => request("/api/projects"),
  createProject: (payload) => request("/api/projects", jsonBody("POST", payload)),
  bootstrapProject: (slug) => request(`/api/projects/${encodeURIComponent(slug)}/bootstrap`),
  updateProject: (slug, payload) =>
    request(`/api/projects/${encodeURIComponent(slug)}`, jsonBody("PATCH", payload)),
  deleteProject: (slug, mode = "delete") =>
    request(`/api/projects/${encodeURIComponent(slug)}?mode=${encodeURIComponent(mode)}`, {
      method: "DELETE",
    }),
  unlockProject: (slug, pin) =>
    request(`/api/projects/${encodeURIComponent(slug)}/unlock`, jsonBody("POST", { pin })),
  requestAccess: (slug, payload) =>
    request(`/api/projects/${encodeURIComponent(slug)}/access-request`, jsonBody("POST", payload)),
  listAccessRequests: (slug) =>
    request(`/api/projects/${encodeURIComponent(slug)}/access-requests`),
  updateAccessRequest: (slug, reqId, status) =>
    request(
      `/api/projects/${encodeURIComponent(slug)}/access-requests/${encodeURIComponent(reqId)}`,
      jsonBody("PATCH", { status }),
    ),

  // Items
  uploadItem: (slug, formData) =>
    request(`/api/projects/${encodeURIComponent(slug)}/items`, {
      method: "POST",
      body: formData,
    }),
  updateItem: (slug, itemId, payload) =>
    request(
      `/api/projects/${encodeURIComponent(slug)}/items/${encodeURIComponent(itemId)}`,
      jsonBody("PATCH", payload),
    ),
  deleteItem: (slug, itemId) =>
    request(`/api/projects/${encodeURIComponent(slug)}/items/${encodeURIComponent(itemId)}`, {
      method: "DELETE",
    }),
  batchItems: (slug, payload) =>
    request(`/api/projects/${encodeURIComponent(slug)}/items/batch`, jsonBody("POST", payload)),

  // Relations
  createRelation: (slug, payload) =>
    request(`/api/projects/${encodeURIComponent(slug)}/relations`, jsonBody("POST", payload)),
  deleteRelation: (slug, relId) =>
    request(`/api/projects/${encodeURIComponent(slug)}/relations/${encodeURIComponent(relId)}`, {
      method: "DELETE",
    }),

  // Comments
  createComment: (slug, itemId, payload) =>
    request(
      `/api/projects/${encodeURIComponent(slug)}/items/${encodeURIComponent(itemId)}/comments`,
      jsonBody("POST", payload),
    ),
  updateComment: (slug, commentId, payload) =>
    request(
      `/api/projects/${encodeURIComponent(slug)}/comments/${encodeURIComponent(commentId)}`,
      jsonBody("PATCH", payload),
    ),
  deleteComment: (slug, commentId) =>
    request(`/api/projects/${encodeURIComponent(slug)}/comments/${encodeURIComponent(commentId)}`, {
      method: "DELETE",
    }),

  // Maintenance
  runMaintenance: () => request("/api/admin/maintenance", { method: "POST" }),
};

const enqueueItemPatch = createKeyedPatchQueue((compositeKey, payload) => {
  const sep = compositeKey.indexOf("\0");
  const slug = compositeKey.slice(0, sep);
  const itemId = compositeKey.slice(sep + 1);
  return api.updateItem(slug, itemId, payload);
}, 220);

api.patchItemQueued = (slug, itemId, payload, delayMs) =>
  enqueueItemPatch(`${slug}\0${itemId}`, payload, delayMs);
