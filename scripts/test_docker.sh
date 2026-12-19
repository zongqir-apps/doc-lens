#!/usr/bin/env bash
# ==============================================================================
# DocLens Docker 三模式全链路真机冒烟测试脚本
# 用法：./scripts/test_docker.sh
# 覆盖：
#   1. 容器非 root (UID 1000) 运行、内置 healthcheck（含自定义 config.yaml 端口）
#   2. Mode A (/data 统一卷)：登录鉴权、重启同密码保持 Session 幂等、日志无明文密码泄露、分享隔离、Metrics 与全端吊销
#   3. Mode B (-v 宿主机目录:/docs:ro 只读挂载)：不挂 /data 也能直读真实文档且不创建孤儿匿名卷
#   4. Mode C (-v dir1:/repos/alpha:ro -v dir2:/repos/beta:ro)：零 YAML 多目录自动分仓 + .doclens.yaml 元数据覆盖
# ==============================================================================

set -euo pipefail

TEST_IMAGE="doc-lens-smoke:local"
CONT_A="doc-lens-smoke-mode-a"
CONT_B="doc-lens-smoke-mode-b"
CONT_C="doc-lens-smoke-mode-c"
PORT_A="28086"
PORT_B="28087"
PORT_C="28088"
STAMP="$(date +%s)"
DIR_A="/tmp/doclens-smoke-a-${STAMP}"
DIR_B="/tmp/doclens-smoke-b-${STAMP}"
DIR_C="/tmp/doclens-smoke-c-${STAMP}"
COOKIE_A="/tmp/doclens-cookie-a-${STAMP}.txt"
COOKIE_B="/tmp/doclens-cookie-b-${STAMP}.txt"
COOKIE_C="/tmp/doclens-cookie-c-${STAMP}.txt"

cleanup() {
  echo "=== 清理测试环境 ==="
  docker rm -f "${CONT_A}" "${CONT_B}" "${CONT_C}" >/dev/null 2>&1 || true
  rm -rf "${DIR_A}" "${DIR_B}" "${DIR_C}" "${COOKIE_A}" "${COOKIE_B}" "${COOKIE_C}" >/dev/null 2>&1 || true
  echo "=== 测试环境已清理完毕 ==="
}
trap cleanup EXIT

wait_ready() {
  local port="$1"
  for _ in $(seq 1 30); do
    if curl -sf "http://127.0.0.1:${port}/readyz" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

echo "=== [1/6] 构建本地测试 Docker 镜像 ==="
docker build \
  --build-arg BUILD_VERSION="smoke-${STAMP}" \
  --build-arg BUILD_COMMIT="local" \
  -t "${TEST_IMAGE}" .

IMAGE_BYTES="$(docker image inspect -f '{{.Size}}' "${TEST_IMAGE}")"
IMAGE_MB=$(( IMAGE_BYTES / 1024 / 1024 ))
echo "📦 scratch 镜像实测大小: ${IMAGE_MB} MB (${IMAGE_BYTES} bytes)"
if [ "${IMAGE_MB}" -gt 80 ]; then
  echo "❌ 镜像体积异常膨胀 (${IMAGE_MB} MB > 80 MB)"
  exit 1
fi

echo "=== [2/6] Mode A：启动统一卷容器 (/data, non-root, JSON 日志) ==="
mkdir -p "${DIR_A}"
chmod 0777 "${DIR_A}"
docker run -d \
  --name "${CONT_A}" \
  -p "${PORT_A}:18086" \
  -v "${DIR_A}:/data" \
  -e DOCLENS_INITIAL_PASSWORD=smoke_pass_a \
  -e DOCLENS_LOG_FORMAT=json \
  "${TEST_IMAGE}" >/dev/null

if ! wait_ready "${PORT_A}"; then
  echo "❌ Mode A 容器就绪探针失败"
  docker logs "${CONT_A}"
  exit 1
fi

RUN_USER="$(docker inspect -f '{{.Config.User}}' "${CONT_A}")"
RUN_UID="$(docker top "${CONT_A}" -eo pid,uid | awk 'NR==2 {print $2}')"
if [ -z "${RUN_UID}" ] || [ "${RUN_UID}" -eq 0 ]; then
  echo "❌ 容器不得以 root 运行 (Config.User=${RUN_USER}, top uid=${RUN_UID})"
  exit 1
fi
echo "✅ scratch 非 root 运行校验通过 (Config.User=${RUN_USER}, UID=${RUN_UID})"

if docker logs "${CONT_A}" 2>&1 | grep -q "smoke_pass_a"; then
  echo "❌ 容器日志泄露了明文密码 DOCLENS_INITIAL_PASSWORD"
  exit 1
fi
echo "✅ 日志明文密码零泄露校验通过"

docker exec "${CONT_A}" /app/doc-lens healthcheck
echo "✅ 内置 healthcheck 子命令校验通过"

HEALTH_JSON="$(curl -sf "http://127.0.0.1:${PORT_A}/healthz")"
echo "${HEALTH_JSON}" | grep -q '"status":"ok"'
echo "${HEALTH_JSON}" | grep -q '"tts_enabled":false'
echo "✅ /healthz 与零 Python 容器默认安全降级 (tts_enabled=false) 校验通过: ${HEALTH_JSON}"

echo "=== [3/6] 验证登录、重启幂等保活、读文、分享与全端吊销闭环 ==="
VER_CODE=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${PORT_A}/api/version")
SW_CODE=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${PORT_A}/sw.js")
MAN_CODE=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${PORT_A}/manifest.webmanifest")
UNAUTH_CODE=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${PORT_A}/api/repos")
TASK_CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST "http://127.0.0.1:${PORT_A}/api/tasks")
if [ "${VER_CODE}" -ne 200 ] || [ "${SW_CODE}" -ne 200 ] || [ "${MAN_CODE}" -ne 200 ] || [ "${UNAUTH_CODE}" -ne 401 ] || [ "${TASK_CODE}" -ne 404 ]; then
  echo "❌ 基础端点校验失败 (ver=${VER_CODE} sw=${SW_CODE} man=${MAN_CODE} unauth=${UNAUTH_CODE} task=${TASK_CODE})"
  exit 1
