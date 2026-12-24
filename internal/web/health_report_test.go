package web

import (
	"context"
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
	"runtime"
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
	ts.m.bootService = func(context.Context) BootService { return BootService{Available: true, Installed: true, Enabled: true} }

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
	keys := append(slices.Clone(reportNumbers), "error", "err", "path", "dir", "agent", "session", "thread", "request", "turn", "by", "project", "headers", "host", "remote", "stack", "panic", "model", "base_url", "login", "title", "reason", "id")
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
	// The report reads the last reportLogLines lines, so every case gets into
	// one: the log is written anew for each part, older lines in the backup.
	leaks := []string{secretWord, testToken, "gitlab.example.test", "alex", "proxy.example", repo, ts.m.configDir(), cache, sum.ID, id, "10.0.0.7"}
	ts.want(t, http.StatusOK, http.MethodGet, "/api/health", "", withCookie(ts))
	var text string
	for part := range slices.Chunk(lines, reportLogLines) {
		for n := len(part); len(part) < reportLogLines; {
			part = append(slices.Clip(part), part[len(part)-n])
		}
		noErr(t, os.WriteFile(filepath.Join(cache, "uam.log.1"), []byte(strings.Join(part[:50], "\n")+"\n"), 0o600))
		noErr(t, os.WriteFile(filepath.Join(cache, "uam.log"), []byte(strings.Join(part[50:], "\n")+"\n"), 0o600))
		text = ts.want(t, http.StatusOK, http.MethodGet, "/api/health/report", "", withCookie(ts)).Body.String()
		for _, leak := range leaks {
			if at := strings.Index(text, leak); at >= 0 {
				t.Errorf("the report holds %q: …%s…", leak, text[max(0, at-80):min(len(text), at+80)])
			}
		}
		_, logged, _ := strings.Cut(text, "with known fields only\n")
		if n := strings.Count(logged, "\n"); n != reportLogLines {
			t.Fatalf("the report has %d log lines, want all %d of this part", n, reportLogLines)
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
	if got := osName(filepath.Join(t.TempDir(), "gone")); got != runtime.GOOS {
		t.Errorf("osName without a file = %q", got)
	}
	for text, want := range map[string]string{
		"NAME=x\nPRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\n": "Ubuntu 24.04.1 LTS",
		"PRETTY_NAME=\"built by a@b for $HOME\"\n":     runtime.GOOS,
		"NAME=x\n": runtime.GOOS,
	} {
		file := filepath.Join(t.TempDir(), "os-release")
		noErr(t, os.WriteFile(file, []byte(text), 0o600))
		if got := osName(file); got != want {
			t.Errorf("osName(%q) = %q, want %q", text, got, want)
		}
	}
}

// logCalls checks file's uses of uam's log, under whatever name it imports
// it: every message has to be a constant that the report can print. It
// returns how many it found and what is wrong with them.
func logCalls(fset *token.FileSet, file *ast.File) (uses int, wrong []string) {
	const logPath = "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	name := ""
	for _, imp := range file.Imports {
		if path, _ := strconv.Unquote(imp.Path.Value); path == logPath {
			if name = "log"; imp.Name != nil {
				name = imp.Name.Name
			}
		}
	}
	report := func(at token.Pos, format string, args ...any) {
		wrong = append(wrong, fset.Position(at).String()+": "+fmt.Sprintf(format, args...))
	}
	checkMessage := func(at token.Pos, arg ast.Expr) {
		msg := ""
		if lit, ok := arg.(*ast.BasicLit); ok {
			msg, _ = strconv.Unquote(lit.Value)
		}
		if msg == "" || safeMessage(msg) != msg {
			report(at, "log message %q must be a constant of letters, spaces and ,;:'()_- so the report can print it; put what changes in a field", msg)
		}
	}
	if name == "." {
		report(file.Pos(), "a dot import hides the log calls from this check")
		return 0, wrong
	}
	called := map[ast.Expr][]ast.Expr{}
	ast.Inspect(file, func(n ast.Node) bool {
		if call, ok := n.(*ast.CallExpr); ok {
			called[call.Fun] = call.Args
		}
		sel, ok := n.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		if sel.Sel.Name == "logThread" || sel.Sel.Name == "warnThread" {
			uses++
			if args, isCall := called[sel]; !isCall || len(args) < 2 {
				report(sel.Pos(), "%s is passed on, so its messages cannot be checked", sel.Sel.Name)
			} else {
				checkMessage(sel.Pos(), args[1])
			}
			return true
		}
		if pkg, ok := sel.X.(*ast.Ident); !ok || name == "" || pkg.Name != name || pkg.Obj != nil {
			return true
		}
		args, isCall := called[sel]
		switch sel.Sel.Name {
		case "Debug", "Info", "Warn", "Error":
			uses++
			if !isCall {
				report(sel.Pos(), "log.%s is passed on, so its messages cannot be checked", sel.Sel.Name)
				return true
			}
			checkMessage(sel.Pos(), args[0])
		case "L":
			// Only logThread writes with it, and its callers are checked.
			if filepath.Base(fset.Position(sel.Pos()).Filename) != "thread_log.go" {
				report(sel.Pos(), "log.L() can write a message that is not a constant")
			}
		}
		return true
	})
	return uses, wrong
}

// The report prints a log message when it has the form of uam's own ones.
// That is safe because each one in the source is a constant of that form.
func TestLogMessagesAreConstants(t *testing.T) {
	t.Parallel()
	root := filepath.Join("..", "..")
	seen, files := 0, map[string]bool{}
	for _, dir := range []string{"internal", "cmd", "main.go"} {
		noErr(t, filepath.WalkDir(filepath.Join(root, dir), func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			fset := token.NewFileSet()
			file, err := parser.ParseFile(fset, path, nil, 0)
			if err != nil {
				return err
			}
			uses, wrong := logCalls(fset, file)
			for _, w := range wrong {
				t.Error(w)
			}
			seen += uses
			files[dir] = true
			return nil
		}))
	}
	if seen < 200 || len(files) != 3 {
		t.Fatalf("found %d log calls in %v", seen, files)
	}
	// The check itself sees a call through another name, a message that is
	// put together, and a call that is passed on.
	const imports = "package x\nimport %s \"github.com/RandomCodeSpace/unified-agent-manager/internal/log\"\n"
	for src, want := range map[string]int{
		fmt.Sprintf(imports, "uamlog") + `func f(s string) { uamlog.Info("fine"); uamlog.Warn("not " + s) }`:      1,
		fmt.Sprintf(imports, "") + `func f(s string) { log.Error(s); g(log.Info); log.L().Info(s) }`:              3,
		fmt.Sprintf(imports, ".") + `func f(s string) { Info(s) }`:                                                1,
		"package x\nimport \"log\"\nfunc f(s string) { log.Println(s) }":                                          0,
		"package x\nfunc f(m *M, s string) { m.logThread(s, \"fine\"); m.logThread(\"id\", s); g(m.warnThread) }": 2,
	} {
		fset := token.NewFileSet()
		file, err := parser.ParseFile(fset, "x.go", src, 0)
		noErr(t, err)
		if _, wrong := logCalls(fset, file); len(wrong) != want {
			t.Errorf("%s\nfound %d problems, want %d: %q", src, len(wrong), want, wrong)
		}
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
