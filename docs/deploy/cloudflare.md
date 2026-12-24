# Cloudflare Workers 后端部署指南（`cf` CLI）

DraftDrop 后端运行在 **Cloudflare Workers + Static Assets + D1 + R2 + Cron** 免费额度体系内，全部构建、资源管理与部署已统一使用官方 **`cf` CLI**（配置文件为 [cloudflare.config.ts](../../cloudflare.config.ts)，不再依赖 Wrangler）。

> **域名口径说明**：Workers 免费默认域名是 **`https://<worker>.<subdomain>.workers.dev`**（不是 `*.pages.dev`）。

---

## 1. 零账号新用户 4 步开局 & 部署前准备

如果你还没有 Cloudflare 账号，按以下 4 步即可开始（**全程不需要手动创建或粘贴 Cloudflare API Token**）：

1. **注册账号**：前往 Cloudflare 官网注册免费账号并验证邮箱（账号注册、条款确认与人机验证需本人完成）。
2. **开通 R2 Free**：在控制台进入 **R2** 并开通存储服务（Cloudflare 通常要求绑定支付方式，10 GB-month Free 额度内 \$0 扣费）。
3. **浏览器 OAuth 登录 `cf`**：在本机终端运行 `npx cf auth login`（远程/SSH 加 `--no-browser`），浏览器点授权即可，**不要在聊天里粘贴 Token 或密码**。
4. **一键部署**：运行 `npm run setup:cf -- --tier 0`（详见 §2）。

> **为什么不推荐 `cf deploy --temporary-account`？**  
> `cf` 支持未登录时创建 60 分钟临时账号并输出 Claim URL，但临时账号 Token 权限受限且仍绕不开 R2 开通与长期托管，不适合 DraftDrop（依赖 D1 + R2 + Cron + 长期访问）。

| 项目 | 说明 |
| --- | --- |
| **Node.js ≥ 22.18** | `cf` CLI 的最低运行要求（`node -v` 检查） |
| **Cloudflare Free 账号** | 免费注册；创建 R2 存储桶通常需绑定支付方式（10 GB-month 内 \$0 扣费） |
| **已登录 `cf`** | 在自己终端运行 `npx cf auth login`（免手动申请 API Token） |
| **自有域名（仅 Tier 1/2 需要）** | 托管在 Cloudflare DNS；Tier 0 零域名即可完整跑通 |

安装依赖并做只读环境自检：

```bash
npm install
npm run setup:cf -- --check
```

`--check` 会输出 Node 版本、`cf` 登录态、本地 `deploy.local.json` / `.prod.vars` 状态（**只列键名，绝不打印密钥**）以及账号下已有的 D1、R2、Active Zones 与已验证邮箱。

---

## 2. 一键部署（推荐）

脚本 [scripts/setup-cf.mjs](../../scripts/setup-cf.mjs) 全程幂等，支持 `--dry-run` 预演；生成的本地 `deploy.local.json` 和 `.prod.vars`（权限 `0600`）均已在 `.gitignore` 中，绝不会进入 Git。

### Tier 0：5 分钟最小可用（`*.workers.dev`，零域名）

适合快速试跑或纯全球访问：

```bash
npm run setup:cf -- --tier 0
```

脚本自动完成：
1. 幂等创建（或复用）D1 数据库 `draftdrop-db` 与 R2 存储桶 `draftdrop-media`
2. 写入 `deploy.local.json` 并运行 `cf workers types`
3. 执行 `cf d1 migrations apply <d1Id> --dir worker/migrations` 建表
4. 生成高熵 `MASTER_API_KEY` 与 `SESSION_SECRET`（纯 hex，避免 dotenv `$VAR` 展开问题），以 `0600` 权限写入 `.prod.vars`（**零回显**）
5. 运行 `npm run typecheck` + `cf deploy --dry-run`
6. 执行 `cf deploy --provision --secrets-file .prod.vars` 上线并输出 `https://<worker>.<subdom>.workers.dev`

> Tier 0 不配置 `send_email`：访客提交邮箱申请仍会落库管理台 `access_requests`，只是暂不自动发信通知作者。

### Tier 1：绑定自定义域名 + Email Sending

前提：已有活跃的 Cloudflare 托管域名（例如 `example.com`）。

```bash
npm run setup:cf -- --tier 1 \
  --domain draftdrop.example.com \
  --author-email you@example.com \
  --sender-email noreply@example.com
```

