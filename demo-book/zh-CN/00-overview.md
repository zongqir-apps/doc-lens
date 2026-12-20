---
title: DocLens 零后端静态书演示手册
subtitle: 一份源码，两种形态：Go 单二进制自托管知识库 + Cloudflare Pages 纯静态在线书
author: DocLens
tags:
  - DocLens
  - Book-as-a-Site
  - Cloudflare Pages
---

# DocLens 零后端静态书演示手册

你正在阅读的这本在线手册，本身就是由单条命令 `doc-lens build-pages` 生成的**纯静态、零后端**站点：没有数据库、没有服务端运行时、没有 Node 构建链，却完整保留了中性浅色/石墨暗色双主题、统一阅读栏宽（700/780/960px）、目录树、全书内存检索、自适应 Mermaid 缩放视窗、Markmap 思维导图、本地轻摘录与 PWA 离线书架。

> [!TIP]
> 桌面端 Chrome / Edge 用户可直接点击顶栏右上角的「**本地目录**」按钮，无需上传任何文件、无需安装 Docker 或 Go，即可在当前浏览器内存中直读你电脑里的任意 Markdown 与源码目录。

## 一份源码，两种运行形态

```mermaid
flowchart LR
  SRC["同一份 DocLens 源码"] --> BIN["doc-lens 单二进制"]
  BIN -->|"serve (自托管完整版)"| NAS["NAS / Docker 私有知识库"]
  BIN -->|"build-pages (静态书模式)"| CF["Cloudflare Pages 零后端站点"]
  subgraph cluster_nas ["自托管完整版独享"]
    NAS --> N1["fsnotify 实时热更新"]
    NAS --> N2["私有鉴权与专栏提取码分享"]
    NAS --> N3["TTS 听书与跨端云同步（含摘录）"]
  end
  subgraph cluster_cf ["CF Pages 纯静态版"]
    CF --> C1["单书独立出版 (Book-as-a-Site)"]
    CF --> C2["全书内存搜索 + 离线 PWA 书架"]
    CF --> C3["本地轻摘录 + 荧光笔划线与导出"]
    CF --> C4["桌面端本地文件夹零上传直读"]
  end
```

## 本手册阅读导航

- [01 排版引擎、宽表与 KaTeX 公式](./01-typography-and-math.md)：检验中文排版、货币符号保护与数学公式渲染。
- [02 Mermaid 架构图与 Markmap 脑图](./02-mermaid-and-mindmap.md)：体验大图缩放视窗与一键文档脑图钻取。
- [03 部署到 Cloudflare Pages](./03-zero-backend-deploy.md)：一条 Go 命令将任意目录编译为可上线静态包。
- [04 双形态取舍与安全边界](./04-self-host-vs-pages.md)：厘清纯静态书与自托管知识库的清晰边界。
- [附录：Go 源码同树透视](./appendix/example-export.go)：演示文档与真实源码共存于同一目录树。

## 交互体验清单

- [x] 按下 `Cmd/Ctrl + K` 测试全书零延迟标题与正文全文检索
- [x] 点击顶部外观按钮切换中性浅色 / 石墨暗色主题、正文字体、统一栏宽（700 / 780 / 960px）与字号
- [x] 划词保存**轻摘录**（4 种高亮样式、行内批注、5 级定位回跳与一键复制给 AI / Markdown / JSON 备份，纯浏览器本地保存）
- [x] 手机端点击右下角笔形按钮体验「**荧光笔**」轻触划线模式，避开系统选区弹窗
- [x] 点击 Mermaid 图表进入全屏缩放视窗（底部悬浮复制 / 下载 / 转发），或点「**导图**」将文档转为思维导图
- [ ] 在桌面端点击「**本地目录**」直接预览你本机的笔记仓库
