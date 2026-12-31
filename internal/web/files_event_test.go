package web

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// filesThread is a Thread with a page that shows it.
type filesThread struct {
	*testing.T
	m    *Manager
	id   string
	conv *agenttest.Conversation
	sub  *Subscriber
}

func newFilesThread(t *testing.T, m *Manager, prov *agenttest.Provider, dir string) *filesThread {
	t.Helper()
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, dir)})
	noErr(t, err)
	sub, _, err := m.Subscribe(sum.ID)
	noErr(t, err)
	t.Cleanup(func() { m.Unsubscribe(sub) })
	return &filesThread{t, m, sum.ID, prov.Last(), sub}
}

// told counts the files frames until none came for some time.
func (f *filesThread) told() (n int) {
	f.Helper()
	for {
		select {
		case raw := <-f.sub.Frames():
			if frame := parseFrame(f.T, raw); frame.event == "files" {
				var at time.Time
				decodeField(f.T, frame, "files_at", &at)
				if shown := detail(f.T, f.m, f.id).FilesAt; shown.Before(at) {
					f.Fatalf("the detail says %v after a frame with %v", shown, at)
				}
				n++
			}
		case <-time.After(4 * filesDelay):
			return n
		}
	}
}

func shortFilesDelay(t *testing.T, d time.Duration) {
	old := filesDelay
	filesDelay = d
	t.Cleanup(func() { filesDelay = old })
}

func endedTool(id, name, input string, status agentapi.ToolStatus) agentapi.Item {
	return agentapi.Item{ID: id, Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: name, Input: input, Status: status}}
}

// The pages of a Thread hear of what can have changed its files, and of
// nothing else.
func TestFilesFrameFollowsWhatChangesFiles(t *testing.T) {
	shortFilesDelay(t, 50*time.Millisecond)
	ts := newTestServer(t, ServerConfig{})
	dir := gitRepoFixture(t)
	f := newFilesThread(t, ts.m, ts.prov, dir)
	setEdits(ts.m, f.id, true, "tracked.txt")
	f.told()
	path := "/api/sessions/" + f.id
	write := func(text string) { writeRepoFile(t, dir, "made.txt", text) }
	shell := func(status, text string) func() {
		return func() {
			write(text)
			f.conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &agentapi.BackgroundTasks{
				Known: true, Tasks: []agentapi.BackgroundTask{{ID: "sh", Status: status}}}})
		}
	}
	item := func(name, input string, status agentapi.ToolStatus) func() {
		return func() { f.conv.EmitItem(endedTool("call-"+name+string(status), name, input, status)) }
	}
	command := func(status agentapi.ToolStatus, work func()) func() {
		return func() {
			work()
			item("bash", `{"command":"make"}`, status)()
		}
	}
	terminal := func(command string) func() {
		return func() {
			ts.want(t, http.StatusOK, http.MethodPost, "/api/projects/"+detail(t, ts.m, f.id).ProjectID+"/terminal/run",
				commandBody(t, map[string]string{"command": command, "task_id": f.id}), withCookie(ts))
		}
	}
	var undo string
	for _, c := range []struct {
		name string
		do   func()
		want int
	}{
		{"a read", item("view", `{"path":"a.go"}`, agentapi.ToolCompleted), 0},
		{"an edit that runs", item("edit", `{"path":"a.go"}`, agentapi.ToolRunning), 0},
		{"an edit", item("edit", `{"path":"a.go"}`, agentapi.ToolCompleted), 1},
		{"an edit that failed", item("apply_patch", "", agentapi.ToolFailed), 1},
		{"a command that runs", command(agentapi.ToolRunning, func() { write("a") }), 0},
		{"a command that wrote a file", command(agentapi.ToolCompleted, func() {}), 1},
		{"one that only read", command(agentapi.ToolCompleted, func() {}), 0},
		{"one that failed after it wrote the file again", command(agentapi.ToolFailed, func() { write("ab") }), 1},
		{"one that wrote a text of the same length and time", command(agentapi.ToolCompleted, func() {
			made := filepath.Join(dir, "made.txt")
			info, err := os.Stat(made)
			noErr(t, err)
			write("cd")
			noErr(t, os.Chtimes(made, time.Time{}, info.ModTime()))
		}), 1},
		{"a commit", command(agentapi.ToolCompleted, func() {
			gitIn(t, dir, "add", "made.txt")
			gitIn(t, dir, "commit", "-q", "-m", "made")
		}), 1},
		{"a commit of nothing else", command(agentapi.ToolCompleted, func() { gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "empty") }), 1},
		{"a background command starts", shell("running", "made\n"), 0},
		{"a background command ends", shell("completed", "made again\n"), 1},
		{"its end is said again", shell("completed", "and again\n"), 0},
		{"a turn starts", func() { f.conv.EmitTurn(agentapi.TurnWorking, "") }, 0},
		{"a turn ends", func() { f.conv.EmitTurn(agentapi.TurnCompleted, "") }, 1},
		{"a revert", func() {
			out, err := ts.m.RevertChange(t.Context(), f.id, RevertRequest{Path: "tracked.txt"})
			noErr(t, err)
			undo = out.Undo
		}, 1},
		{"an undo", func() { noErr(t, ts.m.UndoRevert(t.Context(), f.id, undo)) }, 1},
		{"another branch", func() {
			_, err := ts.m.SwitchBranch(t.Context(), f.id, PlaceRequest{Mode: placeBranch})
			noErr(t, err)
		}, 1},
		{"the owner's command", terminal("echo mine > mine.txt"), 1},
		{"the owner's look", terminal("cat mine.txt"), 0},
		{"a read of the list", func() { ts.want(t, http.StatusOK, http.MethodGet, path+"/changes?scope=task", "", withCookie(ts)) }, 0},
	} {
		c.do()
		if got := f.told(); got != c.want {
			t.Errorf("%s: %d frames, want %d", c.name, got, c.want)
		}
	}
}

