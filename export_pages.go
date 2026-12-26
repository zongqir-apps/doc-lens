package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"html"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

const (
	cfPagesMaxFileBytes   = 25 * 1024 * 1024 // Cloudflare Pages 单文件硬上限 25MB
	staticMaxOGPages      = 2000             // 避免触及 CF Pages 20,000 总文件上限
	staticMaxSearchChars  = 24000            // 单篇搜索索引正文截断上限
	staticMaxSummaryRunes = 160
)

func buildSPACSPHeader(importMapCSPHash string, allowBlobFrames bool) string {
	scriptSrc := "'self'"
	if importMapCSPHash != "" {
		scriptSrc += " " + importMapCSPHash
	}
	frameSrc := "'self'"
	if allowBlobFrames {
		frameSrc = "'self' blob:"
	}
	return fmt.Sprintf(
		"default-src 'self'; script-src %s; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-src %s; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
		scriptSrc,
		frameSrc,
	)
}

type BuildPagesOptions struct {
	Dir           string
	ConfigPath    string
	OutDir        string
	Title         string
	Subtitle      string
	TitleEn       string
	SubtitleEn    string
	RoutePrefix   string
	DefaultDoc    string
	SiteURL       string
	NoLocalFolder bool
	NoOGPages     bool
}

type BuildPagesReport struct {
	OutDir        string   `json:"out_dir"`
	AppVersion    string   `json:"app_version"`
	Repos         int      `json:"repos"`
	Docs          int      `json:"docs"`
	RawFiles      int      `json:"raw_files"`
	OGPages       int      `json:"og_pages"`
	SkippedLarge  int      `json:"skipped_large"`
	Warnings      []string `json:"warnings,omitempty"`
	SingleBook    bool     `json:"single_book"`
	Locales       []string `json:"locales,omitempty"`
	SiteTitle     string   `json:"site_title"`
	DefaultRepoID string   `json:"default_repo"`
}

type staticPublicRepo struct {
	ID          string `json:"ID"`
	Name        string `json:"Name"`
	RoutePrefix string `json:"RoutePrefix"`
	Description string `json:"Description"`
}

type staticLocaleInfo struct {
	RepoID      string `json:"repo_id"`
	RoutePrefix string `json:"route_prefix"`
	Title       string `json:"title"`
	Subtitle    string `json:"subtitle,omitempty"`
}

type staticManifest struct {
	Mode          string                      `json:"mode"`
	Version       string                      `json:"version"`
	SiteTitle     string                      `json:"site_title"`
	SiteSubtitle  string                      `json:"site_subtitle,omitempty"`
	SingleBook    bool                        `json:"single_book"`
	DefaultRepo   string                      `json:"default_repo"`
	DefaultDoc    string                      `json:"default_doc,omitempty"`
	DefaultLocale string                      `json:"default_locale,omitempty"`
	Locales       map[string]staticLocaleInfo `json:"locales,omitempty"`
	GeneratedAt   string                      `json:"generated_at"`
	Capabilities  staticCapabilities          `json:"capabilities"`
	Stats         staticStats                 `json:"stats"`
}

type staticCapabilities struct {
	Auth            bool `json:"auth"`
	Share           bool `json:"share"`
	TTS             bool `json:"tts"`
	ServerUserState bool `json:"server_user_state"`
	LocalFolder     bool `json:"local_folder"`
}

type staticStats struct {
	Repos    int `json:"repos"`
	Docs     int `json:"docs"`
	RawFiles int `json:"raw_files"`
	OGPages  int `json:"og_pages"`
}

type staticSearchEntry struct {
	RepoID    string `json:"repo_id"`
	RepoName  string `json:"repo_name"`
	Path      string `json:"path"`
	FullRoute string `json:"full_route"`
	Title     string `json:"title"`
	Summary   string `json:"summary,omitempty"`
	Ext       string `json:"ext"`
	ModTime   int64  `json:"mod_time"`
	Text      string `json:"text,omitempty"`
}

var (
	htmlTitleTagRe = regexp.MustCompile(`(?is)<title>.*?</title>`)
	htmlLangAttrRe = regexp.MustCompile(`(?i)<html\s+lang="[^"]*"`)
	mdNoiseRe      = regexp.MustCompile("(?m)(^```[\\s\\S]*?^```|^#{1,6}\\s+|\\!\\[[^\\]]*\\]\\([^)]*\\)|[*_~>|]+)")
	mdInlineLinkRe = regexp.MustCompile(`\[([^\]]+)\]\([^)]*\)`)
	mdInlineCodeRe = regexp.MustCompile("`([^`]+)`")
)

