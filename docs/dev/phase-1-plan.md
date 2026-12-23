# DraftDrop Phase 1 实施计划

> 状态：已确认方案，待分里程碑实施  
> 更新日期：2026-12-23  
> 适用范围：从纯静态单页展示墙升级为「多项目隔离 + 演进链路 + PIN 门禁 + API Key 认证 + CLI/MCP 投递 + Free 额度自动清理」的完整第一阶段系统。

---

## 1. 目标与核心原则

1. **Ponytail 原则（克制、最小完整实现）**：
   - 前端保持**零框架原生 HTML/CSS/ES Modules**，直接复用现有 Lightbox、图上定位评论与视觉体系；如后续确需微库，仅在明显减少复杂度时引入且严控体积。
   - 本地工具只提供确定性原子能力（扫描、裁切、压缩、归档、上传、关联），**视觉识别与初步文字描述由调用 MCP 的 Agent 自身完成**，仓库不内置重型 AI 推理管线。
2. **Cloudflare Free 额度零超支**：
   - 全栈运行于 Cloudflare Free Tier（Workers + Static Assets + D1 + R2 + Cron Triggers + Email Service `send_email`）。
   - 用代码级硬水位（8.5 GB R2 熔断）和两阶段过期清理守住免费上限。
3. **默认防爬虫与项目隔离**：
   - 首页 `/` 不公开项目列表；每个项目通过不可预测短链 `/p/<slug>` 隔离，默认启用 **4 位数字 PIN 门禁**，无 PIN 访客可通过邮箱表单向作者发起申请（Worker 后台直发邮件给作者）。

---

## 2. 总体架构与目录边界

```text
draftdrop/
├── AGENTS.md                     # AI Agent 协作约定与开发边界
├── wrangler.jsonc                # Workers / Static Assets / D1 / R2 / Cron / send_email 配置
├── package.json                  # 根目录脚本（dev / deploy / db:migrate / typecheck / test）
├── docs/
│   └── dev/
│       └── phase-1-plan.md       # 本文件（第一阶段设计与实施计划）
├── worker/                       # Cloudflare Workers 后端（TypeScript + Hono）
│   ├── index.ts                  # fetch + scheduled(Cron) 入口
│   ├── env.ts                    # 引用 wrangler types 生成的 Env 绑定类型
│   ├── lib/
│   │   ├── auth.ts               # Master Key / Scoped API Key / Cookie / PIN 校验与限流
│   │   ├── storage.ts            # R2 读写、配额水位检查、前缀与孤儿清理
│   │   ├── email.ts              # Cloudflare send_email 申请通知邮件
│   │   └── ids.ts                # 加密安全短码与 ID 生成（crypto.getRandomValues）
│   ├── routes/
│   │   ├── auth.ts               # 作者解锁/登出、API Key 签发与吊销
│   │   ├── projects.ts           # 项目 CRUD、续期、手动清理、PIN 验证与申请
│   │   ├── items.ts              # 稿件上传、元数据更新、评分/排序/收藏/隐藏、批量操作
│   │   ├── relations.ts          # 演进链路（evolved_from）与参考关联（inspired_by）
│   │   ├── comments.ts           # 图上定位评论与设计说明持久化
│   │   └── media.ts              # /media/:projectId/:itemId/:variant 流式代理与缓存
│   └── migrations/
│       └── 0001_init.sql         # D1 初始建表与索引
├── public/                       # 零框架原生前端（Static Assets）
│   ├── index.html                # 极简入口壳（支持 /, /p/:slug, /p/:slug/:section）
│   ├── css/
│   │   ├── base.css              # 主题变量、布局、通用组件
│   │   ├── wall.css              # 演进卡片、发散草稿区、灵感库、阶段视图、拖拽上传
│   │   └── lightbox.css          # Lightbox、标点评论、前后版对比、抽屉
│   └── js/
│       ├── main.js               # 路由分发（首页/控制台/PIN门禁/项目墙/板块直链）
│       ├── api.js                # 统一 fetch 封装与错误处理
│       ├── state.js              # 前端视图状态与作者模式状态
│       ├── dashboard.js          # 作者项目管理台（用量水位、续期、Key 管理、建项）
│       ├── gate.js               # 4 位 PIN 验证页 + 邮箱申请接入页
│       ├── wall.js               # 演进簇视图、发散草稿区、参考库、阶段视图、排序/筛选/多选
│       ├── upload.js             # 拖拽上传、Cmd+V 粘贴、Canvas 缩略图与 WebP 转换
│       ├── lightbox.js           # 看图、缩放平移、标点评论、演进时间轴、版本对比
│       └── export.js             # Markdown / JSON 导出与备份
└── packages/
    └── cli/                      # 本地 CLI + MCP Server（Node.js + TS + sharp）
        ├── package.json
        ├── src/
        │   ├── client.ts         # DraftDrop HTTP API 客户端
        │   ├── inbox.ts          # inbox 扫描、hash 去重、archive 归档与 manifest 记录
        │   ├── image.ts          # sharp 裁切、多区域分割、自动去白边/手绘增强、WebP/缩略图
        │   ├── cli.ts            # `draftdrop` CLI 命令入口
        │   └── mcp.ts            # `draftdrop-mcp` Stdio MCP Server
        └── bin/
```

