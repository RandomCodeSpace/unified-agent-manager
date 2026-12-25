package web

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func hintCount(m *Manager, name string) int {
	m.counts.mu.Lock()
	defer m.counts.mu.Unlock()
	return m.counts.n[name]
}

func TestFailureHintView(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	for _, p := range []string{"lib/gen.py", "a/dup.go", "b/dup.go"} {
		if err := os.MkdirAll(filepath.Join(dir, filepath.Dir(p)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, p), []byte("FILE-CONTENT-MARKER"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	const missing = "Path does not exist"
	top, several := folderHintText(dir, "a/, b/, lib/"), matchesHintText(dir, "a/dup.go, b/dup.go")
	for _, tc := range []struct {
		name, path, failure, want string
	}{
		{"one match by name", filepath.Join(dir, "gen.py"), missing, "uam: did you mean " + filepath.Join(dir, "lib/gen.py") + "?"},
		{"one match by wrong folder", filepath.Join(dir, "src/gen.py"), missing, "uam: did you mean " + filepath.Join(dir, "lib/gen.py") + "?"},
		{"one match relative", "src/gen.py", missing, "uam: did you mean " + filepath.Join(dir, "lib/gen.py") + "?"},
		{"one match with Windows separators", `src\gen.py`, missing, "uam: did you mean " + filepath.Join(dir, "lib/gen.py") + "?"},
		{"no match", filepath.Join(dir, "nothing.py"), missing, top},
		{"several matches", filepath.Join(dir, "dup.go"), missing, several},
		{"outside the folder", "/elsewhere/gen.py", missing, ""},
		{"path exists", filepath.Join(dir, "lib/gen.py"), missing, ""},
		{"unrecognised failure", filepath.Join(dir, "gen.py"), "Invalid view_range", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, s := hintManager(t, dir)
			got := m.failedToolUse(t.Context(), s, agentapi.ToolUse{Tool: "view", Args: map[string]any{"path": tc.path}}, tc.failure)
			if got != tc.want || strings.Contains(got, "FILE-CONTENT-MARKER") {
				t.Fatalf("hint=%q, want %q", got, tc.want)
			}
			counter := map[string]string{"": "", top: "hints_view_names", several: "hints_view_matches"}
			want, ok := counter[tc.want]
			if !ok {
				want = "hints_view_path"
			}
			for _, name := range []string{"hints_view_path", "hints_view_matches", "hints_view_names"} {
				if n := hintCount(m, name); (n == 1) != (name == want) {
					t.Fatalf("%s=%d, want only %q", name, n, want)
				}
			}
		})
	}
}

// folderHintText is the hint that dir has names.
func folderHintText(dir, names string) string {
	return "uam: the nearest folder that exists is " + dir + ". It has " + names + ". Not listed: ignored files, links, credentials."
}

// matchesHintText is the hint that dir has several files of the missing name.
func matchesHintText(dir, files string) string {
	return "uam: there is no such file. Files with this name in " + dir + ": " + files + "."
}

// hintManager has a Thread in dir, which edited the files edited. Its hints have
// time enough for a slow computer.
func hintManager(t *testing.T, dir string, edited ...string) (*Manager, *webSession) {
	t.Helper()
	s := &webSession{id: "s", workdir: dir, files: threadChangedFiles{edits: map[string]time.Time{}}}
	for _, p := range edited {
		s.files.edits[p] = time.Now()
	}
	return &Manager{ctx: t.Context(), fileListReads: make(chan struct{}, 1), hintTime: time.Minute, now: time.Now, sessions: map[string]*webSession{"s": s}}, s
}

// viewMissing is what the agent of a Thread in dir, which edited the files edited,
// is told after a view of a missing path.
func viewMissing(t *testing.T, dir, path string, edited ...string) string {
	t.Helper()
	m, s := hintManager(t, dir, edited...)
	return m.failedToolUse(t.Context(), s, agentapi.ToolUse{Tool: "view", Args: map[string]any{"path": path}}, "Path does not exist")
}

func TestFailureHintNamesTheNearestFolder(t *testing.T) {
	t.Parallel()
	dir, outside := t.TempDir(), t.TempDir()
	gitIn(t, dir, "init", "-q")
	mkdirs(t, outside, "secret")
	mkdirs(t, dir, "web/src/lib", "out", "gone", "odd")
	writeFiles(t, dir, "README.md", "web/src/app.ts", "web/src/appBar.tsx", "web/src/lib/format.ts", "web/src/zoo.ts",
		"web/src/build.log", "web/src/.env", "web/src/.env.example", "web/src/server.key", "out/a.txt", "gone/old.ts", "odd/a\x1b[31mb\nc.txt", "odd/a, b.txt", "odd/say \"no\".txt", "odd/it's.txt", "odd/plain.txt")
	noErr(t, os.WriteFile(filepath.Join(dir, ".gitignore"), []byte("*.log\nout/\n"), 0o600))
	noErr(t, os.Symlink(outside, filepath.Join(dir, "away")))
	noErr(t, os.Symlink(filepath.Join(outside, "nothing"), filepath.Join(dir, "nowhere")))
	noErr(t, os.Symlink("web/src", filepath.Join(dir, "short")))
	noErr(t, os.Symlink("app.ts", filepath.Join(dir, "web/src/link.ts")))
	gitIn(t, dir, "add", "gone/old.ts")
	noErr(t, os.RemoveAll(filepath.Join(dir, "gone")))
	src := filepath.Join(dir, "web/src")
	for _, tc := range []struct{ name, path, want string }{
		{"wrong extension", "web/src/app.js", folderHintText(src, "app.ts, appBar.tsx, .env.example, lib/, zoo.ts")},
		{"absolute", filepath.Join(src, "zoom.ts"), folderHintText(src, "zoo.ts, app.ts, appBar.tsx, .env.example, lib/")},
		{"a folder named as a file", "web/src/lib.ts", folderHintText(src, "lib/, app.ts, zoo.ts, appBar.tsx, .env.example")},
		{"wrong folder", "web/src/library/dates.ts", folderHintText(src, "lib/, app.ts, zoo.ts, appBar.tsx, .env.example")},
		{"Windows separators", `web\src\app.js`, folderHintText(src, "app.ts, appBar.tsx, .env.example, lib/, zoo.ts")},
		{"from another root", "packages/ui/app.js", folderHintText(dir, ".gitignore, README.md, odd/, web/")},
		{"through a link that stays inside", "short/app.js", folderHintText(src, "app.ts, appBar.tsx, .env.example, lib/, zoo.ts")},
		{"a folder that was removed", "gone/new.ts", folderHintText(dir, ".gitignore, README.md, odd/, web/")},
		{"names in quotes, none with control characters", "odd/z", folderHintText(filepath.Join(dir, "odd"), `"a, b.txt", "it's.txt", plain.txt, "say \"no\".txt"`)},
		{"through a link that leads out", "away/secret/x.md", ""},
		{"through a link to nothing outside", "nowhere/x.md", ""},
		{"an ignored folder", "out/b.txt", ""},
		{"git's own folder", ".git/nothing", ""},
		{"above the folder", "../nothing.md", ""},
		{"a folder that is there", "web/src", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := viewMissing(t, dir, tc.path); got != tc.want {
				t.Fatalf("hint=%q, want %q", got, tc.want)
			}
		})
	}
	if got := viewMissing(t, filepath.Join(dir, "gone"), "x.ts"); got != "" {
		t.Fatalf("a hint in a folder that is gone: %q", got)
	}
}

func TestFailureHintNamesTheFilesOfTheName(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	gitIn(t, dir, "init", "-q")
	mkdirs(t, dir, "api/src", "web/ui/src/menu", "web/ui/tests", "gone", "dist/a", "dist/b", ".ssh", "one\nline", "two words", "conf/a", "conf/b", "keys", ".worktrees/other/src", ".worktrees/other/api/src")
	writeFiles(t, dir, "api/src/index.ts", "web/ui/src/menu/index.ts", "web/ui/tests/index.ts", "gone/index.ts", "dist/a/index.ts", ".ssh/index.ts",
		"dist/a/made.ts", "dist/b/made.ts", "one\nline/only.ts", "two words/alone.ts", "conf/a/.env", "conf/b/.env", "keys/server.key", ".worktrees/other/src/theirs.ts", ".worktrees/other/api/src/both.ts", "api/src/both.ts")
	noErr(t, os.WriteFile(filepath.Join(dir, ".gitignore"), []byte("dist/\n"), 0o600))
	noErr(t, os.Symlink("api/src/index.ts", filepath.Join(dir, "index.ts")))
	noErr(t, os.Symlink(".worktrees/other", filepath.Join(dir, "peer")))
	gitIn(t, dir, "add", "gone/index.ts")
	noErr(t, os.RemoveAll(filepath.Join(dir, "gone")))
	const menu, tests, api = "web/ui/src/menu/index.ts", "web/ui/tests/index.ts", "api/src/index.ts"
	top := folderHintText(dir, `.gitignore, api/, "two words/", web/`)
	for _, tc := range []struct {
		name, path, want string
		edited           []string
	}{
		{"its folders first", "web/ui/src/index.ts", matchesHintText(dir, menu+", "+tests+", "+api), nil},
		{"another of its folders", filepath.Join(dir, "api/index.ts"), matchesHintText(dir, api+", "+tests+", "+menu), nil},
		{"files that the Thread edited, one ignored", "web/ui/src/index.ts", matchesHintText(dir, menu+", "+tests+", "+api), []string{tests, "dist/a/index.ts"}},
		{"only ignored files", "lib/made.ts", top, []string{"dist/a/made.ts", "dist/b/made.ts"}},
		{"only private files", "lib/.env", top, nil},
		{"one match, private", "lib/server.key", top, nil},
		{"one match, in the worktree of another Thread", "lib/theirs.ts", top, nil},
		{"the same, which the Thread edited", "lib/theirs.ts", top, []string{".worktrees/other/src/theirs.ts"}},
		{"the same, through a link", "lib/theirs.ts", top, []string{"peer/src/theirs.ts"}},
		{"the Thread edited only the one of another Thread", "lib/both.ts", matchesHintText(dir, "api/src/both.ts"), []string{".worktrees/other/api/src/both.ts"}},
		{"one match with control characters", "lib/only.ts", top, nil},
		{"one match in quotes", "lib/alone.ts", `uam: did you mean "` + filepath.Join(dir, "two words/alone.ts") + `"?`, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := viewMissing(t, dir, tc.path, tc.edited...); got != tc.want {
				t.Fatalf("hint=%q, want %q", got, tc.want)
			}
		})
	}
}

