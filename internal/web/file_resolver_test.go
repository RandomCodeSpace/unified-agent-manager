package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestResolveFilesEnvelopeAndCaps(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _, _ := rawImageTask(t, ts)
	path := "/api/sessions/" + sum.ID + "/files/resolve"
	body := func(paths []string) string {
		raw, _ := json.Marshal(map[string]any{"paths": paths})
		return string(raw)
	}
	paths := make([]string, 64)
	for i := range paths {
		paths[i] = fmt.Sprintf("missing-%d", i)
	}
	valid := body(paths)
	for _, tc := range []struct {
		input  string
		status int
	}{
		{`{"paths":["notes.txt","missing","notes.txt"]}`, 200},
		{valid, 200}, {body(append(paths, "missing-0")), 200}, {body(append(paths, "extra")), 400},
		{body([]string{strings.Repeat("x", 4096)}), 200}, {body([]string{strings.Repeat("x", 4097)}), 400},
		{`{}`, 400}, {`null`, 400}, {`[]`, 400}, {`{"paths":[]}`, 400}, {`{"paths":null}`, 400},
		{`{"paths":[null]}`, 400}, {`{"paths":[1]}`, 400}, {`{"paths":[""]}`, 400},
		{`{"paths":["bad\u0000path"]}`, 400}, {"{\"paths\":[\"" + string([]byte{0xff}) + "\"]}", 400},
		{valid + `{}`, 400}, {valid + strings.Repeat(" ", maxResolveBodyBytes-len(valid)), 200},
		{valid + strings.Repeat(" ", maxResolveBodyBytes-len(valid)+1), 413},
	} {
		if got := ts.do(http.MethodPost, path, tc.input, withCookie(ts)); got.Code != tc.status {
			t.Errorf("body length %d: status %d, want %d", len(tc.input), got.Code, tc.status)
		}
	}
	w := ts.do(http.MethodPost, path, `{"paths":["notes.txt","missing","notes.txt"]}`, withCookie(ts))
	var response struct {
		Files []resolvedFile `json:"files"`
	}
	noErr(t, json.Unmarshal(w.Body.Bytes(), &response))
	want := []resolvedFile{{Path: "notes.txt", Exists: true, Kind: "file"}, {Path: "missing", Kind: "unavailable", Search: true}}
	if !reflect.DeepEqual(response.Files, want) || w.Header().Get("Location") != "" {
		t.Fatalf("unexpected resolver results: %+v", response.Files)
	}
	for _, tc := range []struct {
		target string
		opts   []reqOpt
		status int
	}{
		{path, nil, 401}, {path, []reqOpt{withHeader("Cookie", cookieName+"=invalid")}, 401},
		{"/api/sessions/missing/files/resolve", []reqOpt{withCookie(ts)}, 404},
		{path, []reqOpt{withCookie(ts), withHeader("Origin", "https://foreign.example")}, 403},
		{path, []reqOpt{withCookie(ts), withHeader("Content-Type", "text/plain")}, 415},
	} {
		if w := ts.do(http.MethodPost, tc.target, valid, tc.opts...); w.Code != tc.status {
			t.Errorf("middleware status %d, want %d", w.Code, tc.status)
		}
	}
}

