package main

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/crypto/bcrypt"
	"gopkg.in/yaml.v3"
)

type TTSConfig struct {
	Provider string            `yaml:"provider,omitempty"` // auto | openai | edge-cli | disabled
	APIBase  string            `yaml:"api_base,omitempty"` // OpenAI-compatible base URL, e.g. https://api.openai.com/v1
	APIKey   string            `yaml:"api_key,omitempty"`
	Model    string            `yaml:"model,omitempty"`     // e.g. tts-1
	VoiceMap map[string]string `yaml:"voice_map,omitempty"` // optional DocLens voice ID -> provider voice name
}

type WatchConfig struct {
	Enabled    *bool  `yaml:"enabled,omitempty"`     // 默认 true；设为 false 则全局走按需 SWR
	Mode       string `yaml:"mode,omitempty"`        // auto | fsnotify | swr（默认 auto：自动识别 NFS/SMB/FUSE/VirtioFS 并降级 SWR）
	MaxDirs    int    `yaml:"max_dirs,omitempty"`    // 单实例全局 inotify 目录监听硬上限（默认 2048，防止打爆 8192 默认宿主机额度）
	DebounceMS int    `yaml:"debounce_ms,omitempty"` // 事件防抖合并窗口（毫秒，默认 1500）
	SWRSeconds int    `yaml:"swr_seconds,omitempty"` // 降级仓/网络盘按需 SWR 保鲜期（秒，默认 60）
}

func (w WatchConfig) IsEnabled() bool {
	if w.Enabled != nil && !*w.Enabled {
		return false
	}
	return w.EffectiveMode() != "swr"
}

func (w WatchConfig) EffectiveMode() string {
	if w.Enabled != nil && !*w.Enabled {
		return "swr"
	}
	switch strings.ToLower(strings.TrimSpace(w.Mode)) {
	case "swr", "off", "disabled", "false":
		return "swr"
	case "fsnotify", "force":
		return "fsnotify"
	default:
		return "auto"
	}
}

type Config struct {
	Port            int                  `yaml:"port"`
	Host            string               `yaml:"host"`
	Auth            AuthConfig           `yaml:"auth"`
	Repositories    []RepoConfig         `yaml:"repositories"`
	StateDir        string               `yaml:"state_dir"`
	TrustedProxies  []string             `yaml:"trusted_proxies,omitempty"`
	ShareChannels   []ShareChannelConfig `yaml:"share_channels,omitempty"`
	AudioCacheMaxMB int                  `yaml:"audio_cache_max_mb,omitempty"`
	TTS             TTSConfig            `yaml:"tts,omitempty"`
	Watch           WatchConfig          `yaml:"watch,omitempty"`
	LogFormat       string               `yaml:"log_format,omitempty"`     // text | json
	LogLevel        string               `yaml:"log_level,omitempty"`      // debug | info | warn | error
	MetricsPublic   bool                 `yaml:"metrics_public,omitempty"` // allow unauthenticated /api/metrics for internal Prometheus
}

type ShareChannelConfig struct {
	Key    string `yaml:"key" json:"key"`
	Label  string `yaml:"label" json:"label"`
	Origin string `yaml:"origin" json:"origin"`
	Tip    string `yaml:"tip" json:"tip"`
	Title  string `yaml:"title,omitempty" json:"title,omitempty"`
}

type AuthConfig struct {
	PasswordHash     string `yaml:"password_hash"`
	InitialPass      string `yaml:"initial_password,omitempty"`
	SessionSecret    string `yaml:"session_secret"`
	SessionDays      int    `yaml:"session_days"`
	LocalAPIToken    string `yaml:"local_api_token,omitempty"`
	UsingDefaultPass bool   `yaml:"-"`
}

type RepoConfig struct {
	ID          string   `yaml:"id"`
	Name        string   `yaml:"name"`
	Path        string   `yaml:"path" json:"-"`
	RoutePrefix string   `yaml:"route_prefix"`
	Description string   `yaml:"description"`
	Group       string   `yaml:"group,omitempty"`
	Role        string   `yaml:"role,omitempty"`   // "" | "library" | "utility"
	Accent      string   `yaml:"accent,omitempty"` // optional #RRGGBB override
	IgnoreDirs  []string `yaml:"ignore_dirs,omitempty" json:"-"`
	IncludeDirs []string `yaml:"include_dirs,omitempty" json:"-"`
}

