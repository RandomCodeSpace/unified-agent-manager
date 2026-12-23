package speckit

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// fakeSpecify stands in for Spec Kit's program: it writes what the real one
// does as far as uam reads it, and logs its arguments. FAIL names a word that
// makes it fail.
const fakeSpecify = `#!/bin/sh
echo "$*" >> "$FAKE_LOG"
case "$*" in *"${FAIL:-no such word}"*) echo "cannot do $1: no network" >&2; exit 3 ;; esac
if [ "$1" = init ]; then
  for skill in constitution specify plan tasks implement; do
    mkdir -p ".github/skills/speckit-$skill"
    echo x > ".github/skills/speckit-$skill/SKILL.md"
  done
  mkdir -p .specify/memory .specify/templates
  printf '# [PROJECT_NAME] Constitution\n## [PRINCIPLE_1_NAME]\n' | tee .specify/templates/constitution-template.md > .specify/templates/none
  [ -e .specify/memory/constitution.md ] || cp .specify/templates/constitution-template.md .specify/memory/constitution.md
  printf '# Feature Specification: [FEATURE NAME]\n' > .specify/templates/spec-template.md
  echo '# Tasks: [FEATURE NAME]' > .specify/templates/tasks-template.md
fi
`

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func put(t *testing.T, dir, name, text string) {
	t.Helper()
	path := filepath.Join(dir, name)
	must(t, os.MkdirAll(filepath.Dir(path), 0o750))
	must(t, os.WriteFile(path, []byte(text), 0o600))
}

func get(t *testing.T, dir, name string) string {
	t.Helper()
	text, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	return string(text)
}

// install puts fakeSpecify where its installer does, and returns its log.
func install(t *testing.T) (log func() string) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", "/usr/bin:/bin")
	t.Setenv("FAKE_LOG", filepath.Join(home, "log"))
	put(t, home, ".local/bin/specify", fakeSpecify)
	must(t, os.Chmod(filepath.Join(home, ".local/bin/specify"), 0o700)) // #nosec G302 -- a test program.
	return func() string { return get(t, home, "log") }
}

func TestPrepareInstallsOnlyWhatIsMissing(t *testing.T) {
	log := install(t)
	dir := filepath.Join(t.TempDir(), "app [old]") // no pattern
	must(t, os.Mkdir(dir, 0o700))
	unwritten, err := Prepare(t.Context(), dir, Company{Extensions: []string{"git", "bug"}})
	if err != nil || !unwritten || !Ready(dir) {
		t.Fatalf("first = %v %v", unwritten, err)
	}
	want := "init --here --force --non-interactive --integration copilot --script sh\nextension add git\nextension add bug\n"
	if got := log(); got != want {
		t.Fatalf("ran %q", got)
	}
	put(t, dir, constitutionFile, "# Ours\n")
	if unwritten, err = Prepare(t.Context(), dir, Company{}); err != nil || unwritten || log() != want {
		t.Fatalf("again = %v %v, ran %q", unwritten, err, log())
	}
	// A branch without the skills in Git gets them, and keeps its constitution.
	// So does a folder where init was stopped, with the extensions.
	for i, lost := range []string{".github", ".github/skills/speckit-implement", ".specify/templates/tasks-template.md"} {
		must(t, os.RemoveAll(filepath.Join(dir, lost)))
		if unwritten, err = Prepare(t.Context(), dir, Company{Extensions: []string{"git"}}); err != nil || unwritten || !Ready(dir) || get(t, dir, constitutionFile) != "# Ours\n" {
			t.Fatalf("without %s = %v %v", lost, unwritten, err)
		}
		if got := log(); strings.Count(got, "init") != i+2 || !strings.HasSuffix(got, "extension add git\n") {
			t.Fatalf("without %s: ran %q", lost, got)
		}
	}
}

