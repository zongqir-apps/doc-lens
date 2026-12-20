package main

import (
	"encoding/json"
	"net/http"
)

func (a *App) sessionSigningKey() string {
	if a == nil || a.cfg == nil {
		return ""
	}
	return DeriveSessionSigningKey(a.cfg.Auth.SessionSecret, a.cfg.Auth.PasswordHash, a.sessions.Current())
}

func (a *App) ttsAvailable() bool {
	if a != nil && a.tts != nil {
		return a.tts.IsAvailable()
	}
	return IsTTSAvailable()
}

func (a *App) isRequestAuthenticated(r *http.Request) bool {
	if a == nil || a.cfg == nil {
		return false
	}
	return IsAuthenticatedWithLocalToken(r, a.sessionSigningKey(), a.cfg.Auth.LocalAPIToken)
}

func (a *App) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !a.isRequestAuthenticated(r) {
			writeJSONError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		next(w, r)
	}
}

func (a *App) handleLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	ip := GetClientIP(r)

	// 先执行单 IP 频控与锁定，防止单个恶意 IP 耗尽全局登录令牌桶影响正常用户
	if !limiter.AllowAttempt(ip) {
		writeJSONError(w, http.StatusTooManyRequests, "too many attempts, please slow down")
		return
	}

	// 密码错误锁定限制（15分钟输错5次锁定）
	if !limiter.Allow(ip) {
		writeJSONError(w, http.StatusTooManyRequests, "too many attempts, locked for 15 minutes")
		return
	}

	// 全局登录请求限流（防止分布式请求耗尽 NAS CPU）
	if !globalLoginLimiter.Allow("global_login", 10.0, 20.0) {
		writeJSONError(w, http.StatusTooManyRequests, "system busy, please try again later")
		return
	}

	// 安全加固：限制请求体最大 1KB，防止巨型 Body OOM
	r.Body = http.MaxBytesReader(w, r.Body, 1024)

	var req struct {
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid json request")
		return
	}

	if len(req.Password) > 72 || !VerifyPassword(a.cfg.Auth.PasswordHash, req.Password) {
		limiter.RecordFail(ip)
		writeJSONError(w, http.StatusUnauthorized, "invalid password")
		return
	}

	limiter.Reset(ip)
	token, err := CreateSessionToken(a.sessionSigningKey(), a.cfg.Auth.SessionDays)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "failed to generate session")
		return
	}

	// 安全边界：仅通过 HttpOnly Cookie 下发会话凭据，不再在响应 JSON 暴露明文 token
	SetAuthCookie(w, r, token, a.cfg.Auth.SessionDays)
	resp := map[string]any{
		"success":     true,
		"expires":     a.cfg.Auth.SessionDays,
		"tts_enabled": a.ttsAvailable(),
	}
	if len(a.cfg.ShareChannels) > 0 {
		resp["share_channels"] = a.cfg.ShareChannels
	}
	writeJSON(w, http.StatusOK, resp)
}

func (a *App) handleLogout(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	revokedAll := false
	if r.URL.Query().Get("all") == "true" && a.isRequestAuthenticated(r) && a.sessions != nil {
		if _, err := a.sessions.RevokeAll(); err == nil {
			revokedAll = true
		}
	}
	ClearAuthCookie(w, r)
	writeJSON(w, http.StatusOK, map[string]bool{
		"success":     true,
		"revoked_all": revokedAll,
	})
}

func (a *App) handleRevokeAllSessions(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if a.sessions == nil {
		writeJSONError(w, http.StatusInternalServerError, "session store unavailable")
		return
	}
	epoch, err := a.sessions.RevokeAll()
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "failed to revoke sessions")
		return
	}
	ClearAuthCookie(w, r)
	writeJSON(w, http.StatusOK, map[string]any{
		"success":     true,
		"revoked_all": true,
		"epoch":       epoch,
	})
}

func (a *App) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	authed := a.isRequestAuthenticated(r)
	resp := map[string]any{
		"authenticated": authed,
		"tts_enabled":   a.ttsAvailable(),
	}
	if authed {
		if len(a.cfg.ShareChannels) > 0 {
			resp["share_channels"] = a.cfg.ShareChannels
		}
		if r.URL.Query().Get("bootstrap") == "1" {
			if a.rm != nil {
				resp["repos"] = a.rm.GetRepoSummaries()
				if r.URL.Query().Get("recent") == "1" {
					if recent, err := a.rm.GetRecentFiles("all", 24); err == nil {
						resp["global_recent"] = recent
					}
				}
			}
			if a.us != nil {
				resp["user_state"] = a.us.Snapshot()
			}
		}
	}
	writeJSON(w, http.StatusOK, resp)
}
