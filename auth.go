package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/hashicorp/golang-lru/v2/simplelru"
	"golang.org/x/crypto/bcrypt"
	"golang.org/x/time/rate"
)

type SessionPayload struct {
	User      string `json:"u"`
	ExpiresAt int64  `json:"exp"`
}

const (
	maxRateLimiterEntries = 10000
	maxAPILimiterEntries  = 20000
)

// RateLimiter 基于有界 LRU 的登录/提取码防爆破滑动窗限流器（零后台协程）
type RateLimiter struct {
	mu       sync.Mutex
	failures *simplelru.LRU[string, []time.Time]
	attempts *simplelru.LRU[string, []time.Time]
}

func NewRateLimiter() *RateLimiter {
	fCache, _ := simplelru.NewLRU[string, []time.Time](maxRateLimiterEntries, nil)
	aCache, _ := simplelru.NewLRU[string, []time.Time](maxRateLimiterEntries, nil)
	return &RateLimiter{
		failures: fCache,
		attempts: aCache,
	}
}

func (r *RateLimiter) Stop() {
	r.mu.Lock()
	r.failures.Purge()
	r.attempts.Purge()
	r.mu.Unlock()
}

func pruneTimestamps(times []time.Time, cutoff time.Time) []time.Time {
	var valid []time.Time
	for _, t := range times {
		if t.After(cutoff) {
			valid = append(valid, t)
		}
	}
	return valid
}

var (
	limiter               = NewRateLimiter()
	sharePassLimiter      = NewRateLimiter()
	shareAggregateLimiter = NewRateLimiter()
)

// Allow 检查 15 分钟内输错密码/提取码是否超过 5 次
func (r *RateLimiter) Allow(key string) bool {
	return r.AllowWithLimit(key, 5)
}

// AllowWithLimit 检查 15 分钟内失败次数是否低于指定阈值
func (r *RateLimiter) AllowWithLimit(key string, maxFailures int) bool {
	if maxFailures <= 0 {
		maxFailures = 5
	}
	r.mu.Lock()
	defer r.mu.Unlock()

	times, ok := r.failures.Get(key)
	if !ok {
		return true
	}
	valid := pruneTimestamps(times, time.Now().Add(-15*time.Minute))
	if len(valid) == 0 {
		r.failures.Remove(key)
		return true
	}
	r.failures.Add(key, valid)
	return len(valid) < maxFailures
}

// AllowAttempt 限制单个 IP 的登录请求频次（30 秒内最多 10 次，在进入 bcrypt 前拦截突发爆破）
func (r *RateLimiter) AllowAttempt(ip string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()

	now := time.Now()
	times, _ := r.attempts.Get(ip)
	valid := pruneTimestamps(times, now.Add(-30*time.Second))
	if len(valid) >= 10 {
		r.attempts.Add(ip, valid)
		return false
	}
	r.attempts.Add(ip, append(valid, now))
	return true
}

func (r *RateLimiter) RecordFail(key string) {
	r.mu.Lock()
	defer r.mu.Unlock()

	now := time.Now()
	times, _ := r.failures.Get(key)
	valid := pruneTimestamps(times, now.Add(-15*time.Minute))
	r.failures.Add(key, append(valid, now))
}

func (r *RateLimiter) Reset(key string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.failures.Remove(key)
	r.attempts.Remove(key)
}

// GlobalAPILimiter 基于官方 golang.org/x/time/rate 与有界 LRU 的分 IP 令牌桶限流器（零后台协程）
type GlobalAPILimiter struct {
	mu      sync.Mutex
	clients *simplelru.LRU[string, *rate.Limiter]
}

func NewGlobalAPILimiter() *GlobalAPILimiter {
	cache, _ := simplelru.NewLRU[string, *rate.Limiter](maxAPILimiterEntries, nil)
	return &GlobalAPILimiter{clients: cache}
}

func (l *GlobalAPILimiter) Stop() {
	l.mu.Lock()
	l.clients.Purge()
	l.mu.Unlock()
}

