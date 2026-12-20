package main

import (
	"crypto/sha256"
	_ "embed"
	"fmt"
	"net/http"
)

//go:embed embed_render/render.html
var embeddedRenderHTML []byte

var embeddedRenderETag = func() string {
	sum := sha256.Sum256(embeddedRenderHTML)
	return fmt.Sprintf(`"render_%x"`, sum[:10])
}()

func (a *App) handleRenderShellHTML(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("ETag", embeddedRenderETag)
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if etagMatches(r.Header.Get("If-None-Match"), embeddedRenderETag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(embeddedRenderHTML)
}
