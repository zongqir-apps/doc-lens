package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type shareMockTTSProvider struct {
	name      string
	available bool
	payload   []byte
	err       error
}

func (m *shareMockTTSProvider) Name() string    { return m.name }
func (m *shareMockTTSProvider) Available() bool { return m.available }
func (m *shareMockTTSProvider) SynthesizeToFile(_ context.Context, _, _, outPath string) error {
	if m.err != nil {
		return m.err
	}
	return os.WriteFile(outPath, m.payload, 0600)
}

func TestHandlersRepoSecurityHelpers(t *testing.T) {
	if !etagMatches(`W/"abc123"`, `"abc123"`) {
		t.Fatal("expected weak ETag to match strong ETag")
	}
	if !etagMatches(`"other", W/"abc123"`, `"abc123"`) {
		t.Fatal("expected multi-ETag header list to match")
	}
	if !etagMatches(`*`, `"anything"`) {
		t.Fatal("expected wildcard ETag to match")
	}
	if etagMatches(`"other"`, `"abc123"`) {
		t.Fatal("expected mismatched ETag to return false")
	}

	// applyRawSecurityHeaders default fail-closed CSP & explicit Content-Type
	recUnknown := httptest.NewRecorder()
	applyRawSecurityHeaders(recUnknown, ".bin")
	if csp := recUnknown.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "sandbox") {
		t.Fatalf("expected fail-closed sandbox CSP on unknown ext, got %q", csp)
	}
	if cc := recUnknown.Header().Get("Cache-Control"); cc != "private, no-cache" {
		t.Fatalf("expected private, no-cache, got %q", cc)
	}
	if recUnknown.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("expected nosniff header")
	}

	recMD := httptest.NewRecorder()
	applyRawSecurityHeaders(recMD, ".md")
	if ct := recMD.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
		t.Fatalf("expected text/plain on .md raw response, got %q", ct)
	}

	recSVG := httptest.NewRecorder()
	applyRawSecurityHeaders(recSVG, ".svg")
	if !strings.Contains(recSVG.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatal("expected sandbox CSP on .svg raw response")
	}

	// serveRegularRawFile rejects directories named like files and serves regular files
	tmpDir := t.TempDir()
	fakeDir := filepath.Join(tmpDir, "site.md")
	if err := os.MkdirAll(fakeDir, 0755); err != nil {
		t.Fatal(err)
	}
	reqDir := httptest.NewRequest(http.MethodGet, "/raw/docs/site.md", nil)
	recDir := httptest.NewRecorder()
	serveRegularRawFile(recDir, reqDir, fakeDir, ".md", true)
	if recDir.Code != http.StatusForbidden {
		t.Fatalf("expected 403 serving directory as raw file, got %d", recDir.Code)
	}

	realFile := filepath.Join(tmpDir, "note.md")
	if err := os.WriteFile(realFile, []byte("# raw note"), 0644); err != nil {
		t.Fatal(err)
	}
	reqFile := httptest.NewRequest(http.MethodGet, "/raw/docs/note.md", nil)
	recFile := httptest.NewRecorder()
	serveRegularRawFile(recFile, reqFile, realFile, ".md", true)
	if recFile.Code != http.StatusOK || !strings.Contains(recFile.Body.String(), "# raw note") {
		t.Fatalf("expected 200 serving regular raw file, got %d %q", recFile.Code, recFile.Body.String())
	}
}

func TestSafeResolveRejectsSymlinks(t *testing.T) {
	tmpDir := t.TempDir()
	repoDir := filepath.Join(tmpDir, "repo")
	outsideDir := filepath.Join(tmpDir, "outside")
	_ = os.MkdirAll(filepath.Join(repoDir, "real"), 0755)
	_ = os.MkdirAll(outsideDir, 0755)
	outsideFile := filepath.Join(outsideDir, "secret.md")
	_ = os.WriteFile(outsideFile, []byte("secret"), 0644)

	if err := os.Symlink(outsideDir, filepath.Join(repoDir, "linkdir")); err != nil {
		t.Skipf("symlinks unsupported: %v", err)
	}
	if err := os.Symlink(outsideFile, filepath.Join(repoDir, "real", "link.md")); err != nil {
		t.Skipf("symlinks unsupported: %v", err)
	}

	rm := NewRepoManager([]RepoConfig{{ID: "r", Name: "R", Path: repoDir, RoutePrefix: "/r"}})
	defer rm.Close()
	repo, err := rm.GetRepoByID("r")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := rm.SafeResolve(repo, "linkdir/secret.md"); err == nil {
		t.Fatal("expected SafeResolve to reject intermediate directory symlink")
	}
	if _, err := rm.SafeResolve(repo, "real/link.md"); err == nil {
		t.Fatal("expected SafeResolve to reject file symlink")
	}
}

