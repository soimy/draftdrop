# DraftDrop Phase 2 设计方案：面向 Agent 的设计项目目录直投工作流

> 状态：已完成（独立审核通过）  
> 更新日期：2026-12-23  
> 关联文档：[phase-1-handoff.md](./phase-1-handoff.md)、[phase-1-plan.md](./phase-1-plan.md)、[AGENTS.md](../../AGENTS.md)、[SKILL.md](../../skills/draftdrop/SKILL.md)

---

## 1. 背景与目标

Phase 1 已交付完整的线上 Cloudflare Workers 底座（`https://draftdrop.nanoo.app`）和基于 `inbox/` 的本地 CLI/MCP 原子工具链。在实际使用习惯中，设计师与 AI Agent 更常**直接在某个设计方案项目目录内**协作产出与迭代稿件，而不是先手动把图片拷到统一的 `inbox/` 目录。

Phase 2 遵循 **Ponytail（最小完整改动）** 与 **工具与智能分离** 原则，在不改动 `worker/` 后端与 D1 Schema 的前提下，补齐「设计项目目录直投」所需的本地工具链、Agent Skill 规范和一键提示词入口：

1. **一句话即可在任意设计项目目录启动**：在 `README.md` 提供可直接喂给 Agent 的提示词（兼容已有本机克隆与新机器克隆），自动完成本机 CLI 部署检查、环境自检、目录扫描与自然语言范围确认。
2. **项目目录直投优先，`inbox/` 保留为备选**：新增只读目录扫描（`scan` / `dir_scan`）、非敏感项目绑定文件（`.draftdrop.json`）、环境与凭据诊断（`doctor` / `env_doctor`）、项目现有稿件拉取（`project show` / `project_get`）。
3. **强制人机确认与零破坏护栏**：所有扫描与诊断均为只读操作；批量上传、建项目或写入 `.draftdrop.json` 前必须先由 Agent 用自然语言向用户确认范围；原设计目录内的源文件永不移动或删除；任何本地配置文件严禁落盘 API Key 或 Secret。

---

## 2. 核心设计

### 2.1 两种工作流定位

| 维度 | 主工作流：设计项目目录直投（默认） | 备选工作流：`inbox/` 统一收件箱 |
| --- | --- | --- |
| 触发位置 | 任意设计方案目录（如 `~/Projects/zhixun-logo/`） | 集中工作区 `$DRAFTDROP_WORKSPACE/inbox/` |
| 扫描工具 | `draftdrop scan [dir]` / MCP `dir_scan`（只读、不建目录） | `draftdrop inbox scan` / MCP `inbox_scan` |
| 项目绑定 | 目录级非敏感 `.draftdrop.json`（可选，向上查找） | 每次显式传 `--project <slug>` |
| 原图处理 | **绝不移动/删除原文件**；若执行 `archive` 仅安全复制 | `archive` 将 `inbox/` 内原图移动归档到 `archive/` |
| 适用场景 | 设计师与 Agent 在具体项目仓库中持续迭代与交付 | 随手把手机拍的手绘/零散灵感图集中丢进收件箱批处理 |

### 2.2 非敏感项目配置 `.draftdrop.json`

放在设计项目根目录（CLI 从当前目录逐级向上查找），**仅允许以下 3 个非敏感字段**：

```json
{
  "projectSlug": "zhixun-logo",
  "baseUrl": "https://draftdrop.nanoo.app",
  "workspace": ".draftdrop"
}
```

- **配置优先级**：
  - `projectSlug`：CLI `--project` > `.draftdrop.json` `projectSlug`
  - `baseUrl`：CLI `--url` > 环境变量 `DRAFTDROP_URL` > `.draftdrop.json` `baseUrl` > 默认 `https://draftdrop.nanoo.app`
  - `workspace`：CLI `--workspace` > 环境变量 `DRAFTDROP_WORKSPACE` > `.draftdrop.json` `workspace`（相对 `.draftdrop.json` 所在目录解析）> 默认 `./draftdrop-workspace`
- **零密钥强制拦截**：
  - `loadProjectConfig()` 检测到键名匹配 `/api.?key|secret|token|password|authorization/i` 时直接抛错拒绝加载。
  - `writeProjectConfig()`（`draftdrop init`）严格白名单序列化，绝不写入任何密钥。
- **MCP 跨项目隔离保护**：
  - CLI 在当前 shell 工作目录执行，命令自动回退 `.draftdrop.json` 的 `projectSlug`。
  - 全局 MCP Server 可能同时服务多个工作区，因此写入类 MCP 工具（`draft_upload`、`draft_link`、`draft_manage`、`inbox_archive`）保持 `projectSlug` 必填，杜绝跨项目误写。

### 2.3 新增与补齐的原子工具（CLI ↔ MCP）

后端 API 零改动，全部复用既有接口（`/api/health`、`/api/auth/me`、`/api/projects/:slug/bootstrap`）：