func TestResolveFilesConfinedReadableAndCanceled(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, realDir, outside := rawImageTask(t, ts)
	literal := "文%#.bin"
	noErr(t, os.WriteFile(filepath.Join(realDir, literal), []byte{0, 1, 2}, 0600))
	// Names with a backslash or line break are never offered.
	for _, name := range []string{`back\slash.txt`, "line\nbreak.txt"} {
		noErr(t, os.WriteFile(filepath.Join(realDir, name), []byte("x"), 0600))
	}
	noErr(t, syscall.Mkfifo(filepath.Join(realDir, "pipe"), 0600))
	noErr(t, os.WriteFile(filepath.Join(realDir, "unreadable"), nil, 0000))
	for _, tc := range []struct {
		path      string
		available bool
	}{
		{literal, true}, {"./" + literal, true}, {"shots/../" + literal, true},
		{filepath.Join(sum.Workdir, literal), true}, {filepath.Join(realDir, literal), true},
		{"inside-link.png", true}, {"empty.png", true}, {"fake.png", true},
		{"outside-link.png", false}, {"outside-dir/secret.png", false},
		{filepath.Join(outside, "secret.png"), false}, {"../outside/secret.png", false},
		{"missing", false}, {"shots", false}, {"pipe", false},
		{`back\slash.txt`, false}, {"line\nbreak.txt", false},
	} {
		got, err := ts.m.resolveFiles(context.Background(), sum.ID, []string{tc.path}, true)
		if err != nil || len(got) != 1 || got[0].Exists != tc.available || got[0].Path != tc.path {
			t.Fatalf("path %q: %+v, %v", tc.path, got, err)
		}
	}
	if os.Geteuid() != 0 && readableTaskFile(sum.Workdir, "unreadable") {
		t.Fatal("unreadable file resolved available")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if got, err := ts.m.resolveFiles(ctx, sum.ID, []string{literal}, true); !errors.Is(err, context.Canceled) || got != nil {
		t.Fatalf("canceled lookup returned %+v, %v", got, err)
	}
}

func TestResolveFilesAnswersFoldersOnlyInsideTheWorkdir(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, realDir, outside := rawImageTask(t, ts)
	noErr(t, os.MkdirAll(filepath.Join(realDir, "shots", "deep"), 0o755))
	noErr(t, os.MkdirAll(filepath.Join(outside, "sub"), 0o755))
	noErr(t, os.Symlink(filepath.Join(realDir, "shots"), filepath.Join(realDir, "shots-link")))
	for _, tc := range []struct {
		path, kind string
	}{
		{"shots", "directory"}, {"shots/deep", "directory"},
		// A link to a folder, a path through one, a way out and a path that is not clean are never folders.
		{"shots-link", "unavailable"}, {"shots-link/deep", "unavailable"},
		{"outside-dir", "unavailable"}, {"outside-dir/sub", "unavailable"},
		{"..", "unavailable"}, {"../outside", "unavailable"}, {"shots/../../outside", "unavailable"},
		{"./shots", "unavailable"}, {"shots/", "unavailable"}, {".", "unavailable"},
		{outside, "unavailable"}, {realDir, "unavailable"}, {filepath.Join(realDir, "shots"), "unavailable"},
		{"notes.txt", "file"}, {"missing", "unavailable"},
	} {
		got, err := ts.m.resolveFiles(context.Background(), sum.ID, []string{tc.path}, true)
		if err != nil || len(got) != 1 || got[0].Kind != tc.kind || got[0].Target != "" || got[0].Exists != (tc.kind == "file") {
			t.Errorf("path %q: %+v, %v; want kind %s", tc.path, got, err, tc.kind)
		}
	}
}

func TestResolveFilesTargetsTheOneFileABareNameMeans(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, realDir, _ := rawImageTask(t, ts)
	for _, name := range []string{"tools/gen.py", "tmp/survey.csv", "a/dup.txt", "b/dup.txt", "node_modules/pkg/vendored.js", ".git/hidden.cfg"} {
		noErr(t, os.MkdirAll(filepath.Join(realDir, filepath.Dir(name)), 0o755))
		noErr(t, os.WriteFile(filepath.Join(realDir, name), []byte("x"), 0o600))
	}
	resolve := func(path string) resolvedFile {
		t.Helper()
		got, err := ts.m.resolveFiles(context.Background(), sum.ID, []string{path}, true)
		if err != nil || len(got) != 1 {
			t.Fatalf("path %q: %+v, %v", path, got, err)
		}
		return got[0]
	}
	aliases, err := ts.m.resolveFiles(t.Context(), sum.ID, []string{"gen.py", "./gen.py"}, true)
	noErr(t, err)
	if len(aliases) != 2 || aliases[0].Target != "tools/gen.py" || aliases[1].Target != "tools/gen.py" {
		t.Errorf("aliases = %+v", aliases)
	}
	for _, tc := range []struct{ path, target string }{
		{"gen.py", "tools/gen.py"}, {"survey.csv", "tmp/survey.csv"},
		// Ignored folders and a partial path whose first segment is cut name
		// no file (a directory is its own kind).
		{"vendored.js", ""}, {"hidden.cfg", ""},
		{"ools/gen.py", ""}, {"other/gen.py", ""}, {filepath.Join(t.TempDir(), "gen.py"), ""},
	} {
		got := resolve(tc.path)
		want := resolvedFile{Path: tc.path, Kind: "unavailable"}
		if tc.target != "" {
			want = resolvedFile{Path: tc.path, Kind: "file", Target: tc.target}
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("path %q: %+v, want %+v", tc.path, got, want)
		}
	}
	// Several files of that name are offered, never one of them guessed.
	several := resolvedFile{Path: "dup.txt", Kind: "unavailable", Matches: []string{"a/dup.txt", "b/dup.txt"}}
	if got := resolve("dup.txt"); !reflect.DeepEqual(got, several) {
		t.Fatalf("several files: %+v", got)
	}
	record := func(names ...string) {
		edits := map[string]time.Time{}
		for _, name := range names {
			edits[filepath.Join(realDir, name)] = time.Now()
		}
		setSession(ts.m, sum.ID, func(s *webSession) { s.files.edits = edits })
	}
	record("b/dup.txt", "a/dup.txt")
	if got := resolve("dup.txt"); !reflect.DeepEqual(got, several) {
		t.Fatalf("several recorded files: %+v", got)
	}
	// The Thread's record settles a name the folder holds several of.
	record("b/dup.txt")
	if got := resolve("dup.txt"); got.Target != "b/dup.txt" || got.Exists || got.Matches != nil {
		t.Fatalf("recorded name: %+v", got)
	}
	for i := range maxNameMatches + 1 {
		noErr(t, os.MkdirAll(filepath.Join(realDir, fmt.Sprintf("many/%02d", i)), 0o755))
		noErr(t, os.WriteFile(filepath.Join(realDir, fmt.Sprintf("many/%02d/index.ts", i)), []byte("x"), 0o600))
	}
	record("many/00/other.ts")
	if got := resolve("index.ts"); len(got.Matches) != maxNameMatches || !got.More || got.Matches[0] != "many/00/index.ts" {
		t.Fatalf("many files: %+v", got)
	}
	// A path that names a file itself keeps its own answer.
	if got := resolve("tools/gen.py"); !got.Exists || got.Target != "" {
		t.Fatalf("existing path: %+v", got)
	}
}

func TestSessionSummaryNamesTheRealWorkdirOfALinkedFolder(t *testing.T) {
	t.Parallel()
	realDir := t.TempDir()
	link := filepath.Join(t.TempDir(), "linked")
	noErr(t, os.Symlink(realDir, link))
	resolved, err := filepath.EvalSymlinks(realDir)
	noErr(t, err)
	if got := newSession("a", "copilot", "", link, "", time.Now()).realWorkdir; got != resolved {
		t.Fatalf("linked folder realWorkdir=%q, want %q", got, resolved)
	}
	if got := newSession("b", "copilot", "", resolved, "", time.Now()).realWorkdir; got != "" {
		t.Fatalf("plain folder realWorkdir=%q, want empty", got)
	}
}
