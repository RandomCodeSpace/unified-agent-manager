package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestDirectoryGrants(t *testing.T) {
	ts := newTestServer(t, ServerConfig{Assets: staticAssets()})
	pid := addProject(t, ts.m, t.TempDir())
	project := "/api/projects/" + pid + "/directories"
	create := func() SessionSummary {
		t.Helper()
		s, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: pid})
		noErr(t, err)
		return s
	}
	change := func(endpoint, action, dir string, status int) directoryAccess {
		t.Helper()
		body := fmt.Sprintf(`{"action":%q,"dir":%q}`, action, dir)
		w := ts.want(t, status, "POST", endpoint, body, withCookie(ts))
		var out directoryAccess
		noErr(t, json.Unmarshal(w.Body.Bytes(), &out))
		return out
	}
	checkOpen := func(want ...string) {
		t.Helper()
		if got := ts.prov.Last().Request().AdditionalDirectories; !slices.Equal(got, want) {
			t.Fatalf("provider got %v, want %v", got, want)
		}
	}
	shared, own := t.TempDir(), t.TempDir()
	ts.want(t, 401, "GET", project, "")
	ts.want(t, 404, "GET", "/api/projects/missing/directories", "", withCookie(ts))
	ts.want(t, 404, "GET", "/api/sessions/missing/directories", "", withCookie(ts))
	ts.want(t, 400, "POST", project, "{", withCookie(ts))
	change(project, "unknown", shared, 400)
	change(project, "revoke", "relative", 400)
	change(project, "grant", shared, 200)
	s := create()
	checkOpen(shared)
	thread := "/api/sessions/" + s.ID + "/directories"
	if out := change(thread, "grant", own, 200); out.Deferred != 1 {
		t.Fatal("the provider lacks live grants, expected a deferred update")
	}
	w := ts.want(t, 200, "GET", thread, "", withCookie(ts))
	var access directoryAccess
	noErr(t, json.Unmarshal(w.Body.Bytes(), &access))
	if access.ProjectID != pid || !slices.Equal(access.ProjectDirectories, []string{shared}) || !slices.Equal(access.Directories, []string{own}) {
		t.Fatalf("scope = %+v", access)
	}
	if got := change(thread, "grant", own, 200); !slices.Equal(got.Directories, []string{own}) {
		t.Fatalf("duplicate grant = %+v", got)
	}
	create()
	checkOpen(shared)
	_, err := ts.m.Close(s.ID)
	noErr(t, err)
	noErr(t, ts.m.Shutdown(context.Background()))
	m := startManager(t, ts.m.store, ts.prov)
	reopen := func() {
		t.Helper()
		current, unlock, err := m.lockSessionOp(s.ID)
		noErr(t, err)
		m.mu.Unlock()
		defer unlock()
		noErr(t, m.openLocked(current, true))
	}
	reopen()
	checkOpen(shared, own)
	_, err = m.changeDirectory(pid, true, "revoke", shared)
	noErr(t, err)
	reopen()
	checkOpen(own)
	_, err = m.changeDirectory(s.ID, false, "revoke", own)
	noErr(t, err)
	reopen()
	checkOpen()
}

type liveDirectoryConversation struct {
	agentapi.Conversation
	received string
	saveErr  error
}

func (c *liveDirectoryConversation) GrantDirectory(_ context.Context, path string) error {
	c.received = path
	return nil
}

func TestDirectoryGrantLeavesPermissionPending(t *testing.T) {
	m, prov, _ := newTestManager(t)
	s, conv := createTask(t, m, prov, "safe")
	live := &liveDirectoryConversation{Conversation: conv}
	setSession(m, s.ID, func(s *webSession) { s.conv = live })
	dir := t.TempDir()
	ix := onceRequest("external", "")
	ix.PathAccess = "shell"
	conv.EmitInteraction(ix)
	got, err := m.changeDirectory(s.ID, false, "grant", dir)
	noErr(t, err)
	if got.Deferred != 0 || live.received != dir || len(conv.Responds()) != 0 {
		t.Fatalf("grant = %+v, path %q, answers %d", got, live.received, len(conv.Responds()))
	}
	if _, err = m.changeDirectory(s.ID, false, "revoke", dir); err == nil {
		t.Fatal("revocation interrupted a pending permission")
	}
	if interactionOf(t, m, s.ID, ix.ID).State != agentapi.InteractionPending {
		t.Fatal("grant answered the current request")
	}
}

