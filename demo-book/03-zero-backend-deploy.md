---
title: 一条命令部署到 Cloudflare Pages
summary: 使用 doc-lens build-pages 将本地目录编译为纯静态书包，并推送至 Cloudflare Pages 免费上线。
---

# 一条命令部署到 Cloudflare Pages

无需配置 Node.js、Webpack 或 Vite，只要手里有单个 `doc-lens` 二进制，三步即可将任意文档目录变成公开在线书。

## 1. 编译静态书产物

```bash
# 单书模式：自动隐藏多仓库切换器，顶部直接展示书名标识
./bin/doc-lens build-pages \
  --dir ./demo-book \
  --out ./dist-pages \
  --title "DocLens 演示手册" \
  --subtitle "零后端纯静态在线书示例" \
  --site-url "https://doclens-demo.example.com"
```

如果你只想发布一本纯粹的静态电子书，不希望页面显示「**本地目录**」按钮，只需追加 `--no-local-folder`：

```bash
./bin/doc-lens build-pages \
  --dir ./my-handbook \
  --out ./dist-pages \
  --title "系统可靠性实战手册" \
  --no-local-folder
```

## 2. 本地静态预览验收

在推送到云端前，可以用任意纯静态 HTTP 服务器做本地回归校验（无需启动 Go 后端）：

```bash
python3 -m http.server 4173 --directory ./dist-pages
```

## 3. 推送到 Cloudflare Pages

```bash
npx wrangler pages deploy ./dist-pages --project-name doclens-book
```

> [!IMPORTANT]
> 导出目录内已自动生成 `_headers`、`_redirects`（SPA 路由兜底）、`sw.js`（带内容哈希的离线预缓存清单）以及每章的 clean URL 轻量 OG/SEO HTML 壳，直接部署即可生效。

## 产物目录结构说明

```text
dist-pages/
├── index.html                 # 静态模式入口壳 + 书本 OG 元数据
├── sw.js                      # 哈希化 Service Worker
├── _headers                   # 缓存策略 + HTML/SVG/PDF 沙箱安全头
├── _redirects                 # /* /index.html 200
├── sitemap.xml                # 传入 --site-url 时自动生成
├── book/*.html                # 每章 clean URL 轻量 SEO/OG 静态壳
├── raw/book/*                 # 原始图片、PDF 与 HTML 附件
└── static-data/
    ├── manifest.json          # 站点模式、标题与能力声明
    ├── repos.json             # 脱敏仓库清单（不含本机物理路径）
    ├── trees/book.json        # 完整目录树
    ├── routes/book.json       # 路由与文档映射表
    ├── search/book.json       # 轻量全书检索索引
    └── docs/book/*.json       # 单篇文档数据包
```