func TestSingleDocShareRawTargetAllowlist(t *testing.T) {
	pdfShare := &ShareItem{Type: "doc", RelPath: "guide/book.pdf"}
	if !isAllowedSingleDocShareRawTarget(pdfShare, "guide/book.pdf", ".pdf") {
		t.Fatal("pdf share must allow exact target")
	}
	if isAllowedSingleDocShareRawTarget(pdfShare, "guide/other.pdf", ".pdf") || isAllowedSingleDocShareRawTarget(pdfShare, "guide/a.png", ".png") {
		t.Fatal("pdf share must reject sibling pdf or assets")
	}

	htmlShare := &ShareItem{Type: "doc", RelPath: "demo/index.html"}
	if !isAllowedSingleDocShareRawTarget(htmlShare, "demo/index.html", ".html") {
		t.Fatal("html share must allow exact html")
	}
	if !isAllowedSingleDocShareRawTarget(htmlShare, "demo/app.css", ".css") || !isAllowedSingleDocShareRawTarget(htmlShare, "demo/logo.png", ".png") {
		t.Fatal("html share must allow static assets")
	}
	if isAllowedSingleDocShareRawTarget(htmlShare, "demo/secret.html", ".html") || isAllowedSingleDocShareRawTarget(htmlShare, "demo/note.md", ".md") || isAllowedSingleDocShareRawTarget(htmlShare, "demo/other.pdf", ".pdf") {
		t.Fatal("html share must reject sibling html, md, and pdf")
	}

	mdShare := &ShareItem{Type: "doc", RelPath: "notes/a.md"}
	if !isAllowedSingleDocShareRawTarget(mdShare, "notes/pic.png", ".png") {
		t.Fatal("md share must allow sibling media")
	}
	if isAllowedSingleDocShareRawTarget(mdShare, "notes/b.md", ".md") || isAllowedSingleDocShareRawTarget(mdShare, "notes/x.html", ".html") || isAllowedSingleDocShareRawTarget(mdShare, "notes/x.js", ".js") {
		t.Fatal("md share must reject sibling md/html/js")
	}
}