// At the end of its time a hint says nothing, and never that a part is all.
func TestFailureHintStopsAtItsTimeLimit(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	mkdirs(t, dir, "a", "b")
	writeFiles(t, dir, "a/x.go", "b/x.go")
	list := &fileList{paths: "a/x.go\x00b/x.go\x00", complete: true}
	ctx, cancel := context.WithCancel(t.Context())
	if got := namesakes(ctx, dir, "x.go", list); got != "a/x.go, b/x.go" {
		t.Fatalf("in time: %q", got)
	}
	cancel()
	got := namesakes(ctx, dir, "x.go", list) + (&Manager{}).folderHint(ctx, dir, "x.go", list) + hintNames(ctx, dir, ".", []hintEntry{{path: "a/x.go"}})
	if got != "" {
		t.Fatalf("too late: %q", got)
	}
	m, s := hintManager(t, dir)
	m.hintTime = time.Nanosecond
	if got := m.viewHint(t.Context(), s, agentapi.ToolUse{Args: map[string]any{"path": "x.go"}}); got != "" {
		t.Fatalf("after its time: %q", got)
	}
}

func TestFailureHintLimitsTheNames(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	mkdirs(t, dir, "few", "long")
	var few, long []string
	for i := range 60 {
		few = append(few, fmt.Sprintf("few/f%02d.go", i))
		long = append(long, fmt.Sprintf("long/%02d%s.go", i, strings.Repeat("x", 100)))
	}
	writeFiles(t, dir, append(append(few, long...), "few/session_store.go")...)
	got := viewMissing(t, dir, "few/sessions/store.go")
	if !strings.Contains(got, " It has session_store.go, f00.go, ") || !strings.Contains(got, ", f38.go and 21 more. ") {
		t.Errorf("40 names of 61: %q", got)
	}
	got = viewMissing(t, dir, "long/nothing.py")
	if n := strings.Count(got, ".go"); n != 14 || !strings.Contains(got, " and 46 more. ") || len(got) > maxHintNameBytes+300 {
		t.Errorf("%d long names in %d bytes: %q", n, len(got), got)
	}
	for _, tc := range []struct {
		files int
		want  string
	}{{60, " and 20 more."}, {maxNamedChecks + 1, " and more."}} {
		dir := t.TempDir()
		for i := range tc.files {
			mkdirs(t, dir, fmt.Sprintf("p%03d", i))
			writeFiles(t, dir, fmt.Sprintf("p%03d/page.tsx", i))
		}
		got := viewMissing(t, dir, "p059/app/page.tsx")
		if strings.Count(got, "page.tsx") != maxHintNames || !strings.Contains(got, ": p059/page.tsx, ") || !strings.HasSuffix(got, tc.want) {
			t.Errorf("%d files of one name: %q", tc.files, got)
		}
	}
}

