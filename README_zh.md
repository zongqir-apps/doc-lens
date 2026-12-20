# DocLens 🔍

<p align="center">
  <strong>现代极简、高性能的轻量级技术文档与 Markdown 知识库系统</strong><br>
  <em>单 Go 二进制交付 · 零 npm/Node.js 依赖 · Cloudflare Pages 纯静态书导出 · 轻摘录与荧光笔 · 离线优先 PWA · 原生 TTS 播客听书</em>
</p>

<p align="center">
  <a href="README.md"><strong>English</strong></a> |
  <a href="README_zh.md"><strong>简体中文</strong></a> |
  <a href="https://doclens.zongqir.com"><strong>在线演示</strong></a>
</p>

<p align="center">
  <a href="https://golang.org"><img src="https://img.shields.io/badge/Go-1.25+-00ADD8?style=flat&logo=go" alt="Go Version"></a>
  <a href="https://github.com/zongqir-apps/doc-lens/pkgs/container/doc-lens"><img src="https://img.shields.io/badge/Docker-ghcr.io-blue?style=flat&logo=docker" alt="Docker"></a>
  <a href="#"><img src="https://img.shields.io/badge/内存常驻-~15MB-success?style=flat" alt="Idle RAM"></a>
  <a href="#"><img src="https://img.shields.io/badge/待机CPU-0.0%25-brightgreen?style=flat" alt="Idle CPU"></a>
  <a href="#"><img src="https://img.shields.io/badge/冷启动-%3C5ms-blueviolet?style=flat" alt="Cold Start"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=flat" alt="License"></a>
</p>

---

## 💡 核心设计理念

传统的知识库方案往往依赖庞大的运行时环境和多层外部数据库堆叠。

**DocLens 坚持走极致克制且实用的极简主义路线：**
- **单二进制双形态交付**：Go 后端、安全鉴权、目录索引与纯原生前端（HTML/CSS/JS）通过 `//go:embed` 完整打包进单个独立二进制；既可自托管常驻服务，也可用 `doc-lens build-pages` 一键导出零后端 Cloudflare Pages 纯静态在线书，并附带浏览器内存本地目录零上传直读。
- **直读本地目录**：不依赖任何外部数据库。你的 Markdown 文件与代码仓库就是你的知识库，永无数据孤岛与供应商绑定。
- **超越传统纯文本**：原生内置轻摘录与高亮（含手机端荧光笔轻触划线）、智库级 TTS 播客听书（含睡前定时与离线音频缓存）、Mermaid 矢量架构图、一键思维导图，以及可安装到桌面的离线优先 PWA 体验。
- **纯净只读安全边界**：服务端不写仓库文件、不托管子进程执行器，零远程代码执行攻击面；文章、划词与批量摘录支持一键复制带路径上下文，粘贴到 ChatGPT / Claude / Paseo 等外部 AI 对话工作台即可顺畅继续分析或改稿。

---

## 📊 性能与资源规格 (Performance Profile)

- **待机内存常驻**：`~15 MB`（无高并发请求时纯粹静默，极低开销）
- **待机 CPU 消耗**：`0.0%`（Go 原生高效事件调度，无后台无效事件循环）
- **冷启动耗时**：`< 5 ms`（毫秒级极速直出，开箱立即可用）
- **数据库依赖**：`0`（零外部数据库，直读磁盘 Markdown 与代码结构）
- **前端构建链**：`0 npm / 0 Node.js`（纯原生单体嵌入，无构建泥潭）
- **离线资产保障**：内置全量离线精美中文字体包（霞鹜文楷、阿里普惠等 ~43MB），完全断网环境下依然享有出版级排版。

---

## ✨ 核心特性一览

### 1. 🚀 极致轻量、全局书桌与双形态交付
- **内存常驻仅 ~15MB**，待机 CPU 占用 0.0%，冷启动时间小于 5ms。
- **多仓全局书桌与单刊扉页**：自动按分组呈现知识库书架、跨库续读与最新更新流，顶栏一步切库，单刊扉页直达 `README` / `AGENTS` 导读与协议。
- **自托管与纯静态书双轨**：复制单个二进制或一条 Docker 命令即可部署；运行 `doc-lens build-pages` 可导出零后端 Cloudflare Pages 纯静态书（自动生成章级 OG/SEO 静态壳与浏览器本地目录零上传直读）。

