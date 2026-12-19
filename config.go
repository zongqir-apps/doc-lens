package main

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strconv"

	"golang.org/x/crypto/bcrypt"
	"gopkg.in/yaml.v3"
)

type Config struct {
	Port            int                  `yaml:"port"`
	Host            string               `yaml:"host"`
	Auth            AuthConfig           `yaml:"auth"`
	Repositories    []RepoConfig         `yaml:"repositories"`
	StateDir        string               `yaml:"state_dir"`
	TrustedProxies  []string             `yaml:"trusted_proxies,omitempty"`
	ShareChannels   []ShareChannelConfig `yaml:"share_channels,omitempty"`
	AudioCacheMaxMB int                  `yaml:"audio_cache_max_mb,omitempty"`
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
	_ = os.MkdirAll(cfg.StateDir, 0755)

	// Smart repository path fallback and override
	var envDocs string
	if d := os.Getenv("DOCLENS_DOCS_DIR"); d != "" {
		envDocs = d
	} else if d := os.Getenv("DOCLENS_DOCS_PATH"); d != "" {
		envDocs = d
	}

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
	docsPath := "./docs"

	// Smart container default detection
	if _, err := os.Stat("/data"); err == nil {
		stateDir = "/data/state"
		docsPath = "/data/docs"
	} else {
		home, _ := os.UserHomeDir()
		stateDir = filepath.Join(home, ".local", "state", "doc-lens")
	}

	if envState := os.Getenv("DOCLENS_STATE_DIR"); envState != "" {
		stateDir = envState
	} else if envData := os.Getenv("DOCLENS_DATA_DIR"); envData != "" {
		stateDir = filepath.Join(envData, "state")
	}

	if envDocs := os.Getenv("DOCLENS_DOCS_DIR"); envDocs != "" {
		docsPath = envDocs
	} else if envDocs := os.Getenv("DOCLENS_DOCS_PATH"); envDocs != "" {
		docsPath = envDocs
	} else if _, err := os.Stat("/docs"); err == nil && docsPath == "./docs" {
		docsPath = "/docs"
	}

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

	return &Config{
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
}

// initDefaultDocs ensures repositories have valid folders and creates a welcoming guide if empty.
func initDefaultDocs(cfg *Config) {
	for _, r := range cfg.Repositories {
		_ = os.MkdirAll(r.Path, 0755)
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
