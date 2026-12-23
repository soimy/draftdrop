# DraftDrop Phase 1 Handoff

> 更新日期：2026-12-23  
> 当前状态：**Phase 1（M1–M4）全部完成并部署上线至 `https://draftdrop.nanoo.app`**  
> 关联文档：[phase-1-plan.md](./phase-1-plan.md)、[AGENTS.md](../../AGENTS.md)、[README.md](../../README.md)

---

## 1. 本阶段交付总览

### M1 — Cloudflare Workers 后端底座（`worker/`）
- **入口与路由**：`worker/index.ts`（Hono + `ASSETS` SPA 回退 + `scheduled` 每日 Cron + 全局 `X-Robots-Tag: noindex, nofollow` + `/robots.txt`）。
- **数据库 Schema**：`worker/migrations/0001_init.sql`（已应用至本地与线上 `draftdrop-db`），包含 `projects`、`api_keys`、`items`、`item_relations`、`comments`、`access_requests`、`rate_limits`。
- **核心能力**：
  - `worker/lib/auth.ts` / `worker/lib/ids.ts`：Master Key + SHA-256 哈希分级 Key（`admin` / `project:manage` / `project:upload`）、常量时间校验、HMAC 签名 `HttpOnly` 会话 Cookie（`dd_author`）与项目 PIN Cookie（`dd_pin_<slug>`，修改 PIN 自动递增 `pin_version` 令旧 Cookie 失效）、D1 速率限制。
  - `worker/lib/email.ts`：Cloudflare 原生 `send_email` 绑定，访客无 PIN 提交邮箱申请时直投至作者配置邮箱（附项目链接、当前 4 位 PIN 与一键 `mailto:` 回复）。
  - `worker/lib/storage.ts`：R2 读写、**7.0 GB 预警 / 8.5 GB 硬熔断**护栏、每日 Cron（`0 3 * * *`）处理项目过期、宽限期后 R2 清理与孤儿对象对账。
  - `worker/routes/*`：项目 CRUD、PIN 解锁与访问申请、稿件上传与 SHA-256 去重、评分/排序/收藏/隐藏与批量操作、演进链路（`evolved_from` 防自指/跨项目/成环）与参考多对一（`inspired_by` + `relation_tags`）、评论持久化、`/media/*` 流式代理（服务端强制拦截过期/隐藏/未过 PIN）。

### M2 — 零框架模块化前端（`public/`）
- **结构**：`public/index.html` + `public/css/{base,wall,lightbox}.css` + `public/js/{main,api,state,utils,gate,dashboard,wall,upload,lightbox,drawer}.js`。
- **核心体验**：
  - `/` 首页对访客仅暴露短码直达与作者登录；作者登录后切换为项目管理台（全局 R2 空间水位条、项目建/改/续期/轮换 PIN/清图/删除、分级 Key 签发吊销、访客申请列表）。
  - `/p/<slug>` 默认 4 位 PIN 门禁（4 格自动推进与粘贴）+ 同屏邮箱申请表单（含 honeypot）；过期返回提示页。
  - 主墙采用「上方方案演进卡片（主图 + 底部迷你演进胶片条 + 参考计数）+ 下方可折叠发散草稿区」，支持独立板块直链：`/p/<slug>/tracks`、`/p/<slug>/sketches`、`/p/<slug>/references`、`/p/<slug>/stages`。
  - Lightbox 完整保留缩放/平移、四色底板、黑白 `G`、45° 参考线 `R`、原生全屏 `F`、图上定位评论 `C` 与 Markdown/JSON 导出；新增演进脉络跳转、参考相关性标签、左右并排/滑块对比、作者快捷键 `1–5` 打分与元数据编辑。
  - 网页端支持全页拖拽与 `Cmd/Ctrl+V` 粘贴上传，前端 Canvas 自动将大图转为高质量 WebP（可选保留原图）并生成 800px 缩略图。

### M3 — 本地 CLI & Stdio MCP 工具链（`packages/cli/`）
- 基于 Node.js + TypeScript + `sharp` + `@modelcontextprotocol/sdk`，**仓库只提供确定性原子工具，视觉识别与初步描述由调用方 Agent 完成**。
- 同步提供 `draftdrop` CLI（`packages/cli/src/cli.ts`）与 `draftdrop-mcp` Stdio MCP Server（`packages/cli/src/mcp.ts`），包含 9 个原子工具：`inbox_scan`、`image_crop_split`（支持归一化坐标裁切、`autoDetect` 多手绘自动切分、`trim`、`enhanceSketch` 纸绘增强）、`inbox_archive`（仅移动 `inbox/` 内文件，幂等且绝不写入 Secret）、`project_list`、`project_create`、`draft_upload`、`draft_link`、`draft_manage`、`import_wall_config`。
- 原演示素材与 `wall.config.json` 已移出 `public/` 存放于 `examples/demo-wall/`，避免以未受保护静态文件部署到线上。

