# DocLens 安全架构与防御边界说明 (SECURITY-AUDIT.md)

> 更新时间：2026-12-19 | 范围：后端认证、路径/软链隔离、分享沙箱、前端 XSS/CSP 防线与日志脱敏

---

## 一、核心安全防线矩阵

| 防线维度 | 实现机制 | 覆盖位置 |
| :--- | :--- | :--- |
| **认证与会话** | bcrypt 密码哈希 + HMAC-SHA256 派生签名会话（绑定 `session_secret` + `password_hash` + 持久化 `session_epoch`，`HttpOnly`, `SameSite=Strict`, 基于 `trusted_proxies` 判定 `Secure`）；改密或调用 `POST /api/auth/revoke-all` 秒级作废全部历史会话；登录接口不回传明文 Token；登出强制 `POST` 防 CSRF | `auth.go`, `config.go`, `handlers_auth.go` |
| **抗爆破与限流** | 单 IP 突发拦截（bcrypt 前置防 CPU 耗尽）+ 15 分钟错误锁定 + 全局登录令牌桶 + 分 IP API 令牌桶；仅信任 `trusted_proxies` 范围内的代理转发头（防 IP 伪造） | `auth.go`, `server.go`, `handlers_auth.go` |
| **路径与软链隔离** | `SafeResolve` 拦截 `..`、空字节、隐藏文件（`.git`/`.env`）、敏感忽略目录及 `EvalSymlinks` 逃逸；目录树扫描 `scanDirectory` 跳过所有软链；全文搜索 `searchContent` 打开文件前强制 `SafeResolve` 复检 | `repo.go`, `search.go`, `handlers_repo.go` |
| **分享最小权限与零明文泄漏** | 单篇分享锁定文档同目录媒体白名单（禁止读取同目录 `.md`/源码）；专栏分享以 `isWithinSubtree` 严格限域；提取码支持 `X-DocLens-Passcode` 头与按 `shareID` 限域的短期 `HttpOnly` Cookie（密码变更即作废）；访问日志强制脱敏 `passcode`/`pwd`；`shares.json` 以 `0600` 权限落盘 | `share.go`, `handlers_share.go`, `server.go`, `web/js/modules/share-reader.js` |
| **前端 XSS 与 CSP 沙箱** | Markdown 渲染与 Markmap 思维导图节点均经 DOMPurify 3.5 严格白名单清洗（禁用 `noscript`/`template`/`svg` 危险子集/事件属性/危险协议），杜绝黑名单 mXSS 绕过；主 SPA 下发严格 `Content-Security-Policy`（无 `script-src 'unsafe-inline'`）；`/raw/` 与 `/api/share/raw` 的 HTML/SVG 强制独立 `sandbox` CSP + `nosniff` | `server.go`, `handlers_repo.go`, `handlers_share.go`, `web/js/modules/sanitize.js`, `web/js/modules/mindmap.js` |
| **资源与请求边界** | 全部写接口加 `http.MaxBytesReader` 上限；文档缓存 64MB 真 LRU 硬上限；TTS 强制 `voice` 白名单（防缓存路径拼接穿越）、并发槽位与音频磁盘容量硬上限；状态与日志权限最小化（`0600`） | `handlers_auth.go`, `handlers_share.go`, `handlers_audio.go`, `repo.go`, `tts.go` |

---

## 二、回归测试验证

安全与边界回归测试位于 `security_test.go`、`share_test.go`、`hardening_test.go`、`observability_tts_test.go` 及前端 `tests/frontend/`：

```bash
# Go 安全与并发竞态全量测试
go test -race -v ./...

# 前端纯模块与 XSS 清洗器测试
node --test tests/frontend/*.test.mjs
```