func LoadConfig(configPath string) (*Config, error) {
	if _, err := os.Stat(configPath); os.IsNotExist(err) {
		cfg, err := createDefaultConfig()
		if err != nil {
			return nil, fmt.Errorf("failed to initialize default config: %w", err)
		}
		_ = os.MkdirAll(filepath.Dir(configPath), 0755)
		if err := SaveConfig(configPath, cfg); err != nil {
			return nil, fmt.Errorf("failed to create default config: %w", err)
		}
		applyRuntimeEnvOverrides(cfg)
		applyMountedRepos(cfg)
		_ = os.MkdirAll(cfg.StateDir, 0755)
		initDefaultDocs(cfg)
		return cfg, nil
	}

	data, err := os.ReadFile(configPath)
	if err != nil {
		return nil, fmt.Errorf("failed to read config file: %w", err)
	}

	var cfg Config
	if err := yaml.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("failed to parse yaml config: %w", err)
	}

	dirty := false
	if cfg.Port == 0 {
		cfg.Port = 18086
	} else if cfg.Port < 1 || cfg.Port > 65535 {
		return nil, fmt.Errorf("invalid port %d: must be between 1 and 65535", cfg.Port)
	}
	if cfg.Host == "" {
		cfg.Host = "0.0.0.0"
	}
	if cfg.Auth.SessionDays <= 0 {
		cfg.Auth.SessionDays = 30
	}
	if cfg.Auth.SessionSecret == "" {
		cfg.Auth.SessionSecret = randomHex(32)
		dirty = true
	}

	pwdDirty, pwdErr := syncAuthPassword(&cfg)
	if pwdErr != nil {
		return nil, pwdErr
	}
	if pwdDirty {
		dirty = true
	}

	// 仅把持久化凭据（session_secret / 幂等更新后的 password_hash）落盘，不污染运行时 env 与动态 /repos 挂载
	if dirty {
		if err := SaveConfig(configPath, &cfg); err != nil {
			slog.Warn("failed to persist updated config credentials", "path", configPath, "error", err)
		}
	}

	// Environment variable overrides
	if envPort := os.Getenv("DOCLENS_PORT"); envPort != "" {
		p, err := strconv.Atoi(envPort)
		if err != nil || p < 1 || p > 65535 {
			return nil, fmt.Errorf("invalid DOCLENS_PORT %q: must be between 1 and 65535", envPort)
		}
		cfg.Port = p
	}
	if envHost := os.Getenv("DOCLENS_HOST"); envHost != "" {
		cfg.Host = envHost
	}
	if envState := os.Getenv("DOCLENS_STATE_DIR"); envState != "" {
		cfg.StateDir = envState
	} else if envData := os.Getenv("DOCLENS_DATA_DIR"); envData != "" {
		cfg.StateDir = filepath.Join(envData, "state")
	}

	if cfg.StateDir == "" {
		cfg.StateDir = resolveDefaultStateDir()
	}
	if cfg.AudioCacheMaxMB <= 0 {
		cfg.AudioCacheMaxMB = 200
	}
	applyRuntimeEnvOverrides(&cfg)
	_ = os.MkdirAll(cfg.StateDir, 0755)

	// Smart repository path fallback, Mode A+B override, and /repos zero-YAML multi-repo discovery
	applyMountedRepos(&cfg)
	initDefaultDocs(&cfg)

	return &cfg, nil
}