func runBuildPagesCLI(args []string) error {
	fsFlags := flag.NewFlagSet("build-pages", flag.ContinueOnError)
	var opts BuildPagesOptions
	fsFlags.StringVar(&opts.Dir, "dir", "", "source directory to publish as a zero-backend static book")
	fsFlags.StringVar(&opts.ConfigPath, "config", "", "optional config.yaml for multi-repository static export")
	fsFlags.StringVar(&opts.OutDir, "out", "dist-pages", "output directory for Cloudflare Pages static bundle")
	fsFlags.StringVar(&opts.Title, "title", "", "book or site title (defaults to directory name in single-book mode)")
	fsFlags.StringVar(&opts.Subtitle, "subtitle", "", "book or site subtitle for SEO/OG metadata")
	fsFlags.StringVar(&opts.TitleEn, "title-en", "", "optional English title when exporting a multi-locale book (zh-CN/ + en-US/)")
	fsFlags.StringVar(&opts.SubtitleEn, "subtitle-en", "", "optional English subtitle when exporting a multi-locale book")
	fsFlags.StringVar(&opts.RoutePrefix, "route-prefix", "/book", "URL route prefix in single-book --dir mode")
	fsFlags.StringVar(&opts.DefaultDoc, "default-doc", "", "optional default document route to open on /")
	fsFlags.StringVar(&opts.SiteURL, "site-url", "", "optional canonical public URL (e.g. https://book.example.com) for sitemap.xml & og:url")
	fsFlags.BoolVar(&opts.NoLocalFolder, "no-local-folder", false, "hide the browser local-folder reader button in static output")
	fsFlags.BoolVar(&opts.NoOGPages, "no-og-pages", false, "skip generating per-chapter clean-URL OG/SEO HTML shells")

	if err := fsFlags.Parse(args); err != nil {
		return err
	}
	if opts.Dir == "" && opts.ConfigPath == "" {
		return errors.New("either --dir <book-folder> or --config <config.yaml> must be specified")
	}

	report, err := BuildStaticPages(opts)
	if err != nil {
		return err
	}

	fmt.Printf(
		"DocLens static bundle built -> %s\n  title: %s | mode: %s | version: %s\n  repos: %d | docs: %d | raw assets: %d | OG pages: %d\n",
		report.OutDir,
		report.SiteTitle,
		map[bool]string{true: "single-book", false: "multi-repo"}[report.SingleBook],
		report.AppVersion,
		report.Repos,
		report.Docs,
		report.RawFiles,
		report.OGPages,
	)
	for _, w := range report.Warnings {
		fmt.Fprintf(os.Stderr, "  [warn] %s\n", w)
	}
	fmt.Printf("Deploy directly to Cloudflare Pages:\n  npx wrangler pages deploy %s --project-name doclens\n", report.OutDir)
	return nil
}

func resolvePathForSafety(p string) string {
	abs, err := filepath.Abs(p)
	if err != nil {
		abs = filepath.Clean(p)
	}
	if realP, err := filepath.EvalSymlinks(abs); err == nil {
		return filepath.Clean(realP)
	}
	parent := filepath.Dir(abs)
	if parent != abs {
		if realParent, err := filepath.EvalSymlinks(parent); err == nil {
			return filepath.Clean(filepath.Join(realParent, filepath.Base(abs)))
		}
	}
	return filepath.Clean(abs)
}

