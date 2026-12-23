package web

import (
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// secretWord is in every value the report must leave out.
const secretWord = "hunter2"

// plantSecrets puts a secret into every string that v holds, in lists, maps
// and structs too, and returns how many it put.
func plantSecrets(v reflect.Value, n *int) {
	switch v.Kind() {
	case reflect.String:
		*n++
		// The forms a setting takes: a path, an address, a key, a prompt.
		form := []string{"/home/%s/%d", "https://user:%s@host-%d.example/x", "glpat-%s-%d", "Tell %s about item %d"}[*n%4]
		v.SetString(fmt.Sprintf(form, secretWord, *n))
	case reflect.Pointer:
		if v.IsNil() {
			v.Set(reflect.New(v.Type().Elem()))
		}
		plantSecrets(v.Elem(), n)
	case reflect.Slice:
		v.Set(reflect.MakeSlice(v.Type(), 1, 1))
		plantSecrets(v.Index(0), n)
	case reflect.Map:
		key, value := reflect.New(v.Type().Key()).Elem(), reflect.New(v.Type().Elem()).Elem()
		plantSecrets(key, n)
		plantSecrets(value, n)
		v.Set(reflect.MakeMap(v.Type()))
		v.SetMapIndex(key, value)
	case reflect.Struct:
		for i := range v.NumField() {
			if v.Field(i).CanSet() {
				plantSecrets(v.Field(i), n)
			}
		}
	}
}

// The report holds no secret although every settings field, every log field,
// each check's own source and the environment hold one.
func TestReportLeavesEverySecretOut(t *testing.T) {
	cache := t.TempDir()
	t.Setenv("UAM_CACHE_DIR", cache)
	t.Setenv("HTTPS_PROXY", "http://owner:"+secretWord+"@proxy.example:3128")
	ts, p := newHealthServer(t)
	p.login = secretWord
	p.accountErr = errors.New("cannot start /home/" + secretWord + "/bin/copilot")
	p.setup = agentapi.CLISetup{Found: true, Err: errors.New("/home/" + secretWord + ": exit 1")}
	ts.m.bootService = func() BootService { return BootService{Available: true, Installed: true, Enabled: true} }

	repo := glabTestRepo(t, "https://gitlab.example.test/"+secretWord+"/repo.git")
	id := addProject(t, ts.m, repo)
	_, err := ts.m.UpdateProject(id, secretWord)
	noErr(t, err)
	sum, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: id, Name: secretWord})
	noErr(t, err)
	noErr(t, os.MkdirAll(filepath.Join(ts.m.configDir(), secretWord), 0o700))

	planted := 0
	ts.m.mu.Lock()
	kept := ts.m.settings
	plantSecrets(reflect.ValueOf(&ts.m.settings).Elem(), &planted)
	ts.m.settings.CIFixLoop, ts.m.settings.UtilityDailyLimit = true, new(int)
	*ts.m.settings.UtilityDailyLimit = 42
	ts.m.mu.Unlock()
	t.Cleanup(func() { ts.m.mu.Lock(); ts.m.settings = kept; ts.m.mu.Unlock() })
	if planted < 30 {
		t.Fatalf("only %d settings hold a secret", planted)
	}

	// Every key of a uam log line, those the report keeps too, holds text.
	keys := append(slices.Clone(reportNumbers), "error", "err", "path", "dir", "agent", "session", "project", "headers", "host", "remote", "stack", "panic", "model", "base_url", "login", "title", "reason", "id")
	for key := range reportWords {
		keys = append(keys, key)
	}
	var lines []string
	add := func(fields map[string]any) {
		b, _ := json.Marshal(fields)
		lines = append(lines, string(b))
	}
	at := time.Now().Add(-time.Minute).UTC().Format(time.RFC3339Nano)
	for _, key := range keys {
		for _, value := range []any{secretWord, "/home/" + secretWord, map[string]any{"x": secretWord}, []string{secretWord}, "1.2.3-" + secretWord} {
			add(map[string]any{"time": at, "level": "ERROR", "msg": "web request failed", key: value})
		}
	}
	add(map[string]any{"time": at, "level": secretWord, "msg": "web request failed"})
	add(map[string]any{"time": secretWord, "level": "INFO", "msg": "web request failed"})
	add(map[string]any{"time": at, "level": "INFO", "msg": "web request failed", secretWord: 7})
	add(map[string]any{"time": at, "level": "WARN", "msg": "http: panic serving 10.0.0.7:4123: " + secretWord})
	add(map[string]any{"time": at, "level": "ERROR", "msg": "cannot open /home/" + secretWord + "/x"})
	lines = append(lines, "panic: "+secretWord, `{"broken`+secretWord)
	add(map[string]any{"time": at, "level": "WARN", "msg": "web push refused", "status": 410, "service": secretWord, "provider": "copilot", "version": "1.0.130", "forced": true})
	// Put the lines past one report's worth into the backup and the rest here.
	for n := len(lines); len(lines) < 2*n; {
		lines = append(lines, lines[len(lines)-n])
	}
	half := len(lines) / 2
	noErr(t, os.WriteFile(filepath.Join(cache, "uam.log.1"), []byte(strings.Join(lines[:half], "\n")+"\n"), 0o600))
	noErr(t, os.WriteFile(filepath.Join(cache, "uam.log"), []byte(strings.Join(lines[half:], "\n")+"\n"), 0o600))

	ts.want(t, http.StatusOK, http.MethodGet, "/api/health", "", withCookie(ts))
	text := ts.want(t, http.StatusOK, http.MethodGet, "/api/health/report", "", withCookie(ts)).Body.String()
	for _, leak := range []string{secretWord, testToken, "gitlab.example.test", "alex", "proxy.example", repo, ts.m.configDir(), cache, sum.ID, id, "10.0.0.7"} {
		if strings.Contains(text, leak) {
			at := strings.Index(text, leak)
			t.Errorf("the report holds %q: …%s…", leak, text[max(0, at-80):min(len(text), at+80)])
		}
	}
	for _, want := range []string{
		"[broken] Fake fake CLI: The installed CLI does not start.", "[OK] GitLab: Signed in.", "Set: HTTPS_PROXY",
		"ci_fix_loop: true", "utility_daily_limit: 42", "Projects: 1", "Threads active, idle: 1",
		"WARN web push refused forced=true provider=copilot status=410 version=1.0.130",
		"WARN " + messageLeftOut, "ERROR " + messageLeftOut, "(line left out)", "? web request failed",
		fmt.Sprintf("Last %d log lines", reportLogLines),
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the report lacks %q", want)
		}
	}
	_, logged, _ := strings.Cut(text, "with known fields only\n")
	if n := strings.Count(logged, "\n"); n != reportLogLines {
		t.Errorf("the report has %d log lines, want %d", n, reportLogLines)
	}
	// Every line of the settings part is a switch, a number or the default.
	_, settings, _ := strings.Cut(text, "Settings that are switches or numbers\n")
	settings, _, _ = strings.Cut(settings, "\nCounts\n")
	for l := range strings.Lines(settings) {
		if !regexp.MustCompile(`^  [a-z_]+: (true|false|default|-?\d+)\n$`).MatchString(l) {
			t.Errorf("settings line %q", l)
		}
	}
}