### Cloudflare Free 额度基线与配置要点

| 资源 | Free 额度 | DraftDrop 护栏策略 |
| --- | --- | --- |
| **Workers** | 10 万次请求/天；支持 Cron Triggers | 静态资源由 Assets 直接响应；`run_worker_first` 仅拦截 `/api/*`、`/media/*` |
| **D1** | 5 GB 总量（单库 500 MB）；500 万读/天；10 万写/天 | 所有查询建索引；自定义排序用浮点索引（每次拖拽仅写 1 行）；评论与评分按需单行更新 |
| **R2** | 10 GB-month；100 万 Class A/月；1000 万 Class B/月；0 出站费 | **7.0 GB 黄色预警 / 8.5 GB 硬熔断**；大图默认转高质量 WebP；`/media/*` 开启长效 CDN 缓存 |
| **Email Service** | Workers Free 可免费发往账户内**已验证目标邮箱** | `send_email` 绑定锁定 `destination_address` 为作者本人已验证邮箱，用于投递访客 PIN 申请 |

---

## 3. D1 数据库设计（`0001_init.sql`）

核心表结构全部通过 `project_id` 实现严格项目隔离：

### 3.1 `projects`（项目与生命周期）
| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `TEXT PK` | UUID / 随机项目 ID（用于 R2 前缀 `p/<id>/`） |
| `slug` | `TEXT UNIQUE` | 短链码（默认 8 位去混淆随机码，如 `k7m9x2qp`） |
| `title` | `TEXT` | 项目名称 |
| `mark` | `TEXT` | 品牌角标 |
| `subtitle` | `TEXT` | 副标题 |
| `brief_json` | `TEXT` | 需求红线与设计路线（兼容现有 `wall.config.json` brief 结构） |
| `pin_hash` | `TEXT` | 4 位 PIN 的加盐哈希（或加密存储）；`pin_plain` 仅在作者面板可见时按需解密/或以项目密钥派生，简化方案：作者侧直接可重设新 PIN，邮件中附直达管理链接或明文（详见第 4 节安全说明） |
| `pin_required` | `INTEGER DEFAULT 1` | 默认开启 4 位 PIN 门禁（`1` 开启 / `0` 关闭） |
| `allow_guest_comments` | `INTEGER DEFAULT 0` | 默认关闭外部评论以简化访客边界，可按项目开启 |
| `status` | `TEXT DEFAULT 'active'` | `active` \| `expired` \| `purged` |
| `expires_at` | `INTEGER` | 过期时间戳（ms），默认创建时间 + 30 天 |
| `purge_grace_days` | `INTEGER DEFAULT 14` | 过期后自动清理 R2 的宽限天数 |
| `is_protected` | `INTEGER DEFAULT 0` | 受保护项目免于 Cron 自动清理 |
| `storage_bytes` | `INTEGER DEFAULT 0` | 该项目占用 R2 字节数缓存 |
| `created_at` / `updated_at` | `INTEGER` | 时间戳 |