func isSameOrAncestorPath(ancestor, target string) bool {
	rel, err := filepath.Rel(ancestor, target)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

func validateSafeOutDir(outDir string, protectedRoots ...string) (string, error) {
	trimmed := strings.TrimSpace(outDir)
	if trimmed == "" || trimmed == "." || trimmed == "/" {
		return "", fmt.Errorf("unsafe output directory: %q", outDir)
	}
	absOut, err := filepath.Abs(trimmed)
	if err != nil {
		return "", err
	}
	cleanOut := filepath.Clean(absOut)
	if cleanOut == "/" || cleanOut == filepath.VolumeName(cleanOut)+string(os.PathSeparator) {
		return "", fmt.Errorf("refusing to write to filesystem root: %q", cleanOut)
	}
	resolvedOut := resolvePathForSafety(cleanOut)
	if home, hErr := os.UserHomeDir(); hErr == nil && strings.TrimSpace(home) != "" {
		resolvedHome := resolvePathForSafety(home)
		if resolvedOut == resolvedHome || isSameOrAncestorPath(resolvedOut, resolvedHome) {
			return "", fmt.Errorf("refusing to wipe user home directory or its ancestor: %q", cleanOut)
		}
	}
	if cwd, cErr := os.Getwd(); cErr == nil && strings.TrimSpace(cwd) != "" {
		resolvedCWD := resolvePathForSafety(cwd)
		if resolvedOut == resolvedCWD || isSameOrAncestorPath(resolvedOut, resolvedCWD) {
			return "", fmt.Errorf("refusing to wipe current working directory or its ancestor: %q", cleanOut)
		}
	}
	for _, root := range protectedRoots {
		if strings.TrimSpace(root) == "" {
			continue
		}
		resolvedRoot := resolvePathForSafety(root)
		if isSameOrAncestorPath(resolvedOut, resolvedRoot) {
			return "", fmt.Errorf("refusing to wipe source directory or its ancestor: %q (contains %q)", cleanOut, root)
		}
	}
	return cleanOut, nil
}

func normalizeStaticRoutePrefix(raw string) string {
	clean := strings.Trim(strings.TrimSpace(raw), "/")
	if clean == "" {
		return "/book"
	}
	return "/" + clean
}

func BuildStaticPages(opts BuildPagesOptions) (*BuildPagesReport, error) {
	absOut, err := validateSafeOutDir(opts.OutDir)
	if err != nil {
		return nil, err
	}

	var repos []RepoConfig
	var localesMap map[string]staticLocaleInfo
	var defaultLocale string
	var localeKeys []string
	singleBook := false
	siteTitle := strings.TrimSpace(opts.Title)
	siteSubtitle := strings.TrimSpace(opts.Subtitle)

	if opts.Dir != "" {
		absDir, dErr := filepath.Abs(opts.Dir)
		if dErr != nil {
			return nil, fmt.Errorf("invalid --dir: %w", dErr)
		}
		info, sErr := os.Stat(absDir)
		if sErr != nil || !info.IsDir() {
			return nil, fmt.Errorf("--dir %q is not an accessible directory", opts.Dir)
		}
		if siteTitle == "" {
			siteTitle = filepath.Base(absDir)
		}

		// 自动探测多语种展示柜目录结构（同时存在 zh-CN/ 与 en-US/）
		if detectedRepos, detectedLocales, detectedOrder := detectMultiLocaleBook(absDir, absOut, opts, siteTitle, siteSubtitle); len(detectedRepos) >= 2 {
			repos = detectedRepos
			localesMap = detectedLocales
			localeKeys = detectedOrder
			defaultLocale = detectedOrder[0]
			if zhMeta, ok := detectedLocales["zh-CN"]; ok && zhMeta.Title != "" {
				siteTitle = zhMeta.Title
				if siteSubtitle == "" {
					siteSubtitle = zhMeta.Subtitle
				}
			}
			singleBook = true
		} else {
			prefix := normalizeStaticRoutePrefix(opts.RoutePrefix)
			ignoreDirs := []string{}
			if relOut, rErr := filepath.Rel(absDir, absOut); rErr == nil && relOut != "" && !strings.HasPrefix(relOut, "..") {
				ignoreDirs = append(ignoreDirs, filepath.ToSlash(relOut))
			}
			repos = []RepoConfig{
				{
					ID:          "book",
					Name:        siteTitle,
					Path:        absDir,
					RoutePrefix: prefix,
					Description: siteSubtitle,
					IgnoreDirs:  ignoreDirs,
				},
			}
			singleBook = true
		}
	} else {
		cfg, cErr := LoadConfig(opts.ConfigPath)
		if cErr != nil {
			return nil, fmt.Errorf("failed to load config %q: %w", opts.ConfigPath, cErr)
		}
		for _, r := range cfg.Repositories {
			absRepo, _ := filepath.Abs(r.Path)
			if relOut, rErr := filepath.Rel(absRepo, absOut); rErr == nil && relOut != "" && !strings.HasPrefix(relOut, "..") {
				r.IgnoreDirs = append(r.IgnoreDirs, filepath.ToSlash(relOut))
			}
			repos = append(repos, r)
		}
		if len(repos) == 0 {
			return nil, errors.New("no repositories found in config")
		}
		singleBook = len(repos) == 1
		if siteTitle == "" {
			if singleBook {
				siteTitle = repos[0].Name
			} else {
				siteTitle = "DocLens"
			}
		}
	}

	webFS, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		return nil, fmt.Errorf("failed to open embedded web assets: %w", err)
	}
	bundle, err := buildWebAssetBundle(webFS)
	if err != nil {
		return nil, fmt.Errorf("failed to build web asset bundle: %w", err)
	}

	// 在清理输出目录之前先校验 protectedRoots（源目录 / config 仓库 / $HOME / CWD）
	protectedRoots := make([]string, 0, len(repos))
	for _, r := range repos {
		protectedRoots = append(protectedRoots, r.Path)
	}
	if _, err := validateSafeOutDir(opts.OutDir, protectedRoots...); err != nil {
		return nil, err
	}

	if err := os.RemoveAll(absOut); err != nil {
		return nil, fmt.Errorf("failed to clean output dir: %w", err)
	}
	if err := os.MkdirAll(absOut, 0755); err != nil {
		return nil, fmt.Errorf("failed to create output dir: %w", err)
	}

	// 1. 写入前端静态资源壳（跳过原始未注入的 index.html 与 sw.js）
	if err := copyEmbeddedWebAssets(webFS, absOut); err != nil {
		return nil, err
	}
	if len(bundle.cssBundle) > 0 {
		if err := writeFileAtomic(filepath.Join(absOut, "css", "bundle.css"), bundle.cssBundle); err != nil {
			return nil, err
		}
	}

	// 2. 注入静态模式标识与站点/书本元数据
	baseLang := ""
	if defaultLocale != "" {
		baseLang = defaultLocale
	}
	baseStaticHTML := injectStaticModeHTML(string(bundle.indexHTML), siteTitle, siteSubtitle, opts.SiteURL, "", "", baseLang)
	if err := writeFileAtomic(filepath.Join(absOut, "index.html"), []byte(baseStaticHTML)); err != nil {
		return nil, err
	}
	if err := writeFileAtomic(filepath.Join(absOut, "sw.js"), bundle.swJS); err != nil {
		return nil, err
	}
	if len(bundle.manifestJSON) > 0 {
		if err := writeFileAtomic(filepath.Join(absOut, "manifest.webmanifest"), bundle.manifestJSON); err != nil {
			return nil, err
		}
	}
	if err := customizeStaticManifestWeb(absOut, siteTitle, siteSubtitle, baseLang); err != nil {
		return nil, err
	}

	// 3. 扫描仓库并生成 static-data/、raw/ 与章级 OG HTML 壳
	rmCtx, rmCancel := context.WithCancel(context.Background())
	defer rmCancel()
	rm := newRepoManagerWithOptions(rmCtx, repos, true)
	defer rm.Close()
	staticDataDir := filepath.Join(absOut, "static-data")
	var specialRawOverrides []rawHeaderOverride
	for _, sub := range []string{"trees", "recent", "docs", "routes", "search"} {
		if err := os.MkdirAll(filepath.Join(staticDataDir, sub), 0755); err != nil {
			return nil, err
		}
	}

	report := &BuildPagesReport{
		OutDir:        absOut,
		AppVersion:    bundle.appVersion,
		Repos:         len(repos),
		SingleBook:    singleBook,
		Locales:       localeKeys,
		SiteTitle:     siteTitle,
		DefaultRepoID: repos[0].ID,
	}

	publicRepos := make([]staticPublicRepo, 0, len(repos))
	var sitemapURLs []string
	siteURLClean := strings.TrimRight(strings.TrimSpace(opts.SiteURL), "/")
	if siteURLClean != "" {
		sitemapURLs = append(sitemapURLs, siteURLClean+"/")
	}

	for i := range repos {
		repo := &repos[i]
		publicRepos = append(publicRepos, staticPublicRepo{
			ID:          repo.ID,
			Name:        repo.Name,
			RoutePrefix: repo.RoutePrefix,
			Description: repo.Description,
		})

		cachedTree, tErr := rm.GetCachedTree(repo.ID, true)
		if tErr != nil {
			return nil, fmt.Errorf("scan repo %q failed: %w", repo.ID, tErr)
		}
		if err := writeFileAtomic(filepath.Join(staticDataDir, "trees", repo.ID+".json"), cachedTree.JSONBytes); err != nil {
			return nil, err
		}

		recentFiles, _ := rm.GetRecentFiles(repo.ID, 50)
		recentBytes, _ := json.Marshal(recentFiles)
		if err := writeFileAtomic(filepath.Join(staticDataDir, "recent", repo.ID+".json"), recentBytes); err != nil {
			return nil, err
		}

		routeMap := make(map[string]string)
		searchEntries := make([]staticSearchEntry, 0, 64)
		repoDocsDir := filepath.Join(staticDataDir, "docs", repo.ID)
		if err := os.MkdirAll(repoDocsDir, 0755); err != nil {
			return nil, err
		}

		cleanPrefix := "/" + strings.Trim(repo.RoutePrefix, "/")
		if cleanPrefix == "/" {
			cleanPrefix = ""
		}

		var docFiles []*TreeNode
		collectTreeFiles(cachedTree.Root, &docFiles)

		for _, node := range docFiles {
			relPath := strings.TrimPrefix(filepath.ToSlash(node.Path), "/")
			cachedDoc, fErr := rm.GetCachedFile(repo, relPath)
			if fErr != nil {
				report.Warnings = append(report.Warnings, fmt.Sprintf("skip unreadable doc %s/%s: %v", repo.ID, relPath, fErr))
				continue
			}

			docHash := shortSHA256(repo.ID + ":" + relPath)
			docRelFile := filepath.ToSlash(filepath.Join("docs", repo.ID, docHash+".json"))
			docOutPath := filepath.Join(staticDataDir, filepath.FromSlash(docRelFile))

			if int64(len(cachedDoc.JSONBytes)) > cfPagesMaxFileBytes {
				report.SkippedLarge++
				report.Warnings = append(report.Warnings, fmt.Sprintf("skip oversized doc (>25MB): %s", relPath))
				continue
			}
			if err := writeFileAtomic(docOutPath, cachedDoc.JSONBytes); err != nil {
				return nil, err
			}
			report.Docs++

			fullRoute := cleanPrefix + "/" + relPath
			routeMap[fullRoute] = docRelFile

			ext := strings.ToLower(filepath.Ext(relPath))
			isMarkdown := ext == ".md" || ext == ".markdown" || ext == ".mdown"
			if isMarkdown {
				cleanRoute := strings.TrimSuffix(fullRoute, ext)
				if _, exists := routeMap[cleanRoute]; !exists {
					routeMap[cleanRoute] = docRelFile
				}
				baseLower := strings.ToLower(filepath.Base(relPath))
				if baseLower == "readme.md" || baseLower == "index.md" {
					dirRoute := strings.TrimSuffix(fullRoute, "/"+filepath.Base(relPath))
					if dirRoute != "" && routeMap[dirRoute] == "" {
						routeMap[dirRoute] = docRelFile
					}
				}
			}

			title := deriveDocTitle(node.Name, cachedDoc.Resp)
			summary := deriveDocSummary(cachedDoc.Resp)
			indexText := buildSearchableText(cachedDoc.Resp)
			searchEntries = append(searchEntries, staticSearchEntry{
				RepoID:    repo.ID,
				RepoName:  repo.Name,
				Path:      relPath,
				FullRoute: fullRoute,
				Title:     title,
				Summary:   summary,
				Ext:       ext,
				ModTime:   cachedDoc.ModTime,
				Text:      indexText,
			})

			// 为每篇 Markdown 生成 clean URL 轻量 OG/SEO HTML 壳，避免 308 尾部斜杠重定向
			if isMarkdown && !opts.NoOGPages && report.OGPages < staticMaxOGPages {
				cleanNoExt := strings.TrimSuffix(relPath, ext)
				ogRelHTML := filepath.Join(strings.TrimPrefix(cleanPrefix, "/"), filepath.FromSlash(cleanNoExt)+".html")
				if strings.EqualFold(filepath.ToSlash(ogRelHTML), "index.html") {
					continue
				}
				ogAbsPath := filepath.Join(absOut, ogRelHTML)
				brandSuffix := siteTitle
				if len(localesMap) > 0 && strings.TrimSpace(repo.Name) != "" {
					brandSuffix = repo.Name
				}
				pageLang := ""
				for locCode, locInfo := range localesMap {
					if locInfo.RepoID == repo.ID {
						if strings.HasPrefix(strings.ToLower(locCode), "en") {
							pageLang = "en"
						} else {
							pageLang = locCode
						}
						break
					}
				}
				pageTitle := fmt.Sprintf("%s - %s", title, brandSuffix)
				pageURL := ""
				if siteURLClean != "" {
					pageURL = siteURLClean + cleanPrefix + "/" + encodeURLPathSegments(cleanNoExt)
					sitemapURLs = append(sitemapURLs, pageURL)
				}
				pageHTML := injectStaticModeHTML(string(bundle.indexHTML), pageTitle, summary, pageURL, title, summary, pageLang)
				if err := writeFileAtomic(ogAbsPath, []byte(pageHTML)); err == nil {
					report.OGPages++
				}
			}
		}

		routeMapBytes, _ := json.Marshal(routeMap)
		if err := writeFileAtomic(filepath.Join(staticDataDir, "routes", repo.ID+".json"), routeMapBytes); err != nil {
			return nil, err
		}

		searchBytes, _ := json.Marshal(searchEntries)
		if err := writeFileAtomic(filepath.Join(staticDataDir, "search", repo.ID+".json"), searchBytes); err != nil {
			return nil, err
		}

		// 复制仓库内允许的静态附件至 raw/<prefix>/<relPath>（保留原 /raw/... 路径契约）
		rawCopied, rawSkipped, rawWarns, overrides, rErr := exportRepoRawAssets(rm, repo, absOut)
		if rErr != nil {
			return nil, rErr
		}
		report.RawFiles += rawCopied
		report.SkippedLarge += rawSkipped
		report.Warnings = append(report.Warnings, rawWarns...)
		specialRawOverrides = append(specialRawOverrides, overrides...)
	}

	reposBytes, _ := json.Marshal(publicRepos)
	if err := writeFileAtomic(filepath.Join(staticDataDir, "repos.json"), reposBytes); err != nil {
		return nil, err
	}

	versionBytes, _ := json.Marshal(map[string]string{"version": bundle.appVersion})
	if err := writeFileAtomic(filepath.Join(staticDataDir, "version.json"), versionBytes); err != nil {
		return nil, err
	}

	manifest := staticManifest{
		Mode:          "static",
		Version:       bundle.appVersion,
		SiteTitle:     siteTitle,
		SiteSubtitle:  siteSubtitle,
		SingleBook:    singleBook,
		DefaultRepo:   repos[0].ID,
		DefaultDoc:    strings.TrimSpace(opts.DefaultDoc),
		DefaultLocale: defaultLocale,
		Locales:       localesMap,
		GeneratedAt:   time.Now().UTC().Format(time.RFC3339),
		Capabilities: staticCapabilities{
			Auth:            false,
			Share:           false,
			TTS:             false,
			ServerUserState: false,
			LocalFolder:     !opts.NoLocalFolder,
		},
		Stats: staticStats{
			Repos:    report.Repos,
			Docs:     report.Docs,
			RawFiles: report.RawFiles,
			OGPages:  report.OGPages,
		},
	}
	manifestBytes, _ := json.MarshalIndent(manifest, "", "  ")
	if err := writeFileAtomic(filepath.Join(staticDataDir, "manifest.json"), manifestBytes); err != nil {
		return nil, err
	}

	// 4. 生成 Cloudflare Pages _headers / _redirects / sitemap.xml
	cspHeader := buildSPACSPHeader(bundle.importMapCSPHash, !opts.NoLocalFolder)
	repoPrefixes := make([]string, 0, len(repos))
	for _, r := range repos {
		p := "/" + strings.Trim(r.RoutePrefix, "/")
		if p != "/" {
			repoPrefixes = append(repoPrefixes, p)
		}
	}
	if err := writeFileAtomic(filepath.Join(absOut, "_headers"), []byte(buildCloudflareHeaders(cspHeader, repoPrefixes, specialRawOverrides))); err != nil {
		return nil, err
	}
	if err := writeFileAtomic(filepath.Join(absOut, "_redirects"), []byte("/* /index.html 200\n")); err != nil {
		return nil, err
	}
	if len(sitemapURLs) > 0 {
		if err := writeFileAtomic(filepath.Join(absOut, "sitemap.xml"), []byte(buildSitemapXML(sitemapURLs))); err != nil {
			return nil, err
		}
	}

	return report, nil
}

