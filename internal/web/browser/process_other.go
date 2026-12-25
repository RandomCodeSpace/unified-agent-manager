//go:build !linux

package browser

import (
	"os/exec"
	"strconv"
	"strings"
	"syscall"
)

func endWithUs(*syscall.SysProcAttr) {}

// processes are those that have an argument that starts with arg.
func processes(arg string) (found []int) {
	all, _ := exec.Command("ps", "-axo", "pid=,args=").Output()
	for line := range strings.Lines(string(all)) {
		if number, args, _ := strings.Cut(strings.TrimSpace(line), " "); strings.Contains(args, " "+arg) {
			if pid, err := strconv.Atoi(number); err == nil {
				found = append(found, pid)
			}
		}
	}
	return found
}
