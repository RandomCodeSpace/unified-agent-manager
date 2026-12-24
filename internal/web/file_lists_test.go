package web

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// heldFileList stands in for a read of dir that is still running; end gives
// it paths and lets its questions go on.
func heldFileList(m *Manager, dir string) (end func(paths string)) {
	list := &fileList{started: time.Now(), done: make(chan struct{})}
	m.mu.Lock()
	m.fileLists = map[string]*fileList{resolvedPath(dir): list}
	m.mu.Unlock()
	return func(paths string) {
		list.paths, list.complete = paths, true
		close(list.done)
	}
}

func TestExactPathsDoNotWaitForTheSearchOfAName(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, realDir, _ := rawImageTask(t, ts)
	noErr(t, os.MkdirAll(filepath.Join(realDir, "tools"), 0o755))
	noErr(t, os.WriteFile(filepath.Join(realDir, "tools/gen.py"), []byte("x"), 0o600))
	end := heldFileList(ts.m, realDir)

	paths := []string{"notes.txt", "gen.py", "shots"}
	got, err := ts.m.resolveFiles(t.Context(), sum.ID, paths, false)
	noErr(t, err)
	if want := []resolvedFile{{Path: "notes.txt", Exists: true, Kind: "file"}, {Path: "gen.py", Kind: "unavailable", Search: true}, {Path: "shots", Kind: "directory"}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("answers during a search: %+v, want %+v", got, want)
	}

	// A search that is given up ends for its own question only.
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if got, err := ts.m.resolveFiles(ctx, sum.ID, []string{"gen.py"}, true); !errors.Is(err, context.Canceled) {
		t.Fatalf("given up search: %+v, %v", got, err)
	}
	answers := make(chan []resolvedFile, 2)
	for range 2 {
		go func() {
			got, _ := ts.m.resolveFiles(t.Context(), sum.ID, []string{"gen.py"}, true)
			answers <- got
		}()
	}
	end("tools/gen.py\x00")
	for range 2 {
		if got := <-answers; !reflect.DeepEqual(got, []resolvedFile{{Path: "gen.py", Kind: "file", Target: "tools/gen.py"}}) {
			t.Fatalf("answer of the shared read: %+v", got)
		}
	}
}

func TestAFolderIsReadAgainAfterTheThreadChangedAFile(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, realDir, _ := rawImageTask(t, ts)
	noErr(t, os.MkdirAll(filepath.Join(realDir, "out"), 0o755))
	noErr(t, os.WriteFile(filepath.Join(realDir, "out/late.csv"), []byte("x"), 0o600))
	heldFileList(ts.m, realDir)("notes.txt\x00")
	resolve := func() string {
		t.Helper()
		got, err := ts.m.resolveFiles(t.Context(), sum.ID, []string{"late.csv"}, true)
		noErr(t, err)
		return got[0].Target
	}
	if got := resolve(); got != "" {
		t.Fatalf("the list was not shared: %q", got)
	}
	// An edit stamped ahead of this clock counts as made now.
	ts.m.mu.Lock()
	ts.m.sessions[sum.ID].files.edits = map[string]time.Time{filepath.Join(realDir, "notes.txt"): time.Now().Add(time.Hour)}
	ts.m.mu.Unlock()
	if got := resolve(); got != "out/late.csv" {
		t.Fatalf("after an edit: %q", got)
	}
	// A shell command's file is in Copilot's own record alone.
	noErr(t, os.WriteFile(filepath.Join(realDir, "out/shell.csv"), []byte("x"), 0o600))
	ask := func() string {
		t.Helper()
		got, err := ts.m.resolveFiles(t.Context(), sum.ID, []string{"shell.csv"}, true)
		noErr(t, err)
		return got[0].Target
	}
	setSession(ts.m, sum.ID, func(s *webSession) { s.files.edits = nil })
	heldFileList(ts.m, realDir)("notes.txt\x00")
	if got := ask(); got != "" {
		t.Fatalf("the list was not shared: %q", got)
	}
	setSession(ts.m, sum.ID, func(s *webSession) { s.files.nativePaths, s.files.nativePathsAt = []string{"other.txt"}, time.Now() })
	if got := ask(); got != "out/shell.csv" {
		t.Fatalf("after a shell command: %q", got)
	}
}

// The end of a tool or a turn says that a list from before it is old: a shell
// command names no file that it wrote.
func TestAFolderIsReadAgainAfterAToolOrATurnEnded(t *testing.T) {
	t.Parallel()
	for name, ev := range map[string]agentapi.Event{
		"a command":        {Kind: agentapi.EventItem, Item: &agentapi.Item{ID: "sh", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolCompleted}}},
		"a failed command": {Kind: agentapi.EventItem, Item: &agentapi.Item{ID: "sh", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolFailed}}},
		"a turn":           {Kind: agentapi.EventTurn, Turn: &agentapi.Turn{State: agentapi.TurnCompleted}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ts := newTestServer(t, ServerConfig{})
			sum, realDir, _ := rawImageTask(t, ts)
			heldFileList(ts.m, realDir)("notes.txt\x00")
			ask := func() string {
				t.Helper()
				got, err := ts.m.resolveFiles(t.Context(), sum.ID, []string{"sub/report.csv"}, true)
				noErr(t, err)
				return got[0].Target
			}
			noErr(t, os.MkdirAll(filepath.Join(realDir, "deep/sub"), 0o755))
			noErr(t, os.WriteFile(filepath.Join(realDir, "deep/sub/report.csv"), []byte("x"), 0o600))
			if got := ask(); got != "" {
				t.Fatalf("the list was not shared: %q", got)
			}
			ts.m.mu.Lock()
			s := ts.m.sessions[sum.ID]
			gen := s.gen
			ts.m.mu.Unlock()
			ts.m.handleEvent(s, gen, ev)
			if got := ask(); got != "deep/sub/report.csv" {
				t.Fatalf("after its end: %q", got)
			}
		})
	}
}

