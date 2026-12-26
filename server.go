package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"io/fs"
	"log"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed web/*
var embeddedWeb embed.FS

type App struct {
	cfg      *Config
	rm       *RepoManager
	tts      *TTSManager
	lq       *ListenQueueManager
	sm       *ShareManager
	us       *UserStateManager
	am       *AnnotationManager
	sessions *SessionEpochStore
	metrics  *MetricsRegistry
	cfgPath  string
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

const (
	maxAccessLogBytes   = 10 * 1024 * 1024 // 10MB 自动轮转
	maxAccessLogBackups = 3                // 保留最近 3 份归档日志（.1 ~ .3）
)

type rotatingLogWriter struct {
	mu       sync.Mutex
	path     string
	maxBytes int64
	file     *os.File
	size     int64
}

func newRotatingLogWriter(path string, maxBytes int64) (*rotatingLogWriter, error) {
	w := &rotatingLogWriter{path: path, maxBytes: maxBytes}
	if err := w.openOrRotateLocked(); err != nil {
		return nil, err
	}
	return w, nil
}

func (w *rotatingLogWriter) rotateBackupsLocked() {
	for i := maxAccessLogBackups; i >= 2; i-- {
		src := fmt.Sprintf("%s.%d", w.path, i-1)
		dst := fmt.Sprintf("%s.%d", w.path, i)
		_ = os.Rename(src, dst)
	}
	_ = os.Rename(w.path, w.path+".1")
}

func (w *rotatingLogWriter) openOrRotateLocked() error {
	if info, err := os.Stat(w.path); err == nil && info.Size() >= w.maxBytes {
		w.rotateBackupsLocked()
	}
	f, err := os.OpenFile(w.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	var sz int64
	if info, err := f.Stat(); err == nil {
		sz = info.Size()
	}
	w.file = f
	w.size = sz
	return nil
}

func (w *rotatingLogWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return 0, os.ErrClosed
	}
	if w.size+int64(len(p)) > w.maxBytes {
		if curInfo, statErr := os.Stat(w.path); statErr == nil && curInfo.Size() >= w.maxBytes {
			oldFile := w.file
			w.file = nil
			_ = oldFile.Close()
			if err := w.openOrRotateLocked(); err != nil {
				// 打开新日志文件失败时尝试恢复旧文件句柄，防止后续日志永久丢失
				if reopened, rErr := os.OpenFile(w.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600); rErr == nil {
					w.file = reopened
				}
				return 0, err
			}
		} else {
			if statErr == nil {
				w.size = curInfo.Size()
			}
		}
	}
	n, err := w.file.Write(p)
	w.size += int64(n)
	return n, err
}

func (w *rotatingLogWriter) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file != nil {
		err := w.file.Close()
		w.file = nil
		return err
	}
	return nil
}

var indexAssetVersionRe = regexp.MustCompile(`(href|src)="(\/(?:css\/[^"?]+|js\/[^"?]+|icons\/[^"?]+|favicon\.svg|favicon\.ico|manifest\.webmanifest))(?:\?v=[^"]*)?"`)
var indexStylesheetLinkRe = regexp.MustCompile(`(?m)^[ \t]*<link rel="stylesheet" href="(\/css\/[^"?]+)(?:\?v=[^"]*)?">[ \t]*\r?\n?`)
var manifestIconVersionRe = regexp.MustCompile(`"(\/icons\/[^"?]+)(?:\?v=[^"]*)?"`)
var staticESMImportRe = regexp.MustCompile(`(?m)^\s*(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]`)

func collectStaticStartupModules(webFS fs.FS) map[string]bool {
	visited := make(map[string]bool)
	result := make(map[string]bool)
	queue := []string{"js/app.js"}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		if visited[cur] {
			continue
		}
		visited[cur] = true
		data, err := fs.ReadFile(webFS, cur)
		if err != nil {
			continue
		}
		baseDir := filepath.ToSlash(filepath.Dir(cur))
		for _, m := range staticESMImportRe.FindAllSubmatch(data, -1) {
			if len(m) != 2 {
				continue
			}
			rel := string(m[1])
			next := filepath.ToSlash(filepath.Clean(filepath.Join(baseDir, rel)))
			if strings.HasPrefix(next, "js/modules/") && strings.HasSuffix(next, ".js") {
				result["/"+next] = true
			}
			if !visited[next] {
				queue = append(queue, next)
			}
		}
	}
	return result
}

type precompressedAsset struct {
	raw         []byte
	gz          []byte
	contentType string
}

type webAssetBundle struct {
	indexHTML        []byte
	indexHTMLGzip    []byte
	swJS             []byte
	swJSGzip         []byte
	manifestJSON     []byte
	manifestGzip     []byte
	cssBundle        []byte
	cssBundleGzip    []byte
	cssBundlePath    string
	bundledCSSFiles  map[string]bool
	precompressed    map[string]precompressedAsset
	appVersion       string
	hashes           map[string]string
	importMapCSPHash string
}

func gzipBytes(data []byte) []byte {
	if len(data) == 0 {
		return nil
	}
	var buf bytes.Buffer
	gw, err := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	if err != nil {
		gw = gzip.NewWriter(&buf)
	}
	if _, err := gw.Write(data); err != nil {
		_ = gw.Close()
		return nil
	}
	if err := gw.Close(); err != nil {
		return nil
	}
	return buf.Bytes()
}

func writePrecompressed(w http.ResponseWriter, r *http.Request, raw, gz []byte) {
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	if len(gz) > 0 && r.Header.Get("Range") == "" && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") && w.Header().Get("Content-Encoding") == "" {
		if etag := w.Header().Get("ETag"); etag != "" && !strings.HasPrefix(etag, "W/") {
			w.Header().Set("ETag", "W/"+etag)
		}
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Content-Length", strconv.Itoa(len(gz)))
		_, _ = w.Write(gz)
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(raw)))
	_, _ = w.Write(raw)
}

func isLazyVendorAsset(rel string) bool {
	return strings.HasSuffix(rel, "mermaid.min.js") ||
		strings.HasSuffix(rel, "markmap.min.js") ||
		strings.HasSuffix(rel, "katex.min.js") ||
		strings.HasSuffix(rel, "katex.min.css") ||
		strings.HasSuffix(rel, "prism.min.js") ||
		strings.HasSuffix(rel, "panzoom.min.js") ||
		strings.HasSuffix(rel, "markdown-it.min.js") ||
		strings.HasSuffix(rel, "markdown-it-task-lists.min.js") ||
		strings.HasSuffix(rel, "purify.min.js")
}

func collectCoreWebAssets(webFS fs.FS) ([]string, map[string]string) {
	hashes := make(map[string]string)
	var versionFiles []string

	_ = fs.WalkDir(webFS, ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		isCSS := strings.HasPrefix(path, "css/") && strings.HasSuffix(path, ".css")
		isJS := strings.HasPrefix(path, "js/") && strings.HasSuffix(path, ".js")
		isIcon := strings.HasPrefix(path, "icons/") && (strings.HasSuffix(path, ".png") || strings.HasSuffix(path, ".svg"))
		isRootCore := path == "index.html" || path == "sw.js" || path == "manifest.webmanifest" || path == "favicon.svg" || path == "favicon.ico"
		if !isCSS && !isJS && !isIcon && !isRootCore {
			return nil
		}
		data, rErr := fs.ReadFile(webFS, path)
		if rErr != nil {
			return nil
		}
		sum := sha256.Sum256(data)
		hashes["/"+path] = hex.EncodeToString(sum[:4])
		if !isLazyVendorAsset(path) {
			versionFiles = append(versionFiles, path)
		}
		return nil
	})
	sort.Strings(versionFiles)
	return versionFiles, hashes
}

func computeAppBuildVersion(webFS fs.FS) string {
	versionFiles, _ := collectCoreWebAssets(webFS)
	h := sha256.New()
	for _, name := range versionFiles {
		if data, err := fs.ReadFile(webFS, name); err == nil {
			_, _ = h.Write([]byte(name))
			_, _ = h.Write([]byte{0})
			_, _ = h.Write(data)
		}
	}
	// 混入当前可执行文件体积与编译修改时间：无论仅改 Go 后端还是前端重编译，都能被客户端秒级感知，且纯重启不误报
	if exePath, err := os.Executable(); err == nil {
		if info, err := os.Stat(exePath); err == nil {
			_, _ = fmt.Fprintf(h, "|bin:%d:%d", info.Size(), info.ModTime().Unix())
		}
	}
	return hex.EncodeToString(h.Sum(nil)[:6])
}

func buildWebAssetBundle(webFS fs.FS) (*webAssetBundle, error) {
	rawHTML, err := fs.ReadFile(webFS, "index.html")
	if err != nil {
		return nil, err
	}
	versionFiles, hashes := collectCoreWebAssets(webFS)
	appVersion := computeAppBuildVersion(webFS)

	// 构建原生 ES Modules 的版本化 importmap，确保所有子模块享受 ?v= 哈希与 immutable 长期缓存
	imports := make(map[string]string)
	for assetPath, hash := range hashes {
		if strings.HasPrefix(assetPath, "/js/modules/") && strings.HasSuffix(assetPath, ".js") {
			imports[assetPath] = fmt.Sprintf("%s?v=%s", assetPath, hash)
		}
	}

	startupMods := collectStaticStartupModules(webFS)
	var importMapTag string
	var modulePreloadTags string
	var importMapCSPHash string
	if len(imports) > 0 {
		importMapJSON, _ := json.Marshal(map[string]any{"imports": imports})
		sum := sha256.Sum256(importMapJSON)
		importMapCSPHash = "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
		importMapTag = `<script type="importmap">` + string(importMapJSON) + `</script>`
		modPaths := make([]string, 0, len(imports))
		for k := range imports {
			if len(startupMods) == 0 || startupMods[k] {
				modPaths = append(modPaths, k)
			}
		}
		sort.Strings(modPaths)
		var preSb strings.Builder
		for _, k := range modPaths {
			preSb.WriteString(`  <link rel="modulepreload" href="`)
			preSb.WriteString(imports[k])
			preSb.WriteString(`">` + "\n")
		}
		modulePreloadTags = preSb.String()
	}

	// 自动为 manifest.webmanifest 中的所有 /icons/* 注入内容哈希 ?v=，彻底击穿浏览器与 Cloudflare CDN 的旧图标缓存
	var manifestBytes []byte
	if rawManifest, mErr := fs.ReadFile(webFS, "manifest.webmanifest"); mErr == nil {
		manifestBytes = manifestIconVersionRe.ReplaceAllFunc(rawManifest, func(match []byte) []byte {
			sub := manifestIconVersionRe.FindSubmatch(match)
			if len(sub) != 2 {
				return match
			}
			assetPath := string(sub[1])
			if h, ok := hashes[assetPath]; ok {
				return []byte(fmt.Sprintf(`"%s?v=%s"`, assetPath, h))
			}
			return match
		})
		sum := sha256.Sum256(manifestBytes)
		hashes["/manifest.webmanifest"] = hex.EncodeToString(sum[:4])
	}

	// 启动期按 index.html 原始层叠序合并所有首屏 CSS 为单文件 /css/bundle.css（保持 line 1 @layer 声明）
	cssBundlePath := "/css/bundle.css"
	bundledCSSFiles := make(map[string]bool)
	var cssBuilder strings.Builder
	cssMatches := indexStylesheetLinkRe.FindAllSubmatch(rawHTML, -1)
	for _, m := range cssMatches {
		if len(m) != 2 {
			continue
		}
		cssURLPath := string(m[1])
		rel := strings.TrimPrefix(cssURLPath, "/")
		if isLazyVendorAsset(rel) {
			continue
		}
		data, rErr := fs.ReadFile(webFS, rel)
		if rErr != nil {
			continue
		}
		if cssBuilder.Len() > 0 {
			cssBuilder.WriteString("\n/* ")
			cssBuilder.WriteString(cssURLPath)
			cssBuilder.WriteString(" */\n")
		}
		cssBuilder.Write(data)
		bundledCSSFiles[rel] = true
	}
	var cssBundleBytes []byte
	if cssBuilder.Len() > 0 {
		cssBundleBytes = []byte(cssBuilder.String())
		sum := sha256.Sum256(cssBundleBytes)
		hashes[cssBundlePath] = hex.EncodeToString(sum[:4])
	}

	out := rawHTML
	if len(cssBundleBytes) > 0 {
		replacedFirstCSS := false
		bundleTag := fmt.Sprintf(`  <link rel="stylesheet" href="%s?v=%s">`+"\n", cssBundlePath, hashes[cssBundlePath]) + modulePreloadTags
		out = indexStylesheetLinkRe.ReplaceAllFunc(out, func(match []byte) []byte {
			sub := indexStylesheetLinkRe.FindSubmatch(match)
			if len(sub) != 2 {
				return match
			}
			rel := strings.TrimPrefix(string(sub[1]), "/")
			if !bundledCSSFiles[rel] {
				return match
			}
			if !replacedFirstCSS {
				replacedFirstCSS = true
				return []byte(bundleTag)
			}
			return nil
		})
	}

	out = indexAssetVersionRe.ReplaceAllFunc(out, func(match []byte) []byte {
		sub := indexAssetVersionRe.FindSubmatch(match)
		if len(sub) != 3 {
			return match
		}
		attr := string(sub[1])
		assetPath := string(sub[2])
		if h, ok := hashes[assetPath]; ok {
			return []byte(fmt.Sprintf(`%s="%s?v=%s"`, attr, assetPath, h))
		}
		return match
	})

	lazyAssetHashes := make(map[string]string)
	for assetPath, hash := range hashes {
		if isLazyVendorAsset(strings.TrimPrefix(assetPath, "/")) || strings.HasPrefix(assetPath, "/icons/") || assetPath == "/js/i18n-en.js" || assetPath == "/js/i18n-en-extra.js" {
			lazyAssetHashes[assetPath] = hash
		}
	}
	lazyHashesJSON, _ := json.Marshal(lazyAssetHashes)

	htmlStr := strings.ReplaceAll(string(out), "__DOCLENS_VERSION__", appVersion)
	htmlStr = strings.ReplaceAll(htmlStr, "__DOCLENS_ASSET_HASHES__", html.EscapeString(string(lazyHashesJSON)))
	htmlStr = strings.ReplaceAll(htmlStr, "<!--__DOCLENS_IMPORTMAP__-->", importMapTag)

	// 构建精简 Service Worker 预缓存清单：
	// - 已合并 CSS 只缓存 bundle.css
	// - 跳过按需懒加载的英文词典 (i18n-en*.js) 与非首屏动态导入模块，避免手机端更新时突发数十条冗余请求
	icon192 := "/icons/icon-192.png"
	if h, ok := hashes[icon192]; ok {
		icon192 = fmt.Sprintf("%s?v=%s", icon192, h)
	}
	manifestEntry := "/manifest.webmanifest"
	if h, ok := hashes[manifestEntry]; ok {
		manifestEntry = fmt.Sprintf("%s?v=%s", manifestEntry, h)
	}
	precacheList := []string{"/", manifestEntry, icon192}
	if len(cssBundleBytes) > 0 {
		precacheList = append(precacheList, fmt.Sprintf("%s?v=%s", cssBundlePath, hashes[cssBundlePath]))
	}
	for _, rel := range versionFiles {
		if rel == "index.html" || rel == "sw.js" || rel == "manifest.webmanifest" || rel == "favicon.svg" || rel == "favicon.ico" || strings.HasPrefix(rel, "icons/") {
			continue
		}
		if rel == "js/i18n-en.js" || rel == "js/i18n-en-extra.js" {
			continue
		}
		if bundledCSSFiles[rel] {
			continue
		}
		assetPath := "/" + rel
		if strings.HasPrefix(assetPath, "/js/modules/") && len(startupMods) > 0 && !startupMods[assetPath] {
			continue
		}
		if h, ok := hashes[assetPath]; ok {
			precacheList = append(precacheList, fmt.Sprintf("%s?v=%s", assetPath, h))
		} else {
			precacheList = append(precacheList, assetPath)
		}
	}
	precacheJSON, _ := json.Marshal(precacheList)

	// 启动期预压缩全部嵌入式 JS/CSS/SVG（≤ 256KB），免去手机首屏请求时的动态 gzip CPU 损耗并提升压缩率
	precompressed := make(map[string]precompressedAsset)
	for assetPath := range hashes {
		rel := strings.TrimPrefix(assetPath, "/")
		if rel == "index.html" || rel == "sw.js" || rel == "manifest.webmanifest" || assetPath == cssBundlePath {
			continue
		}
		var ct string
		switch {
		case strings.HasSuffix(rel, ".js"):
			ct = "application/javascript; charset=utf-8"
		case strings.HasSuffix(rel, ".css"):
			ct = "text/css; charset=utf-8"
		case strings.HasSuffix(rel, ".svg"):
			ct = "image/svg+xml"
		default:
			continue
		}
		raw, rErr := fs.ReadFile(webFS, rel)
		if rErr != nil || len(raw) == 0 || len(raw) > 256*1024 {
			continue
		}
		precompressed[assetPath] = precompressedAsset{
			raw:         raw,
			gz:          gzipBytes(raw),
			contentType: ct,
		}
	}

	var swBytes []byte
	if rawSW, swErr := fs.ReadFile(webFS, "sw.js"); swErr == nil {
		swStr := strings.ReplaceAll(string(rawSW), "__DOCLENS_VERSION__", appVersion)
		swStr = strings.ReplaceAll(swStr, "/*__DOCLENS_PRECACHE_SHELL__*/", string(precacheJSON))
		swBytes = []byte(swStr)
	}

	indexBytes := []byte(htmlStr)
	return &webAssetBundle{
		indexHTML:        indexBytes,
		indexHTMLGzip:    gzipBytes(indexBytes),
		swJS:             swBytes,
		swJSGzip:         gzipBytes(swBytes),
		manifestJSON:     manifestBytes,
		manifestGzip:     gzipBytes(manifestBytes),
		cssBundle:        cssBundleBytes,
		cssBundleGzip:    gzipBytes(cssBundleBytes),
		cssBundlePath:    cssBundlePath,
		bundledCSSFiles:  bundledCSSFiles,
		precompressed:    precompressed,
		appVersion:       appVersion,
		hashes:           hashes,
		importMapCSPHash: importMapCSPHash,
	}, nil
}

