---
title: Deploy to Cloudflare Pages in One Command
summary: Compile any local folder into a zero-backend static book with doc-lens build-pages and publish straight to Cloudflare Pages.
---

# Deploy to Cloudflare Pages in One Command

No Node.js, Webpack, or Vite setup needed. With the single `doc-lens` binary (or Docker image), you can turn any directory of Markdown and assets into a live standalone book in three steps.

## 1. Compile the Static Book Bundle

```bash
# Single-book mode: hides multi-repo switcher and displays your book title directly
./bin/doc-lens build-pages \
  --dir ./demo-book \
  --out ./dist-pages \
  --title "DocLens Showcase" \
  --subtitle "Zero-backend static handbook exported by Go" \
  --site-url "https://doclens-demo.example.com"
```

To publish a clean book without the **Local Folder** button in the top bar, append `--no-local-folder`:

```bash
./bin/doc-lens build-pages \
  --dir ./my-handbook \
  --out ./dist-pages \
  --title "System Reliability Handbook" \
  --no-local-folder
```

You can also run the Docker image directly as a CLI exporter:

```bash
docker run --rm \
  -v ./my-handbook:/book:ro \
  -v ./dist-pages:/out \
  doc-lens build-pages --dir /book --out /out --title "System Reliability Handbook" --no-local-folder
```

## 2. Preview Locally (Pure Static)

Verify the output with any static HTTP server — no Go backend required:

```bash
python3 -m http.server 4173 --directory ./dist-pages
```

## 3. Deploy to Cloudflare Pages

```bash
npx wrangler pages deploy ./dist-pages --project-name doclens-book
```

> [!IMPORTANT]
> The output folder already contains `_headers` (with sandboxed CSP), `_redirects` (SPA fallback), version-hashed `sw.js`, and clean-URL chapter HTML shells with OpenGraph metadata.

## Multi-Locale Showcase Support

If your source folder contains standard locale subdirectories (`zh-CN/` and `en-US/`), `doc-lens build-pages` automatically builds a **bilingual single-book showcase**: switching interface language in settings immediately switches the book title, table of contents, search scope, and matching chapter in place.
