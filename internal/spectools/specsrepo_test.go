package spectools

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// specsFixture copies testdata/name into a Project folder ledger-app of a
// specs repo team-specs and returns that folder and its Specs.
func specsFixture(t *testing.T, name string) (string, *Specs) {
	t.Helper()
	repo := filepath.Join(fixture(t, ""), "team-specs")
	dir := filepath.Join(repo, "ledger-app")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if name != "" {
		if err := os.CopyFS(dir, os.DirFS(filepath.Join("testdata", name))); err != nil {
			t.Fatal(err)
		}
	}
	return dir, &Specs{Repo: repo, Dir: dir, StoreID: StoreID("team-specs", "ledger-app"), Label: "team-specs/ledger-app"}
}

// Spec Kit in a specs repo is read there only: the Project's own folder,
// even with a Spec Kit of its own, does not count.
func TestDetectInSpecsRepoSpecKit(t *testing.T) {
	code := fixture(t, "speckit-clarify")
	_, specs := specsFixture(t, "speckit-implement")
	st := DetectIn(code, specs, found("specify"))
	sk := st.Find(SpecKit)
	if !sk.Configured || sk.Specs != "team-specs/ledger-app" || st.Tool != SpecKit {
		t.Fatalf("speckit = %+v tool %q", sk, st.Tool)
	}
	f := Progress(code, st, SpecKit, Thread{}, "")
	if f == nil || f.ID != "002-report" || f.Dir != "specs/002-report" || f.Specs != "team-specs/ledger-app" {
		t.Fatalf("feature = %+v", f)
	}
	if got := st.ToolDir(SpecKit, code); got != specs.Dir {
		t.Fatalf("ToolDir = %q", got)
	}
	if got := st.ToolDir(OpenSpec, code); got != code {
		t.Fatalf("OpenSpec ToolDir = %q", got)
	}

	// Not set up there yet: the preview names the folder each path goes to.
	_, empty := specsFixture(t, "")
	st = DetectIn(code, empty, found("specify", "openspec"))
	st.Offer(false)
	setup := st.Find(SpecKit).Setup
	if setup == nil || setup.Mode != ModeInit || !slices.Equal(setup.Adds, []string{".specify/ in team-specs/ledger-app/", ".github/skills/ (9 skills) in team-specs/ledger-app/"}) {
		t.Fatalf("setup = %+v", setup)
	}
	os := st.Find(OpenSpec)
	if os.Setup == nil || os.Setup.Store != "team-specs-ledger-app" || os.Specs != "team-specs/ledger-app" || !strings.Contains(strings.Join(os.Setup.Adds, " "), "store: team-specs-ledger-app") {
		t.Fatalf("openspec setup = %+v", os)
	}
}

// feature.json may name the feature by its absolute path below the specs
// repo folder, and by nothing outside it.
func TestSpecKitFeatureAbsoluteOnlyInSpecsRepo(t *testing.T) {
	dir, specs := specsFixture(t, "speckit-implement")
	write(t, dir, "specs/003-other/spec.md", "# Other\n")
	write(t, dir, "specs/004-csv-export/spec.md", "# CSV\n")
	feature := func(value string) string {
		write(t, dir, ".specify/feature.json", `{"feature_directory": "`+value+`"}`)
		return Progress(dir, DetectIn(fixture(t, ""), specs, found("specify")), SpecKit, Thread{}, "").ID
	}
	newest := feature("")
	for _, tc := range []struct{ value, want string }{
		{filepath.Join(dir, "specs", "004-csv-export"), "004-csv-export"},
		{"specs/003-other", "003-other"},
		{filepath.Join(dir, "specs", "..", "..", "elsewhere"), newest},
		{"/elsewhere/specs/004-csv-export", newest},
		{"specs/../../x", newest},
	} {
		if got := feature(tc.value); got != tc.want {
			t.Errorf("feature_directory %q = %q, want %q", tc.value, got, tc.want)
		}
	}
	// Without a specs repo, an absolute path counts as before: not at all.
	write(t, dir, ".specify/feature.json", `{"feature_directory": "`+filepath.Join(dir, "specs", "004-csv-export")+`"}`)
	if got := Progress(dir, Detect(dir, found("specify")), SpecKit, Thread{}, "").ID; got != newest {
		t.Fatalf("in-repo absolute = %q, want %q", got, newest)
	}
}

