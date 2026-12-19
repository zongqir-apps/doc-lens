//go:build linux

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

const (
	fsMagicNFS    int64 = 0x6969
	fsMagicSMB    int64 = 0x517b
	fsMagicCIFS   int64 = 0xff534d42
	fsMagicSMB2   int64 = 0xfe534d42
	fsMagic9P     int64 = 0x01021997
	fsMagicFUSE   int64 = 0x65735546 // FUSE / VirtioFS / gRPC-FUSE / sshfs / rclone / glusterfs
	fsMagicVBoxSF int64 = 0x786f4256
	fsMagicVMHGFS int64 = 0xbacbacbc
	fsMagicCeph   int64 = 0x00c36400
)

// isUnreliableNotifyFSType 判断 Linux 文件系统魔数是否属于网络盘或虚拟机/容器跨宿主共享盘（内核 inotify 对宿主机侧修改不可靠）
func isUnreliableNotifyFSType(fsType int64) (string, bool) {
	switch fsType {
	case fsMagicNFS:
		return "nfs", true
	case fsMagicSMB:
		return "smb", true
	case fsMagicCIFS:
		return "cifs", true
	case fsMagicSMB2:
		return "smb2", true
	case fsMagic9P:
		return "9p", true
	case fsMagicFUSE:
		return "fuse/virtiofs", true
	case fsMagicVBoxSF:
		return "vboxsf", true
	case fsMagicVMHGFS:
		return "vmhgfs", true
	case fsMagicCeph:
		return "ceph", true
	default:
		return "", false
	}
}

func detectUnreliableNotifyFS(dir string) (string, bool) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return "", false
	}
	// 通过 uint32 零扩展避免 32 位 Linux 平台上 0xff534d42 / 0xfe534d42 / 0xbacbacbc 符号扩展溢出
	return isUnreliableNotifyFSType(int64(uint32(st.Type)))
}

// formatPermissionHint 输出当前进程 UID:GID 与目标目录属主 UID:GID 的精确对照及修复命令
func formatPermissionHint(targetPath string) string {
	uid, gid := os.Geteuid(), os.Getegid()
	probe := targetPath
	st, err := os.Stat(probe)
	if err != nil {
		probe = filepath.Dir(targetPath)
		st, err = os.Stat(probe)
	}
	if err == nil {
		if sys, ok := st.Sys().(*syscall.Stat_t); ok {
			return fmt.Sprintf("process=%d:%d, owner(%s)=%d:%d (hint: run container with '--user %d:%d' or 'chown -R %d:%d %s')",
				uid, gid, probe, sys.Uid, sys.Gid, sys.Uid, sys.Gid, uid, gid, probe)
		}
	}
	return fmt.Sprintf("process=%d:%d (hint: check host bind-mount ownership or pass '--user $(id -u):$(id -g)')", uid, gid)
}

// isMountedPath 通过 /proc/self/mountinfo 判断容器内路径（如 /data）是否挂载了独立持久卷
func isMountedPath(target string) bool {
	raw, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return true
	}
	cleanTarget := filepath.Clean(target)
	for _, line := range strings.Split(string(raw), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 5 && filepath.Clean(fields[4]) == cleanTarget {
			return true
		}
	}
	return false
}