func buildVersionedIndexHTML(webFS fs.FS) ([]byte, string, error) {
	bundle, err := buildWebAssetBundle(webFS)
	if err != nil {
		return nil, "", err
	}
	return bundle.indexHTML, bundle.appVersion, nil
}

func buildVersionedServiceWorker(webFS fs.FS, appVersion string) ([]byte, error) {
	bundle, err := buildWebAssetBundle(webFS)
	if err != nil {
		return nil, err
	}
	if appVersion != "" && appVersion != bundle.appVersion {
		return []byte(strings.ReplaceAll(string(bundle.swJS), bundle.appVersion, appVersion)), nil
	}
	return bundle.swJS, nil
}

func (a *App) routes() http.Handler {
	mux := http.NewServeMux()

	// 0. 存活探针、就绪探针与监控指标端点
	mux.HandleFunc("/healthz", a.handleHealthz)
	mux.HandleFunc("/readyz", a.handleReadyz)
	mux.HandleFunc("/api/metrics", a.handleMetrics)

	// 1. 认证相关 API
	mux.HandleFunc("/api/auth/login", a.handleLogin)
	mux.HandleFunc("/api/auth/logout", a.handleLogout)
	mux.HandleFunc("/api/auth/revoke-all", a.requireAuth(a.handleRevokeAllSessions))
	mux.HandleFunc("/api/auth/me", a.handleAuthMe)

	// 2. 仓库与文件树 API (需要认证)
	mux.HandleFunc("/api/repos", a.requireAuth(a.handleRepos))
	mux.HandleFunc("/api/tree", a.requireAuth(a.handleTree))
	mux.HandleFunc("/api/recent", a.requireAuth(a.handleRecent))
	mux.HandleFunc("/api/content", a.requireAuth(a.handleContent))
	mux.HandleFunc("/api/content/batch", a.requireAuth(a.handleContentBatch))
	mux.HandleFunc("/api/search", a.requireAuth(a.handleSearch))

	// 3. 语音朗读 TTS API (需要认证)
	mux.HandleFunc("/api/audio/voices", a.requireAuth(a.handleAudioVoices))
	mux.HandleFunc("/api/audio/generate", a.requireAuth(a.handleAudioGenerate))
	mux.HandleFunc("/api/audio", a.requireAuth(a.handleAudio))
	mux.HandleFunc("/api/audio.mp3", a.requireAuth(a.handleAudio))
	mux.HandleFunc("/api/listen-queue", a.requireAuth(a.handleListenQueue))
	mux.HandleFunc("/api/listen-progress", a.requireAuth(a.handleListenProgress))
	mux.HandleFunc("/api/user-state", a.requireAuth(a.handleUserState))
	mux.HandleFunc("/api/annotations", a.requireAuth(a.handleAnnotations))
	mux.HandleFunc("/api/annotations/", a.requireAuth(a.handleAnnotationSubpath))

	// 3.6 单篇文档与专栏只读分享 API (管理需认证，访客读取免认证)
	mux.HandleFunc("/api/shares", a.requireAuth(a.handleShares))
	mux.HandleFunc("/api/shares/", a.requireAuth(a.handleShareItem))
	mux.HandleFunc("/api/share/content", a.handleShareContent)
	mux.HandleFunc("/api/share/audio.mp3", a.handleShareAudio)
	mux.HandleFunc("/api/share/raw", a.handleShareRaw)

	// 3.7 通用纯文档渲染壳（独立于 web/*，无宿主耦合，需认证或本机回环 Token）
	mux.HandleFunc("/api/render.html", a.requireAuth(a.handleRenderShellHTML))

	// 4. 原始文件直读 (供 HTML 沙箱 Iframe 读取，需要认证)
	mux.HandleFunc("/raw/", a.requireAuth(a.handleRaw))

	// 5. 静态资源与前端 SPA 路由
	webFS, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		log.Fatalf("Failed to extract embedded web assets: %v", err)
	}
	bundle, err := buildWebAssetBundle(webFS)
	if err != nil {
		log.Fatalf("Failed to load embedded index.html: %v", err)
	}
	_ = mime.AddExtensionType(".svg", "image/svg+xml")
	_ = mime.AddExtensionType(".ico", "image/x-icon")
	_ = mime.AddExtensionType(".woff2", "font/woff2")
	_ = mime.AddExtensionType(".woff", "font/woff")
	_ = mime.AddExtensionType(".webmanifest", "application/manifest+json; charset=utf-8")
	fileServer := http.FileServer(http.FS(webFS))

	indexETag := fmt.Sprintf(`"idx_%s"`, bundle.appVersion)
	spaCSP := buildSPACSPHeader(bundle.importMapCSPHash, false)

	// 5.1 PWA 服务端版本指纹探针（供前端切回前台时秒级感知服务端更新）
	mux.HandleFunc("/api/version", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.Header().Set("CDN-Cache-Control", "no-store")
		w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store, no-cache, max-age=0, must-revalidate")
		writeJSON(w, http.StatusOK, map[string]string{
			"version": bundle.appVersion,
		})
	})

	// 5.1.1 未匹配 API 统一返回 JSON 404（防止回退到 SPA index.html）
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeJSONError(w, http.StatusNotFound, "api endpoint not found")
	})

	// 5.1.2 私有知识库 robots.txt：拒绝搜索引擎爬虫抓穿 SPA 壳与字体资源
	mux.HandleFunc("/robots.txt", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=86400")
		if r.Method == http.MethodHead {
			w.WriteHeader(http.StatusOK)
			return
		}
		_, _ = w.Write([]byte("User-agent: *\nDisallow: /\n"))
	})

	// 5.2 Service Worker 根路径分发（动态注入版本指纹 + 强制禁止浏览器与 CDN 缓存）
	mux.HandleFunc("/sw.js", func(w http.ResponseWriter, r *http.Request) {
		if len(bundle.swJS) == 0 {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		w.Header().Set("Service-Worker-Allowed", "/")
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		w.Header().Set("CDN-Cache-Control", "no-store")
		w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store, no-cache, max-age=0, must-revalidate")
		writePrecompressed(w, r, bundle.swJS, bundle.swJSGzip)
	})

	if len(bundle.cssBundle) > 0 {
		cssHash := bundle.hashes[bundle.cssBundlePath]
		cssETag := fmt.Sprintf(`"a_%s"`, cssHash)
		mux.HandleFunc(bundle.cssBundlePath, func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
				return
			}
			w.Header().Set("Content-Type", "text/css; charset=utf-8")
			w.Header().Set("ETag", cssETag)
			if reqVer := r.URL.Query().Get("v"); reqVer != "" && reqVer == cssHash {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else {
				w.Header().Set("Cache-Control", "no-cache, must-revalidate")
			}
			if etagMatches(r.Header.Get("If-None-Match"), cssETag) {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			writePrecompressed(w, r, bundle.cssBundle, bundle.cssBundleGzip)
		})
	}

	mux.HandleFunc("/manifest.webmanifest", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache, must-revalidate")
		w.Header().Set("CDN-Cache-Control", "no-store")
		w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store, no-cache, max-age=0, must-revalidate")
		if h, ok := bundle.hashes["/manifest.webmanifest"]; ok {
			etag := fmt.Sprintf(`"a_%s"`, h)
			w.Header().Set("ETag", etag)
			if etagMatches(r.Header.Get("If-None-Match"), etag) {
				w.WriteHeader(http.StatusNotModified)
				return
			}
		}
		writePrecompressed(w, r, bundle.manifestJSON, bundle.manifestGzip)
	})

	serveStaticAsset := func(w http.ResponseWriter, r *http.Request, path string) {
		rel := strings.TrimPrefix(path, "/")
		if rel == "" {
			http.NotFound(w, r)
			return
		}
		info, sErr := fs.Stat(webFS, rel)
		if sErr != nil || info.IsDir() {
			http.NotFound(w, r)
			return
		}

		hash, hasHash := bundle.hashes[path]
		reqVer := r.URL.Query().Get("v")
		if hasHash {
			etag := fmt.Sprintf(`"a_%s"`, hash)
			w.Header().Set("ETag", etag)
			if etagMatches(r.Header.Get("If-None-Match"), etag) {
				if reqVer != "" && reqVer == hash {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				} else {
					w.Header().Set("Cache-Control", "no-cache, must-revalidate")
				}
				w.WriteHeader(http.StatusNotModified)
				return
			}
		}

		if strings.HasSuffix(path, ".woff2") || strings.HasSuffix(path, ".woff") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else if hasHash && reqVer != "" && reqVer == hash {
			// 内容哈希精确匹配：安全下发 1 年不可变缓存，升级任何核心模块或懒加载库即刻自动换新版本
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else if strings.HasSuffix(path, ".webmanifest") {
			w.Header().Set("Cache-Control", "no-cache, must-revalidate")
		} else if strings.HasPrefix(path, "/js/") || strings.HasPrefix(path, "/css/") || strings.HasPrefix(path, "/icons/") {
			w.Header().Set("Cache-Control", "no-cache, must-revalidate")
		} else if r.URL.RawQuery != "" {
			w.Header().Set("Cache-Control", "public, max-age=604800")
		} else {
			w.Header().Set("Cache-Control", "public, max-age=3600, must-revalidate")
		}
		if asset, ok := bundle.precompressed[path]; ok {
			w.Header().Set("Content-Type", asset.contentType)
			writePrecompressed(w, r, asset.raw, asset.gz)
			return
		}
		fileServer.ServeHTTP(w, r)
	}

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path

		// 明确的静态资源
		if strings.HasPrefix(path, "/js/") || strings.HasPrefix(path, "/css/") || strings.HasPrefix(path, "/fonts/") || strings.HasPrefix(path, "/icons/") || strings.HasPrefix(path, "/assets/") || strings.HasSuffix(path, ".ico") || strings.HasSuffix(path, ".svg") || strings.HasSuffix(path, ".png") || strings.HasSuffix(path, ".woff2") || strings.HasSuffix(path, ".woff") || strings.HasSuffix(path, ".webmanifest") {
			serveStaticAsset(w, r, path)
			return
		}

		// 检查静态文件是否存在
		cleanPath := strings.TrimPrefix(path, "/")
		if cleanPath != "" && cleanPath != "index.html" {
			if f, err := webFS.Open(cleanPath); err == nil {
				f.Close()
				serveStaticAsset(w, r, path)
				return
			}
		}

		// 其余所有 SPA 路由返回带自动版本哈希与严格 CSP 的 index.html（支持 ETag 304 协商）
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", spaCSP)
		w.Header().Set("ETag", indexETag)
		w.Header().Set("Cache-Control", "no-cache, must-revalidate")
		w.Header().Set("CDN-Cache-Control", "no-store")
		w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store, no-cache, max-age=0, must-revalidate")
		if etagMatches(r.Header.Get("If-None-Match"), indexETag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		writePrecompressed(w, r, bundle.indexHTML, bundle.indexHTMLGzip)
	})

	return a.loggerMiddleware(a.gzipMiddleware(a.corsAndSecurityMiddleware(a.apiRateLimitMiddleware(mux))))
}

