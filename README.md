# DraftDrop

> 可复用的设计稿投递、演进展示与图上定位评论评审墙，原生支持一键部署到 Cloudflare Workers。

## 核心能力

- **响应式设计展示墙**：2 / 3 / 4 列密度切换、分类筛选、全文检索（标题 / 说明 / 标签 / 评论内容）、深浅画布与整墙黑白灰度检视。
- **专业看图 Lightbox**：基于原生 `<dialog>` Top Layer，支持滚轮缩放与拖拽平移、白/灰/黑/网格底板切换、黑白结构检视（`G`）、45° 几何参考线（`R`）、缩略图胶片条、浏览器原生全屏（`F`）。
- **图上定位点评（Spatial Pin Comments）**：点击图片任意坐标打标点（支持拖拽微调位置），区分 `🔧 待优化 / 👍 亮点 / 💡 建议 / ❓ 疑问` 标签，支持筛选、标记已处理、编辑与删除。
- **设计说明 & 需求抽屉**：每张稿件可独立撰写并自动保存设计说明；侧滑抽屉内置项目需求红线、设计路线速查与自由草图便签。
- **配置驱动 & 导入导出**：项目文案、分类、需求路线与稿件清单全部抽离至 [`public/wall.config.json`](public/wall.config.json)；支持 JSON 评审数据包备份/合并导入，以及一键导出 Markdown 评审报告。
- **Cloudflare Workers 静态托管底座**：零构建步骤，开箱即用 `wrangler dev` / `wrangler deploy` 部署至全球边缘节点。

## 目录结构

```text
draftdrop/
├── wrangler.jsonc          # Cloudflare Workers Static Assets 部署配置
├── package.json            # 本地预览与部署脚本
└── public/
    ├── index.html          # 展示墙与评审交互主程序（配置驱动，零框架依赖）
    ├── wall.config.json    # 项目元信息、需求抽屉、分类与稿件元数据（当前内置首批示例稿件）
    └── assets/             # 展示稿件静态资源（sketches / renders / ref）
```

## 快速开始

### 1. 安装依赖并本地启动（推荐）

```bash
npm install
npm run dev
```

或在无 Node/Wrangler 环境下直接起静态服务预览：

```bash
npm run preview:static
# 访问 http://127.0.0.1:8787
```

### 2. 部署到 Cloudflare Workers

```bash
npx wrangler login
npm run deploy:dry-run   # 校验打包与配置
npm run deploy           # 部署到 Cloudflare Workers
```

## 接入新设计项目

1. 将你的设计稿放入 `public/assets/`（可按阶段分目录，如 `sketches/`、`iterations/`、`finals/`）。
2. 编辑 [`public/wall.config.json`](public/wall.config.json)：
   - 修改 `project`（品牌角标、标题、副标题、`storageKey`、导出文件名前缀）。
   - 修改 `brief`（侧边抽屉中的需求红线与设计路线，如不需要可留空数组）。
   - 修改 `categories` 与 `items`（指向 `public/assets/...` 中的图片）。
3. 刷新预览并执行 `npm run deploy`。

> 当前仓库中保留了首批真实 VI 设计探索稿作为开箱展示样本，后续迭代将替换为通用占位设计稿并支持多项目/在线投递。

## 后续迭代路线图（Roadmap）

- [ ] **通用化与多项目支持**：支持按项目/空间（Space / Project）切换，提供 CLI 或脚本自动扫描目录生成 `wall.config.json`（含自动读取图片尺寸）。
- [ ] **示例素材通用化**：用内置开源/自绘占位设计稿替换当前演示样本。
- [ ] **在线稿件投递（Drop）与版本演进（Evolution）**：接入 Cloudflare R2 存储稿件上传、版本历史链（v1 → v2 → v3）与分屏/滑块对比。
- [ ] **多人实时协作评论**：接入 Cloudflare Workers API + D1（持久化说明、图上标点评论与点赞/收藏），保留纯静态 `localStorage` 降级模式。
- [ ] **分享与访问控制**：支持评审链接权限（只读 / 可评论 / 投递口令）或 Cloudflare Access 集成。

## License

MIT