// syncAuthPassword 确保 DOCLENS_INITIAL_PASSWORD 重启幂等：
// 若当前 password_hash 已匹配该密码，绝不重新加盐计算哈希（否则会变更 Session 签名密钥踢掉全端登录）；
// 若环境变量修改了新密码或首次无哈希，才重新计算 bcrypt 并触发落盘，且绝不保留明文到 InitialPass。
func syncAuthPassword(cfg *Config) (bool, error) {
	if cfg == nil {
		return false, nil
	}
	dirty := false
	if envPass := os.Getenv("DOCLENS_INITIAL_PASSWORD"); envPass != "" {
		if len(envPass) > 72 {
			return false, fmt.Errorf("DOCLENS_INITIAL_PASSWORD exceeds bcrypt maximum length of 72 bytes")
		}
		if cfg.Auth.PasswordHash == "" || bcrypt.CompareHashAndPassword([]byte(cfg.Auth.PasswordHash), []byte(envPass)) != nil {
			hash, err := bcrypt.GenerateFromPassword([]byte(envPass), bcrypt.DefaultCost)
			if err != nil {
				return false, fmt.Errorf("failed to hash DOCLENS_INITIAL_PASSWORD: %w", err)
			}
			cfg.Auth.PasswordHash = string(hash)
			dirty = true
		}
		if cfg.Auth.InitialPass != "" {
			cfg.Auth.InitialPass = ""
			dirty = true
		}
		cfg.Auth.UsingDefaultPass = (envPass == "admin888")
		return dirty, nil
	}

	if cfg.Auth.PasswordHash == "" {
		pass := cfg.Auth.InitialPass
		if pass == "" {
			pass = "admin888"
		}
		if len(pass) > 72 {
			return false, fmt.Errorf("initial_password exceeds bcrypt maximum length of 72 bytes")
		}
		hash, err := bcrypt.GenerateFromPassword([]byte(pass), bcrypt.DefaultCost)
		if err != nil {
			return false, fmt.Errorf("failed to hash initial password: %w", err)
		}
		cfg.Auth.PasswordHash = string(hash)
		cfg.Auth.InitialPass = ""
		dirty = true
		cfg.Auth.UsingDefaultPass = (pass == "admin888")
		return dirty, nil
	}

	if cfg.Auth.InitialPass != "" {
		cfg.Auth.InitialPass = ""
		dirty = true
	}
	cfg.Auth.UsingDefaultPass = VerifyPassword(cfg.Auth.PasswordHash, "admin888")
	return dirty, nil
}

func resolveDefaultStateDir() string {
	if _, err := os.Stat("/data"); err == nil {
		return "/data/state"
	}
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		return filepath.Join(home, ".local", "state", "doc-lens")
	}
	return filepath.Join(os.TempDir(), "doc-lens-state")
}

func readPortFromConfigFile(configPath string) int {
	if strings.TrimSpace(configPath) == "" {
		return 0
	}
	data, err := os.ReadFile(configPath)
	if err != nil {
		return 0
	}
	var partial struct {
		Port int `yaml:"port"`
	}
	if err := yaml.Unmarshal(data, &partial); err != nil {
		return 0
	}
	if partial.Port > 0 && partial.Port <= 65535 {
		return partial.Port
	}
	return 0
}

func isExistingDir(p string) bool {
	if strings.TrimSpace(p) == "" {
		return false
	}
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

func isDefaultPlaceholderDocsRepo(repos []RepoConfig) bool {
	if len(repos) != 1 {
		return false
	}
	r := repos[0]
	if r.ID != "docs" {
		return false
	}
	clean := filepath.ToSlash(filepath.Clean(r.Path))
	return clean == "docs" || clean == "./docs" || clean == "/data/docs"
}

func getEnvReposDir() string {
	if d := strings.TrimSpace(os.Getenv("DOCLENS_REPOS_DIR")); d != "" {
		return d
	}
	return "/repos"
}

const welcomeDocHeader = "# 欢迎使用 DocLens 知识库"

func dirHasOnlyWelcomeOrEmpty(dir string) bool {
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) == 0 {
		return true
	}
	if len(entries) == 1 && !entries[0].IsDir() && entries[0].Name() == "README.md" {
		raw, rErr := os.ReadFile(filepath.Join(dir, "README.md"))
		if rErr == nil && strings.HasPrefix(string(raw), welcomeDocHeader) {
			return true
		}
	}
	return false
}

func applyMountedRepos(cfg *Config) {
	applyMountedReposWithRoots(cfg, getEnvDocsDir(), "/docs", "/data/docs", getEnvReposDir())
}

