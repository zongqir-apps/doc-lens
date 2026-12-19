# DocLens 安全架构与防御边界说明 (SECURITY-AUDIT.md)

> 更新时间：2026-12-20 | 范围：后端认证、路径/软链隔离、分享沙箱、静态导出、前端 XSS/CSP 防线与日志脱敏

---

## 一、核心安全防线矩阵

| 防线维度 | 实现机制 | 覆盖位置 |
| :--- | :--- | :--- |
| **认证与会话** | bcrypt 密码哈希 + HMAC-SHA256 派生签名会话（绑定 `session_secret` + `password_hash` + 持久化 `session_epoch`，`HttpOnly`, `SameSite=Strict`, 基于 `trusted_proxies` 判定 `Secure`）；改密或调用 `POST /api/auth/revoke-all` 秒级作废全部历史会话；登录接口不回传明文 Token；登出强制 `POST` 防 CSRF | `auth.go`, `config.go`, `handlers_auth.go` |
| **抗爆破与限流** | 单 IP 突发拦截（bcrypt 前置防 CPU 耗尽）+ 15 分钟错误锁定 + 全局登录令牌桶 + 分 IP API 令牌桶；仅信任 `trusted_proxies` 范围内的代理转发头（防 IP 伪造） | `auth.go`, `server.go`, `handlers_auth.go` |
| **路径与软链隔离** | `SafeResolve` 逐段 `os.Lstat` 拒绝软链 + `EvalSymlinks` 复验不逃逸 + 复检 `isPathPermitted`；`serveRegularRawFile` 拒绝目录/非常规文件；目录树扫描跳过所有软链；全文搜索与批量接口均强制 `SafeResolve`；`build-pages` 在 `RemoveAll` 前校验 `validateSafeOutDir` 拦截 `$HOME`/CWD/源仓祖先目录 | `repo.go`, `search.go`, `handlers_repo.go`, `export_pages.go` |
| **分享最小权限与零明文泄漏** | 单篇分享 `/api/share/raw` 通过 `isAllowedSingleDocShareRawTarget` 锁定精确目标（PDF 仅自身、HTML 仅自身及静态资源、MD/文本仅媒体）；专栏分享以 `isWithinSubtree` 与 `subpath == "."` 后置二次复验限域；`shareAggregateLimiter` 防多 IP 爆破提取码，全局分享 TTS 限流防滥用；分享响应强制 `private, no-cache`；访客复制链接剥离 `?pwd=`；日志脱敏 `passcode`/`pwd`；`shares.json` 以 `0600` 落盘 | `share.go`, `handlers_share.go`, `server.go`, `web/js/modules/share-reader.js` |
| **前端 XSS 与 CSP 沙箱** | Markdown 渲染与 Markmap 思维导图节点均经 DOMPurify 3.5 严格白名单清洗（禁用 `id`/`name` + `SANITIZE_NAMED_PROPS`、逐项校验 `srcset` 与多 URL 属性、拦截协议相对 `//` 与 `\\`）；公式与 Mermaid 回填改用 `TreeWalker` 与 DOM 查询，杜绝清洗后正则注水；主 SPA 与静态导出均下发含 `form-action 'self'` 的严格 CSP；`/raw/` 与 `/api/share/raw` 默认 fail-closed `sandbox` CSP + `nosniff`；CF Pages `_headers` 采用全 `/raw/*` 沙箱 + 精确文件覆盖（≤50 条） | `server.go`, `handlers_repo.go`, `handlers_share.go`, `export_pages.go`, `web/js/modules/sanitize.js`, `web/js/modules/markdown.js`, `web/js/modules/mindmap.js` |
| **资源与请求边界** | 全部写接口加 `http.MaxBytesReader` 上限；文档缓存 64MB 真 LRU 硬上限；TTS 强制 `voice` 白名单、20 万字上限、含 `provider/model` 缓存键、`Stdin` 直传防 goroutine 泄漏与 `singleflight` 停机可取消；`listen.go`/`user_state.go` 原子写盘与数量/长度封顶；`Config.Path`/`IgnoreDirs` 不对外 JSON 序列化；`/api/auth/*` 强制 `private, no-store` | `handlers_auth.go`, `handlers_share.go`, `handlers_audio.go`, `config.go`, `repo.go`, `tts.go`, `tts_provider.go`, `listen.go`, `user_state.go` |

---

## 二、回归测试验证

安全与边界回归测试位于 `security_test.go`、`share_test.go`、`hardening_test.go`、`hardening_regression_test.go`、`observability_tts_test.go` 及前端 `tests/frontend/`（含 `hardening_frontend.test.mjs`）：

```bash
# Go 安全与并发竞态全量测试
go test -race -v ./...

# 前端纯模块与 XSS 清洗器测试
node --test tests/frontend/*.test.mjs
```
