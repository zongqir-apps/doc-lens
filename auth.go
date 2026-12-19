package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
)

type SessionPayload struct {
	User      string `json:"u"`
	ExpiresAt int64  `json:"exp"`
}

const (
	maxRateLimiterEntries = 10000
	maxAPILimiterEntries  = 20000
)

type RateLimiter struct {
	mu       sync.Mutex
	failures map[string][]time.Time
	attempts map[string][]time.Time
	stopCh   chan struct{}
	stopOnce sync.Once
}

func NewRateLimiter() *RateLimiter {
	rl := &RateLimiter{
		failures: make(map[string][]time.Time),
		attempts: make(map[string][]time.Time),
		stopCh:   make(chan struct{}),
	}
	go func() {
		ticker := time.NewTicker(5 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				rl.cleanup()
			case <-rl.stopCh:
				return
			}
		}
	}()
	return rl
}

func (r *RateLimiter) Stop() {
	r.stopOnce.Do(func() {
		close(r.stopCh)
	})
}

func (r *RateLimiter) cleanup() {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now()
	failCutoff := now.Add(-15 * time.Minute)
	for key, times := range r.failures {
		var valid []time.Time
		for _, t := range times {
			if t.After(failCutoff) {
				valid = append(valid, t)
			}
		}
		if len(valid) == 0 {
			delete(r.failures, key)
		} else {
			r.failures[key] = valid
		}
	}
	attemptCutoff := now.Add(-1 * time.Minute)
	for key, times := range r.attempts {
		var valid []time.Time
		for _, t := range times {
			if t.After(attemptCutoff) {
				valid = append(valid, t)
			}
		}
		if len(valid) == 0 {
			delete(r.attempts, key)
		} else {
			r.attempts[key] = valid
		}
	}
}

var (
	limiter          = NewRateLimiter()
	sharePassLimiter = NewRateLimiter()
)

// Allow 检查 15 分钟内输错密码/提取码是否超过 5 次
func (r *RateLimiter) Allow(key string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()

	now := time.Now()
	cutoff := now.Add(-15 * time.Minute)

	var valid []time.Time
	for _, t := range r.failures[key] {
		if t.After(cutoff) {
			valid = append(valid, t)
		}
	}
	if len(valid) == 0 {
		delete(r.failures, key)
	} else {
		r.failures[key] = valid
	}

	return len(valid) < 5
}

// AllowAttempt 限制单个 IP 的登录请求频次（在进入 bcrypt 前记录并拦截突发爆破）
func (r *RateLimiter) AllowAttempt(ip string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()

	now := time.Now()
	cutoff := now.Add(-30 * time.Second)

	var valid []time.Time
	for _, t := range r.attempts[ip] {
		if t.After(cutoff) {
			valid = append(valid, t)
		}
	}
	if len(valid) >= 10 {
		r.attempts[ip] = valid
		return false
	}
	if _, exists := r.attempts[ip]; !exists && len(r.attempts) >= maxRateLimiterEntries {
		// 防御性驱逐已过期键，避免伪造 IP 撑爆内存
		for k, ts := range r.attempts {
			if len(ts) == 0 || !ts[len(ts)-1].After(cutoff) {
				delete(r.attempts, k)
			}
		}
		if len(r.attempts) >= maxRateLimiterEntries {
			return false
		}
	}
	r.attempts[ip] = append(valid, now)
	return true
}

func (r *RateLimiter) RecordFail(key string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now()
	cutoff := now.Add(-15 * time.Minute)
	if _, exists := r.failures[key]; !exists && len(r.failures) >= maxRateLimiterEntries {
		for k, ts := range r.failures {
			if len(ts) == 0 || !ts[len(ts)-1].After(cutoff) {
				delete(r.failures, k)
			}
		}
	}
	r.failures[key] = append(r.failures[key], now)
}

func (r *RateLimiter) Reset(key string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.failures, key)
	delete(r.attempts, key)
}

// GlobalAPILimiter 全局与分 IP 令牌桶限流器
type GlobalAPILimiter struct {
	mu      sync.Mutex
	clients map[string]*clientBucket
	stopCh  chan struct{}
}

type clientBucket struct {
	tokens     float64
	lastUpdate time.Time
	lastSeen   time.Time
}