func copyEmbeddedWebAssets(webFS fs.FS, outDir string) error {
	return fs.WalkDir(webFS, ".", func(rel string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if rel == "." || d.IsDir() {
			return nil
		}
		if rel == "index.html" || rel == "sw.js" {
			return nil
		}
		data, rErr := fs.ReadFile(webFS, rel)
		if rErr != nil {
			return rErr
		}
		return writeFileAtomic(filepath.Join(outDir, filepath.FromSlash(rel)), data)
	})
}

func injectStaticModeHTML(rawHTML, pageTitle, description, canonicalURL, ogTitle, noscriptText, lang string) string {
	out := rawHTML
	if strings.TrimSpace(lang) != "" {
		escLang := html.EscapeString(strings.TrimSpace(lang))
		out = htmlLangAttrRe.ReplaceAllStringFunc(out, func(string) string {
			return `<html lang="` + escLang + `"`
		})
	}
	titleText := strings.TrimSpace(pageTitle)
	if titleText != "" {
		replacement := "<title>" + html.EscapeString(titleText) + "</title>"
		out = htmlTitleTagRe.ReplaceAllStringFunc(out, func(string) string {
			return replacement
		})
	}
	if ogTitle == "" {
		ogTitle = titleText
	}

	var metaTags strings.Builder
	metaTags.WriteString("\n  <meta name=\"doclens-mode\" content=\"static\">")
	if strings.TrimSpace(description) != "" {
		escDesc := html.EscapeString(strings.TrimSpace(description))
		metaTags.WriteString("\n  <meta name=\"description\" content=\"" + escDesc + "\">")
		metaTags.WriteString("\n  <meta property=\"og:description\" content=\"" + escDesc + "\">")
	}
	if strings.TrimSpace(ogTitle) != "" {
		metaTags.WriteString("\n  <meta property=\"og:title\" content=\"" + html.EscapeString(strings.TrimSpace(ogTitle)) + "\">")
	}
	metaTags.WriteString("\n  <meta property=\"og:type\" content=\"article\">")
	if strings.TrimSpace(canonicalURL) != "" {
		escURL := html.EscapeString(strings.TrimSpace(canonicalURL))
		metaTags.WriteString("\n  <meta property=\"og:url\" content=\"" + escURL + "\">")
		metaTags.WriteString("\n  <link rel=\"canonical\" href=\"" + escURL + "\">")
	}

	if idx := strings.Index(out, `<meta name="doclens-version"`); idx != -1 {
		out = out[:idx] + strings.TrimPrefix(metaTags.String(), "\n  ") + "\n  " + out[idx:]
	} else if idx := strings.Index(out, "</head>"); idx != -1 {
		out = out[:idx] + metaTags.String() + "\n" + out[idx:]
	}

	if strings.TrimSpace(noscriptText) != "" {
		ns := fmt.Sprintf(
			"\n  <noscript><article style=\"max-width:760px;margin:2rem auto;padding:1rem;font-family:sans-serif;\"><h1>%s</h1><p>%s</p></article></noscript>",
			html.EscapeString(ogTitle),
			html.EscapeString(strings.TrimSpace(noscriptText)),
		)
		if idx := strings.Index(out, "</body>"); idx != -1 {
			out = out[:idx] + ns + "\n" + out[idx:]
		}
	}
	return out
}