func (l *GlobalAPILimiter) Allow(key string, ratePerSec float64, burst float64) bool {
	b := int(burst)
	if b < 1 {
		b = 1
	}
	limRate := rate.Limit(ratePerSec)

	l.mu.Lock()
	lim, ok := l.clients.Get(key)
	if !ok {
		lim = rate.NewLimiter(limRate, b)
		l.clients.Add(key, lim)
	} else {
		if lim.Limit() != limRate {
			lim.SetLimit(limRate)
		}
		if lim.Burst() != b {
			lim.SetBurst(b)
		}
	}
	l.mu.Unlock()

	return lim.Allow()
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
	// 安全默认：仅信任本机回环（兼容同机 cloudflared / Nginx / Caddy 反代），
	// 不再默认信任 172.16.0.0/12，避免 Docker 桥接直连 (-p 18086:18086) 时 172.17.0.1 被伪造 X-Forwarded-For 绕过限流。
	// 如前置于容器网络或局域网反代，可通过 trusted_proxies 或 DOCLENS_TRUSTED_PROXIES=private / 指定 CIDR 显式开启。
	defaults := []string{
		"127.0.0.0/8",
		"::1/128",
	}
	privatePreset := []string{
		"127.0.0.0/8",
		"::1/128",
		"10.0.0.0/8",
		"172.16.0.0/12",
		"192.168.0.0/16",
		"fc00::/7",
	}
	source := defaults
	if len(cidrs) > 0 {
		source = make([]string, 0, len(cidrs))
		for _, entry := range cidrs {
			trimmed := strings.TrimSpace(entry)
			if strings.EqualFold(trimmed, "private") {
				source = append(source, privatePreset...)
				continue
			}
			if trimmed != "" {
				source = append(source, trimmed)
			}
		}
		if len(source) == 0 {
			source = defaults
		}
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

// SessionEpochStore 零依赖无状态会话吊销纪元：递增即令所有已签发 180 天 Cookie/Bearer 立即作废
type SessionEpochStore struct {
	mu       sync.Mutex
	filePath string
	epoch    atomic.Int64
}

func NewSessionEpochStore(stateDir string) *SessionEpochStore {
	s := &SessionEpochStore{}
	if strings.TrimSpace(stateDir) != "" {
		_ = os.MkdirAll(stateDir, 0755)
		s.filePath = filepath.Join(stateDir, "session_epoch")
		if raw, err := os.ReadFile(s.filePath); err == nil {
			if n, pErr := strconv.ParseInt(strings.TrimSpace(string(raw)), 10, 64); pErr == nil && n > 0 {
				s.epoch.Store(n)
			}
		}
	}
	return s
}

func (s *SessionEpochStore) Current() int64 {
	if s == nil {
		return 0
	}
	return s.epoch.Load()
}

func (s *SessionEpochStore) RevokeAll() (int64, error) {
	if s == nil {
		return 0, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.epoch.Load() + 1
	if s.filePath != "" {
		tmp := s.filePath + ".tmp"
		if err := os.WriteFile(tmp, []byte(fmt.Sprintf("%d\n", next)), 0600); err != nil {
			_ = os.Remove(tmp)
			return s.epoch.Load(), err
		}
		if err := os.Rename(tmp, s.filePath); err != nil {
			_ = os.Remove(tmp)
			return s.epoch.Load(), err
		}
	}
	s.epoch.Store(next)
	return next, nil
}

// DeriveSessionSigningKey 将 session_secret、当前密码哈希与吊销纪元绑定为最终签名密钥：
// 1. 修改密码（无论改 config.yaml 还是改 DOCLENS_INITIAL_PASSWORD 重启）自动作废全部历史会话
// 2. 触发 RevokeAll 递增 epoch 即可无需重启、零外部依赖踢出全部已登录设备
func DeriveSessionSigningKey(sessionSecret, passwordHash string, epoch int64) string {
	if sessionSecret == "" {
		return ""
	}
	mac := hmac.New(sha256.New, []byte(sessionSecret))
	mac.Write([]byte("doclens_session_v2:"))
	mac.Write([]byte(passwordHash))
	mac.Write([]byte{0})
	mac.Write([]byte(strconv.FormatInt(epoch, 10)))
	return hex.EncodeToString(mac.Sum(nil))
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
	if strings.TrimSpace(secret) == "" {
		return false
	}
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
	// 仅当直连来源属于可信反代/隧道网段时才信任反代转发的协议头，
	// 避免公网直连请求伪造 X-Forwarded-Proto / Origin / Referer 破坏 Cookie 属性判断。
	remoteHost := r.RemoteAddr
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil && host != "" {
		remoteHost = host
	}
	if isTrustedProxyIP(remoteHost) {
		if strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
			return true
		}
		if strings.Contains(r.Header.Get("CF-Visitor"), `"https"`) {
			return true
		}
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
			// 自右向左遍历跳过可信代理，取首个不可信的真实客户端 IP，防止客户端伪造左侧 XFF 绕过限流
			parts := strings.Split(xff, ",")
			var fallback string
			for i := len(parts) - 1; i >= 0; i-- {
				ip := strings.TrimSpace(parts[i])
				if ip == "" || net.ParseIP(ip) == nil {
					continue
				}
				if fallback == "" {
					fallback = ip
				}
				if !isTrustedProxyIP(ip) {
					return ip
				}
			}
			if fallback != "" {
				return fallback
			}
		}
	}

	return remoteHost
}

func isLoopbackRemoteAddr(remoteAddr string) bool {
	host := strings.TrimSpace(remoteAddr)
	if h, _, err := net.SplitHostPort(host); err == nil && h != "" {
		host = h
	}
	host = strings.Trim(host, "[]")
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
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

// IsAuthenticatedWithLocalToken 在标准会话鉴权未命中时，仅允许来自物理回环地址 (127.0.0.1 / ::1)
// 且携带匹配 localToken 的 Bearer 请求放行。绝不读取 X-Forwarded-For / CF-Connecting-IP 等代理头。
func IsAuthenticatedWithLocalToken(r *http.Request, sessionSecret, localToken string) bool {
	if IsAuthenticated(r, sessionSecret) {
		return true
	}
	token := strings.TrimSpace(localToken)
	if len(token) < 16 || r == nil || !isLoopbackRemoteAddr(r.RemoteAddr) {
		return false
	}
	authHeader := r.Header.Get("Authorization")
	if !strings.HasPrefix(authHeader, "Bearer ") {
		return false
	}
	provided := strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
	if len(provided) != len(token) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(provided), []byte(token)) == 1
}
