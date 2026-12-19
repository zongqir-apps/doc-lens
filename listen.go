package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	defaultListenVoice  = "zh-CN-YunyangNeural"
	maxListenQueueItems = 200
	maxListenTitleRunes = 512
	maxListenPathLen    = 1024
)

var errListenItemNotFound = errors.New("queue item not found")
var errListenQueueFull = errors.New("listen queue is full")

type ListenItem struct {
	ID       string  `json:"id"`
	RepoID   string  `json:"repo_id"`
	Path     string  `json:"path"`
	Route    string  `json:"route"`
	Title    string  `json:"title"`
	Position float64 `json:"position"`
	Status   string  `json:"status"`
	AddedAt  int64   `json:"added_at"`
}

type ListenQueue struct {
	CurrentID string       `json:"current_id"`
	Items     []ListenItem `json:"items"`
}

type ListenQueueManager struct {
	mu        sync.Mutex
	closed    bool
	file      string
	queue     ListenQueue
	rm        *RepoManager
	tts       *TTSManager
	preparing map[string]bool
	ctx       context.Context
	cancel    context.CancelFunc
	wg        sync.WaitGroup
}

func NewListenQueueManager(stateDir string, rm *RepoManager, tts *TTSManager) *ListenQueueManager {
	return NewListenQueueManagerWithContext(context.Background(), stateDir, rm, tts)
}

func NewListenQueueManagerWithContext(parent context.Context, stateDir string, rm *RepoManager, tts *TTSManager) *ListenQueueManager {
	if parent == nil {
		parent = context.Background()
	}
	ctx, cancel := context.WithCancel(parent)
	lm := &ListenQueueManager{
		file:      filepath.Join(stateDir, "listen_queue.json"),
		rm:        rm,
		tts:       tts,
		preparing: make(map[string]bool),
		ctx:       ctx,
		cancel:    cancel,
	}
	data, err := os.ReadFile(lm.file)
	if err == nil {
		_ = json.Unmarshal(data, &lm.queue)
	}
	if lm.queue.Items == nil {
		lm.queue.Items = []ListenItem{}
	}
	return lm
}

func (lm *ListenQueueManager) Close() {
	if lm == nil {
		return
	}
	lm.mu.Lock()
	lm.closed = true
	lm.mu.Unlock()
	if lm.cancel != nil {
		lm.cancel()
	}
	lm.wg.Wait()
}

func (lm *ListenQueueManager) saveLocked() error {
	data, err := json.MarshalIndent(lm.queue, "", "  ")
	if err != nil {
		return err
	}
	tmp := lm.file + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, lm.file); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func (lm *ListenQueueManager) snapshot() ListenQueue {
	lm.mu.Lock()
	defer lm.mu.Unlock()
	q := lm.queue
	q.Items = make([]ListenItem, len(lm.queue.Items))
	copy(q.Items, lm.queue.Items)
	return q
}

func (lm *ListenQueueManager) add(repoID, relPath, title string) (ListenItem, bool, error) {
	if len(relPath) > maxListenPathLen {
		return ListenItem{}, false, errors.New("path too long")
	}
	repo, err := lm.rm.GetRepoByID(repoID)
	if err != nil {
		return ListenItem{}, false, err
	}
	resolved, err := lm.rm.SafeResolve(repo, relPath)
	if err != nil {
		return ListenItem{}, false, err
	}
	info, err := os.Stat(resolved)
	if err != nil || info.IsDir() {
		return ListenItem{}, false, errors.New("document does not exist")
	}
	if info.Size() > 10*1024*1024 {
		return ListenItem{}, false, errors.New("document is too large (>10MB)")
	}
	ext := strings.ToLower(filepath.Ext(info.Name()))
	if !isAllowedDocFile(info.Name(), ext) || ext == ".pdf" {
		return ListenItem{}, false, errors.New("document type is not supported")
	}
	realRoot, rErr := filepath.EvalSymlinks(repo.Path)
	if rErr != nil {
		realRoot, _ = filepath.Abs(repo.Path)
	}
	rel, err := filepath.Rel(realRoot, resolved)
	if err != nil {
		return ListenItem{}, false, err
	}
	rel = filepath.ToSlash(rel)

	lm.mu.Lock()
	defer lm.mu.Unlock()
	for _, item := range lm.queue.Items {
		if item.RepoID == repoID && item.Path == rel {
			return item, false, nil
		}
	}
	if len(lm.queue.Items) >= maxListenQueueItems {
		return ListenItem{}, false, errListenQueueFull
	}
	title = strings.TrimSpace(title)
	if title == "" {
		title = strings.TrimSuffix(filepath.Base(rel), filepath.Ext(rel))
	}
	if rs := []rune(title); len(rs) > maxListenTitleRunes {
		title = string(rs[:maxListenTitleRunes])
	}
	cleanPrefix := "/" + strings.Trim(repo.RoutePrefix, "/")
	route := cleanPrefix + "/" + strings.TrimPrefix(rel, "/")
	if cleanPrefix == "/" {
		route = "/" + strings.TrimPrefix(rel, "/")
	}
	item := ListenItem{
		ID: randomHex(12), RepoID: repoID, Path: rel,
		Route: route,
		Title: title, Status: "pending", AddedAt: time.Now().Unix(),
	}
	prevItems := make([]ListenItem, len(lm.queue.Items))
	copy(prevItems, lm.queue.Items)
	prevCurrent := lm.queue.CurrentID
	lm.queue.Items = append(lm.queue.Items, item)
	if lm.queue.CurrentID == "" {
		lm.queue.CurrentID = item.ID
	}
	if err := lm.saveLocked(); err != nil {
		lm.queue.Items = prevItems
		lm.queue.CurrentID = prevCurrent
		return ListenItem{}, false, err
	}
	return item, true, nil
}