func customizeStaticManifestWeb(outDir, title, subtitle, lang string) error {
	manifestPath := filepath.Join(outDir, "manifest.webmanifest")
	data, err := os.ReadFile(manifestPath)
	if err != nil {
		return nil
	}
	var obj map[string]any
	if err := json.Unmarshal(data, &obj); err != nil {
		return nil
	}
	if title != "" {
		obj["name"] = title
		obj["short_name"] = truncateRunes(title, 20)
	}
	if subtitle != "" {
		obj["description"] = subtitle
	}
	if strings.TrimSpace(lang) != "" {
		obj["lang"] = strings.TrimSpace(lang)
	}
	// 静态书无后端 TTS 服务，移除 /?action=listen 快捷入口
	if rawShortcuts, ok := obj["shortcuts"].([]any); ok {
		filtered := make([]any, 0, len(rawShortcuts))
		for _, entry := range rawShortcuts {
			m, ok := entry.(map[string]any)
			if ok {
				if u, _ := m["url"].(string); strings.Contains(u, "action=listen") {
					continue
				}
			}
			filtered = append(filtered, entry)
		}
		obj["shortcuts"] = filtered
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(obj); err != nil {
		return nil
	}
	return writeFileAtomic(manifestPath, buf.Bytes())
}

type rawHeaderOverride struct {
	URLPath string
	Kind    string // "html" | "pdf"
}

const maxStaticRawDepth = 32

func exportRepoRawAssets(rm *RepoManager, repo *RepoConfig, outDir string) (copied int, skipped int, warnings []string, overrides []rawHeaderOverride, err error) {
	realRoot, rErr := filepath.EvalSymlinks(repo.Path)
	if rErr != nil {
		realRoot, _ = filepath.Abs(repo.Path)
	}
	ignoreMap := buildIgnoreMap(repo.IgnoreDirs)
	includeMap := buildIncludeMap(repo.IncludeDirs)
	cleanPrefix := strings.Trim(repo.RoutePrefix, "/")

	err = filepath.WalkDir(realRoot, func(absPath string, d fs.DirEntry, wErr error) error {
		if wErr != nil {
			return nil
		}
		if absPath == realRoot {
			return nil
		}
		if d.Type()&os.ModeSymlink != 0 {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		rel, relErr := filepath.Rel(realRoot, absPath)
		if relErr != nil {
			return nil
		}
		relSlash := filepath.ToSlash(rel)
		name := d.Name()
		if d.IsDir() {
			if strings.Count(relSlash, "/")+1 > maxStaticRawDepth {
				return filepath.SkipDir
			}
			if isGloballyIgnoredDirWithPolicy(name, relSlash, includeMap, false) || ignoreMap[relSlash] {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.HasPrefix(name, ".") {
			return nil
		}
		ext := strings.ToLower(filepath.Ext(name))
		if !allowedRawExtensions[ext] {
			return nil
		}
		// Markdown 本身已打进 static-data/docs/*.json，仅将非 Markdown 的静态附件复制进 raw/
		if ext == ".md" || ext == ".markdown" || ext == ".mdown" {
			return nil
		}
		info, sErr := d.Info()
		if sErr != nil {
			return nil
		}
		if info.Size() > cfPagesMaxFileBytes {
			skipped++
			warnings = append(warnings, fmt.Sprintf("skip oversized raw asset (>25MB): %s", relSlash))
			return nil
		}
		safeAbs, sErr := rm.SafeResolve(repo, relSlash)
		if sErr != nil {
			return nil
		}
		dstPath := filepath.Join(outDir, "raw", filepath.FromSlash(cleanPrefix), filepath.FromSlash(relSlash))
		if cErr := copyFileAtomic(safeAbs, dstPath); cErr != nil {
			return cErr
		}
		if ext == ".html" || ext == ".htm" {
			u := "/raw/"
			if cleanPrefix != "" {
				u += cleanPrefix + "/"
			}
			overrides = append(overrides, rawHeaderOverride{URLPath: u + relSlash, Kind: "html"})
		} else if ext == ".pdf" {
			u := "/raw/"
			if cleanPrefix != "" {
				u += cleanPrefix + "/"
			}
			overrides = append(overrides, rawHeaderOverride{URLPath: u + relSlash, Kind: "pdf"})
		}
		copied++
		return nil
	})
	return copied, skipped, warnings, overrides, err
}

func collectTreeFiles(node *TreeNode, out *[]*TreeNode) {
	if node == nil {
		return
	}
	if !node.IsDir {
		*out = append(*out, node)
		return
	}
	for _, c := range node.Children {
		collectTreeFiles(c, out)
	}
}

func shortSHA256(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:8])
}

func deriveDocTitle(fileName string, resp *FileContentResponse) string {
	if resp != nil && resp.Frontmatter != nil {
		if t, ok := resp.Frontmatter["title"].(string); ok && strings.TrimSpace(t) != "" {
			return strings.TrimSpace(t)
		}
	}
	if resp != nil && resp.Type == "markdown" && resp.Content != "" {
		_, _, body := parseMarkdownFrontmatter(resp.Content)
		if body == "" {
			body = resp.Content
		}
		for _, line := range strings.Split(body, "\n") {
			trimmed := strings.TrimSpace(line)
			if strings.HasPrefix(trimmed, "# ") {
				h1 := strings.TrimSpace(strings.TrimPrefix(trimmed, "# "))
				if h1 != "" {
					return h1
				}
			}
			if trimmed != "" {
				break
			}
		}
	}
	ext := filepath.Ext(fileName)
	return strings.TrimSuffix(fileName, ext)
}

func deriveDocSummary(resp *FileContentResponse) string {
	if resp == nil {
		return ""
	}
	if resp.Frontmatter != nil {
		for _, key := range []string{"summary", "description", "subtitle"} {
			if s, ok := resp.Frontmatter[key].(string); ok && strings.TrimSpace(s) != "" {
				return truncateRunes(strings.TrimSpace(s), staticMaxSummaryRunes)
			}
		}
	}
	if resp.Content == "" {
		return ""
	}
	body := resp.Content
	if resp.Type == "markdown" {
		if _, _, stripped := parseMarkdownFrontmatter(resp.Content); stripped != "" {
			body = stripped
		}
	}
	cleaned := mdInlineLinkRe.ReplaceAllString(body, "$1")
	cleaned = mdInlineCodeRe.ReplaceAllString(cleaned, "$1")
	cleaned = mdNoiseRe.ReplaceAllString(cleaned, " ")
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	return truncateRunes(cleaned, staticMaxSummaryRunes)
}

func buildSearchableText(resp *FileContentResponse) string {
	if resp == nil || resp.Content == "" || resp.Type == "binary" || resp.Type == "pdf" {
		return ""
	}
	return truncateRunes(resp.Content, staticMaxSearchChars)
}

func truncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes])
}

