# AGENTS.md — DraftDrop 开发约定与边界

本文件定义在 `draftdrop` 仓库中协作开发时必须遵守的架构原则、技术边界与验证规范。所有改动（无论由人类还是 AI Agent 发起）均须遵守。

---

## 1. 产品定位与核心原则（Ponytail 优先）

DraftDrop 是面向设计师与 AI Agent 的**轻量设计稿投递、演进展示与评审工具**，运行在 Cloudflare Workers 免费额度体系内。

- **最小完整改动**：能用标准 Web/Platform API 或现有代码解决的，绝不引入新框架或多余抽象；不做“以后可能用到”的预留架构。
- **前端零框架优先**：前端默认保持原生 HTML / CSS / ES Modules，不引入 React/Vue/Next.js 等重型前端栈；若确有必要引入极轻工具库，必须先说明收益并保持极简构建。
- **工具与智能分离**：仓库内的 CLI / MCP 只提供确定性原子工具（扫描、裁切、压缩、归档、上传、关联），**不在仓库内硬编码或绑定重型 Vision/LLM 推理流程**，优先复用调用方 Agent 的多模态能力。
- **保持设计评审体验纯度**：改动前端时不得破坏现有核心体验（Lightbox 缩放/平移、四色底板、黑白结构检视 `G`、45° 参考线 `R`、全屏 `F`、图上定位评论 `C`、Markdown/JSON 导出）。

---

## 2. 目录与模块边界

| 目录 | 职责 | 禁止事项 |
| --- | --- | --- |
| `worker/` | Cloudflare Workers API（TypeScript + Hono）、D1 迁移、R2 代理、Cron 清理、Email 投递 | 禁止引入 Node.js 专属不可用库；禁止在模块顶层保存跨请求可变状态 |
| `public/` | 原生静态前端（HTML/CSS/ES Modules） | 禁止把明文 API Key 存入 `localStorage`；禁止仅靠前端隐藏敏感稿件或绕过过期判断 |
| `packages/cli/` | 本地 `inbox/` 处理、基于 `sharp` 的图像裁切/转码、CLI 与 Stdio MCP Server | 禁止删除用户 `inbox/` 原图而不归档；禁止把线上 Secret 写入本地 manifest |
| `docs/dev/` | 开发方案、阶段计划、Schema 与接口契约文档 | 重大架构或数据模型变更必须同步更新对应文档 |

---

## 3. 安全与信任边界（不可妥协）

1. **零明文密钥入库**：
   - `MASTER_API_KEY`、`SESSION_SECRET` 等敏感凭证只通过 `cf deploy --secrets-file .prod.vars` / `cf workers secrets update`（生产，`.prod.vars` 权限 `0600`）或 `.dev.vars`（本地）注入，两者均已 `.gitignore`。
   - D1 `api_keys` 表仅保存 SHA-256 哈希，校验使用常量时间比对（Web Crypto `timingSafeEqual`）。
2. **服务端强制隔离（绝不信任前端）**：
   - 项目间所有 D1 查询与 R2 键前缀（`p/<project_id>/`）必须严格隔离。
   - `is_hidden = 1` 的稿件、已过期项目的 API 与 `/media/*` 必须由 Worker 服务端直接拦截，对非作者一律不可见。
   - 开启 PIN 门禁的项目在未通过 `dd_pin_<slug>` 签名 Cookie（且非作者）时，禁止返回稿件列表、评论与图片流。
3. **防滥用与邮件边界**：
   - PIN 校验接口与邮箱申请接口必须保留速率限制；`send_email` 绑定须限定 `destination_address` 为作者已验证邮箱，严禁开放成任意目标发信接口。
   - 项目页面默认禁止搜索引擎收录（`X-Robots-Tag: noindex, nofollow`）。
4. **演进关系数据完整性**：
   - `item_relations` 的 `source_item_id` 与 `target_item_id` 必须同属一个 `project_id` 且不得自指；`evolved_from` 写入前必须检查不可成环。

---

## 4. Cloudflare 平台与 Free 额度边界

1. **绑定类型同步**：修改 `cloudflare.config.ts` 或 `deploy.local.json` 中的任何绑定后，必须运行 `npm run cf-typegen`（`cf workers types`）保持类型一致，禁止手写漂移的 `Env` 接口。
2. **可观测性默认开启**：保持 `cloudflare.config.ts` 中 `observability.enabled = true` 与 `observability.traces.enabled = true`，日志使用结构化 JSON 且绝不打印 API Key、Cookie 或 PIN。
3. **存储安全水位**：
   - R2 Free 额度上限为 10 GB-month；默认保留 **7.0 GB 预警 / 8.5 GB 上传硬熔断** 护栏，未经明确授权不得移除或调高超过 9.0 GB。
   - 上传与删除必须原子维护 `projects.storage_bytes`，图片上传默认走 WebP 优化（允许显式保留原图开关）并控制单文件上限（≤ 20 MB）。
4. **流式处理**：Worker 代理 R2 媒体与接收上传时优先流式传输，避免无界内存缓冲。

---

## 5. 开发工作流与验收底线

- **先读文档与现有代码**：动工前先阅读 `docs/dev/` 下对应阶段计划与受影响文件。
- **D1 变更只增不改**：数据库 Schema 演进必须通过新增 `worker/migrations/NNNN_*.sql` 实现，不直接篡改已部署的旧迁移文件。
- **提交前必须验证（证据先于结论）**：
  - 后端改动：运行 TypeScript 类型检查 + 相关逻辑测试 + `npm run deploy:dry-run`。
  - 前端改动：在本地 `npm run dev`（`cf dev`）实测作者模式与访客模式（含 PIN 门禁、板块直链与 Lightbox）。
  - CLI/MCP 改动：运行图像裁切/去重/归档自测，确保本地文件操作幂等且不损原图。
- **遇到限制显式注释**：若采用有明确上限的简化方案，必须在代码中标注 `// shortcut: <限制>, <何时升级>`。