func (lm *ListenQueueManager) remove(id string) error {
	lm.mu.Lock()
	defer lm.mu.Unlock()
	prevItems := make([]ListenItem, len(lm.queue.Items))
	copy(prevItems, lm.queue.Items)
	prevCurrent := lm.queue.CurrentID

	items := make([]ListenItem, 0, len(lm.queue.Items))
	for _, item := range lm.queue.Items {
		if item.ID != id {
			items = append(items, item)
		}
	}
	lm.queue.Items = items
	if lm.queue.CurrentID == id {
		lm.queue.CurrentID = ""
		if len(items) > 0 {
			lm.queue.CurrentID = items[0].ID
		}
	}
	if err := lm.saveLocked(); err != nil {
		lm.queue.Items = prevItems
		lm.queue.CurrentID = prevCurrent
		return err
	}
	return nil
}

func (lm *ListenQueueManager) clear() error {
	lm.mu.Lock()
	defer lm.mu.Unlock()
	prevItems := lm.queue.Items
	prevCurrent := lm.queue.CurrentID
	lm.queue.Items = []ListenItem{}
	lm.queue.CurrentID = ""
	if err := lm.saveLocked(); err != nil {
		lm.queue.Items = prevItems
		lm.queue.CurrentID = prevCurrent
		return err
	}
	return nil
}

func (lm *ListenQueueManager) progress(id string, position float64, status string) error {
	lm.mu.Lock()
	defer lm.mu.Unlock()
	for i := range lm.queue.Items {
		if lm.queue.Items[i].ID == id {
			prevItem := lm.queue.Items[i]
			prevCurrent := lm.queue.CurrentID
			if position >= 0 {
				lm.queue.Items[i].Position = position
			}
			if status != "" {
				lm.queue.Items[i].Status = status
			}
			lm.queue.CurrentID = id
			if err := lm.saveLocked(); err != nil {
				lm.queue.Items[i] = prevItem
				lm.queue.CurrentID = prevCurrent
				return err
			}
			return nil
		}
	}
	return errListenItemNotFound
}

func (lm *ListenQueueManager) prepare(item ListenItem) {
	if lm == nil || lm.tts == nil || !lm.tts.IsAvailable() {
		return
	}
	if lm.ctx != nil && lm.ctx.Err() != nil {
		return
	}
	lm.mu.Lock()
	if lm.closed || lm.preparing[item.ID] {
		lm.mu.Unlock()
		return
	}
	lm.preparing[item.ID] = true
	lm.wg.Add(1)
	lm.mu.Unlock()
	go func() {
		defer lm.wg.Done()
		defer func() { lm.mu.Lock(); delete(lm.preparing, item.ID); lm.mu.Unlock() }()
		repo, err := lm.rm.GetRepoByID(item.RepoID)
		if err != nil {
			return
		}
		full, err := lm.rm.SafeResolve(repo, item.Path)
		if err != nil {
			return
		}
		info, err := os.Stat(full)
		if err != nil || info.IsDir() || info.Size() > 10*1024*1024 {
			return
		}
		ext := strings.ToLower(filepath.Ext(info.Name()))
		if !isAllowedDocFile(info.Name(), ext) || ext == ".pdf" {
			return
		}
		content, err := os.ReadFile(full)
		if err != nil {
			return
		}
		parentCtx := lm.ctx
		if parentCtx == nil {
			parentCtx = context.Background()
		}
		for attempt, delay := range []time.Duration{0, 5 * time.Second, 15 * time.Second} {
			if delay > 0 {
				timer := time.NewTimer(delay)
				select {
				case <-parentCtx.Done():
					timer.Stop()
					return
				case <-timer.C:
				}
			}
			if parentCtx.Err() != nil {
				return
			}
			ctx, cancel := context.WithTimeout(parentCtx, 8*time.Minute)
			_, err = lm.tts.Synthesize(ctx, item.RepoID, item.Path, defaultListenVoice, info.ModTime().Unix(), string(content))
			cancel()
			if err == nil {
				return
			}
			if parentCtx.Err() != nil || errors.Is(err, context.Canceled) {
				return
			}
			if attempt == 2 {
				slog.Warn("listen queue audio preparation failed", "path", item.Path, "error", err)
			}
		}
	}()
}

func (a *App) handleListenQueue(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	switch r.Method {
	case http.MethodGet:
		_ = json.NewEncoder(w).Encode(a.lq.snapshot())
	case http.MethodPost:
		var req struct{ RepoID, Path, Title string }
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid request")
			return
		}
		item, added, err := a.lq.add(req.RepoID, req.Path, req.Title)
		if err != nil {
			if errors.Is(err, errListenQueueFull) {
				writeJSONError(w, http.StatusBadRequest, "listen queue is full")
				return
			}
			writeJSONError(w, http.StatusBadRequest, "failed to add item to listen queue")
			return
		}
		if added {
			a.lq.prepare(item)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"item": item, "added": added})
	case http.MethodDelete:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		var err error
		if id == "" {
			err = a.lq.clear()
		} else {
			err = a.lq.remove(id)
		}
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "remove failed")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func (a *App) handleListenProgress(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		ID       string  `json:"id"`
		Position float64 `json:"position"`
		Status   string  `json:"status"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid request")
		return
	}
	if err := a.lq.progress(req.ID, req.Position, req.Status); err != nil {
		if errors.Is(err, errListenItemNotFound) {
			writeJSONError(w, http.StatusNotFound, "not found")
			return
		}
		writeJSONError(w, http.StatusInternalServerError, "failed to save progress")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
