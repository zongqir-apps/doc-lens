# DocLens 🔍

<p align="center">
  <strong>Modern, Ultra-Lightweight & High-Performance Knowledge Base and Code Projection Engine</strong><br>
  <em>Single Go Binary · Zero npm/Node.js Dependencies · Cloudflare Pages Static Export · Excerpts & Pen Mode · Offline-First PWA · Built-in TTS</em>
</p>

<p align="center">
  <a href="README.md"><strong>English</strong></a> |
  <a href="README_zh.md"><strong>简体中文</strong></a> |
  <a href="https://doclens.zongqir.com"><strong>Live Demo</strong></a>
</p>

<p align="center">
  <a href="https://golang.org"><img src="https://img.shields.io/badge/Go-1.25+-00ADD8?style=flat&logo=go" alt="Go Version"></a>
  <a href="https://github.com/zongqir-apps/doc-lens/pkgs/container/doc-lens"><img src="https://img.shields.io/badge/Docker-ghcr.io-blue?style=flat&logo=docker" alt="Docker"></a>
  <a href="#"><img src="https://img.shields.io/badge/Idle%20RAM-~15MB-success?style=flat" alt="Idle RAM"></a>
  <a href="#"><img src="https://img.shields.io/badge/Idle%20CPU-0.0%25-brightgreen?style=flat" alt="Idle CPU"></a>
  <a href="#"><img src="https://img.shields.io/badge/Cold%20Start-%3C5ms-blueviolet?style=flat" alt="Cold Start"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=flat" alt="License"></a>
</p>

---

## 💡 Core Philosophy

Traditional knowledge base setups often introduce heavy runtime stacks, multi-container orchestration, and steep operational overhead.

**DocLens takes an uncompromisingly minimalist and pragmatic approach:**
- **Single Static Binary & Dual Delivery Modes**: The entire backend, authentication, file scanning, and native vanilla frontend (HTML/CSS/JS) are packed into a single executable via Go `//go:embed`. Run it as a self-hosted server or compile any folder into a zero-backend Cloudflare Pages static book (`doc-lens build-pages`) with zero-upload browser local-folder preview.
- **Direct Filesystem Mapping**: Zero external database. Your Markdown files, folders, and code files are your database. No vendor lock-in.
- **Beyond Plain Text Reading**: Built-in lightweight Excerpts & Highlights (with mobile Tap-to-Highlight Pen Mode), Neural TTS podcast player with sleep timer & offline cache, Mermaid architecture diagrams, instant mindmaps, and an installable offline-first PWA experience.
- **Strictly Read-Only Over Repositories**: DocLens never mutates repository files or spawns arbitrary shell runners from the web UI; use the 1-click "Copy for AI" bridge (whole doc, text selection, or batched excerpts) to continue editing or analysis in your external AI workflow.

---

## 📊 Performance & Resource Profile

- **Idle Memory (RAM)**: `~15 MB` (Static silence during idle, ultra-low resource footprint)
- **Idle CPU Usage**: `0.0%` (Event-driven Go runtime without redundant background loops)
- **Cold Start Time**: `< 5 ms` (Instant start, zero compilation or container wait)
- **Database Dependency**: `0` (Zero external database required; reads filesystem directly)
- **Frontend Toolchain**: `0 npm / 0 Node.js` (Pure vanilla HTML5/CSS3/ES6 embedded statically)
- **Offline Asset Guarantee**: Ships with embedded CJK typography packs (~43MB Woff2 fonts) for 100% offline, publication-grade reading.

---

## ✨ Key Features

### 1. 🚀 Extreme Lightweight, Multi-Repo Desk & Dual Delivery
- **~15MB Idle RAM consumption**, zero CPU overhead when idle, and sub-5ms cold startup.
- **Multi-Repo Global Desk & Monograph Overview**: Groups multiple repositories into a curated shelf with cross-repo resume, fresh updates feed, 1-step top-bar workspace switcher, and promoted `README` / `AGENTS` hero pills.
- **Self-Hosted or Pure Static Book**: Deploy via a single binary / Docker container, or run `doc-lens build-pages` to export any folder into a zero-backend Cloudflare Pages site (complete with clean-URL OG/SEO HTML shells and zero-upload browser local-folder preview).

### 2. 🎧 Listen to Articles (TTS) & Playlist Queue
- **Neural Voice Narration**: Turn technical articles and deep-dive research into podcasts with natural voice synthesis (Finance narrator, Documentary tone, Conversational voices).
- **Listen Later Queue**: Drawer-style playlist queue to save and auto-play articles back-to-back during commutes or bedtime.
- **Floating Audio Dock**: Background playback bar with playback rate control (0.75x - 2.0x), quick navigation, and mp3 download.

