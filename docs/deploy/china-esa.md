# 中国大陆交付指南（阿里云 ESA 免费版 · 含 `aliyun-cli` 一键自动化）

当主要访客位于中国大陆时，直连 Cloudflare 自定义域名可能出现延迟高或偶发超时。DraftDrop 已在后端内置 `/cdn-media/*` HMAC 签名与前端 `/media/*` 自动回退（见 [worker/routes/media.ts](../../worker/routes/media.ts) 与 [public/js/utils.js](../../public/js/utils.js)）。本指南基于**实际跑通的生产 ESA 规则导出并脱敏**而成。

---

## 1. 架构拓扑（单站点双子域）

阿里云 ESA 免费版（`entranceplan`）默认配额为 **`SiteQuota = 1`**（1 个根站点），**无需建两个站点**，只需在同一根站点（例如 `example.cn`）下创建两条开启代理的 `CNAME` 记录：

```mermaid
flowchart LR
    U["中国大陆访客 / 作者"] -->|"页面 / API / 登录 / 回退媒体"| APP["draftdrop.example.cn"]
    U -->|"签名图片 /cdn-media/*"| MEDIA["media.example.cn"]
    subgraph ESA["阿里云 ESA 免费版 · 单站点 example.cn"]
      APP
      MEDIA
    end
    ESA -->|"HTTPS:443 · follow_origin_domain · SNI"| CF["draftdrop.example.com\n(Cloudflare Worker)"]
```

- **`draftdrop.example.cn`（App）**：承载同域 `HttpOnly` 会话/PIN Cookie、动态 `/api/*` 与私有回退 `/media/*`（绕过缓存）。
- **`media.example.cn`（Media）**：专供 `/cdn-media/*` HMAC 签名 URL（12h 分桶、24h TTL、`pin_version` 轮换即失效），边缘节点共享缓存；CDN 异常时前端自动回落 `/media/*`。

---

## 2. 前置条件（硬门槛）

1. **已完成 Cloudflare Tier 1 自定义域名部署**（先按 [cloudflare.md](./cloudflare.md) 跑通 `draftdrop.example.com`；不建议直接回源 `*.workers.dev`）。
2. **有效的中国大陆 ICP 备案域名**：接入中国大陆边缘节点强制要求域名已完成 ICP 备案。
3. **开通阿里云 ESA 免费版（`entranceplan`）实例**：\$0/月、不限流量、无 SLA。在阿里云控制台领取/开通，确认实例状态为 `online` 并支持大陆区域（如 `global,overseas,domestic`）。

---

## 3. 安装与登录 `aliyun-cli`（推荐 OAuth，免长期 AccessKey）

> DraftDrop 仓库本身**不引入阿里云 SDK**，也不会读取或保存任何阿里云密钥；[scripts/setup-esa.mjs](../../scripts/setup-esa.mjs) 仅调用你本机已登录的 `aliyun` CLI。

### 3.1 安装（macOS）

```bash
brew install aliyun-cli
aliyun version   # 确认 >= 3.3.0（支持浏览器 OAuth）
```

### 3.2 登录认证

**方式 A（推荐）：浏览器 OAuth 登录**

```bash
aliyun configure --mode OAuth --profile draftdrop-esa
```
- 按提示选择站点（国内站选 `CN`）后回车，浏览器会自动打开授权页，使用**阿里云主账号**直接登录授权即可（若使用 RAM 子账号登录，须先在 RAM 控制台 `Integrations -> OAuth` 启用 `official-cli` 并授予该子账号）。
- 远程/SSH 无浏览器环境请追加 `--no-browser`。

**方式 B（备选）：RAM 子账号 AccessKey**

若 OAuth 不可用，可创建最小权限 RAM 子账号并生成 AccessKey 后在自己终端运行（**严禁把 AK/SK 贴入聊天或提交 Git**）：

```bash
aliyun configure --mode AK --profile draftdrop-esa
```