func TestPrepareNamesWhatFailed(t *testing.T) {
	log := install(t)
	for word, step := range map[string]string{"init": "specify init --here", "bad": "specify extension add bad"} {
		t.Setenv("FAIL", word)
		_, err := Prepare(t.Context(), t.TempDir(), Company{Extensions: []string{"bad", "git"}})
		if f := (*Failure)(nil); !errors.As(err, &f) || !strings.HasPrefix(f.Step, step) || !strings.Contains(f.Output, "no network") {
			t.Errorf("%s: %v", word, err)
		}
	}
	if got := log(); strings.Count(got, "extension add git") != 1 {
		t.Errorf("an extension after the one that failed: ran %q", got)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	put(t, os.Getenv("HOME"), ".local/bin/specify", "#!/bin/sh\nsleep 5\n")
	if _, err := Prepare(ctx, t.TempDir(), Company{}); err == nil || !strings.Contains(err.Error(), "did not end in time") {
		t.Errorf("slow: %v", err)
	}
	must(t, os.Remove(filepath.Join(os.Getenv("HOME"), ".local/bin/specify")))
	if _, err := Prepare(t.Context(), t.TempDir(), Company{}); err == nil || !strings.Contains(err.Error(), "not installed") {
		t.Errorf("missing: %v", err)
	}
	// The names of a restored state file did not go through the settings.
	if _, err := Prepare(t.Context(), t.TempDir(), Company{Extensions: []string{"--from=x"}}); err == nil || !strings.Contains(err.Error(), "not one of Spec Kit's") {
		t.Errorf("an option as a name: %v", err)
	}
}

func TestCompanyConstitution(t *testing.T) {
	log := install(t)
	source := filepath.Join(t.TempDir(), "company.md")
	put(t, filepath.Dir(source), "company.md", "# Company\n")
	dir := t.TempDir()
	if unwritten, err := Prepare(t.Context(), dir, Company{Constitution: source}); err != nil || unwritten || get(t, dir, constitutionFile) != "# Company\n" {
		t.Fatalf("path: %v %v", unwritten, err)
	}
	put(t, dir, constitutionFile, "# Ours\n")
	if _, err := Prepare(t.Context(), dir, Company{Constitution: source}); err != nil || get(t, dir, constitutionFile) != "# Ours\n" {
		t.Fatalf("a written one was replaced: %v", err)
	}
	ran := log()

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok.md":
			_, _ = w.Write([]byte("# From the web\n"))
		case "/plain":
			http.Redirect(w, r, "http://example.com/ok.md?sig=hidden", http.StatusFound)
		case "/password":
			http.Redirect(w, r, "https://u:hidden@"+r.Host+"/ok.md", http.StatusFound)
		case "/bad":
			w.Header().Set("Location", "https://a b/?sig=hidden")
			w.WriteHeader(http.StatusFound)
		case "/moved":
			http.Redirect(w, r, "/from", http.StatusFound)
		case "/from":
			_, _ = w.Write([]byte("from " + r.Referer() + "\n"))
		case "/xhtml":
			w.Header().Set("Content-Type", "Application/XHTML+xml")
			_, _ = w.Write([]byte("Sign in"))
		case "/page":
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte("\ufeff\n<!DOCTYPE HTML><title>Sign in</title>"))
		case "/large":
			_, _ = w.Write([]byte(strings.Repeat("x", maxConstitution+1)))
		case "/sign-in":
			w.Header().Set("Content-Type", "TEXT/HTML; charset=utf-8")
			_, _ = w.Write([]byte("<html>Sign in</html>"))
		case "/binary":
			_, _ = w.Write([]byte{0xff, 0xfe, 0})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	transport = srv.Client().Transport
	defer func() { transport = http.DefaultTransport }()
	for path, want := range map[string]string{"/plain": "without https", "/large": "larger than", "/sign-in": "without a sign-in", "/xhtml": "without a sign-in", "/page": "a web page", "/binary": "not a text file", "/none": "404", "/password": "with a password", "/bad": "cannot read"} {
		empty := t.TempDir()
		if _, err := Prepare(t.Context(), empty, Company{Constitution: srv.URL + path + "?sig=hidden"}); err == nil || !strings.Contains(err.Error(), want) || !strings.Contains(err.Error(), srv.URL+path+":") || strings.Contains(err.Error(), "hidden") {
			t.Errorf("%s: %v", path, err)
		}
		if left, _ := os.ReadDir(empty); len(left) != 0 {
			t.Errorf("%s changed the folder: %v", path, left)
		}
	}
	if _, err := Prepare(t.Context(), t.TempDir(), Company{Constitution: filepath.Dir(source)}); err == nil {
		t.Error("a folder was taken")
	}
	if log() != ran {
		t.Fatal("Spec Kit was installed although the constitution could not be read")
	}
	web := t.TempDir()
	if unwritten, err := Prepare(t.Context(), web, Company{Constitution: srv.URL + "/ok.md"}); err != nil || unwritten || get(t, web, constitutionFile) != "# From the web\n" {
		t.Fatalf("address: %v %v", unwritten, err)
	}
	moved := t.TempDir()
	if _, err := Prepare(t.Context(), moved, Company{Constitution: srv.URL + "/moved?sig=hidden"}); err != nil || get(t, moved, constitutionFile) != "from \n" {
		t.Fatalf("moved: %v, %q", err, get(t, moved, constitutionFile))
	}
	srv.Close()
	if _, err := Prepare(t.Context(), t.TempDir(), Company{Constitution: srv.URL + "/ok.md?sig=hidden"}); err == nil || strings.Contains(err.Error(), "hidden") {
		t.Fatalf("no network: %v", err)
	}
}

