# DocLens Agent 开发指南与架构速查手册 (AGENTS.md)

本文件是为 AI 编程助手（Agent）定制的**项目全局架构地图与操作规范**。每次进入本仓库，请优先参考本文档，**严禁无意义的全库盲搜与过度探测**，直接直达目标文件。

---

## 1. 核心架构与文件职责速查

DocLens 是一个轻量级、单二进制的本地技术文档/代码透视知识库系统（Go 后端 + 零构建原生 ES Modules 前端 SPA + `//go:embed` 打包）。

### 后端模块 (`*.go`)
| 文件路径 | 职责范围 |
| :--- | :--- |
| **`main.go`** | CLI 参数解析（含 `--dir`/`--port`/`build-pages`/`healthcheck`/`version`）、依赖装配、HTTP Server 启动与全链路优雅停机 |
| **`export_pages.go`** | Cloudflare Pages 零后端静态书编译器（`doc-lens build-pages`）：输出哈希化前端壳、`static-data/` 索引/文档 JSON、`raw/` 安全附件、章级 OG/SEO HTML 壳与带沙箱 CSP 的 `_headers`/`_redirects` |
| **`server.go`** | 路由注册、嵌入式静态资源版本哈希 + `importmap`/懒加载哈希/CSP/SW 预缓存自动生成、结构化脱敏日志与 `X-Request-ID`、Gzip、安全头与分级限流中间件 |
| **`observability.go`** | `/healthz`、`/readyz`、Prometheus `/api/metrics`、标准库 `log/slog` 初始化、低基数路由归并与内置 `healthcheck` 探针 |
| **`handlers_auth.go`** | 认证鉴权中间件、登录（仅 HttpOnly Cookie，不暴露明文 token）、`POST`-only 登出、全端会话吊销（`/api/auth/revoke-all`）与能力探测（`tts_enabled`） |
| **`handlers_repo.go`** | 仓库列表（附 `GetRepoSummaries` 篇数与最近非元文件更新时间）、目录树、最近更新（支持 `repo=all` 跨库去重并过滤元文件）、文档内容、搜索与 `/raw/` 沙箱直读 |
| **`handlers_audio.go`** | 语音音色列表、`voice` 白名单校验、TTS 合成接口、安全 URL 编码与音频流服务 |
| **`handlers_share.go`** | 分享 CRUD、专栏目录树投影、提取码请求头 + HttpOnly 限域 Cookie 校验、`isWithinSubtree` 隔离与访客音文/附件接口 |
| **`repo.go` / `watcher.go` / `watcher_fs_*.go` / `frontmatter.go` / `search.go`** | 目录扫描（禁软链）、`SafeResolve`、官方 `singleflight` 树刷新并发合并、预算制 `fsnotify` + NFS/SMB/VirtioFS 自动降级 SWR 双轨保鲜、基于 `golang-lru/v2` 的 64MB 真 LRU 文档缓存、`yaml.v3` Frontmatter 解析、跨库去重 + `sahilm/fuzzy` 模糊标题搜索 |
| **`auth.go` / `config.go`** | bcrypt 密码验证与环境变量重启幂等哈希、绑定密码哈希与 `session_epoch` 的派生 HMAC 会话、默认回环可信代理守卫（支持 `DOCLENS_TRUSTED_PROXIES`）、基于 `golang.org/x/time/rate` + 有界 LRU（零后台清理协程）的限流器、容器 Mode A/B/C（`/repos` 零 YAML 多仓自动发现）、可选多仓书架元数据（`group` / `role: utility` / `accent`）与自定义端口健康检查探测 |
| **`share.go` / `tts.go` / `tts_provider.go` / `listen.go` / `user_state.go`** | 分享持久化（`0600`）、可插拔 `TTSProvider`（OpenAI 兼容 HTTP + `edge-cli` + 禁用降级）、`voice` 白名单防穿越、官方 `singleflight` 停机可取消 TTS 合成 + `yuin/goldmark` AST 口语提取、稍后听队列持久化、跨设备收藏/最近阅读/滚动进度持久化（`/api/user-state`） |

### 前端模块 (`web/`)
所有前端文件在编译时通过 `//go:embed web/*` 嵌入二进制，修改后必须重新编译并重启服务。前端坚持**零构建工具（No Node/Webpack/Vite）**，使用浏览器原生 ES Modules（服务端自动生成带 `?v=` 哈希的 `importmap`、`modulepreload` 与 SW 预缓存清单）。

