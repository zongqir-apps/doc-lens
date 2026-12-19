package main

import (
	"fmt"
	"math"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// parseMarkdownFrontmatter 使用 gopkg.in/yaml.v3 完整解析 Markdown 顶部 YAML Frontmatter（支持多行标量、嵌套对象、引号冒号与日期）。
// 返回规范化后的 JSON 安全 map、原始 YAML 文本以及剥离 Frontmatter 后的正文。
func parseMarkdownFrontmatter(markdown string) (map[string]any, string, string) {
	if markdown == "" {
		return nil, "", ""
	}
	trimmed := strings.TrimPrefix(markdown, "\uFEFF")
	var openLen int
	if strings.HasPrefix(trimmed, "---\r\n") {
		openLen = 5
	} else if strings.HasPrefix(trimmed, "---\n") {
		openLen = 4
	} else {
		return nil, "", markdown
	}

	rest := trimmed[openLen:]
	// 逐行查找独立闭合分隔符 --- 或 ...
	pos := 0
	rawEnd := -1
	bodyStart := -1
	for pos <= len(rest) {
		nl := strings.IndexByte(rest[pos:], '\n')
		var line string
		var nextPos int
		if nl == -1 {
			line = rest[pos:]
			nextPos = len(rest) + 1
		} else {
			line = rest[pos : pos+nl]
			nextPos = pos + nl + 1
		}
		cleanLine := strings.TrimRight(line, "\r")
		if cleanLine == "---" || cleanLine == "..." {
			rawEnd = pos
			if nl == -1 {
				bodyStart = len(rest)
			} else {
				bodyStart = nextPos
			}
			break
		}
		if nl == -1 {
			break
		}
		pos = nextPos
	}

	if rawEnd < 0 {
		return nil, "", markdown
	}

	rawYaml := strings.TrimRight(rest[:rawEnd], "\r\n")
	body := rest[bodyStart:]
	if strings.TrimSpace(rawYaml) == "" {
		return nil, "", markdown
	}

	var parsed map[string]any
	if err := yaml.Unmarshal([]byte(rawYaml), &parsed); err != nil || len(parsed) == 0 {
		return nil, "", markdown
	}

	normalized := make(map[string]any, len(parsed))
	for k, v := range parsed {
		normalized[k] = normalizeYamlValue(v)
	}
	return normalized, rawYaml, body
}

func normalizeYamlValue(v any) any {
	switch val := v.(type) {
	case float64:
		if math.IsNaN(val) || math.IsInf(val, 0) {
			return nil
		}
		return val
	case time.Time:
		if val.Hour() == 0 && val.Minute() == 0 && val.Second() == 0 && val.Nanosecond() == 0 {
			return val.Format("2006-01-02")
		}
		return val.Format(time.RFC3339)
	case []any:
		out := make([]any, len(val))
		for i, item := range val {
			out[i] = normalizeYamlValue(item)
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(val))
		for k, item := range val {
			out[k] = normalizeYamlValue(item)
		}
		return out
	case map[any]any:
		out := make(map[string]any, len(val))
		for k, item := range val {
			out[fmt.Sprint(k)] = normalizeYamlValue(item)
		}
		return out
	default:
		return val
	}
}