### 3. 🎨 Neutral Typography, Diagrams & Instant Mindmaps
- **Neutral Light & Graphite Dark Themes**: Balanced dual palettes with unified reading columns (`700px` / `780px` / `960px`), currency-safe KaTeX math, straight-bar GitHub Alerts, and one-click switcher for system fonts, Alibaba PuHuiTi, LXGW WenKai, and Source Han Serif.
- **Mermaid Vector Diagrams**: Renders Mermaid flowcharts, sequence diagrams, and state graphs with adaptive fit and a fullscreen zoom/pan lightbox featuring a floating bottom action bar (`Copy / Download / Share`).
- **Instant Mindmaps**: Generate visual hierarchical outline mindmaps for any article with a single click.

### 4. 📱 Native-Grade Offline-First PWA & Touch Ergonomics
- **Installable App Shell & Instant Update Detection**: Dynamic Service Worker versioning (`/sw.js` + `/api/version`) notices server rebuilds immediately on tab resume and lets you refresh in one tap.
- **Offline Shelf & One-Click Folder Caching**: Cache entire columns/directories and TTS audio tracks offline (with Range 206 seeking support) and inspect storage usage in the Offline Shelf.
- **Clean Ghost Header & Touch-First Reading**: Compact ghost top header (6-icon mobile ceiling, zero bottom tab bar clutter), draggable edge-snapping TOC & Pen FABs, left/right swipe chapter navigation, expandable full-screen podcast sheet with sleep timer, anti-popup reading lock, desktop WCO unified titlebar + context menus, and floating text-selection toolbar (`Excerpt / Copy Quote / Search / Copy for AI`).

### 5. ✍️ Lightweight Excerpts, Highlights & Mobile Pen Mode
- **4-Mode Adaptive Storage**: Syncs across devices via `/api/annotations` in self-hosted mode, and works out of the box via browser `localStorage` (with Markdown export and JSON backup/import) in Cloudflare Pages static and local-folder modes.
- **Persistent Highlights & 5-Level Locator**: Save quotes in 4 restrained styles (`amber / blue / green / wavy underline`) with inline notes, 3-tier scope mirroring (`Global Desk / Publication / Current Doc`) in the right rail & mobile drawer, and a resilient 5-level text/heading locator for jumping back even after edits.
- **Mobile Tap-to-Highlight Pen Mode**: Toggle the pen FAB on mobile to suppress OS selection / Chrome Touch-to-Search popups, tap individual sentences to highlight, and drag start/end handles to fine-tune boundaries.

### 6. 🛡️ Secure Read-Only Sharing & Session Hardening
- **Read-Only Public Sharing**: Generate unique tokenized links (`/s/:id`) for single docs or full folder columns with configurable expiration, multi-channel origin switchers, optional passcodes, and HttpOnly passcode cookies (no plaintext password left in URLs).
- **Strict Isolation & Zero Write Surface**: Shared links isolate guests to the shared doc/folder only; DocLens itself keeps a minimal read-only surface over repositories with zero remote shell execution.
- **180-Day Safe Session**: Salted bcrypt password verification and HttpOnly session cookies.

---

## 🚀 Quick Start

### Option 1: Docker / Docker Compose (Recommended)

#### Mode A: Single Data Volume (Easiest - Auto initializes config and docs)
```bash
docker run -d \
  --name doc-lens \
  -p 18086:18086 \
  -v ./data:/data \
  ghcr.io/zongqir-apps/doc-lens:latest
```
> **Note**: DocLens automatically generates `config.yaml`, `docs/`, and `state/` inside `./data`. Backups and migrations require only copying this single folder!

#### Mode B: Mount a Single Existing Markdown Folder (Read-Only Safe)
```bash
docker run -d \
  --name doc-lens \
  -p 18086:18086 \
  -v ./data:/data \
  -v /path/to/your/markdown/notes:/docs:ro \
  ghcr.io/zongqir-apps/doc-lens:latest
```

#### Mode C: Zero-YAML Multi-Repo Mount (`/repos/<name>:ro`)
```bash
docker run -d \
  --name doc-lens \
  -p 18086:18086 \
  -v ./data:/data \
  -v /path/to/obsidian:/repos/obsidian:ro \
  -v /path/to/work-docs:/repos/work:ro \
  -v /path/to/books:/repos/books:ro \
  ghcr.io/zongqir-apps/doc-lens:latest
```
> **Notes**: Each subfolder mounted under `/repos/<name>` is auto-discovered as an independent repository (with route `/<name>` and optional `.doclens.yaml` metadata for display name/`ignore_dirs`). Pass `--user $(id -u):$(id -g)` on non-1000 UID hosts (Synology/Unraid), and set `DOCLENS_TRUSTED_PROXIES=private` (or your proxy CIDR) when running behind a containerized reverse proxy.  
> **Ultra-Minimal Scratch Image**: Built on `FROM scratch` (zero OS packages, zero shell, zero Python, non-root UID `1000`, embedded `time/tzdata`, config-aware static `HEALTHCHECK`, ~60 MB total including 48 MB offline Chinese fonts). Container builds disable local `edge-tts` by default (`tts_enabled: false`); set `DOCLENS_TTS_API_BASE` to connect any OpenAI-compatible HTTP TTS service (OpenAI / Kokoro / SiliconFlow / FishSpeech) with zero extra image overhead.

