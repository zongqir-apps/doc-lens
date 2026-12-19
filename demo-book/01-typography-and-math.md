---
title: 排版引擎、宽表与 KaTeX 公式
summary: 验证 GitHub Alerts、宽表横向滚动容器、货币安全数学公式解析与 DOMPurify 清洗边界。
---

# 排版引擎、宽表与 KaTeX 公式

面向技术文档与深度研报的阅读器，必须在高密度信息下保持稳定的排版节奏与渲染韧性。

## 1. 货币安全数学公式

在商业与投研笔记中，常见诸如 “客单价从 $19.9 调整至 $29.9，年化节省约 $1,200” 这类货币写法。DocLens 的 Pandoc 风格数学提取器会保护普通货币金额，同时精准渲染行内公式 $E = mc^2$ 与块级公式：

$$\text{Sharpe Ratio} = \frac{E[R_p - R_f]}{\sigma_p}, \quad \text{CAGR} = \left(\frac{V_{\text{end}}}{V_{\text{start}}}\right)^{\frac{1}{n}} - 1$$

$$P(A \mid B) = \frac{P(B \mid A)\,P(A)}{P(B)}$$

## 2. 语义提醒块（GitHub Alerts）

> [!NOTE]
> 所有 Markdown 渲染产物均经过本地化 DOMPurify 严格白名单清洗，彻底阻断 mXSS 与 DOM Clobbering 攻击面。

> [!WARNING]
> 在静态托管模式下，HTML、SVG 与 PDF 原始附件通过 `_headers` 下发与 Go 后端一致的沙箱 CSP 响应头，防止恶意附件在同源上下文执行脚本。

## 3. 宽表格响应式滚动容器

| 指标维度 | 传统静态博客 (SSG) | DocLens 纯静态书模式 | DocLens Go 自托管完整版 |
| :--- | :--- | :--- | :--- |
| 构建工具依赖 | Node / npm / 主题插件链 | 单个 Go 二进制，零 Node 依赖 | 零构建，直读本地文件系统 |
| 混合资产支持 | 仅限 Markdown（需额外插件） | 原生同树浏览 MD / 源码 / PDF / HTML | 原生同树浏览 + `/raw/` 沙箱 |
| 全文搜索方案 | 需引入 Algolia 或 Pagefind | 单书索引内置，浏览器零延迟内存检索 | Go 后端并发扫描 + 模糊标题匹配 |
| 离线阅读体验 | 常规静态网页 | 内置 Service Worker 离线书架 | 内置 SW 离线书架 + 音文缓存 |
| 动态写能力 | 无（需接第三方服务） | 刻意保持纯静态零后端 | 私有鉴权 / 专栏分享 / TTS 听书 |
