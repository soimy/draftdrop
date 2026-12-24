# DraftDrop Phase 3 设计方案：开源自部署解耦、一键脚本与中国大陆阿里云 ESA 交付

> 状态：已按全站迁移 `cf` CLI 方案实施完成  
> 更新日期：2026-12-24  
> 关联文档：[phase-1-plan.md](./phase-1-plan.md)、[phase-1-handoff.md](./phase-1-handoff.md)、[phase-2-agent-workflow.md](./phase-2-agent-workflow.md)、[AGENTS.md](../../AGENTS.md)、[README.md](../../README.md)

---

## 1. 背景与目标

Phase 1–2 补齐了线上后端、演进墙前端与面向 Agent 的设计项目目录直投 CLI/MCP，但仓库目前**面向“别人克隆后自己部署后端”存在明显断层**：

- 给 Agent 的指引（[skills/draftdrop/SKILL.md](../../skills/draftdrop/SKILL.md)）只覆盖本机 CLI 部署和上传作品，缺少从零搭建后端的指引与剧本。
- 仓库配置文件、代码回退值与 CLI 默认域名耦合了原作者个人生产环境，第三方克隆后无法直接部署，甚至可能误将请求打向原作者线上站。
- 缺少幂等的一键初始化与部署验收脚本。
- 中国大陆交付所需的阿里云 ESA 回源、缓存与签名契约已在后端实现，但无任何架构与配置文档。

Phase 3 遵循 **Ponytail（最小完整改动、零多余依赖）** 原则，补齐以下 4 项能力：

1. **开源模板彻底解耦**：仓库不再内置任何个人域名、邮箱、`database_id` 或默认线上 API 地址。
2. **三级渐进部署模型**：从 5 分钟零域名 `*.workers.dev` 起步，按需升级到自定义域名 + Email Sending，以及中国大陆阿里云 ESA 免费版加速。
3. **零外部依赖的一键脚本**：`setup-cf.mjs`（幂等建资源/迁移/密钥/部署）与 `verify-deploy.mjs`（全链路冒烟验收）；密钥只通过 stdin 注入 Cloudflare Secret 并本地保存至 `0600` 权限的 `.prod.vars`（不耦合 `allkey` 等任何外部密钥工具）。
4. **独立部署文档与 Agent Deploy Skill**：与日常投递用的 `skills/draftdrop/SKILL.md` 分离，按需加载，覆盖人工控制台接力点与阿里云 ESA 精确规则清单。

> **架构口径澄清（`workers.dev` 而非 `pages.dev`）**  
> DraftDrop 后端采用 **Cloudflare Workers + Static Assets**（单个 Worker 托管 API、R2 代理、Cron 与静态前端），平台分配的免费默认域名是 **`https://<worker-name>.<subdomain>.workers.dev`**，而不是 `*.pages.dev`（后者属于 Cloudflare Pages 独立产品线）。因此全球默认访问地址统一表述为 **`*.workers.dev`**，无需也不迁移到 Pages。

---

## 2. 现状断点盘点

| 位置 | 当前问题 | Phase 3 处理方向 |
| --- | --- | --- |
| [wrangler.jsonc](../../wrangler.jsonc)（已移除） | 曾硬编码个人自定义域名、`database_id`、作者邮箱与大陆 CDN 域名 | 已迁出为 `cloudflare.config.ts` + 模板 `deploy.config.example.json`（本地 `deploy.local.json` 已 `.gitignore`） |
| [worker/lib/email.ts](../../worker/lib/email.ts) | 曾硬编码个人 `APP_ORIGIN` 回退值 | 已移除硬编码；改为优先 `env.APP_ORIGIN`，缺失时由调用方传入当前请求 `origin` |
| [packages/cli/src/client.ts](../../packages/cli/src/client.ts)、[cli.ts](../../packages/cli/src/cli.ts) | 曾硬编码 `DEFAULT_BASE_URL` | **彻底移除 `DEFAULT_BASE_URL`**，未配置 URL 时不静默回退任何域名（详见 §4.3） |
| [packages/cli/test/cli.test.mjs](../../packages/cli/test/cli.test.mjs)、[worker/test/api.test.mjs](../../worker/test/api.test.mjs) | 单测 fixture 曾使用个人域名 | 已替换为标准占位域名（`draftdrop.example` / `media.example.cn`） |
| [README.md](../../README.md)、[skills/draftdrop/SKILL.md](../../skills/draftdrop/SKILL.md) | 示例域名指向原作者线上；缺少后端部署提示词与独立 Deploy Skill | README 替换占位符并补充「部署后端」一句话提示词；新增 `skills/draftdrop-deploy/SKILL.md` |
| [docs/dev/phase-1-handoff.md](../../docs/dev/phase-1-handoff.md) 等历史文档 | 记录了个人 Account 名称/ID、Zone ID、D1 ID 与邮箱 | 实施前确认是否脱敏（详见 §8） |