> **关于 PIN 存储的小决策（Ponytail 兼顾实用）**：  
> 4 位 PIN 的作用是**防爬虫/防随意围观的轻量门禁**（高权限全靠 API Key）。为方便作者在管理台随时查看/复制 PIN 并在收到申请邮件时顺手回复，Phase 1 直接在 `projects` 表存 `pin_code TEXT NOT NULL`（仅作者接口返回，绝不暴露给公开接口），并对校验接口施加严格速率限制（同 IP + 项目每 15 分钟最多尝试 8 次）。

### 3.2 `api_keys`（作者与 Agent 认证）
| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `TEXT PK` | Key ID |
| `name` | `TEXT` | 备注（如 `mac-cli`、`claude-mcp`） |
| `key_prefix` | `TEXT` | 可见前缀（如 `dd_k_a1b2`） |
| `key_hash` | `TEXT UNIQUE` | SHA-256 哈希（校验时常量时间比对） |
| `scope` | `TEXT` | `admin` \| `project:manage` \| `project:upload` |
| `project_id` | `TEXT NULL` | 非空时仅限访问该项目 |
| `revoked_at` | `INTEGER NULL` | 吊销时间戳 |
| `last_used_at` / `created_at` | `INTEGER` | 审计时间戳 |

### 3.3 `items`（设计稿件与参考素材）
| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `TEXT PK` | 稿件 ID |
| `project_id` | `TEXT NOT NULL` | 外键 `projects.id`（CASCADE） |
| `stage` | `TEXT NOT NULL` | `reference` \| `sketch` \| `draft` \| `revision` \| `final` |
| `title` | `TEXT NOT NULL` | 标题 |
| `description` | `TEXT DEFAULT ''` | 初步/详细文字说明（支持 Agent 预填、作者编辑） |
| `tags_json` | `TEXT DEFAULT '[]'` | 标签字符串数组 |
| `r2_key` | `TEXT NOT NULL` | 主图 R2 对象键 |
| `thumb_r2_key` | `TEXT` | 缩略图 R2 对象键（SVG 可为空直接用主图） |
| `mime_type` | `TEXT NOT NULL` | 实际存储 MIME（如 `image/webp` / `image/svg+xml`） |
| `width` / `height` | `INTEGER` | 像素尺寸 |
| `size_bytes` | `INTEGER NOT NULL` | 主图 + 缩略图总字节数 |
| `content_hash` | `TEXT NOT NULL` | 原文件 SHA-256（同项目内幂等去重） |
| `dark_plate` | `INTEGER DEFAULT 0` | 深色展示底板标记 |
| `rating` | `INTEGER DEFAULT 0` | 评分 `0..5`（`0` 为未打分） |
| `sort_order` | `REAL NOT NULL` | 浮点排序值（默认递增步长 `1000.0`） |
| `is_starred` | `INTEGER DEFAULT 0` | 收藏/精选 |
| `is_hidden` | `INTEGER DEFAULT 0` | 隐藏（访客侧服务端强过滤） |
| `is_track_cover` | `INTEGER DEFAULT 0` | 作者手动指定为所在演进簇封面 |
| `source` | `TEXT DEFAULT 'web'` | `web` \| `cli` \| `mcp` \| `import` |
| `created_at` / `updated_at` | `INTEGER` | 时间戳 |

索引：`(project_id, is_hidden, stage, sort_order)`、`UNIQUE(project_id, content_hash)`（按需允许强制重传）。

### 3.4 `item_relations`（演进链路 & 参考多对一）
| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `TEXT PK` | 关系 ID |
| `project_id` | `TEXT NOT NULL` | 严格限制关系两端必须属于同一项目 |
| `source_item_id` | `TEXT NOT NULL` | 上游稿件（被演进的父稿，或被引用的 `reference`） |
| `target_item_id` | `TEXT NOT NULL` | 下游稿件（当前设计稿） |
| `relation_type` | `TEXT NOT NULL` | `evolved_from` \| `inspired_by` |
| `relation_tags_json` | `TEXT DEFAULT '[]'` | 相关性标签（面向稿件，如 `["45°切角","正负形"]`） |
| `note` | `TEXT DEFAULT ''` | 简短关联说明 |
| `created_at` | `INTEGER` | 时间戳 |

约束：`UNIQUE(source_item_id, target_item_id, relation_type)`，应用层校验 `source != target` 且 `evolved_from` 禁止成环（简单 BFS 校验）。