| 能力 | CLI 命令 | MCP 工具 | 职责与边界 |
| --- | --- | --- | --- |
| 环境与凭据诊断 | `draftdrop doctor [--offline] [--dir <dir>]` | `env_doctor` | 检查 CLI/Node 版本、`baseUrl` 来源、`.draftdrop.json` 合法性、`DRAFTDROP_API_KEY` 是否存在（**绝不回显明文或前缀**）、远端 `/api/health`（要求 `ok === true`）连通性与 `/api/auth/me` 鉴权角色（`kind`/`scope`/`projectId`），输出结构化 JSON 与 `nextSteps` |
| 项目目录绑定 | `draftdrop init [--project <slug>] [--url <url>] [--workspace <dir>] [--dir <dir>]` | —（由 Agent 按需执行 CLI） | 写入/更新非敏感 `.draftdrop.json` |
| 设计目录只读扫描 | `draftdrop scan [dir] [--depth <4>] [--workspace <dir>]` | `dir_scan` | 递归扫描支持的图片格式，跳过隐藏文件/目录与常见构建/噪声目录（`node_modules`、`dist`、`build`、`out`、`coverage`、`archive`、`staging`、`draftdrop-workspace`）；不创建任何目录，返回路径、尺寸、SHA-256 与 `alreadyArchived` |
| 拉取项目现状 | `draftdrop project show [--project <slug>]` | `project_get` | 调用 `GET /api/projects/:slug/bootstrap`，获取项目元数据、已有 `items`（含 `id`、`stage`、`title`、`tags`、`contentHash`、`isHidden`）、`relations`、`comments`，用于 SHA-256 去重对照与建立 `evolved_from` / `inspired_by` 关联 |

补齐后 MCP Server 共暴露 **12 个确定性原子工具**：
`env_doctor`、`dir_scan`、`inbox_scan`、`image_crop_split`、`inbox_archive`、`project_list`、`project_get`、`project_create`、`draft_upload`、`draft_link`、`draft_manage`、`import_wall_config`。

### 2.4 新机器首次构建与链接保护

- 因 `.gitignore` 忽略 `packages/*/dist/`，新机器克隆后首次 `tsc` 产出的 `dist/cli.js` 与 `dist/mcp.js` 默认为 `0644`。在 `packages/cli/package.json` 的 `build` 脚本中追加跨平台 `chmod 0755` 步骤，保证无论是全局链接还是直接执行都能可靠运行。
- 全局链接命令统一使用 `(cd <repo>/packages/cli && npm link)`（因 `npm link` 为全局模式，`npm --prefix ... link` 会覆盖全局 prefix 导致 `ENOENT`）。

### 2.5 Agent Skill 规范与自然语言确认协议（`skills/draftdrop/SKILL.md`）

前置步骤（Section 0）负责本机部署检查（`command -v draftdrop` → 按需克隆/构建/链接）与 `draftdrop doctor` 诊断；随后进入标准 6 步工作流：
1. **只读扫描**：读取项目 README/设计说明，运行 `draftdrop scan`（或 `dir_scan`）。
2. **线上状态对齐**：检查 `.draftdrop.json`；已绑定则运行 `draftdrop project show`（或 `project_get`）对比 `sha256` 与远端 `contentHash`；未绑定则按需运行 `draftdrop project ls` 列出可复用项目。
3. **多模态看图分析**：Agent 自行看图判断阶段（`reference`/`sketch`/`draft`/`revision`/`final`）、是否多草图需切分（`--auto` 或目测归一化 `boxes`）、标题/描述/标签、演进与参考关联、`--dark-plate` / `--keep-original`。
4. **自然语言确认提交范围（硬门禁）**：在任何线上写入或创建 `.draftdrop.json` 之前，向用户清晰汇总：
   - 目标项目（复用 `<slug>` 或新建项目的标题/PIN/有效期）
   - 拟提交清单（按阶段分组，注明切分计划、已上传去重跳过项与排除项）
   - 拟建立的 `evolved_from` / `inspired_by` 关联
   - 本地选项（是否写 `.draftdrop.json`、是否可选复制归档）
5. **执行确认方案**：用户确认后再执行建项、绑定、切分、上传、建链与可选复制归档。
6. **回报结果**：返回分享短链 `/p/<slug>`、板块直链（`/sketches`、`/references`、`/tracks`、`/stages`）、PIN（新建时）及 `.gitignore` 提示。

---

## 3. 分阶段实施与验收计划

| 阶段 | 交付内容 | 验收标准 |
| --- | --- | --- |
| **Stage 1：方案落盘** | 新增本文件 `docs/dev/phase-2-agent-workflow.md` | 目录结构、安全边界、CLI/MCP 契约与分阶段验收标准清晰完整 |
| **Stage 2：CLI / MCP / 单测实现** | `packages/cli` 补齐 `doctor` / `env_doctor`、`.draftdrop.json`、`dir_scan`、`project_get`、`build` 自动 `chmod +x` 及全量单测 | `npm run cli:test` 全绿；覆盖目录只读扫描、密钥键拦截、`doctor` 离线与零密钥泄漏、MCP 12 工具列表 |
| **Stage 3：Skill & README 完善** | 完善 `skills/draftdrop/SKILL.md` 与 `README.md` 一句话提示词（支持本机路径与新机器部署） | 文档命令、工具数、参数名与实现完全一致 |
| **Stage 4：全量验证 & 独立子代理审核** | 运行 `npm test` + `npm run deploy:dry-run` + CLI 冒烟；由独立 `research` 子代理全面审查 diff 与安全边界并闭环修复 | 全量测试通过，子代理审核无阻塞问题 |
| **Stage 5：提交与推送** | 整理提交信息，`git commit` 并 `git push origin main` | 工作区干净，远端同步完成 |