---

## 3. 三级渐进部署架构

代码现状已具备优雅降级能力：缺失 `env.EMAIL` 时 [email.ts](../../worker/lib/email.ts) 返回 `{ sent: false, error: "email_binding_not_configured" }`，[projects.ts](../../worker/routes/projects.ts) 仍会将申请记录写入 `access_requests` 表；缺失 `MEDIA_CDN_ORIGIN` 时 [media.ts](../../worker/routes/media.ts) 的 `createMediaCdnSigner` 自动空操作，前端 [utils.js](../../public/js/utils.js) 回落 `/media/*`。因此可直接拆分 3 档：

| 档位 | 访问地址 | 所需资源 | 核心能力与限制 |
| --- | --- | --- | --- |
| **Tier 0 · 全球最小可用（推荐起步）** | `https://<worker>.<subdom>.workers.dev` | Cloudflare Free 账号（Workers + D1 + R2） | 完整可用：建项、4 位 PIN 门禁、上传、Lightbox、CLI/MCP、Cron 清理。访客邮箱申请落库管理台可见，但不自动发邮件。**注意：Cloudflare 开通 R2 通常需绑定支付方式（10 GB Free 额度内 \$0 扣费）** |
| **Tier 1 · 自定义域名 + 邮件通知** | `https://draftdrop.example.com` | 在 Cloudflare DNS 托管的自有域名 + Email Sending + 已验证收件邮箱 | 独立自定义域名；访客无 PIN 提交邮箱时通过 `send_email` 直发作者邮箱。**平台约束**：`from` 必须属于已在 Cloudflare Email Sending 启用的自定义域名（不能用 `*.workers.dev`）；Workers Free 档 `to` 必须先在 Email Routing → Destination Addresses 完成验证 |
| **Tier 2 · 中国大陆交付（阿里云 ESA 免费版）** | `https://draftdrop.example.cn` + `https://media.example.cn` | **已完成 ICP 备案** 的国内域名 + 阿里云 ESA 免费版（Entrance Plan） | 双域名加速：页面与 API 走 `app` 站点，签名图片走 `media` 站点共享边缘缓存；CDN 异常自动回落 `/media/*`。**前置提示**：ESA 免费版默认覆盖全球节点，若需中国大陆加速节点须确认套餐已开通大陆区域（如官方开发者/社区解锁路径）且域名具备有效 ICP 备案 |

> 补充说明：若用户暂无备案域名但希望提升国内访问体验，文档明确标注替代选项（直接先跑 Tier 0/1，或使用 ESA 全球/非大陆节点，但不承诺大陆直连质量）。

---

## 4. 开源模板彻底解耦方案

### 4.1 Wrangler 配置分离
1. 新增入库的 **`wrangler.example.jsonc`**：
   - 使用通用默认资源名：`draftdrop`、`draftdrop-db`、`draftdrop-media`。
   - 默认为 **Tier 0** 可直接生成部署的最小结构：`database_id` 留占位符 `"<YOUR_D1_DATABASE_ID>"`，`routes`、`send_email`、`APP_ORIGIN`、`MEDIA_CDN_ORIGIN`、`AUTHOR_EMAIL`、`SENDER_EMAIL` 以注释形式附带 Tier 1 / Tier 2 示例。
   - 保留 `observability.enabled = true`、`observability.traces.enabled = true`、`triggers.crons = ["0 3 * * *"]`、`assets.run_worker_first = ["/api/*", "/media/*", "/cdn-media/*", "/robots.txt"]`。
