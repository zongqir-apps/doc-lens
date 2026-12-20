package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func TestAnnotationsCRUDPersistenceAndRelink(t *testing.T) {
	stateDir := t.TempDir()
	am := NewAnnotationManager(stateDir)

	item1, err := am.CreateOrUpsert(AnnotationItem{
		ID:          "ex_alpha001",
		RepoID:      "career",
		RepoName:    "职业发展",
		Route:       "/career/2026-plan.md",
		RelPath:     "2026-plan.md",
		DocTitle:    "2026 规划",
		Quote:       "真正决定产出上限的是问题定义能力",
		Note:        "复盘时重点看",
		Prefix:      "在复杂项目里，",
		Suffix:      "，而不是代码速度。",
		HeadingID:   "core-principles",
		HeadingText: "核心原则",
		BlockHead:   "在复杂项目里，真正决定产出上限的是问题定义能力",
		ScrollRatio: 0.42,
		CreatedAt:   1000,
		UpdatedAt:   1000,
	})
	if err != nil {
		t.Fatalf("CreateOrUpsert failed: %v", err)
	}
	if item1.ID != "ex_alpha001" {
		t.Fatalf("expected preserved ID, got %q", item1.ID)
	}

	// Auto-generate ID when omitted
	item2, err := am.CreateOrUpsert(AnnotationItem{
		RepoID:    "finance",
		RepoName:  "宏观研究",
		Route:     "/finance/macro.md",
		Quote:     "流动性周期领先盈利周期两个季度",
		CreatedAt: 2000,
		UpdatedAt: 2000,
	})
	if err != nil {
		t.Fatalf("CreateOrUpsert item2 failed: %v", err)
	}
	if !annotationIDRe.MatchString(item2.ID) {
		t.Fatalf("expected valid auto ID, got %q", item2.ID)
	}

	// List filtering
	if got := am.List("career", "", ""); len(got) != 1 || got[0].ID != item1.ID {
		t.Fatalf("repo filter mismatch: %+v", got)
	}
	if got := am.List("", "/finance/macro.md", ""); len(got) != 1 || got[0].ID != item2.ID {
		t.Fatalf("route filter mismatch: %+v", got)
	}
	if got := am.List("", "", "复盘时重点"); len(got) != 1 || got[0].ID != item1.ID {
		t.Fatalf("query filter mismatch: %+v", got)
	}

	// Update note & style
	newNote := "已补充案例"
	newStyle := "underline"
	updated, err := am.Update(item1.ID, AnnotationPatch{Note: &newNote, Style: &newStyle})
	if err != nil {
		t.Fatalf("Update failed: %v", err)
	}
	if updated.Note != newNote || updated.Style != "underline" {
		t.Fatalf("expected updated note %q & style underline, got %q / %q", newNote, updated.Note, updated.Style)
	}

	// Relink moved document
	relinked, err := am.RelinkRoute(AnnotationRelinkRequest{
		OldRoute:    "/career/2026-plan.md",
		NewRoute:    "/career/archive/2026-plan-v2.md",
		NewRelPath:  "archive/2026-plan-v2.md",
		NewDocTitle: "2026 规划 v2",
	})
	if err != nil {
		t.Fatalf("RelinkRoute failed: %v", err)
	}
	if relinked != 1 {
		t.Fatalf("expected 1 relinked item, got %d", relinked)
	}

	// Verify file exists with 0600 permissions and reloads cleanly
	storePath := filepath.Join(stateDir, "annotations.json")
	info, err := os.Stat(storePath)
	if err != nil {
		t.Fatalf("expected annotations.json to exist: %v", err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("expected 0600 file mode, got %o", info.Mode().Perm())
	}

	reloaded := NewAnnotationManager(stateDir)
	gotAfterReload := reloaded.List("career", "/career/archive/2026-plan-v2.md", "")
	if len(gotAfterReload) != 1 || gotAfterReload[0].Note != newNote {
		t.Fatalf("reloaded item mismatch: %+v", gotAfterReload)
	}

	// MergeImport: older timestamp must not overwrite newer, new ID must be added
	added, mod, err := reloaded.MergeImport([]AnnotationItem{
		{
			ID:        item1.ID,
			Route:     "/career/archive/2026-plan-v2.md",
			Quote:     "旧覆盖尝试",
			Note:      "stale",
			UpdatedAt: 1, // older than current
		},
		{
			ID:        "ex_imported01",
			RepoID:    "career",
			Route:     "/career/notes.md",
			Quote:     "导入的新摘录",
			CreatedAt: 3000,
			UpdatedAt: 3000,
		},
	})
	if err != nil {
		t.Fatalf("MergeImport failed: %v", err)
	}
	if added != 1 || mod != 0 {
		t.Fatalf("expected added=1 updated=0, got added=%d updated=%d", added, mod)
	}

	// Delete
	if err := reloaded.Delete(item2.ID); err != nil {
		t.Fatalf("Delete failed: %v", err)
	}
	if err := reloaded.Delete(item2.ID); err != errAnnotationNotFound {
		t.Fatalf("expected errAnnotationNotFound on second delete, got %v", err)
	}
}

func TestAnnotationsHTTPAuthAndEndpoints(t *testing.T) {
	stateDir := t.TempDir()
	am := NewAnnotationManager(stateDir)

	app := &App{
		cfg:      &Config{Auth: AuthConfig{SessionSecret: "test-secret-ann", PasswordHash: "hash"}},
		sessions: NewSessionEpochStore(stateDir),
		am:       am,
	}
	tok, err := CreateSessionToken(app.sessionSigningKey(), 7)
	if err != nil {
		t.Fatalf("CreateSessionToken failed: %v", err)
	}
	h := app.routes()

	// Unauthenticated request (e.g. share guest) must be rejected with 401
	reqUnauth := httptest.NewRequest(http.MethodGet, "/api/annotations", nil)
	recUnauth := httptest.NewRecorder()
	h.ServeHTTP(recUnauth, reqUnauth)
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /api/annotations, got %d", recUnauth.Code)
	}

	authCookie := &http.Cookie{Name: "doc_lens_session", Value: tok}

	// POST create
	body := bytes.NewBufferString(`{"route":"/docs/a.md","repo_id":"docs","quote":"关键结论 A","note":"初稿"}`)
	reqCreate := httptest.NewRequest(http.MethodPost, "/api/annotations", body)
	reqCreate.AddCookie(authCookie)
	recCreate := httptest.NewRecorder()
	h.ServeHTTP(recCreate, reqCreate)
	if recCreate.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", recCreate.Code, recCreate.Body.String())
	}
	var created AnnotationItem
	if err := json.Unmarshal(recCreate.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode created failed: %v", err)
	}
	if created.ID == "" || created.Quote != "关键结论 A" {
		t.Fatalf("unexpected created payload: %+v", created)
	}

	// PATCH update
	reqPatch := httptest.NewRequest(http.MethodPatch, "/api/annotations/"+created.ID, bytes.NewBufferString(`{"note":"已复核"}`))
	reqPatch.AddCookie(authCookie)
	recPatch := httptest.NewRecorder()
	h.ServeHTTP(recPatch, reqPatch)
	if recPatch.Code != http.StatusOK {
		t.Fatalf("expected 200 on PATCH, got %d: %s", recPatch.Code, recPatch.Body.String())
	}

	// POST relink
	reqRelink := httptest.NewRequest(http.MethodPost, "/api/annotations/relink", bytes.NewBufferString(`{"old_route":"/docs/a.md","new_route":"/docs/b.md"}`))
	reqRelink.AddCookie(authCookie)
	recRelink := httptest.NewRecorder()
	h.ServeHTTP(recRelink, reqRelink)
	if recRelink.Code != http.StatusOK {
		t.Fatalf("expected 200 on relink, got %d: %s", recRelink.Code, recRelink.Body.String())
	}

	// GET list verify
	reqGet := httptest.NewRequest(http.MethodGet, "/api/annotations?route=/docs/b.md", nil)
	reqGet.AddCookie(authCookie)
	recGet := httptest.NewRecorder()
	h.ServeHTTP(recGet, reqGet)
	if recGet.Code != http.StatusOK {
		t.Fatalf("expected 200 on GET, got %d", recGet.Code)
	}
	var listResp struct {
		Items []AnnotationItem `json:"items"`
		Total int              `json:"total"`
	}
	if err := json.Unmarshal(recGet.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("decode list failed: %v", err)
	}
	if listResp.Total != 1 || listResp.Items[0].Note != "已复核" {
		t.Fatalf("unexpected list response: %+v", listResp)
	}

	// DELETE
	reqDel := httptest.NewRequest(http.MethodDelete, "/api/annotations/"+created.ID, nil)
	reqDel.AddCookie(authCookie)
	recDel := httptest.NewRecorder()
	h.ServeHTTP(recDel, reqDel)
	if recDel.Code != http.StatusOK {
		t.Fatalf("expected 200 on DELETE, got %d", recDel.Code)
	}

	// Metrics label normalization check
	if got := NormalizeRouteLabel("/api/annotations/ex_123456"); got != "/api/annotations/:id" {
		t.Fatalf("expected /api/annotations/:id, got %q", got)
	}
	if got := NormalizeRouteLabel("/api/annotations/relink"); got != "/api/annotations/relink" {
		t.Fatalf("expected /api/annotations/relink, got %q", got)
	}
}

