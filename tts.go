package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	extast "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/text"
	"golang.org/x/sync/singleflight"
)

var (
	ttsMarkdown       = goldmark.New(goldmark.WithExtensions(extension.GFM))
	ttsReAlertMarker  = regexp.MustCompile(`^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*`)
	ttsReMultiSpaces  = regexp.MustCompile(`[ \t]+`)
	ttsSafeVoiceRe    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)
	ErrInvalidVoice   = errors.New("invalid voice")
	ErrTTSUnavailable = errors.New("tts provider is unavailable")
)

const (
	defaultMaxAudioCacheMB = 200
	maxConcurrentTTSJobs   = 2
)

type VoiceOption struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Tag         string `json:"tag"`
}

var AvailableVoices = []VoiceOption{
	{
		ID:          "zh-CN-YunyangNeural",
		Name:        "云扬 · 沉稳解说",
		Description: "中低音沉稳权威，历史纪录片与大国博弈推演首选",
		Tag:         "推荐 · 智库解说",
	},
	{
		ID:          "zh-CN-YunxiNeural",
		Name:        "云希 · 财经叙事",
		Description: "清亮扎实，宏观经济与深度观察长视频标配",
		Tag:         "爆款 · 财经叙事",
	},
	{
		ID:          "zh-CN-YunjianNeural",
		Name:        "云健 · 沉郁旁白",
		Description: "铿锵有力，战事推演与高对抗话题深度旁白",
		Tag:         "纪实 · 战事旁白",
	},
	{
		ID:          "zh-CN-XiaoxiaoNeural",
		Name:        "晓晓 · 清澈知性",
		Description: "温和自然，随身随听日常研读与知识速览",
		Tag:         "温和 · 知识速览",
	},
}

// NormalizeVoice 强制校验并归一化音色参数，作为所有管理员与访客音频入口的统一安全边界，
// 彻底阻断非法参数与缓存路径拼接穿越（例如 ../../evil）。
func NormalizeVoice(voice string) (string, error) {
	v := strings.TrimSpace(voice)
	if v == "" {
		return defaultListenVoice, nil
	}
	if !ttsSafeVoiceRe.MatchString(v) {
		return "", ErrInvalidVoice
	}
	for _, option := range AvailableVoices {
		if option.ID == v {
			return v, nil
		}
	}
	return "", ErrInvalidVoice
}

type TTSManager struct {
	cacheDir      string
	maxCacheBytes int64
	provider      TTSProvider
	mu            sync.Mutex
	sfGroup       singleflight.Group
	sem           chan struct{}
	pruneMu       sync.Mutex
	onMetric      func(provider, result string)
	baseCtx       context.Context
	cancel        context.CancelFunc
}

func NewTTSManager(stateDir string) *TTSManager {
	return NewTTSManagerWithConfig(stateDir, defaultMaxAudioCacheMB, TTSConfig{})
}

func NewTTSManagerWithLimit(stateDir string, maxCacheMB int) *TTSManager {
	return NewTTSManagerWithConfig(stateDir, maxCacheMB, TTSConfig{})
}

func NewTTSManagerWithConfig(stateDir string, maxCacheMB int, ttsCfg TTSConfig) *TTSManager {
	return NewTTSManagerWithContext(context.Background(), stateDir, maxCacheMB, ttsCfg)
}

func NewTTSManagerWithContext(parent context.Context, stateDir string, maxCacheMB int, ttsCfg TTSConfig) *TTSManager {
	if parent == nil {
		parent = context.Background()
	}
	if maxCacheMB <= 0 {
		maxCacheMB = defaultMaxAudioCacheMB
	}
	cacheDir := filepath.Join(stateDir, "audio_cache")
	_ = os.MkdirAll(cacheDir, 0755)
	ctx, cancel := context.WithCancel(parent)
	tm := &TTSManager{
		cacheDir:      cacheDir,
		maxCacheBytes: int64(maxCacheMB) * 1024 * 1024,
		provider:      BuildTTSProvider(ttsCfg),
		sem:           make(chan struct{}, maxConcurrentTTSJobs),
		baseCtx:       ctx,
		cancel:        cancel,
	}
	initMaxBytes := tm.maxCacheBytes
	go tm.pruneCacheWithLimit(initMaxBytes)
	return tm
}

func (tm *TTSManager) Close() {
	if tm != nil && tm.cancel != nil {
		tm.cancel()
	}
}

