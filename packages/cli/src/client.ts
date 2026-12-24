import path from "node:path";
import { prepareForUpload } from "./image.js";
import { loadProjectConfig, type ProjectConfig } from "./inbox.js";

export const CLI_VERSION = "0.2.0";

export type Stage = "reference" | "sketch" | "draft" | "revision" | "final";
export type RelationType = "evolved_from" | "inspired_by";

export interface ClientConfig {
  baseUrl?: string;
  apiKey?: string;
}

export class DraftDropClient {
  readonly baseUrl: string;
  readonly hasBaseUrl: boolean;
  readonly hasApiKey: boolean;
  private readonly apiKey: string;

  constructor(cfg: ClientConfig = {}) {
    const rawUrl = cfg.baseUrl?.trim() || process.env.DRAFTDROP_URL?.trim() || "";
    this.baseUrl = rawUrl.replace(/\/+$/, "");
    this.hasBaseUrl = this.baseUrl.length > 0;
    this.apiKey = (cfg.apiKey || process.env.DRAFTDROP_API_KEY || "").trim();
    this.hasApiKey = this.apiKey.length > 0;
  }

  private assertBaseUrl() {
    if (!this.hasBaseUrl) {
      throw new Error(
        "DRAFTDROP_URL is required (pass --url <your-worker-url>, set DRAFTDROP_URL, or run 'draftdrop init --url <your-worker-url>')",
      );
    }
  }

  private assertKey() {
    if (!this.apiKey) {
      throw new Error("DRAFTDROP_API_KEY is required (pass --api-key or set DRAFTDROP_API_KEY env var)");
    }
  }