// A burst of tools gives one frame, and work that goes on one in each
// filesDelay.
func TestABurstOfToolsGivesOneFilesFrame(t *testing.T) {
	shortFilesDelay(t, 200*time.Millisecond)
	m, prov, _ := newTestManager(t)
	f := newFilesThread(t, m, prov, t.TempDir())
	f.told()
	for range 50 {
		f.conv.EmitItem(endedTool("a", "edit", `{"path":"a.go"}`, agentapi.ToolCompleted))
		f.conv.EmitItem(endedTool("b", "bash", `{"command":"make"}`, agentapi.ToolCompleted))
	}
	if n := f.told(); n != 1 {
		t.Fatalf("a burst gave %d frames", n)
	}
	start := time.Now()
	for time.Since(start) < 3*filesDelay {
		f.conv.EmitItem(endedTool("a", "edit", `{"path":"a.go"}`, agentapi.ToolCompleted))
		time.Sleep(filesDelay / 20)
	}
	if n, most := f.told(), int(time.Since(start)/filesDelay)+1; n < 2 || n > most {
		t.Fatalf("steady work gave %d frames, want 2 to %d", n, most)
	}
}

// A Thread in the same repository hears of it too, one in another does not. A
// page that comes later finds the time in the detail.
func TestFilesFrameGoesToTheThreadsOfTheRepository(t *testing.T) {
	shortFilesDelay(t, 50*time.Millisecond)
	m, prov, _ := newTestManager(t)
	dir := gitRepoFixture(t)
	a, same := newFilesThread(t, m, prov, dir), newFilesThread(t, m, prov, filepath.Join(dir, "sub"))
	away := newFilesThread(t, m, prov, t.TempDir())
	m.refreshBranches(t.Context(), true, detail(t, m, a.id).ProjectID, detail(t, m, same.id).ProjectID)
	a.told()
	before, elsewhere := detail(t, m, same.id).FilesAt, detail(t, m, away.id).FilesAt
	m.Unsubscribe(same.sub)
	sub, _, err := m.Subscribe(same.id)
	noErr(t, err)
	same.sub = sub
	t.Cleanup(func() { m.Unsubscribe(sub) })
	writeRepoFile(t, dir, "made.txt", "made\n")
	a.conv.EmitItem(endedTool("a", "bash", `{"command":"make"}`, agentapi.ToolCompleted))
	if na, ns, no := a.told(), same.told(), away.told(); na != 1 || ns != 1 || no != 0 {
		t.Fatalf("frames: its own %d, in the same repository %d, in another %d", na, ns, no)
	}
	if at := detail(t, m, same.id).FilesAt; !at.After(before) {
		t.Fatalf("files_at stays %v", at)
	}
	if at := detail(t, m, away.id).FilesAt; at.IsZero() || !at.Equal(elsewhere) {
		t.Fatalf("files_at of a thread elsewhere = %v, was %v", at, elsewhere)
	}
}

// A file that changed before UAM knew the repository of the folder is news for
// each Thread of that repository too.
func TestFilesFrameWaitsForTheRepositoryOfTheFolder(t *testing.T) {
	shortFilesDelay(t, 300*time.Millisecond)
	m, prov, _ := newTestManager(t)
	dir := gitRepoFixture(t)
	sub := filepath.Join(dir, "sub")
	whole, part := newFilesThread(t, m, prov, dir), newFilesThread(t, m, prov, sub)
	whole.told()
	m.mu.Lock()
	m.pendingTop, m.gitPending = nil, nil
	m.mu.Unlock()
	part.conv.EmitItem(endedTool("a", "edit", `{"path":"a.go"}`, agentapi.ToolCompleted))
	m.refreshGitPending(t.Context(), dir, sub)
	if n := whole.told(); n != 1 {
		t.Fatalf("%d frames", n)
	}
}

// What UAM keeps to compare a folder with goes with the last page that shows it.
func TestFilesMarksGoWithTheLastPage(t *testing.T) {
	shortFilesDelay(t, 20*time.Millisecond)
	m, prov, _ := newTestManager(t)
	dir := gitRepoFixture(t)
	marks := func() int {
		m.mu.Lock()
		defer m.mu.Unlock()
		return len(m.files.marks)
	}
	sub := filepath.Join(dir, "sub")
	a, b := newFilesThread(t, m, prov, dir), newFilesThread(t, m, prov, sub)
	m.refreshGitPending(t.Context(), dir, sub)
	a.conv.EmitItem(endedTool("a", "bash", `{"command":"make"}`, agentapi.ToolCompleted))
	a.told()
	if n := marks(); n != 1 {
		t.Fatalf("%d marks with two pages", n)
	}
	m.Unsubscribe(a.sub)
	if n := marks(); n != 1 {
		t.Fatalf("%d marks with one page", n)
	}
	m.Unsubscribe(b.sub)
	if n := marks(); n != 0 {
		t.Fatalf("%d marks without a page", n)
	}
}
