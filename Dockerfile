# ==============================================================================
# DocLens Ultra-Minimal Multi-stage Dockerfile (FROM scratch, Zero-Python)
# - Zero OS base bloat, zero /bin/sh, zero Python runtime, zero OS CVEs
# - Embedded time/tzdata (supports TZ=Asia/Shanghai) + CA certs (HTTPS HTTP TTS)
# - Non-root UID 1000:1000 + built-in static healthcheck binary
# ==============================================================================

# --- Stage 1: Build Static Go Binary & Prepare Minimal RootFS ---
FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS builder

WORKDIR /app

ARG BUILD_VERSION=dev
ARG BUILD_COMMIT=unknown
ARG BUILD_DATE=unknown
ARG GOPROXY=https://proxy.golang.org,direct
ARG TARGETOS=linux
ARG TARGETARCH=amd64

ENV GOTOOLCHAIN=auto
ENV CGO_ENABLED=0
ENV GOPROXY=${GOPROXY}

COPY go.mod go.sum ./
RUN go mod download

COPY . .

RUN GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build \
    -ldflags="-s -w -X main.buildVersion=${BUILD_VERSION} -X main.buildCommit=${BUILD_COMMIT} -X main.buildDate=${BUILD_DATE}" \
    -o /app/doc-lens . && \
    mkdir -p /rootfs/etc/ssl/certs /rootfs/tmp /rootfs/data/docs /rootfs/data/state /rootfs/app && \
    cp /etc/ssl/certs/ca-certificates.crt /rootfs/etc/ssl/certs/ca-certificates.crt && \
    printf 'doclens:x:1000:1000:DocLens:/data:/sbin/nologin\n' > /rootfs/etc/passwd && \
    printf 'doclens:x:1000:\n' > /rootfs/etc/group && \
    chmod 1777 /rootfs/tmp && \
    chown -R 1000:0 /rootfs/data /rootfs/app && \
    chmod -R g=u /rootfs/data

# --- Stage 2: Distroless/Scratch Static Runtime (~0.3 MB base + static binary) ---
FROM scratch

COPY --from=builder /rootfs /
COPY --from=builder /app/doc-lens /app/doc-lens

WORKDIR /app

ENV HOME="/data"

EXPOSE 18086

# 注意：
# 1. 不声明强制 VOLUME ["/data"]，避免仅挂载 /docs 或 /repos/* 时产生孤儿匿名卷；需持久化请显式挂载 -v ./data:/data。
# 2. 绝不预建 /docs 与 /repos，确保 Mode B (-v host:/docs:ro) 与 Mode C (-v host:/repos/<name>:ro) 自动精准探测生效。
# 3. 镜像不含 Python/edge-tts，默认 tts_enabled=false；如需听书可直接配置 OpenAI 兼容 HTTP TTS（零额外依赖）。

USER 1000:1000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["/app/doc-lens", "healthcheck"]

ENTRYPOINT ["/app/doc-lens"]
CMD ["-config", "/data/config.yaml"]