2. **`.gitignore` 增加 `wrangler.jsonc`**：
   - 对原作者当前仓库迁移时执行 **`git rm --cached wrangler.jsonc`**（保留本地磁盘上的真实配置不变，避免影响现有生产环境部署）。
   - 保持真实本地文件名为 `wrangler.jsonc`，这样 `npm run dev`、`npm run deploy`、`npm run cf-typegen`、`npm run db:migrate:remote` 均无需附加 `--config` 参数。
3. **可选绑定 TypeScript 兼容**：
   - 在 Tier 0 去掉 `send_email` 与可选 `vars` 后执行 `npx wrangler types`，核对 `worker/lib/email.ts`、`worker/routes/media.ts`、`worker/routes/projects.ts` 是否全部通过 `tsc --noEmit`（必要时通过最小可选类型收窄兼容，禁止手写漂移的完整 `Env` 接口）。

### 4.2 Worker 代码解耦
- [worker/lib/email.ts](../../worker/lib/email.ts)：移除个人域名硬编码回退；在 `AccessRequestEmailParams` 中新增可选 `requestOrigin?: string`，解析顺序为 `env.APP_ORIGIN` → `params.requestOrigin`（由 [worker/routes/projects.ts](../../worker/routes/projects.ts) 传入 `new URL(c.req.url).origin`），两者均缺失时仅展示 `/p/<slug>` 并记录警告。

### 4.3 CLI / MCP 移除 `DEFAULT_BASE_URL`
彻底移除 `packages/cli/src/client.ts` 中的 `DEFAULT_BASE_URL`：
- **配置优先级**：`--url` > 环境变量 `DRAFTDROP_URL` > `.draftdrop.json` 的 `baseUrl` > **未设置（无硬编码默认）**。
- **`doctor` / `env_doctor`**：未设置 URL 时不报错退出，返回 `baseUrl: null`、`baseUrlSource: "unset"`、`connectivity: { skipped: true, reason: "base_url_unset" }`，并在 `nextSteps` 中给出设置指引，允许继续做离线 `draftdrop scan`。
- **所有联网命令 / MCP 工具**（`project ls/show/create`、`upload`、`link`、`item update`、`import-demo`）：未设置 URL 时立即抛出清晰错误，提示传入 `--url`、设置 `DRAFTDROP_URL` 或执行 `draftdrop init --url <your-worker-url>`。
- **`draftdrop init`**：支持并鼓励显式写入 `--url <your-worker-url>` 到非敏感 `.draftdrop.json`（仍严守零密钥规则）。

---

## 5. 零外部依赖一键脚本设计（`scripts/`）

仅使用 Node.js ≥ 20 内置模块（`fs`、`crypto`、`child_process`、`readline`）调用本地 `npx wrangler`，**不引入 `allkey`、阿里云 SDK 或任何新 npm 依赖**。

### 5.1 `scripts/setup-cf.mjs`（`npm run setup:cf`）
支持 `--check`、`--dry-run`、`--tier 0|1|2`、`--non-interactive`、`--force` 及显式参数（`--name`、`--d1-name`、`--r2-name`、`--custom-domain`、`--author-email`、`--sender-email`、`--app-origin`、`--media-cdn-origin`），方便人类交互和 Agent 参数化调用。

执行流程（每步幂等）：
1. **前置自检**：确认 Node ≥ 20、根目录依赖已安装；运行 `npx wrangler whoami`，若未登录则引导用户在自己终端完成 `npx wrangler login` 后重试（不代输密码、不绕过浏览器验证）。
2. **采集/确认配置**：根据 `--tier` 校验必填项（Tier 0 无需域名和邮箱；Tier 1 收集自定义域名、已验证收件邮箱、发信地址；Tier 2 追加 `APP_ORIGIN` 和 `MEDIA_CDN_ORIGIN`）。
3. **幂等创建 D1 & R2**：
   - 查询已有 D1 列表：同名存在则复用其 `database_id`，否则创建并解析回填 `database_id`。
   - 查询已有 R2 列表：同名存在则复用，否则创建；若遇 R2 未开通错误（常见于未绑定支付方式），明确打印控制台开通步骤并安全中止，不留半成品脏配置。
