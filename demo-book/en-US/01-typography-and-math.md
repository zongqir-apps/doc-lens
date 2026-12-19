---
title: Typography, Wide Tables & KaTeX Math
summary: Demonstrates GitHub Alerts, horizontally scrollable wide tables, currency-safe KaTeX math rendering, and DOMPurify sanitization.
---

# Typography, Wide Tables & KaTeX Math

A technical reader needs predictable typography and rendering resilience when handling dense engineering docs and financial notes.

## 1. Currency-Safe Math Parsing

Business and research writing frequently includes currency amounts such as "pricing shifted from $19.9 to $29.9, saving roughly $1,200 per year". DocLens uses a Pandoc-style math extractor that leaves ordinary dollar figures untouched while cleanly rendering inline math $E = mc^2$ and display equations:

$$\text{Sharpe Ratio} = \frac{E[R_p - R_f]}{\sigma_p}, \quad \text{CAGR} = \left(\frac{V_{\text{end}}}{V_{\text{start}}}\right)^{\frac{1}{n}} - 1$$

$$P(A \mid B) = \frac{P(B \mid A)\,P(A)}{P(B)}$$

## 2. Semantic Callouts (GitHub Alerts)

> [!NOTE]
> Every rendered HTML fragment passes through a locally vendored DOMPurify allowlist to neutralize mXSS and DOM Clobbering vectors.

> [!WARNING]
> In static hosting mode, raw HTML, SVG, and PDF assets receive strict sandboxed Content-Security-Policy headers via `_headers`, matching the Go backend's isolation boundary.

## 3. Responsive Wide Tables

| Dimension | Traditional SSG Blog | DocLens Static Book Mode | DocLens Go Self-Hosted |
| :--- | :--- | :--- | :--- |
| Build Toolchain | Node.js / npm / theme plugins | Single Go binary, zero Node deps | Zero build, live filesystem read |
| Mixed Assets | Markdown only (plugins needed) | Native MD / code / PDF / HTML in one tree | Native tree + `/raw/` sandbox |
| Full-Text Search | Requires Algolia or Pagefind | Built-in index, instant in-browser search | Concurrent Go scanner + fuzzy titles |
| Offline Reading | Standard web page | Built-in Service Worker offline shelf | Offline shelf + cached TTS audio |
| Dynamic Writes | None (external SaaS needed) | Intentionally pure static & zero backend | Auth / passcode shares / TTS queue |