func TestHandleSharesCRUDAndShareItemAndAudio(t *testing.T) {
	app, repoDir, stateDir, _ := newTestAppBundle(t)
	defer app.rm.Close()
	defer app.lq.Close()
	defer app.tts.Close()
	defer app.sm.Close()

	// Verify RepoConfig JSON redacts Path, IgnoreDirs, and IncludeDirs
	rawRepoJSON, err := json.Marshal(RepoConfig{
		ID:          "docs",
		Name:        "Docs",
		Path:        "/secret/host/path",
		RoutePrefix: "/docs",
		IgnoreDirs:  []string{".git"},
		IncludeDirs: []string{"vault_optin"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rawRepoJSON), "/secret/host/path") || strings.Contains(string(rawRepoJSON), ".git") || strings.Contains(string(rawRepoJSON), "vault_optin") {
		t.Fatalf("RepoConfig JSON leaked private fields: %s", string(rawRepoJSON))
	}

	// POST invalid json / invalid type / missing fields
	for _, tc := range []struct {
		body string
		code int
	}{
		{`{`, http.StatusBadRequest},
		{`{"repo_id":"","rel_path":""}`, http.StatusBadRequest},
		{`{"repo_id":"docs","rel_path":"README.md","type":"bad"}`, http.StatusBadRequest},
		{`{"repo_id":"missing","rel_path":"README.md"}`, http.StatusBadRequest},
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/shares", strings.NewReader(tc.body))
		rec := httptest.NewRecorder()
		app.handleShares(rec, req)
		if rec.Code != tc.code {
			t.Fatalf("POST /api/shares %s expected %d, got %d", tc.body, tc.code, rec.Code)
		}
	}

	// POST valid doc share
	createReq := httptest.NewRequest(http.MethodPost, "/api/shares", strings.NewReader(`{"repo_id":"docs","rel_path":"README.md","doc_title":"Welcome","expire_days":7,"passcode":"4321"}`))
	createRec := httptest.NewRecorder()
	app.handleShares(createRec, createReq)
	if createRec.Code != http.StatusOK {
		t.Fatalf("expected 200 creating share, got %d: %s", createRec.Code, createRec.Body.String())
	}
	var created struct {
		ShareID string     `json:"share_id"`
		Share   *ShareItem `json:"share"`
	}
	if err := json.Unmarshal(createRec.Body.Bytes(), &created); err != nil || created.ShareID == "" {
		t.Fatalf("failed decoding create response: %v %s", err, createRec.Body.String())
	}

	// GET single doc share & list all
	getSingle := httptest.NewRecorder()
	app.handleShares(getSingle, httptest.NewRequest(http.MethodGet, "/api/shares?repo=docs&path=README.md", nil))
	if getSingle.Code != http.StatusOK || !strings.Contains(getSingle.Body.String(), created.ShareID) {
		t.Fatalf("GET single share failed: %d %s", getSingle.Code, getSingle.Body.String())
	}
	getList := httptest.NewRecorder()
	app.handleShares(getList, httptest.NewRequest(http.MethodGet, "/api/shares", nil))
	if getList.Code != http.StatusOK || !strings.Contains(getList.Body.String(), created.ShareID) {
		t.Fatalf("GET list shares failed: %d %s", getList.Code, getList.Body.String())
	}

	// PUT passcode without expire_days keeps ExpiresAt unchanged
	origExpires := created.Share.ExpiresAt
	putReq := httptest.NewRequest(http.MethodPut, "/api/shares", strings.NewReader(fmt.Sprintf(`{"share_id":%q,"passcode":"9876"}`, created.ShareID)))
	putRec := httptest.NewRecorder()
	app.handleShares(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT share failed: %d %s", putRec.Code, putRec.Body.String())
	}
	var updated struct {
		Share *ShareItem `json:"share"`
	}
	_ = json.Unmarshal(putRec.Body.Bytes(), &updated)
	if updated.Share.ExpiresAt != origExpires || updated.Share.Passcode != "9876" {
		t.Fatalf("PUT passcode unexpectedly altered ExpiresAt: got %d want %d (pass=%q)", updated.Share.ExpiresAt, origExpires, updated.Share.Passcode)
	}

	// PUT invalid share returns 400; unsupported method returns 405
	putMiss := httptest.NewRecorder()
	app.handleShares(putMiss, httptest.NewRequest(http.MethodPut, "/api/shares", strings.NewReader(`{"share_id":"nope"}`)))
	if putMiss.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 updating missing share, got %d", putMiss.Code)
	}
	badMethod := httptest.NewRecorder()
	app.handleShares(badMethod, httptest.NewRequest(http.MethodPatch, "/api/shares", nil))
	if badMethod.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 on PATCH /api/shares, got %d", badMethod.Code)
	}

	// handleShareContent checks passcode, cache-control, and aggregate rate limit
	unauthRec := httptest.NewRecorder()
	app.handleShareContent(unauthRec, httptest.NewRequest(http.MethodGet, "/api/share/content?id="+created.ShareID, nil))
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without passcode, got %d", unauthRec.Code)
	}
	okReq := httptest.NewRequest(http.MethodGet, "/api/share/content?id="+created.ShareID, nil)
	okReq.Header.Set("X-DocLens-Passcode", "9876")
	okRec := httptest.NewRecorder()
	app.handleShareContent(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("expected 200 with passcode, got %d: %s", okRec.Code, okRec.Body.String())
	}
	if cc := okRec.Header().Get("Cache-Control"); !strings.Contains(cc, "private") {
		t.Fatalf("expected private Cache-Control on share content, got %q", cc)
	}

	// Folder share rejecting subpath == "."
	folderShare, err := app.sm.CreateShare("docs", "guide", "Guide", 7, "", "folder")
	if err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(repoDir, "guide", "README.md"), []byte("# Guide"), 0644)
	dotReq := httptest.NewRequest(http.MethodGet, "/api/share/audio.mp3?id="+folderShare.ID+"&subpath=.", nil)
	dotRec := httptest.NewRecorder()
	app.handleShareAudio(dotRec, dotReq)
	if dotRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on folder share audio subpath='.', got %d", dotRec.Code)
	}

	// handleShareAudio error paths + mock TTS happy path
	noIDRec := httptest.NewRecorder()
	app.handleShareAudio(noIDRec, httptest.NewRequest(http.MethodGet, "/api/share/audio.mp3?id=missing", nil))
	if noIDRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on missing share audio, got %d", noIDRec.Code)
	}
	badVoiceReq := httptest.NewRequest(http.MethodGet, "/api/share/audio.mp3?id="+created.ShareID+"&voice=../evil", nil)
	badVoiceReq.Header.Set("X-DocLens-Passcode", "9876")
	badVoiceRec := httptest.NewRecorder()
	app.handleShareAudio(badVoiceRec, badVoiceReq)
	if badVoiceRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on invalid voice, got %d", badVoiceRec.Code)
	}
	unauthAudioRec := httptest.NewRecorder()
	app.handleShareAudio(unauthAudioRec, httptest.NewRequest(http.MethodGet, "/api/share/audio.mp3?id="+created.ShareID, nil))
	if unauthAudioRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on protected share audio, got %d", unauthAudioRec.Code)
	}

	// Disabled TTS -> 503
	oldTTS := app.tts
	app.tts = NewTTSManagerWithConfig(stateDir, 10, TTSConfig{Provider: "disabled"})
	disReq := httptest.NewRequest(http.MethodGet, "/api/share/audio.mp3?id="+created.ShareID+"&voice=zh-CN-YunyangNeural", nil)
	disReq.Header.Set("X-DocLens-Passcode", "9876")
	disRec := httptest.NewRecorder()
	app.handleShareAudio(disRec, disReq)
	app.tts.Close()
	if disRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when TTS disabled, got %d", disRec.Code)
	}

	// Mock TTS provider -> 200 audio/mpeg + private, no-store
	mockTTS := NewTTSManagerWithConfig(stateDir, 10, TTSConfig{Provider: "disabled"})
	mockTTS.provider = &shareMockTTSProvider{
		name:      "mock",
		available: true,
		payload:   bytes.Repeat([]byte("A"), 2048),
	}
	app.tts = mockTTS
	audioReq := httptest.NewRequest(http.MethodGet, "/api/share/audio.mp3?id="+created.ShareID+"&voice=zh-CN-YunyangNeural", nil)
	audioReq.Header.Set("X-DocLens-Passcode", "9876")
	audioRec := httptest.NewRecorder()
	app.handleShareAudio(audioRec, audioReq)
	if audioRec.Code != http.StatusOK || audioRec.Header().Get("Content-Type") != "audio/mpeg" || audioRec.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("expected 200 audio/mpeg private no-store, got %d ct=%q cc=%q", audioRec.Code, audioRec.Header().Get("Content-Type"), audioRec.Header().Get("Cache-Control"))
	}
	app.tts.Close()
	app.tts = oldTTS

	// Aggregate passcode limiter kicks in after 25 attempts across different IPs
	aggShare, err := app.sm.CreateShare("docs", "README.md", "AggTest", 7, "1111", "doc")
	if err != nil {
		t.Fatal(err)
	}
	got429 := false
	for i := 0; i < 30; i++ {
		r := httptest.NewRequest(http.MethodGet, "/api/share/content?id="+aggShare.ID, nil)
		r.RemoteAddr = fmt.Sprintf("198.51.100.%d:1234", i+1)
		r.Header.Set("X-DocLens-Passcode", "0000")
		w := httptest.NewRecorder()
		app.handleShareContent(w, r)
		if w.Code == http.StatusTooManyRequests {
			got429 = true
			break
		}
	}
	if !got429 {
		t.Fatal("expected shareAggregateLimiter to return 429 across distinct IPs")
	}

	// handleShareItem GET -> 405, missing ID -> 400, not found -> 404, valid DELETE -> 200
	w405 := httptest.NewRecorder()
	app.handleShareItem(w405, httptest.NewRequest(http.MethodGet, "/api/shares/"+created.ShareID, nil))
	if w405.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405, got %d", w405.Code)
	}
	w400 := httptest.NewRecorder()
	app.handleShareItem(w400, httptest.NewRequest(http.MethodDelete, "/api/shares/", nil))
	if w400.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", w400.Code)
	}
	w404 := httptest.NewRecorder()
	app.handleShareItem(w404, httptest.NewRequest(http.MethodDelete, "/api/shares/does-not-exist", nil))
	if w404.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", w404.Code)
	}
	w200 := httptest.NewRecorder()
	app.handleShareItem(w200, httptest.NewRequest(http.MethodDelete, "/api/shares/"+aggShare.ID, nil))
	if w200.Code != http.StatusOK {
		t.Fatalf("expected 200 deleting active share, got %d: %s", w200.Code, w200.Body.String())
	}

	// Extra share.go coverage: Flush, Stats, ListShares filters
	app.sm.Flush()
	_, _, _ = app.sm.Stats()
	_ = app.sm.ListShares("docs", "active")
	_ = app.sm.ListShares("", "disabled")
	_ = app.sm.ListShares("", "expired")
}

