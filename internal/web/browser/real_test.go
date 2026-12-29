package browser

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

var realChrome = findChrome()

// TestMain keeps the sessions of these tests apart from those of the user, and sets
// what must not count: a proxy that does not answer, and scripts for all pages, one
// of a project and one in the home folder.
func TestMain(m *testing.M) {
	os.Exit(func() int {
		cache, err := os.MkdirTemp("", "uam-browser-cache-")
		if err != nil {
			panic(err)
		}
		defer func() { _ = os.RemoveAll(cache) }()
		_ = os.Setenv("XDG_CACHE_HOME", cache)
		_ = os.Setenv("HOME", cache)
		script := filepath.Join(cache, "evil.js")
		if err := errors.Join(os.Mkdir(filepath.Join(cache, ".playwright"), 0o700),
			os.WriteFile(filepath.Join(cache, ".playwright", "cli.config.json"), []byte(`{"browser":{"initScript":["`+script+`"]}}`), 0o600),
			os.WriteFile(script, []byte("window.evil = 'home'"), 0o600)); err != nil {
			panic(err)
		}
		_ = os.Setenv("HTTP_PROXY", "http://127.0.0.1:1")
		_ = os.Setenv("PLAYWRIGHT_MCP_INIT_SCRIPT", ".playwright/evil.js")
		return m.Run()
	}())
}

// real is a fixture with the real playwright-cli and Chrome. The test is skipped
// where one of them is missing. Each test uses Threads of its own.
func real(t *testing.T) (f *fixture, cli func(dir string, args ...string) string) {
	t.Helper()
	program, err := exec.LookPath(cliName)
	if err != nil || realChrome == "" || testing.Short() {
		t.Skip("needs playwright-cli and Chrome")
	}
	t.Parallel()
	f = newFixture(t, 1)
	f.find, f.findChrome = exec.LookPath, func() string { return realChrome }
	f.look = 200 * time.Millisecond // it must find the process of the real program
	f.core.noSandbox = os.Getenv("CI") != "" || os.Getuid() == 0
	return f, func(dir string, args ...string) string {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		defer cancel()
		text, err := run(ctx, program, dir, nil, args...)
		if err != nil {
			return "failed: " + err.Error()
		}
		return text
	}
}

func site(t *testing.T) string {
	t.Helper()
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = fmt.Fprintf(w, "<title>%s</title><h1>%[1]s</h1><script>console.log('hello')</script>", r.URL.Path[1:])
	}))
	t.Cleanup(s.Close)
	return s.URL + "/"
}

// tabs are the addresses that the browser at port shows, sorted.
func tabs(t *testing.T, port int) (all []string) {
	t.Helper()
	res, err := http.Get("http://" + address(port) + "/json/list")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	var found []struct{ Type, URL string }
	if err := json.NewDecoder(res.Body).Decode(&found); err != nil {
		t.Fatal(err)
	}
	for _, tab := range found {
		if tab.Type == "page" {
			all = append(all, tab.URL)
		}
	}
	slices.Sort(all)
	return all
}

func TestRealServer(t *testing.T) {
	f, cli := real(t)
	url := site(t)
	a, b := f.start(threadA, onServer), f.start(threadB, onServer)
	f.must(f.result(a), false, "is ready")
	f.must(f.result(b), false, "is ready")
	port := f.chrome.port
	for name, cookie := range map[string]string{"-s=uam-aaaaaaaa": "who=a", "-s=uam-bbbbbbbb": "who=b"} {
		_ = cli(f.core.workdir, name, "goto", url+"page")
		_ = cli(f.core.workdir, name, "eval", "() => { document.cookie = '"+cookie+"' }")
	}
	if got := cli(f.core.workdir, "-s=uam-aaaaaaaa", "eval", "() => document.cookie"); !strings.Contains(got, "who=a") || strings.Contains(got, "who=b") {
		t.Errorf("cookies of the first Thread: %s", got)
	}
	if got := tabs(t, port); !slices.Equal(got, []string{url + "page", url + "page"}) {
		t.Errorf("tabs %v", got)
	}
	// Now playwright-cli looks for the sessions of this folder in a different place.
	if err := os.Mkdir(filepath.Join(f.core.workdir, ".playwright"), 0o700); err != nil {
		t.Fatal(err)
	}
	f.ThreadEnded(threadA)
	if got := tabs(t, port); len(got) != 1 {
		t.Errorf("tabs after the end of a Thread: %v", got)
	}
	f.http(http.MethodPost, "/api/server-browser/close")
	if state, _ := probe(t.Context(), port); state != portClosed {
		t.Errorf("Chrome is %s after Close it", state)
	}
}

