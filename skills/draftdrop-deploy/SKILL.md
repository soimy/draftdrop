---
name: draftdrop-deploy
description: Guide one-time self-hosted deployment of DraftDrop backend on Cloudflare Workers using the official `cf` CLI (Tier 0 workers.dev, Tier 1 custom domain + Email Sending, Tier 2 China mainland Aliyun ESA) and verify deployment without leaking secrets.
---

# DraftDrop — 后端自部署指引（`cf` CLI + 可选阿里云 ESA）

本 Skill 用于协助用户**一次性部署或升级 DraftDrop 后端**。日常在设计项目目录上传作品请使用 `skills/draftdrop/SKILL.md`。

---

## 0. 安全红线（不可妥协）

- **绝不读取或打印 `.prod.vars` / `.dev.vars` 明文**，绝不让用户在聊天中粘贴 API Key、Cloudflare Token、邮箱密码或阿里云 AccessKey。
- **不替用户绕过登录、绑卡、邮箱验证、ICP 备案或验证码**；遇到必须人工在官方控制台完成的步骤，清晰暂停并给出精确参数 checklist。
- **不覆盖用户已有生产配置**：检测到已有 `deploy.local.json` 或 `.prod.vars` 时，先说明现状并确认是「升级/复用」还是「重新配置」。

---

## 1. 环境侦测（只读）

先检查 Node 版本与仓库配置：

```bash
node -v
npm run setup:cf -- --check
```

判断状态：
- 若 Node < `22.18.0`：提示用户升级 Node.js（`cf` CLI 最低要求 `>= 22.18`）。
- 若未安装根目录依赖：先运行 `npm install`。
- 若用户尚无 Cloudflare 账号：引导用户先自行完成 ① 注册 Cloudflare Free 账号 → ② 控制台开通 R2（通常需绑定支付方式，10 GB 内 \$0 计费）→ ③ 在**自己的终端**运行 `npx cf auth login`（浏览器 OAuth 一键授权，**无需手动创建或导入 Cloudflare API Token**）。不要建议用 `cf deploy --temporary-account` 作为 DraftDrop 主路径（临时账号权限受限且不适合 D1+R2+Cron 长期服务）。
- 若已有账号但 `cfAuthenticated: false`：请用户在**自己的终端**运行 `npx cf auth login`（远程/SSH 加 `--no-browser`），完成后通知你继续。

---

## 2. 用自然语言确认部署档位与参数（硬门禁）

在创建任何云端资源或修改 `deploy.local.json` 前，向用户确认：

1. **部署档位**：
   - **Tier 0（推荐先跑通）**：`*.workers.dev` + D1 + R2 + Secrets（零域名；访客申请落库但暂不自动发邮件）
   - **Tier 1**：绑定 Cloudflare 托管自定义域名 + Email Sending（需从 `activeZones` 中确认域名、作者收件邮箱、发信邮箱）
   - **Tier 2**：在 Tier 1 基础上接入**阿里云 ESA 免费版**中国大陆双域名加速（`APP_ORIGIN` + `MEDIA_CDN_ORIGIN`，**必须先确认域名已完成 ICP 备案**）
2. **资源命名**：是否沿用默认 `workerName: draftdrop`、`d1Name: draftdrop-db`、`r2BucketName: draftdrop-media`（或自定义）。
3. **预演确认**：先跑 `npm run setup:cf -- --dry-run --tier <0|1|2> ...` 展示将执行的动作，确认后再正式执行。

---

## 3. 执行 Cloudflare 自动化部署

按确认参数调用 [scripts/setup-cf.mjs](../../scripts/setup-cf.mjs)（`--non-interactive` 仅在所有必需参数齐备时使用）：

```bash
# Tier 0
npm run setup:cf -- --tier 0 --non-interactive

# Tier 1
npm run setup:cf -- --tier 1 --non-interactive \
  --domain <cf-domain> \
  --author-email <author-email> \
  --sender-email <sender-email>

# Tier 2（先完成 ESA 规则配置，或在部署完 Tier 1 后补跑本命令）
npm run setup:cf -- --tier 2 --non-interactive \
  --domain <cf-domain> \
  --author-email <author-email> \
  --sender-email <sender-email> \
  --app-origin https://<app-cn-domain> \
  --media-cdn-origin https://<media-cn-domain>
```

遇到需人工完成的节点时**立即暂停并说明下一步**：
- **R2 未开通报错**：请用户在 Cloudflare 控制台开启 R2（通常需绑定支付方式，10 GB Free 额度内 \$0 扣费），完成后重跑相同命令（全程幂等）。
- **Email Routing 验证提醒**：告知用户脚本已发送验证邮件，去收件箱点击确认链接即可。
- **Email Sending 需手动核对**：请用户打开 **Compute → Email Service → Email Sending** 确认发信域名状态为 Enabled。

---

## 4. 中国大陆交付（仅 Tier 2 · 阿里云 ESA）

先确认域名已完成 **ICP 备案** 且用户已在阿里云控制台领取 ESA 免费版（`entranceplan`）实例。

- **优先用 `aliyun-cli` 一键自动化**（完整安装与登录步骤见 [docs/deploy/china-esa.md](../../docs/deploy/china-esa.md) §3–§4）：
  1. 若本机未安装：提示用户执行 `brew install aliyun-cli`。
  2. 若未登录：请用户在**自己的终端**运行 `aliyun configure --mode OAuth --profile draftdrop-esa`（`Default Region Id` 国内站填 `cn-hangzhou`、国际站填 `ap-southeast-1`；**不要索取 AK/SK**）。
  3. 先跑只读自检与预演：`npm run setup:esa -- --check`、`npm run setup:esa -- --dry-run --root-domain <root-cn-domain> --origin <cf-domain>`。
  4. 用户确认后执行 `npm run setup:esa -- --root-domain <root-cn-domain> --origin <cf-domain>`，把输出的 `dnsHints`（2 条 CNAME）交给用户去域名解析商配置；待解析生效后补跑 `--apply-certs` 申请**单域名**免费 Let's Encrypt 证书（避免泛域名超时）。
- **备选（不装 `aliyun-cli`）**：按 [docs/deploy/china-esa.md](../../docs/deploy/china-esa.md) §5 的黄金规则清单让用户在 ESA 控制台逐项配置（注意单站点 `SiteQuota=1`、`QueryStringMode=reserve_all`、`Zstd=off`）。

---

## 5. 部署验收与回报

运行只读验收脚本：

```bash
npm run verify:deploy
```

确认所有自动检查项 `ok: true` 后，向用户汇报：
- 最终访问地址（`*.workers.dev` / CF 自定义域名 / 国内 `APP_ORIGIN` 与 `MEDIA_CDN_ORIGIN`）
- 密钥保管提示：`.prod.vars` 已以 `0600` 权限保存（已 `.gitignore`，提醒用户离线备份至密码管理器，**绝不打印密钥内容**）
- 若有 Tier 2，列出最后 2 项人工实测（上传大图 > 5 MB 验证 Cookie/超时；大陆网络确认 `/cdn-media/*` 命中缓存且轮换 PIN 后失效）
- 本地 CLI 接入命令：`export DRAFTDROP_URL="<final-app-origin>"` 与 `draftdrop doctor`
