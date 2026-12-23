// Package daemonruntime owns the web daemon's private runtime directory and
// process identity checks. It does not launch or control terminal sessions.
package daemonruntime

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
)

// DefaultDir preserves UAM_SESSION_DIR and the existing per-user location so
// upgrades can find and safely stop an already-running web daemon. The temp
// directory survives logout, unlike XDG_RUNTIME_DIR on some hosts.
func DefaultDir() string {
	if v := os.Getenv("UAM_SESSION_DIR"); v != "" {
		return v
	}
	return filepath.Join(os.TempDir(), "uam-"+strconv.Itoa(os.Getuid()))
}

// EnsureDir creates or restricts a real, current-user-owned runtime directory.
func EnsureDir(dir string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create session dir %s: %w", dir, err)
	}
	if err := verifyDirIdentity(dir); err != nil {
		return err
	}
	// MkdirAll is a no-op on an existing directory. Creation paths retain the
	// historical repair behavior for a directory owned by this user; read and
	// control paths use VerifyDir and fail closed instead.
	if err := os.Chmod(dir, 0o700); err != nil { // #nosec G302 -- directory needs the execute bit; owner-only.
		return fmt.Errorf("restrict session dir %s: %w", dir, err)
	}
	return VerifyDir(dir)
}

// VerifyDir checks ownership and owner-only permissions without changing files.
func VerifyDir(dir string) error {
	if err := verifyDirIdentity(dir); err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return fmt.Errorf("stat session dir %s: %w", dir, err)
	}
	if info.Mode().Perm() != 0o700 {
		return fmt.Errorf("session dir %s has unsafe mode %04o; want 0700", dir, info.Mode().Perm())
	}
	return nil
}

func verifyDirIdentity(dir string) error {
	// A trailing slash makes Lstat follow the final symlink. Leave parent
	// components intact so the check addresses the same path as Chmod.
	if trimmed := strings.TrimRight(dir, "/"); trimmed != "" {
		dir = trimmed
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return fmt.Errorf("stat session dir %s: %w", dir, err)
	}
	if !info.IsDir() {
		return fmt.Errorf("session dir %s is not a directory", dir)
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok && int(st.Uid) != os.Getuid() {
		return fmt.Errorf("session dir %s is owned by uid %d, not the current user", dir, st.Uid)
	}
	return nil
}

// ProcAlive probes liveness; callers must also check identity before signaling.
func ProcAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	return syscall.Kill(pid, 0) == nil
}

// ProcStartTime returns a kernel process identity, or zero if unavailable.
func ProcStartTime(pid int) int64 { return procStartTime(pid) }

// PathEnv lists the environment variables uam reads directories from. A
// relative value means "relative to where uam web was started".
var PathEnv = []string{"UAM_SESSION_DIR", "UAM_CONFIG_DIR", "UAM_CACHE_DIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"}

// NetworkEnv lists the environment variables that say how to reach the
// network: the proxies, and the certificates to trust. A proxy address can
// hold a password, so only the names may be shown or logged.
var NetworkEnv = []string{
	"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY",
	"http_proxy", "https_proxy", "no_proxy", "all_proxy",
	"NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
}

// NetworkEnvSet names the variables of NetworkEnv this process has.
func NetworkEnvSet() []string {
	return slices.DeleteFunc(slices.Clone(NetworkEnv), func(name string) bool { return os.Getenv(name) == "" })
}

// WorkDir is the directory the web daemon and its provider runtimes run in:
// the user's home, which outlives any checkout the service was started
// from, else the root directory.
func WorkDir() string {
	if home, err := os.UserHomeDir(); err == nil && filepath.IsAbs(home) {
		if fi, err := os.Stat(home); err == nil && fi.IsDir() {
			return home
		}
	}
	return "/"
}

// WorkEnv is this process's environment with the path variables in PathEnv
// made absolute against the current directory, for a daemon started in
// WorkDir: relative settings keep their meaning there, and the daemon's
// children (the Copilot CLI) never inherit a directory that may later be
// deleted, such as a removed worktree.
func WorkEnv() ([]string, error) {
	env := os.Environ()
	for i, kv := range env {
		name, v, _ := strings.Cut(kv, "=")
		if v == "" || filepath.IsAbs(v) || !slices.Contains(PathEnv, name) {
			continue
		}
		abs, err := filepath.Abs(v)
		if err != nil {
			return nil, fmt.Errorf("resolve %s: %w", name, err)
		}
		env[i] = name + "=" + abs
	}
	return env, nil
}