### 3.5 `comments`（图上定位评论）
| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | `TEXT PK` | 评论 ID |
| `project_id` | `TEXT NOT NULL` | 所属项目 |
| `item_id` | `TEXT NOT NULL` | 所属稿件 |
| `author_name` | `TEXT NOT NULL` | 评论人昵称（作者或访客） |
| `is_author` | `INTEGER DEFAULT 0` | 是否作者本人发表 |
| `tag` | `TEXT DEFAULT 'idea'` | `fix` \| `praise` \| `idea` \| `question` |
| `text` | `TEXT NOT NULL` | 评论内容 |
| `x_pct` / `y_pct` | `REAL NULL` | 图上百分比坐标（空则为整体意见） |
| `resolved` | `INTEGER DEFAULT 0` | 是否已处理 |
| `created_at` | `INTEGER` | 时间戳 |

### 3.6 `access_requests` & `rate_limits`（PIN 申请与轻量限流）
- `access_requests(id, project_id, requester_email, note, ip_hash, status, email_sent, created_at)`：记录无 PIN 访客的访问申请（状态 `pending` / `handled`），兼做同邮箱/同 IP 冷却防刷检查。
- `rate_limits(key PK, count, reset_at)`：基于 D1 的超轻计数器，用于 PIN 猜解防爆破（15 分钟 8 次）和邮件申请冷却（同 IP/邮箱每项目 10 分钟最多 1 次，全局每小时上限保护），避免额外引入 KV/DO 复杂度。

---

## 4. 安全边界、PIN 门禁与邮件申请流程

### 4.1 访客访问流程（防爬虫 + 极简边界）
1. 访客打开 `https://draftdrop.nanoo.app/p/<slug>` 或任意板块直链 `/p/<slug>/<section>`：
   - 前端请求 `GET /api/projects/:slug/bootstrap`。
   - 若项目已过期（`now > expires_at`）或已清理，且非作者身份 → 返回 `410 Gone`，展示过期提示页。
   - 若项目开启 `pin_required = 1` 且请求未携带有效 `dd_pin_<slug>` Cookie 且非作者身份 → 返回 `401 { code: "PIN_REQUIRED", project: { title, mark } }`（不泄漏任何稿件列表与图片 URL）。
2. **PIN 输入页**：
   - 极简 4 格数字输入（支持直接粘贴 4 位数字），提交 `POST /api/projects/:slug/unlock`。
   - 校验通过 → Worker 用 `SESSION_SECRET` 对 `{ slug, pin_version, exp }` 做 HMAC-SHA256 签名，下发 `HttpOnly; Secure; SameSite=Lax` Cookie（有效期 7 天或至项目过期）。
   - 修改项目 PIN 后旧 Cookie 自动失效。
3. **无 PIN 申请页（同屏切换「没有访问码？申请查看」）**：
   - 访客输入邮箱 + 可选简短备注（含隐藏 honeypot 字段防基础爬虫），提交 `POST /api/projects/:slug/access-request`。
   - Worker 校验邮箱格式与冷却限流 → 写入 `access_requests` → 调用 Cloudflare 原生 `env.EMAIL.send(...)` 发送至作者已验证邮箱（`destination_address` 锁定为作者邮箱）：
     - 邮件正文包含：申请者邮箱、备注、目标项目名称与当前板块链接、当前 4 位 PIN、以及一个 `mailto:<requester>?subject=...&body=...` 快捷回复链接，作者一键即可把 PIN 发给对方。
   - 访客页只展示「申请已发送至作者邮箱，请留意回复」，不暴露作者真实邮箱地址。
4. **防爬虫附加措施**：
   - 全站返回 `X-Robots-Tag: noindex, nofollow` + `/robots.txt` `Disallow: /p/`。
   - `/media/*` 同样校验「作者会话 OR 有效项目 PIN Cookie」且校验「项目未过期 & 稿件未隐藏」，彻底杜绝直接抓图。