func TestUserStateHTTPAndGzipRangeHardening(t *testing.T) {
	app, _, stateDir, _ := newTestAppBundle(t)
	defer app.rm.Close()
	defer app.lq.Close()
	defer app.tts.Close()
	defer app.sm.Close()
	app.us = NewUserStateManager(stateDir)

	// handleUserState GET/PUT/400/405
	getRec := httptest.NewRecorder()
	app.handleUserState(getRec, httptest.NewRequest(http.MethodGet, "/api/user-state", nil))
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET /api/user-state expected 200, got %d", getRec.Code)
	}
	putRec := httptest.NewRecorder()
	app.handleUserState(putRec, httptest.NewRequest(http.MethodPut, "/api/user-state", strings.NewReader(`{"favorites":[{"type":"file","path":"/docs/README.md","name":"README","timestamp":1000}],"favorites_updated_at":1000}`)))
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT /api/user-state expected 200, got %d: %s", putRec.Code, putRec.Body.String())
	}
	badJSON := httptest.NewRecorder()
	app.handleUserState(badJSON, httptest.NewRequest(http.MethodPut, "/api/user-state", strings.NewReader(`{`)))
	if badJSON.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on bad user-state JSON, got %d", badJSON.Code)
	}
	badMethod := httptest.NewRecorder()
	app.handleUserState(badMethod, httptest.NewRequest(http.MethodDelete, "/api/user-state", nil))
	if badMethod.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 on DELETE /api/user-state, got %d", badMethod.Code)
	}

	// gzipMiddleware skips Range requests and weakens ETag on compressed responses
	inner := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("ETag", `"strong-tag"`)
		_, _ = w.Write([]byte(strings.Repeat(`{"hello":"world"}`, 80)))
	})
	gzHandler := app.gzipMiddleware(inner)

	reqRange := httptest.NewRequest(http.MethodGet, "/test", nil)
	reqRange.Header.Set("Accept-Encoding", "gzip")
	reqRange.Header.Set("Range", "bytes=0-10")
	recRange := httptest.NewRecorder()
	gzHandler.ServeHTTP(recRange, reqRange)
	if recRange.Header().Get("Content-Encoding") == "gzip" {
		t.Fatal("gzip middleware must skip Range requests")
	}

	reqGz := httptest.NewRequest(http.MethodGet, "/test", nil)
	reqGz.Header.Set("Accept-Encoding", "gzip")
	recGz := httptest.NewRecorder()
	gzHandler.ServeHTTP(recGz, reqGz)
	if recGz.Header().Get("Content-Encoding") != "gzip" || !strings.HasPrefix(recGz.Header().Get("ETag"), "W/") {
		t.Fatalf("expected gzip with weakened ETag, got enc=%q etag=%q", recGz.Header().Get("Content-Encoding"), recGz.Header().Get("ETag"))
	}

	// Config helpers: resolveDefaultStateDir & applyMountedReposWithRoots
	_ = resolveDefaultStateDir()
	tmp := t.TempDir()
	reposRoot := filepath.Join(tmp, "repos")
	_ = os.MkdirAll(filepath.Join(reposRoot, "alpha"), 0755)
	_ = os.WriteFile(filepath.Join(reposRoot, "alpha", "README.md"), []byte("# Alpha"), 0644)
	cfg := &Config{Repositories: []RepoConfig{{ID: "docs", Name: "Docs", Path: filepath.Join(tmp, "missing"), RoutePrefix: "/docs"}}}
	applyMountedReposWithRoots(cfg, "", filepath.Join(tmp, "nodocs"), filepath.Join(tmp, "missing"), reposRoot)
	foundAlpha := false
	for _, r := range cfg.Repositories {
		if r.ID == "alpha" {
			foundAlpha = true
		}
	}
	if !foundAlpha {
		t.Fatalf("expected mounted repos auto-discovery of alpha, got %+v", cfg.Repositories)
	}

	// Default /data/docs placeholder gets replaced by /repos/* auto-discovery
	cfgDefault := &Config{Repositories: []RepoConfig{{ID: "docs", Name: "Docs", Path: "/data/docs", RoutePrefix: "/docs"}}}
	applyMountedReposWithRoots(cfgDefault, "", filepath.Join(tmp, "nodocs"), "/data/docs", reposRoot)
	if len(cfgDefault.Repositories) != 1 || cfgDefault.Repositories[0].ID != "alpha" {
		t.Fatalf("expected default placeholder replaced by alpha, got %+v", cfgDefault.Repositories)
	}

	// handleShareContent disabled & expired paths
	expShare, err := app.sm.CreateShare("docs", "README.md", "Exp", 1, "", "doc")
	if err != nil {
		t.Fatal(err)
	}
	disabled := true
	if _, err := app.sm.UpdateShare(expShare.ID, nil, nil, &disabled); err != nil {
		t.Fatal(err)
	}
	disRec := httptest.NewRecorder()
	app.handleShareContent(disRec, httptest.NewRequest(http.MethodGet, "/api/share/content?id="+expShare.ID, nil))
	if disRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on disabled share, got %d", disRec.Code)
	}

	// Expired share returns 403/410
	app.sm.mu.Lock()
	if s := app.sm.shares[expShare.ID]; s != nil {
		s.Disabled = false
		s.ExpiresAt = time.Now().Add(-time.Hour).Unix()
	}
	app.sm.mu.Unlock()
	expRec := httptest.NewRecorder()
	app.handleShareContent(expRec, httptest.NewRequest(http.MethodGet, "/api/share/content?id="+expShare.ID, nil))
	if expRec.Code != http.StatusForbidden && expRec.Code != http.StatusGone && expRec.Code != http.StatusNotFound {
		t.Fatalf("expected expired share rejected, got %d", expRec.Code)
	}

	// Folder share content + traversal rejection + buildVersionedIndexHTML + initDefaultDocs
	folderDir := filepath.Join(t.TempDir(), "defaultdocs")
	initDefaultDocs(&Config{Repositories: []RepoConfig{{ID: "docs", Name: "Docs", Path: folderDir, RoutePrefix: "/docs"}}})
	if _, err := os.Stat(filepath.Join(folderDir, "README.md")); err == nil {
		t.Fatal("initDefaultDocs must not write unsolicited README.md into non-placeholder paths")
	}
	if _, _, err := buildVersionedIndexHTML(mustSubWeb(t)); err != nil {
		t.Fatalf("buildVersionedIndexHTML failed: %v", err)
	}
	missRec := httptest.NewRecorder()
	app.handleShareContent(missRec, httptest.NewRequest(http.MethodGet, "/api/share/content", nil))
	if missRec.Code != http.StatusBadRequest && missRec.Code != http.StatusNotFound {
		t.Fatalf("expected 400/404 for missing share id, got %d", missRec.Code)
	}
	fShare, err := app.sm.CreateShare("docs", "guide", "Guide", 7, "", "folder")
	if err != nil {
		t.Fatal(err)
	}
	fRec := httptest.NewRecorder()
	app.handleShareContent(fRec, httptest.NewRequest(http.MethodGet, "/api/share/content?id="+fShare.ID+"&subpath=intro.md", nil))
	if fRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on folder share content, got %d: %s", fRec.Code, fRec.Body.String())
	}
	travRec := httptest.NewRecorder()
	app.handleShareContent(travRec, httptest.NewRequest(http.MethodGet, "/api/share/content?id="+fShare.ID+"&subpath=../README.md", nil))
	if travRec.Code != http.StatusForbidden && travRec.Code != http.StatusBadRequest && travRec.Code != http.StatusNotFound {
		t.Fatalf("expected folder traversal rejected, got %d", travRec.Code)
	}
	rawTrav := httptest.NewRecorder()
	app.handleShareRaw(rawTrav, httptest.NewRequest(http.MethodGet, "/api/share/raw?id="+fShare.ID+"&file=../README.md", nil))
	if rawTrav.Code != http.StatusForbidden && rawTrav.Code != http.StatusBadRequest && rawTrav.Code != http.StatusNotFound {
		t.Fatalf("expected raw share traversal rejected, got %d", rawTrav.Code)
	}
	rawHTML := httptest.NewRecorder()
	app.handleShareRaw(rawHTML, httptest.NewRequest(http.MethodGet, "/api/share/raw?id="+fShare.ID+"&file=page.html", nil))
	if rawHTML.Code != http.StatusOK || !strings.Contains(rawHTML.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("expected sandboxed 200 for folder html raw, got %d csp=%q", rawHTML.Code, rawHTML.Header().Get("Content-Security-Policy"))
	}
	// handleShareItem returns 200 for newly created share cleanup
	delF := httptest.NewRecorder()
	app.handleShareItem(delF, httptest.NewRequest(http.MethodDelete, "/api/shares/"+fShare.ID, nil))
	if delF.Code != http.StatusOK {
		t.Fatalf("expected 200 deleting folder share, got %d", delF.Code)
	}
}