// A link in the specs repo folder is neither a folder nor a file.
func TestSpecsRepoLinksAreNotRead(t *testing.T) {
	dir, specs := specsFixture(t, "")
	outside := fixture(t, "speckit-implement")
	if err := os.Symlink(filepath.Join(outside, ".specify"), filepath.Join(dir, ".specify")); err != nil {
		t.Fatal(err)
	}
	if st := DetectIn(fixture(t, ""), specs, found("specify")); st.Find(SpecKit).Configured {
		t.Fatal("a linked .specify counted")
	}
	// The Project's folder swapped for a link, to a folder in the repo or
	// outside it, is not read either.
	for _, target := range []string{filepath.Join(specs.Repo, "other"), outside} {
		if err := os.RemoveAll(dir); err != nil {
			t.Fatal(err)
		}
		if err := os.CopyFS(filepath.Join(specs.Repo, "other"), os.DirFS(outside)); err != nil && !errors.Is(err, fs.ErrExist) {
			t.Fatal(err)
		}
		if err := os.Symlink(target, dir); err != nil {
			t.Fatal(err)
		}
		st := DetectIn(fixture(t, ""), specs, found("specify"))
		if st.Find(SpecKit).Configured {
			t.Fatalf("a Project folder linked to %s counted", target)
		}
		if f := Progress(fixture(t, ""), Status{specs: specs, inSpecs: map[string]bool{SpecKit: true}, Tools: []Tool{{Tool: SpecKit, Configured: true}}}, SpecKit, Thread{}, ""); f != nil && len(f.Steps) > 0 && len(f.Steps[0].Files) > 0 {
			t.Fatalf("progress read through a link to %s", target)
		}
	}
}

// OpenSpec's changes are read in the specs repo folder only when the
// Project's config points at its store.
func TestDetectInSpecsRepoOpenSpecStore(t *testing.T) {
	code := fixture(t, "")
	src := filepath.Join("testdata", "openspec")
	if err := os.CopyFS(filepath.Join(code, ".agents"), os.DirFS(filepath.Join(src, ".agents"))); err != nil {
		t.Fatal(err)
	}
	write(t, code, "openspec/config.yaml", "store: team-specs-ledger-app\n")
	dir, specs := specsFixture(t, "")
	if err := os.CopyFS(filepath.Join(dir, "openspec"), os.DirFS(filepath.Join(src, "openspec"))); err != nil {
		t.Fatal(err)
	}
	st := DetectIn(code, specs, found("openspec"))
	os := st.Find(OpenSpec)
	if !os.Configured || os.Problem != "" || os.Specs != "team-specs/ledger-app" {
		t.Fatalf("openspec = %+v", os)
	}
	f := Progress(code, st, OpenSpec, Thread{}, "")
	if f == nil || f.ID != "add-export" || f.Specs != "team-specs/ledger-app" {
		t.Fatalf("feature = %+v", f)
	}
	// Another store, or no specs repo, is still read as elsewhere.
	write(t, code, "openspec/config.yaml", "store:\n  id: other-store\n")
	problem := func(specs *Specs) string {
		st := DetectIn(code, specs, found("openspec"))
		return st.Find(OpenSpec).Problem
	}
	if p := problem(specs); p != ProblemStoreElsewhere {
		t.Fatalf("other store problem = %q", p)
	}
	write(t, code, "openspec/config.yaml", "store:\n  id: team-specs-ledger-app\n  checkout: dedicated\n")
	if p := problem(specs); p != "" {
		t.Fatalf("store by id problem = %q", p)
	}
	if p := problem(nil); p != ProblemStoreElsewhere {
		t.Fatalf("no specs repo problem = %q", p)
	}
}

