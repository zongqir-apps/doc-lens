# ==============================================================================
# DocLens Multi-stage Dockerfile
# Supports both full out-of-the-box image (default, WITH_EDGE_TTS=true)
# and ultra-slim zero-Python image (--build-arg WITH_EDGE_TTS=false)
# ==============================================================================

# --- Stage 1: Build Go Static Binary ---
FROM golang:1.26-alpine AS builder

WORKDIR /app

ARG BUILD_VERSION=dev
ARG BUILD_COMMIT=unknown
ARG BUILD_DATE=unknown

ENV GOTOOLCHAIN=auto
ENV CGO_ENABLED=0
ENV GOPROXY=https://goproxy.cn,https://proxy.golang.org,direct

COPY go.mod go.sum ./
RUN go mod download

COPY . .

RUN GOOS=linux go build \
    -ldflags="-s -w -X main.buildVersion=${BUILD_VERSION} -X main.buildCommit=${BUILD_COMMIT} -X main.buildDate=${BUILD_DATE}" \
    -o /app/doc-lens .

# --- Stage 2: Optional Lean edge-tts Virtualenv (Pinned Version, No pip/build tools in final image) ---
FROM alpine:3.21 AS tts-builder

ARG WITH_EDGE_TTS=true
ARG EDGE_TTS_VERSION=7.3.1

RUN mkdir -p /opt/tts-venv && \
    if [ "${WITH_EDGE_TTS}" = "true" ]; then \
      apk add --no-cache python3 py3-pip && \
      python3 -m venv /opt/tts-venv && \
      /opt/tts-venv/bin/pip install --no-cache-dir --disable-pip-version-check "edge-tts==${EDGE_TTS_VERSION}" && \
      /opt/tts-venv/bin/pip uninstall -y pip setuptools wheel >/dev/null 2>&1 || true && \
      find /opt/tts-venv -type d -name "__pycache__" -exec rm -rf {} + && \
      find /opt/tts-venv -type f -name "*.pyc" -delete; \
    fi

# --- Stage 3: Minimal Non-Root Runtime ---
FROM alpine:3.21

ARG WITH_EDGE_TTS=true

RUN apk add --no-cache ca-certificates tzdata && \
    if [ "${WITH_EDGE_TTS}" = "true" ]; then \
      apk add --no-cache python3; \
    fi && \
    addgroup -g 1000 doclens && \
    adduser -D -u 1000 -G doclens doclens && \
    mkdir -p /data/docs /data/state /app && \
    chown -R 1000:0 /data /app && \
    chmod -R g=u /data

WORKDIR /app

COPY --from=builder /app/doc-lens /app/doc-lens
COPY --from=builder /app/config.example.yaml /app/config.example.yaml
COPY --from=tts-builder /opt/tts-venv /opt/tts-venv

ENV HOME="/data"
ENV PATH="/app:/opt/tts-venv/bin:${PATH}"

EXPOSE 18086

# 注意：
# 1. 不声明强制 VOLUME ["/data"]，避免仅挂载 /docs 或 /repos/* 时产生孤儿匿名卷；需持久化请显式挂载 -v ./data:/data。
# 2. 绝不预建 /docs 与 /repos，确保 Mode B (-v host:/docs:ro) 与 Mode C (-v host:/repos/<name>:ro) 自动精准探测生效。

USER doclens

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["/app/doc-lens", "healthcheck"]

ENTRYPOINT ["/app/doc-lens"]
CMD ["-config", "/data/config.yaml"]