func encodeURLPathSegments(relPath string) string {
	parts := strings.Split(strings.TrimPrefix(relPath, "/"), "/")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p == "" {
			continue
		}
		out = append(out, url.PathEscape(p))
	}
	return strings.Join(out, "/")
}

const maxCFHeaderRawOverrides = 50

func buildCloudflareHeaders(spaCSP string, repoPrefixes []string, rawOverrides ...[]rawHeaderOverride) string {
	lines := []string{
		"/*",
		"  X-Content-Type-Options: nosniff",
		"  X-Frame-Options: SAMEORIGIN",
		"  Referrer-Policy: strict-origin-when-cross-origin",
		"  Permissions-Policy: camera=(), microphone=(), geolocation=()",
		"",
		"/",
		"  Cache-Control: no-cache, must-revalidate",
		"  Content-Security-Policy: " + spaCSP,
		"",
		"/index.html",
		"  Cache-Control: no-cache, must-revalidate",
		"  Content-Security-Policy: " + spaCSP,
		"",
	}
	seenPrefix := make(map[string]bool)
	for _, p := range repoPrefixes {
		if p == "" || p == "/" || seenPrefix[p] {
			continue
		}
		seenPrefix[p] = true
		lines = append(lines,
			p,
			"  Cache-Control: no-cache, must-revalidate",
			"  Content-Security-Policy: "+spaCSP,
			"",
			p+"/*",
			"  Cache-Control: no-cache, must-revalidate",
			"  Content-Security-Policy: "+spaCSP,
			"",
		)
	}
	lines = append(lines,
		"/sw.js",
		"  Cache-Control: no-cache, no-store, must-revalidate",
		"  Service-Worker-Allowed: /",
		"",
		"/manifest.webmanifest",
		"  Cache-Control: no-cache, must-revalidate",
		"",
		"/static-data/version.json",
		"  Cache-Control: no-cache, no-store, must-revalidate",
		"",
		"/static-data/manifest.json",
		"  Cache-Control: no-cache, must-revalidate",
		"",
		"/static-data/repos.json",
		"  Cache-Control: public, max-age=300, must-revalidate",
		"",
		"/static-data/trees/*",
		"  Cache-Control: public, max-age=300, must-revalidate",
		"",
		"/static-data/routes/*",
		"  Cache-Control: public, max-age=300, must-revalidate",
		"",
		"/static-data/recent/*",
		"  Cache-Control: public, max-age=300, must-revalidate",
		"",
		"/static-data/search/*",
		"  Cache-Control: public, max-age=300, must-revalidate",
		"",
		"/static-data/docs/*",
		"  Cache-Control: public, max-age=300, must-revalidate",
		"",
		"/fonts/*",
		"  Cache-Control: public, max-age=31536000, immutable",
		"",
		"/js/*",
		"  Cache-Control: public, max-age=3600, must-revalidate",
		"",
		"/css/*",
		"  Cache-Control: public, max-age=3600, must-revalidate",
		"",
		"/raw/*",
		"  Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; frame-ancestors 'self'",
		"  X-Content-Type-Options: nosniff",
		"",
	)

	var flat []rawHeaderOverride
	for _, group := range rawOverrides {
		flat = append(flat, group...)
	}
	sort.Slice(flat, func(i, j int) bool {
		return flat[i].URLPath < flat[j].URLPath
	})
	if len(flat) > maxCFHeaderRawOverrides {
		flat = flat[:maxCFHeaderRawOverrides]
	}
	seenOverride := make(map[string]bool, len(flat))
	for _, ov := range flat {
		if ov.URLPath == "" || seenOverride[ov.URLPath] {
			continue
		}
		seenOverride[ov.URLPath] = true
		encodedPath := "/" + encodeURLPathSegments(ov.URLPath)
		switch ov.Kind {
		case "html":
			lines = append(lines,
				encodedPath,
				"  ! Content-Security-Policy",
				"  Content-Security-Policy: sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob: https:;",
				"  X-Content-Type-Options: nosniff",
				"",
			)
		case "pdf":
			lines = append(lines,
				encodedPath,
				"  ! Content-Security-Policy",
				"  Content-Security-Policy: default-src 'none'; object-src 'self'; frame-ancestors 'self'",
				"  Content-Disposition: inline",
				"  X-Content-Type-Options: nosniff",
				"",
			)
		}
	}
	return strings.Join(lines, "\n")
}