type statusLoggingResponseWriter struct {
	http.ResponseWriter
	statusCode  int
	wroteHeader bool
}

func (s *statusLoggingResponseWriter) WriteHeader(code int) {
	if s.wroteHeader {
		return
	}
	s.wroteHeader = true
	s.statusCode = code
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusLoggingResponseWriter) Write(b []byte) (int, error) {
	if !s.wroteHeader {
		s.wroteHeader = true
		if s.statusCode == 0 {
			s.statusCode = http.StatusOK
		}
	}
	return s.ResponseWriter.Write(b)
}

func (s *statusLoggingResponseWriter) Unwrap() http.ResponseWriter {
	return s.ResponseWriter
}

func redactSensitiveURI(u *url.URL) string {
	if u == nil {
		return ""
	}
	if u.RawQuery == "" {
		return u.EscapedPath()
	}
	q := u.Query()
	changed := false
	for _, key := range []string{"passcode", "pwd", "token", "password"} {
		if q.Has(key) {
			q.Set(key, "***")
			changed = true
		}
	}
	if !changed {
		return u.RequestURI()
	}
	return u.EscapedPath() + "?" + q.Encode()
}

func (a *App) loggerMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		reqID := resolveRequestID(r)
		w.Header().Set("X-Request-ID", reqID)
		sw := &statusLoggingResponseWriter{ResponseWriter: w, statusCode: http.StatusOK}
		next.ServeHTTP(sw, r)
		duration := time.Since(start)
		if a.metrics != nil {
			a.metrics.RecordHTTP(r.Method, r.URL.Path, sw.statusCode, duration)
		}
		attrs := []any{
			"status", sw.statusCode,
			"method", r.Method,
			"uri", redactSensitiveURI(r.URL),
			"ip", GetClientIP(r),
			"duration_ms", float64(duration.Microseconds()) / 1000.0,
			"request_id", reqID,
		}
		if r.URL.Path == "/healthz" || r.URL.Path == "/readyz" {
			slog.Debug("http_probe", attrs...)
			return
		}
		slog.Info("http_request", attrs...)
	})
}

