package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	maxAnnotationItems     = 5000
	maxAnnotationQuoteLen  = 4000
	maxAnnotationNoteLen   = 4000
	maxAnnotationCtxLen    = 128
	maxAnnotationBlockLen  = 160
	maxAnnotationPathLen   = 1024
	maxAnnotationTitleLen  = 256
	maxAnnotationImportReq = 2 << 20 // 2 MiB
)

var (
	annotationIDRe          = regexp.MustCompile(`^[a-zA-Z0-9_-]{6,64}$`)
	errAnnotationNotFound   = errors.New("annotation not found")
	errAnnotationLimitFull  = errors.New("annotation storage limit reached")
	errAnnotationBadRequest = errors.New("invalid annotation payload")
)

// AnnotationItem 表示一条轻摘录快照与多级原文定位指纹（独立于 user_state.json）
type AnnotationItem struct {
	ID          string  `json:"id"`
	RepoID      string  `json:"repo_id,omitempty"`
	RepoName    string  `json:"repo_name,omitempty"`
	Route       string  `json:"route"`
	RelPath     string  `json:"rel_path,omitempty"`
	DocTitle    string  `json:"doc_title,omitempty"`
	Quote       string  `json:"quote"`
	Note        string  `json:"note,omitempty"`
	Style       string  `json:"style,omitempty"`
	Prefix      string  `json:"prefix,omitempty"`
	Suffix      string  `json:"suffix,omitempty"`
	HeadingID   string  `json:"heading_id,omitempty"`
	HeadingText string  `json:"heading_text,omitempty"`
	BlockHead   string  `json:"block_head,omitempty"`
	ScrollRatio float64 `json:"scroll_ratio,omitempty"`
	CreatedAt   int64   `json:"created_at"`
	UpdatedAt   int64   `json:"updated_at"`
}

type annotationStoreFile struct {
	Version   int              `json:"version"`
	UpdatedAt int64            `json:"updated_at"`
	Items     []AnnotationItem `json:"items"`
}

type AnnotationPatch struct {
	Note        *string  `json:"note,omitempty"`
	Style       *string  `json:"style,omitempty"`
	Quote       *string  `json:"quote,omitempty"`
	Prefix      *string  `json:"prefix,omitempty"`
	Suffix      *string  `json:"suffix,omitempty"`
	HeadingID   *string  `json:"heading_id,omitempty"`
	HeadingText *string  `json:"heading_text,omitempty"`
	BlockHead   *string  `json:"block_head,omitempty"`
	ScrollRatio *float64 `json:"scroll_ratio,omitempty"`
	Route       *string  `json:"route,omitempty"`
	RelPath     *string  `json:"rel_path,omitempty"`
	RepoID      *string  `json:"repo_id,omitempty"`
	RepoName    *string  `json:"repo_name,omitempty"`
	DocTitle    *string  `json:"doc_title,omitempty"`
}

type AnnotationRelinkRequest struct {
	OldRoute    string `json:"old_route"`
	NewRoute    string `json:"new_route"`
	NewRelPath  string `json:"new_rel_path,omitempty"`
	NewRepoID   string `json:"new_repo_id,omitempty"`
	NewRepoName string `json:"new_repo_name,omitempty"`
	NewDocTitle string `json:"new_doc_title,omitempty"`
}

type AnnotationImportRequest struct {
	Items []AnnotationItem `json:"items"`
}

type AnnotationManager struct {
	mu    sync.Mutex
	file  string
	items []AnnotationItem
}

func NewAnnotationManager(stateDir string) *AnnotationManager {
	am := &AnnotationManager{
		file:  filepath.Join(stateDir, "annotations.json"),
		items: []AnnotationItem{},
	}
	if data, err := os.ReadFile(am.file); err == nil {
		var loaded annotationStoreFile
		if json.Unmarshal(data, &loaded) == nil && len(loaded.Items) > 0 {
			am.items = sanitizeAnnotationSlice(loaded.Items)
		}
	}
	return am
}

