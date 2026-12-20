package main

import (
	"crypto/sha256"
	_ "embed"
	"fmt"
	"net/http"
)

//go:embed embed_paseo/embed.html
var embeddedPaseoHTML []byte

var embeddedPaseoETag = func() string {
	sum := sha256.Sum256(embeddedPaseoHTML)
	return fmt.Sprintf(`"paseo_%x"`, sum[:10])
}()

func (a *App) handlePaseoEmbedHTML(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("ETag", embeddedPaseoETag)
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if etagMatches(r.Header.Get("If-None-Match"), embeddedPaseoETag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	_, _ = w.Write(embeddedPaseoHTML)
}
