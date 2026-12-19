// ==========================================================================
// Mermaid 纯算法引擎：语法容错自愈、长标签软折行、孤立节点堆叠、拓扑分析与智能选向
// 零 DOM 依赖，支持在 Node.js 中直接独立单测
// ==========================================================================

function healSubgraphLine(line) {
  const match = line.match(/^(\s*subgraph)([\s:].*)$/i);
  if (!match) return line;

  const indent = line.match(/^\s*/)[0];
  let rest = match[2];

  // 清除 subgraph 后面误写的半角/全角冒号与前导空格，如 "subgraph: 架构" -> " 架构"
  rest = rest.replace(/^[\s:：]+/, ' ').trim();
  if (!rest) return line;

  // 1. 如果已经用双引号或单引号完整包裹，如 subgraph "..."
  if ((rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'"))) {
    return `${indent}subgraph ${rest}`;
  }

  // 2. 检查是否为带 ID 和方括号的形式: subgraph id [title] 或 subgraph id[title]
  const idBracketMatch = rest.match(/^([a-zA-Z0-9_-]+)\s*\[([\s\S]*)\]$/);
  if (idBracketMatch) {
    const id = idBracketMatch[1];
    let title = idBracketMatch[2].trim();
    if ((title.startsWith('"') && title.endsWith('"')) || (title.startsWith("'") && title.endsWith("'"))) {
      return `${indent}subgraph ${id} [${title}]`;
    }
    const safeTitle = title.replace(/"/g, '#quot;');
    return `${indent}subgraph ${id} ["${safeTitle}"]`;
  }

  // 3. 检查是否为单一纯英文数字下划线 ID，如 subgraph cluster1
  if (/^[a-zA-Z0-9_-]+$/.test(rest)) {
    return `${indent}subgraph ${rest}`;
  }

  // 4. 其他情况（包括直接写中文标题、含冒号、空格、括号、特殊字符等）：
  // 清除末尾冗余的冒号
  rest = rest.replace(/[:：\s]+$/, '');
  const safeTitle = rest.replace(/"/g, '#quot;');
  return `${indent}subgraph "${safeTitle}"`;
}

function healMermaidLineOnePass(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('%%')) return line;

  // 0. subgraph 语句特殊容错治理（避免包含冒号、括号、特殊字符时导致 Jison 词法报错）
  if (/^\s*subgraph\b/i.test(line)) {
    return healSubgraphLine(line);
  }

  // 复合与单括号形状定义（按开启符长度降序，先匹配复合再匹配单字符）
  const shapes = [
    { open: '([', close: '])' },
    { open: '[(', close: ')]' },
    { open: '[[', close: ']]' },
    { open: '((', close: '))' },
    { open: '{{', close: '}}' },
    { open: '[/', close: '/]' },
    { open: '[\\', close: '\\]' },
    { open: '[/', close: '\\]' },
    { open: '[\\', close: '/]' },
    { open: '[', close: ']' },
    { open: '{', close: '}' },
    { open: '(', close: ')' },
  ];

  let i = 0;
  let out = '';

  while (i < line.length) {
    // 1. 连线标签 |...| 容错包裹
    if (line[i] === '|') {
      const nextPipe = line.indexOf('|', i + 1);
      if (nextPipe > i + 1) {
        const label = line.substring(i + 1, nextPipe);
        const trimmedLabel = label.trim();
        if ((trimmedLabel.startsWith('"') && trimmedLabel.endsWith('"')) ||
            (trimmedLabel.startsWith("'") && trimmedLabel.endsWith("'"))) {
          out += line.substring(i, nextPipe + 1);
        } else if (/[()[\]{}<>,:*&~#]/.test(label)) {
          const safe = label.replace(/"/g, '#quot;');
          out += `|"${safe}"|`;
        } else {
          out += line.substring(i, nextPipe + 1);
        }
        i = nextPipe + 1;
        continue;
      }
    }

    // 2. 已存在的双引号字符串，原样保留跳过
    if (line[i] === '"') {
      let quoteEnd = i + 1;
      while (quoteEnd < line.length) {
        if (line[quoteEnd] === '\\') {
          quoteEnd += 2;
        } else if (line[quoteEnd] === '"') {
          quoteEnd++;
          break;
        } else {
          quoteEnd++;
        }
      }
      out += line.substring(i, quoteEnd);
      i = quoteEnd;
      continue;
    }

    // 3. 匹配节点形状（同一开启符存在多种闭合符时，如 [/../] 与 [/..\]，优先选用行内实际存在的闭合符）
    let matchedShape = null;
    for (const shape of shapes) {
      if (line.startsWith(shape.open, i)) {
        if (shape.open === '(') {
          // 圆括号必须前面有非空白字符（如节点ID），避免与连线或普通数学式混淆
          if (i > 0 && /\s/.test(line[i - 1])) {
            continue;
          }
        }
        if (line.indexOf(shape.close, i + shape.open.length) !== -1) {
          matchedShape = shape;
          break;
        }
      }
    }

    if (matchedShape) {
      const openLen = matchedShape.open.length;
      const closeStr = matchedShape.close;
      const openStr = matchedShape.open;
      let j = i + openLen;
      let closeIndex = -1;
      let inQuote = false;
      let depth = 0;

      while (j < line.length) {
        if (line[j] === '"') {
          inQuote = !inQuote;
        } else if (!inQuote) {
          if (line.startsWith(openStr, j)) {
            depth++;
            j += openLen - 1;
          } else if (line.startsWith(closeStr, j)) {
            if (depth > 0) {
              depth--;
              j += closeStr.length - 1;
            } else {
              closeIndex = j;
              break;
            }
          }
        }
        j++;
      }

      if (closeIndex !== -1) {
        const rawContent = line.substring(i + openLen, closeIndex);
        const trimmedContent = rawContent.trim();
        let newContent = rawContent;

        // 若未包裹双引号，且含有破坏 Mermaid 词法解析的敏感符号（如括号、冒号、星号、斜杠、尖括号等）
        if (!trimmedContent.startsWith('"') || !trimmedContent.endsWith('"')) {
          if (/[()[\]{}<>:*&~#/]/.test(rawContent)) {
            const safe = rawContent.replace(/"/g, '#quot;');
            newContent = `"${safe}"`;
          }
        }

        out += matchedShape.open + newContent + matchedShape.close;
        i = closeIndex + closeStr.length;
        continue;
      }
    }

    out += line[i];
    i++;
  }

  return out;
}

export function autoHealMermaidSyntax(code) {
  if (!code || typeof code !== 'string') return code;
  let healed = code;

  // 1. 去除首尾代码块围栏
  healed = healed.replace(/^```(?:mermaid)?\r?\n?/i, '').replace(/\r?\n?```$/i, '').trim();

  // 2. 连线纠错（中文长破折号或全角减号连线转为半角连线）
  healed = healed.replace(/[\u2014\u2015\u2500\uFF0D]{2,}>/g, '-->');
  healed = healed.replace(/[\u2014\u2015\u2500\uFF0D]{2,}/g, '---');

  const rawLines = healed.split('\n');
  const firstNonEmptyRaw = rawLines.map(l => l.trim()).find(l => l && !l.startsWith('%%'));
  const firstWordRaw = firstNonEmptyRaw ? firstNonEmptyRaw.split(/[\s\n(]/)[0].toLowerCase() : '';
  const knownDiagramTypes = [
    'flowchart', 'graph', 'sequencediagram', 'classdiagram', 'statediagram',
    'statediagram-v2', 'erdiagram', 'journey', 'gantt', 'pie', 'gitgraph',
    'mindmap', 'quadrantchart', 'requirementdiagram', 'c4context', 'c4container',
    'c4component', 'c4dynamic', 'c4deployment', 'timeline', 'zenuml', 'sankey-beta', 'block-beta'
  ];
  const isFlowchartLike = firstWordRaw === 'flowchart' || firstWordRaw === 'graph' ||
    (!knownDiagramTypes.includes(firstWordRaw) && (healed.includes('-->') || healed.includes('---')));

  const healedLines = isFlowchartLike ? rawLines.map(healMermaidLineOnePass) : rawLines;
  healed = healedLines.join('\n');

  // 3. 补全缺失的图表类型声明（例如直接以 A --> B 起手）
  const firstNonEmpty = healedLines.map(l => l.trim()).find(l => l && !l.startsWith('%%'));
  if (firstNonEmpty) {
    const firstWord = firstNonEmpty.split(/[\s\n(]/)[0].toLowerCase();
    if (!knownDiagramTypes.includes(firstWord)) {
      if (healed.includes('-->') || healed.includes('---')) {
        healed = 'flowchart TD\n' + healed;
      }
    }
  }

  // 4. 补全缺失的 subgraph 闭合关键字 end（仅匹配独立 end 行，避免误计 endpoint 等单词）
  const subgraphCount = (healed.match(/^\s*subgraph\b/gmi) || []).length;
  const endCount = (healed.match(/^\s*end\s*$/gmi) || []).length;
  if (subgraphCount > endCount) {
    const diff = subgraphCount - endCount;
    healed = healed + '\n' + Array(diff).fill('end').join('\n');
  }

  return healed;
}

// ==========================================================================
// Mermaid 智能布局方向检测与自适应重排引擎 (LR ⇄ TD)
// ==========================================================================
export function getMermaidFlowchartInfo(code) {
  if (!code || typeof code !== 'string') return null;
  const match = code.match(/^\s*(graph|flowchart)\s+([A-Za-z]+)\b/im);
  if (!match) return null;
  const dir = match[2].toUpperCase();
  return {
    type: match[1],
    direction: dir, // 'LR', 'RL', 'TD', 'TB', 'BT'
    isLR: dir === 'LR' || dir === 'RL',
    isTD: dir === 'TD' || dir === 'TB'
  };
}

export function switchMermaidFlowchartDirection(code, targetDir) {
  if (!code || typeof code !== 'string') return code;
  let res = code.replace(/^(\s*(?:graph|flowchart)\s+)[A-Za-z]+\b/im, `$1${targetDir}`);
  res = res.replace(/^(\s*direction\s+)[A-Za-z]+\b/gim, `$1${targetDir}`);
  return res;
}

// ==========================================================================
// Mermaid 节点长文本智能软折行算法 (Auto Soft Wrap)
// ==========================================================================
export function autoWrapLongMermaidLabels(code) {
  if (!code || typeof code !== 'string') return code;

  function wrapText(text, maxLen = 16) {
    if (!text || text.length <= maxLen || text.includes('<br') || text.includes('\n') || /https?:\/\//i.test(text)) {
      return text;
    }

    // 1. 优先按冒号（标题: 描述）断开首行
    const colonMatch = text.match(/^([^:：]{2,10}[:：])\s*(.+)$/);
    if (colonMatch) {
      const title = colonMatch[1];
      const rest = colonMatch[2];
      return title + '<br/>' + wrapText(rest, maxLen);
    }

    // 2. 标点符号优先软断行（中文逗号、分号、顿号、空格等）
    const breakPuncts = new Set(['，', ',', '；', ';', '、', ' ', '。', '！', '!']);
    const lines = [];
    let cur = '';
    for (let i = 0; i < text.length; i++) {
      cur += text[i];
      if (cur.length >= maxLen && breakPuncts.has(text[i])) {
        lines.push(cur.trim());
        cur = '';
      } else if (cur.length >= maxLen + 6) {
        lines.push(cur.trim());
        cur = '';
      }
    }
    if (cur.trim()) lines.push(cur.trim());
    return lines.join('<br/>');
  }

  let result = code;
  const isFlowchart = getMermaidFlowchartInfo(code) !== null;

  if (isFlowchart) {
    // 1. 匹配带双引号的各类节点内容: ["..."], ("..."), {"..."}, (["..."]), [\"...\"]
    result = result.replace(/(\[\"|\(\"|\{\")([^\"\r\n]+)(\"\]|\"\)|\"\})/g, (match, open, content, close) => {
      return open + wrapText(content, 16) + close;
    });

    // 2. 匹配不带引号的长节点内容（且长度大于 18 个字符）
    result = result.replace(/(\[|\()([^\r\n\[\]\(\)\{\}\"]{20,})(\]|\))/g, (match, open, content, close) => {
      const trimmed = content.trim();
      if (trimmed.startsWith('subgraph') || trimmed.startsWith('class') || trimmed.startsWith('style') || trimmed.startsWith('click')) {
        return match;
      }
      return open + wrapText(content, 16) + close;
    });
  }

  // 3. 匹配时序图 Note 文本: Note over X: ...
  result = result.replace(/(\bNote\s+(?:over|left\s+of|right\s+of)\s+[^:\n]+:\s*)([^\r\n]{22,})/gi, (match, prefix, content) => {
    return prefix + wrapText(content, 18);
  });

  return result;
}

// ==========================================================================
// 对无连线独立卡片组追加隐形连线，确保在 TD 模式下垂直堆叠
// ==========================================================================
export function ensureVerticalStackForIsolatedNodes(code) {
  const lines = code.split('\n');
  const edgeRegex = /-->|---|==>|-\.->|-\.-x|--o|--x/;

  let hasEdges = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('%%')) continue;
    if (edgeRegex.test(trimmed)) {
      hasEdges = true;
      break;
    }
  }

  if (!hasEdges) {
    const nodeDefRegex = /^\s*([a-zA-Z0-9_\u4e00-\u9fa5]+)\s*(?:\[[^\]]*\]|\([^\)]*\)|\{[^\}]*\})/g;
    const nodeIds = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('%%') || trimmed.startsWith('subgraph') || trimmed.startsWith('end') || trimmed.startsWith('class') || trimmed.startsWith('style')) continue;
      let m;
      while ((m = nodeDefRegex.exec(trimmed)) !== null) {
        if (!['subgraph', 'end', 'graph', 'flowchart'].includes(m[1].toLowerCase())) {
          nodeIds.push(m[1]);
        }
      }
    }

    if (nodeIds.length >= 2) {
      // 使用全版本 Mermaid 绝对兼容的标准透明隐形连线，强制分层纵向排布，零解析报错
      const invisibleChain = nodeIds.join(' --- ');
      const invisibleStyle = 'linkStyle default stroke:transparent,stroke-width:0px;';
      if (code.includes('end')) {
        const lastEndIdx = code.lastIndexOf('end');
        return code.slice(0, lastEndIdx) + `        ${invisibleChain}\n        ${invisibleStyle}\n    ` + code.slice(lastEndIdx);
      } else {
        return code + `\n${invisibleChain}\n${invisibleStyle}\n`;
      }
    }
  }

  return code;
}

// ==========================================================================
// Mermaid 深度拓扑解构器 (Full Topology Analyzer)
// ==========================================================================
export function analyzeMermaidTopology(code) {
  if (!code || typeof code !== 'string') return null;
  const lines = code.split('\n');
  const edges = [];
  const arrowRegex = /(-->|---|==>|-\.->|-\.-x|--o|--x|-[^-]+-)/;
  const nodeDefRegex = /^\s*([a-zA-Z0-9_\u4e00-\u9fa5]+)\s*(?:\[[^\]]*\]|\([^\)]*\)|\{[^\}]*\})/g;
  const declaredNodes = new Set();

  for (const rawLine of lines) {
    const l = rawLine.trim();
    if (!l || l.startsWith('%%') || l.startsWith('class') || l.startsWith('style')) continue;

    let nm;
    while ((nm = nodeDefRegex.exec(l)) !== null) {
      if (!['subgraph', 'end', 'graph', 'flowchart', 'direction'].includes(nm[1].toLowerCase())) {
        declaredNodes.add(nm[1]);
      }
    }

    if (l.startsWith('subgraph') || l.startsWith('end')) continue;

    const parts = l.split(arrowRegex);
    if (parts.length >= 3) {
      const leftPart = parts[0];
      const rightPart = parts.slice(2).join('');

      // 兼容 A & B & C & D & E --> F 等多节点语法
      const leftNodes = leftPart.split('&').map(s => {
        const m = s.trim().match(/^([a-zA-Z0-9_\u4e00-\u9fa5]+)/);
        return m ? m[1] : null;
      }).filter(Boolean);

      const cleanRight = rightPart.replace(/\|[^\|]*\|/g, '').trim();
      const rightNodes = cleanRight.split('&').map(s => {
        const m = s.trim().match(/^([a-zA-Z0-9_\u4e00-\u9fa5]+)/);
        return m ? m[1] : null;
      }).filter(Boolean);

      for (const u of leftNodes) {
        for (const v of rightNodes) {
          edges.push([u, v]);
          declaredNodes.add(u);
          declaredNodes.add(v);
        }
      }
    }
  }

  const outDegree = {};
  const inDegree = {};
  const graph = {};
  for (const [u, v] of edges) {
    outDegree[u] = (outDegree[u] || 0) + 1;
    inDegree[v] = (inDegree[v] || 0) + 1;
    if (!graph[u]) graph[u] = [];
    graph[u].push(v);
  }

  const maxOut = Math.max(...Object.values(outDegree), 0);
  const maxIn = Math.max(...Object.values(inDegree), 0);

  let maxChain = 1;
  function dfs(n, visited, depth) {
    if (depth > maxChain) maxChain = depth;
    if (maxChain >= 5) return;
    for (const nxt of (graph[n] || [])) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        dfs(nxt, visited, depth + 1);
        visited.delete(nxt);
      }
    }
  }
  for (const s of Object.keys(graph)) {
    dfs(s, new Set([s]), 1);
  }

  const isBranching = maxOut >= 2 || maxIn >= 2;
  const isParallelPairs = edges.length >= 2 && maxOut <= 1 && maxIn <= 1 && maxChain <= 2;
  const isIsolatedCards = edges.length === 0 && declaredNodes.size >= 2;

  return {
    edgesCount: edges.length,
    nodeCount: declaredNodes.size,
    maxOut,
    maxIn,
    maxChain,
    isBranching,
    isParallelPairs,
    isIsolatedCards
  };
}