// Org files for Spec Kit preview against the specs repo folder; an
// OpenSpec store gets none.
func TestPreviewOrgFilesInSpecsRepo(t *testing.T) {
	code := fixture(t, "")
	_, specs := specsFixture(t, "")
	st := DetectIn(code, specs, found("specify", "openspec"))
	st.Offer(false)
	st.PreviewOrgFiles(code, map[string]string{OrgConstitution: "https://example.com/c.md", OrgOpenSpecConfig: "https://example.com/o.yaml"})
	if files := st.Find(SpecKit).Setup.OrgFiles; len(files) != 1 || files[0].State != OrgAdd {
		t.Fatalf("speckit org files = %+v", files)
	}
	if files := st.Find(OpenSpec).Setup.OrgFiles; len(files) != 0 {
		t.Fatalf("store org files = %+v", files)
	}
}

func TestStoreID(t *testing.T) {
	for _, tc := range []struct{ repo, folder, want string }{
		{"team-specs", "ledger-app", "team-specs-ledger-app"},
		{"Team_Specs", "Ledger App!", "team-specs-ledger-app"},
		{"--", "__", ""},
		{strings.Repeat("a", 60), "bbbbbbbbbb", strings.Repeat("a", 60) + "-bbb"},
	} {
		if got := StoreID(tc.repo, tc.folder); got != tc.want || got != "" && !storeID.MatchString(got) {
			t.Errorf("StoreID(%q, %q) = %q, want %q", tc.repo, tc.folder, got, tc.want)
		}
	}
}

// UAM's own specify runs name the Spec Kit folder; init runs in it and
// needs no name. The store setup and its pointer are the only OpenSpec
// commands and file a specs repo adds.
func TestSpecsRepoCommands(t *testing.T) {
	dir := fixture(t, "")
	var env, argv []string
	run := func(_ context.Context, _ string, e, a []string) (int, string, error) {
		env, argv = e, a
		return 0, "", nil
	}
	has := func(kv string) bool { return slices.Contains(env, kv) }
	if _, err := RunSetup(context.Background(), dir, SpecKit, ModeAddCopilot, run); err != nil || !has("SPECIFY_INIT_DIR="+dir) {
		t.Fatalf("add_copilot env = %q, %v", env, err)
	}
	if _, err := RunSetup(context.Background(), dir, SpecKit, ModeInit, run); err != nil || slices.ContainsFunc(env, func(kv string) bool { return strings.HasPrefix(kv, "SPECIFY_INIT_DIR=") }) {
		t.Fatalf("init env = %q, %v", env, err)
	}
	if _, err := RemoveExtension(context.Background(), dir, "git", run); err != nil || !has("SPECIFY_INIT_DIR="+dir) {
		t.Fatalf("remove env = %q, %v", env, err)
	}
	if got := SpecKitEnv([]string{"SPECIFY_INIT_DIR=/old", "A=1"}, dir); !slices.Equal(got, []string{"A=1", "SPECIFY_INIT_DIR=" + dir}) {
		t.Fatalf("SpecKitEnv = %q", got)
	}

	if _, err := RunStoreSetup(context.Background(), dir, "team-specs-ledger-app", run); err != nil || strings.Join(argv, " ") != "openspec store setup team-specs-ledger-app --path "+dir+" --no-init-git" || !has("OPENSPEC_TELEMETRY=0") {
		t.Fatalf("store setup = %q env %q, %v", argv, env, err)
	}
	if _, err := RunStoreSetup(context.Background(), dir, "Bad Id", run); err == nil {
		t.Fatal("a bad store id ran")
	}
	if _, oerr := WriteStorePointer(dir, "team-specs-ledger-app"); oerr != nil {
		t.Fatal(oerr)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "openspec", "config.yaml")); err != nil || string(b) != "store: team-specs-ledger-app\n" {
		t.Fatalf("pointer = %q, %v", b, err)
	}
	if _, oerr := WriteStorePointer(dir, "team-specs-ledger-app"); oerr == nil || !strings.Contains(oerr.Message, "already exists") {
		t.Fatalf("second pointer = %+v", oerr)
	}
	if _, oerr := WriteStorePointer(dir, "../x"); oerr == nil {
		t.Fatal("a bad store id was written")
	}
}