4. **生成本地 `wrangler.jsonc`**：基于 `wrangler.example.jsonc` 生成；若已存在 `wrangler.jsonc` 且未传 `--force`，拒绝覆盖并提示确认。随后执行 `npx wrangler types`。
5. **远端数据库迁移**：执行 `npx wrangler d1 migrations apply <d1-name> --remote`。
6. **密钥生成与零回显注入（仅 `.prod.vars`）**：
   - 检查本地是否已有 `.prod.vars`（已 `.gitignore`）。
   - 若缺失或缺少字段，用 `crypto.randomBytes` 生成高熵 `MASTER_API_KEY`（`dd_master_` 前缀）与 `SESSION_SECRET`，以 **`0600` 权限** 写入 `.prod.vars`（若已存在且未传 `--rotate-secrets`，直接复用既有值保持幂等）。
   - 通过子进程 **`stdin` 管道** 直接喂给 `npx wrangler secret put MASTER_API_KEY` 与 `npx wrangler secret put SESSION_SECRET`（绝不把密钥放到命令行参数或打印到 stdout/stderr/日志中）。
   - （可选 Tier 2）：如用户希望与 `SESSION_SECRET` 解耦媒体签名密钥，可一并支持可选 `MEDIA_SIGN_SECRET`；否则复用代码内 HMAC 域分离派生逻辑（零额外配置）。
7. **校验与部署**：运行 `npm run typecheck && npm run deploy:dry-run`，通过后执行 `npx wrangler deploy`，输出实际部署地址（Tier 0 从 `wrangler deploy` 输出提取 `https://<name>.<subdom>.workers.dev`）、后续 `.prod.vars` 保管提示（建议导入用户自己的密码管理器或只留在受限本地环境）以及下一步 CLI 配置命令（`export DRAFTDROP_URL=...`）。

### 5.2 `scripts/verify-deploy.mjs`（`npm run verify:deploy`）
支持 `--url <origin-url>`、`--app-origin <cn-app-url>`、`--media-cdn-origin <cn-media-url>`、`--env-file .prod.vars`，**绝不回显密钥**：
- **基础验收（Tier 0/1）**：
  - `GET /api/health` → `200` 且 `{ ok: true, service: "draftdrop" }`
  - `GET /robots.txt` → 包含 `Disallow: /p/`，响应头含 `X-Robots-Tag: noindex, nofollow`
  - `GET /api/projects`（无授权头）→ `403`
  - `GET /api/auth/me`（携带从环境变量或 `.prod.vars` 读取的 `MASTER_API_KEY`）→ `200`
- **中国大陆 ESA 验收（Tier 2，传入对应参数时执行）**：
  - `GET <APP_ORIGIN>/api/health` → `200` 且 `ok === true`
  - `GET <APP_ORIGIN>/api/projects`（无授权头）→ `403`（确认边缘未误缓存或拦截错误码）
  - `GET <MEDIA_CDN_ORIGIN>/cdn-media/probe/probe/main.webp?exp=9999999999&pv=1&sig=invalid` → `403` 且 `Cache-Control: no-store`（确认篡改签名无法放行且边缘不缓存 403）
  - `GET <MEDIA_CDN_ORIGIN>/cdn-media/probe/probe/main.webp`（无签名参数）→ `403`
  - 输出人工复核清单（在真实项目中上传一张图后，确认登录 Cookie 透传、大图上传 `> 5MB` 不触发 `413`/超时、媒体响应头命中与 `Access-Control-Allow-Origin`）。

### 5.3 自动化边界（刻意不强做的事）
以下环节保持人工在官方控制台完成，由文档与 Deploy Skill 精确指导接力，不引入爬虫或高权限云 AK：
- 注册 Cloudflare 账号、绑定支付方式以开通 R2 Free。
- 域名购买、托管 DNS / 修改 NS、启用 Cloudflare Email Sending 与验证作者收件邮箱。
- 阿里云实名、**ICP 备案**、开通 ESA 免费版（及确认大陆节点可用）、在 ESA 控制台逐项配置站点与规则。

---

## 6. 中国大陆阿里云 ESA 交付契约（`docs/deploy/china-esa.md` 蓝本）

### 6.1 双域名拓扑

