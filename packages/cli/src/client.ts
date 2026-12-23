import { prepareForUpload } from "./image.js";

export type Stage = "reference" | "sketch" | "draft" | "revision" | "final";
export type RelationType = "evolved_from" | "inspired_by";

export interface ClientConfig {
  baseUrl?: string;
  apiKey?: string;
}

export class DraftDropClient {
  readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(cfg: ClientConfig = {}) {
    this.baseUrl = (cfg.baseUrl || process.env.DRAFTDROP_URL || "https://draftdrop.nanoo.app").replace(/\/+$/, "");
    this.apiKey = (cfg.apiKey || process.env.DRAFTDROP_API_KEY || "").trim();
  }

  private assertKey() {
    if (!this.apiKey) {
      throw new Error("DRAFTDROP_API_KEY is required (pass --api-key or set DRAFTDROP_API_KEY env var)");
    }
  }

  private async request<T>(method: string, route: string, body?: unknown): Promise<T> {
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
}
