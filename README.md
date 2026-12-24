<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./public/brand/hero-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./public/brand/hero-light.png" />
    <img src="./public/brand/hero-light.png" alt="DraftDrop" width="560" />
  </picture>
</p>

<h1 align="center">DraftDrop</h1>

<p align="center">
  <a href="./package.json"><img src="https://img.shields.io/github/package-json/v/soimy/draftdrop?style=flat-square&label=version&color=16181c&labelColor=2b2f38" alt="Version" /></a>
  <a href="https://workers.cloudflare.com/"><img src="https://img.shields.io/badge/Cloudflare-Workers%20%7C%20D1%20%7C%20R2-c42b2b?style=flat-square&logo=cloudflareworkers&logoColor=white&labelColor=16181c" alt="Cloudflare Workers" /></a>
  <a href="https://modelcontextprotocol.io/"><img src="https://img.shields.io/badge/MCP-Ready-16181c?style=flat-square&labelColor=2b2f38" alt="MCP Ready" /></a>
  <a href="./public/"><img src="https://img.shields.io/badge/Frontend-Zero--Framework-16181c?style=flat-square&labelColor=2b2f38" alt="Zero Framework Frontend" /></a>
</p>

> 面向设计师与 AI Agent 的轻量设计稿投递、演进展示与图上定位评审工具，可 0 成本线上部署。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/landing-hero-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/landing-hero-light.webp" />
    <img src="./docs/assets/landing-hero-dark.webp" alt="DraftDrop — 设计稿投递、演进与评审，一墙搞定" width="100%" />
  </picture>
</p>

## 核心能力

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/landing-features-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/landing-features-light.webp" />
    <img src="./docs/assets/landing-features-dark.webp" alt="DraftDrop 核心工作流：演进脉络、并排对比与定位评审、Agent 直投" width="100%" />
  </picture>
</p>

- **多项目隔离与短链分享**：每个项目拥有独立 D1/R2 隔离空间与 8 位去混淆短链（`/p/<slug>`），首页 `/` 不暴露项目列表。
- **默认 4 位 PIN 防爬虫门禁 & 邮箱申请**：所有项目默认需 4 位 PIN 访问，附限流与 `noindex`；无 PIN 访客可在同屏提交邮箱，Worker 通过 Cloudflare 原生 `send_email` 直投通知给作者（收件邮箱通过 `AUTHOR_EMAIL` 配置）。
- **设计演进体系 & 板块独立链接**：
  - 支持 `reference`（参考点子，多对一并可设置相关性标签）、`sketch`（草稿）、`draft`（初稿）、`revision`（修改）、`final`（完稿）五阶段与有向无环演进链。
  - 主墙聚合「方案演进卡片（含底部迷你演进条）」+ 下方可折叠「发散草稿区」，支持独立板块直链分享：`/p/<slug>/tracks`、`/p/<slug>/sketches`、`/p/<slug>/references`、`/p/<slug>/stages`。
- **专业看图 Lightbox 与 D1 持久化评审**：滚轮缩放/拖拽平移、白/灰/黑/网格底板、黑白结构检视（`G`）、45° 参考线（`R`）、原生全屏（`F`）、图上定位评论（`C`）、演进脉络跳转、左右并排/滑块对比、Markdown 与 JSON 一键导出。
- **作品管理（作者模式）**：基于 API Key（Master Key + 分级 Key `admin / project:manage / project:upload`）认证，支持 1–5★ 打分、拖拽自定义排序、精选收藏、服务端强隔离隐藏、多选批量整理、网页拖拽与 `Cmd/Ctrl+V` 粘贴上传。
- **本地 `inbox/` + CLI / MCP 工具链（`packages/cli`）**：基于 `sharp` 提供扫描、自动多草图切分/坐标裁切、手绘纸稿增强、WebP 优化、幂等归档与远程投递，视觉识别与初步描述直接复用调用方 Agent 能力。
- **有效期与 Cloudflare Free 额度保护**：默认 30 天有效期 + 14 天宽限期，超期自动拦截外部访客；每日 Cron 自动释放过期项目 R2 空间并清理孤儿对象，内建 **7.0 GB 预警 / 8.5 GB 上传硬熔断**（严守 10 GB R2 Free 上限）。

## 目录结构