```mermaid
flowchart LR
    U["中国大陆访客 / 作者"] -->|"页面 / API / 登录 / 回退媒体"| APP["draftdrop.example.cn\n(阿里云 ESA 站点 A)"]
    U -->|"签名图片 /cdn-media/*"| MEDIA["media.example.cn\n(阿里云 ESA 站点 B)"]
    APP -->|"HTTPS 回源 + Host/SNI"| CF["draftdrop.example.com\n(CF Worker + D1 + R2)"]
    MEDIA -->|"HTTPS 回源 + 忽略 Cookie"| CF
```

- **为何拆两个域名**：`app` 站点承载同域 `HttpOnly` 会话/PIN Cookie 与动态 API（不可按公共缓存处理）；`media` 站点走 `/cdn-media/*` 签名 URL（12h 分桶、24h TTL、`pin_version` 撤销），可在边缘跨访客共享缓存且不带 Cookie。
- **为何建议先做 Tier 1 再接 ESA**：建议以自己托管在 CF 的自定义域名（`draftdrop.example.com`）作为源站，避免直接回源 `*.workers.dev` 带来 TLS/连接不稳定或策略受限。

### 6.2 阿里云 ESA 控制台规则契约（待实施时与作者线上实际配置逐条复核）

| 路径 / 维度 | `draftdrop.example.cn`（App） | `media.example.cn`（Media） |
| --- | --- | --- |
| **源站与回源协议** | 指向 CF 自定义域名，强制 HTTPS 回源，匹配回源 Host 与 SNI | 同左（仅服务 `/cdn-media/*`） |
| **`/api/*`** | **绕过缓存（不缓存）**；透传 `Cookie`、`Authorization`、全部 HTTP 方法（`GET/POST/PATCH/DELETE`） | 建议拦截或透传返回 404，不缓存 |
| **`/media/*`** | **绕过缓存（不缓存）**（含 PIN/作者私有校验与回退路径） | 不通过此域名暴露 |
| **`/cdn-media/*`** | 不走此域名 | **按完整 URL（保留 `exp`/`pv`/`sig` 查询参数）强缓存**；**忽略请求 Cookie**；遵守源站 `Cache-Control`（成功 `public, max-age=...`，错误 `no-store`）；保留 `ETag`、`Cross-Origin-Resource-Policy`、`Access-Control-Allow-Origin` |
| **静态前端（`/`, `/p/*`, `/css/*`, `/js/*`, `/brand/*`, 图标）** | 遵循 [public/_headers](../../public/_headers) 缓存（注意 `/p/*` 返回的是无敏感数据的 SPA 壳 HTML）；前端发版后提供 Purge 刷新指引 | — |
| **上传体积与超时** | 放开请求体限制 ≥ `20 MB`（对齐后端单文件上限），合理延长回源读写超时 | 仅 `GET/HEAD` |
| **安全与防爬虫** | 保留 `X-Robots-Tag: noindex, nofollow` 响应头，避免开启会破坏 API JSON 的 JS 质询/验证码 | 同左；确保正常浏览器与 `<img>` 跨域加载不被防盗链误拦 |

Worker 侧环境变量配合：
- `APP_ORIGIN=https://draftdrop.example.cn`（访问申请邮件中的分享链接指向国内入口）
- `MEDIA_CDN_ORIGIN=https://media.example.cn`（`bootstrap` 自动签发 `mediaCdnUrl` / `thumbCdnUrl`）
- `MEDIA_SIGN_SECRET`（可选；不设则由 `SESSION_SECRET` 经 HMAC 域分离派生）

---

## 7. 文档与 Agent Skill 分层设计

不膨胀现有的 [skills/draftdrop/SKILL.md](../../skills/draftdrop/SKILL.md)（保持其专注“日常设计项目目录上传作品”），拆分为按需加载的 3 份文件 + `README.md` 入口：