#### With Docker Compose:
```yaml
services:
  doc-lens:
    image: ghcr.io/zongqir-apps/doc-lens:latest
    container_name: doc-lens
    restart: unless-stopped
    # Uncomment on non-1000 UID hosts (e.g. Synology 1026:100, Unraid 99:100):
    # user: "${UID:-1000}:${GID:-1000}"
    ports:
      - "18086:18086"
    volumes:
      # Persistent config & state (shares, sessions, listen queue, audio cache)
      - ./data:/data
      # Mode B: Mount a single existing notes folder (Optional)
      # - /path/to/my/notes:/docs:ro
      # Mode C: Multi-repo zero-YAML mount (Recommended)
      # - /path/to/obsidian:/repos/obsidian:ro
      # - /path/to/work:/repos/work:ro
    environment:
      - TZ=Asia/Shanghai
      # Optional environment overrides:
      # - DOCLENS_INITIAL_PASSWORD=change_me_strong_password
      # - DOCLENS_TRUSTED_PROXIES=private
      # - DOCLENS_WATCH_MODE=auto
```
Run `docker compose up -d` and visit `http://localhost:18086`.  
*Default login password: `admin888` (customizable in config.yaml or via DOCLENS_INITIAL_PASSWORD).*

---

### Option 2: Pre-compiled Binary

1. Download the latest binary for your OS and architecture from [GitHub Releases](https://github.com/zongqir-apps/doc-lens/releases).
2. Run the executable directly or quick-mount any local directory without editing `config.yaml`:
```bash
./doc-lens --dir ~/my-notes --port 18086
```

---

### Option 3: Build from Source

```bash
# Clone the repository
git clone https://github.com/zongqir-apps/doc-lens.git
cd doc-lens

# Build single static binary
go build -o bin/doc-lens .

# Start the service
./bin/doc-lens
```

---

### Option 4: Zero-Backend Cloudflare Pages Static Book (`build-pages`)

Export any Markdown/code folder (single-book or `zh-CN/` + `en-US/` multi-locale) into a pure-static bundle with zero server runtime:

```bash
# Build static showcase bundle
./bin/doc-lens build-pages \
  --dir ./demo-book \
  --out ./dist-pages \
  --title "My Handbook" \
  --site-url "https://doclens.zongqir.com"

# Deploy directly to Cloudflare Pages
npx wrangler pages deploy ./dist-pages --project-name my-book
```

---

## ⚙️ Configuration (`config.yaml`)

```yaml
port: 18086
host: "0.0.0.0"

auth:
  initial_password: "admin888"   # Automatically hashed into bcrypt on first launch
  session_secret: ""             # Auto-generated 32-byte high-entropy key if empty
  session_days: 180              # Persistent session duration

repositories:
  - id: docs
    name: "Tech Knowledge Hub"
    path: "./docs"               # Path to your local Markdown repository
    route_prefix: "/docs"        # Web route prefix
    description: "Core Architecture & Engineering Notes"
    # group: "Engineering"         # Optional Global Desk shelf group
    # role: "library"              # Optional: "library" (default) | "utility" (demoted file browser)
    # accent: "#356ae6"            # Optional #RRGGBB spine color override
    ignore_dirs:
      - ".git"
      - "node_modules"
    # include_dirs:                # Optional scoped opt-in for globally restricted dir names (e.g. "vault")
    #   - "vault"                  # Dotfiles, nested ignored dirs, and explicit ignore_dirs stay blocked

audio_cache_max_mb: 200          # LRU cap for generated TTS audio cache

# Optional: Cross-environment TTS provider (auto | openai | edge-cli | disabled)
tts:
  provider: "auto"
  api_base: ""                   # OpenAI / Azure / Kokoro / FishSpeech / SiliconFlow /v1 endpoint
  api_key: ""
  model: "tts-1"

# Optional: Structured logging & Prometheus metrics
log_format: "text"               # text | json
log_level: "info"                # debug | info | warn | error
metrics_public: false            # Set true to expose /api/metrics without auth inside private networks
```

### Observability & Session Security Endpoints
- `GET /healthz`: Liveness probe (used by built-in `doc-lens healthcheck` container `HEALTHCHECK`).
- `GET /readyz`: Readiness probe verifying mounted repositories & state directory.
- `GET /api/metrics`: Prometheus text exposition metrics (authenticated by default).
- `POST /api/auth/revoke-all` (or `POST /api/auth/logout?all=true`): Instantly invalidates all issued 180-day sessions across devices with zero external DB. Password rotation also auto-invalidates old sessions.

---

## 🐧 Systemd Service (Linux)

Create `~/.config/systemd/user/doc-lens.service`:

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

Manage the service:
```bash
systemctl --user daemon-reload
systemctl --user enable --now doc-lens
systemctl --user status doc-lens
```

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).
