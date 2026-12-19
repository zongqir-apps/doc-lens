#!/usr/bin/env bash
# ==============================================================================
# DocLens Docker 双模式全链路真机冒烟测试脚本
# 用法：./scripts/test_docker.sh
# 覆盖：
#   1. 容器非 root (UID 1000) 运行与原生 healthcheck 子命令
#   2. Mode A (/data 统一卷)：登录鉴权、目录树、文档读取、带密码分享与隔离、Prometheus 指标、全端吊销与 TTS 就绪
#   3. Mode B (-v 宿主机目录:/docs:ro 只读挂载)：不挂 /data 也能直接读取用户真实文档
# ==============================================================================

set -euo pipefail

TEST_IMAGE="doc-lens-smoke:local"
CONT_A="doc-lens-smoke-mode-a"
CONT_B="doc-lens-smoke-mode-b"
PORT_A="28086"
PORT_B="28087"
STAMP="$(date +%s)"
DIR_A="/tmp/doclens-smoke-a-${STAMP}"
DIR_B="/tmp/doclens-smoke-b-${STAMP}"
COOKIE_A="/tmp/doclens-cookie-a-${STAMP}.txt"
COOKIE_B="/tmp/doclens-cookie-b-${STAMP}.txt"

cleanup() {
  echo "=== 清理测试环境 ==="
  docker rm -f "${CONT_A}" "${CONT_B}" >/dev/null 2>&1 || true
  rm -rf "${DIR_A}" "${DIR_B}" "${COOKIE_A}" "${COOKIE_B}" >/dev/null 2>&1 || true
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

echo "=== [1/5] 构建本地测试 Docker 镜像 ==="
docker build \
  --build-arg BUILD_VERSION="smoke-${STAMP}" \
  --build-arg BUILD_COMMIT="local" \
  -t "${TEST_IMAGE}" .

echo "=== [2/5] Mode A：启动统一卷容器 (/data, non-root, JSON 日志) ==="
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

RUN_UID="$(docker exec "${CONT_A}" id -u)"
if [ "${RUN_UID}" -eq 0 ]; then
  echo "❌ 容器不得以 root 运行 (id -u = 0)"
  exit 1
fi
echo "✅ 非 root 运行校验通过 (UID=${RUN_UID})"

docker exec "${CONT_A}" /app/doc-lens healthcheck
echo "✅ 内置 healthcheck 子命令校验通过"

HEALTH_JSON="$(curl -sf "http://127.0.0.1:${PORT_A}/healthz")"
echo "${HEALTH_JSON}" | grep -q '"status":"ok"'
echo "${HEALTH_JSON}" | grep -q '"tts_enabled":true'
echo "✅ /healthz 与默认镜像 TTS 开箱就绪校验通过: ${HEALTH_JSON}"

echo "=== [3/5] 验证 PWA 端点、未授权拦截、登录、读文、分享与吊销闭环 ==="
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

echo "=== [4/5] 验证 Mode A 数据卷落盘完整性 ==="
if [ ! -f "${DIR_A}/config.yaml" ] || [ ! -d "${DIR_A}/docs" ] || [ ! -f "${DIR_A}/state/session_epoch" ]; then
  echo "❌ /data 持久化文件缺失"
  ls -la "${DIR_A}" "${DIR_A}/state" || true
  exit 1
fi
echo "✅ /data 持久化文件生成完整"

echo "=== [5/5] Mode B：验证只读挂载宿主机目录 (-v notes:/docs:ro，不挂 /data) ==="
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

curl -sf -c "${COOKIE_B}" -H "Content-Type: application/json" \
  -d '{"password":"smoke_pass_b"}' \
  "http://127.0.0.1:${PORT_B}/api/auth/login" | grep -q '"success":true'

curl -sf -b "${COOKIE_B}" "http://127.0.0.1:${PORT_B}/api/content?path=/docs/hello-mode-b.md" | grep -q 'MODE_B_UNIQUE_MARKER_OK'
echo "✅ Mode B 只读挂载 (/docs:ro) 自动探测与真实文档读取通过"

echo ""
echo "🎉 DocLens 双模式全链路 Docker 真机冒烟测试 100% 通过！"