相比 Tier 0，脚本还会自动：
- 若收件邮箱尚未登记，调用 `cf email-routing addresses create` **触发验证邮件**（你只需打开收件箱点一下确认链接）。
- 尝试调用 `cf email-sending subdomains create` 为发信域名开通 Email Sending（若提示需控制台确认，请到 **Compute → Email Service → Email Sending** 完成 Onboard Domain）。

**Cloudflare Email 平台约束**：
- 发信地址 `from` 必须属于已在 Email Sending 启用的自定义域名，**不能**用 `*.workers.dev`。
- 在 **Workers Free** 计划下，收件地址 `to` 必须是已在 **Email Routing → Destination Addresses** 验证过的邮箱（因此脚本将 `EMAIL` 绑定限制在 `allowedDestinationAddresses: [authorEmail]`）。

### Tier 2：中国大陆交付（阿里云 ESA）

先完成 Tier 1 自定义域名部署，再继续 [china-esa.md](./china-esa.md) 完成阿里云 ESA 配置，最后执行：

```bash
npm run setup:cf -- --tier 2 \
  --domain draftdrop.example.com \
  --author-email you@example.com \
  --sender-email noreply@example.com \
  --app-origin https://draftdrop.example.cn \
  --media-cdn-origin https://media.example.cn
```

---

## 3. 部署验收（只读冒烟）

```bash
npm run verify:deploy
```

脚本会读取 `deploy.local.json`（也可显式传 `--url` / `--app-origin` / `--media-cdn-origin`）与 `.prod.vars`（不打印密钥），校验：
- `/api/health` 返回 `200` 且 `{ ok: true, service: "draftdrop" }`
- `/robots.txt` 含 `Disallow: /p/` 且响应头含 `X-Robots-Tag: noindex, nofollow`
- 未授权访问 `/api/projects` 返回 `403`
- 携带 `MASTER_API_KEY` 访问 `/api/auth/me` 返回 `200`
- 若配置了 Tier 2，额外校验 `APP_ORIGIN` 转发以及 `MEDIA_CDN_ORIGIN` 对无签名/篡改签名请求返回 `403` 且带 `Cache-Control: no-store`

---

## 4. 日常运维常用命令

```bash
npm run dev                  # 本地开发（cf dev，默认 http://localhost:8787）
npm run cf-typegen           # 修改 cloudflare.config.ts 或 deploy.local.json 后重新生成类型
npm run db:migrate:local     # 将 worker/migrations 应用到本地 D1（需 deploy.local.json 含 d1Id）
npm run db:migrate:remote    # 将新增 SQL 迁移应用到线上 D1
npm run deploy               # 常规代码更新部署（已上传的 Secret 会自动保留）
npx cf observability tail --worker <worker-name>   # 查看线上实时结构化日志
npm run setup:cf -- --rotate-secrets               # 轮换 MASTER_API_KEY 与 SESSION_SECRET
```

本地 CLI / Agent 直投配置（切记先设置 `DRAFTDROP_URL`）：

```bash
export DRAFTDROP_URL="https://draftdrop.example.com"   # 或 *.workers.dev / 国内 APP_ORIGIN
export DRAFTDROP_API_KEY="<from .prod.vars or scoped key>"
draftdrop doctor
```

---

## 5. 常见排障

| 现象 | 原因 | 处理方式 |
| --- | --- | --- |
| `Not authenticated with Cloudflare cf CLI` | `cf` 与 Wrangler 登录态互不共享 | 在自己终端执行 `npx cf auth login` |
| `R2 is not enabled on this Cloudflare account` | 账号未开通 R2 | 控制台打开 R2 并绑定支付方式（10 GB 内免费），再重跑 `npm run setup:cf` |
| `cf d1 migrations apply` 报错不认库名 | `cf` 只接受 D1 UUID | 使用 `npm run db:migrate:remote` 或传 `deploy.local.json` 中的 `d1Id` |
| 访客申请邮件 `emailSent: false` | 未配置 `EMAIL` 绑定、域名未完成 Email Sending Onboarding、或作者邮箱未点验证链接 | 跑 `npm run setup:cf -- --check` 确认 `verifiedEmailAddresses`，并在控制台检查 Email Sending DNS |
| `.prod.vars` 密钥含 `$` 报错 | `cf deploy --secrets-file` 会按 dotenv 展开 `$VAR` | 执行 `npm run setup:cf -- --rotate-secrets` 重新生成纯 hex 密钥 |
