package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	extast "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/text"
)

var (
	ttsMarkdown      = goldmark.New(goldmark.WithExtensions(extension.GFM))
	ttsReAlertMarker = regexp.MustCompile(`^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*`)
	ttsReMultiSpaces = regexp.MustCompile(`[ \t]+`)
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

type TTSManager struct {
	cacheDir      string
	maxCacheBytes int64
	mu            sync.Mutex
	active        map[string]chan struct{}
	sem           chan struct{}
	pruneMu       sync.Mutex
}

func NewTTSManager(stateDir string) *TTSManager {
	return NewTTSManagerWithLimit(stateDir, defaultMaxAudioCacheMB)
}

func NewTTSManagerWithLimit(stateDir string, maxCacheMB int) *TTSManager {
	if maxCacheMB <= 0 {
		maxCacheMB = defaultMaxAudioCacheMB
	}
	cacheDir := filepath.Join(stateDir, "audio_cache")
	_ = os.MkdirAll(cacheDir, 0755)
	tm := &TTSManager{
		cacheDir:      cacheDir,
		maxCacheBytes: int64(maxCacheMB) * 1024 * 1024,
		active:        make(map[string]chan struct{}),
		sem:           make(chan struct{}, maxConcurrentTTSJobs),
	}
	go tm.pruneCache()
	return tm
}

func (tm *TTSManager) pruneCache() {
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

	if totalSize <= tm.maxCacheBytes {
		return
	}

	// 按修改时间升序删除最旧音频，回落至上限的 80%
	sort.Slice(files, func(i, j int) bool {
		return files[i].modTime.Before(files[j].modTime)
	})
	targetBytes := tm.maxCacheBytes * 80 / 100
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

func (tm *TTSManager) getAudioCachePath(repoID, relPath, voice string, modTime int64) string {
	h := sha256.New()
	_, _ = h.Write([]byte(fmt.Sprintf("%s:%s:%s:%d", repoID, relPath, voice, modTime)))
	hashStr := fmt.Sprintf("%x", h.Sum(nil))[:20]
	return filepath.Join(tm.cacheDir, fmt.Sprintf("%s_%s.mp3", hashStr, voice))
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
	if voice == "" {
		voice = "zh-CN-YunyangNeural"
	}

	cacheFile := tm.getAudioCachePath(repoID, relPath, voice, modTime)

	// 1. 检查是否存在有效缓存（命中时刷新 mtime 以近似 LRU，避免高频重听音频被误淘汰）
	if fi, err := os.Stat(cacheFile); err == nil && fi.Size() > 1024 {
		now := time.Now()
		_ = os.Chtimes(cacheFile, now, now)
		return cacheFile, nil
	}

	// 2. 单飞互斥：同一篇文档同一版本同一音色同时只能有一个进程在生成
	cacheKey := fmt.Sprintf("%s:%s:%s:%d", repoID, relPath, voice, modTime)
	tm.mu.Lock()
	waitCh, inProgress := tm.active[cacheKey]
	if inProgress {
		tm.mu.Unlock()
		select {
		case <-waitCh:
			// 上一个协程完成，直接返回生成好的缓存文件
			if fi, err := os.Stat(cacheFile); err == nil && fi.Size() > 1024 {
				return cacheFile, nil
			}
			return "", fmt.Errorf("audio generation finished but file invalid")
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}

	waitCh = make(chan struct{})
	tm.active[cacheKey] = waitCh
	tm.mu.Unlock()

	defer func() {
		tm.mu.Lock()
		delete(tm.active, cacheKey)
		close(waitCh)
		tm.mu.Unlock()
	}()

	// 3. 规整文本
	speechText := sanitizeMarkdownForSpeech(rawMarkdown)
	if strings.TrimSpace(speechText) == "" {
		return "", fmt.Errorf("document has no readable text for TTS")
	}

	// 3.5 全局并发槽位控制，防止高并发触发大量 edge-tts 子进程耗尽资源
	select {
	case tm.sem <- struct{}{}:
		defer func() { <-tm.sem }()
	case <-ctx.Done():
		return "", ctx.Err()
	}

	// 获取并发槽位后再次检查缓存
	if fi, err := os.Stat(cacheFile); err == nil && fi.Size() > 1024 {
		return cacheFile, nil
	}

	// 4. 调用 edge-tts 生成音频至临时文件
	tmpFile := cacheFile + ".tmp." + fmt.Sprintf("%d", time.Now().UnixNano())
	defer func() {
		_ = os.Remove(tmpFile)
	}()

	cmdPath, extraArgs := findEdgeTTSCommand()
	args := append(extraArgs, "--voice", voice, "--file", "-", "--write-media", tmpFile)

	ttsCmd := exec.CommandContext(ctx, cmdPath, args...)
	stdin, err := ttsCmd.StdinPipe()
	if err != nil {
		return "", fmt.Errorf("failed to open stdin pipe: %w", err)
	}

	go func() {
		defer stdin.Close()
		_, _ = io.WriteString(stdin, speechText)
	}()

	output, err := ttsCmd.CombinedOutput()
	if err != nil {
		log.Printf("[TTS] edge-tts error: %v, output: %s", err, string(output))
		return "", fmt.Errorf("edge-tts synthesis failed: %v", err)
	}

	// 5. 校验临时文件并原子替换
	fi, err := os.Stat(tmpFile)
	if err != nil || fi.Size() < 1024 {
		return "", fmt.Errorf("edge-tts generated empty or truncated audio file")
	}

	if err := os.Rename(tmpFile, cacheFile); err != nil {
		return "", fmt.Errorf("failed to save audio cache: %w", err)
	}

	go tm.pruneCache()
	log.Printf("[TTS] Successfully synthesized: %s (voice: %s, size: %d bytes)", relPath, voice, fi.Size())
	return cacheFile, nil
}