func TestFailureHintPatch(t *testing.T) {
	t.Parallel()
	now := time.Now()
	failure := "Failed to apply patch: Error: Failed to find expected lines in /repo/doc.md:\n| Node.js | 1.2 |"
	use := agentapi.ToolUse{Tool: "apply_patch", Workdir: "/repo", Args: map[string]any{"patch": "*** Begin Patch\n*** Update File: /repo/doc.md\n@@\n-FILE-CONTENT-MARKER\n+b\n*** End Patch"}}
	for _, tc := range []struct {
		name    string
		sibling time.Time
		own     time.Time
		failure string
		want    string
	}{
		{"changed this turn", now.Add(-time.Minute), time.Time{}, failure, "uam: another Thread edited /repo/doc.md this turn; view it again."},
		{"changed before this turn", now.Add(-time.Hour), time.Time{}, failure, ""},
		{"own edit after the sibling's", now.Add(-time.Minute), now.Add(-time.Second), failure, ""},
		{"unrecognised failure", now.Add(-time.Minute), time.Time{}, "Failed to apply patch: Error: File already exists: /repo/doc.md", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			caller := &webSession{id: "caller", projectID: "p", workdir: "/repo", turn: threadTurn{start: now.Add(-10 * time.Minute)}, files: threadChangedFiles{edits: map[string]time.Time{}}}
			if !tc.own.IsZero() {
				caller.files.edits["doc.md"] = tc.own
			}
			sibling := &webSession{id: "sibling", projectID: "p", workdir: "/repo", stage: StageActive, base: StateIdle, files: threadChangedFiles{edits: map[string]time.Time{"doc.md": tc.sibling}}}
			m := &Manager{now: func() time.Time { return now }, sessions: map[string]*webSession{"caller": caller, "sibling": sibling}}
			got := m.failedToolUse(t.Context(), caller, use, tc.failure)
			if got != tc.want || strings.Contains(got, "FILE-CONTENT-MARKER") || strings.Contains(got, "Node.js") {
				t.Fatalf("hint=%q, want %q", got, tc.want)
			}
			if n, want := hintCount(m, "hints_patch_changed"), min(len(tc.want), 1); n != want {
				t.Fatalf("count=%d, want %d", n, want)
			}
		})
	}
}