### 4.2 作者与 Agent 认证
- **Header 认证（CLI / MCP / API）**：`Authorization: Bearer <token>`，优先校验 `env.MASTER_API_KEY`（常量时间比对），否则按 SHA-256 查 `api_keys` 表并校验 `scope` 与 `project_id`。
- **Web 作者模式**：
  - 入口：首页 `/` 直接提供「作者登录」；项目页右上角提供低干扰钥匙图标（及快捷键 `Shift+A`）。
  - 提交 Key 调 `POST /api/auth/session` → 验证通过下发 `dd_author` `HttpOnly` 签名 Cookie（有效期 30 天，不把明文 Key 放 `localStorage`）。
  - 持有作者会话时自动跳过 PIN 门禁，并解锁上传、演进关联、评分/排序/收藏/隐藏、隐藏稿透视与项目管理能力。

---

## 5. 演进模型与板块独立链接设计

### 5.1 展示组织（采用已确认的 B 方案）
一个项目内提供清晰的分层组织，避免所有图片平铺堆砌：

1. **主展示墙（`/p/<slug>` 或 `/p/<slug>/tracks`）**：
   - **上方：方案演进区（Tracks）** — 所有具备 `evolved_from` 演进关系、或阶段为 `draft / revision / final` 的稿件，按演进连通分量聚合成**演进卡片（Stack）**：
     - 卡片主图默认展示该簇中作者指定封面或「最高阶段 → 最新时间」的稿件。
     - 卡片角标：`完稿 · 4版 · 2参考`、`★4.0`（或星标）。
     - 卡片底部迷你演进胶片条：按拓扑序展示 `草稿 → 初稿 → 修改 → 完稿`，悬停/点击快速切换当前卡片预览版本。
   - **下方：发散草稿区（Scattered Sketches，可折叠）** — 尚未深化成初稿的独立 `sketch` 草稿自动归入此处，不喧宾夺主，同时保留「在草稿区独立打开链接」一键复制按钮。
2. **发散草稿独立板块（`/p/<slug>/sketches`）**：
   - 专门面向初期头脑风暴与草图筛选的独立链接：打开直接聚焦所有 `sketch` 稿件（标明哪些已深化、哪些待深化），支持评分、收藏与快速讨论。
3. **参考灵感库（`/p/<slug>/references`）**：
   - 专门浏览 `reference` 参考点子，支持按相关性标签筛选；点击某张参考图显示「被以下稿件借鉴 + 借鉴标签」。
4. **阶段看板（`/p/<slug>/stages`）**：
   - 按 `草稿 / 初稿 / 修改 / 完稿` 纵览推进状态；作者模式下支持拖拽修改阶段或建立演进关系。
5. **Lightbox 演进与对比增强**：
   - 保留现有缩放、平移、四色底板、黑白检视（`G`）、45° 参考线（`R`）、全屏（`F`）与图上定位评论（`C`）。
   - 新增「演进链条」侧栏/底部导航 + 「关联参考点子（带相关性标签）」折叠面板 + 「与上一版对比（并排 / 中线滑块）」。

### 5.2 板块独立链接规则
- 所有板块链接共享同一项目 PIN 门禁（通过后自动保留目标板块路径）：
  - `/p/<slug>`：项目默认主视图（方案演进 + 下方发散草稿区）
  - `/p/<slug>/tracks`：仅方案演进区
  - `/p/<slug>/sketches`：发散草稿区（适合初期方案讨论）
  - `/p/<slug>/references`：参考灵感库
  - `/p/<slug>/stages`：阶段看板
- 作者顶部栏支持一键「复制当前板块分享文案（含链接 + 4 位 PIN）」。

---

## 6. 本地 `inbox/` 与 Agent CLI / MCP 工具设计

位于 `packages/cli`（Node.js 20+ / TypeScript / `sharp` / `@modelcontextprotocol/sdk`），**核心逻辑写一遍，分别包装成 CLI 和 MCP Server**。

### 6.1 本地目录约定
默认工作区根目录可通过 `--workspace` 或环境变量 `DRAFTDROP_WORKSPACE` 指定：
```text
<workspace>/
├── inbox/                            # 随手投递的原始素材（手机拍手绘、参考截图等）
└── archive/
    └── <project-slug>/
        └── <YYYY-MM-DD>/
            ├── original/             # 归档的原图（移出 inbox，防重复处理）
            ├── derived/              # 裁切/增强后的单张稿件
            └── manifest.json         # 原图 -> 切图 -> 线上 item_id 映射记录
```

### 6.2 原子工具集（CLI 命令 ↔ MCP Tools 一一对应）