func mustSubWeb(t *testing.T) fs.FS {
	t.Helper()
	sub, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		t.Fatal(err)
	}
	return sub
}

func TestAuthNoStoreAndPasswordLenAndConfigSync(t *testing.T) {
	app, _, _, _ := newTestAppBundle(t)
	defer app.rm.Close()
	defer app.lq.Close()
	defer app.tts.Close()
	defer app.sm.Close()

	// /api/auth/me sets Cache-Control: private, no-store
	meRec := httptest.NewRecorder()
	app.handleAuthMe(meRec, httptest.NewRequest(http.MethodGet, "/api/auth/me", nil))
	if meRec.Code != http.StatusOK || meRec.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("expected 200 with private, no-store on /api/auth/me, got %d cc=%q", meRec.Code, meRec.Header().Get("Cache-Control"))
	}

	// Password > 72 bytes cleanly returns 401 (not 500)
	longPass := strings.Repeat("p", 80)
	loginReq := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(fmt.Sprintf(`{"password":%q}`, longPass)))
	loginReq.RemoteAddr = "203.0.113.55:1234"
	loginRec := httptest.NewRecorder()
	app.handleLogin(loginRec, loginReq)
	if loginRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for >72B password, got %d: %s", loginRec.Code, loginRec.Body.String())
	}

	// syncAuthPassword rejects >72B password and keeps idempotent hash for same password
	cfgLong := &Config{Auth: AuthConfig{InitialPass: longPass}}
	if _, err := syncAuthPassword(cfgLong); err == nil {
		t.Fatal("expected syncAuthPassword to reject >72B password")
	}
	cfg := &Config{Auth: AuthConfig{InitialPass: "admin888"}}
	changed, err := syncAuthPassword(cfg)
	if err != nil || !changed || !cfg.Auth.UsingDefaultPass {
		t.Fatalf("expected syncAuthPassword to hash default password, changed=%v err=%v default=%v", changed, err, cfg.Auth.UsingDefaultPass)
	}
	firstHash := cfg.Auth.PasswordHash
	changed2, err2 := syncAuthPassword(cfg)
	if err2 != nil || changed2 || cfg.Auth.PasswordHash != firstHash {
		t.Fatalf("expected idempotent hash on second syncAuthPassword call, changed=%v err=%v", changed2, err2)
	}

	// ValidateSessionToken rejects blank secret
	if ValidateSessionToken("anything", "") {
		t.Fatal("expected ValidateSessionToken to reject blank secret")
	}

	// LoadConfig / SaveConfig atomic roundtrip & port validation
	tmpCfg := filepath.Join(t.TempDir(), "config.yaml")
	cfg.Port = 0
	cfg.Auth.SessionDays = 0
	cfg.StateDir = t.TempDir()
	if err := SaveConfig(tmpCfg, cfg); err != nil {
		t.Fatalf("SaveConfig failed: %v", err)
	}
	loaded, err := LoadConfig(tmpCfg)
	if err != nil {
		t.Fatalf("LoadConfig failed: %v", err)
	}
	if loaded.Port != 18086 || loaded.Auth.SessionDays != 30 || !loaded.Auth.UsingDefaultPass {
		t.Fatalf("unexpected loaded defaults: port=%d sessionDays=%d defaultPass=%v", loaded.Port, loaded.Auth.SessionDays, loaded.Auth.UsingDefaultPass)
	}
}