**参数提示**：
- **`Default Region Id`**：国内站填 **`cn-hangzhou`**（ESA 管控面 OpenAPI 入口在杭州）；国际站填 **`ap-southeast-1`**。
- `Default Output Format`：回车选 `json`。

### 3.3 验证登录与实例

```bash
aliyun sts GetCallerIdentity --profile draftdrop-esa
npm run setup:esa -- --check
```

`--check` 为只读命令，会返回当前 ESA 套餐实例（`instanceId`、`planName`、`coverages`、`siteQuota`）与已有站点清单。

---

## 4. 一键下发全部 ESA 规则（推荐）

脚本 [scripts/setup-esa.mjs](../../scripts/setup-esa.mjs) 全程幂等，支持 `--dry-run` 预演，且默认复用 `deploy.local.json` 中的 `domains[0]` 作为源站、`appOrigin` / `mediaCdnOrigin` 作为子域名：

```bash
# 1. 预演将要创建的站点、CNAME 记录、缓存/回源/压缩规则
npm run setup:esa -- --dry-run \
  --root-domain example.cn \
  --origin draftdrop.example.com

# 2. 正式执行（自动创建或复用站点并补齐全部规则）
npm run setup:esa \
  --root-domain example.cn \
  --origin draftdrop.example.com
```

> 若使用多级后缀域名（如 `example.com.cn`），务必显式传 `--root-domain example.com.cn`；若要接入国内专属加速，可显式传 `--coverage domestic`（需确认域名已备案）。

脚本输出中会给出 `dnsHints`（需在你域名 DNS 解析商处添加的 CNAME 记录值）。待 CNAME 生效后，再执行一次申请**单域名免费 Let's Encrypt 证书**：

```bash
npm run setup:esa -- \
  --root-domain example.cn \
  --origin draftdrop.example.com \
  --apply-certs
```

> **实测避坑**：在 `CNAME` 接入模式下，申请泛域名免费证书 `*.example.cn` 可能因校验超时失败（`ApplyFailed`）；分别给 `draftdrop.example.cn` 和 `media.example.cn` 申请**单域名 Let's Encrypt 证书**可稳定签发。

---

## 5. 实际生效的黄金规则清单（供控制台核对）

如果不装 `aliyun-cli`，也可直接在 ESA 控制台按以下**实测跑通**的参数逐项配置（无需自定义 WAF 或 Header 修改规则）：

### 5.1 DNS 记录（2 条，`Proxied = true`）

| 记录名 | 类型 | 值（源站） | TTL | 业务场景 | 回源 Host 策略 |
| --- | --- | --- | --- | --- | --- |
| `draftdrop.example.cn` | `CNAME` | `draftdrop.example.com` | 自动 (`1`) | `web` | `follow_origin_domain` |
| `media.example.cn` | `CNAME` | `draftdrop.example.com` | 自动 (`1`) | `web` | `follow_origin_domain` |

### 5.2 缓存规则（全局 + 3 条规则）

| 优先级 | 名称 | 匹配条件 | 关键设置 |
| --- | --- | --- | --- |
| 全局 (`0`) | global | 全部请求 | `EdgeCacheMode: follow_origin`、`QueryStringMode: reserve_all`（保留 `exp`/`pv`/`sig`） |
| `1` | `draftdrop-bypass` | `http.host eq "draftdrop.example.cn" and (starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/media/"))` | `BypassCache: bypass_all`（绝不缓存） |
| `2` | `draftdrop-static` | `http.host eq "draftdrop.example.cn" and (http.request.uri.path eq "/" or starts_with(http.request.uri.path, "/p/") or starts_with(http.request.uri.path, "/css/") or starts_with(http.request.uri.path, "/js/"))` | `BypassCache: cache_all`、`EdgeCacheMode: follow_origin`、`BrowserCacheMode: follow_origin`（遵循 [public/_headers](../../public/_headers)） |
| `3` | `draftdrop-media` | `(http.host eq "media.example.cn" and starts_with(http.request.uri.path, "/cdn-media/"))` | `BypassCache: cache_all`、`EdgeCacheMode: follow_origin`、`BrowserCacheMode: follow_origin`（成功 `public, max-age=...`，错误 `no-store`） |

