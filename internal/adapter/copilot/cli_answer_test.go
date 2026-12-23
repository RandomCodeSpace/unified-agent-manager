package copilot

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// slowCLI puts a copilot on PATH that notes each start in a file and answers
// after body. It returns how many were started.
func slowCLI(t *testing.T, body string) (starts func() int) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	note := filepath.Join(dir, "starts")
	mustOK(t, os.WriteFile(filepath.Join(dir, "copilot"), []byte("#!/bin/sh\necho x >>"+note+"\n"+body+"\necho 'GitHub Copilot CLI "+minCLIVersion+".'\n"), 0o755))
	return func() int {
		b, _ := os.ReadFile(note)
		return strings.Count(string(b), "x")
	}
}

func within(t *testing.T, d time.Duration) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), d)
	t.Cleanup(cancel)
	return ctx
}

// A CLI that takes longer than the time it has gives no answer, which is not
// a CLI that is missing or broken; with more time the same CLI answers.
func TestSlowCLIIsNoAnswer(t *testing.T) {
	starts := slowCLI(t, "sleep 0.8")
	p, fc := accountProvider(t, nil)
	fc.status.IsAuthenticated = true
	if err := p.Check(within(t, 200*time.Millisecond)); !errors.Is(err, agentapi.ErrNoAnswer) || err.Error() != SlowStart {
		t.Fatalf("Check of a slow CLI = %v", err)
	}
	if problem, fix := CheckSetup(within(t, 200*time.Millisecond)); problem != SlowStart || fix != nil {
		t.Fatalf("CheckSetup of a slow CLI = %q, %q", problem, fix)
	}
	if setup := p.CLISetup(within(t, 200*time.Millisecond)); !setup.Found || !errors.Is(setup.Err, agentapi.ErrNoAnswer) {
		t.Fatalf("CLISetup of a slow CLI = %+v", setup)
	}
	if err := p.Check(within(t, 20*time.Second)); err != nil {
		t.Fatalf("Check with more time = %v", err)
	}
	// The runtime runs now, so its CLI is not asked again.
	before := starts()
	if err := p.Check(within(t, 200*time.Millisecond)); err != nil || starts() != before {
		t.Fatalf("Check of a running CLI = %v, %d more starts", err, starts()-before)
	}
}

// Callers that ask at the same time share one process. One whose time ends
// first leaves no answer, and the next asks with its own time.
func TestOneVersionProcessAtATime(t *testing.T) {
	starts := slowCLI(t, "sleep 0.4")
	path, err := resolveCopilot()
	mustOK(t, err)
	var wg sync.WaitGroup
	for range 5 {
		wg.Go(func() {
			if v, err := askVersion(within(t, 20*time.Second), path); err != nil || v != minCLIVersion {
				t.Errorf("askVersion = %q, %v", v, err)
			}
		})
	}
	wg.Wait()
	if n := starts(); n != 1 {
		t.Fatalf("%d processes for five callers", n)
	}
	first := make(chan error, 1)
	go func() {
		_, err := askVersion(within(t, 150*time.Millisecond), path)
		first <- err
	}()
	for starts() < 2 {
		time.Sleep(time.Millisecond)
	}
	if v, err := askVersion(within(t, 20*time.Second), path); err != nil || v != minCLIVersion {
		t.Fatalf("askVersion after one cut short = %q, %v", v, err)
	}
	if err := <-first; !errors.Is(err, context.DeadlineExceeded) || starts() != 3 {
		t.Fatalf("the short caller = %v after %d starts", err, starts())
	}
}
