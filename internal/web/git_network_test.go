package web

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// One failure ends a round for that repository, and a round that waits for the
// host holds nothing else up and ends with uam.
func TestRemoteDeletionStopsAfterAFailure(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.freeze(t)
	h.push("work.txt", "work\n")
	h.m.madeMu.Lock()
	for i := range 3 {
		h.m.remotes = append(h.m.remotes, store.WebRemoteBranch{Repo: repoOf(t.Context(), h.repo), Branch: fmt.Sprintf("uam/gone-%d", i), At: h.clock()})
	}
	h.m.madeMu.Unlock()
	h.set(func(h *shipHost) { h.fail["pr list"] = context.DeadlineExceeded })
	h.m.deleteRemoteBranches()
	if n := h.ran("pr list"); n != 1 {
		t.Fatalf("asked %d times", n)
	}
	if left := h.remotes(); len(left) != 3 || left[0].Tries != 1 || left[1].Tries != 0 || !left[1].Next.IsZero() {
		t.Fatalf("still to do = %+v", left)
	}
	asked := make(chan struct{})
	h.m.useGH(func(ctx context.Context, _ string, _ ...string) (string, error) {
		close(asked)
		<-ctx.Done()
		return "", ctx.Err()
	})
	h.m.kickRemoteBranches()
	<-asked
	h.m.sweepMinute()
	noErr(t, h.m.Shutdown(t.Context()))
	h.m.kickRemoteBranches() // nothing starts any more
}

// What the server says on the side is no answer.
func TestRemoteTipReadsOnlyTheAnswer(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.push("work.txt", "work\n")
	greeting := filepath.Join(t.TempDir(), "ssh")
	noErr(t, os.WriteFile(greeting, []byte("#!/bin/sh\necho '"+h.rev("main")+" refs/heads/uam/none' >&2\nexec "+gitOutput(t, h.repo, "config", "core.sshCommand")+" \"$@\"\n"), 0o700))
	gitIn(t, h.repo, "config", "core.sshCommand", greeting)
	if tip, err := remoteTip(t.Context(), h.repo, "refs/heads/uam/none"); err != nil || tip != "" {
		t.Fatalf("a branch that is not there = %q, %v", tip, err)
	}
	if tip, err := remoteTip(t.Context(), h.repo, "refs/heads/"+h.branch); err != nil || tip != h.rev(h.branch) {
		t.Fatalf("tip = %q, %v", tip, err)
	}
	gitIn(t, h.repo, "config", "core.sshCommand", "false")
	if _, err := remoteTip(t.Context(), h.repo, "refs/heads/main"); err == nil {
		t.Fatal("no answer was taken for one")
	}
}

// A credential helper signs in, and no prompt of the desktop is opened for a
// server that asks for more.
func TestGitNeverAsksAPerson(t *testing.T) {
	var password atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Basic "+base64.StdEncoding.EncodeToString([]byte("me:"+password.Load().(string))) {
			w.Header().Set("WWW-Authenticate", `Basic realm="git"`)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/x-git-upload-pack-advertisement")
		line := strings.Repeat("a", 40) + " refs/heads/main\x00 agent=test\n"
		_, _ = fmt.Fprintf(w, "001e# service=git-upload-pack\n0000%04x%s0000", len(line)+4, line)
	}))
	defer srv.Close()
	dir := t.TempDir()
	opened, prompt, helper := filepath.Join(dir, "opened"), filepath.Join(dir, "prompt"), filepath.Join(dir, "helper")
	noErr(t, os.WriteFile(prompt, []byte("#!/bin/sh\ntouch '"+opened+"'\nsleep 20\n"), 0o700))
	noErr(t, os.WriteFile(helper, []byte("#!/bin/sh\necho username=me\necho password=right\n"), 0o700))
	for _, name := range []string{"GIT_ASKPASS", "SSH_ASKPASS"} {
		t.Setenv(name, prompt)
	}
	t.Setenv("DISPLAY", ":99")
	repo := worktreeRepo(t)
	gitIn(t, repo, "config", "core.askPass", prompt)
	gitIn(t, repo, "remote", "add", "origin", srv.URL+"/o/r.git")
	gitIn(t, repo, "config", "credential.helper", helper)
	password.Store("right")
	if tip, err := remoteTip(t.Context(), repo, "refs/heads/main"); err != nil || tip != strings.Repeat("a", 40) {
		t.Fatalf("with a credential helper = %q, %v", tip, err)
	}
	password.Store("another")
	started := time.Now()
	if _, err := remoteTip(t.Context(), repo, "refs/heads/main"); err == nil {
		t.Fatal("signed in with a wrong password")
	}
	if err := fetchBranch(t.Context(), repo, "main"); err == nil {
		t.Fatal("fetched with a wrong password")
	}
	if _, err := os.Stat(opened); err == nil || time.Since(started) > 15*time.Second {
		t.Fatalf("a prompt was opened: %v, after %s", err == nil, time.Since(started))
	}
}

// ssh runs without questions, unless the owner chose the command.
func TestSSHAsksNothing(t *testing.T) {
	bin := t.TempDir()
	said := filepath.Join(bin, "said")
	fake := func(name string) string {
		path := filepath.Join(bin, name)
		noErr(t, os.WriteFile(path, []byte("#!/bin/sh\necho \"$(basename \"$0\") $SSH_AUTH_SOCK $*\" >>'"+said+"'\nexit 1\n"), 0o700))
		return path
	}
	fake("ssh")
	own := fake("own-ssh")
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("SSH_AUTH_SOCK", "/agent.sock")
	for _, name := range []string{"GIT_SSH_COMMAND", "GIT_SSH"} {
		t.Setenv(name, "")
		noErr(t, os.Unsetenv(name))
	}
	repo := worktreeRepo(t)
	gitIn(t, repo, "remote", "add", "origin", "git@git.example.com:o/r.git")
	check := func(what, want string) {
		t.Helper()
		noErr(t, os.WriteFile(said, nil, 0o600))
		_ = fetchBranch(t.Context(), repo, "main")
		if _, err := remoteTip(t.Context(), repo, "refs/heads/main"); err == nil {
			t.Fatal("reached a host that is none")
		}
		raw, err := os.ReadFile(said)
		noErr(t, err)
		lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
		for _, line := range lines {
			if !strings.HasPrefix(line, want) || strings.Contains(want, "own-") == strings.Contains(line, "BatchMode") {
				t.Fatalf("%s: %q", what, line)
			}
		}
	}
	check("no choice", "ssh /agent.sock ")
	gitIn(t, repo, "config", "core.sshCommand", own)
	check("the repository's", "own-ssh /agent.sock ")
	gitIn(t, repo, "config", "--unset", "core.sshCommand")
	t.Setenv("GIT_SSH_COMMAND", own)
	check("the environment's", "own-ssh /agent.sock ")
}