func TestAnnotationsConcurrentAccess(t *testing.T) {
	am := NewAnnotationManager(t.TempDir())
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			it, err := am.CreateOrUpsert(AnnotationItem{
				Route: fmt.Sprintf("/docs/%d.md", idx),
				Quote: fmt.Sprintf("并发摘录内容 %d", idx),
			})
			if err != nil {
				t.Errorf("concurrent create failed: %v", err)
				return
			}
			_ = am.List("", "", "并发")
			note := "updated"
			if _, err := am.Update(it.ID, AnnotationPatch{Note: &note}); err != nil {
				t.Errorf("concurrent update failed: %v", err)
			}
		}(i)
	}
	wg.Wait()
	if got := len(am.List("", "", "")); got != 16 {
		t.Fatalf("expected 16 items after concurrent writes, got %d", got)
	}
}

func TestAnnotationsDeduplication(t *testing.T) {
	am := NewAnnotationManager(t.TempDir())
	first, err := am.CreateOrUpsert(AnnotationItem{
		Route:  "/world/a.md",
		Quote:  "去中心化 运作弹性。",
		Prefix: "初期",
		Suffix: "后期",
	})
	if err != nil {
		t.Fatalf("first create failed: %v", err)
	}
	dup, err := am.CreateOrUpsert(AnnotationItem{
		Route:  "/world/a.md",
		Quote:  "去中心化   运作弹性。",
		Prefix: "初期",
		Suffix: "后期",
	})
	if err != nil {
		t.Fatalf("dup create failed: %v", err)
	}
	if dup.ID != first.ID {
		t.Fatalf("expected duplicate to return existing ID %q, got %q", first.ID, dup.ID)
	}
	if got := len(am.List("", "", "")); got != 1 {
		t.Fatalf("expected 1 item after duplicate insert, got %d", got)
	}

	// Different doc or distinct context should create distinct records.
	if _, err := am.CreateOrUpsert(AnnotationItem{Route: "/world/b.md", Quote: "去中心化 运作弹性。", Prefix: "初期", Suffix: "后期"}); err != nil {
		t.Fatal(err)
	}
	if _, err := am.CreateOrUpsert(AnnotationItem{Route: "/world/a.md", Quote: "去中心化 运作弹性。", Prefix: "末期", Suffix: "复盘"}); err != nil {
		t.Fatal(err)
	}
	if got := len(am.List("", "", "")); got != 3 {
		t.Fatalf("expected 3 distinct items, got %d", got)
	}
}