// From the second failed web fetch of a host in the Thread its agents get the
// count, the main agent's and the subagents' together. The page of a 404 is
// what is missing, not the host. A server of this computer gets no hint.
func TestFailureHintFetch(t *testing.T) {
	t.Parallel()
	m, s := hintManager(t, t.TempDir())
	fetch := func(agent, url, failure string) string {
		return m.failedToolUse(t.Context(), s, agentapi.ToolUse{Tool: "web_fetch", AgentID: agent, Args: map[string]any{"url": url}}, "Error: Failed to fetch "+url+" - "+failure)
	}
	for _, tc := range []struct{ agent, url, failure, want string }{
		{"", "https://example.com/a", "status code 403", ""},
		{"sub-1", "https://Example.com/b", "status code 403", "uam: example.com failed 2 times in this thread. Use another source."},
		{"", "https://example.com/c", "status code 404", "uam: this page does not exist. example.com failed 3 times in this thread: guessing other addresses of this host did not work so far."},
		{"", "https://docs.example.com/a", "status code 404", ""},
		{"", "https://example.com:8443/a", "timed out", ""},
		{"", "http://localhost:3000/", "connection refused", ""},
		{"", "http://localhost:3000/", "connection refused", ""},
		{"", "http://[::1]:3000/", "connection refused", ""},
		{"", "http://[::1]:3000/", "connection refused", ""},
		{"", "::not a url", "invalid", ""},
		{"", "::not a url", "invalid", ""},
	} {
		if got := fetch(tc.agent, tc.url, tc.failure); got != tc.want {
			t.Errorf("%s %s: hint %q, want %q", tc.url, tc.failure, got, tc.want)
		}
	}
	if n := hintCount(m, "hints_web_fetch"); n != 2 {
		t.Errorf("hints_web_fetch = %d, want 2", n)
	}
	other := &webSession{id: "other"}
	m.sessions["other"] = other
	if got := m.failureHint(t.Context(), other, agentapi.ToolUse{Tool: "web_fetch", Args: map[string]any{"url": "https://example.com/a"}}, "status code 403"); got != "" {
		t.Errorf("another thread gets the count: %q", got)
	}
	for i := range 2 * maxFailedHosts {
		fetch("", fmt.Sprintf("https://h%d.example.com/", i), "status code 500")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if n := len(s.hints.failedHosts); n > maxFailedHosts {
		t.Errorf("%d hosts kept, want at most %d", n, maxFailedHosts)
	}
}