func TestAtMostTwoFoldersAreReadAtOnce(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	dir := t.TempDir()
	noErr(t, os.WriteFile(filepath.Join(dir, "a.txt"), []byte("x"), 0o600))
	for range maxFileListReads {
		ts.m.fileListReads <- struct{}{}
	}
	read := make(chan string, 1)
	go func() {
		list, err := ts.m.filesUnder(t.Context(), dir, time.Time{})
		if err != nil {
			read <- err.Error()
			return
		}
		read <- list.paths
	}()
	// Without the limit it is read well within this time.
	select {
	case got := <-read:
		t.Fatalf("a third folder was read: %q", got)
	case <-time.After(500 * time.Millisecond):
	}
	<-ts.m.fileListReads
	if got := <-read; got != "a.txt\x00" {
		t.Fatalf("list = %q", got)
	}
}

func TestReadFilesTakesGitsListAndWalksOnlyWithoutGit(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write := func(name string) {
		t.Helper()
		noErr(t, os.MkdirAll(filepath.Join(dir, filepath.Dir(name)), 0o755))
		noErr(t, os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o600))
	}
	for _, name := range []string{"src/a.go", "out/built.js", "node_modules/pkg/b.js"} {
		write(name)
	}
	noErr(t, os.WriteFile(filepath.Join(dir, ".gitignore"), []byte("/out/\n"), 0o600))
	paths, complete, err := readFileNames(t.Context(), dir)
	if want := ".gitignore\x00out/built.js\x00src/a.go\x00"; paths != want || !complete || err != nil {
		t.Fatalf("without git: %q, %v, %v; want %q", paths, complete, err, want)
	}
	// Past a bound, or out of time, it says nothing of any name.
	ended, cancel := context.WithCancel(t.Context())
	cancel()
	for name, walk := range map[string]func() (string, bool){
		"entries": func() (string, bool) { return walkFiles(t.Context(), dir, 2, 1000) },
		"bytes":   func() (string, bool) { return walkFiles(t.Context(), dir, 1000, len("out/built.js")) },
		"time":    func() (string, bool) { return walkFiles(ended, dir, 1000, 1000) },
	} {
		if paths, complete := walk(); paths != "" || complete {
			t.Fatalf("past its %s: %q, %v", name, paths, complete)
		}
	}
	noErr(t, exec.Command("git", "-C", dir, "init", "-q").Run())
	noErr(t, os.RemoveAll(filepath.Join(dir, "node_modules")))
	paths, complete, err = readFileNames(t.Context(), dir)
	if want := ".gitignore\x00src/a.go\x00"; paths != want || !complete || err != nil {
		t.Fatalf("with git: %q, %v, %v; want %q", paths, complete, err, want)
	}
	// A list git cannot give is a failure, never "no such file".
	noErr(t, os.WriteFile(filepath.Join(dir, ".git/index"), []byte("broken"), 0o600))
	if paths, _, err := readFileNames(t.Context(), dir); err == nil {
		t.Fatalf("broken index gave %q", paths)
	}
}

func TestANameCountsOnlyFilesThatAreThereNow(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, realDir, _ := rawImageTask(t, ts)
	noErr(t, os.MkdirAll(filepath.Join(realDir, "a"), 0o755))
	noErr(t, os.WriteFile(filepath.Join(realDir, "a/one.go"), []byte("x"), 0o600))
	noErr(t, os.Symlink("a/one.go", filepath.Join(realDir, "one.go.link")))
	noErr(t, os.MkdirAll(filepath.Join(realDir, "b"), 0o755))
	noErr(t, os.Symlink("../a/one.go", filepath.Join(realDir, "b/one.go")))
	// The list still names a deleted file, and one with a conflict twice.
	heldFileList(ts.m, realDir)("a/one.go\x00a/one.go\x00b/one.go\x00gone/one.go\x00")
	got, err := ts.m.resolveFiles(t.Context(), sum.ID, []string{"one.go"}, true)
	noErr(t, err)
	if got[0].Target != "a/one.go" {
		t.Fatalf("one.go = %+v", got[0])
	}
}

func TestAFolderThatCannotBeListedIsNotReadForEachQuestion(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	ts.m.fileListAge = maxFileListAge // the clock ends no list here
	sum, realDir, _ := rawImageTask(t, ts)
	noErr(t, exec.Command("git", "-C", realDir, "init", "-q").Run())
	index := filepath.Join(realDir, ".git", "index")
	noErr(t, os.WriteFile(index, []byte("broken"), 0o600))
	failed := func() error {
		_, err := ts.m.resolveFiles(t.Context(), sum.ID, []string{"x.txt"}, true)
		return err
	}
	first := failed()
	noErr(t, os.Remove(index))
	if second := failed(); first == nil || !errors.Is(second, first) {
		t.Fatalf("first %v, then %v", first, second)
	}
	setSession(ts.m, sum.ID, func(s *webSession) {
		s.files.edits = map[string]time.Time{filepath.Join(realDir, "notes.txt"): time.Now()}
	})
	if err := failed(); err != nil {
		t.Fatalf("after an edit: %v", err)
	}
}

func TestNoFolderIsReadOnceTheServiceStops(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	noErr(t, ts.m.Shutdown(t.Context()))
	if _, err := ts.m.filesUnder(t.Context(), t.TempDir(), time.Now()); !errors.Is(err, errShuttingDown) {
		t.Fatalf("read after the stop: %v", err)
	}
}
