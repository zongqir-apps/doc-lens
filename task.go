package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
)

type Task struct {
	ID         string    `json:"id"`
	Type       string    `json:"type"`                  // "new" | "draft" | "append" | "modify" | "explain"
	Status     string    `json:"status"`                // "queued" | "running" | "completed" | "failed"
	Prompt     string    `json:"prompt"`                // 持久化存储的前 500 字符摘要
	FullPrompt string    `json:"full_prompt,omitempty"` // 完整 Prompt (最大 5000 字符)，供重试与回填编辑
	RepoID     string    `json:"repo_id"`
	RepoName   string    `json:"repo_name"`
	TargetFile string    `json:"target_file"` // 关联的参考/修改文档路径（相对路径）
	OutputFile string    `json:"output_file"` // 最终生成或修改后的前端直达路由
	CreatedAt  time.Time `json:"created_at"`
	StartedAt  time.Time `json:"started_at,omitempty"`
	EndedAt    time.Time `json:"ended_at,omitempty"`
	ExitCode   int       `json:"exit_code"`
	ErrorMsg   string    `json:"error_msg,omitempty"`
	LogFile    string    `json:"log_file"`
	rawPrompt  string    // 内存中保留的完整 Prompt (最大 5000 字符)，供 Worker 执行
}

var taskDatePrefixRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}-`)

const maxTaskHistory = 100

type TaskManager struct {
	mu       sync.RWMutex
	saveMu   sync.Mutex
	tasks    []*Task
	cancels  map[string]context.CancelFunc
	queue    chan *Task
	stateDir string
	cfg      *Config
	rm       *RepoManager
	tts      *TTSManager
}

func NewTaskManager(cfg *Config, rm *RepoManager, tts *TTSManager) *TaskManager {
	maxQueue := cfg.AI.MaxQueue
	if maxQueue <= 0 {
		maxQueue = 10
	}
	if maxQueue > 100 {
		maxQueue = 100
	}
	tm := &TaskManager{
		tasks:    make([]*Task, 0),
		cancels:  make(map[string]context.CancelFunc),
		queue:    make(chan *Task, maxQueue),
		stateDir: cfg.StateDir,
		cfg:      cfg,
		rm:       rm,
		tts:      tts,
	}

	_ = os.MkdirAll(filepath.Join(tm.stateDir, "logs"), 0755)
	tm.loadTasks()

	// 启动后台单并发 Worker
	go tm.workerLoop()

	return tm
}

func (tm *TaskManager) tasksFile() string {
	return filepath.Join(tm.stateDir, "tasks.json")
}

func (tm *TaskManager) loadTasks() {
	data, err := os.ReadFile(tm.tasksFile())
	if err != nil {
		return
	}
	var loaded []*Task
	if err := json.Unmarshal(data, &loaded); err == nil {
		tm.tasks = loaded
		// 如果上次意外断电导致 running 状态，标记为 failed
		for _, t := range tm.tasks {
			// 如果因为意外断电或服务升级重启，先自动校验是否实际已完成并落盘
			if t.Status == "running" || t.Status == "queued" || (t.Status == "failed" && t.ErrorMsg == "service restarted while task was in progress") {
				recovered := false
				if tm.rm != nil && t.RepoID != "" {
					if repo, err := tm.rm.GetRepoByID(t.RepoID); err == nil {
						out := tm.detectOutputFile(repo, t, t.StartedAt)
						if out != "" {
							fullPath := filepath.Join(repo.Path, out)
							if fi, err := os.Stat(fullPath); err == nil && fi.ModTime().After(t.StartedAt.Add(-10*time.Second)) {
								cleanPrefix := "/" + strings.Trim(repo.RoutePrefix, "/")
								t.Status = "completed"
								t.OutputFile = cleanPrefix + "/" + strings.TrimPrefix(out, "/")
								t.TargetFile = out
								t.ErrorMsg = ""
								if t.EndedAt.IsZero() {
									t.EndedAt = fi.ModTime()
								}
								tm.rm.InvalidateCache(t.RepoID)
								recovered = true
							}
						}
					}
				}
				if !recovered {
					t.Status = "failed"
					t.ErrorMsg = "服务重启导致任务中断"
					if t.EndedAt.IsZero() {
						t.EndedAt = time.Now()
					}
				}
			}
			// 自动回填 FullPrompt（兼容旧版本历史数据或从日志首部提取）
			if t.FullPrompt == "" {
				if t.LogFile != "" {
					if data, err := os.ReadFile(t.LogFile); err == nil {
						str := string(data)
						idx1 := strings.Index(str, "\nPrompt: ")
						if idx1 != -1 {
							idx1 += len("\nPrompt: ")
							idx2 := strings.Index(str[idx1:], "\n===============================")
							if idx2 != -1 {
								t.FullPrompt = strings.TrimSpace(str[idx1 : idx1+idx2])
							}
						}
					}
				}
				if t.FullPrompt == "" {
					t.FullPrompt = t.Prompt
				}
			}
			t.rawPrompt = t.FullPrompt

			// 防御性截断，避免历史 tasks.json 膨胀导致启动 OOM
			if rPrompt := []rune(t.Prompt); len(rPrompt) > 500 {
				t.Prompt = string(rPrompt[:500]) + "..."
			}
			// 自动回填或矫正已完成任务的 OutputFile（修复历史误判为 AGENTS.md / README.md / index.html 的路线）
			isMetaOutput := (t.Type == "new" || t.Type == "draft") && isMetaDoc(filepath.Base(t.OutputFile))
			if t.Status == "completed" && (t.OutputFile == "" || isMetaOutput) && tm.rm != nil && t.RepoID != "" {
				if repo, err := tm.rm.GetRepoByID(t.RepoID); err == nil {
					out := tm.detectOutputFile(repo, t, t.StartedAt)
					if out != "" {
						cleanPrefix := "/" + strings.Trim(repo.RoutePrefix, "/")
						t.OutputFile = cleanPrefix + "/" + strings.TrimPrefix(out, "/")
						if t.TargetFile == "" || isMetaDoc(filepath.Base(t.TargetFile)) {
							t.TargetFile = out
						}
					} else if isMetaOutput {
						t.OutputFile = ""
					}
				}
			}
		}
		// 持久化更新后的任务状态与路径
		tm.saveTasks()
	}
}

func (tm *TaskManager) saveTasks() {
	tm.mu.RLock()
	snapshot := make([]Task, len(tm.tasks))
	for i, t := range tm.tasks {
		if t != nil {
			snapshot[i] = *t
		}
	}
	tm.mu.RUnlock()

	data, err := json.MarshalIndent(snapshot, "", "  ")
	if err != nil {
		return
	}

	tm.saveMu.Lock()
	defer tm.saveMu.Unlock()
	tmpFile := tm.tasksFile() + ".tmp"
	if err := os.WriteFile(tmpFile, data, 0644); err == nil {
		_ = os.Rename(tmpFile, tm.tasksFile())
	}
}

func (tm *TaskManager) SubmitTask(taskType, repoID, targetFile, prompt string) (*Task, error) {
	prompt = strings.TrimSpace(prompt)
	if prompt == "" {
		return nil, errors.New("prompt cannot be empty")
	}
	if len([]rune(prompt)) > 5000 {
		return nil, errors.New("prompt exceeds maximum limit of 5000 characters")
	}

	repo, err := tm.rm.GetRepoByID(repoID)
	if err != nil {
		return nil, err
	}

	// 安全校验：校验 TargetFile 防止路径穿越与非法探测
	cleanTarget := strings.TrimSpace(targetFile)
	if cleanTarget != "" {
		resolvedTarget, err := tm.rm.SafeResolve(repo, cleanTarget)
		if err != nil {
			return nil, fmt.Errorf("invalid target file path: %w", err)
		}
		if taskType == "explain" || taskType == "append" || taskType == "modify" {
			fInfo, err := os.Stat(resolvedTarget)
			if err != nil {
				return nil, fmt.Errorf("target file does not exist: %w", err)
			}
			if fInfo.IsDir() {
				return nil, errors.New("target file cannot be a directory")
			}
		}
		if rel, err := filepath.Rel(repo.Path, resolvedTarget); err == nil {
			cleanTarget = filepath.ToSlash(rel)
		}
	}

	taskID := fmt.Sprintf("task_%s_%s", time.Now().Format("20060102_150405"), randomHex(4))
	logFile := filepath.Join(tm.stateDir, "logs", fmt.Sprintf("%s.log", taskID))

	// tasks.json 中只持久化前 500 字符摘要，彻底杜绝 tasks.json 膨胀导致启动 OOM
	promptRunes := []rune(prompt)
	promptSummary := prompt
	if len(promptRunes) > 500 {
		promptSummary = string(promptRunes[:500]) + "..."
	}

	task := &Task{
		ID:         taskID,
		Type:       taskType,
		Status:     "queued",
		Prompt:     promptSummary,
		FullPrompt: prompt,
		RepoID:     repoID,
		RepoName:   repo.Name,
		TargetFile: cleanTarget,
		CreatedAt:  time.Now(),
		LogFile:    logFile,
		rawPrompt:  prompt,
	}

	var evictedLogs []string
	tm.mu.Lock()
	tm.tasks = append([]*Task{task}, tm.tasks...)
	// 最多保留最近 maxTaskHistory 条任务历史（新任务在切片头部，淘汰尾部最旧记录）
	if len(tm.tasks) > maxTaskHistory {
		for _, old := range tm.tasks[maxTaskHistory:] {
			if old != nil && old.LogFile != "" {
				evictedLogs = append(evictedLogs, old.LogFile)
			}
		}
		tm.tasks = tm.tasks[:maxTaskHistory]
	}
	taskCopy := *task
	tm.mu.Unlock()

	for _, lf := range evictedLogs {
		_ = os.Remove(lf)
	}

	tm.saveTasks()

	// 投递队列
	select {
	case tm.queue <- task:
		return &taskCopy, nil
	default:
		tm.mu.Lock()
		task.Status = "failed"
		task.ErrorMsg = "task queue is full, please try again later"
		task.EndedAt = time.Now()
		failedCopy := *task
		tm.mu.Unlock()
		tm.saveTasks()
		return &failedCopy, fmt.Errorf("queue is full")
	}
}

func (tm *TaskManager) CancelTask(id string) error {
	tm.mu.Lock()
	cancel, ok := tm.cancels[id]
	var target *Task
	for _, t := range tm.tasks {
		if t.ID == id {
			target = t
			break
		}
	}
	if target == nil {
		tm.mu.Unlock()
		return fmt.Errorf("task %s not found", id)
	}
	if ok && cancel != nil {
		tm.mu.Unlock()
		cancel()
		return nil
	}
	if target.Status == "queued" {
		target.Status = "failed"
		target.ErrorMsg = "task cancelled by user"
		target.EndedAt = time.Now()
		tm.mu.Unlock()
		tm.saveTasks()
		return nil
	}
	tm.mu.Unlock()
	return fmt.Errorf("task %s is not running or queued", id)
}

func (tm *TaskManager) workerLoop() {
	for task := range tm.queue {
		func() {
			defer func() {
				if r := recover(); r != nil {
					tm.mu.Lock()
					task.Status = "failed"
					task.ErrorMsg = fmt.Sprintf("internal worker panic: %v", r)
					task.EndedAt = time.Now()
					tm.mu.Unlock()
					tm.saveTasks()
				}
			}()
			tm.executeTask(task)
		}()
	}
}

func (tm *TaskManager) executeTask(task *Task) {
	tm.mu.Lock()
	if task.Status == "failed" {
		// 可能在排队期间已被用户取消
		tm.mu.Unlock()
		return
	}
	task.Status = "running"
	task.StartedAt = time.Now()
	taskID := task.ID
	taskType := task.Type
	repoID := task.RepoID
	targetFile := task.TargetFile
	logFile := task.LogFile
	execPrompt := task.rawPrompt
	if execPrompt == "" {
		execPrompt = task.Prompt
	}
	startedAt := task.StartedAt
	tm.mu.Unlock()
	tm.saveTasks()

	repo, err := tm.rm.GetRepoByID(repoID)
	if err != nil {
		tm.mu.Lock()
		task.Status = "failed"
		task.ErrorMsg = err.Error()
		task.EndedAt = time.Now()
		tm.mu.Unlock()
		tm.saveTasks()
		return
	}

	logF, err := os.OpenFile(logFile, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
	if err != nil {
		tm.mu.Lock()
		task.Status = "failed"
		task.ErrorMsg = fmt.Sprintf("failed to open log file: %v", err)
		task.EndedAt = time.Now()
		tm.mu.Unlock()
		tm.saveTasks()
		return
	}
	defer logF.Close()

	header := fmt.Sprintf("=== doc-lens AI Task: %s ===\nType: %s\nTarget: %s\nRepo: %s (%s)\nTime: %s\nPrompt: %s\n===============================\n\n",
		taskID, taskType, targetFile, repo.Name, repo.Path, startedAt.Format("2006-01-02 15:04:05"), execPrompt)
	_, _ = logF.WriteString(header)

	// 构造执行命令
	// 优先调用系统配置的 runner (例如 dagu-ai 或 python3 scripts/ai_runner_example.py)
	runner := tm.cfg.AI.RunnerCmd
	if runner == "" {
		runner = "dagu-ai"
	}

	// 组装完整的 AI 指令
	var execArgs []string
	var fullPrompt string

	cleanTarget := strings.TrimSpace(targetFile)
	cleanTarget = strings.TrimPrefix(cleanTarget, "/")

	switch taskType {
	case "append":
		fullPrompt = fmt.Sprintf("任务：针对当前正在阅读的文档 '%s' 进行补充与深化。用户具体要求：%s。写作准则：严格遵循本仓库 AGENTS.md 规范（包含文风去AI化、利益账本与结构规范等），将补充内容自然融合或追加到该文档中。完成后在控制台输出更新后的文件绝对路径（格式：file://%s/%s）。",
			cleanTarget, execPrompt, repo.Path, cleanTarget)
	case "modify":
		fullPrompt = fmt.Sprintf("任务：针对当前正在阅读的文档 '%s' 进行修改与重构。用户具体要求：%s。写作准则：严格遵循本仓库 AGENTS.md 规范，对该文档对应内容进行精准修改。完成后在控制台输出修改后的文件绝对路径（格式：file://%s/%s）。",
			cleanTarget, execPrompt, repo.Path, cleanTarget)
	case "explain":
		fullPrompt = fmt.Sprintf("任务：请对文档 '%s' 进行深度逻辑解剖与透视分析。针对用户关注的问题：%s。要求：严格遵循本仓库 AGENTS.md 规范，指出核心矛盾、客观利益账本、潜在盲点与要点总结，使用结构化 Markdown 呈现并归档到合适位置。",
			cleanTarget, execPrompt)
	default: // "new" 或 "draft"
		if cleanTarget != "" {
			fullPrompt = fmt.Sprintf("任务：基于参考文档 '%s' 及用户要求，在目录 %s 下撰写并归档一篇 Markdown 文档。用户具体要求：%s。写作准则：严格遵循本仓库 AGENTS.md 规范，由你根据本领域知识矩阵与分类规范，自行决策存入最合适的子目录并确定文件名与结构。完成后在控制台输出生成的文件绝对路径（格式：file://...）。",
				cleanTarget, repo.Path, execPrompt)
		} else {
			fullPrompt = fmt.Sprintf("任务：根据用户要求在目录 %s 下研究并输出整理为 Markdown 文档。用户具体要求：%s。写作准则：严格遵循本仓库 AGENTS.md 规范，由你根据本领域知识矩阵与分类规范，自行决策存入最合适的子目录并确定文件名与结构。完成后在控制台输出生成的文件绝对路径（格式：file://...）。",
				repo.Path, execPrompt)
		}
	}

	// 解析命令行执行器（支持多参数，例如 "python3 scripts/ai_runner_example.py"）
	parts := strings.Fields(runner)
	if len(parts) == 0 {
		parts = []string{"dagu-ai"}
	}
	execBin := parts[0]
	if len(parts) > 1 {
		for _, arg := range parts[1:] {
			// 如果参数是相对脚本路径，且在当前程序工作目录下存在，转换为绝对路径，避免在 repo.Path 下找不到
			if (strings.Contains(arg, "/") || strings.HasSuffix(arg, ".py") || strings.HasSuffix(arg, ".sh")) && !filepath.IsAbs(arg) {
				if abs, err := filepath.Abs(arg); err == nil {
					if _, err := os.Stat(abs); err == nil {
						arg = abs
					}
				}
			}
			execArgs = append(execArgs, arg)
		}
	}
	execArgs = append(execArgs, "-p", fullPrompt)

	timeoutMin := tm.cfg.AI.TimeoutMinutes
	if timeoutMin <= 0 {
		timeoutMin = 30
	}
	runCtx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutMin)*time.Minute)
	tm.mu.Lock()
	tm.cancels[taskID] = cancel
	tm.mu.Unlock()
	defer func() {
		cancel()
		tm.mu.Lock()
		delete(tm.cancels, taskID)
		tm.mu.Unlock()
	}()

	cmd := exec.CommandContext(runCtx, execBin, execArgs...)
	cmd.Dir = repo.Path
	// 继承物理用户的环境变量；代理可在 config.yaml 中开关和配置。
	env := os.Environ()
	proxy := tm.cfg.AI.Proxy
	if proxy.Enabled != nil && *proxy.Enabled {
		proxyEnv := map[string]string{
			"http_proxy":  proxy.HTTP,
			"https_proxy": proxy.HTTPS,
			"all_proxy":   proxy.All,
			"ALL_PROXY":   proxy.All,
		}
		for k, v := range proxyEnv {
			if v != "" && os.Getenv(k) == "" {
				env = append(env, fmt.Sprintf("%s=%s", k, v))
			}
		}
	}
	cmd.Env = env
	// 脱离父进程组，超时或取消时整组清理避免孤儿进程阻塞
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		return nil
	}
	cmd.WaitDelay = 5 * time.Second

	cmd.Stdout = logF
	cmd.Stderr = logF

	runErr := cmd.Run()
	endedAt := time.Now()

	if runErr != nil {
		exitCode := -1
		if exitError, ok := runErr.(*exec.ExitError); ok {
			exitCode = exitError.ExitCode()
		}
		errMsg := runErr.Error()
		if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
			errMsg = fmt.Sprintf("task timed out after %d minutes", timeoutMin)
		} else if errors.Is(runCtx.Err(), context.Canceled) {
			errMsg = "task cancelled"
		}
		tm.mu.Lock()
		task.Status = "failed"
		task.ExitCode = exitCode
		task.ErrorMsg = errMsg
		task.EndedAt = endedAt
		tm.mu.Unlock()
		_, _ = logF.WriteString(fmt.Sprintf("\n[doc-lens] Process exited with error: %v (exit code %d)\n", runErr, exitCode))
		_, _ = logF.WriteString("[doc-lens] 💡 排查提示：请检查 config.yaml 中的 ai.runner_cmd 命令是否在系统 PATH 中，并确认是否已按 docs/AI_RUNNER_SPEC.md 规范配置执行器环境或 API Key。\n")
	} else {
		_, _ = logF.WriteString("\n[doc-lens] Task successfully finished.\n")
		if tm.rm != nil && repoID != "" {
			tm.rm.InvalidateCache(repoID)
		}

		// 解析与探测生成或修改的文件路径，赋予 task.OutputFile
		taskSnap := &Task{
			Type:       taskType,
			TargetFile: targetFile,
			LogFile:    logFile,
		}
		outputRelPath := tm.detectOutputFile(repo, taskSnap, startedAt)
		var outRoute string
		if outputRelPath != "" {
			cleanPrefix := "/" + strings.Trim(repo.RoutePrefix, "/")
			outRoute = cleanPrefix + "/" + strings.TrimPrefix(outputRelPath, "/")
			_, _ = logF.WriteString(fmt.Sprintf("[doc-lens] Target document detected: %s (Route: %s)\n", outputRelPath, outRoute))
			tm.generateDefaultVoiceAsync(repo, outputRelPath)
		}
		tm.mu.Lock()
		task.Status = "completed"
		task.ExitCode = 0
		task.EndedAt = endedAt
		if outRoute != "" {
			task.OutputFile = outRoute
			if task.TargetFile == "" {
				task.TargetFile = outputRelPath
			}
		}
		tm.mu.Unlock()
	}

	tm.saveTasks()
}

// generateDefaultVoiceAsync prepares the default listening voice without
// delaying or changing the result of the writing task.
func (tm *TaskManager) generateDefaultVoiceAsync(repo *RepoConfig, relPath string) {
	if tm.tts == nil || tm.rm == nil || repo == nil || strings.TrimSpace(relPath) == "" {
		return
	}

	go func() {
		cachedDoc, err := tm.rm.GetCachedFile(repo, relPath)
		if err != nil {
			log.Printf("[TTS] Auto-generation skipped for %s: failed to read document: %v", relPath, err)
			return
		}

		log.Printf("[TTS] Auto-generating default voice for %s", relPath)
		for attempt, delay := range []time.Duration{0, 5 * time.Second, 15 * time.Second} {
			if delay > 0 {
				time.Sleep(delay)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 8*time.Minute)
			_, synthErr := tm.tts.Synthesize(ctx, repo.ID, relPath, defaultListenVoice, cachedDoc.ModTime, cachedDoc.Resp.Content)
			cancel()
			if synthErr == nil {
				log.Printf("[TTS] Auto-generation ready for %s", relPath)
				return
			}
			log.Printf("[TTS] Auto-generation attempt %d failed for %s: %v", attempt+1, relPath, synthErr)
		}
	}()
}

// isMetaDoc 判断是否为系统规范、索引或模板类元文件，防止 AI 写作任务错误识别
func isMetaDoc(pathStr string) bool {
	base := strings.ToLower(filepath.Base(pathStr))
	switch base {
	case "agents.md", "readme.md", "summary.md", "index.md", "changelog.md", "license.md", "todo.md", "index.html":
		return true
	}
	return false
}

// detectOutputFile 自动探测任务生成或修改的 Markdown 文档相对路径
func (tm *TaskManager) detectOutputFile(repo *RepoConfig, task *Task, startTime time.Time) string {
	// 1. 如果是追加/修改模式且指定了存在的 TargetFile，直接使用 TargetFile
	if (task.Type == "append" || task.Type == "modify") && strings.TrimSpace(task.TargetFile) != "" {
		clean := strings.Trim(task.TargetFile, "/")
		full := filepath.Join(repo.Path, clean)
		if fInfo, err := os.Stat(full); err == nil && !fInfo.IsDir() {
			return filepath.ToSlash(clean)
		}
	}

	// 2. 从任务日志中匹配文件路径（精准度最高）
	if task.LogFile != "" {
		if data, err := os.ReadFile(task.LogFile); err == nil {
			content := string(data)
			cleanRepoPath := strings.TrimRight(repo.Path, "/")
			re := regexp.MustCompile(`(?:file:/*)?` + regexp.QuoteMeta(strings.TrimPrefix(cleanRepoPath, "/")) + `/([^\s\)\"\'>]+?\.(?:md|markdown|html))`)
			matches := re.FindAllStringSubmatch(content, -1)
			for i := len(matches) - 1; i >= 0; i-- {
				rawRelPath := matches[i][1]
				relPath := rawRelPath
				// 关键修复：模型（如 a4y / Gemini 等）输出的 URL 通常带有 Percent-Encoding 转义（如 %E4%B8%93%E9%A2%98），必须反转义才能正确定位物理磁盘文件
				if unescaped, err := url.PathUnescape(rawRelPath); err == nil && unescaped != "" {
					relPath = unescaped
				} else if unescaped, err := url.QueryUnescape(rawRelPath); err == nil && unescaped != "" {
					relPath = unescaped
				}
				relPath = strings.TrimPrefix(relPath, "/")

				// 针对 new 或 draft 任务，严格排除 meta 文档（如 AGENTS.md, README.md, index.html 等）
				if (task.Type == "new" || task.Type == "draft") && isMetaDoc(relPath) {
					continue
				}

				candidate := filepath.Join(repo.Path, relPath)
				if fInfo, err := os.Stat(candidate); err == nil && !fInfo.IsDir() {
					return filepath.ToSlash(relPath)
				}
				// 容错：如果日志打印的相对路径在多层子目录下发生了归档偏移，根据基础文件名在仓库内精确定位
				baseName := filepath.Base(relPath)
				if (task.Type == "new" || task.Type == "draft") && isMetaDoc(baseName) {
					continue
				}
				cleanBase := taskDatePrefixRe.ReplaceAllString(baseName, "")
				var matchedRel string
				_ = filepath.WalkDir(repo.Path, func(path string, d os.DirEntry, err error) error {
					if err != nil || matchedRel != "" {
						return nil
					}
					if d.IsDir() {
						if strings.HasPrefix(d.Name(), ".") || d.Name() == "node_modules" || d.Name() == "logs" || d.Name() == "bin" || d.Name() == "dist" || d.Name() == "build" || d.Name() == "web" {
							return filepath.SkipDir
						}
						return nil
					}
					if (task.Type == "new" || task.Type == "draft") && isMetaDoc(d.Name()) {
						return nil
					}
					if d.Name() == baseName || (cleanBase != "" && d.Name() == cleanBase) {
						if r, err := filepath.Rel(repo.Path, path); err == nil {
							matchedRel = filepath.ToSlash(r)
						}
					}
					return nil
				})
				if matchedRel != "" {
					return matchedRel
				}
			}
		}
	}

	// 3. 遍历仓库根目录，寻找在任务开始后（留出 10 秒缓冲）被新创建或修改的 markdown 文件
	var newestFile string
	var newestMod time.Time
	searchThreshold := startTime.Add(-10 * time.Second)

	ignoreMap := make(map[string]bool)
	for _, ign := range repo.IgnoreDirs {
		clean := filepath.ToSlash(filepath.Clean(ign))
		clean = strings.Trim(clean, "/")
		if clean != "" {
			ignoreMap[clean] = true
		}
	}

	_ = filepath.WalkDir(repo.Path, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		name := d.Name()
		if d.IsDir() {
			if strings.HasPrefix(name, ".") || name == "node_modules" || name == "logs" || name == "bin" || name == "dist" || name == "build" || name == "target" || name == "vendor" || name == "web" {
				return filepath.SkipDir
			}
			if relDir, err := filepath.Rel(repo.Path, path); err == nil {
				cleanRelDir := strings.Trim(filepath.ToSlash(relDir), "/")
				if ignoreMap[cleanRelDir] {
					return filepath.SkipDir
				}
			}
			return nil
		}

		// 针对 new 或 draft 任务，严格排除 meta 文档（如 README.md, AGENTS.md, SUMMARY.md, index.html 等）
		if (task.Type == "new" || task.Type == "draft") && isMetaDoc(name) {
			return nil
		}

		ext := strings.ToLower(filepath.Ext(name))
		isDocExt := ext == ".md" || ext == ".markdown"
		if task.Type != "new" && task.Type != "draft" {
			isDocExt = isDocExt || ext == ".html"
		}

		if isDocExt {
			info, err := d.Info()
			if err != nil {
				return nil
			}
			mod := info.ModTime()
			if mod.After(searchThreshold) {
				if newestFile == "" || mod.After(newestMod) {
					newestFile = path
					newestMod = mod
				}
			}
		}
		return nil
	})

	if newestFile != "" {
		if rel, err := filepath.Rel(repo.Path, newestFile); err == nil {
			return filepath.ToSlash(rel)
		}
	}

	// 4. Fallback: 仅对追加或修改任务，才允许回退使用 task.TargetFile
	// 对于 "new" 或 "draft"，TargetFile 仅作为参考上下文，严禁在未生成新文件时误回退到 TargetFile
	if (task.Type == "append" || task.Type == "modify") && strings.TrimSpace(task.TargetFile) != "" {
		clean := strings.Trim(task.TargetFile, "/")
		full := filepath.Join(repo.Path, clean)
		if fInfo, err := os.Stat(full); err == nil && !fInfo.IsDir() {
			return filepath.ToSlash(clean)
		}
	}

	return ""
}

func (tm *TaskManager) ListTasks(limit int) []*Task {
	tm.mu.RLock()
	defer tm.mu.RUnlock()

	if limit <= 0 || limit > len(tm.tasks) {
		limit = len(tm.tasks)
	}
	result := make([]*Task, limit)
	for i := 0; i < limit; i++ {
		if tm.tasks[i] != nil {
			cp := *tm.tasks[i]
			result[i] = &cp
		}
	}
	return result
}

func (tm *TaskManager) GetTask(id string) *Task {
	tm.mu.RLock()
	defer tm.mu.RUnlock()

	for _, t := range tm.tasks {
		if t != nil && t.ID == id {
			cp := *t
			return &cp
		}
	}
	return nil
}

func (tm *TaskManager) ReadTaskLog(id string, tailBytes int64) (string, error) {
	task := tm.GetTask(id)
	if task == nil {
		return "", fmt.Errorf("task %s not found", id)
	}

	info, err := os.Stat(task.LogFile)
	if err != nil {
		return "", fmt.Errorf("log file not found: %w", err)
	}

	// 硬上限限制为 512KB，杜绝任意 tail 导致的内存耗尽
	const maxTailBytes = int64(512 * 1024)
	if tailBytes <= 0 || tailBytes > maxTailBytes {
		tailBytes = maxTailBytes
	}

	file, err := os.Open(task.LogFile)
	if err != nil {
		return "", err
	}
	defer file.Close()

	if info.Size() <= tailBytes {
		data, err := io.ReadAll(io.LimitReader(file, tailBytes))
		return string(data), err
	}

	// 读取尾部字节
	offset := info.Size() - tailBytes
	if _, err := file.Seek(offset, io.SeekStart); err != nil {
		return "", err
	}
	data, err := io.ReadAll(io.LimitReader(file, tailBytes))
	return string(data), err
}

func (tm *TaskManager) RetryTask(id string) (*Task, error) {
	targetTask := tm.GetTask(id)
	if targetTask == nil {
		return nil, fmt.Errorf("task %s not found", id)
	}

	prompt := targetTask.FullPrompt
	if prompt == "" {
		prompt = targetTask.rawPrompt
	}
	if prompt == "" {
		prompt = targetTask.Prompt
	}
	if strings.TrimSpace(prompt) == "" {
		return nil, errors.New("cannot retry task with empty prompt")
	}

	taskType := targetTask.Type
	if taskType == "" {
		taskType = "draft"
	}

	return tm.SubmitTask(taskType, targetTask.RepoID, targetTask.TargetFile, prompt)
}