### 2. 🎧 听文章（TTS）与稍后听播放队列
- **智库级语音解说**：支持云希（冷峻财经叙事）、云健（沉郁知性旁白）、晓晓（清澈温和）等多重质感音色，把技术文章与研报直接变成通勤播客。
- **稍后听抽屉队列**：支持将文章加入队列，通勤或睡前按顺序连续播放。
- **悬浮音频控制条**：支持 0.75x ~ 2.0x 调速、章节快速翻篇、MP3 音频直接下载。

### 3. 🎨 中性双色排版、Mermaid 架构图与一键思维导图
- **纯净中性浅色与石墨暗色**：统一阅读栏宽（`700px` / `780px` / `960px`），货币安全 KaTeX 公式、直边语义 Alert、任务列表复选框，内置霞鹜文楷、阿里普惠、思源宋体与系统原生 4 种字型自由切换。
- **Mermaid 矢量架构图**：原生支持流程图、时序图、状态图等矢量渲染与自适应缩放，点击进入全屏无极缩放视窗并配有底部悬浮操作栏（复制 / 下载 / 系统转发）。
- **一键思维导图**：自动解析文章层级大纲，秒级生成清晰的全局大纲脑图。

### 4. 📱 原生级离线 PWA 与触控阅读体验
- **服务端更新秒级感知**：基于动态版本指纹的 Service Worker（`/sw.js` + `/api/version`），切回前台自动感知服务端更新并一键热刷新；默认提供防弹窗阅读锁，兼顾正文与代码块按需划词。
- **离线书架与整专栏缓存**：支持单篇与整目录一键离线缓存，兼容 Range 206 离线音频拖动进度，并可在离线书架查看本机缓存用量与按需清理。
- **极简顶栏与移动端交互**：收口为紧凑 Ghost 顶栏（手机端 6 图标上限，去除多余底部常驻 Tab 栏），配可拖拽贴边吸附的大纲与荧光笔双悬浮球、左右滑切上下篇、可展开全屏播客卡片与睡前定时关闭、桌面 WCO 一体化标题栏与右键菜单，以及划词浮层（摘录 / 复制引用 / 站内搜 / 复制给 AI）。

### 5. ✍️ 轻摘录、持久高亮与手机端荧光笔模式
- **4 模式自适应存储**：自托管模式经由 `/api/annotations` 跨端云同步；Cloudflare Pages 纯静态书与本地目录模式开箱走浏览器 `localStorage` 本地存储（支持一键导出 Markdown 与 JSON 备份/导入）。
- **4 种克制高亮样式与 5 级定位回跳**：支持琥珀 / 晴蓝 / 翠绿 / 波浪下划线与行内批注，右侧大纲栏与手机抽屉镜像三级作用域（全局书桌 / 当前刊物 / 当前文档），原稿轻度修改后仍可经 5 级文本与标题定位稳定回跳。
- **手机端荧光笔轻触划线**：点击右下角笔形悬浮球进入「**荧光笔**」模式，自动锁死系统选区与 Chrome 轻触搜索弹窗，点按整句即划线，并支持拖拽首尾圆点手柄按字符微调范围。

### 6. 🛡️ 专属免密安全分享与会话保障
- **单篇与专栏只读分享**：一键生成独立分享链接（`/s/:id`），支持单篇文档或整套专栏目录分享、多通道域名切换、灵活有效期及 4 位提取码校验（HttpOnly 限域 Cookie，不在 URL 中残留明文密码）。
- **严格权限隔离与零写入面**：访客进入只读分享模式后严格隔离在当前文档/专栏范围，系统本身对仓库零写入、零命令执行风险。
- **180 天长效免密**：采用 bcrypt 密码加盐哈希与 HttpOnly Cookie 签名防篡改机制。

---

## 🚀 快速上手 (Quick Start)

### 方式一：Docker 一键运行（推荐）

