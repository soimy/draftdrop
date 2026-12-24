---
name: draftdrop
description: Deploy and use DraftDrop local CLI/MCP inside any design project directory (or an inbox/ workspace) to run doctor diagnostics, scan images read-only, inspect visually, confirm scope in natural language with the user, split/enhance, upload, link evolution chains, and optionally copy-archive design drafts.
---

# DraftDrop — 设计项目直投 & 稿件整理指引

DraftDrop 遵守「工具与智能分离」原则：`draftdrop` CLI 与 `draftdrop-mcp` 只提供确定性原子工具（诊断、扫描、裁切、增强、上传、关联、归档），**看图分类、框选切分坐标、命名、阶段判断和演进关系推理均由你（调用方 Agent）直接完成**。

默认采用**设计项目目录直投模式**（在当前设计方案目录内直接工作，不破坏原目录结构、不移走原图）。

---

## 0. 本机部署与环境诊断

### 0.1 检查或一次性部署 CLI
先检查 `draftdrop` 是否已在 `PATH` 中可用：

```bash
command -v draftdrop
```

如果未找到：
1. 若本机已有 DraftDrop 仓库（例如 `~/.draftdrop-cli` 或你本地克隆的路径），直接进入下一步；否则克隆仓库到用户目录（如 `git clone https://github.com/soimy/draftdrop.git ~/.draftdrop-cli`）。
2. 构建并全局链接（`build` 会自动为 `dist/cli.js` 和 `dist/mcp.js` 赋予可执行权限；注意 `npm link` 需在 `packages/cli` 目录内执行，不要用 `npm --prefix ... link`）：

```bash
npm --prefix <draftdrop-repo>/packages/cli install
npm --prefix <draftdrop-repo>/packages/cli run build
(cd <draftdrop-repo>/packages/cli && npm link)
```

（若不想全局链接，也可用 `node <draftdrop-repo>/packages/cli/dist/cli.js` 或注册 Stdio MCP `node <draftdrop-repo>/packages/cli/dist/mcp.js`。）

### 0.2 运行环境诊断
运行 `draftdrop doctor`（或 MCP `env_doctor`）一次性检查 Node 版本、`.draftdrop.json` 合法性、`DRAFTDROP_URL` 连通性以及 `DRAFTDROP_API_KEY` 鉴权状态与权限范围（`kind` / `scope` / `projectId`）。

- **严禁回显或落盘密钥**：绝不在聊天中打印明文 Key，也绝不把 Key 写入 `.draftdrop.json`、`manifest.json` 或仓库文件。
- 如果 `baseUrlSource: "unset"`：CLI 不再内置默认域名；请用户提供其自部署的 DraftDrop URL（如 `*.workers.dev`、自定义域名或国内 ESA 域名）并通过 `DRAFTDROP_URL` 或 `draftdrop init --url <url>` 设置。若用户尚未部署后端，引导参考 `skills/draftdrop-deploy/SKILL.md`。
- 如果 `apiKeyPresent: false` 或鉴权失败：提示用户在自己的终端环境配置 `DRAFTDROP_API_KEY`（或在项目管理台签发 `project:upload` / `admin` Key），**不要让用户在聊天中粘贴明文 Key**；环境未就绪前可先完成 Step 1 的只读目录扫描。

---

## 1. 默认工作流：设计项目目录直投

严格按以下 6 步执行，**Step 4 必须先向用户确认，确认后再执行任何线上写入或本地配置文件写入**：

### Step 1：只读扫描当前设计项目
- 先阅读当前目录的 README / 设计说明（若有），了解项目名称、目录约定与版本命名方式。
- 运行 `draftdrop scan`（或 MCP `dir_scan`）获取所有支持格式图片（`.png/.jpg/.jpeg/.webp/.svg`）的相对/绝对路径、像素尺寸、SHA-256 与 `alreadyArchived`。该操作严格只读，跳过 `.git`、`node_modules`、`dist`、`build`、`archive`、`staging` 等目录，不会创建任何目录或改动原文件。

### Step 2：对齐项目绑定与线上已有稿件
- 查看 `doctor` 报告中的 `.draftdrop.json`（只含非敏感字段：`projectSlug`、`baseUrl`、`workspace`）。
- 若已绑定项目：调用 `draftdrop project show`（或 MCP `project_get`）读取已有稿件的 `id`、`stage`、`title`、`tags`、`contentHash` 与关系，通过比对本地 `sha256` 与远端 `contentHash` 标记已上传文件，并为后续 `evolved_from` / `inspired_by` 关联备齐父稿/参考图 ID。
- 若未绑定且当前 Key 具备 `admin` 权限：调用 `draftdrop project ls`（或 MCP `project_list`）列出已有项目，方便用户决定复用还是新建。