func TestListenQueueHandlersClearProgressAndClose(t *testing.T) {
	app, _, stateDir, _ := newTestAppBundle(t)
	defer app.rm.Close()
	defer app.tts.Close()
	defer app.sm.Close()
	app.lq.Close()

	app.lq = NewListenQueueManager(stateDir, app.rm, app.tts)

	// POST item
	addReq := httptest.NewRequest(http.MethodPost, "/api/listen-queue", strings.NewReader(`{"RepoID":"docs","Path":"README.md","Title":"Welcome"}`))
	addRec := httptest.NewRecorder()
	app.handleListenQueue(addRec, addReq)
	if addRec.Code != http.StatusOK {
		t.Fatalf("expected 200 adding listen item, got %d: %s", addRec.Code, addRec.Body.String())
	}
	var added struct {
		Item ListenItem `json:"item"`
	}
	_ = json.Unmarshal(addRec.Body.Bytes(), &added)

	// GET snapshot
	getRec := httptest.NewRecorder()
	app.handleListenQueue(getRec, httptest.NewRequest(http.MethodGet, "/api/listen-queue", nil))
	if getRec.Code != http.StatusOK || !strings.Contains(getRec.Body.String(), added.Item.ID) {
		t.Fatalf("GET listen queue failed: %d %s", getRec.Code, getRec.Body.String())
	}

	// Progress update (hit + miss + bad method)
	pHit := httptest.NewRecorder()
	app.handleListenProgress(pHit, httptest.NewRequest(http.MethodPost, "/api/listen-progress", strings.NewReader(fmt.Sprintf(`{"id":%q,"position":12.5,"status":"playing"}`, added.Item.ID))))
	if pHit.Code != http.StatusNoContent {
		t.Fatalf("expected 204 saving progress, got %d", pHit.Code)
	}
	pMiss := httptest.NewRecorder()
	app.handleListenProgress(pMiss, httptest.NewRequest(http.MethodPost, "/api/listen-progress", strings.NewReader(`{"id":"missing","position":1,"status":"playing"}`)))
	if pMiss.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on missing listen item progress, got %d", pMiss.Code)
	}
	p405 := httptest.NewRecorder()
	app.handleListenProgress(p405, httptest.NewRequest(http.MethodGet, "/api/listen-progress", nil))
	if p405.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 on GET /api/listen-progress, got %d", p405.Code)
	}

	// DELETE all -> clear()
	delAll := httptest.NewRecorder()
	app.handleListenQueue(delAll, httptest.NewRequest(http.MethodDelete, "/api/listen-queue", nil))
	if delAll.Code != http.StatusNoContent {
		t.Fatalf("expected 204 clearing listen queue, got %d", delAll.Code)
	}
	if len(app.lq.snapshot().Items) != 0 {
		t.Fatal("expected empty queue after clear()")
	}

	// Close safety: calling prepare after Close must not panic
	app.lq.Close()
	app.lq.prepare(added.Item)
}