```text
draftdrop/
├── AGENTS.md                     # AI Agent 协作约定与开发边界
├── cloudflare.config.ts          # Cloudflare Workers / D1 / R2 / Cron / send_email 声明式配置（零硬编码）
├── deploy.config.example.json    # 自部署配置模板（复制或由脚本生成为 .gitignore 的 deploy.local.json）
├── vite.config.ts                # Cloudflare Vite 插件构建配置（静态资源取自 public/）
├── scripts/                      # 零外部依赖一键部署与验收脚本（setup-cf / setup-esa / verify-deploy / deploy-config）
├── worker/                       # Cloudflare Workers API（TypeScript + Hono）+ D1 迁移
├── public/                       # 零框架原生静态前端（HTML / CSS / ES Modules）
│   ├── brand/                    # 已部署 VI 矢量标志（含反白版）与 Hero/OG 横幅
│   ├── favicon.svg / .ico        # 自适应浅/深色 Favicon 与传统图标回退
│   └── apple-touch-icon / icon-* # iOS 主屏与 Web App Manifest 图标
├── design/                       # VI 原始母版文件（AI / SVG / PNG）
├── packages/cli/                 # 本地目录扫描/inbox/sharp 工具、draftdrop CLI 与 draftdrop-mcp
├── skills/
│   ├── draftdrop/SKILL.md        # 面向 AI Agent 的设计稿直投 & 整理工作流指引
│   └── draftdrop-deploy/SKILL.md # 面向 AI Agent 的后端自部署指引（cf CLI + 可选阿里云 ESA）
├── examples/demo-wall/           # 历史演示素材（可用 draftdrop import-demo 导入测试）
└── docs/
    ├── assets/                   # README 推广图与产品视觉（浅/深色 WebP）
    ├── deploy/                   # 自部署文档（cloudflare.md / china-esa.md）
    └── dev/                      # 阶段开发规划文档（phase-1 / phase-2 / phase-3）
```

## 快速开始

### 1. 安装依赖与本地开发

```bash
npm install
npm --prefix packages/cli install
npm run db:migrate:local
npm run dev
# 访问 http://127.0.0.1:8787
```

本地密钥存放于 `.dev.vars`（已 `.gitignore`）：
```env
MASTER_API_KEY=dd_master_...
SESSION_SECRET=...
```

### 2. 测试与类型检查

```bash
npm test                 # Worker 类型检查 + Worker API 端到端测试 + CLI/MCP 单测
npm run deploy:dry-run   # 校验打包与绑定配置
```

### 3. 生产自部署（Cloudflare `cf` CLI + 可选阿里云 ESA）

> 依赖 **Node.js ≥ 22.18**。默认全球访问域名为 **`*.workers.dev`**（Workers + Static Assets），无需自有域名即可 5 分钟跑通；中国大陆访问可叠加**阿里云 ESA 免费版**。完整说明见 [docs/deploy/cloudflare.md](./docs/deploy/cloudflare.md) 与 [docs/deploy/china-esa.md](./docs/deploy/china-esa.md)。

**喂给 Agent 一键协助部署后端（推荐）：**

```text
请先阅读本仓库的 skills/draftdrop-deploy/SKILL.md，运行 npm run setup:cf -- --check 检查本机 Node、cf 登录态与现有配置；先用自然语言向我确认部署档位（Tier 0 零域名 *.workers.dev / Tier 1 自定义域名+邮件 / Tier 2 阿里云 ESA 中国大陆交付）与资源命名，预演 --dry-run 后再执行部署与 npm run verify:deploy（绝不打印或索取任何密钥明文）。
```

**手动一键脚本：**

```bash
# 1. 登录 Cloudflare cf CLI（在你自己的终端完成）
npx cf auth login

# 2. 环境只读自检
npm run setup:cf -- --check

# 3. Tier 0 一键建 D1/R2 + 迁移 + 生成 .prod.vars(0600) + 部署
npm run setup:cf -- --tier 0

# 4. 只读冒烟验收
npm run verify:deploy
```

> Tier 1（绑定自定义域名 + Email Sending）与 Tier 2（接入阿里云 ESA 免费版双域名中国大陆加速）的参数示例见 [docs/deploy/cloudflare.md](./docs/deploy/cloudflare.md) 和 [docs/deploy/china-esa.md](./docs/deploy/china-esa.md)。如需更换接收访客 PIN 申请的作者邮箱，更新 `deploy.local.json` 中 `authorEmail` 并重跑 `npm run setup:cf -- --tier 1`（或 `npm run cf-typegen && npm run deploy`）。

## 本地 CLI、MCP 与 Agent 直投使用

### 喂给 Agent 的一句话提示词（推荐）

在任意**设计方案项目目录**里打开你的 AI Agent（Antigravity / Claude Code / Cursor），直接发送下面这段提示词，即可完成本机部署检查、环境自检、只读扫描项目仓库，并在**自然语言向你确认提交范围后**开始处理和上传作品：