func TestLastLinesReadBackIntoOlderFiles(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write := func(name, text string) string {
		noErr(t, os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600))
		return filepath.Join(dir, name)
	}
	files := []string{write("log", "d\ne\n"), filepath.Join(dir, "gone"), write("log.1", ""), write("log.2", "a\nb\nc\n")}
	for n, want := range map[int]string{1: "e", 2: "d e", 4: "b c d e", 9: "a b c d e"} {
		if got := strings.Join(lastLines(files, n), " "); got != want {
			t.Errorf("last %d = %q, want %q", n, got, want)
		}
	}
}

func TestOSNameTakesOnlyAPlainName(t *testing.T) {
	t.Parallel()
	for text, want := range map[string]string{
		"NAME=x\nPRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\n": "Ubuntu 24.04.1 LTS",
		"PRETTY_NAME=\"built by a@b for $HOME\"\n":     "",
		"NAME=x\n": "",
	} {
		file := filepath.Join(t.TempDir(), "os-release")
		noErr(t, os.WriteFile(file, []byte(text), 0o600))
		if got := osName(file); got != want && (want != "" || strings.Contains(got, " ")) {
			t.Errorf("osName(%q) = %q, want %q", text, got, want)
		}
	}
}

// The report prints a log message when it has the form of uam's own ones.
// That is safe because each one in the source is a constant of that form.
func TestLogMessagesAreConstants(t *testing.T) {
	t.Parallel()
	seen := 0
	noErr(t, filepath.WalkDir("..", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") || filepath.Base(filepath.Dir(path)) == "log" {
			return err
		}
		fset := token.NewFileSet()
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			if pkg, ok := sel.X.(*ast.Ident); !ok || pkg.Name != "log" {
				return true
			}
			where := fset.Position(call.Pos())
			switch sel.Sel.Name {
			case "Debug", "Info", "Warn", "Error":
				lit, ok := call.Args[0].(*ast.BasicLit)
				msg := ""
				if ok {
					msg, _ = strconv.Unquote(lit.Value)
				}
				if safeMessage(msg) != msg || msg == "" {
					t.Errorf("%s: log message %q must be a constant of letters, spaces and ,;:'()_- so the report can print it; put what changes in a field", where, msg)
				}
				seen++
			case "L":
				t.Errorf("%s: log.L() can write a message that is not a constant", where)
			}
			return true
		})
		return nil
	}))
	if seen < 200 {
		t.Fatalf("found only %d log calls", seen)
	}
}

// What net/http reports about a connection is a field, not the message.
func TestHTTPServerErrorsAreAField(t *testing.T) {
	logs := &lockedBuffer{}
	previous := uamlog.SetLogger(slog.New(slog.NewTextHandler(logs, nil)))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	n, err := httpErrors{}.Write([]byte("http: panic serving 10.0.0.7:4123: " + secretWord + "\n"))
	noErr(t, err)
	if n == 0 || !strings.Contains(logs.String(), `msg="web http server" error="http: panic serving`) {
		t.Fatalf("log = %q", logs.String())
	}
}