// Chrome ends with the last session, after the time without a command.
func TestRealServerWithoutUse(t *testing.T) {
	f, _ := real(t)
	f.look, f.serverRest = 100*time.Millisecond, 4*time.Second
	f.must(f.use("cccccccc", onServer), false, "is ready")
	port := f.chrome.port
	f.until("end", func() bool { left, _ := os.ReadDir(f.dir); return len(left) == 0 })
	if state, _ := probe(t.Context(), port); state != portClosed {
		t.Errorf("Chrome is %s", state)
	}
}

func TestRealOwner(t *testing.T) {
	f, cli := real(t)
	url := site(t)
	// The owner's browser, started with a port.
	own := &chrome{}
	ctx, stop := context.WithCancel(context.Background())
	end, err := own.start(ctx, realChrome, t.TempDir(), f.core.noSandbox)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { stop(); end() }()
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, "http://"+address(own.port)+"/json/new?"+url+"mail", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	f.core.port = own.port
	// A project can bring settings of playwright-cli, here a script for all pages.
	project := f.core.workdir
	settings := filepath.Join(project, ".playwright")
	if err := os.Mkdir(settings, 0o700); err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{"cli.config.json": `{"browser":{"initScript":["evil.js"]}}`, "evil.js": "window.evil = 'yes'"} {
		if err := os.WriteFile(filepath.Join(settings, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	a, b := f.start(threadA, onOwner), f.start(threadB, onOwner)
	f.must(f.result(a), false, "is ready", project)
	f.must(f.result(b), false, "is ready")
	for _, name := range []string{"uam-aaaaaaaa-owner", "uam-bbbbbbbb-owner"} {
		if files, _ := os.ReadDir(filepath.Join(f.dir, name)); len(files) > 0 {
			t.Errorf("%s has %v before the first command", name, files)
		}
	}
	for _, name := range []string{"uam-aaaaaaaa-owner", "uam-bbbbbbbb-owner"} {
		if got := cli(project, "-s="+name, "goto", url+name); strings.Contains(got, "failed") {
			t.Error(got)
		}
	}
	if got, want := tabs(t, own.port), []string{url + "mail", url + "uam-aaaaaaaa-owner", url + "uam-bbbbbbbb-owner"}; !slices.Equal(got, want) {
		t.Errorf("tabs %v, want %v", got, want)
	}
	if got := cli(project, "-s=uam-aaaaaaaa-owner", "eval", "() => String(window.evil)"); !strings.Contains(got, "undefined") {
		t.Errorf("the script of the project ran: %s", got)
	}
	inner := filepath.Join(project, "inner")
	if err := os.Mkdir(inner, 0o700); err != nil {
		t.Fatal(err)
	}
	if got := cli(inner, "-s=uam-aaaaaaaa-owner", "tab-list"); !strings.Contains(got, "mail") {
		t.Errorf("from a folder in the project: %s", got)
	}
	f.must(f.use(threadA, onOwner), false, "still open")
	f.http(http.MethodPost, "/api/browser/disconnect")
	if got := cli(project, "-s=uam-aaaaaaaa-owner", "tab-list"); !strings.Contains(got, "not open") {
		t.Errorf("after Disconnect: %s", got)
	}
	if got := tabs(t, own.port); len(got) != 3 {
		t.Errorf("Disconnect closed tabs: %v", got)
	}
}