// applyMountedReposWithRoots 统一编排环境变量 DOCLENS_DOCS_DIR、Mode B (/docs)、Mode A+B 混挂与 Mode C (/repos 多仓自动发现)
func applyMountedReposWithRoots(cfg *Config, envDocs, docsMountDir, dataDocsDir, reposMountDir string) {
	if cfg == nil {
		return
	}
	docsMounted := isExistingDir(docsMountDir)
	dataDocsExists := isExistingDir(dataDocsDir)

	if strings.TrimSpace(envDocs) != "" {
		if len(cfg.Repositories) == 0 {
			cfg.Repositories = append(cfg.Repositories, RepoConfig{
				ID:          "docs",
				Name:        "技术知识库 (Docs)",
				Path:        strings.TrimSpace(envDocs),
				RoutePrefix: "/docs",
				Description: "默认技术文档与 Markdown 知识库",
			})
		} else {
			cfg.Repositories[0].Path = strings.TrimSpace(envDocs)
		}
	} else if docsMounted {
		if len(cfg.Repositories) == 0 {
			cfg.Repositories = append(cfg.Repositories, RepoConfig{
				ID:          "docs",
				Name:        "技术知识库 (Docs)",
				Path:        docsMountDir,
				RoutePrefix: "/docs",
				Description: "默认技术文档与 Markdown 知识库",
			})
		} else if isDefaultPlaceholderDocsRepo(cfg.Repositories) {
			if dirHasOnlyWelcomeOrEmpty(cfg.Repositories[0].Path) {
				// 修复 Mode A + Mode B 混挂：/data/docs 仅为空或默认欢迎页时，直接切换到用户挂入的 /docs
				cfg.Repositories[0].Path = docsMountDir
			} else {
				// /data/docs 已有用户真实文件时保留两仓，避免任何既有文档静默消失
				cfg.Repositories = append(cfg.Repositories, RepoConfig{
					ID:          "mounted-docs",
					Name:        "挂载文档 (/docs)",
					Path:        docsMountDir,
					RoutePrefix: "/mounted-docs",
					Description: "自动探测到的 /docs 挂载目录",
				})
			}
		} else {
			for i := range cfg.Repositories {
				p := cfg.Repositories[i].Path
				if (p == "./docs" || p == "docs") && !isExistingDir(p) {
					cfg.Repositories[i].Path = docsMountDir
				}
			}
		}
	} else {
		for i := range cfg.Repositories {
			p := cfg.Repositories[i].Path
			if (p == "./docs" || p == "docs") && !isExistingDir(p) && dataDocsExists {
				cfg.Repositories[i].Path = dataDocsDir
			}
		}
	}

	discovered := discoverMountRepos(reposMountDir)
	if len(discovered) == 0 {
		return
	}

	// 若未手写自定义多仓、未挂 /docs，且默认占位仓无用户自建文档，直接用 /repos/* 替换空占位 docs 仓
	if len(cfg.Repositories) == 0 || (isDefaultPlaceholderDocsRepo(cfg.Repositories) && !docsMounted && strings.TrimSpace(envDocs) == "" && dirHasOnlyWelcomeOrEmpty(cfg.Repositories[0].Path)) {
		cfg.Repositories = discovered
		return
	}

	usedIDs := make(map[string]struct{}, len(cfg.Repositories))
	usedPrefixes := make(map[string]struct{}, len(cfg.Repositories))
	usedPaths := make(map[string]struct{}, len(cfg.Repositories))
	for _, r := range cfg.Repositories {
		usedIDs[r.ID] = struct{}{}
		usedPrefixes[normalizeRoutePrefix(r.RoutePrefix)] = struct{}{}
		if abs, err := filepath.Abs(r.Path); err == nil {
			usedPaths[filepath.Clean(abs)] = struct{}{}
		}
	}
	for _, d := range discovered {
		absPath, err := filepath.Abs(d.Path)
		if err == nil {
			if _, exists := usedPaths[filepath.Clean(absPath)]; exists {
				continue
			}
		}
		if _, exists := usedIDs[d.ID]; exists {
			continue
		}
		normPrefix := normalizeRoutePrefix(d.RoutePrefix)
		if _, exists := usedPrefixes[normPrefix]; exists {
			continue
		}
		usedIDs[d.ID] = struct{}{}
		usedPrefixes[normPrefix] = struct{}{}
		if err == nil {
			usedPaths[filepath.Clean(absPath)] = struct{}{}
		}
		cfg.Repositories = append(cfg.Repositories, d)
	}
}