fi

curl -sf -c "${COOKIE_A}" -H "Content-Type: application/json" \
  -d '{"password":"smoke_pass_a"}' \
  "http://127.0.0.1:${PORT_A}/api/auth/login" | grep -q '"success":true'

# 重启容器且保持同一 DOCLENS_INITIAL_PASSWORD，旧 Cookie 必须继续有效（不得重算 bcrypt 踢掉登录）
docker restart "${CONT_A}" >/dev/null
if ! wait_ready "${PORT_A}"; then
  echo "❌ Mode A 重启后就绪探针失败"
  docker logs "${CONT_A}"
  exit 1
fi
AFTER_RESTART_CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "${COOKIE_A}" "http://127.0.0.1:${PORT_A}/api/repos")
if [ "${AFTER_RESTART_CODE}" -ne 200 ]; then
  echo "❌ 相同 DOCLENS_INITIAL_PASSWORD 重启后旧 Session 异常失效 (HTTP ${AFTER_RESTART_CODE})"
  exit 1
fi
echo "✅ 重启后 DOCLENS_INITIAL_PASSWORD 幂等保活校验通过"

curl -sf -b "${COOKIE_A}" "http://127.0.0.1:${PORT_A}/api/tree?repo=docs" | grep -q 'README.md'
curl -sf -b "${COOKIE_A}" "http://127.0.0.1:${PORT_A}/api/content?path=/docs/README.md" | grep -q 'DocLens'
curl -sf -b "${COOKIE_A}" "http://127.0.0.1:${PORT_A}/api/metrics" | grep -q 'doclens_http_requests_total'

# 创建带提取码的分享并验证无密 401、带请求头 200
SHARE_JSON="$(curl -sf -b "${COOKIE_A}" -H "Content-Type: application/json" \
  -d '{"repo_id":"docs","rel_path":"README.md","expire_days":1,"passcode":"7391"}' \
  "http://127.0.0.1:${PORT_A}/api/shares")"
