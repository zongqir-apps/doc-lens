package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"
	"unicode/utf8"
)

// TTSProvider 抽象跨环境语音合成后端（支持标准 OpenAI 兼容 HTTP TTS、本机 edge-tts CLI 与禁用降级）
type TTSProvider interface {
	Name() string
	Available() bool
	SynthesizeToFile(ctx context.Context, text, voice, outPath string) error
}

// BuildTTSProvider 根据配置与当前运行环境选择最佳 TTS 后端
func BuildTTSProvider(cfg TTSConfig) TTSProvider {
	mode := strings.ToLower(strings.TrimSpace(cfg.Provider))
	switch mode {
	case "disabled", "none", "off":
		return &DisabledTTSProvider{}
	case "openai", "http":
		return NewOpenAICompatTTSProvider(cfg)
	case "edge-cli", "edge":
		return &EdgeCLITTSProvider{}
	default: // "auto" or ""
		if strings.TrimSpace(cfg.APIBase) != "" {
			return NewOpenAICompatTTSProvider(cfg)
		}
		cli := &EdgeCLITTSProvider{}
		if cli.Available() {
			return cli
		}
		return &DisabledTTSProvider{}
	}
}

type DisabledTTSProvider struct{}

func (p *DisabledTTSProvider) Name() string    { return "disabled" }
func (p *DisabledTTSProvider) Available() bool { return false }
func (p *DisabledTTSProvider) SynthesizeToFile(context.Context, string, string, string) error {
	return errors.New("tts provider is disabled or unavailable")
}

// EdgeCLITTSProvider 调用上游维护的 edge-tts CLI（或 python3 -m edge_tts）
type EdgeCLITTSProvider struct{}

func (p *EdgeCLITTSProvider) Name() string    { return "edge-cli" }
func (p *EdgeCLITTSProvider) Available() bool { return IsTTSAvailable() }

func (p *EdgeCLITTSProvider) SynthesizeToFile(ctx context.Context, speechText, voice, outPath string) error {
	cmdPath, extraArgs := findEdgeTTSCommand()
	args := append(append([]string(nil), extraArgs...), "--voice", voice, "--file", "-", "--write-media", outPath)

	ttsCmd := exec.CommandContext(ctx, cmdPath, args...)
	stdin, err := ttsCmd.StdinPipe()
	if err != nil {
		return fmt.Errorf("failed to open stdin pipe: %w", err)
	}

	go func() {
		defer stdin.Close()
		_, _ = io.WriteString(stdin, speechText)
	}()

	output, err := ttsCmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("edge-tts synthesis failed: %w (%s)", err, strings.TrimSpace(string(output)))
	}
	return nil
}

// OpenAICompatTTSProvider 兼容 OpenAI /v1/audio/speech 协议的纯 Go HTTP 合成器
// 可无缝对接 OpenAI、Azure、SiliconFlow、Kokoro-FastAPI、FishSpeech、OpenedAI-Speech 等工业级服务
type OpenAICompatTTSProvider struct {
	endpoint string
	apiKey   string
	model    string
	voiceMap map[string]string
	client   *http.Client
}

var defaultOpenAIVoiceMap = map[string]string{
	"zh-CN-YunyangNeural":  "onyx",
	"zh-CN-YunxiNeural":    "echo",
	"zh-CN-YunjianNeural":  "fable",
	"zh-CN-XiaoxiaoNeural": "nova",
}

func resolveOpenAISpeechEndpoint(apiBase string) string {
	base := strings.TrimRight(strings.TrimSpace(apiBase), "/")
	if base == "" {
		return ""
	}
	if strings.HasSuffix(base, "/audio/speech") {
		return base
	}
	return base + "/audio/speech"
}

func NewOpenAICompatTTSProvider(cfg TTSConfig) *OpenAICompatTTSProvider {
	model := strings.TrimSpace(cfg.Model)
	if model == "" {
		model = "tts-1"
	}
	vm := make(map[string]string, len(defaultOpenAIVoiceMap)+len(cfg.VoiceMap))
	for k, v := range defaultOpenAIVoiceMap {
		vm[k] = v
	}
	for k, v := range cfg.VoiceMap {
		if strings.TrimSpace(v) != "" {
			vm[k] = strings.TrimSpace(v)
		}
	}
	return &OpenAICompatTTSProvider{
		endpoint: resolveOpenAISpeechEndpoint(cfg.APIBase),
		apiKey:   strings.TrimSpace(cfg.APIKey),
		model:    model,
		voiceMap: vm,
		client:   &http.Client{Timeout: 3 * time.Minute},
	}
}

func (p *OpenAICompatTTSProvider) Name() string { return "openai" }