func buildSitemapXML(urls []string) string {
	sort.Strings(urls)
	var sb strings.Builder
	sb.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n")
	sb.WriteString(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` + "\n")
	for _, u := range urls {
		sb.WriteString("  <url><loc>" + html.EscapeString(u) + "</loc></url>\n")
	}
	sb.WriteString("</urlset>\n")
	return sb.String()
}

func writeFileAtomic(dst string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return err
	}
	return os.WriteFile(dst, data, 0644)
}

func copyFileAtomic(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

type localeSpec struct {
	code        string
	dirNames    []string
	repoID      string
	routePrefix string
}

var supportedBookLocales = []localeSpec{
	{code: "zh-CN", dirNames: []string{"zh-CN", "zh"}, repoID: "book_zh_CN", routePrefix: "/zh"},
	{code: "en-US", dirNames: []string{"en-US", "en"}, repoID: "book_en_US", routePrefix: "/en"},
}

func detectMultiLocaleBook(absDir, absOut string, opts BuildPagesOptions, fallbackTitle, fallbackSubtitle string) ([]RepoConfig, map[string]staticLocaleInfo, []string) {
	var repos []RepoConfig
	locales := make(map[string]staticLocaleInfo)
	var order []string

	for _, spec := range supportedBookLocales {
		var matchedPath string
		for _, dn := range spec.dirNames {
			cand := filepath.Join(absDir, dn)
			if info, err := os.Stat(cand); err == nil && info.IsDir() {
				matchedPath = cand
				break
			}
		}
		if matchedPath == "" {
			continue
		}

		ignoreDirs := []string{}
		if relOut, rErr := filepath.Rel(matchedPath, absOut); rErr == nil && relOut != "" && !strings.HasPrefix(relOut, "..") {
			ignoreDirs = append(ignoreDirs, filepath.ToSlash(relOut))
		}

		fmTitle, fmSub := readLocaleBookMeta(matchedPath)
		title := fmTitle
		subtitle := fmSub
		if spec.code == "zh-CN" {
			if strings.TrimSpace(opts.Title) != "" {
				title = strings.TrimSpace(opts.Title)
			}
			if strings.TrimSpace(opts.Subtitle) != "" {
				subtitle = strings.TrimSpace(opts.Subtitle)
			}
		} else if spec.code == "en-US" {
			if strings.TrimSpace(opts.TitleEn) != "" {
				title = strings.TrimSpace(opts.TitleEn)
			}
			if strings.TrimSpace(opts.SubtitleEn) != "" {
				subtitle = strings.TrimSpace(opts.SubtitleEn)
			}
		}
		if title == "" {
			title = fallbackTitle
		}
		if subtitle == "" && spec.code == "zh-CN" {
			subtitle = fallbackSubtitle
		}

		repos = append(repos, RepoConfig{
			ID:          spec.repoID,
			Name:        title,
			Path:        matchedPath,
			RoutePrefix: spec.routePrefix,
			Description: subtitle,
			IgnoreDirs:  ignoreDirs,
		})
		locales[spec.code] = staticLocaleInfo{
			RepoID:      spec.repoID,
			RoutePrefix: spec.routePrefix,
			Title:       title,
			Subtitle:    subtitle,
		}
		order = append(order, spec.code)
	}

	if len(repos) < 2 {
		return nil, nil, nil
	}
	return repos, locales, order
}

func readLocaleBookMeta(localeDir string) (title string, subtitle string) {
	entries, err := os.ReadDir(localeDir)
	if err != nil {
		return "", ""
	}
	var mdNames []string
	for _, e := range entries {
		if e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		ext := strings.ToLower(filepath.Ext(e.Name()))
		if ext == ".md" || ext == ".markdown" {
			mdNames = append(mdNames, e.Name())
		}
	}
	if len(mdNames) == 0 {
		return "", ""
	}
	sort.Slice(mdNames, func(i, j int) bool {
		return naturalLess(mdNames[i], mdNames[j])
	})
	// 优先读取 00-* / README.md / index.md，其次首篇自然序文档
	chosen := mdNames[0]
	for _, n := range mdNames {
		l := strings.ToLower(n)
		if strings.HasPrefix(l, "00-") || strings.HasPrefix(l, "00_") || l == "readme.md" || l == "index.md" {
			chosen = n
			break
		}
	}
	raw, err := os.ReadFile(filepath.Join(localeDir, chosen))
	if err != nil {
		return "", ""
	}
	fm, _, _ := parseMarkdownFrontmatter(string(raw))
	if fm != nil {
		if t, ok := fm["title"].(string); ok {
			title = strings.TrimSpace(t)
		}
		for _, k := range []string{"subtitle", "summary", "description"} {
			if s, ok := fm[k].(string); ok && strings.TrimSpace(s) != "" {
				subtitle = strings.TrimSpace(s)
				break
			}
		}
	}
	return title, subtitle
}