SHARE_ID="$(echo "${SHARE_JSON}" | sed -n 's/.*"share_id":"\([^"]*\)".*/\1/p')"
if [ -z "${SHARE_ID}" ]; then
  echo "❌ 分享创建失败: ${SHARE_JSON}"
  exit 1
fi
SHARE_401=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${PORT_A}/api/share/content?id=${SHARE_ID}")
SHARE_200=$(curl -s -o /dev/null -w "%{http_code}" -H "X-DocLens-Passcode: 7391" "http://127.0.0.1:${PORT_A}/api/share/content?id=${SHARE_ID}")
if [ "${SHARE_401}" -ne 401 ] || [ "${SHARE_200}" -ne 200 ]; then
  echo "❌ 分享提取码校验异常 (no_pass=${SHARE_401}, with_pass=${SHARE_200})"
  exit 1
fi

# 触发全端会话吊销，验证旧 Cookie 立即返回 401
curl -sf -b "${COOKIE_A}" -X POST "http://127.0.0.1:${PORT_A}/api/auth/revoke-all" | grep -q '"revoked_all":true'
REVOKED_CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "${COOKIE_A}" "http://127.0.0.1:${PORT_A}/api/repos")
if [ "${REVOKED_CODE}" -ne 401 ]; then
  echo "❌ 会话吊销后旧 Cookie 仍返回 ${REVOKED_CODE}"
  exit 1
fi
echo "✅ Mode A 认证/读文/分享/Metrics/吊销全链路校验通过"

echo "=== [4/6] 验证 Mode A 数据卷落盘完整性 ==="
if [ ! -f "${DIR_A}/config.yaml" ] || [ ! -d "${DIR_A}/docs" ] || [ ! -f "${DIR_A}/state/session_epoch" ]; then
  echo "❌ /data 持久化文件缺失"
  ls -la "${DIR_A}" "${DIR_A}/state" || true
  exit 1
fi
echo "✅ /data 持久化文件生成完整"

echo "=== [5/6] Mode B：验证只读挂载宿主机目录 (-v notes:/docs:ro，不挂 /data 且不生成匿名卷) ==="
mkdir -p "${DIR_B}"
cat > "${DIR_B}/hello-mode-b.md" <<'EOF'
# Mode B ReadOnly Mount
MODE_B_UNIQUE_MARKER_OK
EOF
chmod -R a+rX "${DIR_B}"

docker run -d \
  --name "${CONT_B}" \
  -p "${PORT_B}:18086" \
  -v "${DIR_B}:/docs:ro" \
  -e DOCLENS_INITIAL_PASSWORD=smoke_pass_b \
  "${TEST_IMAGE}" >/dev/null

if ! wait_ready "${PORT_B}"; then
  echo "❌ Mode B 只读挂载容器就绪探针失败"
  docker logs "${CONT_B}"
  exit 1
fi

ANON_VOLS="$(docker inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}{{end}}{{end}}' "${CONT_B}")"
if [ -n "${ANON_VOLS}" ]; then
  echo "❌ Mode B 不应自动创建匿名卷，实际创建了: ${ANON_VOLS}"
  exit 1
fi

curl -sf -c "${COOKIE_B}" -H "Content-Type: application/json" \
  -d '{"password":"smoke_pass_b"}' \
  "http://127.0.0.1:${PORT_B}/api/auth/login" | grep -q '"success":true'

curl -sf -b "${COOKIE_B}" "http://127.0.0.1:${PORT_B}/api/content?path=/docs/hello-mode-b.md" | grep -q 'MODE_B_UNIQUE_MARKER_OK'
echo "✅ Mode B 只读挂载 (/docs:ro) 零匿名卷与真实文档读取通过"

echo "=== [6/6] Mode C：验证多目录零 YAML 自动分仓 (/repos/alpha + /repos/beta + .doclens.yaml + 自定义端口 healthcheck) ==="
mkdir -p "${DIR_C}/data" "${DIR_C}/alpha" "${DIR_C}/beta"
chmod 0777 "${DIR_C}/data"
cat > "${DIR_C}/alpha/guide.md" <<'EOF'
# Alpha Repo
MODE_C_ALPHA_OK
EOF
cat > "${DIR_C}/beta/.doclens.yaml" <<'EOF'
name: "Beta 专属知识库"
description: "通过目录内 .doclens.yaml 自定义显示名"
EOF
cat > "${DIR_C}/beta/notes.md" <<'EOF'
# Beta Repo
MODE_C_BETA_OK
EOF
cat > "${DIR_C}/data/config.yaml" <<'EOF'
port: 19086
host: "0.0.0.0"
repositories:
  - id: docs
    name: "技术知识库 (Docs)"
    path: "/data/docs"
    route_prefix: "/docs"
EOF
chmod -R a+rX "${DIR_C}/alpha" "${DIR_C}/beta"
chmod 0666 "${DIR_C}/data/config.yaml"

docker run -d \
  --name "${CONT_C}" \
  -p "${PORT_C}:19086" \
  -v "${DIR_C}/data:/data" \
  -v "${DIR_C}/alpha:/repos/alpha:ro" \
  -v "${DIR_C}/beta:/repos/beta:ro" \
  -e DOCLENS_INITIAL_PASSWORD=smoke_pass_c \
  "${TEST_IMAGE}" >/dev/null

if ! wait_ready "${PORT_C}"; then
  echo "❌ Mode C 多仓容器就绪探针失败"
  docker logs "${CONT_C}"
  exit 1
fi

# 未传 DOCLENS_PORT，healthcheck 必须自动读取 /data/config.yaml 中的 port: 19086 并成功
docker exec "${CONT_C}" /app/doc-lens healthcheck
echo "✅ 自定义 config.yaml 端口 (19086) 原生 healthcheck 校验通过"

curl -sf -c "${COOKIE_C}" -H "Content-Type: application/json" \
  -d '{"password":"smoke_pass_c"}' \
  "http://127.0.0.1:${PORT_C}/api/auth/login" | grep -q '"success":true'

REPOS_C="$(curl -sf -b "${COOKIE_C}" "http://127.0.0.1:${PORT_C}/api/repos")"
echo "${REPOS_C}" | grep -q '"ID":"alpha"'
echo "${REPOS_C}" | grep -q 'Beta 专属知识库'
if echo "${REPOS_C}" | grep -q '"ID":"docs"'; then
  echo "❌ Mode C 下未使用的默认占位仓 docs 应被 /repos/* 自动替换: ${REPOS_C}"
  exit 1
fi

curl -sf -b "${COOKIE_C}" "http://127.0.0.1:${PORT_C}/api/content?path=/alpha/guide.md" | grep -q 'MODE_C_ALPHA_OK'
curl -sf -b "${COOKIE_C}" "http://127.0.0.1:${PORT_C}/api/content?path=/beta/notes.md" | grep -q 'MODE_C_BETA_OK'
echo "✅ Mode C 多目录零 YAML 自动分仓 (/repos/alpha, /repos/beta) 全链路校验通过"

echo ""
echo "🎉 DocLens 三模式全链路 Docker 真机冒烟测试 100% 通过！"
