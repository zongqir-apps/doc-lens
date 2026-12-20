---
title: DocLens Static Book Showcase
subtitle: One codebase, two modes — self-hosted Go knowledge base & zero-backend Cloudflare Pages book
author: DocLens
tags:
  - DocLens
  - Book-as-a-Site
  - Cloudflare Pages
---

# DocLens Static Book Showcase

You are reading a **zero-backend, pure-static** handbook built with a single command (`doc-lens build-pages`): no database, no server runtime, and no Node.js build chain — yet it delivers neutral light / graphite dark themes, unified reading columns (700/780/960px), directory navigation, instant in-memory full-text search, adaptive Mermaid zoom lightbox, Markmap mindmaps, local lightweight excerpts, and an offline PWA shelf.

> [!TIP]
> On desktop Chrome or Edge, click **Local Folder** in the top bar to open any local Markdown or source code directory directly in browser memory — zero uploads, zero Docker or Go setup required. On mobile devices, tap the folder icon to open local `.md`, `.pdf`, or code files directly.

## One Codebase, Two Runtime Modes

```mermaid
flowchart LR
  SRC["Single DocLens Codebase"] --> BIN["doc-lens Single Binary"]
  BIN -->|"serve (Self-Hosted)"| NAS["NAS / Docker Private Knowledge Base"]
  BIN -->|"build-pages (Static Book)"| CF["Cloudflare Pages Zero-Backend Site"]
  subgraph cluster_nas ["Self-Hosted Full Edition"]
    NAS --> N1["Real-time fsnotify Live Reload"]
    NAS --> N2["Auth & Passcode-Protected Shares"]
    NAS --> N3["TTS Audio & Cloud Sync (incl. Excerpts)"]
  end
  subgraph cluster_cf ["Cloudflare Pages Static Edition"]
    CF --> C1["Standalone Book Publishing (Book-as-a-Site)"]
    CF --> C2["In-Memory Search + Offline PWA Shelf"]
    CF --> C3["Local Excerpts + Tap-to-Highlight Pen"]
    CF --> C4["Zero-Upload Local Folder Preview"]
  end
```

## Reading Guide

- [01 Typography, Wide Tables & KaTeX Math](./01-typography-and-math.md): currency-safe math parsing, GitHub Alerts, and responsive tables.
- [02 Mermaid Diagrams & Markmap Mindmap](./02-mermaid-and-mindmap.md): Panzoom lightbox inspection and one-click document mindmaps.
- [03 Deploy to Cloudflare Pages in One Command](./03-zero-backend-deploy.md): export any folder into a static book bundle and go live.
- [04 Trade-offs & Security Boundaries](./04-self-host-vs-pages.md): when to publish static vs. when to self-host the Go server.
- [Appendix: Go Source Code Inspection](./appendix/example-export.go): browse real source code alongside Markdown in the same tree.

## Interactive Checklist

- [x] Press `Cmd/Ctrl + K` to test zero-latency title and full-text search
- [x] Open Appearance settings in the top bar to switch neutral light / graphite dark themes, font, unified column width (700 / 780 / 960px), and font size
- [x] Highlight text to save **Excerpts** locally in `localStorage` (4 highlight styles, inline notes, 5-level jump locator, and 1-click Copy for AI / Markdown / JSON backup)
- [x] On mobile, tap the pen FAB to try **Tap-to-Highlight Pen Mode** without triggering OS selection popups
- [x] Tap any Mermaid diagram to open the fullscreen zoom lightbox (with bottom Copy / Download / Share bar), or click **Mindmap** for heading drill-down
- [ ] Click **Local Folder** in the header to preview your own notes locally without uploading