| 工具名（MCP） | CLI 命令 | 核心职责 |
| --- | --- | --- |
| `inbox_scan` | `draftdrop inbox scan` | 扫描 `inbox/` 支持的图片文件，计算 SHA-256 与尺寸，过滤已处理项，返回待处理清单（含绝对路径供 Agent 用自身视觉能力看图识别） |
| `image_crop_split` | `draftdrop image split` | 基于 `sharp` 执行：① 按 Agent 提供的归一化坐标数组 `[{x,y,w,h,label}]` 精确裁切多图；② 可选 `trim` 自动去白边；③ 可选 `enhanceSketch` 针对纸绘拍照去灰底提对比；④ 可选 `autoDetect` 基于灰度投影/网格连通块自动初分候选区域 |
| `inbox_archive` | `draftdrop inbox archive` | 将 `inbox/` 原图及派生文件移入 `archive/<slug>/<date>/`，写入 `manifest.json` |
| `project_list` / `project_create` | `draftdrop project ls / create` | 列出或创建项目，返回短链、板块链接、4 位 PIN 与有效期 |
| `draft_upload` | `draftdrop upload` | 使用 `sharp` 生成高质量 WebP（默认开启，可 `--keep-original`）与 800px 缩略图，携带 `stage`、`title`、`description`、`tags`、`content_hash` 上传至目标项目 |
| `draft_link` | `draftdrop link` | 建立 `evolved_from` 演进关系或 `inspired_by` 参考关联（含 `relation_tags` 与备注） |
| `draft_manage` | `draftdrop item update` | 远程更新稿件的 `rating`、`sort_order`、`is_starred`、`is_hidden`、`stage`、`title`、`description` |
| `import_wall_config` | `draftdrop import-demo` | 读取旧版 `public/wall.config.json` 与 `public/assets/` 一键导入为线上项目（验收与迁移用） |

### 6.3 Agent 标准工作流示例
1. Agent 调 `inbox_scan` 拿到新文件列表。
2. Agent 直接用自身多模态看图识别每张图：是参考图还是手绘多图拼页？包含几个独立草图的大致框选区域？
3. 若为多图手绘纸稿，Agent 调 `image_crop_split` 传入裁切框并开启 `enhanceSketch`。
4. Agent 为每张裁切后的稿件拟定标题、阶段、标签和初步文字描述，调 `draft_upload` 上传，再调 `draft_link` 挂接参考图与演进来源。
5. 全部成功后调 `inbox_archive` 归档本地原图与清单。

---

## 7. API 契约总览

| 路由 | 权限 | 用途 |
| --- | --- | --- |
| `POST /api/auth/session` / `DELETE /api/auth/session` | API Key / 无 | Web 作者模式解锁与登出 |
| `GET /api/auth/keys` / `POST /api/auth/keys` / `DELETE /api/auth/keys/:id` | Master / Admin | 签发、列表、吊销 Agent/项目级 Key |
| `GET /api/projects` / `POST /api/projects` | Admin | 项目列表（含 R2 用量水位）、创建项目 |
| `PATCH /api/projects/:slug` / `DELETE /api/projects/:slug` | Manage | 修改信息/PIN/续期/保护/手动清理 R2 |
| `GET /api/projects/:slug/bootstrap` | PIN 或 Author | 获取项目配置、稿件、关系、评论（非作者自动过滤隐藏稿） |
| `POST /api/projects/:slug/unlock` | 公开（限流） | 校验 4 位 PIN 并下发项目访问 Cookie |
| `POST /api/projects/:slug/access-request` | 公开（限流） | 提交邮箱申请访问，触发 `send_email` 给作者 |
| `POST /api/projects/:slug/items` | Upload+ | 上传稿件（multipart：主图 + 缩略图 + JSON 元数据；校验 8.5 GB 水位与去重） |
| `PATCH /api/projects/:slug/items/:id` / `DELETE ...` | Manage | 更新元数据、评分、排序、收藏、隐藏、阶段或删除 |
| `POST /api/projects/:slug/items/batch` | Manage | 批量隐藏、改阶段、加标签、删除 |
| `POST /api/projects/:slug/relations` / `DELETE .../:relId` | Upload+ / Manage | 新增/删除演进或参考关联（带 `relation_tags`） |
| `POST /api/projects/:slug/items/:id/comments` / `PATCH` / `DELETE` | Author（或开启访客评论时 PIN） | 图上定位评论 CRUD |
| `GET /media/:projectId/:itemId/:variant` | PIN 或 Author | 流式输出 R2 图片，强制检查过期/隐藏并附缓存头 |