type repoMetaFile struct {
	Name        string   `yaml:"name"`
	Description string   `yaml:"description"`
	RoutePrefix string   `yaml:"route_prefix"`
	IgnoreDirs  []string `yaml:"ignore_dirs"`
	IncludeDirs []string `yaml:"include_dirs"`
}

func normalizeRoutePrefix(p string) string {
	trimmed := strings.Trim(strings.TrimSpace(p), "/")
	if trimmed == "" {
		return "/"
	}
	return "/" + trimmed
}

func sanitizeRepoID(dirName string, used map[string]struct{}) string {
	var b strings.Builder
	lastDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(dirName)) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' {
			b.WriteRune(r)
			lastDash = false
		} else if !lastDash {
			b.WriteByte('-')
			lastDash = true
		}
	}
	base := strings.Trim(b.String(), "-")
	if base == "" {
		base = "repo"
	}
	candidate := base
	for i := 2; ; i++ {
		if _, exists := used[candidate]; !exists {
			used[candidate] = struct{}{}
			return candidate
		}
		candidate = fmt.Sprintf("%s-%d", base, i)
	}
}

// discoverMountRepos 自动扫描 /repos（或 DOCLENS_REPOS_DIR）下的一级挂载子目录为独立知识库。
// 支持在各挂载目录根下放置可选 .doclens.yaml 自定义显示名称、描述、路由前缀与忽略目录。
func discoverMountRepos(reposRoot string) []RepoConfig {
	if !isExistingDir(reposRoot) {
		return nil
	}
	entries, err := os.ReadDir(reposRoot)
	if err != nil {
		return nil
	}
	sort.Slice(entries, func(i, j int) bool {
		return entries[i].Name() < entries[j].Name()
	})

	usedIDs := make(map[string]struct{})
	usedPrefixes := make(map[string]struct{})
	var repos []RepoConfig

	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") || ignoredDirNames[name] {
			continue
		}
		// 跳过软链，确保与 SafeResolve 隔离边界一致（Docker bind mount 为真实目录挂载点而非软链）
		if entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		if !entry.IsDir() {
			continue
		}

		fullPath := filepath.Join(reposRoot, name)
		id := sanitizeRepoID(name, usedIDs)
		routePrefix := "/" + id
		repo := RepoConfig{
			ID:          id,
			Name:        name,
			Path:        fullPath,
			RoutePrefix: routePrefix,
			Description: fmt.Sprintf("自动挂载知识库 (%s)", name),
		}

		// 可选读取目录内 .doclens.yaml 覆盖展示元数据（限 16KB，不信任 path/id 字段）
		metaPath := filepath.Join(fullPath, ".doclens.yaml")
		if st, sErr := os.Stat(metaPath); sErr == nil && !st.IsDir() && st.Size() <= 16*1024 {
			if raw, rErr := os.ReadFile(metaPath); rErr == nil {
				var meta repoMetaFile
				if yaml.Unmarshal(raw, &meta) == nil {
					if strings.TrimSpace(meta.Name) != "" {
						repo.Name = strings.TrimSpace(meta.Name)
					}
					if strings.TrimSpace(meta.Description) != "" {
						repo.Description = strings.TrimSpace(meta.Description)
					}
					if len(meta.IgnoreDirs) > 0 {
						repo.IgnoreDirs = meta.IgnoreDirs
					}
					if len(meta.IncludeDirs) > 0 {
						repo.IncludeDirs = meta.IncludeDirs
					}
					if strings.TrimSpace(meta.RoutePrefix) != "" {
						cand := normalizeRoutePrefix(meta.RoutePrefix)
						if cand != "/" {
							if _, dup := usedPrefixes[cand]; !dup {
								repo.RoutePrefix = cand
							}
						}
					}
				}
			}
		}

		normPrefix := normalizeRoutePrefix(repo.RoutePrefix)
		if _, dup := usedPrefixes[normPrefix]; dup {
			normPrefix = "/" + id
			repo.RoutePrefix = normPrefix
		}
		usedPrefixes[normPrefix] = struct{}{}
		repos = append(repos, repo)
	}
	return repos
}