func generateAnnotationID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err == nil {
		return "ex_" + hex.EncodeToString(b[:])
	}
	return "ex_" + hex.EncodeToString([]byte(time.Now().Format("20060102150405.000")))
}

func clampScrollRatio(v float64) float64 {
	if v < 0 {
		return 0
	}
	if v > 1 {
		return 1
	}
	return v
}

func normalizeAnnotationStyle(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "blue", "green", "underline":
		return strings.ToLower(strings.TrimSpace(s))
	default:
		return "amber"
	}
}

func sanitizeAnnotationItem(in AnnotationItem, now int64) (AnnotationItem, bool) {
	out := AnnotationItem{
		ID:          strings.TrimSpace(in.ID),
		RepoID:      clampUserStr(in.RepoID, maxAnnotationTitleLen),
		RepoName:    clampUserStr(in.RepoName, maxAnnotationTitleLen),
		Route:       clampUserStr(in.Route, maxAnnotationPathLen),
		RelPath:     clampUserStr(in.RelPath, maxAnnotationPathLen),
		DocTitle:    clampUserStr(in.DocTitle, maxAnnotationTitleLen),
		Quote:       clampUserStr(in.Quote, maxAnnotationQuoteLen),
		Note:        clampUserStr(in.Note, maxAnnotationNoteLen),
		Style:       normalizeAnnotationStyle(in.Style),
		Prefix:      clampUserStr(in.Prefix, maxAnnotationCtxLen),
		Suffix:      clampUserStr(in.Suffix, maxAnnotationCtxLen),
		HeadingID:   clampUserStr(in.HeadingID, maxAnnotationTitleLen),
		HeadingText: clampUserStr(in.HeadingText, maxAnnotationTitleLen),
		BlockHead:   clampUserStr(in.BlockHead, maxAnnotationBlockLen),
		ScrollRatio: clampScrollRatio(in.ScrollRatio),
		CreatedAt:   in.CreatedAt,
		UpdatedAt:   in.UpdatedAt,
	}
	if out.Quote == "" || out.Route == "" {
		return AnnotationItem{}, false
	}
	if !annotationIDRe.MatchString(out.ID) {
		out.ID = generateAnnotationID()
	}
	if out.CreatedAt <= 0 {
		out.CreatedAt = now
	}
	if out.UpdatedAt <= 0 {
		out.UpdatedAt = out.CreatedAt
	}
	if out.DocTitle == "" {
		out.DocTitle = filepath.Base(out.Route)
	}
	return out, true
}

func sanitizeAnnotationSlice(in []AnnotationItem) []AnnotationItem {
	if len(in) == 0 {
		return []AnnotationItem{}
	}
	now := time.Now().UnixMilli()
	seen := make(map[string]struct{}, len(in))
	out := make([]AnnotationItem, 0, min(len(in), maxAnnotationItems))
	for _, raw := range in {
		it, ok := sanitizeAnnotationItem(raw, now)
		if !ok {
			continue
		}
		if _, dup := seen[it.ID]; dup {
			continue
		}
		seen[it.ID] = struct{}{}
		out = append(out, it)
		if len(out) >= maxAnnotationItems {
			break
		}
	}
	sortAnnotationsDesc(out)
	return out
}

func sortAnnotationsDesc(items []AnnotationItem) {
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].CreatedAt != items[j].CreatedAt {
			return items[i].CreatedAt > items[j].CreatedAt
		}
		return items[i].ID > items[j].ID
	})
}

func (am *AnnotationManager) saveLocked() error {
	if am.file == "" {
		return nil
	}
	payload := annotationStoreFile{
		Version:   1,
		UpdatedAt: time.Now().UnixMilli(),
		Items:     am.items,
	}
	data, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return err
	}
	tmp := am.file + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, am.file); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func (am *AnnotationManager) List(repoID, route, query string) []AnnotationItem {
	if am == nil {
		return []AnnotationItem{}
	}
	repoID = strings.TrimSpace(repoID)
	route = strings.TrimSpace(route)
	qLower := strings.ToLower(strings.TrimSpace(query))

	am.mu.Lock()
	defer am.mu.Unlock()

	out := make([]AnnotationItem, 0, len(am.items))
	for _, it := range am.items {
		if repoID != "" && it.RepoID != repoID {
			continue
		}
		if route != "" && it.Route != route {
			continue
		}
		if qLower != "" {
			hay := strings.ToLower(it.Quote + "\n" + it.Note + "\n" + it.DocTitle + "\n" + it.HeadingText + "\n" + it.RepoName)
			if !strings.Contains(hay, qLower) {
				continue
			}
		}
		out = append(out, it)
	}
	return out
}

