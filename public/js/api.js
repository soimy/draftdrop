export class ApiError extends Error {
  constructor(status, message, data = null) {
    super(message);
    this.status = status;
    this.code = data?.code || null;
    this.data = data;
  }
}

async function request(url, opts = {}) {
  const res = await fetch(url, {
    credentials: "same-origin",
    ...opts,
  });
  let data = null;
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    throw new ApiError(res.status, data?.error || `HTTP ${res.status}`, data);
  }
  return data;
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