func (tm *TTSManager) baseContext() context.Context {
	if tm != nil && tm.baseCtx != nil {
		return tm.baseCtx
	}
	return context.Background()
}

func (tm *TTSManager) SetProvider(p TTSProvider) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	if p == nil {
		tm.provider = &DisabledTTSProvider{}
		return
	}
	tm.provider = p
}

func (tm *TTSManager) getProvider() TTSProvider {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	if tm.provider == nil {
		return &DisabledTTSProvider{}
	}
	return tm.provider
}

func (tm *TTSManager) IsAvailable() bool {
	if tm == nil {
		return false
	}
	return tm.getProvider().Available()
}

func (tm *TTSManager) ProviderName() string {
	if tm == nil {
		return "disabled"
	}
	return tm.getProvider().Name()
}

func (tm *TTSManager) recordMetric(provider, result string) {
	if tm != nil && tm.onMetric != nil {
		tm.onMetric(provider, result)
	}
}

func (tm *TTSManager) pruneCache() {
	tm.pruneCacheWithLimit(tm.maxCacheBytes)
}

func (tm *TTSManager) pruneCacheWithLimit(maxCacheBytes int64) {
	tm.pruneMu.Lock()
	defer tm.pruneMu.Unlock()

	entries, err := os.ReadDir(tm.cacheDir)
	if err != nil {
		return
	}

	type cachedAudio struct {
		path    string
		size    int64
		modTime time.Time
	}

	var files []cachedAudio
	var totalSize int64
	now := time.Now()

	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		fullPath := filepath.Join(tm.cacheDir, e.Name())
		// 清理超过 1 小时的孤立临时文件
		if strings.Contains(e.Name(), ".tmp.") {
			if now.Sub(info.ModTime()) > time.Hour {
				_ = os.Remove(fullPath)
			}
			continue
		}
		if !strings.HasSuffix(e.Name(), ".mp3") {
			continue
		}
		totalSize += info.Size()
		files = append(files, cachedAudio{
			path:    fullPath,
			size:    info.Size(),
			modTime: info.ModTime(),
		})
	}

	if totalSize <= maxCacheBytes {
		return
	}

	// 按修改时间升序删除最旧音频，回落至上限的 80%
	sort.Slice(files, func(i, j int) bool {
		return files[i].modTime.Before(files[j].modTime)
	})
	targetBytes := maxCacheBytes * 80 / 100
	for _, f := range files {
		if totalSize <= targetBytes {
			break
		}
		if err := os.Remove(f.path); err == nil {
			totalSize -= f.size
		}
	}
}

// extractInlineSpeechText 从 goldmark AST 节点中安全提取口语纯文本（自动剔除图片、原始 HTML 与语法标记）
func extractInlineSpeechText(n ast.Node, source []byte) string {
	var b strings.Builder
	_ = ast.Walk(n, func(curr ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch v := curr.(type) {
		case *ast.Image, *ast.RawHTML, *ast.HTMLBlock:
			return ast.WalkSkipChildren, nil
		case *ast.CodeSpan:
			for c := v.FirstChild(); c != nil; c = c.NextSibling() {
				if t, ok := c.(*ast.Text); ok {
					b.Write(t.Segment.Value(source))
				}
			}
			return ast.WalkSkipChildren, nil
		case *ast.AutoLink:
			b.Write(v.Label(source))
			return ast.WalkSkipChildren, nil
		case *ast.String:
			b.Write(v.Value)
		case *ast.Text:
			b.Write(v.Segment.Value(source))
			if v.HardLineBreak() || v.SoftLineBreak() {
				b.WriteByte(' ')
			}
		}
		return ast.WalkContinue, nil
	})
	return strings.TrimSpace(ttsReMultiSpaces.ReplaceAllString(b.String(), " "))
}

func endsWithSpeechPunct(s string) bool {
	if s == "" {
		return false
	}
	for _, suffix := range []string{"。", "！", "？", ".", "!", "?", "；", ";", "：", ":"} {
		if strings.HasSuffix(s, suffix) {
			return true
		}
	}
	return false
}

