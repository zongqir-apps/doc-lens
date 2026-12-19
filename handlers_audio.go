package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func (a *App) handleAudioVoices(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	_ = json.NewEncoder(w).Encode(AvailableVoices)
}

func cleanDocRelPath(repo *RepoConfig, rawPath string) string {
	p := strings.TrimSpace(rawPath)
	prefix := "/" + strings.Trim(repo.RoutePrefix, "/") + "/"
	norm := "/" + strings.TrimLeft(p, "/")
	if prefix != "//" && strings.HasPrefix(norm, prefix) {
		p = strings.TrimPrefix(norm, prefix)
	}
	p = strings.Trim(p, "/\\")
	return filepath.ToSlash(filepath.Clean(filepath.FromSlash(p)))
}

func buildAudioStreamURL(repoID, relPath, voice string, modTime int64) string {
	q := url.Values{}
	q.Set("repo", repoID)
	q.Set("path", relPath)
	q.Set("voice", voice)
	if modTime > 0 {
		q.Set("v", strconv.FormatInt(modTime, 10))
	}
	return "/api/audio.mp3?" + q.Encode()
}

func isReadableForTTS(docType string) bool {
	return docType == "markdown" || docType == "text"
}

type AudioGenReq struct {
	RepoID string `json:"repo"`
	Path   string `json:"path"`
	Voice  string `json:"voice"`
}

func (a *App) handleAudioGenerate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
	var req AudioGenReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid json body")
		return
	}

	voice, err := NormalizeVoice(req.Voice)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid voice")
		return
	}

	repo, err := a.rm.GetRepoByID(req.RepoID)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "repo not found")
		return
	}

	cleanPath := cleanDocRelPath(repo, req.Path)
	cachedDoc, err := a.rm.GetCachedFile(repo, cleanPath)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "file not found")
		return
	}
	if !isReadableForTTS(cachedDoc.Resp.Type) {
		writeJSONError(w, http.StatusBadRequest, "document type does not support TTS")
		return
	}
	cleanPath = cachedDoc.Resp.RelPath

	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()

	cacheFile, err := a.tts.Synthesize(ctx, req.RepoID, cleanPath, voice, cachedDoc.ModTime, cachedDoc.Resp.Content)
	if err != nil {
		if errors.Is(err, ErrTTSUnavailable) {
			writeJSONError(w, http.StatusServiceUnavailable, "tts provider unavailable")
			return
		}
		writeJSONError(w, http.StatusInternalServerError, "audio synthesis failed")
		return
	}

	fi, _ := os.Stat(cacheFile)
	var size int64
	if fi != nil {
		size = fi.Size()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status": "ready",
		"size":   size,
		"voice":  voice,
		"url":    buildAudioStreamURL(req.RepoID, cleanPath, voice, cachedDoc.ModTime),
	})
}

func (a *App) handleAudio(w http.ResponseWriter, r *http.Request) {
	repoID := r.URL.Query().Get("repo")
	relPath := r.URL.Query().Get("path")
	rawVoice := r.URL.Query().Get("voice")
	checkOnly := r.URL.Query().Get("check") == "true"

	voice, err := NormalizeVoice(rawVoice)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid voice")
		return
	}

	repo, err := a.rm.GetRepoByID(repoID)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "repo not found")
		return
	}

	cleanPath := cleanDocRelPath(repo, relPath)
	cachedDoc, err := a.rm.GetCachedFile(repo, cleanPath)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "file not found")
		return
	}
	if !isReadableForTTS(cachedDoc.Resp.Type) {
		writeJSONError(w, http.StatusBadRequest, "document type does not support TTS")
		return
	}
	cleanPath = cachedDoc.Resp.RelPath

	cacheFile := a.tts.getAudioCachePath(repoID, cleanPath, voice, cachedDoc.ModTime)
	fi, err := os.Stat(cacheFile)
	cached := err == nil && fi.Size() > 1024

	if checkOnly {
		var sz int64
		if cached {
			sz = fi.Size()
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"cached": cached,
			"size":   sz,
			"voice":  voice,
			"url":    buildAudioStreamURL(repoID, cleanPath, voice, cachedDoc.ModTime),
		})
		return
	}

	if !cached {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
		defer cancel()
		cacheFile, err = a.tts.Synthesize(ctx, repoID, cleanPath, voice, cachedDoc.ModTime, cachedDoc.Resp.Content)
		if err != nil {
			if errors.Is(err, ErrTTSUnavailable) {
				writeJSONError(w, http.StatusServiceUnavailable, "tts provider unavailable")
				return
			}
			writeJSONError(w, http.StatusInternalServerError, "audio synthesis failed")
			return
		}
	} else if r.Header.Get("Range") == "" && r.Header.Get("If-Range") == "" && time.Since(fi.ModTime()) >= time.Hour {
		now := time.Now()
		_ = os.Chtimes(cacheFile, now, now)
	}

	w.Header().Set("Content-Type", "audio/mpeg")
	if v := r.URL.Query().Get("v"); v != "" && v == strconv.FormatInt(cachedDoc.ModTime, 10) {
		w.Header().Set("Cache-Control", "private, max-age=86400")
	} else {
		w.Header().Set("Cache-Control", "private, no-cache")
	}
	http.ServeFile(w, r, cacheFile)
}