  private async request<T>(method: string, route: string, body?: unknown): Promise<T> {
    this.assertBaseUrl();
    this.assertKey();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
    };
    let fetchBody: FormData | string | undefined;
    if (body instanceof FormData) {
      fetchBody = body;
    } else if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      fetchBody = JSON.stringify(body);
    }

    const res = await fetch(`${this.baseUrl}${route}`, {
      method,
      headers,
      body: fetchBody,
    });

    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }

    if (!res.ok) {
      const msg = (parsed as { error?: string } | null)?.error || `HTTP ${res.status}`;
      throw new Error(`DraftDrop API ${method} ${route} failed (${res.status}): ${msg}`);
    }
    return parsed as T;
  }

  listProjects() {
    return this.request<{ storage: unknown; projects: Array<Record<string, unknown>> }>(
      "GET",
      "/api/projects",
    );
  }

  createProject(payload: {
    title: string;
    mark?: string;
    subtitle?: string;
    slug?: string;
    pinCode?: string;
    pinRequired?: boolean;
    allowGuestComments?: boolean;
    expiresInDays?: number;
    purgeGraceDays?: number;
    isProtected?: boolean;
    brief?: Record<string, unknown>;
  }) {
    return this.request<{ project: Record<string, unknown> }>("POST", "/api/projects", payload);
  }

  bootstrapProject(slug: string) {
    return this.request<Record<string, unknown>>(
      "GET",
      `/api/projects/${encodeURIComponent(slug)}/bootstrap`,
    );
  }

  async uploadFile(
    slug: string,
    filePath: string,
    opts: {
      stage?: Stage;
      title?: string;
      description?: string;
      tags?: string[];
      darkPlate?: boolean;
      source?: "cli" | "mcp" | "import";
      keepOriginal?: boolean;
      forceDuplicate?: boolean;
    } = {},
  ) {
    const prep = await prepareForUpload(filePath, { keepOriginal: opts.keepOriginal });
    const fd = new FormData();
    fd.append("file", new Blob([new Uint8Array(prep.mainBuffer)], { type: prep.mainMime }), prep.mainFileName);
    if (prep.thumbBuffer && prep.thumbMime) {
      fd.append("thumb", new Blob([new Uint8Array(prep.thumbBuffer)], { type: prep.thumbMime }), "thumb.webp");
    }
    fd.append("stage", opts.stage || "sketch");
    if (opts.title) fd.append("title", opts.title);
    if (opts.description) fd.append("description", opts.description);
    if (opts.tags?.length) fd.append("tags", JSON.stringify(opts.tags));
    if (opts.darkPlate) fd.append("darkPlate", "true");
    fd.append("width", String(prep.width));
    fd.append("height", String(prep.height));
    fd.append("contentHash", prep.contentHash);
    fd.append("source", opts.source || "cli");
    if (opts.forceDuplicate) fd.append("forceDuplicate", "true");

    const res = await this.request<{
      item: Record<string, unknown>;
      deduplicated: boolean;
      storage: unknown;
    }>("POST", `/api/projects/${encodeURIComponent(slug)}/items`, fd);

    return {
      ...res,
      uploadMeta: {
        originalSizeBytes: prep.originalSizeBytes,
        uploadSizeBytes: prep.uploadSizeBytes,
        mimeType: prep.mainMime,
        width: prep.width,
        height: prep.height,
      },
    };
  }

  updateItem(
    slug: string,
    itemId: string,
    payload: {
      title?: string;
      description?: string;
      stage?: Stage;
      tags?: string[];
      darkPlate?: boolean;
      rating?: number;
      sortOrder?: number;
      isStarred?: boolean;
      isHidden?: boolean;
      isTrackCover?: boolean;
    },
  ) {
    return this.request<{ item: Record<string, unknown> }>(
      "PATCH",
      `/api/projects/${encodeURIComponent(slug)}/items/${encodeURIComponent(itemId)}`,
      payload,
    );
  }

  createRelation(
    slug: string,
    payload: {
      sourceItemId: string;
      targetItemId: string;
      relationType: RelationType;
      relationTags?: string[];
      note?: string;
    },
  ) {
    return this.request<{ relation: Record<string, unknown> }>(
      "POST",
      `/api/projects/${encodeURIComponent(slug)}/relations`,
      payload,
    );
  }

  async checkHealth(timeoutMs = 5000): Promise<{
    reachable: boolean;
    status?: number;
    service?: string;
    error?: string;
  }> {
    if (!this.hasBaseUrl) {
      return { reachable: false, error: "DRAFTDROP_URL is not set" };
    }
    try {
      const res = await fetch(`${this.baseUrl}/api/health`, {
        method: "GET",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {
        parsed = null;
      }
      if (!res.ok) {
        return { reachable: false, status: res.status, error: `HTTP ${res.status}` };
      }
      if (parsed?.ok !== true) {
        return {
          reachable: false,
          status: res.status,
          error: "Unexpected non-DraftDrop /api/health response",
        };
      }
      return {
        reachable: true,
        status: res.status,
        service: typeof parsed.service === "string" ? parsed.service : undefined,
      };
    } catch (err) {
      return {
        reachable: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async checkAuth(timeoutMs = 5000): Promise<{
    authenticated: boolean;
    kind?: string;
    keyId?: string | null;
    scope?: string;
    projectId?: string | null;
    error?: string;
  }> {
    if (!this.hasBaseUrl) {
      return { authenticated: false, error: "DRAFTDROP_URL is not set" };
    }
    if (!this.hasApiKey) {
      return { authenticated: false, error: "DRAFTDROP_API_KEY is not set" };
    }
    try {
      const res = await fetch(`${this.baseUrl}/api/auth/me`, {
        method: "GET",
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {
        parsed = null;
      }
      if (!res.ok) {
        return { authenticated: false, error: `HTTP ${res.status}` };
      }
      if (parsed?.authenticated === true) {
        return {
          authenticated: true,
          kind: typeof parsed.kind === "string" ? parsed.kind : undefined,
          keyId: typeof parsed.keyId === "string" ? parsed.keyId : null,
          scope: typeof parsed.scope === "string" ? parsed.scope : undefined,
          projectId: typeof parsed.projectId === "string" ? parsed.projectId : null,
        };
      }
      return { authenticated: false, error: "API key rejected by server" };
    } catch (err) {
      return {
        authenticated: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export interface DoctorReport {
  cliVersion: string;
  nodeVersion: string;
  cwd: string;
  baseUrl: string | null;
  baseUrlSource: "flag" | "env" | "project-config" | "unset";
  apiKeyPresent: boolean;
  projectConfig: { path: string; config: ProjectConfig } | null;
  projectConfigError: string | null;
  offline: boolean;
  remoteHealth: { reachable: boolean; status?: number; service?: string; error?: string } | null;
  auth: {
    authenticated: boolean;
    kind?: string;
    keyId?: string | null;
    scope?: string;
    projectId?: string | null;
    error?: string;
  } | null;
  ready: boolean;
  nextSteps: string[];
}

export async function runDoctor(opts: {
  cwd?: string;
  baseUrl?: string;
  apiKey?: string;
  offline?: boolean;
} = {}): Promise<DoctorReport> {
  const cwd = path.resolve(opts.cwd || process.cwd());
  let projectConfig: { path: string; config: ProjectConfig } | null = null;
  let projectConfigError: string | null = null;
  try {
    const loaded = await loadProjectConfig(cwd);
    if (loaded) {
      projectConfig = { path: loaded.configPath, config: loaded.config };
    }
  } catch (err) {
    projectConfigError = err instanceof Error ? err.message : String(err);
  }

  let baseUrlSource: DoctorReport["baseUrlSource"] = "unset";
  let resolvedUrl = "";
  if (opts.baseUrl?.trim()) {
    resolvedUrl = opts.baseUrl.trim();
    baseUrlSource = "flag";
  } else if (process.env.DRAFTDROP_URL?.trim()) {
    resolvedUrl = process.env.DRAFTDROP_URL.trim();
    baseUrlSource = "env";
  } else if (projectConfig?.config.baseUrl) {
    resolvedUrl = projectConfig.config.baseUrl;
    baseUrlSource = "project-config";
  }

  const client = new DraftDropClient({ baseUrl: resolvedUrl, apiKey: opts.apiKey });
  const offline = Boolean(opts.offline);
  let remoteHealth: DoctorReport["remoteHealth"] = null;
  let auth: DoctorReport["auth"] = null;

  if (!offline && client.hasBaseUrl) {
    remoteHealth = await client.checkHealth();
    if (remoteHealth.reachable) {
      auth = await client.checkAuth();
    } else if (!client.hasApiKey) {
      auth = { authenticated: false, error: "DRAFTDROP_API_KEY is not set" };
    }
  } else if (!offline && !client.hasBaseUrl) {
    remoteHealth = { reachable: false, error: "DRAFTDROP_URL is not set" };
    auth = {
      authenticated: false,
      error: client.hasApiKey ? "DRAFTDROP_URL is not set" : "DRAFTDROP_URL and DRAFTDROP_API_KEY are not set",
    };
  }

  const nextSteps: string[] = [];
  if (projectConfigError) {
    nextSteps.push(`Fix or remove invalid .draftdrop.json: ${projectConfigError}`);
  }
  if (!client.hasBaseUrl) {
    nextSteps.push(
      "Set DRAFTDROP_URL, pass --url <your-worker-url>, or bind baseUrl via 'draftdrop init --url <your-worker-url>'.",
    );
  }
  if (!client.hasApiKey) {
    nextSteps.push(
      "Set DRAFTDROP_API_KEY in your shell environment (or secret manager); never store keys in .draftdrop.json.",
    );
  }
  if (!offline && client.hasBaseUrl && remoteHealth && !remoteHealth.reachable) {
    nextSteps.push(`Verify DRAFTDROP_URL (${client.baseUrl}) is reachable over HTTPS.`);
  }
  if (!offline && remoteHealth?.reachable && client.hasApiKey && auth && !auth.authenticated) {
    nextSteps.push("DRAFTDROP_API_KEY was rejected by the server; verify the key or issue a new one in the dashboard.");
  }

  const ready =
    !projectConfigError &&
    (offline ? client.hasApiKey : Boolean(client.hasBaseUrl && remoteHealth?.reachable && auth?.authenticated));

  return {
    cliVersion: CLI_VERSION,
    nodeVersion: process.version,
    cwd,
    baseUrl: client.hasBaseUrl ? client.baseUrl : null,
    baseUrlSource,
    apiKeyPresent: client.hasApiKey,
    projectConfig,
    projectConfigError,
    offline,
    remoteHealth,
    auth,
    ready,
    nextSteps,
  };
}