func TestDirectoryGrantValidation(t *testing.T) {
	m, prov, _ := newTestManager(t)
	s, _ := createSession(t, m, prov)
	dir := filepath.Join(t.TempDir(), "trusted")
	noErr(t, os.Mkdir(dir, 0700))
	link := filepath.Join(t.TempDir(), "link")
	noErr(t, os.Symlink(dir, link))
	for _, path := range []string{"/", "relative", dir + "/..", dir + "/missing", link} {
		if _, err := m.changeDirectory(s.ID, false, "grant", path); err == nil {
			t.Errorf("accepted %q", path)
		}
	}
	_, err := m.changeDirectory(s.ID, false, "grant", dir)
	noErr(t, err)
	noErr(t, os.Rename(dir, dir+"-old"))
	noErr(t, os.Symlink(t.TempDir(), dir))
	if got := validDirectories([]string{dir}); len(got) != 0 {
		t.Fatalf("grant followed a replacement link: %v", got)
	}
	_, err = m.changeDirectory(s.ID, false, "revoke", dir)
	noErr(t, err)
}

// Folder grant errors name the field as the owner sees it: a folder.
func TestDirectoryGrantErrorsSayFolder(t *testing.T) {
	m, prov, _ := newTestManager(t)
	s, _ := createSession(t, m, prov)
	file := filepath.Join(t.TempDir(), "file")
	noErr(t, os.WriteFile(file, nil, 0o600))
	for _, tc := range []struct{ action, path, want string }{
		{"grant", filepath.Join(t.TempDir(), "missing"), "folder does not exist"},
		{"grant", "relative", "folder must be an absolute path"},
		{"grant", "", "folder is required"},
		{"grant", file, "path is not a folder"},
		{"revoke", "relative", "folder must be an absolute path"},
	} {
		_, err := m.changeDirectory(s.ID, false, tc.action, tc.path)
		if err == nil || err.Error() != tc.want {
			t.Errorf("%s %q: error = %v, want %q", tc.action, tc.path, err, tc.want)
		}
	}
}

func (c *liveDirectoryConversation) SaveForReopen(context.Context) error {
	return c.saveErr
}

func TestDirectoryGrantRevocationPreservesUnsavedThread(t *testing.T) {
	m, prov, _ := newTestManager(t)
	s, conv := createSession(t, m, prov)
	live := &liveDirectoryConversation{Conversation: conv, saveErr: errors.New("cannot save")}
	setSession(m, s.ID, func(s *webSession) { s.conv = live })
	dir := t.TempDir()
	if _, err := m.changeDirectory(scratchOf(t, m).ID, true, "grant", dir); err == nil {
		t.Fatal("granted access across unrelated scratch threads")
	}
	_, err := m.changeDirectory(s.ID, false, "grant", dir)
	noErr(t, err)
	_, err = m.changeDirectory(s.ProjectID, true, "grant", dir)
	noErr(t, err)
	// Revoking only the project copy must not detach a thread that has its own grant.
	_, err = m.changeDirectory(s.ProjectID, true, "revoke", dir)
	noErr(t, err)
	if _, err = m.changeDirectory(s.ID, false, "revoke", dir); err == nil {
		t.Fatal("revoked access despite a failed session save")
	}
	assertOpen := func(open bool) {
		t.Helper()
		cur, err := m.Summary(s.ID)
		noErr(t, err)
		if cur.Open != open {
			t.Fatalf("open = %t, want %t", cur.Open, open)
		}
	}
	assertOpen(true)
	live.saveErr = nil
	_, err = m.changeDirectory(s.ID, false, "revoke", dir)
	noErr(t, err)
	assertOpen(false)
}

// The folders a Project gives may change while the provider opens the
// conversation: the Thread is not started with those of before.
func TestCreateStopsWhenTheProjectsFoldersChange(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	project := addProject(t, ts.m, t.TempDir())
	ts.prov.SetOpenWait(func(context.Context, agentapi.OpenRequest) error {
		return ts.m.store.Update(func(cfg *store.Config) error {
			p := cfg.WebProjects[project]
			p.Directories = []string{t.TempDir()}
			cfg.WebProjects[project] = p
			return nil
		})
	})
	if _, err := ts.m.Create(CreateRequest{ProjectID: project, Provider: "fake"}); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "project directory access changed while starting the thread") {
		t.Fatalf("create = %v, want 409", err)
	}
	if len(ts.m.List()) != 0 {
		t.Fatalf("threads = %+v", ts.m.List())
	}
}