### Step 3：多模态看图并拟定整理方案
使用你自身的多模态看图能力检视候选图片，判断：
- **纳入或排除**：区分设计稿/草稿/参考图 vs 图标碎图、备份图、无关截图、已上传重复文件。
- **阶段归类（`stage`）**：
  - `reference`：灵感参考图（可多对一关联到设计稿并附相关性标签 `relationTags`）
  - `sketch`：手绘/构思草稿
  - `draft`：初稿
  - `revision`：修改稿
  - `final`：完稿
- **切分与增强判断**：一页包含多张手绘草图时，优先尝试 `--auto --enhance-sketch --trim`；若纸面偏暗、排版密集或自动切分不理想，目测传归一化 `boxes`（`0..1` 坐标 `{x, y, w, h, label}`）。
- **元信息与关联**：拟定简明中文标题、一句话初步说明、标签，以及候选 `evolved_from`（父→子，注意不可成环）和 `inspired_by`（参考→方案）关系。
- **上传选项**：
  - 浅色/白色透明底 Logo 或线稿：`--dark-plate`
  - 需严格保留原始无损 PNG 细节：`--keep-original`

### Step 4：用自然语言向用户确认提交范围（硬门禁）
在调用任何建项目、上传、建链、写 `.draftdrop.json` 或归档命令前，用简明中文向用户汇总并等待确认：
1. **目标项目**：复用哪个 `<slug>`，或新建项目（建议标题、4 位 PIN、有效期天数）。
2. **拟提交清单**：按 `stage` 分组列出相对路径，标明哪些需切分、哪些因 `contentHash` 一致自动跳过、哪些文件排除及原因。
3. **拟建立的关系**：列出计划建立的 `evolved_from` 与 `inspired_by` 关联（如有）。
4. **本地选项**：是否写入非敏感 `.draftdrop.json` 绑定当前目录？是否将原图/派生图**复制**归档到 `.draftdrop/archive/` 或指定 workspace（原目录源文件保持不动）？

### Step 5：按确认结果执行
仅在用户确认（或调整范围）后执行：
- 新建项目（如需）：`draftdrop project create --title "..." [--pin 2026] [--days 30]`
- 绑定当前目录（如需）：`draftdrop init --project <slug> [--workspace .draftdrop]`
- 切分/增强（如需）：`draftdrop image split <file> [--auto|--boxes '...'] --enhance-sketch --trim`
- 上传：`draftdrop upload <file> --stage <stage> --title "..." --desc "..." --tags "a,b" [--parent <id>] [--ref <id> --ref-tags "..."] [--dark-plate] [--keep-original]`
- 补全关联：`draftdrop link --source <id> --target <id> --type <evolved_from|inspired_by> [--tags "a,b"] [--note "..."]`
- 可选本地复制归档：`draftdrop inbox archive --originals <p1,p2> [--derived <d1,d2>] [--item-ids <id1,id2>]`（位于 `inbox/` 之外的原图只会安全复制，绝不移动或删除原文件）。

### Step 6：回报结果
向用户输出：
- 项目分享短链 `/p/<slug>` 及板块直链（`/sketches`、`/references`、`/tracks`、`/stages`）
- 4 位 PIN（新建项目或用户要求时）
- 本轮成功上传 / 去重跳过 / 切分数量与已建关联摘要
- 若在 Git 仓库内生成了 `.draftdrop/` 或临时派生目录，提醒用户按需将其加入 `.gitignore`

---

## 2. 备选工作流：`inbox/` 统一收件箱模式

若用户习惯把手机拍的手绘/零散截图统一放进 `$DRAFTDROP_WORKSPACE/inbox/`：
1. `draftdrop doctor` + `draftdrop inbox scan`（MCP `inbox_scan`）。
2. 同 Step 3–4：看图分类并用自然语言向用户确认目标项目与处理范围。
3. 执行切分、上传与建链。
4. `draftdrop inbox archive --project <slug> --originals ... --derived ... --item-ids ...`：将 `inbox/` 内原图**移动**归档至 `archive/<slug>/<YYYY-MM-DD>/original/` 并写入无密钥 `manifest.json`。

---

## 3. 安全与完整性底线

- **零密钥落盘**：`.draftdrop.json` 与 `manifest.json` 严禁包含 `API_KEY`、`TOKEN`、`SECRET`、`PASSWORD`；CLI 检测到此类键会直接拒绝加载。
- **零原图破坏**：直投模式下绝不删除、覆盖或移动用户设计目录内的源文件。
- **先确认后变更**：批量上传、新建项目、写入绑定配置或修改 PIN/隐藏状态前必须获得用户确认。