// sanitizeMarkdownForSpeech 基于 goldmark AST 清理技术文档与 GFM 标记，转化为适合人类听觉自然停顿的口语文本
func sanitizeMarkdownForSpeech(content string) string {
	_, _, body := parseMarkdownFrontmatter(content)
	source := []byte(body)
	doc := ttsMarkdown.Parser().Parse(text.NewReader(source))

	var result []string
	_ = ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch node := n.(type) {
		case *ast.FencedCodeBlock, *ast.CodeBlock:
			result = append(result, "[此处为代码块]")
			return ast.WalkSkipChildren, nil
		case *ast.HTMLBlock, *ast.ThematicBreak:
			return ast.WalkSkipChildren, nil
		case *ast.Heading:
			heading := extractInlineSpeechText(node, source)
			if heading != "" {
				if !endsWithSpeechPunct(heading) {
					heading += "。"
				}
				result = append(result, heading)
			}
			return ast.WalkSkipChildren, nil
		case *extast.TableHeader, *extast.TableRow:
			var cols []string
			for cell := node.FirstChild(); cell != nil; cell = cell.NextSibling() {
				ct := extractInlineSpeechText(cell, source)
				if ct != "" {
					cols = append(cols, ct)
				}
			}
			if len(cols) > 0 {
				result = append(result, strings.Join(cols, "，")+"。")
			}
			return ast.WalkSkipChildren, nil
		case *ast.Paragraph, *ast.TextBlock:
			txt := extractInlineSpeechText(node, source)
			txt = strings.TrimSpace(ttsReAlertMarker.ReplaceAllString(txt, ""))
			if txt != "" {
				result = append(result, txt)
			}
			return ast.WalkSkipChildren, nil
		}
		return ast.WalkContinue, nil
	})

	cleaned := strings.Join(result, "\n\n")
	cleaned = ttsReMultiSpaces.ReplaceAllString(cleaned, " ")
	return strings.TrimSpace(cleaned)
}

const maxTTSSpeechRunes = 200000

func (tm *TTSManager) cacheIdentity() (providerName, model string) {
	provider := tm.getProvider()
	if provider == nil {
		return "disabled", ""
	}
	providerName = provider.Name()
	if mp, ok := provider.(interface{ Model() string }); ok {
		model = mp.Model()
	}
	return providerName, model
}

func (tm *TTSManager) getAudioCachePath(repoID, relPath, voice string, modTime int64) string {
	safeVoice := "default"
	if normalized, err := NormalizeVoice(voice); err == nil {
		safeVoice = normalized
	}
	canonRel := filepath.ToSlash(filepath.Clean(filepath.FromSlash(relPath)))
	providerName, model := tm.cacheIdentity()
	h := sha256.New()
	_, _ = h.Write([]byte(fmt.Sprintf("%s:%s:%s:%s:%s:%d", providerName, model, repoID, canonRel, safeVoice, modTime)))
	hashStr := fmt.Sprintf("%x", h.Sum(nil))[:20]
	return filepath.Join(tm.cacheDir, fmt.Sprintf("%s_%s.mp3", hashStr, safeVoice))
}

var (
	ttsAvailOnce sync.Once
	ttsAvailable bool
)

// IsTTSAvailable 探测当前运行环境是否具备 edge-tts 合成能力（结果缓存，零运行时开销）
func IsTTSAvailable() bool {
	ttsAvailOnce.Do(func() {
		if _, err := exec.LookPath("edge-tts"); err == nil {
			ttsAvailable = true
			return
		}
		home, _ := os.UserHomeDir()
		if _, err := os.Stat(filepath.Join(home, ".local", "bin", "edge-tts")); err == nil {
			ttsAvailable = true
			return
		}
		if p, err := exec.LookPath("python3"); err == nil {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			if err := exec.CommandContext(ctx, p, "-c", "import edge_tts").Run(); err == nil {
				ttsAvailable = true
			}
		}
	})
	return ttsAvailable
}

func findEdgeTTSCommand() (string, []string) {
	// 1. 优先检查 PATH 中的 edge-tts
	if p, err := exec.LookPath("edge-tts"); err == nil {
		return p, nil
	}
	// 2. 检查 ~/.local/bin/edge-tts
	home, _ := os.UserHomeDir()
	candidate := filepath.Join(home, ".local", "bin", "edge-tts")
	if _, err := os.Stat(candidate); err == nil {
		return candidate, nil
	}
	// 3. 回退至 python3 -m edge_tts
	if p, err := exec.LookPath("python3"); err == nil {
		return p, []string{"-m", "edge_tts"}
	}
	return "edge-tts", nil
}

