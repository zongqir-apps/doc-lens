package main

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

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
	Enabled    *bool `yaml:"enabled,omitempty"`     // 默认 true；设为 false 则全局走按需 SWR
	MaxDirs    int   `yaml:"max_dirs,omitempty"`    // 单实例全局 inotify 目录监听硬上限（默认 2048，防止打爆 8192 默认宿主机额度）
	DebounceMS int   `yaml:"debounce_ms,omitempty"` // 事件防抖合并窗口（毫秒，默认 1500）
	SWRSeconds int   `yaml:"swr_seconds,omitempty"` // 降级仓/网络盘按需 SWR 保鲜期（秒，默认 60）
}

func (w WatchConfig) IsEnabled() bool {
	if w.Enabled == nil {
		return true
	}
	return *w.Enabled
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
	PasswordHash  string `yaml:"password_hash"`
	InitialPass   string `yaml:"initial_password,omitempty"`
	SessionSecret string `yaml:"session_secret"`
	SessionDays   int    `yaml:"session_days"`
}

type RepoConfig struct {
	ID          string   `yaml:"id"`
	Name        string   `yaml:"name"`
	Path        string   `yaml:"path"`
	RoutePrefix string   `yaml:"route_prefix"`
	Description string   `yaml:"description"`
	IgnoreDirs  []string `yaml:"ignore_dirs,omitempty"`
}

func LoadConfig(configPath string) (*Config, error) {
	if _, err := os.Stat(configPath); os.IsNotExist(err) {
		cfg := createDefaultConfig()
		_ = os.MkdirAll(filepath.Dir(configPath), 0755)
		if err := SaveConfig(configPath, cfg); err != nil {
			return nil, fmt.Errorf("failed to create default config: %w", err)
		}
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

	if cfg.Port == 0 {
		cfg.Port = 18086
	}
	if cfg.Host == "" {
		cfg.Host = "0.0.0.0"
	}
	if cfg.Auth.SessionDays == 0 {
		cfg.Auth.SessionDays = 180
	}
	if cfg.Auth.SessionSecret == "" {
		cfg.Auth.SessionSecret = randomHex(32)
		_ = SaveConfig(configPath, &cfg)
	}

	if envPass := os.Getenv("DOCLENS_INITIAL_PASSWORD"); envPass != "" {
		if hash, err := bcrypt.GenerateFromPassword([]byte(envPass), bcrypt.DefaultCost); err == nil {
			cfg.Auth.PasswordHash = string(hash)
			cfg.Auth.InitialPass = envPass
		}
	} else if cfg.Auth.PasswordHash == "" {
		pass := cfg.Auth.InitialPass
		if pass == "" {
			pass = "admin888"
		}
		if hash, err := bcrypt.GenerateFromPassword([]byte(pass), bcrypt.DefaultCost); err == nil {
			cfg.Auth.PasswordHash = string(hash)
		}
	}

	// Environment variable overrides
	if envPort := os.Getenv("DOCLENS_PORT"); envPort != "" {
		if p, err := strconv.Atoi(envPort); err == nil && p > 0 {
			cfg.Port = p
		}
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
		if _, err := os.Stat("/data"); err == nil {
			cfg.StateDir = "/data/state"
		} else {
			home, _ := os.UserHomeDir()
			cfg.StateDir = filepath.Join(home, ".local", "state", "doc-lens")
		}
	}
	if cfg.AudioCacheMaxMB <= 0 {
		cfg.AudioCacheMaxMB = 200
	}
	applyRuntimeEnvOverrides(&cfg)
	_ = os.MkdirAll(cfg.StateDir, 0755)

	// Smart repository path fallback and override
	envDocs := getEnvDocsDir()
	if envDocs != "" {
		if len(cfg.Repositories) == 0 {
			cfg.Repositories = append(cfg.Repositories, RepoConfig{
				ID:          "docs",
				Name:        "技术知识库 (Docs)",
				Path:        envDocs,
				RoutePrefix: "/docs",
				Description: "默认技术文档与 Markdown 知识库",
			})
		} else {
			cfg.Repositories[0].Path = envDocs
		}
	} else {
		for i := range cfg.Repositories {
			p := cfg.Repositories[i].Path
			if p == "./docs" || p == "docs" {
				if _, err := os.Stat(p); os.IsNotExist(err) {
					if _, err := os.Stat("/docs"); err == nil {
						cfg.Repositories[i].Path = "/docs"
					} else if _, err := os.Stat("/data/docs"); err == nil {
						cfg.Repositories[i].Path = "/data/docs"
					}
				}
			}
		}
	}

	initDefaultDocs(&cfg)

	return &cfg, nil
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
	return os.WriteFile(configPath, data, 0600)
}

func createDefaultConfig() *Config {
	secret := randomHex(32)
	defaultPass := "admin888"
	if envPass := os.Getenv("DOCLENS_INITIAL_PASSWORD"); envPass != "" {
		defaultPass = envPass
	}
	hash, _ := bcrypt.GenerateFromPassword([]byte(defaultPass), bcrypt.DefaultCost)

	stateDir := ""
	_, dataErr := os.Stat("/data")
	_, docsErr := os.Stat("/docs")
	dataMounted := dataErr == nil
	docsMounted := docsErr == nil

	// Smart container default detection: /docs 挂载优先于 /data/docs，彻底修复 Mode B 挂载失效问题
	if dataMounted {
		stateDir = "/data/state"
	} else {
		home, _ := os.UserHomeDir()
		stateDir = filepath.Join(home, ".local", "state", "doc-lens")
	}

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
			PasswordHash:  string(hash),
			InitialPass:   defaultPass,
			SessionSecret: secret,
			SessionDays:   180,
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
	applyRuntimeEnvOverrides(cfg)
	return cfg
}

// initDefaultDocs ensures repositories have valid folders and creates a welcoming guide if empty & writable.
// 兼容 Docker 只读挂载 (:ro)：目录已存在且不可写时静默跳过，绝不阻塞启动。
func initDefaultDocs(cfg *Config) {
	for _, r := range cfg.Repositories {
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
2. **多端阅读**：支持 PWA 离线阅读、手机端原生底部导航、全要素 Mermaid 渲染与四大文人字体风格。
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