var gzipWriterPool = sync.Pool{
	New: func() any {
		return gzip.NewWriter(io.Discard)
	},
}

type gzipResponseWriter struct {
	http.ResponseWriter
	gz          *gzip.Writer
	wroteHeader bool
	compressed  bool
	statusCode  int
}

func (w *gzipResponseWriter) WriteHeader(code int) {
	if w.wroteHeader {
		return
	}
	w.statusCode = code
	// 延迟真正写出响应头到首次 Write 或 Close，避免空响应体（如 405/204/206/304）误带 Content-Encoding: gzip
	if code == http.StatusNotModified || code == http.StatusNoContent || code == http.StatusPartialContent {
		w.wroteHeader = true
		w.Header().Del("Content-Encoding")
		w.ResponseWriter.WriteHeader(code)
	}
}

func (w *gzipResponseWriter) Write(b []byte) (int, error) {
	if w.statusCode == http.StatusNotModified || w.statusCode == http.StatusNoContent {
		return 0, nil
	}
	if !w.wroteHeader {
		w.wroteHeader = true
		if w.statusCode == 0 {
			w.statusCode = http.StatusOK
		}
		if len(b) > 0 && w.statusCode != http.StatusPartialContent && w.Header().Get("Content-Encoding") == "" {
			w.Header().Del("Content-Length")
			if etag := w.Header().Get("ETag"); etag != "" && !strings.HasPrefix(etag, "W/") {
				w.Header().Set("ETag", "W/"+etag)
			}
			w.Header().Set("Content-Encoding", "gzip")
			w.compressed = true
			gz := gzipWriterPool.Get().(*gzip.Writer)
			gz.Reset(w.ResponseWriter)
			w.gz = gz
		}
		w.ResponseWriter.WriteHeader(w.statusCode)
	}
	if w.compressed && w.gz != nil {
		return w.gz.Write(b)
	}
	return w.ResponseWriter.Write(b)
}

