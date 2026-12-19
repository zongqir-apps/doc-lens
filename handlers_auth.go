package main

import (
	"encoding/json"
	"net/http"
)

func (a *App) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !IsAuthenticated(r, a.cfg.Auth.SessionSecret) {
			writeJSONError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		next(w, r)
	}
}

func (a *App) handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	ip := GetClientIP(r)

	// 全局登录请求限流（防止分布式请求耗尽 NAS CPU）
	if !globalLoginLimiter.Allow("global_login", 10.0, 20.0) {
		writeJSONError(w, http.StatusTooManyRequests, "system busy, please try again later")
		return
	}

	// 单 IP 高频探测限制（30秒内最多10次）
	if !limiter.AllowAttempt(ip) {
		writeJSONError(w, http.StatusTooManyRequests, "too many attempts, please slow down")
		return
	}

	// 密码错误锁定限制（15分钟输错5次锁定）
	if !limiter.Allow(ip) {
		writeJSONError(w, http.StatusTooManyRequests, "too many attempts, locked for 15 minutes")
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

	if !VerifyPassword(a.cfg.Auth.PasswordHash, req.Password) {
		limiter.RecordFail(ip)
		writeJSONError(w, http.StatusUnauthorized, "invalid password")
		return
	}

	limiter.Reset(ip)
	token, err := CreateSessionToken(a.cfg.Auth.SessionSecret, a.cfg.Auth.SessionDays)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "failed to generate session")
		return
	}

	// 安全边界：仅通过 HttpOnly Cookie 下发会话凭据，不再在响应 JSON 暴露明文 token
	SetAuthCookie(w, r, token, a.cfg.Auth.SessionDays)
	resp := map[string]any{
		"success":     true,
		"expires":     a.cfg.Auth.SessionDays,
		"tts_enabled": IsTTSAvailable(),
	}
	if len(a.cfg.ShareChannels) > 0 {
		resp["share_channels"] = a.cfg.ShareChannels
	}
	writeJSON(w, http.StatusOK, resp)
}

func (a *App) handleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	ClearAuthCookie(w, r)
	writeJSON(w, http.StatusOK, map[string]bool{"success": true})
}

func (a *App) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	authed := IsAuthenticated(r, a.cfg.Auth.SessionSecret)
	resp := map[string]any{
		"authenticated": authed,
		"tts_enabled":   IsTTSAvailable(),
	}
	if authed && len(a.cfg.ShareChannels) > 0 {
		resp["share_channels"] = a.cfg.ShareChannels
	}
	writeJSON(w, http.StatusOK, resp)
}