// A constitution that is a link is somebody's: it is not read and not written.
func TestALinkedConstitutionStays(t *testing.T) {
	install(t)
	dir, other := t.TempDir(), t.TempDir()
	put(t, other, "company.md", "# Company\n")
	put(t, other, "far.md", "[PRINCIPLE_1_NAME]\n")
	must(t, os.MkdirAll(filepath.Join(dir, ".specify/memory"), 0o750))
	must(t, os.Symlink(filepath.Join(other, "far.md"), filepath.Join(dir, constitutionFile)))
	if unwritten, err := Prepare(t.Context(), dir, Company{Constitution: filepath.Join(other, "company.md")}); err != nil || unwritten || get(t, other, "far.md") != "[PRINCIPLE_1_NAME]\n" {
		t.Fatalf("= %v %v, %q", unwritten, err, get(t, other, "far.md"))
	}
}

func TestCleanSettings(t *testing.T) {
	for source, ok := range map[string]bool{"": true, " /srv/c.md ": true, "https://a.example/c.md": true, "http://a.example/c.md": false, "c.md": false, "https://u:p@a.example/c": false, "https://": false} {
		if got, err := CleanSource(source); (err == nil) != ok || ok && got != strings.TrimSpace(source) {
			t.Errorf("%q = %q, %v", source, got, err)
		}
	}
	for name, ok := range map[string]bool{"git": true, "my.ext-2": true, "--from": false, "a b": false, "": false, "../x": false} {
		if _, err := CleanExtensions([]string{name}); (err == nil) != ok {
			t.Errorf("%q: %v", name, err)
		}
	}
}

func TestMessageKeepsTheOwnersWordsFirst(t *testing.T) {
	for _, choice := range []string{All, Plan} {
		text := Message("Export as CSV.\n\nWith a range.", choice)
		if !strings.HasPrefix(text, "Export as CSV.\n\nWith a range.\n\n"+added) || strings.Contains(text, "implement and converge") != (choice == All) {
			t.Errorf("%s: %q", choice, text)
		}
		if own, got := Split(text); own != "Export as CSV.\n\nWith a range." || got != choice {
			t.Errorf("split = %q, %q", own, got)
		}
		if own, got := Split(Message("", choice)); own != "" || got != choice {
			t.Errorf("only files: %q, %q", own, got)
		}
	}
	if own, choice := Split("Fix it."); own != "Fix it." || choice != "" {
		t.Errorf("another message = %q, %q", own, choice)
	}
}

func TestTitleLeavesOutWhatUAMAdded(t *testing.T) {
	for title, want := range map[string]string{
		"Fix the build": "Fix the build",
		"/speckit-constitution Read this repository: its":                             "",
		"Export as CSV. Build this with the Spec Kit skills of this project: specify": "Export as CSV.",
	} {
		if got := Title(title); got != want {
			t.Errorf("%q = %q", title, got)
		}
	}
}

