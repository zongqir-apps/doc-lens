package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandleRenderShellHTML(t *testing.T) {
	const localToken = "test-loopback-token-0123456789abcdef"
	cfg := &Config{
		Auth: AuthConfig{
			SessionSecret: "test-session-secret-0123456789abcdef",
			LocalAPIToken: localToken,
		},
	}
	app := &App{cfg: cfg}
	handler := app.requireAuth(app.handleRenderShellHTML)

	// 1. Unauthenticated request is rejected
	reqUnauth := httptest.NewRequest(http.MethodGet, "/api/render.html", nil)
	reqUnauth.RemoteAddr = "127.0.0.1:54321"
	recUnauth := httptest.NewRecorder()
	handler(recUnauth, reqUnauth)
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauthenticated, got %d", recUnauth.Code)
	}

	// 2. Authenticated loopback request returns clean self-contained HTML
	reqOk := httptest.NewRequest(http.MethodGet, "/api/render.html", nil)
	reqOk.RemoteAddr = "127.0.0.1:54321"
	reqOk.Header.Set("Authorization", "Bearer "+localToken)
	recOk := httptest.NewRecorder()
	handler(recOk, reqOk)
	if recOk.Code != http.StatusOK {
		t.Fatalf("expected 200 ok, got %d", recOk.Code)
	}
	if ct := recOk.Header().Get("Content-Type"); ct != "text/html; charset=utf-8" {
		t.Fatalf("unexpected Content-Type: %q", ct)
	}
	etag := recOk.Header().Get("ETag")
	if !strings.HasPrefix(etag, `"render_`) {
		t.Fatalf("expected ETag prefix \"render_, got %q", etag)
	}
	body := recOk.Body.String()
	if !strings.Contains(body, "doclens:ready") {
		t.Fatalf("expected render shell body to contain doclens:ready handshake")
	}
	if strings.Contains(body, "is-paseo-embed") {
		t.Fatalf("render shell must not contain is-paseo-embed")
	}
	if strings.Contains(body, `src="/js/`) || strings.Contains(body, `href="/css/`) {
		t.Fatalf("render shell must not contain external /js/ or /css/ references")
	}

	// 3. Matching If-None-Match returns 304 Not Modified
	req304 := httptest.NewRequest(http.MethodGet, "/api/render.html", nil)
	req304.RemoteAddr = "127.0.0.1:54321"
	req304.Header.Set("Authorization", "Bearer "+localToken)
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	handler(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 for matching ETag, got %d", rec304.Code)
	}

	// 4. POST is rejected with 405 Method Not Allowed
	reqPost := httptest.NewRequest(http.MethodPost, "/api/render.html", nil)
	reqPost.RemoteAddr = "127.0.0.1:54321"
	reqPost.Header.Set("Authorization", "Bearer "+localToken)
	recPost := httptest.NewRecorder()
	handler(recPost, reqPost)
	if recPost.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 for POST, got %d", recPost.Code)
	}
}