1. **`docs/deploy/cloudflare.md`**：面向人类与 Agent 的 Tier 0 / Tier 1 完整手册（账号与 R2 绑卡避坑、一键脚本用法、手动步骤、Email Sending 启用与验证、升级/密钥轮换/排障表）。
2. **`docs/deploy/china-esa.md`**：面向中国大陆交付的阿里云 ESA 免费版完整手册（ICP 备案与大陆加速开通说明、双域名架构、逐项控制台规则表、`APP_ORIGIN` / `MEDIA_CDN_ORIGIN` 注入与验证、`52x` / Cookie 丢失 / `413` / 缓存命中率 0 / PIN 轮换等排障表）。
3. **`skills/draftdrop-deploy/SKILL.md`**：专供 AI Agent 执行一次性后端部署的剧本，规定硬门禁：
   - 先侦测环境与现有 `wrangler.jsonc` / `.prod.vars`（不覆盖已有生产配置）。
   - 向用户确认目标档位（Tier 0 / Tier 1 / Tier 2）、资源名与域名。
   - 仅运行确定性脚本（`setup-cf.mjs` / `verify-deploy.mjs`）；遇到登录、R2 绑卡、Email 启用、ICP 备案或 ESA 控制台配置时清晰暂停并给出精确参数 checklist。
   - **安全红线**：绝不读取打印 `.prod.vars` 明文，绝不要求用户在聊天中粘贴 API Key / 密码 / 云 AK，绝不代过验证码或访问控制。
4. **`README.md`**：
   - 将快速开始中的个人域名替换为通用占位符并指向 `docs/deploy/cloudflare.md` 与 `docs/deploy/china-esa.md`。
   - 增加与 CLI 提示词对称的「让 Agent 帮你部署后端」一句话提示词（指向 `skills/draftdrop-deploy/SKILL.md`）。

---

## 8. 分阶段实施与验收计划

| 阶段 | 交付内容 | 验收标准 |
| --- | --- | --- |
| **Stage 1：开源模板解耦** | 移除 `wrangler.jsonc`，新增 `cloudflare.config.ts` 与 `deploy.config.example.json`（本地 `deploy.local.json` 已 `.gitignore`）；修复 `worker/lib/email.ts` 硬编码回退与可选绑定类型；移除 `packages/cli` 的 `DEFAULT_BASE_URL` 并更新单测占位域名 | `npm test` + `npm run deploy:dry-run` 全绿；`git grep` 生产代码/模板/测试无个人域名、邮箱与资源 ID 残留；无 URL 时 `doctor` 返回 `baseUrlSource: "unset"` 且联网命令给出清晰错误 |
| **Stage 2：一键脚本实现与自测** | 新增 `scripts/setup-cf.mjs`、`scripts/verify-deploy.mjs` 并在 `package.json` 注册 `setup:cf` / `verify:deploy` | `--dry-run` / `--check` 幂等通过；针对本地模拟 `wrangler` 或本地 HTTP 服务验证无密钥回显、`.prod.vars` 权限 `0600`、`verify-deploy` 能正确拦截 403/health/签名探测失败 |
| **Stage 3：部署文档与 Deploy Skill** | 新增 `docs/deploy/cloudflare.md`、`docs/deploy/china-esa.md`、`skills/draftdrop-deploy/SKILL.md`；更新 `README.md` 与 `skills/draftdrop/SKILL.md`（同步无默认 URL 说明） | 所有命令、参数、路径与脚本实现一致；不含任何真实密钥或个人配置 |
| **Stage 4：线上核对与文档收尾** | 用 `verify-deploy.mjs` 对现有线上实例做只读验收（确认 `APP_ORIGIN` / `MEDIA_CDN_ORIGIN` 与文档契约一致）；如用户确认，顺手脱敏 `docs/dev/phase-1-handoff.md` 等历史记录 | 全量测试通过、工作区干净、只读验收全绿 |

---

> **最终决策补充（2026-12-24）**
> - 全站工具链从 Wrangler 彻底迁移至官方 **`cf` CLI + `cloudflare.config.ts` + `@cloudflare/vite-plugin@2`**（Node.js ≥ 22.18），`deploy.local.json`（`.gitignore`）承载本地/个人部署参数，`deploy.config.example.json` 入库为开源模板。
> - `scripts/setup-cf.mjs` 统一基于 `cf` 实现 D1/R2 幂等创建、Zone 自动探测、Email Routing 验证邮件自动发送、Email Sending 子域开通尝试、`.prod.vars`（`0600`）纯 hex 密钥生成与 `cf deploy --provision --secrets-file .prod.vars` 一键部署。
> - `docs/deploy/china-esa.md` 同时提供控制台逐项配置清单与可选 `aliyun esa` CLI 自动化参考（仓库不耦合阿里云 SDK / RAM AK）。
> - `docs/dev/phase-1-handoff.md` 已完成脱敏。