#### 模式 A：单数据卷模式（最简方案，自动初始化配置与文档）
```bash
docker run -d \
  --name doc-lens \
  -p 18086:18086 \
  -v ./data:/data \
  ghcr.io/zongqir-apps/doc-lens:latest
```
> **说明**：DocLens 会自动在 `./data` 下生成 `config.yaml`（配置文件）、`docs/`（文档库）和 `state/`（状态与日志）。迁移备份只需拷贝这一个文件夹！

#### 模式 B：单目录只读挂载现有笔记（可叠加 `/data` 持久化状态）
```bash
docker run -d \
  --name doc-lens \
  -p 18086:18086 \
  -v ./data:/data \
  -v /本地已有Markdown笔记绝对路径:/docs:ro \
  ghcr.io/zongqir-apps/doc-lens:latest
```

#### 模式 C：多目录零 YAML 自动分仓（把关注的目录直接挂进 `/repos/<仓库名>`）
```bash
docker run -d \
  --name doc-lens \
  -p 18086:18086 \
  -v ./data:/data \
  -v /本地/obsidian:/repos/obsidian:ro \
  -v /本地/工作架构:/repos/work:ro \
  -v /本地/读书笔记:/repos/books:ro \
  ghcr.io/zongqir-apps/doc-lens:latest
```
> **说明**：挂到 `/repos/<目录名>` 下的每个子目录都会零配置自动注册为独立知识库（独立路由 `/obsidian`、`/work`、顶部仓库切换与仪表盘），也可在目录根下放可选 `.doclens.yaml` 自定义中文名称与 `ignore_dirs`。  
> **权限与代理提示**：宿主机目录属主非 UID `1000`（如群晖 `1026:100`、Unraid `99:100`）时加 `--user $(id -u):$(id -g)`；前置 Docker 反代（Nginx/Traefik/Caddy）时加 `-e DOCLENS_TRUSTED_PROXIES=private`；`DOCLENS_INITIAL_PASSWORD` 重启幂等且绝不打印到日志。  
> **极简零依赖镜像**：官方镜像基于 `FROM scratch` 构建（零操作系统包、零 Shell、零 Python、非 root UID `1000`、内置 `time/tzdata` 与读取配置端口的原生 `HEALTHCHECK`，总体积仅 ~60 MB，其中 48 MB 为内嵌离线中文字体）。容器版默认关闭本地 `edge-tts`（`tts_enabled: false`），如需在容器内听书可直接配置 `DOCLENS_TTS_API_BASE` 对接 OpenAI / Kokoro / SiliconFlow / FishSpeech 等任意兼容 HTTP 接口（零额外体积开销）。

#### 使用 Docker Compose：
```yaml
services:
  doc-lens:
    image: ghcr.io/zongqir-apps/doc-lens:latest
    container_name: doc-lens
    restart: unless-stopped
    # 非 UID 1000 宿主机（群晖/Unraid 等）请按需取消注释：
    # user: "${UID:-1000}:${GID:-1000}"
    ports:
      - "18086:18086"
    volumes:
      # 持久化配置与状态（分享链接、听书队列、会话密钥与音频缓存）
      - ./data:/data
      # 模式 B：单目录只读挂载（可选）
      # - /path/to/my/notes:/docs:ro
      # 模式 C：多目录零 YAML 自动分仓（推荐）
      # - /path/to/obsidian:/repos/obsidian:ro
      # - /path/to/work:/repos/work:ro
    environment:
      - TZ=Asia/Shanghai
      # 可选环境变量覆盖：
      # - DOCLENS_INITIAL_PASSWORD=change_me_strong_password
      # - DOCLENS_TRUSTED_PROXIES=private
      # - DOCLENS_WATCH_MODE=auto
```
执行 `docker compose up -d` 即可在后台启动，浏览器打开 `http://IP:18086` 访问。  
*默认初始登录密码：`admin888`（首次登录后可在 config.yaml 或环境变量中自定义）。*

---

### 方式二：直接下载预编译二进制