---

## 2. 线上云端基础设施清单（Cloudflare）

| 资源 | 标识 / 配置 | 状态 |
| --- | --- | --- |
| **Account** | `Soimy@163.com's Account` (`db2cba8225e67f8b417f3037c5730fbd`) | Active |
| **Zone (`nanoo.app`)** | `3acbb6aef39c7e00bfa978edc81419c9`（NS: `arturo.ns.cloudflare.com`, `carioca.ns.cloudflare.com`） | Active |
| **Worker** | `draftdrop` · Custom Domain `https://draftdrop.nanoo.app` · Cron `0 3 * * *` | Deployed |
| **D1 Database** | `draftdrop-db` (`6b0e9d03-895e-4c06-a6ab-39698f209ae2`, APAC) · `0001_init.sql` 已迁移 | Ready |
| **R2 Bucket** | `draftdrop-media` (APAC, Standard, 10 GB Free) | Ready |
| **Email Sending** | 已启用 `nanoo.app`（SPF/DKIM/DMARC/Bounce 自动配置）；已验证收件人 `cidstudio@gmail.com` | Enabled |
| **Worker Secrets** | `MASTER_API_KEY`、`SESSION_SECRET`（线上已写入；本地备份在 `.prod.vars`，开发在 `.dev.vars`，均已 `.gitignore`） | Configured |
| **共存子域 DNS** | `stock.nanoo.app`（Pages 代理）、`atlasify.nanoo.app`（GitHub Pages DNS-only）、`dingtalk-channel.nanoo.app`（Vercel China DNS-only）；旧 `nanoo.app` / `www.nanoo.app` 失效 `A` 记录已清理 | Clean |

---

## 3. 验证记录

- `npm test` 全量通过：
  - `npm run typecheck`（`tsc --noEmit`）0 错误
  - `npm run test:api`（`worker/test/api.test.mjs`）：覆盖认证、分级 Key 吊销、PIN 门禁与轮换失效、邮箱申请限流、上传去重、隐藏稿 API/媒体隔离、演进防环、过期拦截与 Cron 清理
  - `npm run cli:test`（`packages/cli/test/cli.test.mjs`）：覆盖 `sharp` 自动多草图切分/裁切/增强/WebP 缩略图、`inbox` 幂等归档零密钥泄漏、`draftdrop-mcp` Stdio 协议与 9 工具清单
- CLI `import-demo` 端到端实测通过（本地导入 40 件演示稿 + 11 条演进/参考关联）。
- 浏览器实测通过（首页无泄露、草稿区直链 PIN 门禁与邮箱申请页、隐藏稿过滤、演进墙与发散草稿区、Lightbox 演进链/参考标签/左右与滑块对比、参考反查、阶段看板）。
- 线上 `https://draftdrop.nanoo.app` HTTPS 冒烟通过（`/api/health`、`robots.txt`、`noindex`、未授权 `403`、`MASTER_API_KEY` 鉴权 `200`）。

---

## 4. 新会话续接注意事项 & 待实测/迭代项

1. **真实发信首次验收**：尚未向生产 `cidstudio@gmail.com` 实发一封访客申请邮件；上线建第一个真实项目后，在无痕窗口点一次「没有访问码？向作者申请」即可完成真实投递验证。
2. **线上导入 Demo（可选）**：如想先在线上体验完整演进墙，可执行 `README.md` 中的 `import-demo` 命令。
3. **本机 MCP 注册**：可在你的 Agent 客户端按 `README.md` 配置 `packages/cli/dist/mcp.js`（配合在项目管理台签发的 `project:upload` 或 `admin` Key）。
4. **已知简化（已按规范标注 `// shortcut:`）**：
   - `worker/lib/storage.ts` 每日孤儿 R2 对账单次最多扫描 2,000 对象（保护 Free Worker CPU 上限，对象超 2,000 时可升级为 D1 持久化游标）。
   - `packages/cli/src/image.ts` 的 `autoDetect` 面向浅色纸面深色笔迹；深色底或密集排版直接由多模态 Agent 传 `boxes` 归一化坐标裁切。
5. **后续新会话建议**：从阅读本文件、`AGENTS.md` 与用户新反馈出发，继续遵守 Ponytail 原则与 D1 只增不改迁移约定。