func normalizeAnnotationQuoteKey(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func (am *AnnotationManager) CreateOrUpsert(in AnnotationItem) (AnnotationItem, error) {
	now := time.Now().UnixMilli()
	item, ok := sanitizeAnnotationItem(in, now)
	if !ok {
		return AnnotationItem{}, errAnnotationBadRequest
	}

	am.mu.Lock()
	defer am.mu.Unlock()

	prev := append([]AnnotationItem(nil), am.items...)

	for i, existing := range am.items {
		if existing.ID == item.ID {
			if item.UpdatedAt < existing.UpdatedAt {
				return existing, nil
			}
			item.CreatedAt = existing.CreatedAt
			am.items[i] = item
			sortAnnotationsDesc(am.items)
			if err := am.saveLocked(); err != nil {
				am.items = prev
				return AnnotationItem{}, err
			}
			return item, nil
		}
	}

	itemQuoteKey := normalizeAnnotationQuoteKey(item.Quote)
	for _, existing := range am.items {
		if existing.Route != item.Route || normalizeAnnotationQuoteKey(existing.Quote) != itemQuoteKey {
			continue
		}
		sameCtx := existing.Prefix == item.Prefix && existing.Suffix == item.Suffix
		eitherEmptyCtx := (existing.Prefix == "" && existing.Suffix == "") || (item.Prefix == "" && item.Suffix == "")
		sameHeading := item.HeadingID != "" && existing.HeadingID != "" && existing.HeadingID == item.HeadingID
		if sameCtx || eitherEmptyCtx || sameHeading {
			return existing, nil
		}
	}

	if len(am.items) >= maxAnnotationItems {
		return AnnotationItem{}, errAnnotationLimitFull
	}

	am.items = append([]AnnotationItem{item}, am.items...)
	sortAnnotationsDesc(am.items)
	if err := am.saveLocked(); err != nil {
		am.items = prev
		return AnnotationItem{}, err
	}
	return item, nil
}

func (am *AnnotationManager) Update(id string, patch AnnotationPatch) (AnnotationItem, error) {
	id = strings.TrimSpace(id)
	if !annotationIDRe.MatchString(id) {
		return AnnotationItem{}, errAnnotationNotFound
	}

	am.mu.Lock()
	defer am.mu.Unlock()

	idx := -1
	for i, it := range am.items {
		if it.ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		return AnnotationItem{}, errAnnotationNotFound
	}

	prev := append([]AnnotationItem(nil), am.items...)
	cur := am.items[idx]
	if patch.Note != nil {
		cur.Note = clampUserStr(*patch.Note, maxAnnotationNoteLen)
	}
	if patch.Style != nil {
		cur.Style = normalizeAnnotationStyle(*patch.Style)
	}
	if patch.Quote != nil {
		q := clampUserStr(*patch.Quote, maxAnnotationQuoteLen)
		if q == "" {
			return AnnotationItem{}, errAnnotationBadRequest
		}
		cur.Quote = q
	}
	if patch.Prefix != nil {
		cur.Prefix = clampUserStr(*patch.Prefix, maxAnnotationCtxLen)
	}
	if patch.Suffix != nil {
		cur.Suffix = clampUserStr(*patch.Suffix, maxAnnotationCtxLen)
	}
	if patch.HeadingID != nil {
		cur.HeadingID = clampUserStr(*patch.HeadingID, maxAnnotationTitleLen)
	}
	if patch.HeadingText != nil {
		cur.HeadingText = clampUserStr(*patch.HeadingText, maxAnnotationTitleLen)
	}
	if patch.BlockHead != nil {
		cur.BlockHead = clampUserStr(*patch.BlockHead, maxAnnotationBlockLen)
	}
	if patch.ScrollRatio != nil {
		cur.ScrollRatio = clampScrollRatio(*patch.ScrollRatio)
	}
	if patch.Route != nil {
		r := clampUserStr(*patch.Route, maxAnnotationPathLen)
		if r == "" {
			return AnnotationItem{}, errAnnotationBadRequest
		}
		cur.Route = r
	}
	if patch.RelPath != nil {
		cur.RelPath = clampUserStr(*patch.RelPath, maxAnnotationPathLen)
	}
	if patch.RepoID != nil {
		cur.RepoID = clampUserStr(*patch.RepoID, maxAnnotationTitleLen)
	}
	if patch.RepoName != nil {
		cur.RepoName = clampUserStr(*patch.RepoName, maxAnnotationTitleLen)
	}
	if patch.DocTitle != nil {
		cur.DocTitle = clampUserStr(*patch.DocTitle, maxAnnotationTitleLen)
	}
	cur.UpdatedAt = time.Now().UnixMilli()
	am.items[idx] = cur

	if err := am.saveLocked(); err != nil {
		am.items = prev
		return AnnotationItem{}, err
	}
	return cur, nil
}

func (am *AnnotationManager) Delete(id string) error {
	id = strings.TrimSpace(id)
	if !annotationIDRe.MatchString(id) {
		return errAnnotationNotFound
	}

	am.mu.Lock()
	defer am.mu.Unlock()

	idx := -1
	for i, it := range am.items {
		if it.ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		return errAnnotationNotFound
	}

	prev := append([]AnnotationItem(nil), am.items...)
	am.items = append(am.items[:idx], am.items[idx+1:]...)
	if err := am.saveLocked(); err != nil {
		am.items = prev
		return err
	}
	return nil
}

// RelinkRoute 在文档被移动或重命名（L5 全文寻回）后，批量迁移旧路径下的全部摘录
func (am *AnnotationManager) RelinkRoute(req AnnotationRelinkRequest) (int, error) {
	oldRoute := clampUserStr(req.OldRoute, maxAnnotationPathLen)
	newRoute := clampUserStr(req.NewRoute, maxAnnotationPathLen)
	if oldRoute == "" || newRoute == "" {
		return 0, errAnnotationBadRequest
	}

	am.mu.Lock()
	defer am.mu.Unlock()

	prev := append([]AnnotationItem(nil), am.items...)
	now := time.Now().UnixMilli()
	updated := 0
	for i := range am.items {
		if am.items[i].Route != oldRoute {
			continue
		}
		am.items[i].Route = newRoute
		if req.NewRelPath != "" {
			am.items[i].RelPath = clampUserStr(req.NewRelPath, maxAnnotationPathLen)
		}
		if req.NewRepoID != "" {
			am.items[i].RepoID = clampUserStr(req.NewRepoID, maxAnnotationTitleLen)
		}
		if req.NewRepoName != "" {
			am.items[i].RepoName = clampUserStr(req.NewRepoName, maxAnnotationTitleLen)
		}
		if req.NewDocTitle != "" {
			am.items[i].DocTitle = clampUserStr(req.NewDocTitle, maxAnnotationTitleLen)
		}
		am.items[i].UpdatedAt = now
		updated++
	}
	if updated == 0 {
		return 0, nil
	}
	if err := am.saveLocked(); err != nil {
		am.items = prev
		return 0, err
	}
	return updated, nil
}

// MergeImport 按 ID 去重合并导入（保留较新的 UpdatedAt），用于跨端或静态导出备份回导
func (am *AnnotationManager) MergeImport(incoming []AnnotationItem) (int, int, error) {
	if len(incoming) == 0 {
		return 0, 0, nil
	}
	am.mu.Lock()
	defer am.mu.Unlock()

	prev := append([]AnnotationItem(nil), am.items...)
	now := time.Now().UnixMilli()
	byID := make(map[string]int, len(am.items))
	for i, it := range am.items {
		byID[it.ID] = i
	}

	added := 0
	updated := 0
	for _, raw := range incoming {
		it, ok := sanitizeAnnotationItem(raw, now)
		if !ok {
			continue
		}
		if idx, exists := byID[it.ID]; exists {
			if it.UpdatedAt > am.items[idx].UpdatedAt {
				it.CreatedAt = am.items[idx].CreatedAt
				am.items[idx] = it
				updated++
			}
			continue
		}
		if len(am.items) >= maxAnnotationItems {
			break
		}
		am.items = append(am.items, it)
		byID[it.ID] = len(am.items) - 1
		added++
	}

	if added > 0 || updated > 0 {
		sortAnnotationsDesc(am.items)
		if err := am.saveLocked(); err != nil {
			am.items = prev
			return 0, 0, err
		}
	}
	return added, updated, nil
}

func (a *App) handleAnnotations(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if a.am == nil {
		writeJSON(w, http.StatusOK, map[string]any{"items": []AnnotationItem{}, "total": 0})
		return
	}
	switch r.Method {
	case http.MethodGet:
		q := r.URL.Query()
		items := a.am.List(q.Get("repo"), q.Get("route"), q.Get("q"))
		writeJSON(w, http.StatusOK, map[string]any{
			"items": items,
			"total": len(items),
		})
	case http.MethodPost:
		var in AnnotationItem
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&in); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid json request")
			return
		}
		created, err := a.am.CreateOrUpsert(in)
		if err != nil {
			switch {
			case errors.Is(err, errAnnotationBadRequest):
				writeJSONError(w, http.StatusBadRequest, err.Error())
			case errors.Is(err, errAnnotationLimitFull):
				writeJSONError(w, http.StatusConflict, err.Error())
			default:
				writeJSONError(w, http.StatusInternalServerError, "failed to persist annotation")
			}
			return
		}
		writeJSON(w, http.StatusCreated, created)
	default:
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (a *App) handleAnnotationSubpath(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if a.am == nil {
		writeJSONError(w, http.StatusServiceUnavailable, "annotation manager unavailable")
		return
	}

	sub := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/annotations/"), "/")
	if sub == "" || strings.Contains(sub, "/") {
		writeJSONError(w, http.StatusNotFound, "annotation not found")
		return
	}

	if sub == "relink" {
		if r.Method != http.MethodPost {
			writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		var req AnnotationRelinkRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10)).Decode(&req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid json request")
			return
		}
		count, err := a.am.RelinkRoute(req)
		if err != nil {
			if errors.Is(err, errAnnotationBadRequest) {
				writeJSONError(w, http.StatusBadRequest, err.Error())
				return
			}
			writeJSONError(w, http.StatusInternalServerError, "failed to relink annotations")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"updated": count})
		return
	}

	if sub == "import" {
		if r.Method != http.MethodPost {
			writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		var req AnnotationImportRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAnnotationImportReq)).Decode(&req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid json request")
			return
		}
		added, updated, err := a.am.MergeImport(req.Items)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "failed to import annotations")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"added":   added,
			"updated": updated,
			"items":   a.am.List("", "", ""),
		})
		return
	}

	switch r.Method {
	case http.MethodPatch, http.MethodPut:
		var patch AnnotationPatch
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&patch); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid json request")
			return
		}
		item, err := a.am.Update(sub, patch)
		if err != nil {
			switch {
			case errors.Is(err, errAnnotationNotFound):
				writeJSONError(w, http.StatusNotFound, err.Error())
			case errors.Is(err, errAnnotationBadRequest):
				writeJSONError(w, http.StatusBadRequest, err.Error())
			default:
				writeJSONError(w, http.StatusInternalServerError, "failed to update annotation")
			}
			return
		}
		writeJSON(w, http.StatusOK, item)
	case http.MethodDelete:
		if err := a.am.Delete(sub); err != nil {
			if errors.Is(err, errAnnotationNotFound) {
				writeJSONError(w, http.StatusNotFound, err.Error())
				return
			}
			writeJSONError(w, http.StatusInternalServerError, "failed to delete annotation")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"deleted": sub})
	default:
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}
