package spectools

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// fixture copies testdata/name to a new folder and returns it. HOME points
// at an empty folder, so the user's own skills stay out.
func fixture(t *testing.T, name string) string {
	t.Helper()
	t.Setenv("HOME", t.TempDir())
	dir := t.TempDir()
	if name != "" {
		if err := os.CopyFS(dir, os.DirFS(filepath.Join("testdata", name))); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func write(t *testing.T, dir, name, text string) {
	t.Helper()
	p := filepath.Join(dir, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

func touch(t *testing.T, dir, name string, at time.Time) {
	t.Helper()
	if err := os.Chtimes(filepath.Join(dir, filepath.FromSlash(name)), at, at); err != nil {
		t.Fatal(err)
	}
}

// found looks up the names given, as exec.LookPath would on a PATH that
// holds them.
func found(names ...string) LookPathFunc {
	return func(name string) (string, error) {
		for _, n := range names {
			if n == name {
				return "/usr/local/bin/" + name, nil
			}
		}
		return "", errors.New("not found")
	}
}

func TestDetect(t *testing.T) {
	type want struct {
		configured, skills bool
		problem, setup     string // setup: "" none, else mode/kind
		cli                string
	}
	setup := func(tl Tool) string {
		if tl.Setup == nil {
			return ""
		}
		return tl.Setup.Mode + "/" + tl.Setup.Kind
	}
	cases := []struct {
		name     string
		fixture  string
		prepare  func(t *testing.T, dir string)
		look     LookPathFunc
		tool     string
		speckit  want
		openspec want
	}{
		{name: "Spec Kit with Copilot skills", fixture: "speckit-clarify", tool: SpecKit,
			speckit: want{configured: true, skills: true}},
		{name: "Spec Kit with Copilot agents and its CLI", fixture: "speckit-implement", look: found("specify"), tool: SpecKit,
			speckit:  want{configured: true, skills: true, cli: "/usr/local/bin/specify"},
			openspec: want{}},
		{name: "Spec Kit for another agent", fixture: "", look: found("specify"), tool: SpecKit,
			prepare: func(t *testing.T, dir string) {
				specKit1(t, dir)
				write(t, dir, ".specify/memory/constitution.md", "# C\n")
			},
			speckit: want{configured: true, problem: ProblemNotForCopilot, setup: "add_copilot/existing", cli: "/usr/local/bin/specify"}},
		{name: "Spec Kit for another agent without its CLI", fixture: "", tool: SpecKit,
			prepare: func(t *testing.T, dir string) {
				specKit1(t, dir)
				write(t, dir, ".specify/memory/constitution.md", "# C\n")
			},
			speckit: want{configured: true, problem: ProblemNotForCopilot}},
		{name: "OpenSpec ready", fixture: "openspec", look: found("openspec"), tool: OpenSpec,
			openspec: want{configured: true, skills: true, cli: "/usr/local/bin/openspec"}},
		{name: "OpenSpec without its CLI", fixture: "openspec", tool: OpenSpec,
			openspec: want{configured: true, skills: true, problem: ProblemCLIMissing}},
		{name: "OpenSpec store elsewhere", fixture: "openspec-schema", look: found("openspec"), tool: OpenSpec,
			openspec: want{configured: true, skills: true, problem: ProblemStoreElsewhere, cli: "/usr/local/bin/openspec"}},
		{name: "OpenSpec without skills", fixture: "", look: found("openspec"), tool: OpenSpec,
			prepare:  func(t *testing.T, dir string) { write(t, dir, "openspec/specs/reports/spec.md", "# R\n") },
			openspec: want{configured: true, problem: ProblemNotForCopilot, cli: "/usr/local/bin/openspec"}},
		{name: "OpenSpec skills in the home folder", fixture: "", look: found("openspec"), tool: OpenSpec,
			prepare: func(t *testing.T, dir string) {
				write(t, dir, "openspec/changes/a/proposal.md", "# P\n")
				write(t, os.Getenv("HOME"), ".agents/skills/openspec-propose/SKILL.md", "---\n")
			},
			openspec: want{configured: true, skills: true, cli: "/usr/local/bin/openspec"}},
		{name: "new folder with both CLIs", fixture: "", look: found("specify", "openspec"),
			prepare: func(t *testing.T, dir string) {
				write(t, dir, "README.md", "# New\n")
				write(t, dir, "LICENSE", "MIT\n")
				write(t, dir, ".gitignore", "bin/\n")
			},
			speckit:  want{setup: "init/new", cli: "/usr/local/bin/specify"},
			openspec: want{setup: "init/new", cli: "/usr/local/bin/openspec"}},
		{name: "existing code with Spec Kit's CLI", fixture: "", look: found("specify"),
			prepare: func(t *testing.T, dir string) { write(t, dir, "main.go", "package main\n") },
			speckit: want{setup: "init/existing", cli: "/usr/local/bin/specify"}},
		{name: "nothing", fixture: ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := fixture(t, tc.fixture)
			if tc.prepare != nil {
				tc.prepare(t, dir)
			}
			st := Detect(dir, tc.look)
			if st.Tool != tc.tool {
				t.Errorf("tool = %q, want %q", st.Tool, tc.tool)
			}
			for _, w := range []struct {
				tool string
				want want
			}{{SpecKit, tc.speckit}, {OpenSpec, tc.openspec}} {
				tl := st.Find(w.tool)
				got := want{configured: tl.Configured, skills: tl.CopilotSkills, problem: tl.Problem, setup: setup(*tl), cli: tl.CLI.Path}
				if got != w.want {
					t.Errorf("%s = %+v, want %+v", w.tool, got, w.want)
				}
				if tl.CLI.Found != (tl.CLI.Path != "") {
					t.Errorf("%s cli = %+v", w.tool, tl.CLI)
				}
			}
		})
	}
}

func TestDetectSetupPreview(t *testing.T) {
	st := Detect(fixture(t, ""), found("specify", "openspec"))
	sk, os := st.Find(SpecKit).Setup, st.Find(OpenSpec).Setup
	if sk.Command != SpecKitInit || sk.FirstStep != "constitution" || !reflect.DeepEqual(sk.Adds, []string{".specify/", ".github/skills/ (9 skills)"}) {
		t.Errorf("Spec Kit setup = %+v", sk)
	}
	if os.Command != OpenSpecInit || os.FirstStep != "explore" || os.Kind != "new" {
		t.Errorf("OpenSpec setup = %+v", os)
	}
	if st.Find("other") != nil {
		t.Error("found a tool that does not exist")
	}
}

func TestOffer(t *testing.T) {
	cases := []struct {
		name      string
		dismissed bool
		prepare   func(t *testing.T, dir string)
		canSetup  bool
		setup     string
	}{
		{name: "offered", canSetup: true, setup: "init"},
		{name: "dismissed", dismissed: true},
		{name: "configured, add Copilot stays", dismissed: true, setup: "add_copilot",
			prepare: func(t *testing.T, dir string) {
				specKit1(t, dir)
				write(t, dir, ".specify/memory/constitution.md", "# C\n")
			}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := fixture(t, "")
			if tc.prepare != nil {
				tc.prepare(t, dir)
			}
			st := Detect(dir, found("specify"))
			st.Offer(tc.dismissed)
			sk := st.Find(SpecKit)
			mode := ""
			if sk.Setup != nil {
				mode = sk.Setup.Mode
			}
			if sk.CanSetup != tc.canSetup || mode != tc.setup {
				t.Errorf("can_setup = %v, setup = %q", sk.CanSetup, mode)
			}
			if os := st.Find(OpenSpec); os.CanSetup || os.Setup != nil {
				t.Errorf("OpenSpec without its CLI = %+v", os)
			}
		})
	}
}

// With both tools configured the one modified last wins.
func TestDetectBothNewestWins(t *testing.T) {
	dir := fixture(t, "openspec")
	if err := os.CopyFS(dir, os.DirFS("testdata/speckit-clarify")); err != nil {
		t.Fatal(err)
	}
	old, recent := time.Now().Add(-48*time.Hour), time.Now().Add(-time.Hour)
	set := func(names []string, at time.Time) {
		for _, n := range names {
			touch(t, dir, n, at)
		}
	}
	specs := []string{"specs/004-csv-export/spec.md", "specs/004-csv-export", "specs/001-login/spec.md", "specs/001-login"}
	change := []string{"openspec/changes/add-export/proposal.md", "openspec/changes/add-export/tasks.md", "openspec/changes/add-export/.openspec.yaml", "openspec/changes/add-export/specs", "openspec/changes/add-export"}
	set(specs, old)
	set(change, recent)
	if got := Detect(dir, nil).Tool; got != OpenSpec {
		t.Errorf("tool = %q, want openspec", got)
	}
	set(change, old.Add(-time.Hour))
	if got := Detect(dir, nil).Tool; got != SpecKit {
		t.Errorf("tool = %q, want speckit", got)
	}
}

// A tool left out of DetectEnabled is not read: it is not listed and is
// never the Thread's tool, though its files are the newest.
func TestDetectEnabled(t *testing.T) {
	dir := fixture(t, "openspec")
	if err := os.CopyFS(dir, os.DirFS("testdata/speckit-clarify")); err != nil {
		t.Fatal(err)
	}
	// OpenSpec's change is the newest.
	for _, n := range []string{"specs/004-csv-export/spec.md", "specs/004-csv-export", "specs/001-login/spec.md", "specs/001-login"} {
		touch(t, dir, n, time.Now().Add(-48*time.Hour))
	}
	for _, n := range []string{"openspec/changes/add-export/proposal.md", "openspec/changes/add-export/tasks.md", "openspec/changes/add-export/.openspec.yaml", "openspec/changes/add-export/specs", "openspec/changes/add-export"} {
		touch(t, dir, n, time.Now().Add(-time.Hour))
	}
	look := found("specify", "openspec")
	names := func(st Status) string {
		var out []string
		for _, tool := range st.Tools {
			out = append(out, tool.Tool)
		}
		return strings.Join(out, ",")
	}
	only := func(tools ...string) func(string) bool {
		return func(tool string) bool { return slices.Contains(tools, tool) }
	}
	for _, tc := range []struct {
		name        string
		enabled     func(string) bool
		tool, tools string
	}{
		{"nil reads both", nil, OpenSpec, "speckit,openspec"},
		{"both", only(SpecKit, OpenSpec), OpenSpec, "speckit,openspec"},
		{"Spec Kit only", only(SpecKit), SpecKit, "speckit"},
		{"OpenSpec only", only(OpenSpec), OpenSpec, "openspec"},
		{"neither", only(), "", ""},
	} {
		st := DetectEnabled(dir, nil, look, tc.enabled)
		if st.Tool != tc.tool || names(st) != tc.tools || st.Tools == nil {
			t.Errorf("%s: tool %q, tools %q (nil %v)", tc.name, st.Tool, names(st), st.Tools == nil)
		}
		for _, tool := range []string{SpecKit, OpenSpec} {
			listed := strings.Contains(tc.tools, tool)
			if got := Progress(dir, st, tool, Thread{}, "") != nil; got != listed {
				t.Errorf("%s: progress of %s = %v", tc.name, tool, got)
			}
		}
	}
	if got, want := DetectIn(dir, nil, look), Detect(dir, look); names(got) != "speckit,openspec" || got.Tool != want.Tool {
		t.Errorf("DetectIn = %q, %q", names(got), got.Tool)
	}
}

func TestIsSkill(t *testing.T) {
	for _, tc := range []struct {
		skill             string
		specKit, openSpec bool
		want              bool
	}{
		{"speckit-plan", true, false, true},
		{"speckit-plan", false, true, false},
		{"speckit-git-commit", true, false, true},
		{"openspec-apply-change", false, true, true},
		{"openspec-apply-change", true, false, false},
		{"openspec", true, true, true},
		{"openspec", false, false, false},
		{"tdd", true, true, false},
	} {
		if got := IsSkill(tc.skill, tc.specKit, tc.openSpec); got != tc.want {
			t.Errorf("IsSkill(%q, %v, %v) = %v", tc.skill, tc.specKit, tc.openSpec, got)
		}
	}
}

func stepStates(f *Feature) string {
	var b strings.Builder
	for _, s := range f.Steps {
		b.WriteString(s.ID + ":" + s.State + " ")
	}
	return strings.TrimSpace(b.String())
}

func TestSpecKitProgress(t *testing.T) {
	filled := func(t *testing.T, dir string) {
		specKit1(t, dir)
		write(t, dir, constitutionFile, "# Ledger Constitution\n\n### I. Library-First\n")
	}
	cases := []struct {
		name    string
		fixture string
		prepare func(t *testing.T, dir string)
		thread  Thread
		skill   string
		states  string
		next    Next
		check   func(t *testing.T, f *Feature)
	}{
		{name: "clarify with open questions", fixture: "speckit-clarify",
			states: "constitution:done specify:done clarify:current plan:pending tasks:pending analyze:pending implement:pending converge:pending",
			next:   Next{Step: "clarify", Command: "/speckit-clarify", Label: "Run Clarify", SkipTo: "plan"},
			check: func(t *testing.T, f *Feature) {
				if f.ID != "004-csv-export" || f.Dir != "specs/004-csv-export" || f.Complete || f.Running {
					t.Errorf("feature = %+v", f)
				}
				c := f.Steps[2]
				if !reflect.DeepEqual(c.Open, []string{"Which date format, ISO 8601 or the user's locale?", "maximum rows per file not specified"}) || c.Summary != "2 open in spec.md" || !c.Optional {
					t.Errorf("clarify = %+v", c)
				}
				if s := f.Steps[1]; s.Summary != "2 user stories · 4 requirements" || !reflect.DeepEqual(s.Files, []string{"specs/004-csv-export/spec.md"}) {
					t.Errorf("specify = %+v", s)
				}
				if !reflect.DeepEqual(f.Blockers, []Blocker{{Kind: "clarifications", Count: 2}}) {
					t.Errorf("blockers = %+v", f.Blockers)
				}
				if f.Tasks != nil {
					t.Errorf("tasks = %+v", f.Tasks)
				}
			}},
		{name: "clarify skipped", fixture: "speckit-clarify", thread: Thread{Skipped: []string{"clarify"}},
			states: "constitution:done specify:done clarify:skipped plan:current tasks:pending analyze:pending implement:pending converge:pending",
			next:   Next{Step: "plan", Command: "/speckit-plan", Label: "Run Plan"}},
		{name: "a required step cannot be skipped", fixture: "speckit-clarify", thread: Thread{Skipped: []string{"plan"}},
			prepare: func(t *testing.T, dir string) {
				write(t, dir, "specs/004-csv-export/spec.md", "# S\n\n## Clarifications\n")
			},
			states: "constitution:done specify:done clarify:done plan:current tasks:pending analyze:pending implement:pending converge:pending",
			next:   Next{Step: "plan", Command: "/speckit-plan", Label: "Run Plan"}},
		{name: "clarify ran with nothing open", fixture: "speckit-clarify", thread: Thread{Ran: []string{"clarify"}},
			prepare: func(t *testing.T, dir string) { write(t, dir, "specs/004-csv-export/spec.md", "# S\n") },
			states:  "constitution:done specify:done clarify:done plan:current tasks:pending analyze:pending implement:pending converge:pending",
			next:    Next{Step: "plan", Command: "/speckit-plan", Label: "Run Plan"}},
		{name: "constitution still the template", fixture: "speckit-implement",
			states: "constitution:current specify:done clarify:done plan:done tasks:done analyze:pending implement:pending converge:pending",
			next:   Next{Step: "constitution", Command: "/speckit-constitution", Label: "Run Constitution"},
			check: func(t *testing.T, f *Feature) {
				if s := f.Steps[0]; !strings.HasSuffix(s.Summary, "placeholders left") || s.Files[0] != constitutionFile {
					t.Errorf("constitution = %+v", s)
				}
				// "- [~] T007" is no Spec Kit task.
				want := &Tasks{Done: 6, Total: 9, Groups: []TaskGroup{
					{Title: "Setup (Shared Infrastructure)", Done: 3, Total: 3},
					{Title: "US1 Export a month", Done: 1, Total: 2},
					{Title: "US2 Email the report", Done: 0, Total: 1},
					{Title: "Polish & Cross-Cutting Concerns", Done: 1, Total: 1},
					{Title: "Convergence", Done: 1, Total: 2},
				}}
				if !reflect.DeepEqual(f.Tasks, want) {
					t.Errorf("tasks = %+v", f.Tasks)
				}
				if s := f.Steps[6]; s.Summary != "5 of 7 tasks" {
					t.Errorf("implement = %+v", s)
				}
				if s := f.Steps[7]; s.Summary != "1 of 2 convergence tasks" {
					t.Errorf("converge = %+v", s)
				}
			}},
		{name: "analyze next", fixture: "speckit-implement", prepare: filled,
			states: "constitution:done specify:done clarify:done plan:done tasks:done analyze:current implement:pending converge:pending",
			next:   Next{Step: "analyze", Command: "/speckit-analyze", Label: "Run Analyze", SkipTo: "implement"}},
		{name: "implement running", fixture: "speckit-implement", prepare: filled, thread: Thread{Ran: []string{"analyze"}}, skill: "speckit-implement",
			states: "constitution:done specify:done clarify:done plan:done tasks:done analyze:done implement:running converge:pending",
			next:   Next{Step: "implement", Command: "/speckit-implement", Label: "Run Implement"},
			check: func(t *testing.T, f *Feature) {
				if !f.Running || f.Current != "implement" {
					t.Errorf("feature = %+v", f)
				}
			}},
		{name: "another skill marks the current step running", fixture: "speckit-implement", prepare: filled, thread: Thread{Skipped: []string{"analyze"}}, skill: "speckit-checklist",
			states: "constitution:done specify:done clarify:done plan:done tasks:done analyze:skipped implement:running converge:pending",
			next:   Next{Step: "implement", Command: "/speckit-implement", Label: "Run Implement"}},
		{name: "an extension's skill marks no step running", fixture: "speckit-implement", prepare: filled, thread: Thread{Skipped: []string{"analyze"}}, skill: "speckit-git-commit",
			states: "constitution:done specify:done clarify:done plan:done tasks:done analyze:skipped implement:current converge:pending",
			next:   Next{Step: "implement", Command: "/speckit-implement", Label: "Run Implement"}},
		{name: "another tool's skill is not running", fixture: "speckit-implement", prepare: filled, thread: Thread{Skipped: []string{"analyze"}}, skill: "openspec-apply-change",
			states: "constitution:done specify:done clarify:done plan:done tasks:done analyze:skipped implement:current converge:pending",
			next:   Next{Step: "implement", Command: "/speckit-implement", Label: "Run Implement"}},
		// Converge appended a task: Implement does it.
		{name: "implemented, analyze passed by", fixture: "speckit-implement", thread: Thread{},
			prepare: func(t *testing.T, dir string) {
				filled(t, dir)
				write(t, dir, "specs/002-report/tasks.md", "## Phase 1: Setup\n\n- [x] T001 Setup\n\n## Phase 2: Convergence\n\n- [ ] T002 Fix\n")
			},
			states: "constitution:done specify:done clarify:done plan:done tasks:done analyze:skipped implement:done converge:current",
			next:   Next{Step: "implement", Command: "/speckit-implement", Label: "Run Implement"},
			check: func(t *testing.T, f *Feature) {
				if c := f.Convergence; c == nil || c.Done != 0 || c.Total != 1 {
					t.Errorf("convergence = %+v", f.Convergence)
				}
			}},
		// Its tasks ticked, Converge runs again; a run before they were all
		// ticked does not end the feature.
		{name: "convergence tasks ticked", fixture: "speckit-implement", thread: Thread{Ran: []string{"converge"}},
			prepare: func(t *testing.T, dir string) {
				filled(t, dir)
				write(t, dir, "specs/002-report/tasks.md", "## Phase 1: Setup\n\n- [x] T001 Setup\n\n## Phase 2: Convergence\n\n- [x] T002 Fix\n")
			},
			states: "constitution:done specify:done clarify:done plan:done tasks:done analyze:skipped implement:done converge:current",
			next:   Next{Step: "converge", Command: "/speckit-converge", Label: "Run Converge"}},
		{name: "clean converge pass", fixture: "speckit-implement", thread: Thread{Converged: true},
			prepare: func(t *testing.T, dir string) {
				filled(t, dir)
				write(t, dir, "specs/002-report/tasks.md", "## Phase 1: Setup\n\n- [x] T001 Setup\n\n## Phase 2: Convergence\n\n- [x] T002 Fix\n")
			},
			states: "constitution:done specify:done clarify:done plan:done tasks:done analyze:skipped implement:done converge:done",
			check: func(t *testing.T, f *Feature) {
				if !f.Complete || f.Next != nil {
					t.Errorf("feature = %+v", f)
				}
			}},
		{name: "converged", fixture: "speckit-implement", thread: Thread{Converged: true},
			prepare: func(t *testing.T, dir string) {
				filled(t, dir)
				write(t, dir, "specs/002-report/tasks.md", "## Phase 1: Setup\n\n- [x] T001 Setup\n")
			},
			states: "constitution:done specify:done clarify:done plan:done tasks:done analyze:skipped implement:done converge:done",
			check: func(t *testing.T, f *Feature) {
				if !f.Complete || f.Next != nil || f.Current != "" {
					t.Errorf("feature = %+v", f)
				}
			}},
		{name: "no feature yet", fixture: "", prepare: filled,
			states: "constitution:done specify:current clarify:pending plan:pending tasks:pending analyze:pending implement:pending converge:pending",
			next:   Next{Step: "specify", Command: "/speckit-specify", Label: "Run Specify"},
			check: func(t *testing.T, f *Feature) {
				if f.ID != "" || f.Dir != "" {
					t.Errorf("feature = %+v", f)
				}
			}},
		{name: "feature.json outside specs falls back to the newest", fixture: "speckit-clarify",
			prepare: func(t *testing.T, dir string) {
				write(t, dir, ".specify/feature.json", `{"feature_directory":"../elsewhere"}`)
				touch(t, dir, "specs/004-csv-export/spec.md", time.Now().Add(-time.Hour))
				touch(t, dir, "specs/004-csv-export", time.Now().Add(-time.Hour))
			},
			states: "constitution:done specify:done clarify:current plan:pending tasks:pending analyze:pending implement:pending converge:pending",
			next:   Next{Step: "clarify", Command: "/speckit-clarify", Label: "Run Clarify", SkipTo: "plan"},
			check: func(t *testing.T, f *Feature) {
				if f.ID != "001-login" {
					t.Errorf("feature = %q", f.ID)
				}
			}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := fixture(t, tc.fixture)
			if tc.prepare != nil {
				tc.prepare(t, dir)
			}
			f := Progress(dir, Detect(dir, nil), SpecKit, tc.thread, tc.skill)
			if f == nil {
				t.Fatal("no progress")
			}
			if got := stepStates(f); got != tc.states {
				t.Errorf("states = %s\nwant     %s", got, tc.states)
			}
			var next Next
			if f.Next != nil {
				next = *f.Next
			}
			if next != tc.next {
				t.Errorf("next = %+v, want %+v", next, tc.next)
			}
			if tc.check != nil {
				tc.check(t, f)
			}
		})
	}
}

func TestOpenSpecProgress(t *testing.T) {
	cases := []struct {
		name    string
		fixture string
		prepare func(t *testing.T, dir string)
		thread  Thread
		skill   string
		states  string
		next    Next
		check   func(t *testing.T, f *Feature)
	}{
		{name: "apply next", fixture: "openspec",
			states: "proposal:done specs:done design:skipped tasks:done apply:current archive:pending",
			next:   Next{Step: "apply", Command: "/openspec-apply-change add-export", Label: "Run Apply"},
			check: func(t *testing.T, f *Feature) {
				if f.ID != "add-export" || f.Dir != "openspec/changes/add-export" || f.Archived {
					t.Errorf("feature = %+v", f)
				}
				want := &Tasks{Done: 3, Total: 6, Groups: []TaskGroup{{Title: "Export", Done: 3, Total: 5}, {Title: "Docs", Done: 0, Total: 1}}}
				if !reflect.DeepEqual(f.Tasks, want) {
					t.Errorf("tasks = %+v", f.Tasks)
				}
				deltas := []Delta{{Capability: "identity/user-auth", Removed: 1, Renamed: 1}, {Capability: "reports", Added: 1, Modified: 1}}
				if !reflect.DeepEqual(f.Deltas, deltas) {
					t.Errorf("deltas = %+v", f.Deltas)
				}
				specs := f.Steps[1]
				if specs.Summary != "2 capabilities" || !reflect.DeepEqual(specs.Files, []string{"openspec/changes/add-export/specs/identity/user-auth/spec.md", "openspec/changes/add-export/specs/reports/spec.md"}) && !reflect.DeepEqual(specs.Files, []string{"openspec/changes/add-export/specs/reports/spec.md", "openspec/changes/add-export/specs/identity/user-auth/spec.md"}) {
					t.Errorf("specs = %+v", specs)
				}
				if a := f.Steps[4]; a.Summary != "3 of 6 tasks" || a.Files[0] != "openspec/changes/add-export/tasks.md" {
					t.Errorf("apply = %+v", a)
				}
			}},
		{name: "apply running", fixture: "openspec", skill: "openspec-apply-change",
			states: "proposal:done specs:done design:skipped tasks:done apply:running archive:pending",
			next:   Next{Step: "apply", Command: "/openspec-apply-change add-export", Label: "Run Apply"}},
		{name: "pinned archived change", fixture: "openspec", thread: Thread{Change: "old-change"},
			states: "proposal:done specs:skipped design:skipped tasks:done apply:done archive:done",
			check: func(t *testing.T, f *Feature) {
				if !f.Archived || !f.Complete || f.Dir != "openspec/changes/archive/2026-11-02-old-change" || f.Next != nil {
					t.Errorf("feature = %+v", f)
				}
			}},
		{name: "pinned change that does not exist", fixture: "openspec", thread: Thread{Change: "../etc"},
			states: "proposal:done specs:done design:skipped tasks:done apply:current archive:pending",
			next:   Next{Step: "apply", Command: "/openspec-apply-change add-export", Label: "Run Apply"}},
		{name: "missing artifact continues the change", fixture: "openspec",
			prepare: func(t *testing.T, dir string) {
				_ = os.Remove(filepath.Join(dir, "openspec/changes/add-export/tasks.md"))
			},
			states: "proposal:done specs:done design:current tasks:pending apply:pending archive:pending",
			next:   Next{Step: "design", Command: "/openspec-continue-change add-export", Label: "Run Design"}},
		{name: "missing artifact without the continue skill", fixture: "openspec",
			prepare: func(t *testing.T, dir string) {
				_ = os.Remove(filepath.Join(dir, "openspec/changes/add-export/tasks.md"))
				_ = os.RemoveAll(filepath.Join(dir, ".agents/skills/openspec-continue-change"))
			},
			states: "proposal:done specs:done design:current tasks:pending apply:pending archive:pending",
			next:   Next{Step: "design", Command: "/openspec-propose", Label: "Run Design"}},
		{name: "no change yet", fixture: "",
			prepare: func(t *testing.T, dir string) { write(t, dir, "openspec/config.yaml", "schema: spec-driven\n") },
			states:  "proposal:current specs:pending design:pending tasks:pending apply:pending archive:pending",
			next:    Next{Step: "proposal", Command: "/openspec-propose", Label: "Run Proposal"},
			check: func(t *testing.T, f *Feature) {
				if f.ID != "" || f.Tasks != nil || f.Deltas != nil {
					t.Errorf("feature = %+v", f)
				}
			}},
		{name: "project-local schema", fixture: "openspec-schema",
			states: "research:done proposal:skipped work-plan:done apply:done archive:current",
			next:   Next{Step: "archive", Command: "/openspec-archive-change research-cache", Label: "Run Archive"},
			check: func(t *testing.T, f *Feature) {
				if f.Steps[2].Label != "Work plan" || f.Tasks.Total != 2 {
					t.Errorf("feature = %+v", f)
				}
			}},
		{name: "change names a schema the Project lacks", fixture: "openspec-schema",
			prepare: func(t *testing.T, dir string) {
				write(t, dir, "openspec/changes/research-cache/.openspec.yaml", "schema: tdd\n")
			},
			states: "proposal:current specs:pending design:pending tasks:pending apply:pending archive:pending",
			next:   Next{Step: "proposal", Command: "/openspec-propose", Label: "Run Proposal"}},
		{name: "invalid schema file", fixture: "openspec-schema",
			prepare: func(t *testing.T, dir string) {
				write(t, dir, "openspec/schemas/research-first/schema.yaml", "artifacts: [")
			},
			states: "proposal:current specs:pending design:pending tasks:pending apply:pending archive:pending",
			next:   Next{Step: "proposal", Command: "/openspec-propose", Label: "Run Proposal"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := fixture(t, tc.fixture)
			if tc.prepare != nil {
				tc.prepare(t, dir)
			}
			f := Progress(dir, Detect(dir, nil), OpenSpec, tc.thread, tc.skill)
			if f == nil {
				t.Fatal("no progress")
			}
			if got := stepStates(f); got != tc.states {
				t.Errorf("states = %s\nwant     %s", got, tc.states)
			}
			var next Next
			if f.Next != nil {
				next = *f.Next
			}
			if next != tc.next {
				t.Errorf("next = %+v, want %+v", next, tc.next)
			}
			if tc.check != nil {
				tc.check(t, f)
			}
		})
	}
}

func TestProgressOfAToolNotConfigured(t *testing.T) {
	dir := fixture(t, "speckit-clarify")
	if f := Progress(dir, Detect(dir, nil), OpenSpec, Thread{}, ""); f != nil {
		t.Errorf("progress = %+v", f)
	}
	if f := Progress(dir, Status{}, "", Thread{}, ""); f != nil {
		t.Errorf("progress = %+v", f)
	}
}

// Reads stay in the folder: links are neither folders nor files, and a
// file over the cap reads as absent.
func TestReadsStayInTheFolder(t *testing.T) {
	outside := t.TempDir()
	write(t, outside, "spec.md", "# Outside\n\n### User Story 1 - Leak\n")
	write(t, outside, ".specify/memory/constitution.md", "# C\n")

	dir := fixture(t, "")
	if err := os.Symlink(filepath.Join(outside, ".specify"), filepath.Join(dir, ".specify")); err != nil {
		t.Skip("no symbolic links:", err)
	}
	if st := Detect(dir, nil); st.Find(SpecKit).Configured {
		t.Error("a linked .specify counts as Spec Kit")
	}

	dir = fixture(t, "speckit-clarify")
	spec := filepath.Join(dir, "specs/004-csv-export/spec.md")
	_ = os.Remove(spec)
	if err := os.Symlink(filepath.Join(outside, "spec.md"), spec); err != nil {
		t.Fatal(err)
	}
	write(t, dir, constitutionFile, strings.Repeat("x", maxFileBytes+1))
	f := Progress(dir, Detect(dir, nil), SpecKit, Thread{}, "")
	if got := stepStates(f); !strings.HasPrefix(got, "constitution:current specify:pending") {
		t.Errorf("states = %s", got)
	}
	if f.Steps[1].Summary != "" || f.Steps[0].Files != nil {
		t.Errorf("read through a link or past the cap: %+v", f.Steps[:2])
	}

	tr := openTree(filepath.Join(dir, "missing"))
	if tr != nil || tr.isDir(".") || tr.list(".") != nil {
		t.Error("a missing folder opened")
	}
	tr.close()
	if openTree("") != nil {
		t.Error("an empty path opened")
	}
}

func TestParseTask(t *testing.T) {
	cases := []struct {
		line       string
		task, done bool
	}{
		{"- [ ] T001 Create project", true, false},
		{"- [x] T002 done", true, true},
		{"- [X] T003 done", true, true},
		{"  - [x] 1.2.1 nested", true, true},
		{"* [ ] starred", true, false},
		{"+ [ ] plus", true, false},
		{"1. [x] numbered", true, true},
		{"12) [ ] paren", true, false},
		{"- [~] in progress", true, false},
		{"- [] empty", true, false},
		{"- [ x ] padded", true, true},
		{"- [x]done", true, true},
		{"- [ ](./still-a-task)", true, false},
		{"- [x](https://example.com)", false, false},
		{"- [A][ref]", false, false},
		{"- [Some doc](./doc.md)", false, false},
		{"- [WIP] two letters", false, false},
		{"- **[P]**: parallel", false, false},
		{"Plain text [x]", false, false},
	}
	for _, tc := range cases {
		if task, done := parseTask(tc.line); task != tc.task || done != tc.done {
			t.Errorf("%q = %v, %v; want %v, %v", tc.line, task, done, tc.task, tc.done)
		}
	}
}

func TestSpecKitGroup(t *testing.T) {
	cases := map[string]string{
		"Phase 1: Setup (Shared Infrastructure)":                      "Setup (Shared Infrastructure)",
		"Phase 3: User Story 1 - Export a month (Priority: P1) 🎯 MVP": "US1 Export a month",
		"Phase 4: User Story 12: Choose columns (Priority: P2)":       "US12 Choose columns",
		"Phase N: Polish & Cross-Cutting Concerns":                    "Phase N: Polish & Cross-Cutting Concerns",
		"Phase 6: Convergence":                                        "Convergence",
		"":                                                            "",
	}
	for in, want := range cases {
		if got := specKitGroup(in); got != want {
			t.Errorf("%q = %q, want %q", in, got, want)
		}
	}
}

func TestSkillStep(t *testing.T) {
	cases := map[string]string{
		"speckit-clarify":              "clarify",
		"speckit-implement":            "implement",
		"openspec-apply-change":        "apply",
		"openspec-archive-change":      "archive",
		"openspec-bulk-archive-change": "bulk-archive",
		"openspec-propose":             "propose",
		"openspec-sync-specs":          "sync",
		"openspec":                     "",
		"speckit-":                     "",
		"speckit-git-commit":           "",
		"speckit-agent-context-update": "",
		"tdd":                          "",
	}
	for skill, want := range cases {
		got, ok := SkillStep(skill)
		if got != want || ok != (want != "") {
			t.Errorf("%q = %q, %v; want %q", skill, got, ok, want)
		}
	}
	if steps := SpecKitSteps(); len(steps) != 8 || !steps["clarify"] || steps["plan"] {
		t.Errorf("steps = %v", steps)
	}
}

func TestLabelAndPlural(t *testing.T) {
	for in, want := range map[string]string{"proposal": "Proposal", "work-plan": "Work plan", "": "", "--": "--", "été": "Été"} {
		if got := label(in); got != want {
			t.Errorf("label(%q) = %q, want %q", in, got, want)
		}
	}
	for n, want := range map[int]string{0: "0 user stories", 1: "1 user story", 3: "3 user stories"} {
		if got := plural(n, "user story"); got != want {
			t.Errorf("plural(%d) = %q", n, got)
		}
	}
}

func TestGlob(t *testing.T) {
	dir := fixture(t, "openspec")
	tr := openTree(dir)
	defer tr.close()
	got := tr.glob("openspec/changes/add-export", "specs/**/*.md", 1)
	if len(got) != 1 {
		t.Errorf("limit 1 = %v", got)
	}
	if got := tr.glob("openspec/changes/add-export", "*.md", 10); len(got) != 2 {
		t.Errorf("*.md = %v", got)
	}
	if got := tr.glob("openspec/changes/add-export", "[", 10); got != nil {
		t.Errorf("bad pattern = %v", got)
	}
}

// Test tasks are named by their line or their heading; parallel ones are
// marked [P]. A feature without tasks.md has neither.
func TestTaskKinds(t *testing.T) {
	dir := t.TempDir()
	feature := "specs/001-a"
	if err := os.MkdirAll(filepath.Join(dir, feature), 0o750); err != nil {
		t.Fatal(err)
	}
	if test, parallel := TaskKinds(dir, feature); test || parallel {
		t.Fatalf("no tasks.md = %v %v", test, parallel)
	}
	for text, want := range map[string][2]bool{
		"## Phase 1\n- [ ] T001 Build it\n":                                {false, false},
		"## Phase 1\n- [ ] T001 [P] Build it\n":                            {false, true},
		"### Tests for User Story 1\n\n- [x] T010 Contract for the API\n":  {true, false},
		"## Phase 1\n- [ ] T011 [P] Integration test in tests/a_test.go\n": {true, true},
		"Notes about tests and [P]\n- not a task [P] test\n":               {false, false},
	} {
		if err := os.WriteFile(filepath.Join(dir, feature, "tasks.md"), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		if test, parallel := TaskKinds(dir, feature); test != want[0] || parallel != want[1] {
			t.Errorf("%q = %v %v", text, test, parallel)
		}
	}
}
