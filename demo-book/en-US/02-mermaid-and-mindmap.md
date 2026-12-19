---
title: Mermaid Diagrams & Markmap Mindmap
summary: Showcases lazy Mermaid rendering, Panzoom fullscreen inspection, and one-click Markmap mindmap drill-down from document headings.
---

# Mermaid Diagrams & Markmap Mindmap

Long design docs fail readers in two common ways: complex architecture diagrams shrink into unreadable thumbnails, and deep sections obscure the big picture. Click the diagram below to open the **Panzoom fullscreen lightbox**, or click **Mindmap** in the article toolbar to view this chapter as an interactive tree.

## Runtime & Static Data Routing Architecture

```mermaid
flowchart TD
  U["Reader Browser (SPA)"] --> M{"Check meta doclens-mode"}
  M -->|"unset (Self-Hosted)"| S["Server API (/api/*)"]
  M -->|"static (CF Pages)"| ST["StaticProvider (/static-data/*)"]
  U -->|"Click Local Folder"| LD["LocalDirProvider (Browser Memory)"]
  subgraph cluster_static ["Cloudflare Pages Static Bundle"]
    ST --> J1["manifest.json & repos.json"]
    ST --> J2["trees/ & exact routes/ map"]
    ST --> J3["docs/ chapter JSON + search/ index"]
    ST --> J4["raw/ images, PDFs & sandboxed HTML"]
  end
  subgraph cluster_render ["Unified Frontend Rendering Pipeline"]
    S --> R["DOMPurify + markdown-it + KaTeX + Prism"]
    ST --> R
    LD --> R
    R --> V1["Mermaid Auto-Heal & Panzoom Lightbox"]
    R --> V2["Markmap Mindmap & Sticky TOC Rail"]
  end
```

## Markmap Drill-Down Demo

### Level 1: Why Decouple the Reader Engine from Content

#### Eliminate Publishing Friction
Authors write plain folders and standard Markdown without maintaining rigid frontmatter schemas or custom shortcodes.

#### Preserve Long-Term Portability
Directory hierarchy is the table of contents — every file stays readable in any editor or Git workflow.

### Level 2: Why Single-Book Static Bundles Shine

#### Bounded Scope Enables Instant In-Memory Search
A single handbook typically spans 20 to 80 chapters (1–3 MB total), allowing zero-latency client-side full-text search without external indexing pipelines.

#### Free Global Edge Hosting
Static bundles deploy straight to Cloudflare Pages with zero server cost, automatic TLS, and high concurrency resilience.