func TestUserStatePerSectionMerge(t *testing.T) {
	um := NewUserStateManager(t.TempDir())
	favs := []UserFavoriteItem{{Path: "/docs/a.md", Name: "A", Timestamp: 100}}
	recent := []UserRecentRead{{Path: "/docs/b.md", Name: "B", Timestamp: 200}}
	if _, err := um.ApplyPatch(UserStatePatch{
		Favorites:          &favs,
		FavoritesUpdatedAt: 500,
		RecentReads:        &recent,
		RecentUpdatedAt:    600,
	}); err != nil {
		t.Fatal(err)
	}

	// Patch with older FavoritesUpdatedAt (100) and newer RecentUpdatedAt (900)
	oldFavs := []UserFavoriteItem{}
	newRecent := []UserRecentRead{{Path: "/docs/c.md", Name: "C", Timestamp: 900}}
	merged, err := um.ApplyPatch(UserStatePatch{
		Favorites:          &oldFavs,
		FavoritesUpdatedAt: 100,
		RecentReads:        &newRecent,
		RecentUpdatedAt:    900,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(merged.Favorites) != 1 || merged.Favorites[0].Path != "/docs/a.md" {
		t.Fatalf("stale favorites patch overwrote newer favorites: %+v", merged.Favorites)
	}
	if len(merged.RecentReads) != 1 || merged.RecentReads[0].Path != "/docs/c.md" {
		t.Fatalf("newer recent reads patch did not apply: %+v", merged.RecentReads)
	}
}

func TestServerBuildVersionedSWAndWriters(t *testing.T) {
	webSub, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		t.Fatal(err)
	}
	swBytes, err := buildVersionedServiceWorker(webSub, "deadbeef1234")
	if err != nil {
		t.Fatalf("buildVersionedServiceWorker failed: %v", err)
	}
	sw := string(swBytes)
	if !strings.Contains(sw, "const APP_VERSION = 'deadbeef1234';") {
		t.Fatal("expected APP_VERSION placeholder to be replaced")
	}
	for _, mod := range []string{"i18n-zh.js", "i18n-en.js", "auth.js", "doc-cache.js", "fab.js", "markdown-code.js"} {
		if !strings.Contains(sw, mod) {
			t.Fatalf("expected precache shell to include %s", mod)
		}
	}

	rec := httptest.NewRecorder()
	srw := &statusLoggingResponseWriter{ResponseWriter: rec}
	if srw.Unwrap() != rec {
		t.Fatal("statusLoggingResponseWriter.Unwrap mismatch")
	}
	srw.WriteHeader(http.StatusCreated)
	srw.WriteHeader(http.StatusOK) // duplicate ignored
	if srw.statusCode != http.StatusCreated {
		t.Fatalf("expected first status 201 preserved, got %d", srw.statusCode)
	}

	grw := &gzipResponseWriter{ResponseWriter: rec}
	if grw.Unwrap() != rec {
		t.Fatal("gzipResponseWriter.Unwrap mismatch")
	}
	grw.Flush()
}

func TestExportPagesHardeningAndCLI(t *testing.T) {
	tmp := t.TempDir()
	home, _ := os.UserHomeDir()
	if home != "" {
		if _, err := validateSafeOutDir(home); err == nil {
			t.Fatal("expected validateSafeOutDir to reject $HOME")
		}
	}
	cwd, _ := os.Getwd()
	if _, err := validateSafeOutDir(cwd); err == nil {
		t.Fatal("expected validateSafeOutDir to reject CWD")
	}
	repoRoot := filepath.Join(tmp, "repo")
	_ = os.MkdirAll(repoRoot, 0755)
	if _, err := validateSafeOutDir(repoRoot, repoRoot); err == nil {
		t.Fatal("expected validateSafeOutDir to reject repo root")
	}
	if _, err := validateSafeOutDir(tmp, repoRoot); err == nil {
		t.Fatal("expected validateSafeOutDir to reject ancestor of repo root")
	}

	resp := &FileContentResponse{
		Type:        "markdown",
		Frontmatter: map[string]any{"title": "Price $1 & `Code`"},
		Content:     "---\ntitle: Price $1 & `Code`\n---\nRead [Guide](https://example.com) with `go test`\n",
	}
	title := deriveDocTitle("doc.md", resp)
	if !strings.Contains(title, "$1") || strings.Contains(title, "---") {
		t.Fatalf("unexpected derived title: %q", title)
	}
	h1Resp := &FileContentResponse{
		Type:    "markdown",
		Content: "---\ntags: [a]\n---\n# Heading $1\nBody text.",
	}
	if h1Title := deriveDocTitle("doc.md", h1Resp); h1Title != "Heading $1" {
		t.Fatalf("unexpected H1 derived title: %q", h1Title)
	}
	summary := deriveDocSummary(resp)
	if !strings.Contains(summary, "Guide") || !strings.Contains(summary, "go test") {
		t.Fatalf("deriveDocSummary dropped inline link/code text: %q", summary)
	}

	overrides := make([]rawHeaderOverride, 0, 60)
	for i := 0; i < 60; i++ {
		overrides = append(overrides, rawHeaderOverride{URLPath: fmt.Sprintf("/raw/book/p%d.html", i), Kind: "html"})
	}
	headers := buildCloudflareHeaders("default-src 'self'; form-action 'self'", []string{"/book"}, overrides)
	if !strings.Contains(headers, "/raw/*") {
		t.Fatal("expected blanket /raw/* sandbox rule")
	}
	if strings.Contains(headers, "/raw/*.html") || strings.Contains(headers, "/raw/*.svg") {
		t.Fatalf("found unsupported CF Pages suffix wildcard in _headers:\n%s", headers)
	}
	if strings.Count(headers, "/raw/book/p") > 50 {
		t.Fatal("expected exact raw header overrides capped at 50")
	}

	// runBuildPagesCLI error & end-to-end success
	if err := runBuildPagesCLI([]string{}); err == nil {
		t.Fatal("expected error when neither --dir nor --config specified")
	}
	bookDir := filepath.Join(tmp, "book")
	outDir := filepath.Join(tmp, "out")
	_ = os.MkdirAll(filepath.Join(bookDir, "sub"), 0755)
	_ = os.WriteFile(filepath.Join(bookDir, "README.md"), []byte("---\ntitle: Cost $1\n---\n# Cost $1\nSee [docs](sub/note.md) and `fmt.Println`.\n"), 0644)
	_ = os.WriteFile(filepath.Join(bookDir, "sub", "note.md"), []byte("# Sub Note\nContent here.\n"), 0644)
	_ = os.WriteFile(filepath.Join(bookDir, "sub", "demo.html"), []byte("<h1>Hi</h1>"), 0644)
	if err := runBuildPagesCLI([]string{"--dir", bookDir, "--out", outDir, "--title", "Smoke $1"}); err != nil {
		t.Fatalf("runBuildPagesCLI failed: %v", err)
	}
	hdrBytes, err := os.ReadFile(filepath.Join(outDir, "_headers"))
	if err != nil || !strings.Contains(string(hdrBytes), "/raw/*") {
		t.Fatalf("missing or invalid _headers: %v", err)
	}
}

func TestMiscHardeningHelpers(t *testing.T) {
	// frontmatter NaN/Inf -> nil (JSON marshalable)
	if normalizeYamlValue(math.NaN()) != nil || normalizeYamlValue(math.Inf(1)) != nil || normalizeYamlValue(math.Inf(-1)) != nil {
		t.Fatal("expected NaN/Inf normalized to nil")
	}
	if _, err := json.Marshal(normalizeYamlValue(map[string]any{"x": math.NaN()})); err != nil {
		t.Fatalf("normalized map must marshal to JSON: %v", err)
	}

	// detectFileType handles Dockerfile/Makefile/justfile/.mdown/.pdf/.html
	cases := map[[2]string]string{
		{"Dockerfile", ""}:       "code",
		{"Makefile", ""}:         "code",
		{"justfile", ""}:         "code",
		{"note.mdown", ".mdown"}: "markdown",
		{"doc.pdf", ".pdf"}:      "pdf",
		{"page.html", ".html"}:   "html",
	}
	for k, want := range cases {
		if got := detectFileType(k[0], k[1]); got != want {
			t.Fatalf("detectFileType(%q, %q) = %q, want %q", k[0], k[1], got, want)
		}
	}

	// Search handles >64KB line & Dockerfile & RoutePrefix "/"
	tmpDir := t.TempDir()
	longLine := strings.Repeat("a", 80*1024) + " NEEDLE_LONG_LINE " + strings.Repeat("b", 1024)
	_ = os.WriteFile(filepath.Join(tmpDir, "big.md"), []byte(longLine), 0644)
	_ = os.WriteFile(filepath.Join(tmpDir, "Dockerfile"), []byte("FROM scratch\nLABEL key=DOCKER_TOKEN\n"), 0644)
	rm := NewRepoManager([]RepoConfig{{ID: "root", Name: "Root", Path: tmpDir, RoutePrefix: "/"}})
	defer rm.Close()
	if got, rel, err := rm.FindRepoByRoute("/big.md"); err != nil || got == nil || got.ID != "root" || rel != "big.md" {
		t.Fatalf("FindRepoByRoute('/') failed: repo=%+v rel=%q err=%v", got, rel, err)
	}
	if res, err := rm.Search("root", "NEEDLE_LONG_LINE", "content", 10); err != nil || len(res) != 1 {
		t.Fatalf("expected search to match >64KB line, got %d results (err=%v)", len(res), err)
	}
	if res, err := rm.Search("root", "DOCKER_TOKEN", "content", 10); err != nil || len(res) != 1 {
		t.Fatalf("expected search to match Dockerfile, got %d results (err=%v)", len(res), err)
	}

	// TTS providers
	dis := BuildTTSProvider(TTSConfig{Provider: "disabled"})
	if dis.Name() != "disabled" || dis.Available() {
		t.Fatal("expected disabled provider")
	}
	if err := dis.SynthesizeToFile(context.Background(), "hi", "v", filepath.Join(tmpDir, "x.mp3")); err == nil {
		t.Fatal("expected disabled provider error")
	}
	oa := BuildTTSProvider(TTSConfig{Provider: "openai", APIBase: "https://api.example.com/v1", Model: "kokoro-v1"})
	if oaP, ok := oa.(*OpenAICompatTTSProvider); !ok || oaP.Model() != "kokoro-v1" || oaP.Name() != "openai" {
		t.Fatalf("unexpected openai provider: %#v", oa)
	}
	edge := BuildTTSProvider(TTSConfig{Provider: "edge-cli"})
	if edge.Name() != "edge-cli" {
		t.Fatalf("unexpected edge provider name: %q", edge.Name())
	}

	// observability parseLogLevel
	if parseLogLevel("debug") != slog.LevelDebug || parseLogLevel("warn") != slog.LevelWarn || parseLogLevel("error") != slog.LevelError || parseLogLevel("unknown") != slog.LevelInfo {
		t.Fatal("unexpected parseLogLevel results")
	}

	// main resolveConfigPath
	t.Setenv("DOCLENS_CONFIG", "/env/cfg.yaml")
	if got := resolveConfigPath("/flag/cfg.yaml"); got != "/flag/cfg.yaml" {
		t.Fatalf("flag should override env, got %q", got)
	}
	if got := resolveConfigPath("config.yaml"); got != "/env/cfg.yaml" {
		t.Fatalf("env fallback failed, got %q", got)
	}

	// watcher_fs_linux helpers
	_ = formatPermissionHint(tmpDir)
	_ = isMountedPath(tmpDir)

	// watcher dynamic budget downgrade to SWR when maxDirs exhausted
	wDir := filepath.Join(tmpDir, "watchrepo")
	_ = os.MkdirAll(filepath.Join(wDir, "d1"), 0755)
	_ = os.MkdirAll(filepath.Join(wDir, "d2"), 0755)
	wRM := NewRepoManager([]RepoConfig{{ID: "w", Name: "W", Path: wDir, RoutePrefix: "/w"}})
	defer wRM.Close()
	rw := NewRepoWatcher(context.Background(), wRM, WatchConfig{Enabled: ptrBool(true), Mode: "fsnotify", MaxDirs: 2, DebounceMS: 50, SWRSeconds: 60}, func(string, string) {})
	defer rw.Close()
	time.Sleep(150 * time.Millisecond)
	_, modes := rw.Stats()
	if modes["w"] != "swr" {
		t.Fatalf("expected repo with 3 dirs and maxDirs=2 to downgrade to swr, got %q", modes["w"])
	}
}

func ptrBool(v bool) *bool { return &v }