---

## 8. 过期清理与 Free 额度保护细则

1. **上传前水位检查**：
   - 全局总占用 `SUM(projects.storage_bytes)` 超过 **7.0 GB** 时在响应头与 Dashboard 返回预警；超过 **8.5 GB** 时直接返回 `507 STORAGE_QUOTA_EXCEEDED`。
   - 单文件硬上限 **20 MB**，允许类型仅限 `image/png`、`image/jpeg`、`image/webp`、`image/svg+xml`。
2. **默认转码策略**：
   - Web 端与 CLI 上传 `> 500 KB` 的 PNG/JPG 时默认转为高质量 WebP（quality `86`，长边上限可选 3840px），同时提供「保留原图」开关；自动生成 `800px` WebP 缩略图供瀑布流使用；SVG 原样保留。
3. **每日 Cron 任务（`0 3 * * *` UTC）**：
   - Step 1：将 `status = 'active' AND expires_at < now` 的项目标记为 `expired`。
   - Step 2：查找 `status = 'expired' AND is_protected = 0 AND (expires_at + purge_grace_days * 86400000) < now` 的项目，按 R2 前缀 `p/<project_id>/` 分页删除全部对象，D1 置 `status = 'purged', storage_bytes = 0`。
   - Step 3：抽样/分页对账 R2 孤儿对象并清理，校准各项目 `storage_bytes`。

---

## 9. 分步实施里程碑与验收标准

### 里程碑 M1：Cloudflare 后端底座（Worker + D1 + R2 + Auth + PIN + Email + Cron）
- 配置 [wrangler.jsonc](file:///Users/sym/Repo/draftdrop/wrangler.jsonc)（D1、R2、Cron、`send_email`、Static Assets `single-page-application`、`observability`），生成 `worker-configuration.d.ts`。
- 编写 `0001_init.sql` 与全部 REST API、PIN 门禁、限流、邮件申请与 Cron 清理逻辑。
- **验收**：本地 `wrangler dev` + 自动化脚本跑通：建项 → PIN 拒绝/解锁 → 申请邮件触发 → API Key 权限隔离 → 上传/去重/水位熔断 → 演进关系防环 → 隐藏稿访客不可见 → 过期拦截与清理。

### 里程碑 M2：模块化零框架前端（演进墙 + 板块直链 + 管理 + 拖拽上传）
- 将 [public/index.html](file:///Users/sym/Repo/draftdrop/public/index.html) 拆分为 `public/css/*` 与 `public/js/*`（完整保留现有看图 Lightbox、标点评论与导出体验）。
- 实现：首页与作者 Dashboard、4 位 PIN 门禁与邮箱申请页、方案演进视图 + 下方可折叠发散草稿区 + 独立板块链接（`/tracks`, `/sketches`, `/references`, `/stages`）、Lightbox 演进轴与前后版对比、评分/自定义拖拽排序/收藏/隐藏/多选批量操作、拖拽与 `Cmd+V` 上传。
- **验收**：桌面端与移动端浏览器实测全链路无报错、无水平溢出、访客/作者视角严格隔离。

### 里程碑 M3：本地 CLI & MCP 工具链（`packages/cli` + `sharp`）
- 实现 `inbox_scan`、`image_crop_split`（含手绘增强与去白边）、`inbox_archive`、`draft_upload`、`draft_link`、`project_*` 与 `import_wall_config`。
- 同时封装为命令行工具与 Stdio MCP Server。
- **验收**：单元测试覆盖切图/去重/归档，端到端用 `import_wall_config` 导入现有演示稿件并验证演进链与参考关联。

### 里程碑 M4：部署检查与文档收尾
- 运行类型检查、自动化测试、`npm run deploy:dry-run`。
- 补充生产部署步骤（D1 创建与迁移、R2 创建、`wrangler secret put MASTER_API_KEY` & `SESSION_SECRET`、Cloudflare Email Service 域名与作者邮箱验证、自定义域名 `draftdrop.nanoo.app` 绑定）。