func NewGlobalAPILimiter() *GlobalAPILimiter {
	l := &GlobalAPILimiter{
		clients: make(map[string]*clientBucket),
		stopCh:  make(chan struct{}),
	}
	// 定期清理闲置超过 10 分钟的客户端记录，杜绝内存泄漏
	go func() {
		ticker := time.NewTicker(5 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				l.mu.Lock()
				now := time.Now()
				for ip, b := range l.clients {
					if now.Sub(b.lastSeen) > 10*time.Minute {
						delete(l.clients, ip)
					}
				}
				l.mu.Unlock()
			case <-l.stopCh:
				return
			}
		}
	}()
	return l
}

func (l *GlobalAPILimiter) Stop() {
	select {
	case <-l.stopCh:
	default:
		close(l.stopCh)
	}
}

func (l *GlobalAPILimiter) Allow(key string, rate float64, burst float64) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := time.Now()
	b, exists := l.clients[key]
	if !exists {
		if len(l.clients) >= maxAPILimiterEntries {
			for k, cb := range l.clients {
				if now.Sub(cb.lastSeen) > 2*time.Minute {
					delete(l.clients, k)
				}
			}
			if len(l.clients) >= maxAPILimiterEntries {
				return false
			}
		}
		l.clients[key] = &clientBucket{
			tokens:     burst - 1,
			lastUpdate: now,
			lastSeen:   now,
		}
		return true
	}

	b.lastSeen = now
	elapsed := now.Sub(b.lastUpdate).Seconds()
	b.lastUpdate = now

	b.tokens += elapsed * rate
	if b.tokens > burst {
		b.tokens = burst
	}

	if b.tokens >= 1.0 {
		b.tokens -= 1.0
		return true
	}

	return false
}

var (
	globalLoginLimiter    = NewGlobalAPILimiter()
	globalAPILimiter      = NewGlobalAPILimiter()
	globalShareTTSLimiter = NewGlobalAPILimiter()
)

// 可信代理网段（仅来自可信反代/隧道的请求才信任 CF-Connecting-IP / X-Real-IP / X-Forwarded-For）
var (
	trustedProxyMu   sync.RWMutex
	trustedProxyNets []*net.IPNet
)

func init() {
	SetTrustedProxies(nil)
}

func SetTrustedProxies(cidrs []string) {
	defaults := []string{
		"127.0.0.0/8",
		"::1/128",
		"10.0.0.0/8",
		"172.16.0.0/12",
		"192.168.0.0/16",
		"fc00::/7",
	}
	source := defaults
	if len(cidrs) > 0 {
		source = cidrs
	}
	var parsed []*net.IPNet
	for _, entry := range source {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		if !strings.Contains(entry, "/") {
			ip := net.ParseIP(entry)
			if ip == nil {
				continue
			}
			if ip.To4() != nil {
				entry += "/32"
			} else {
				entry += "/128"
			}
		}
		if _, ipNet, err := net.ParseCIDR(entry); err == nil {
			parsed = append(parsed, ipNet)
		}
	}
	trustedProxyMu.Lock()
	trustedProxyNets = parsed
	trustedProxyMu.Unlock()
}

func isTrustedProxyIP(ipStr string) bool {
	ip := net.ParseIP(strings.TrimSpace(ipStr))
	if ip == nil {
		return false
	}
	trustedProxyMu.RLock()
	defer trustedProxyMu.RUnlock()
	for _, n := range trustedProxyNets {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

func VerifyPassword(hashedPassword, plainPassword string) bool {
	err := bcrypt.CompareHashAndPassword([]byte(hashedPassword), []byte(plainPassword))
	return err == nil
}

func ValidateSharePasscode(expected, actual string) bool {
	if expected == "" {
		return true
	}
	return subtle.ConstantTimeCompare([]byte(expected), []byte(actual)) == 1
}

const shareCookiePrefix = "doc_lens_share_"

func shareCookieName(shareID string) string {
	return shareCookiePrefix + shareID
}

// CreateShareUnlockToken 为已通过提取码校验的访客签发绑定 shareID 与当前密码的短期 HMAC 凭据。
// 密码修改或清空时，旧 Cookie 自动失效。
func CreateShareUnlockToken(secret, shareID, passcode string) string {
	if secret == "" || shareID == "" || passcode == "" {
		return ""
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte("share_unlock:"))
	mac.Write([]byte(shareID))
	mac.Write([]byte{0})
	mac.Write([]byte(passcode))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func ValidateShareUnlockCookie(r *http.Request, secret, shareID, passcode string) bool {
	if r == nil || secret == "" || shareID == "" || passcode == "" {
		return false
	}
	c, err := r.Cookie(shareCookieName(shareID))
	if err != nil || c.Value == "" {
		return false
	}
	expected := CreateShareUnlockToken(secret, shareID, passcode)
	return subtle.ConstantTimeCompare([]byte(expected), []byte(c.Value)) == 1
}

func SetShareUnlockCookie(w http.ResponseWriter, r *http.Request, secret, shareID, passcode string) {
	token := CreateShareUnlockToken(secret, shareID, passcode)
	if token == "" {
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     shareCookieName(shareID),
		Value:    token,
		Path:     "/api/share/",
		MaxAge:   24 * 3600,
		HttpOnly: true,
		Secure:   isSecureRequest(r),
		SameSite: http.SameSiteLaxMode,
	})
}

func CreateSessionToken(secret string, days int) (string, error) {
	exp := time.Now().Add(time.Duration(days) * 24 * time.Hour).Unix()
	payload := SessionPayload{
		User:      "admin",
		ExpiresAt: exp,
	}

	data, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}

	payloadB64 := base64.RawURLEncoding.EncodeToString(data)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(payloadB64))
	sigB64 := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))

	return payloadB64 + "." + sigB64, nil
}

