//go:build !linux

package main

import (
	"fmt"
	"os"
)

func isUnreliableNotifyFSType(fsType int64) (string, bool) {
	return "", false
}

func detectUnreliableNotifyFS(dir string) (string, bool) {
	return "", false
}

func formatPermissionHint(targetPath string) string {
	return fmt.Sprintf("process=%d:%d (hint: check directory permissions on %s)", os.Geteuid(), os.Getegid(), targetPath)
}

func isMountedPath(target string) bool {
	return true
}
