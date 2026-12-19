---
title: Mermaid 架构图与 Markmap 脑图
summary: 演示 Mermaid 懒渲染、Panzoom 全屏大图缩放视窗，以及基于多级标题的一键 Markmap 思维导图钻取。
---

# Mermaid 架构图与 Markmap 脑图

长篇技术设计文档最怕两件事：架构图缩成蚂蚁看不清，以及读到第三屏忘了整篇结构。你可以点击下方任意 Mermaid 图表进入 **Panzoom 缩放视窗**，也可以点击文章右上角的「**导图**」查看整篇章节结构树。

## 请求与静态数据路由全景

```mermaid
flowchart TD
  U["读者浏览器 (SPA)"] --> M{"检测 meta doclens-mode"}
  M -->|"未设置 (NAS 自托管)"| S["Server API (/api/*)"]
  M -->|"static (CF Pages)"| ST["StaticProvider (/static-data/*)"]
  U -->|"点击打开本地目录"| LD["LocalDirProvider (浏览器内存)"]
  subgraph cluster_static ["CF Pages 静态产物层"]
    ST --> J1["manifest.json 与 repos.json"]
    ST --> J2["trees/ 与 routes/ 精确路由表"]
    ST --> J3["docs/ 单章 JSON + search/ 索引"]
    ST --> J4["raw/ 图片、PDF 与沙箱 HTML"]
  end
  subgraph cluster_render ["统一前端渲染管线"]
    S --> R["DOMPurify + markdown-it + KaTeX + Prism"]
    ST --> R
    LD --> R
    R --> V1["Mermaid 自愈与 Panzoom 视窗"]
    R --> V2["Markmap 思维导图与大纲导轨"]
  end
```

## Markmap 结构钻取演示

### 第一层：为什么需要引擎与内容解耦

#### 降低写作与发布摩擦
写作时只关心普通文件夹与标准 Markdown，不必维护复杂 YAML Frontmatter 规范或专有短代码。

#### 保持长期可移植性
目录结构天然即导航结构，换用任何编辑器都能直接打开和检索原稿。

### 第二层：纯静态单书的性能优势

#### 体量收敛带来零延迟体验
单本书通常在 20 至 80 章之间、总文本量 1 至 3 MB，索引可直接常驻内存，切章与搜索几乎零等待。

#### 免费托管与全球边缘加速
产物直接落入 Cloudflare Pages 全球节点，抗并发、免运维且不依赖家用 NAS 在线状态。
