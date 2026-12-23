package copilot

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// SlowStart is what the browser and uam web say of a CLI that did not answer
// in time, as on a busy machine: it is there, and UAM asks it again.
const SlowStart = "Copilot is slow to start. UAM tries again."

// noAnswer reports a CLI that did not answer in time.
type noAnswer struct{}

func (noAnswer) Error() string { return SlowStart }

// Is makes the error agentapi.ErrNoAnswer for the service.
func (noAnswer) Is(target error) bool { return target == agentapi.ErrNoAnswer }

// inTime is err, or noAnswer when it only says that the time ran out.
func inTime(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return noAnswer{}
	}
	return err
}

// checkVersion checks that the CLI at path runs. It has webCheckTimeout, and
// more when ctx leaves more than that for the start that follows.
func checkVersion(ctx context.Context, path string) error {
	limit := webCheckTimeout
	if end, ok := ctx.Deadline(); ok {
		limit = max(limit, time.Until(end)-webCheckTimeout)
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	_, err := askVersion(ctx, path)
	return inTime(err)
}

// running reports whether a CLI runs, which its watchdog pings.
func (p *webProvider) running() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.client != nil
}

// versionAsk is a CLI asked for its version now; done is closed with its
// answer.
type versionAsk struct {
	done    chan struct{}
	version string
	err     error
}

var (
	versionMu   sync.Mutex
	versionAsks = map[string]*versionAsk{} // by path
)

// askVersion is cliVersion for at most one process at a time: on a busy
// machine a second one makes both slower. Who asks meanwhile waits for the
// same answer. One cut short by its own caller's time is no answer, so the
// next asks again with the time it has.
func askVersion(ctx context.Context, path string) (string, error) {
	for {
		versionMu.Lock()
		ask := versionAsks[path]
		if ask == nil {
			ask = &versionAsk{done: make(chan struct{})}
			versionAsks[path] = ask
			versionMu.Unlock()
			ask.version, ask.err = cliVersion(ctx, path)
			versionMu.Lock()
			delete(versionAsks, path)
			versionMu.Unlock()
			close(ask.done)
			return ask.version, ask.err
		}
		versionMu.Unlock()
		select {
		case <-ask.done:
			if !errors.Is(ask.err, context.DeadlineExceeded) && !errors.Is(ask.err, context.Canceled) {
				return ask.version, ask.err
			}
		case <-ctx.Done():
			return "", fmt.Errorf("copilot --version: %w", ctx.Err())
		}
	}
}
