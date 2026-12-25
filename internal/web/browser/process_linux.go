package browser

import (
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
)

// endWithUs makes Linux end the program also when UAM is killed.
func endWithUs(attr *syscall.SysProcAttr) { attr.Pdeathsig = syscall.SIGKILL }

// processes are those that have an argument that starts with arg.
func processes(arg string) (found []int) {
	all, _ := filepath.Glob("/proc/[0-9]*/cmdline")
	for _, file := range all {
		line, err := os.ReadFile(file) // #nosec G304 -- a /proc entry.
		if err != nil || !slices.ContainsFunc(strings.Split(string(line), "\x00"), func(a string) bool { return strings.HasPrefix(a, arg) }) {
			continue
		}
		if pid, err := strconv.Atoi(filepath.Base(filepath.Dir(file))); err == nil {
			found = append(found, pid)
		}
	}
	return found
}
