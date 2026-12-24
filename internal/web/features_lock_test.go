//go:build !race

// These tests read the source, so the race detector has nothing to find in them. It only makes them slow.

package web

import (
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
)

// heldUses is what the service does with Manager.mu held.
var heldUses = sync.OnceValues(func() ([]heldUse, error) {
	w := newLockWalk()
	_, err := w.Import(modulePath + "internal/web")
	return w.all(modulePath + "internal/web"), err
})

// The Manager calls no feature while it holds mu (docs/adr/0008-feature-packages.md,
// "The lock"): a feature may call the core, which takes mu. alert is the one
// exception, for the order of the notices.
func TestLockedFunctionsCallNoFeature(t *testing.T) {
	t.Parallel()
	uses, err := heldUses()
	noErr(t, err)
	for _, h := range uses {
		if h.usesFeature() {
			t.Error(h)
		}
	}
	if !slices.ContainsFunc(uses, func(h heldUse) bool { return h.what == "features" }) {
		t.Error("the check did not see alert")
	}
}

func (h heldUse) usesFeature() bool {
	return h.what == "features" && h.steps[len(h.steps)-1] != "alert"
}

// Every event of every Thread waits for mu, so nothing that holds it waits for
// the disk, a program or the network (docs/contributing/find-a-fault.md, "The
// locks"). For the log there are logThread, warnThread and logLater.
func TestNothingSlowUnderTheLock(t *testing.T) {
	t.Parallel()
	uses, err := heldUses()
	noErr(t, err)
	for _, h := range uses {
		if h.slow() {
			t.Error(h)
		}
	}
	for _, name := range []string{"logThread", "broadcastFilteredLocked", "takeSetupNoteLocked"} {
		if !slices.ContainsFunc(uses, func(h heldUse) bool { return slices.Contains(h.steps, name) }) {
			t.Errorf("the check did not see %s", name)
		}
	}
}

var (
	slowCall = regexp.MustCompile(`^\(?\*?(` + strings.Join([]string{
		modulePath + `internal/log\.(Debug|Info|Warn|Error)`, `log/slog\.(Logger\)\.)?(Debug|Info|Warn|Error|Log|LogAttrs)(Context)?`,
		`os\..*`, `os/exec\..*`, `syscall\..*`, `golang\.org/x/sys/unix\..*`, `database/sql\..*`,
		`path/filepath\.(EvalSymlinks|Glob|Walk.*)`, `io/fs\.(Glob|ReadDir|ReadFile|Stat|WalkDir)`,
		`net\.(Dial|Listen|Lookup|Resolver|\w*(Conn|Listener)\)).*`, `net/http\.(Client|Error|Get|Head|Post|Redirect|Serve|Transport|ResponseWriter\)\.Write$).*`,
		`github\.com/coder/websocket\..*`, `github\.com/SherClockHolmes/webpush-go\..*`,
	}, "|") + `)$`)
	// quickCall are those of them that wait for nothing: they read the
	// environment, compare, look at an error, or close a file that was only read.
	quickCall = regexp.MustCompile(`^os\.(Getenv|Getpid|Getuid|Is[A-Z]\w+|LookupEnv|SameFile|TempDir|UserHomeDir)$|^\(syscall\.Errno\)|\)\.Close$`)
)

func (h heldUse) slow() bool { return slowCall.MatchString(h.what) && !quickCall.MatchString(h.what) }
