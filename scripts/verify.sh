#!/usr/bin/env bash
# @describe DocLens 统一验证与热部署入口（分层 smart 增量校验 / 单测 / Go 竞态 / CSS 审计 / 真浏览器 fast|full / 热重启）
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

now_ms() {
  date +%s%3N
}

report_elapsed() {
  local label="$1"
  local start_ms="$2"
  local end_ms
  end_ms="$(now_ms)"
  printf "[timing] %s: %dms\n" "$label" "$((end_ms - start_ms))"
}

build_bin() {
  local t0
  t0="$(now_ms)"
  command go build -ldflags="-s -w" -o bin/doc-lens .
  report_elapsed "go build" "$t0"
}

run_browser() {
  local suite="$1"
  local screenshots="${2:-}"
  if [[ ! -x bin/doc-lens ]]; then
    build_bin
  fi
  local args=(--suite "$suite")
  if [[ -n "$screenshots" ]]; then
    args+=(--screenshots "$screenshots")
  fi
  local t0
  t0="$(now_ms)"
  node tests/browser/ui-smoke.mjs "${args[@]}"
  report_elapsed "browser ($suite)" "$t0"
}

# @cmd 运行前端 ES Module 与架构防退化单测
unit() {
  local t0
  t0="$(now_ms)"
  node --test tests/frontend/*.test.mjs
  report_elapsed "frontend unit" "$t0"
}

# @cmd 运行 Go 后端测试（默认带 -race）
# @flag --fast 跳过 -race 加速日常后端增量验证
go() {
  local t0
  t0="$(now_ms)"
  if [[ "${argc_fast:-0}" == "1" ]]; then
    command go test ./...
    report_elapsed "go test (fast)" "$t0"
  else
    command go test -race ./...
    report_elapsed "go test (-race)" "$t0"
  fi
}

# @cmd 打印 CSS @layer 覆盖率、!important 债务与断点分布审计卡
css-audit() {
  node -e '
    const fs = require("fs");
    const path = require("path");
    const cssDir = "web/css";
    const all = fs.readdirSync(cssDir).filter(f => f.endsWith(".css")).sort();
    const firstParty = all.filter(f => !f.endsWith(".min.css"));
    let totalLines = 0, totalImp = 0, layered = 0;
    const bps = new Set();
    const headerFiles = [];
    const perFile = [];
    for (const f of all) {
      const src = fs.readFileSync(path.join(cssDir, f), "utf8");
      if (/@layer\s+(?:vendor|base|layout|components|responsive|features|overrides)\s*\{/.test(src)) layered++;
      if (f.endsWith(".min.css")) continue;
      totalLines += src.split("\n").length;
      const imp = (src.match(/!important\b/g) || []).length;
      totalImp += imp;
      if (imp > 0) perFile.push([f, imp]);
      if (/\.header\s*\{/.test(src)) headerFiles.push(f);
      for (const m of src.matchAll(/@media[^{]*\{/g)) {
        for (const wm of m[0].matchAll(/\(\s*(?:max|min)-width:\s*(\d+px)\s*\)/g)) bps.add(wm[1]);
      }
    }
    perFile.sort((a, b) => b[1] - a[1]);
    console.log(`CSS files: ${firstParty.length} first-party (+${all.length - firstParty.length} vendor)`);
    console.log(`Total lines: ${totalLines}`);
    console.log(`@layer coverage: ${layered}/${all.length}`);
    console.log(`Total !important: ${totalImp} (ratchet cap: 220)`);
    console.log(`Width @media breakpoints (${bps.size}): ${[...bps].sort((a,b) => parseInt(a)-parseInt(b)).join(", ")}`);
    console.log(`.header { ... } owner files (${headerFiles.length}): ${headerFiles.join(", ")}`);
    console.log("Top !important files:");
    for (const [f, n] of perFile.slice(0, 8)) {
      console.log(`  ${f.padEnd(32)} ${n}`);
    }
  '
}

# @cmd 运行无头 Chromium 真实渲染门禁（fast=2 关键视口并发 / full=4 视口+极端压测+全弹层矩阵）
# @option --suite[=fast|full] <SUITE> 选择门禁档位
# @option --screenshots <DIR> 将关键验收截图输出到指定目录
browser() {
  run_browser "${argc_suite:-fast}" "${argc_screenshots:-}"
}

# @cmd 按 git 变更面自动路由 L0 / L1-Go / L1-FE / L2-Full，避免无意义全量测试
# @option --base <REF> 指定 git diff 对比基线（默认 HEAD）
# @option --screenshots <DIR> 将关键验收截图输出到指定目录
smart() {
  local base="${argc_base:-HEAD}"
  local shots="${argc_screenshots:-}"
  local changed
  changed="$({
    git diff --name-only "$base" 2>/dev/null || true
    git ls-files --others --exclude-standard 2>/dev/null || true
  } | grep -v '^tests/browser/\.artifacts/' | sort -u || true)"

  if [[ -z "$changed" ]]; then
    echo "[smart] 未检测到工作区变更，回退至 L2-Full（建议明确改动后再跑 smart）"
    all
    return
  fi

  local has_go=0 has_fe=0 has_high_risk=0 has_other=0
  while IFS= read -r f; do
    [[ -z "$f" ]] && continue
    case "$f" in
      *.md|.gitignore|LICENSE|SECURITY-AUDIT.md|README*.md|AGENTS.md)
        ;;
      web/index.html|web/css/01-base-header.css|web/css/06b-responsive-skeleton.css|web/css/12-ui-refinement.css|web/css/13a-workspace-switcher.css|server.go|tests/browser/*)
        has_high_risk=1
        ;;
      *.go|go.mod|go.sum)
        has_go=1
        ;;
      web/*|tests/frontend/*)
        has_fe=1
        ;;
      scripts/verify.sh)
        has_high_risk=1
        ;;
      *)
        has_other=1
        ;;
    esac
  done <<< "$changed"

  local t_total
  t_total="$(now_ms)"
  if [[ "$has_high_risk" == "1" || ( "$has_go" == "1" && "$has_fe" == "1" ) || "$has_other" == "1" ]]; then
    echo "[smart] 命中 L2-Full（高危外壳 / 跨层 / 浏览器门禁变更）"
    unit
    command go test -race ./...
    build_bin
    run_browser "full" "$shots"
  elif [[ "$has_go" == "1" ]]; then
    echo "[smart] 命中 L1-Go（仅后端 Go 变更，跳过 Chromium）"
    command go test ./...
    build_bin
  elif [[ "$has_fe" == "1" ]]; then
    echo "[smart] 命中 L1-FE（局部前端变更：单测 + 编译 + fast 2 视口门禁）"
    unit
    build_bin
    run_browser "fast" "$shots"
  else
    echo "[smart] 命中 L0-Docs（仅文档/元信息变更，跳过构建与测试）"
  fi
  report_elapsed "smart total" "$t_total"
}

# @cmd 全量 L2 校验：前端单测 + Go -race + 编译 + 真浏览器 full 极端压测
# @option --screenshots <DIR> 将关键验收截图输出到指定目录
all() {
  local t_total
  t_total="$(now_ms)"
  unit
  command go test -race ./...
  build_bin
  run_browser "full" "${argc_screenshots:-}"
  report_elapsed "all (L2-Full) total" "$t_total"
}

# @cmd 校验并热重启 doc-lens 用户服务、验证 /healthz（默认走 smart，--full 强制 L2 全量）
# @flag --full 强制执行 L2 全量校验（含 Go -race 与真浏览器 full 极端压测）
# @option --screenshots <DIR> 将关键验收截图输出到指定目录
deploy() {
  if [[ "${argc_full:-0}" == "1" ]]; then
    all
  else
    smart
  fi
  systemctl --user restart doc-lens
  systemctl --user is-active doc-lens
  curl -fsS --retry 5 --retry-connrefused --retry-delay 1 http://127.0.0.1:18086/healthz
  echo ""
}

eval "$(argc --argc-eval "$0" "$@")"