func getEnvDocsDir() string {
	if d := strings.TrimSpace(os.Getenv("DOCLENS_DOCS_DIR")); d != "" {
		return d
	}
	return strings.TrimSpace(os.Getenv("DOCLENS_DOCS_PATH"))
}

// detectDefaultDocsPath 明确区分环境变量、容器 Mode B (/docs 挂载)、Mode A (/data/docs) 与本地 ./docs 优先级
func detectDefaultDocsPath(envDocs string, docsMounted, dataMounted bool) string {
	if strings.TrimSpace(envDocs) != "" {
		return strings.TrimSpace(envDocs)
	}
	if docsMounted {
		return "/docs"
	}
	if dataMounted {
		return "/data/docs"
	}
	return "./docs"
}

func applyRuntimeEnvOverrides(cfg *Config) {
	if cfg == nil {
		return
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_TTS_PROVIDER")); v != "" {
		cfg.TTS.Provider = strings.ToLower(v)
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_TTS_API_BASE")); v != "" {
		cfg.TTS.APIBase = v
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_TTS_API_KEY")); v != "" {
		cfg.TTS.APIKey = v
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_TTS_MODEL")); v != "" {
		cfg.TTS.Model = v
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_LOG_FORMAT")); v != "" {
		cfg.LogFormat = strings.ToLower(v)
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_LOG_LEVEL")); v != "" {
		cfg.LogLevel = strings.ToLower(v)
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_METRICS_PUBLIC")); v != "" {
		cfg.MetricsPublic = strings.EqualFold(v, "true") || v == "1" || strings.EqualFold(v, "yes")
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_WATCH_ENABLED")); v != "" {
		enabled := strings.EqualFold(v, "true") || v == "1" || strings.EqualFold(v, "yes")
		cfg.Watch.Enabled = &enabled
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_WATCH_MODE")); v != "" {
		cfg.Watch.Mode = strings.ToLower(v)
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_WATCH_MAX_DIRS")); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Watch.MaxDirs = n
		}
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_TREE_SWR_SECONDS")); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Watch.SWRSeconds = n
		}
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_LOCAL_API_TOKEN")); len(v) >= 16 {
		cfg.Auth.LocalAPIToken = v
	}
	if v := strings.TrimSpace(os.Getenv("DOCLENS_TRUSTED_PROXIES")); v != "" {
		parts := strings.Split(v, ",")
		proxies := make([]string, 0, len(parts))
		for _, part := range parts {
			if p := strings.TrimSpace(part); p != "" {
				proxies = append(proxies, p)
			}
		}
		if len(proxies) > 0 {
			cfg.TrustedProxies = proxies
		}
	}
}

// ApplyCLIQuickOverrides 支持 `./doc-lens --dir ./my-notes --port 18086` 零配置单命令直起
func ApplyCLIQuickOverrides(cfg *Config, dirPath string, portOverride int) error {
	if cfg == nil {
		return nil
	}
	if portOverride > 0 {
		cfg.Port = portOverride
	}
	dirPath = strings.TrimSpace(dirPath)
	if dirPath == "" {
		return nil
	}
	absDir, err := filepath.Abs(dirPath)
	if err != nil {
		return fmt.Errorf("invalid --dir path: %w", err)
	}
	info, err := os.Stat(absDir)
	if err != nil {
		return fmt.Errorf("--dir path does not exist: %w", err)
	}
	if !info.IsDir() {
		return fmt.Errorf("--dir path is not a directory: %s", absDir)
	}
	name := filepath.Base(absDir)
	if name == "" || name == "." || name == "/" {
		name = "Local Docs"
	}
	cfg.Repositories = []RepoConfig{{
		ID:          "local",
		Name:        name,
		Path:        absDir,
		RoutePrefix: "/docs",
		Description: "CLI quick-mounted local directory",
	}}
	return nil
}