// Synthesize 异步/防并发单飞生成文档音频
func (tm *TTSManager) Synthesize(ctx context.Context, repoID, relPath, voice string, modTime int64, rawMarkdown string) (string, error) {
	safeVoice, err := NormalizeVoice(voice)
	if err != nil {
		return "", err
	}
	voice = safeVoice

	cacheFile := tm.getAudioCachePath(repoID, relPath, voice, modTime)

	// 1. 检查是否存在有效缓存（命中时刷新 mtime 以近似 LRU，避免高频重听音频被误淘汰）
	if fi, err := os.Stat(cacheFile); err == nil && fi.Size() > 1024 {
		now := time.Now()
		_ = os.Chtimes(cacheFile, now, now)
		tm.recordMetric(tm.ProviderName(), "cache_hit")
		return cacheFile, nil
	}

	provider := tm.getProvider()
	if !provider.Available() {
		tm.recordMetric(provider.Name(), "unavailable")
		return "", ErrTTSUnavailable
	}

	// 2. 官方 singleflight 单飞互斥：挂接服务级生命周期上下文，既避免单个请求断开连坐其他等待者，又确保 SIGTERM 立刻终止在途合成
	canonRel := filepath.ToSlash(filepath.Clean(filepath.FromSlash(relPath)))
	providerName, model := tm.cacheIdentity()
	cacheKey := fmt.Sprintf("%s:%s:%s:%s:%s:%d", providerName, model, repoID, canonRel, voice, modTime)
	synthTimeout := 5 * time.Minute
	if dl, ok := ctx.Deadline(); ok {
		if rem := time.Until(dl); rem > 0 && rem < synthTimeout {
			synthTimeout = rem
		}
	}
	var isLeader atomic.Bool
	ch := tm.sfGroup.DoChan(cacheKey, func() (any, error) {
		isLeader.Store(true)
		synthCtx, cancel := context.WithTimeout(tm.baseContext(), synthTimeout)
		defer cancel()

		// 3. 规整文本并执行长度上限保护，避免超长文档拖死合成进程
		speechText := sanitizeMarkdownForSpeech(rawMarkdown)
		if strings.TrimSpace(speechText) == "" {
			return "", fmt.Errorf("document has no readable text for TTS")
		}
		if rs := []rune(speechText); len(rs) > maxTTSSpeechRunes {
			return "", fmt.Errorf("document speech text exceeds maximum length (%d runes)", maxTTSSpeechRunes)
		}

		// 3.5 全局并发槽位控制，防止高并发触发大量合成任务耗尽资源
		select {
		case tm.sem <- struct{}{}:
			defer func() { <-tm.sem }()
		case <-synthCtx.Done():
			return "", synthCtx.Err()
		}

		// 获取并发槽位后再次检查缓存
		if fi, err := os.Stat(cacheFile); err == nil && fi.Size() > 1024 {
			tm.recordMetric(provider.Name(), "cache_hit")
			return cacheFile, nil
		}

		// 4. 调用当前配置后端生成音频至临时文件
		tmpFile := cacheFile + ".tmp." + fmt.Sprintf("%d", time.Now().UnixNano())
		defer func() {
			_ = os.Remove(tmpFile)
		}()

		if err := provider.SynthesizeToFile(synthCtx, speechText, voice, tmpFile); err != nil {
			tm.recordMetric(provider.Name(), "error")
			slog.Warn("tts synthesis failed", "provider", provider.Name(), "path", relPath, "voice", voice, "error", err)
			return "", err
		}

		// 5. 校验临时文件并原子替换
		fi, err := os.Stat(tmpFile)
		if err != nil || fi.Size() < 1024 {
			tm.recordMetric(provider.Name(), "error")
			return "", fmt.Errorf("tts provider generated empty or truncated audio file")
		}

		if err := os.Rename(tmpFile, cacheFile); err != nil {
			tm.recordMetric(provider.Name(), "error")
			return "", fmt.Errorf("failed to save audio cache: %w", err)
		}

		tm.recordMetric(provider.Name(), "ok")
		go tm.pruneCache()
		slog.Info("tts audio synthesized", "provider", provider.Name(), "path", relPath, "voice", voice, "bytes", fi.Size())
		return cacheFile, nil
	})

	select {
	case res := <-ch:
		if res.Err != nil {
			return "", res.Err
		}
		if res.Shared && !isLeader.Load() {
			tm.recordMetric(provider.Name(), "singleflight_hit")
		}
		return res.Val.(string), nil
	case <-ctx.Done():
		return "", ctx.Err()
	}
}