func TestEditedIsTheLastFolderTheThreadWroteIn(t *testing.T) {
	at := func(min int) time.Time { return time.Date(2026, 1, 1, 0, min, 0, 0, time.UTC) }
	for name, c := range map[string]struct {
		edits  map[string]time.Time
		folder string
		tasks  bool
	}{
		"none":      {map[string]time.Time{"main.go": at(9), "specs/readme.md": at(9), "/other/specs/1-x/spec.md": at(9)}, "", false},
		"last":      {map[string]time.Time{"/p/specs/001-a/tasks.md": at(1), "specs/002-b/spec.md": at(2), "main.go": at(3)}, "specs/002-b", false},
		"tasks":     {map[string]time.Time{"/real/specs/001-a/spec.md": at(1), "./specs/001-a/tasks.md": at(1)}, "specs/001-a", true},
		"same time": {map[string]time.Time{"specs/001-a/tasks.md": at(1), "specs/002-b/spec.md": at(1), "specs/.x/spec.md": at(2)}, "specs/002-b", false},
		"checking":  {map[string]time.Time{"specs/001-a/checklists/ux.md": at(1)}, "specs/001-a", false},
	} {
		if folder, tasks := Edited("/p", "/real", c.edits); folder != c.folder || tasks != c.tasks {
			t.Errorf("%s = %q %v", name, folder, tasks)
		}
	}
}

func TestReadLeavesOutUntouchedTemplates(t *testing.T) {
	dir := t.TempDir()
	if f := Read(dir, "specs/004-csv-export"); f != nil {
		t.Fatalf("nothing there = %+v", f)
	}
	put(t, dir, ".specify/templates/spec-template.md", "# Feature Specification: [FEATURE NAME]\n")
	put(t, dir, "specs/004-csv-export/spec.md", "# Feature Specification: [FEATURE NAME]\n\n")
	put(t, dir, "specs/004-csv-export/checklists/ux.md", "- [x] not a task\n")
	if f := Read(dir, "specs/004-csv-export"); f == nil || f.Name != "csv export" || f.Tasks != nil || !reflect.DeepEqual(f.Files, []string{"checklists/ux.md"}) {
		t.Fatalf("templates = %+v", f)
	}
	put(t, dir, "specs/004-csv-export/spec.md", "# Feature Specification: CSV export\n")
	put(t, dir, "specs/004-csv-export/tasks.md", "# Tasks\n- [x] T001 a\n- [X] T002 [P] b\n  - [ ] T003 c\n- [ ]no\n- [link](x)\n")
	put(t, dir, "specs/004-csv-export/data-model.md", "x\n")
	f := Read(dir, "specs/004-csv-export")
	if f == nil || f.Name != "CSV export" || *f.Tasks != (Tasks{Done: 2, Total: 3}) || !reflect.DeepEqual(f.Files, []string{"spec.md", "tasks.md", "checklists/ux.md", "data-model.md"}) {
		t.Fatalf("written = %+v", f)
	}
}

func TestReadStaysInTheFeaturesOwnFolder(t *testing.T) {
	const folder = "specs/004-csv-export"
	dir := t.TempDir()
	for i := range maxFiles + 5 {
		put(t, dir, fmt.Sprintf("%s/contracts/%02d.md", folder, i), "x\n")
	}
	put(t, dir, folder+"/.drafts/old.md", "x\n")
	put(t, dir, folder+"/spec.md", "# CSV export\n")
	put(t, dir, folder+"/tasks.md", "- [ ] T001 a\n")
	f := Read(dir, folder)
	if f == nil || f.Name != "CSV export" || f.Tasks == nil || len(f.Files) != maxFiles+2 || f.Files[1] != "tasks.md" || f.Files[2] != "contracts/00.md" {
		t.Fatalf("many files = %+v", f)
	}
	for _, link := range []string{folder, "specs"} {
		to := t.TempDir()
		must(t, os.MkdirAll(filepath.Dir(filepath.Join(to, link)), 0o750))
		must(t, os.CopyFS(filepath.Join(to, "elsewhere"), os.DirFS(filepath.Join(dir, link))))
		must(t, os.Symlink(map[string]string{folder: "../elsewhere", "specs": "elsewhere"}[link], filepath.Join(to, link)))
		if f := Read(to, folder); f != nil {
			t.Errorf("%s as a link = %+v", link, f)
		}
	}
	put(t, dir, "real.md", "- [ ] T001 a\n")
	must(t, os.Remove(filepath.Join(dir, folder, "tasks.md")))
	must(t, os.Symlink("../../real.md", filepath.Join(dir, folder, "tasks.md")))
	put(t, dir, folder+"/plan.md", strings.Repeat("x", maxDocument+1))
	if f := Read(dir, folder); f == nil || f.Tasks != nil || f.Files[1] != "contracts/00.md" {
		t.Errorf("a linked and a large document = %+v", f)
	}
}