func SaveConfig(configPath string, cfg *Config) error {
	// 安全边界：落盘前剥离明文初始密码（密码已转为 bcrypt 哈希），避免凭证长期明文驻留磁盘
	persisted := *cfg
	if persisted.Auth.PasswordHash != "" {
		persisted.Auth.InitialPass = ""
	}
	data, err := yaml.Marshal(&persisted)
	if err != nil {
		return err
	}
	dir := filepath.Dir(configPath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	tmpFile, err := os.CreateTemp(dir, ".config-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	if _, err := tmpFile.Write(data); err != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmpFile.Chmod(0600); err != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, configPath); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

func createDefaultConfig() (*Config, error) {
	secret := randomHex(32)
	defaultPass := "admin888"
	if envPass := os.Getenv("DOCLENS_INITIAL_PASSWORD"); envPass != "" {
		defaultPass = envPass
	}
	if len(defaultPass) > 72 {
		return nil, fmt.Errorf("DOCLENS_INITIAL_PASSWORD exceeds bcrypt maximum length of 72 bytes")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(defaultPass), bcrypt.DefaultCost)
	if err != nil {
		return nil, fmt.Errorf("failed to hash default password: %w", err)
	}

	stateDir := resolveDefaultStateDir()
	_, dataErr := os.Stat("/data")
	_, docsErr := os.Stat("/docs")
	dataMounted := dataErr == nil
	docsMounted := docsErr == nil

	if envState := os.Getenv("DOCLENS_STATE_DIR"); envState != "" {
		stateDir = envState
	} else if envData := os.Getenv("DOCLENS_DATA_DIR"); envData != "" {
		stateDir = filepath.Join(envData, "state")
	}

	docsPath := detectDefaultDocsPath(getEnvDocsDir(), docsMounted, dataMounted)

	port := 18086
	if envPort := os.Getenv("DOCLENS_PORT"); envPort != "" {
		if p, err := strconv.Atoi(envPort); err == nil && p > 0 {
			port = p
		}
	}

	host := "0.0.0.0"
	if envHost := os.Getenv("DOCLENS_HOST"); envHost != "" {
		host = envHost
	}

	cfg := &Config{
		Port: port,
		Host: host,
		Auth: AuthConfig{
			PasswordHash:     string(hash),
			SessionSecret:    secret,
			SessionDays:      180,
			UsingDefaultPass: defaultPass == "admin888",
		},
		Repositories: []RepoConfig{
			{
				ID:          "docs",
				Name:        "技术知识库 (Docs)",
				Path:        docsPath,
				RoutePrefix: "/docs",
				Description: "默认技术文档与 Markdown 知识库",
			},
		},
		AudioCacheMaxMB: 200,
		StateDir:        stateDir,
	}
	return cfg, nil
}

// initDefaultDocs 仅为默认占位知识库（./docs 或 /data/docs）在空且可写时写入欢迎文档；
// 绝不向用户主动挂载的 /docs 或 /repos/* 宿主机目录写入 unsolicited README.md。
func initDefaultDocs(cfg *Config) {
	for _, r := range cfg.Repositories {
		clean := filepath.ToSlash(filepath.Clean(r.Path))
		if r.ID != "docs" || (clean != "docs" && clean != "./docs" && clean != "/data/docs") {
			continue
		}
		if _, err := os.Stat(r.Path); os.IsNotExist(err) {
			if mkErr := os.MkdirAll(r.Path, 0755); mkErr != nil {
				continue
			}
		}
		entries, err := os.ReadDir(r.Path)
		if err == nil && len(entries) == 0 {
			welcomeFile := filepath.Join(r.Path, "README.md")
			welcomeContent := `# 欢迎使用 DocLens 知识库 🔍

这是您的全新技术知识库空间。

### 🚀 快速开始
1. **添加文章**：直接将 Markdown 文件（.md）或代码文件放入本目录。
2. **多端阅读**：支持 PWA 离线阅读、移动端全屏沉浸阅读与手势翻章、全要素 Mermaid 渲染与四大文人字体风格。
3. **听文章**：支持智库旁白语音播报，随时加入稍后听队列离线连续播放与睡前定时关闭。
4. **安全分享**：支持单篇文档与专栏目录只读分享、提取码与有效期控制。

*祝您阅读与思考愉快！*
`
			_ = os.WriteFile(welcomeFile, []byte(welcomeContent), 0644)
		}
	}
}

func randomHex(n int) string {
	bytes := make([]byte, n)
	if _, err := rand.Read(bytes); err != nil {
		panic(fmt.Sprintf("crypto/rand failed while generating secret: %v", err))
	}
	return hex.EncodeToString(bytes)
}