func (w *gzipResponseWriter) Flush() {
	if w.gz != nil {
		_ = w.gz.Flush()
	}
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *gzipResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func (w *gzipResponseWriter) Close() error {
	if !w.wroteHeader && w.statusCode != 0 {
		w.wroteHeader = true
		w.Header().Del("Content-Encoding")
		w.ResponseWriter.WriteHeader(w.statusCode)
	}
	if w.gz != nil {
		err := w.gz.Close()
		w.gz.Reset(io.Discard)
		gzipWriterPool.Put(w.gz)
		w.gz = nil
		return err
	}
	return nil
}

func (a *App) gzipMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 音频流、/raw/ 直读与大媒体文件跳过 gzip，避免 Range 协商冲突与无谓压缩开销
		if strings.HasPrefix(r.URL.Path, "/api/audio") || strings.HasPrefix(r.URL.Path, "/api/share/raw") || strings.HasPrefix(r.URL.Path, "/raw/") || r.URL.Path == "/api/share/audio.mp3" {
			next.ServeHTTP(w, r)
			return
		}
		ext := strings.ToLower(filepath.Ext(r.URL.Path))
		if ext == ".woff2" || ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".gif" || ext == ".ico" || ext == ".webp" || ext == ".mp3" || ext == ".wav" {
			next.ServeHTTP(w, r)
			return
		}

		// 凡支持内容协商的端点必须始终附带 Vary: Accept-Encoding，防止 CDN 混淆压缩与明文缓存
		w.Header().Add("Vary", "Accept-Encoding")
		if r.Method == http.MethodHead || r.Header.Get("Range") != "" || !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			next.ServeHTTP(w, r)
			return
		}
		gzw := &gzipResponseWriter{ResponseWriter: w}
		defer gzw.Close()
		next.ServeHTTP(gzw, r)
	})
}

func (a *App) apiRateLimitMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != "/api/metrics" {
			ip := GetClientIP(r)
			// 按端点开销分级限流：高开销搜索/写接口严格控制，普通阅读/附件加载放宽防误伤多图与批量离线缓存
			rate, burst := 6.0, 80.0
			bucketKey := ip + ":read"
			if r.URL.Path == "/api/search" || r.Method != http.MethodGet {
				rate, burst = 2.0, 40.0
				bucketKey = ip + ":write"
			}
			if !globalAPILimiter.Allow(bucketKey, rate, burst) {
				w.Header().Set("Retry-After", "5")
				writeJSONError(w, http.StatusTooManyRequests, "too many requests, please slow down")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *App) corsAndSecurityMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		next.ServeHTTP(w, r)
	})
}
