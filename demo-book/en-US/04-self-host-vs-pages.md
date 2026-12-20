---
title: Trade-offs & Security Boundaries
summary: Clear boundaries between Cloudflare Pages zero-backend static books and the self-hosted Go binary platform.
---

# Trade-offs & Security Boundaries

Keeping a tool maintainable over years means refusing to force stateful backend features into a pure-static site.

## When to Choose Cloudflare Pages Static Mode

- You have a **finished handbook, technical guide, or column** to publish publicly with zero server cost, global CDN speed, and zero dependency on home hardware uptime.
- You want a **login-free Live Showcase** for an open-source project so visitors can try rendering, diagrams, mindmaps, local **Excerpts** (saved in browser `localStorage` with 4 highlight styles and Markdown / JSON backup), and zero-upload local file preview immediately.

## When to Choose the Self-Hosted Go Binary

- You need **private access control** (password auth, multi-device session revocation, and expiring passcode-protected shares for individual docs or folders).
- You iterate rapidly on local notes and want **`fsnotify` instant live reload** without a build-and-deploy cycle.
- You rely on **background TTS narration, listen-later queues, and cross-device cloud sync** (including reading progress, favorites, and Excerpts).

## Built-In Static Export Guardrails

1. **Zero Local Path Leakage**: exported `repos.json` and document payloads strip all host absolute filesystem paths and hidden dotfiles.
2. **No Symlink Escapes**: raw asset export reuses `SafeResolve` and skips symlinks so files outside the source directory can never leak into a public bundle.
3. **25 MB Per-File Fuse**: oversized assets exceeding Cloudflare Pages limits are skipped with explicit warnings rather than failing deployment.
4. **Sandboxed Raw Attachments**: `_headers` applies strict `Content-Security-Policy` and `X-Content-Type-Options: nosniff` to `/raw/*.html`, `/raw/*.svg`, and `/raw/*.pdf`.