| 文件路径 | 职责范围 |
| :--- | :--- |
| **`web/index.html`** | SPA 骨架与 DOM 结构（零内联 `<script>` 与 `on*=`，匹配严格 CSP） |
| **`web/js/theme-boot.js` / `i18n*.js`** | 同步首屏主题防闪烁脚本；拆分的 `i18n-zh.js` / `i18n-en.js` 词典与轻量 `i18n.js` 运行时 |
| **`web/js/app.js`** | ES Module 入口：`initApp()`、DOM 绑定、URL `?pwd=` 清理与路由编排 |
| **`web/js/lucide.min.js` / `modules/icons.js` / `state.js` / `utils.js`** | 官方本地化 `lucide@1.94.0` 图标库与轻量适配层（静态 HTML `<i data-lucide>` + 动态 `icon()` 直调 `lucide.createElement()`，零手写 SVG path）、全局状态容器、纯工具函数（`escapeHtml`、`joinRoute`、`encodeRoutePath`、`unescapeHtml` 安全序） |
| **`web/js/modules/sanitize.js`** | 基于 **DOMPurify 3.5** 的严格 HTML 清洗（禁用 `id`/`name` + `SANITIZE_NAMED_PROPS`、多属性与 `srcset` URL 校验、防 mXSS/DOM Clobbering）、Pandoc 货币安全公式提取、强调修复与 Frontmatter 剥离 |
| **`web/js/modules/preferences.js` / `fab.js` / `dialog.js`** | 主题/字体（按需懒加载）/栏宽/字号/i18n、外观与系统拆分浮层（Floating UI 定位）、分层 Escape 与焦点管理；独立可拖拽吸附 FAB 模块；通用无原生确认弹层与 Focus Trap 辅助 |
| **`web/js/modules/api.js` / `static-provider.js` / `local-dir-provider.js`** | 统一数据层代理（Go API / CF Pages 纯静态 `static-data/` 内存搜索 / 浏览器本地目录零上传直读三轨路由）与能力门控 |
| **`web/js/modules/auth.js` / `tree.js` / `favorites.js` / `search.js` / `repo-meta.js` / `workspace-switcher.js`** | 认证与 `clearPrivateSessionState()`；仓库切换与惰性目录树（大树跳过 sessionStorage）；收藏/最近阅读（多仓跨库展示并标短名）；全局搜索弹窗（默认跨全库并支持刊名直达）；纯仓库元数据解析/分组/色脊辅助；顶栏 1 步切库弹层（桌面 Popover / 手机 BottomSheet）与侧栏分组下拉渲染 |
| **`web/js/modules/reader.js` / `doc-cache.js` / `doc-viewers.js` / `user-state.js` / `prefetch.js` / `pagination.js` / `desk.js` / `dashboard.js` / `markdown.js` / `markdown-code.js`** | 文档读取与独立 120 篇 / 12MB 双限额内存 LRU 缓存模块；跨设备阅读进度按分节时间戳同步；PDF/HTML/代码专职查看器；主文档 P0 抢占 + 闲时同目录元数据增量批拉（`/api/content/batch`）；WeakMap 扁平翻页；Linear 全局书桌（`/`：跨库续读 + 全站新鲜墨迹 + 分组书架）；单刊扉页概览（`/<repo>`）；Markdown 与拆分代码块增强/复制/折叠模块 |
| **`web/js/modules/mermaid.js` / `mermaid-engine.js` / `mermaid-lightbox.js`** | Mermaid 懒渲染调度、无 DOM 纯算法引擎（语法自愈/拓扑分析/智能选向/软折行）、基于 **@panzoom/panzoom** 的全屏架构图与图片缩放视窗 |
| **`web/js/modules/mindmap.js` / `toc.js` / `floating-ui.js`** | Markmap 思维导图钻取、基于 **@floating-ui/dom** 的锚点浮层定位、Pointer Events 统一可拖拽左右侧栏与桌面/移动 TOC 大纲导轨 |
| **`web/js/modules/audio.js` / `listen-queue.js`** | 底层语音播放条/TTS 合成/MediaSession；稍后听队列 CRUD、当前文档听书卡片、全屏播客卡片与睡前定时关闭 |
| **`web/js/modules/share-admin.js` / `share-hub.js` / `share-reader.js`** | 单篇文档分享弹窗与多通道配置；全局公开分享管理中心 Hub；访客阅读模式（`X-DocLens-Passcode` 头 + Cookie 免 URL 明文密码） |
| **`web/js/modules/pwa.js` / `pwa-offline.js` / `pwa-mobile.js` / `pwa-selection.js` / `web/sw.js`** | PWA 更新检测与 WCO 标题栏、离线书架与目录/队列离线缓存、移动端虚拟键盘避让与左右滑切章手势、基于 **@floating-ui/dom** 的正文划词动作浮层、零拷贝 `Blob.slice` Range 206 Service Worker |
| **`web/css/01-base-header.css` ~ `13c-monograph-overview.css`** | 按精确层叠顺序拆分的 22 个模块化样式表（均 `<800` 行，覆盖顶栏 Ghost 语言 / 工作区与目录树 / 正文与首页宽屏仪表盘 / Markdown、表格滚动容器与媒体 / TOC 弹窗动效与导图 / 悬浮球与响应式 / 搜索命中步进与音频 / 分享弹窗与管理中心 / WCO 与 PWA v2 / 打印排版 / 焦点环与动态减弱 / 顶栏一步切库弹层、Linear 全局书桌与单刊扉页） |