**通用版（直接复制，本机未安装时自动从 GitHub 部署）：**

```text
请检查本机是否已安装 draftdrop；若未安装，先克隆 https://github.com/soimy/draftdrop.git 到 ~/.draftdrop-cli 并构建链接 packages/cli（在 packages/cli 内执行 npm link，密钥只走环境变量绝不落盘），然后阅读其中的 skills/draftdrop/SKILL.md，运行 draftdrop doctor 与只读 scan 扫描当前设计项目目录并查看可关联的 DraftDrop 项目状态，先用自然语言向我确认拟提交的文件范围、阶段分组、切分/关联方案及是否绑定 .draftdrop.json，等我确认后再处理并上传设计稿。
```

**已有本地克隆版（把 `<draftdrop-repo>` 替换为本地路径）：**

```text
请按 <draftdrop-repo>/skills/draftdrop/SKILL.md 在本机检查并部署 DraftDrop CLI（未链接则构建并在 packages/cli 目录内执行 npm link，密钥只走环境变量绝不落盘），运行 draftdrop doctor 和只读 scan 扫描当前设计项目目录并查看可关联的 DraftDrop 项目状态，先用自然语言向我确认拟提交的文件范围、阶段分组、切分/关联方案及是否绑定 .draftdrop.json，等我确认后再执行上传与归档。
```

> 详细设计见 [docs/dev/phase-2-agent-workflow.md](./docs/dev/phase-2-agent-workflow.md)，完整操作规范见 [skills/draftdrop/SKILL.md](./skills/draftdrop/SKILL.md)。

### 手动构建与全局链接

```bash
npm --prefix packages/cli install
npm run cli:build
(cd packages/cli && npm link)   # 可选：链接后可在任意设计目录直接运行 draftdrop
```

### CLI 示例

```bash
export DRAFTDROP_URL="https://draftdrop.example.com"  # 替换为你的 *.workers.dev、自定义域名或国内 ESA 域名
export DRAFTDROP_API_KEY="dd_k_..." # 或 MASTER_API_KEY（来自 .prod.vars 或管理台签发的分级 Key）

# 【推荐】设计方案项目目录直投模式
draftdrop doctor                                # 检查连通性、鉴权范围与 .draftdrop.json（绝不回显密钥）
draftdrop scan                                  # 只读扫描当前目录图片（跳过 .git / node_modules 等，不动原文件）
draftdrop init --project <slug>                 # 可选：写入非敏感 .draftdrop.json（绝不含密钥）
draftdrop project show                          # 读取已有稿件 ID / 阶段 / 标签 / contentHash，便于去重与演进关联
draftdrop image split ./sheet.jpg --auto --enhance-sketch --trim
draftdrop upload ./crop_01.webp --stage sketch --title "手绘构思 01" --desc "初步构思说明"
draftdrop inbox archive --originals ./sheet.jpg --derived ./crop_01.webp   # 可选：外部原图仅复制归档，不动原文件

# 【备选】统一 inbox/ 收件箱模式
export DRAFTDROP_WORKSPACE="$HOME/DraftDropWorkspace"
draftdrop inbox scan
draftdrop image split "$DRAFTDROP_WORKSPACE/inbox/page01.jpg" --auto --enhance-sketch --trim
draftdrop inbox archive --project <slug> --originals "$DRAFTDROP_WORKSPACE/inbox/page01.jpg" --derived ./crop_01.webp

# 导入自带演示项目
draftdrop import-demo --slug demo-zhixun --pin 2026
```

### MCP Server 配置（供 Claude / Antigravity / Cursor 调用）

```json
{
  "mcpServers": {
    "draftdrop": {
      "command": "node",
      "args": ["/path/to/draftdrop/packages/cli/dist/mcp.js"],
      "env": {
        "DRAFTDROP_URL": "https://draftdrop.example.com",
        "DRAFTDROP_API_KEY": "<your-api-key>",
        "DRAFTDROP_WORKSPACE": "/path/to/your/draftdrop-workspace"
      }
    }
  }
}
```

暴露 12 个原子工具：`env_doctor`、`dir_scan`、`inbox_scan`、`image_crop_split`、`inbox_archive`、`project_list`、`project_get`、`project_create`、`draft_upload`、`draft_link`、`draft_manage`、`import_wall_config`。

配合 Agent Skill 指引文件：[skills/draftdrop/SKILL.md](./skills/draftdrop/SKILL.md)（可复制到 `~/.agents/skills/draftdrop/` 或直接让 Agent 按路径读取）。

## License

MIT