// ==========================================================================
// Mermaid 移动端拓扑智能选向引擎 (Smart Auto Orientation)
// ==========================================================================
export function detectBestFlowchartDirection(code, isMobile = false) {
  const info = getMermaidFlowchartInfo(code);
  if (!info) return null;
  if (!info.isLR && !info.isTD) return info.direction;

  const topo = analyzeMermaidTopology(code);
  if (!topo) return info.direction;

  if (topo.isIsolatedCards) {
    return isMobile ? 'TD' : info.direction;
  }

  if (topo.isBranching) {
    return isMobile ? 'LR' : (topo.maxOut >= 4 || topo.maxIn >= 4 ? 'LR' : info.direction);
  }

  if (topo.isParallelPairs) {
    return isMobile ? 'LR' : info.direction;
  }

  if (topo.maxChain >= 3) {
    return isMobile ? 'TD' : info.direction;
  }

  return info.direction;
}

// ==========================================================================
// 人类真实视觉感知方向判断 (Human-Perceived Layout Orientation)
// ==========================================================================
export function isFlowchartVisuallyVertical(code, currentDir) {
  const topo = analyzeMermaidTopology(code);
  const isTD = currentDir === 'TD' || currentDir === 'TB';
  if (!topo) return isTD;

  if (topo.isBranching || topo.isParallelPairs) {
    return !isTD;
  }

  return isTD;
}