func ValidateSessionToken(token, secret string) bool {
	parts := strings.Split(token, ".")
	if len(parts) != 2 {
		return false
	}

	payloadB64 := parts[0]
	sigB64 := parts[1]

	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(payloadB64))
	expectedSig := mac.Sum(nil)

	actualSig, err := base64.RawURLEncoding.DecodeString(sigB64)
	if err != nil || !hmac.Equal(actualSig, expectedSig) {
		return false
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(payloadB64)
	if err != nil {
		return false
	}

	var payload SessionPayload
	if err := json.Unmarshal(payloadBytes, &payload); err != nil {
		return false
	}

	return time.Now().Unix() <= payload.ExpiresAt
}

func isSecureRequest(r *http.Request) bool {
	if r == nil {
		return false
	}
	if r.TLS != nil {
		return true
	}
	if strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		return true
	}
	if strings.Contains(r.Header.Get("CF-Visitor"), `"https"`) {
		return true
	}
	if strings.HasPrefix(r.Header.Get("Origin"), "https://") || strings.HasPrefix(r.Header.Get("Referer"), "https://") {
		return true
	}
	return false
}

func SetAuthCookie(w http.ResponseWriter, r *http.Request, token string, days int) {
	maxAge := days * 24 * 3600
	cookie := &http.Cookie{
		Name:     "doc_lens_session",
		Value:    token,
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   isSecureRequest(r),
		SameSite: http.SameSiteStrictMode,
	}
	http.SetCookie(w, cookie)
}

func ClearAuthCookie(w http.ResponseWriter, r *http.Request) {
	cookie := &http.Cookie{
		Name:     "doc_lens_session",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   isSecureRequest(r),
		SameSite: http.SameSiteStrictMode,
	}
	http.SetCookie(w, cookie)
}

func GetClientIP(r *http.Request) string {
	remoteHost := r.RemoteAddr
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil && host != "" {
		remoteHost = host
	}

	// 仅当直连来源为可信反代/本机隧道（如 cloudflared / Nginx / Docker 内网）时才读取转发头，
	// 防止公网直连端口伪造 CF-Connecting-IP / X-Forwarded-For 绕过限流与锁定。
	if isTrustedProxyIP(remoteHost) {
		if cfip := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cfip != "" {
			if net.ParseIP(cfip) != nil {
				return cfip
			}
		}
		if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
			if net.ParseIP(xri) != nil {
				return xri
			}
		}
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			parts := strings.Split(xff, ",")
			if ip := strings.TrimSpace(parts[0]); ip != "" && net.ParseIP(ip) != nil {
				return ip
			}
		}
	}

	return remoteHost
}

func IsAuthenticated(r *http.Request, secret string) bool {
	cookie, err := r.Cookie("doc_lens_session")
	if err != nil || cookie.Value == "" {
		// 也支持从 Authorization: Bearer <token> 获取
		authHeader := r.Header.Get("Authorization")
		if strings.HasPrefix(authHeader, "Bearer ") {
			return ValidateSessionToken(strings.TrimPrefix(authHeader, "Bearer "), secret)
		}
		return false
	}
	return ValidateSessionToken(cookie.Value, secret)
}
