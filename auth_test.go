package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestIsAuthenticatedWithLocalToken(t *testing.T) {
	const (
		sessionSecret = "session-secret-for-unit-test"
		localToken    = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	)

	makeReq := func(remoteAddr, authHeader, xff string) *http.Request {
		req := httptest.NewRequest(http.MethodGet, "/api/repos", nil)
		req.RemoteAddr = remoteAddr
		if authHeader != "" {
			req.Header.Set("Authorization", authHeader)
		}
		if xff != "" {
			req.Header.Set("X-Forwarded-For", xff)
		}
		return req
	}

	cases := []struct {
		name       string
		remoteAddr string
		auth       string
		xff        string
		tokenCfg   string
		want       bool
	}{
		{"ipv4 loopback valid token", "127.0.0.1:54321", "Bearer " + localToken, "", localToken, true},
		{"ipv6 loopback valid token", "[::1]:54321", "Bearer " + localToken, "", localToken, true},
		{"ipv4 loopback wrong token", "127.0.0.1:54321", "Bearer wrong-token-0123456789abcdef", "", localToken, false},
		{"ipv4 loopback missing auth", "127.0.0.1:54321", "", "", localToken, false},
		{"lan ip valid token denied", "192.168.1.9:12345", "Bearer " + localToken, "127.0.0.1", localToken, false},
		{"public ip valid token with spoofed xff denied", "203.0.113.10:443", "Bearer " + localToken, "127.0.0.1", localToken, false},
		{"empty local token disabled", "127.0.0.1:54321", "Bearer " + localToken, "", "", false},
		{"short local token rejected", "127.0.0.1:54321", "Bearer short-token", "", "short-token", false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := makeReq(tc.remoteAddr, tc.auth, tc.xff)
			got := IsAuthenticatedWithLocalToken(req, sessionSecret, tc.tokenCfg)
			if got != tc.want {
				t.Fatalf("IsAuthenticatedWithLocalToken() = %v, want %v", got, tc.want)
			}
		})
	}
}