### 5.3 回源规则 & 压缩规则（含实测避坑）

- **回源规则 `draftdrop-origin`**：
  - 匹配：`(http.host eq "draftdrop.example.cn" or http.host eq "media.example.cn")`
  - 参数：`OriginScheme: https`、`OriginHttpsPort: 443`、`OriginReadTimeout: 60`、`OriginSni: draftdrop.example.com`
- **压缩规则 `draftdrop-no-zstd`（关键避坑）**：
  - 匹配：`(http.host eq "draftdrop.example.cn" or http.host eq "media.example.cn")`
  - 参数：`Gzip: on`、`Brotli: on`、**`Zstd: off`**（关闭 Zstd 可避免部分客户端/代理链路解码异常）
- **其他默认项（线上已验证够用）**：全局 `UploadMaxFilesize = 300`（MB，远大于 DraftDrop 20 MB 上限）、`Range = on`、HTTPS + HTTP/3 + TLS 1.2/1.3 开启。

---

## 6. 同步 Worker 配置与验证

在 `deploy.local.json` 写入 `appOrigin` 与 `mediaCdnOrigin`（或运行 `setup:cf -- --tier 2`），重新部署后执行只读验收：

```bash
npm run setup:cf -- --tier 2 \
  --domain draftdrop.example.com \
  --author-email you@example.com \
  --sender-email noreply@example.com \
  --app-origin https://draftdrop.example.cn \
  --media-cdn-origin https://media.example.cn

npm run verify:deploy
```

重点检查：
- `esa-app:health` → `200` + `noindex, nofollow`
- `esa-app:unauth-blocked` → `403`
- `esa-media:unsigned-blocked` → `403`
- `esa-media:tampered-sig-blocked` → `403` + `cache-control: no-store`

人工补做最后两步实测：
1. 在 `https://draftdrop.example.cn` 登录作者模式、上传一张大图（> 5 MB），确认 Cookie 透传、无 `413`/超时。
2. 用大陆网络访问项目页，确认图片走 `https://media.example.cn/cdn-media/...` 返回 `200` 且二次加载命中缓存，轮换 PIN 后旧签名 URL 返回 `403`。

---

## 7. 常见排障

| 现象 | 可能原因 | 排查与修复 |
| --- | --- | --- |
| `521` / `522` / `525` / `526` | 回源协议非 HTTPS，或 `HostPolicy` / `OriginSni` 未对齐 CF 源站 | 确认 CNAME `HostPolicy=follow_origin_domain`、回源规则 `OriginScheme=https` / `443` / `OriginSni=<cf-origin>` |
| 泛域名免费证书 `ApplyFailed (timeout)` | CNAME 接入下通配符校验超时 | 改用 `--apply-certs` 为两个子域分别申请单域名 Let's Encrypt 证书 |
| 登录态丢失 / PIN 门禁反复弹出 | `/api/*` 未绕过缓存 | 检查规则 `1` (`draftdrop-bypass`) 优先级高于 `draftdrop-static` 且 `BypassCache=bypass_all` |
| 部分客户端响应乱码或加载失败 | 开启了 Zstd 压缩 | 检查是否已创建 `draftdrop-no-zstd`（`Zstd=off`、`Gzip=on`、`Brotli=on`） |
| 轮换 PIN 后旧图短时仍可打开 | 全局缓存未保留查询参数 | 确认全局缓存规则 `QueryStringMode=reserve_all`（含 `exp`/`pv`/`sig`） |
| 大图上传 `413` / 超时 | 回源超时太短或上传上限被改小 | 检查全局 `UploadMaxFilesize >= 20` 及回源规则 `OriginReadTimeout >= 60` |