func (p *OpenAICompatTTSProvider) Available() bool {
	return p != nil && p.endpoint != ""
}

func (p *OpenAICompatTTSProvider) mapVoice(voice string) string {
	if mapped, ok := p.voiceMap[voice]; ok && mapped != "" {
		return mapped
	}
	return "alloy"
}

// splitSpeechChunks 按自然段/句边界将长文拆分为适合单次 HTTP TTS 请求的块，避免触达接口长度限制
func splitSpeechChunks(text string, maxRunes int) []string {
	if maxRunes <= 0 {
		maxRunes = 3600
	}
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return nil
	}
	if utf8.RuneCountInString(trimmed) <= maxRunes {
		return []string{trimmed}
	}

	paragraphs := strings.Split(trimmed, "\n")
	var chunks []string
	var cur strings.Builder
	curRunes := 0

	flush := func() {
		if cur.Len() > 0 {
			if s := strings.TrimSpace(cur.String()); s != "" {
				chunks = append(chunks, s)
			}
			cur.Reset()
			curRunes = 0
		}
	}

	for _, para := range paragraphs {
		para = strings.TrimSpace(para)
		if para == "" {
			continue
		}
		pRunes := utf8.RuneCountInString(para)
		if pRunes <= maxRunes {
			if curRunes > 0 && curRunes+1+pRunes > maxRunes {
				flush()
			}
			if cur.Len() > 0 {
				cur.WriteByte('\n')
				curRunes++
			}
			cur.WriteString(para)
			curRunes += pRunes
			continue
		}

		// 超长单段按 rune 切片兜底切分，优先在句末标点断开
		flush()
		rs := []rune(para)
		for len(rs) > 0 {
			if len(rs) <= maxRunes {
				chunks = append(chunks, strings.TrimSpace(string(rs)))
				break
			}
			cut := maxRunes
			for i := maxRunes - 1; i >= maxRunes/2; i-- {
				switch rs[i] {
				case '。', '！', '？', '.', '!', '?', '；', ';':
					cut = i + 1
					i = 0 // break inner loop
				}
			}
			part := strings.TrimSpace(string(rs[:cut]))
			if part != "" {
				chunks = append(chunks, part)
			}
			rs = rs[cut:]
		}
	}
	flush()
	return chunks
}

// stripLeadingID3v2 在拼接多段 MP3 时剔除后续分段头部的 ID3v2 标签，保持播放器时长/Seek 一致
func stripLeadingID3v2(data []byte) []byte {
	if len(data) < 10 || string(data[:3]) != "ID3" {
		return data
	}
	size := int(data[6]&0x7f)<<21 | int(data[7]&0x7f)<<14 | int(data[8]&0x7f)<<7 | int(data[9]&0x7f)
	offset := 10 + size
	if offset >= len(data) {
		return data
	}
	return data[offset:]
}

func (p *OpenAICompatTTSProvider) SynthesizeToFile(ctx context.Context, speechText, voice, outPath string) error {
	if !p.Available() {
		return errors.New("openai tts endpoint is not configured")
	}
	chunks := splitSpeechChunks(speechText, 3600)
	if len(chunks) == 0 {
		return errors.New("empty speech text")
	}

	outFile, err := os.OpenFile(outPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
	if err != nil {
		return fmt.Errorf("failed to create temp audio file: %w", err)
	}
	defer outFile.Close()

	providerVoice := p.mapVoice(voice)
	for i, chunk := range chunks {
		payload := map[string]any{
			"model":           p.model,
			"input":           chunk,
			"voice":           providerVoice,
			"response_format": "mp3",
		}
		bodyBytes, err := json.Marshal(payload)
		if err != nil {
			return err
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.endpoint, bytes.NewReader(bodyBytes))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		if p.apiKey != "" {
			req.Header.Set("Authorization", "Bearer "+p.apiKey)
		}

		resp, err := p.client.Do(req)
		if err != nil {
			return fmt.Errorf("tts http request failed: %w", err)
		}
		audioBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, 50*1024*1024))
		resp.Body.Close()
		if readErr != nil {
			return fmt.Errorf("tts response read failed: %w", readErr)
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			msg := strings.TrimSpace(string(audioBytes))
			if len(msg) > 200 {
				msg = msg[:200]
			}
			return fmt.Errorf("tts http provider returned %d: %s", resp.StatusCode, msg)
		}
		if i > 0 {
			audioBytes = stripLeadingID3v2(audioBytes)
		}
		if _, err := outFile.Write(audioBytes); err != nil {
			return fmt.Errorf("failed to write audio chunk: %w", err)
		}
	}
	return outFile.Close()
}