1. 前往 [GitHub Releases](https://github.com/zongqir-apps/doc-lens/releases) 下载适合您操作系统的预编译包；
2. 直接运行，或用 `--dir` 零配置单命令直起任意本地目录：
```bash
./doc-lens --dir ~/my-notes --port 18086
```

---

### 方式三：源码编译

```bash
# 1. 克隆代码仓库
git clone https://github.com/zongqir-apps/doc-lens.git
cd doc-lens

# 2. 编译为单二进制文件
go build -o bin/doc-lens .

# 3. 运行服务
./bin/doc-lens
```

---

### 方式四：零后端 Cloudflare Pages 纯静态在线书 (`build-pages`)

无需任何服务端运行时，一条命令即可将任意文档目录（支持单书或 `zh-CN/` + `en-US/` 双语）编译为可免费托管的静态书包：

```bash
# 编译静态演示包
./bin/doc-lens build-pages \
  --dir ./demo-book \
  --out ./dist-pages \
  --title "我的在线手册" \
  --site-url "https://doclens.zongqir.com"

# 推送至 Cloudflare Pages 上线
npx wrangler pages deploy ./dist-pages --project-name my-book
```

---

## ⚙️ 配置文件说明 (`config.yaml`)

```yaml
port: 18086
host: "0.0.0.0"

auth:
  initial_password: "admin888"   # 首次登录密码，启动后自动转换为 bcrypt 加密哈希
  session_secret: ""             # 留空时系统首次启动自动生成 32 字节高熵随机密钥
  session_days: 180              # 登录 Cookie 保持天数

repositories:
  - id: docs
    name: "技术知识库 (Docs)"
    path: "./docs"               # 本地 Markdown/代码仓库路径
    route_prefix: "/docs"        # Web 访问路由前缀
    description: "团队内部核心技术架构与实战文档"
    # group: "工程与架构"           # 可选：全局书桌分组名称
    # role: "library"                # 可选：library（默认）| utility（沉降的文件总览入口）
    # accent: "#356ae6"              # 可选：自定义书脊色 #RRGGBB
    ignore_dirs:
      - ".git"
      - "node_modules"
    # include_dirs:                  # 可选：按仓显式放开全局受限目录名（如 vault）
    #   - "vault"                    # 点文件、嵌套受限目录与显式 ignore_dirs 仍会被拦截

audio_cache_max_mb: 200          # TTS 音频缓存容量上限（MB，超出自动 LRU 清理）

# 可选：跨环境 TTS 后端（auto | openai | edge-cli | disabled）
tts:
  provider: "auto"
  api_base: ""                   # 兼容 OpenAI / Azure / Kokoro / FishSpeech / SiliconFlow
  api_key: ""
  model: "tts-1"

# 可选：结构化日志与监控指标
log_format: "text"               # text | json
log_level: "info"                # debug | info | warn | error
metrics_public: false            # 内网部署可设为 true 供 Prometheus 免鉴权抓取 /api/metrics
```

### 可观测性与会话安全端点
- `GET /healthz`：存活探针（容器 `HEALTHCHECK` 通过内置零依赖 `doc-lens healthcheck` 子命令探测）。
- `GET /readyz`：就绪探针（校验挂载知识库可读性与状态目录状态，不泄露宿主机路径）。
- `GET /api/metrics`：标准 Prometheus 文本指标端点（默认需登录鉴权）。
- `POST /api/auth/revoke-all`（或 `POST /api/auth/logout?all=true`）：零外部数据库秒级吊销全端历史 180 天会话；修改密码也会自动作废全部旧会话。

---

## 🐧 Linux 生产环境 Systemd 托管

创建用户级服务配置文件 `~/.config/systemd/user/doc-lens.service`：

```ini
[Unit]
Description=DocLens Knowledge Base Service
After=network.target

[Service]
Type=simple
WorkingDirectory=/path/to/doc-lens
ExecStart=/path/to/doc-lens/bin/doc-lens -config /path/to/doc-lens/config.yaml
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

管理控制命令：
```bash
systemctl --user daemon-reload
systemctl --user enable --now doc-lens
systemctl --user status doc-lens
```

---

## 📄 开源许可证

本项目基于 [MIT License](LICENSE) 协议开源。
