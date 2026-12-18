package copilot

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// workdirFake reports a session working directory and records moves.
type workdirFake struct {
	*fakeSession
	cwd     string
	readErr error
	setErr  error

	mu    sync.Mutex
	moves []string
}

func (s *workdirFake) WorkspaceIdentity(context.Context) (*rpc.WorkspacesGetWorkspaceResult, error) {
	if s.readErr != nil {
		return nil, s.readErr
	}
	return &rpc.WorkspacesGetWorkspaceResult{Workspace: &rpc.WorkspacesGetWorkspaceResultWorkspace{Cwd: &s.cwd}}, nil
}

func (s *workdirFake) SetWorkingDirectory(_ context.Context, dir string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.moves = append(s.moves, dir)
	return s.setErr
}

func (s *workdirFake) moved() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.moves...)
}

func openWorkdir(t *testing.T, fake *workdirFake, req agentapi.OpenRequest) {
	t.Helper()
	fc := &fakeClient{}
	fc.wrap = func(s *fakeSession) sdkSession {
		fake.fakeSession = s
		return fake
	}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	req.SessionID, req.Events = "s-1", &recSink{}
	if _, err := p.Open(context.Background(), req); err != nil {
		t.Fatal(err)
	}
}

// A resumed session whose recorded working directory is not the Thread's,
// as after a backup restored on another machine, is moved to the Thread's.
func TestResumeMovesTheWorkingDirectoryWhenItMoved(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	fake := &workdirFake{cwd: "/old/machine/repo"}
	openWorkdir(t, fake, agentapi.OpenRequest{ConversationID: "c-1", Workdir: dir})
	if got := fake.moved(); len(got) != 1 || got[0] != dir {
		t.Fatalf("moves = %q, want [%q]", got, dir)
	}
}

func TestResumeLeavesAnUnmovedWorkingDirectory(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	for name, fake := range map[string]*workdirFake{
		"same":        {cwd: dir},
		"unreadable":  {readErr: errors.New("no workspace")},
		"set refused": {cwd: dir + "/../" + "x"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			if name == "set refused" {
				fake.setErr = errors.New("refused")
			}
			openWorkdir(t, fake, agentapi.OpenRequest{ConversationID: "c-1", Workdir: dir})
			got := fake.moved()
			if name == "set refused" {
				// A refusal is logged; the open still succeeds.
				if len(got) != 1 {
					t.Fatalf("moves = %q", got)
				}
				return
			}
			if len(got) != 0 {
				t.Fatalf("moves = %q, want none", got)
			}
		})
	}
}

// A new conversation and a missing folder are never moved.
func TestNewOrMissingWorkdirIsNotMoved(t *testing.T) {
	t.Parallel()
	fake := &workdirFake{cwd: "/old"}
	openWorkdir(t, fake, agentapi.OpenRequest{Workdir: t.TempDir()})
	missing := &workdirFake{cwd: "/old"}
	openWorkdir(t, missing, agentapi.OpenRequest{ConversationID: "c-1", Workdir: "/does/not/exist/here"})
	relative := &workdirFake{cwd: "/old"}
	openWorkdir(t, relative, agentapi.OpenRequest{ConversationID: "c-1", Workdir: "relative"})
	if len(fake.moved())+len(missing.moved())+len(relative.moved()) != 0 {
		t.Fatalf("moves = %q %q %q", fake.moved(), missing.moved(), relative.moved())
	}
}
