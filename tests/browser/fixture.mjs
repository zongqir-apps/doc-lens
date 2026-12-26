import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
    server.on('error', reject);
  });
}

function writeDoc(baseDir, relPath, content) {
  const full = path.join(baseDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

const STRESS_ARTICLE_MD = `---
title: 综合排版与渲染压测
tags: [smoke, layout, mermaid]
---

# 综合排版与渲染压测

> 普通引用块测试：用于验证淡浅绿圆角无边框引用在亮暗双主题和手机窄屏下的留白、折行与字体表现，确保没有任何圆角弯折伪影或横向溢出。

## 一、五色 GitHub Alert 校验

> [!NOTE]
> NOTE 提示块：检查左侧 3px 笔直语义竖条与清透浅色/深色底面。

> [!TIP]
> TIP 提示块：检查圆角裁剪后左竖条是否完全笔直。

> [!IMPORTANT]
> IMPORTANT 提示块：重要说明不应突破统一阅读栏宽。

> [!WARNING]
> WARNING 提示块：警示信息在窄屏下应自然折行。

> [!CAUTION]
> CAUTION 提示块：危险提示文字对比度应清晰可读。

## 二、宽表格横向滚动容器

| 维度 | 指标一 | 指标二 | 指标三 | 指标四 | 指标五 | 指标六 | 备注说明 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| 桌面端 1440px | 100% | 780px | 零破框 | 正常 | 达标 | 稳定 | 宽表应在 table-scroll-wrap 内平滑滚动 |
| 手机端 393px | 100% | 全宽 | 零溢出 | 正常 | 达标 | 稳定 | 页面根节点 scrollWidth 不得超视口 |
| 窄屏 360px | 100% | 全宽 | 零溢出 | 正常 | 达标 | 稳定 | 顶栏 6 图标与切库胶囊必须完整显示 |

## 三、代码块默认折叠

\`\`\`js
const shortSnippet = 42;
function double(x) {
  return x * 2;
}
console.log(double(shortSnippet));
\`\`\`

\`\`\`go
package main

import (
	"fmt"
	"strings"
)

func formatLines(items []string) string {
	var b strings.Builder
	for i, item := range items {
		if i > 0 {
			b.WriteByte('\n')
		}
		fmt.Fprintf(&b, "%02d: %s", i+1, item)
	}
	return b.String()
}

func main() {
	sample := []string{"vendor", "base", "layout", "components", "responsive", "features", "overrides"}
	fmt.Println(formatLines(sample))
}
\`\`\`

## 四、宽幅 Mermaid 流程图自适应

\`\`\`mermaid
flowchart LR
  A["用户请求入口"] --> B["鉴权中间件"]
  B --> C["路由分发器"]
  C --> D["缓存命中层"]
  D --> E["核心业务处理器"]
  E --> F["异步持久化队列"]
  F --> G["结构化响应输出"]
\`\`\`

### 结尾小结

用于验证 H3 大纲节点、代码折叠、表格滚动容器与 Mermaid 全屏缩放视窗在所有视口下的几何边界。
`;

const EXTREME_STRESS_MD = `---
title: 极端边界压测-超长无空格与多标签与复杂图表
tags: [smoke, layout, architecture, long-tag-identifier, performance, mermaid-diagram]
author: 压测工程师
date: 2026-12-20
---

# 极端边界压测：超长无空格与多标签与复杂图表

> 外层引用块：用于验证嵌套引用与任务列表。
>
> > 内层嵌套引用块：检查 360px 窄屏下的边距叠加是否依然舒适且零溢出。

## 超长连续无空格中文标题用于验证目录大纲面包屑与手机极窄屏零溢出折行能力

超长无空格 URL 链接测试：https://extremely-long-subdomain.knowledge-base.example.com/path/segment/alpha/beta/gamma/delta/epsilon?token=1234567890abcdef

超长无空格行内代码测试：\`very_long_unbroken_snake_case_identifier_for_mobile_overflow_stress_testing_v2\`

- [x] 验证 6 标签 Frontmatter 卡片在 360px 不出现文字半截裁切
- [ ] 验证 12 列超宽表格在 table-scroll-wrap 内平滑横滚
- [x] 验证 KaTeX 行内与块级公式零溢出

## 数学公式压测

行内质能方程：$E = mc^2$，以及块级长公式：

$$\\sum_{i=1}^{n} \\frac{x_i^2 + y_i^2}{\\sqrt{1 + \\alpha_i^2 + \\beta_i^2 + \\gamma_i^2}} = \\int_{0}^{\\infty} e^{-\\lambda t} dt$$

## 十二列超宽表格

| C1 | C2 | C3 | C4 | C5 | C6 | C7 | C8 | C9 | C10 | C11 | C12 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| \`row_1_a\` | \`col_2\` | \`col_3\` | \`col_4\` | \`col_5\` | \`col_6\` | \`col_7\` | \`col_8\` | \`col_9\` | \`col_10\` | \`col_11\` | 说明文字结尾 |
| \`row_2_b\` | \`col_2\` | \`col_3\` | \`col_4\` | \`col_5\` | \`col_6\` | \`col_7\` | \`col_8\` | \`col_9\` | \`col_10\` | \`col_11\` | 说明文字结尾 |

## 复杂多子图 Flowchart 与 SequenceDiagram

\`\`\`mermaid
flowchart LR
  subgraph cluster_in ["入口接入层 (Gateway: TLS/HTTP2)"]
    A1["用户客户端 (Desktop/Mobile)"] --> A2["边缘网关 (Rate Limit: 100/s)"]
    A2 --> A3["会话鉴权 (HMAC: Epoch)"]
  end
  subgraph cluster_core ["核心调度与计算层 (Core)"]
    B1["路由分发器"] --> B2["缓存命中层 (LRU: 64MB)"]
    B2 --> B3["Markdown 解析器"]
    B3 --> B4["Sanitizer 防护"]
    B4 --> B5["响应式渲染输出"]
    B1 --> B6["离线缓存索引"]
    B6 --> B5
  end
  A3 -->|"已鉴权请求: X-Request-ID"| B1
\`\`\`

\`\`\`mermaid
sequenceDiagram
  participant U as 浏览器端
  participant S as Go服务端
  participant C as 内存缓存
  U->>S: GET /api/content (If-None-Match)
  S->>C: 查询 LRU 文档快照
  C-->>S: 命中 ETag
  S-->>U: 304 Not Modified
\`\`\`
`;

function populateFixtureRepos(reposRoot) {
  const repos = [
    { id: 'world_lens', name: '世界透视 (World Lens)', group: '认知与财富', route_prefix: '/world_lens', description: '地缘、宏观与底层现实主义认知' },
    { id: 'finance_lens', name: '金融透视 (Finance Lens)', group: '认知与财富', route_prefix: '/finance_lens', description: '穿透金融机器与宏观周期' },
    { id: 'money_mechanics', name: '搞钱认知 (Money Mechanics)', group: '认知与财富', route_prefix: '/money_mechanics', description: '商业模式与价值捕获框架' },
    { id: 'reliability', name: '系统可靠性 (Reliability)', group: '工程与架构', route_prefix: '/reliability', description: '分布式高可用与防雪崩实战' },
    { id: 'product', name: '产品工程 (Product)', group: '工程与架构', route_prefix: '/product', description: '价值核算与功能设计决策' },
    { id: 'evolution', name: '架构演进 (Evolution)', group: '工程与架构', route_prefix: '/evolution', description: '存量重构与平滑演进' },
    { id: 'xdr', name: '网络安全 (Security & XDR)', group: '工程与架构', route_prefix: '/xdr', description: '威胁分析与防御取证' },
    { id: 'career', name: '职业发展 (Career)', group: '实战与专题', route_prefix: '/career', description: '职场博弈与团队协同' },
    { id: 'research_flow', name: '专题调研 (Research Flow)', group: '实战与专题', route_prefix: '/research_flow', description: '深度专题与智库档案' },
    { id: 'all-code', name: '全库总览 (Code Root)', role: 'utility', route_prefix: '/files', description: '物理文件浏览器' }
  ];

  // world_lens: sole branch wrapper (专题 has 3 subdirs) + sibling flat dir + 8 docs in ch1
  const worldDir = path.join(reposRoot, 'world_lens');
  writeDoc(worldDir, 'README.md', '# 世界透视导读\n\n这是世界透视知识库根目录导读文档。');
  writeDoc(worldDir, 'AGENTS.md', '# 世界透视协作协议\n\n用于验证 AGENTS.md 专属识别与一键复制原文按钮。');
  writeDoc(worldDir, '专题/1_极端危机与地缘博弈/00_综合排版与渲染压测.md', STRESS_ARTICLE_MD);
  writeDoc(worldDir, '专题/1_极端危机与地缘博弈/01_极端边界压测-超长无空格与多标签与复杂图表.md', EXTREME_STRESS_MD);
  for (let i = 2; i <= 7; i++) {
    writeDoc(worldDir, `专题/1_极端危机与地缘博弈/0${i}_示例分析章节${i}.md`, `# 示例分析章节 ${i}\n\n正文内容用于撑满章节并触发「展开全部 8 篇」按钮。`);
  }
  writeDoc(worldDir, '专题/2_全球实相与国家祛魅/01_国家账本概览.md', '# 国家账本概览\n\n测试两栏首行齐头排布。');
  writeDoc(worldDir, '专题/3_制度精算与财富暗礁/01_制度摩擦分析.md', '# 制度摩擦分析\n\n测试多章节渲染。');
  writeDoc(worldDir, '纪实/01_纪实样本.md', '# 纪实样本\n\n测试同级平铺目录。');
  writeDoc(worldDir, '.agents/skills/policy-decoder/SKILL.md', '---\nname: policy-decoder\ndescription: 政策解读技能\n---\n\n# Policy Decoder\n\n测试扉页 Skills 展示与筛选。');
  writeDoc(worldDir, '.agents/skills/geopolitics-decoder/SKILL.md', '---\nname: geopolitics-decoder\ndescription: 地缘博弈拆解技能\n---\n\n# Geopolitics Decoder\n\n测试扉页 Skills 展示与筛选。');
  writeDoc(worldDir, '.agents/skills/policy-decoder/references/lens.md', '# Lens Reference\n\n技能参考资料。');

  // finance_lens: extra root doc CHRONICLE_SPEC.md
  const finDir = path.join(reposRoot, 'finance_lens');
  writeDoc(finDir, 'README.md', '# 金融透视导读\n\n根目录导读。');
  writeDoc(finDir, 'AGENTS.md', '# 金融透视协议\n\n协作说明。');
  writeDoc(finDir, 'CHRONICLE_SPEC.md', '# 编年史规范\n\n普通根文档，应归入末尾「根目录文档」。');
  writeDoc(finDir, '专题/1_宏观账本/01_流动性观察.md', '# 流动性观察\n\n示例文档。');
  writeDoc(finDir, '专题/2_全球资本/01_利率周期.md', '# 利率周期\n\n示例文档。');

  // research_flow: single wrapper dossier/ must auto-unwrap without hardcoded folder names
  const rfDir = path.join(reposRoot, 'research_flow');
  writeDoc(rfDir, 'README.md', '# 专题调研导读\n\n单套壳目录拓扑展开测试。');
  writeDoc(rfDir, 'AGENTS.md', '# 专题调研协议\n\n协作说明。');
  writeDoc(rfDir, 'dossier/topic-a/01_report-a.md', '# 报告 A\n\n验证单套壳目录自动展开。');
  writeDoc(rfDir, 'dossier/topic-b/01_report-b.md', '# 报告 B\n\n验证单套壳目录自动展开。');

  // Remaining 6 semantic repos + utility repo
  for (const r of repos) {
    if (['world_lens', 'finance_lens', 'research_flow'].includes(r.id)) continue;
    const dir = path.join(reposRoot, r.id);
    writeDoc(dir, 'README.md', `# ${r.name}\n\n测试知识库。`);
    writeDoc(dir, '01-intro/01_overview.md', `# ${r.name} 概览\n\n用于验证书桌 9 卡与切换器图标。`);
    if (r.role === 'utility') {
      writeDoc(dir, 'level1/level2/level3/deep-doc.md', '# Deep Utility Doc\n\n用于验证 utility 大仓按需裁剪子树懒加载。');
    }
  }

  return repos.map((r) => ({ ...r, path: path.join(reposRoot, r.id) }));
}

function buildConfigYaml({ port, stateDir, password, repos }) {
  const lines = [
    `host: "127.0.0.1"`,
    `port: ${port}`,
    `state_dir: ${JSON.stringify(stateDir)}`,
    `auth:`,
    `  initial_password: ${JSON.stringify(password)}`,
    `  session_days: 7`,
    `watch:`,
    `  enabled: false`,
    `tts:`,
    `  provider: "disabled"`,
    `repositories:`
  ];
  for (const r of repos) {
    lines.push(`  - id: ${JSON.stringify(r.id)}`);
    lines.push(`    name: ${JSON.stringify(r.name)}`);
    lines.push(`    path: ${JSON.stringify(r.path)}`);
    lines.push(`    route_prefix: ${JSON.stringify(r.route_prefix)}`);
    lines.push(`    description: ${JSON.stringify(r.description)}`);
    if (r.group) lines.push(`    group: ${JSON.stringify(r.group)}`);
    if (r.role) lines.push(`    role: ${JSON.stringify(r.role)}`);
  }
  return lines.join('\n') + '\n';
}

export async function startFixtureServer({ binPath, password = 'doclens-smoke-pass' }) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doclens-ui-smoke-'));
  const reposRoot = path.join(rootDir, 'repos');
  const stateDir = path.join(rootDir, 'state');
  fs.mkdirSync(reposRoot, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const repos = populateFixtureRepos(reposRoot);
  const port = await getFreePort();
  const cfgPath = path.join(rootDir, 'config.yaml');
  fs.writeFileSync(cfgPath, buildConfigYaml({ port, stateDir, password, repos }), 'utf8');

  const proc = spawn(binPath, ['--config', cfgPath], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  proc.stdout.on('data', (d) => { output += d.toString('utf8'); });
  proc.stderr.on('data', (d) => { output += d.toString('utf8'); });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  let healthy = false;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`doc-lens fixture exited early (code=${proc.exitCode}):\n${output}`);
    }
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.ok) {
        healthy = true;
        break;
      }
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!healthy) {
    proc.kill('SIGKILL');
    try {
      fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
    throw new Error(`Timed out waiting for fixture /healthz:\n${output}`);
  }

  async function cleanup() {
    if (proc.exitCode === null) {
      proc.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { proc.kill('SIGKILL'); } catch {}
          resolve();
        }, 2500);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    try {
      fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  }

  return { baseUrl, password, cleanup };
}