---

## 2. 编译构建、测试与热重启标准流程 (Runbook)

```bash
# 1. 运行 Go 安全与并发竞态回归测试：
go test -race ./...

# 2. 运行前端 ES Module 与 XSS 白名单清洗单测：
node --test tests/frontend/*.test.mjs

# 3. 统一编译命令：
go build -ldflags="-s -w" -o bin/doc-lens .

# 4. 重启 systemd 用户服务：
systemctl --user restart doc-lens

# 5. 验证服务状态（确保 active 即可）：
systemctl --user is-active doc-lens
```

> **注意**：
> - 勿运行 `go vet` 或尝试重新下载 Go 工具链。
> - 服务运行在系统用户级服务 `doc-lens.service`，监听端口以 `config.yaml` 为准（当前为 `18086`）。
> - 前端测试放在仓库根 `tests/frontend/`（不放在 `web/` 下，避免被 `//go:embed web/*` 打进二进制）。

---

## 3. Agent 行为准则 (Rules for AI)

1. **按模块直达**：修改逻辑时直接定位对应 `handlers_*.go`、`web/js/modules/*.js` 或 `web/css/0*.css`，禁止全盘盲搜。
2. **单文件行数红线**：新增或修改前端手写 JS/CSS 模块原则上不超过 **800 行**，超出前先按职责边界拆分。
3. **选库与自研分层准绳**：遇到**安全对抗（XSS/mXSS）、完整语法规范（YAML/CommonMark/GFM）、跨端物理手势、经典数据结构（LRU/令牌桶）**，优先引入成熟单文件库而非手写脆弱正则或状态机；但需遵守分层预算：
   - **前端首屏主路径**：单库 `≤ 40 KB gzip`、总量 `≤ 150 KB gzip`，必须为单文件自包含 ESM/UMD、零 `eval`/`new Function`、零外链 CDN（符合严格 CSP）。
   - **前端按需懒加载**：放宽至 `≤ 1 MB`（如 Mermaid / Markmap / KaTeX）。
   - **Go 后端**：纯 Go 零 CGO 库放宽至 `≤ 2–3 MB`，拒绝引入重 Web 框架或 CGO 依赖。
   - **高业务耦合能力坚持自研**：如 `mermaid-engine.js` 的中文 LLM 语法自愈与竖屏选向、多仓库内链解析与 `/raw/` 沙箱路由。
4. **保持轻量与零构建**：前端坚持纯原生 ES Modules，修改模块文件后无需手改 `sw.js` 或 `importmap`（`server.go` 启动时自动哈希并注入）。
5. **改完即闭环**：修改前后端代码后，必须完成「测试 -> 编译 -> 重启服务 -> 校验端口与真实响应」。
6. **多仓书架配置约定**：在 `config.yaml` 新增知识库时，优先按领域填写可选 `group`（当前 3 组：`认知与财富`、`工程与架构`、`实战与专题`；不填则自动归入末尾「其他知识库」）；物理超集/文件浏览器类仓库（如 `all-code`）标注 `role: utility` 以从书架和跨库动态流沉降；`accent: "#RRGGBB"` 仅需自定义书脊色时可选填写（默认按 `id` 哈希确定性分配）。

---

## 4. 远程备份与版本控制 (Git)
- **远程仓库**：`git@gitee.com:zongqir-os/doc-lens.git`（分支 `main`）
- **编译产物**：已配置 `.gitignore` 排除 `bin/` 二进制。
- **提交与推送**：功能修改闭环后，执行 `git add . && git commit -m "..." && git push origin main` 备份。
