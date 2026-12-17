package spectools

import (
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A glob stops at maxGlobDepth folders below its base and after
// maxGlobDirs folders in one tree, and repeated "**" segments cost what one
// does.
func TestGlobBudget(t *testing.T) {
	dir := fixture(t, "")
	deep := ""
	for i := range maxGlobDepth + 4 {
		deep = path.Join(deep, fmt.Sprintf("d%d", i))
		if i == 2 || i == maxGlobDepth+3 {
			write(t, dir, deep+"/spec.md", "x")
		}
	}
	tr := openTree(dir)
	got := tr.glob(".", "**/spec.md", 10)
	tr.close()
	if len(got) != 1 || got[0] != "d0/d1/d2/spec.md" {
		t.Errorf("deep = %v", got)
	}

	dir = fixture(t, "")
	for i := range maxGlobDirs + 44 {
		write(t, dir, fmt.Sprintf("w%03d/a.md", i), "x")
	}
	for _, pattern := range []string{"*/a.md", "**/a.md"} {
		tr := openTree(dir)
		if got := tr.glob(".", pattern, 1000); len(got) == 0 || len(got) > maxGlobDirs {
			t.Errorf("%s found %d files", pattern, len(got))
		}
		tr.close()
	}

	dir = fixture(t, "")
	for i := range 100 {
		write(t, dir, fmt.Sprintf("w%03d/a.md", i), "x")
	}
	tr = openTree(dir)
	defer tr.close()
	if got := tr.glob(".", "**/**/**/*.md", 1000); len(got) != 100 {
		t.Errorf("**/**/** found %d files, want 100", len(got))
	}
}

// A schema's artifacts past maxArtifacts are dropped.
func TestSchemaArtifactCap(t *testing.T) {
	dir := fixture(t, "openspec-schema")
	var b strings.Builder
	b.WriteString("name: research-first\nartifacts:\n")
	for i := range maxArtifacts + 8 {
		fmt.Fprintf(&b, "  - id: a%d\n    generates: \"**/**/a%d.md\"\n", i, i)
	}
	write(t, dir, "openspec/schemas/research-first/schema.yaml", b.String())
	f := Progress(dir, Detect(dir, nil), OpenSpec, Thread{}, "")
	if len(f.Steps) != maxArtifacts+2 {
		t.Errorf("%d steps", len(f.Steps))
	}
}

// Only Spec Kit's own placeholder tokens count: links, acronyms, code
// spans and HTML comments do not.
func TestConstitutionPlaceholders(t *testing.T) {
	cases := map[string]string{
		"# Ledger Constitution\n\nSee [API](docs/api.md), [MIT](LICENSE) and [REF][1].\n" +
			"Logs print `[ERROR]` and ``[WARN_LEVEL]``.\n<!-- Use [GUIDANCE_FILE] here -->\n<!--\n[SYNC_IMPACT_REPORT]\n-->\n" +
			"Read [THE_GUIDE](docs/guide.md) or [THE_REF][guide].\n": "",
		// The tokens of Spec Kit v1.5.1's constitution-template.md.
		"# [PROJECT_NAME] Constitution\n### [PRINCIPLE_1_NAME]\n[PRINCIPLE_1_DESCRIPTION]\n## [SECTION_2_NAME]\n[SECTION_2_CONTENT]\n" +
			"[GOVERNANCE_RULES]\n<!-- Example: Use [GUIDANCE_FILE] for runtime development guidance -->\n" +
			"**Version**: [CONSTITUTION_VERSION] | **Ratified**: [RATIFICATION_DATE] | **Last Amended**: [LAST_AMENDED_DATE]\n": "9 placeholders left",
	}
	for text, want := range cases {
		dir := fixture(t, "speckit-clarify")
		write(t, dir, constitutionFile, text)
		c := Progress(dir, Detect(dir, nil), SpecKit, Thread{}, "").Steps[0]
		if c.Summary != want || (want == "") != (c.State == StateDone) {
			t.Errorf("%q = %+v, want %q", text, c, want)
		}
	}
}

// A folder that cannot be opened offers no set-up.
func TestDetectMissingFolder(t *testing.T) {
	st := Detect(filepath.Join(t.TempDir(), "gone"), found("specify", "openspec"))
	st.Offer(false)
	for _, tl := range st.Tools {
		if tl.CanSetup || tl.Setup != nil {
			t.Errorf("%s = %+v", tl.Tool, tl)
		}
	}
}

// An archived change is found by its exact name after the date, and reads
// as applied and complete.
func TestOpenSpecArchived(t *testing.T) {
	dir := fixture(t, "openspec")
	for _, id := range []string{"v0", "export-v0", "01-add-export-v0"} {
		if f := Progress(dir, Detect(dir, nil), OpenSpec, Thread{Change: id}, ""); f.ID != "add-export" || f.Archived {
			t.Errorf("%q = %s %v", id, f.ID, f.Archived)
		}
	}
	write(t, dir, "openspec/changes/archive/2026-11-03-half-done/tasks.md", "- [x] one\n- [ ] two\n")
	for _, id := range []string{"add-export-v0", "half-done"} {
		f := Progress(dir, Detect(dir, nil), OpenSpec, Thread{Change: id}, "")
		if !f.Archived || !f.Complete || f.Next != nil || f.Current != "" || f.Steps[indexStep(f.Steps, "apply")].State != StateDone {
			t.Errorf("%q = %s; complete %v, next %+v", id, stepStates(f), f.Complete, f.Next)
		}
	}
}

// Skipping clarify with nothing open reads as skipped, not done.
func TestSpecKitClarifySkipped(t *testing.T) {
	dir := fixture(t, "speckit-clarify")
	write(t, dir, "specs/004-csv-export/spec.md", "# Spec\n\n### User Story 1 - Export\n")
	f := Progress(dir, Detect(dir, nil), SpecKit, Thread{Skipped: []string{"clarify"}}, "")
	if s := f.Steps[2]; s.State != StateSkipped {
		t.Errorf("clarify = %s", s.State)
	}
}

// A byte order mark does not hide a file's contents.
func TestReadStripsBOM(t *testing.T) {
	dir := fixture(t, "speckit-clarify")
	write(t, dir, ".specify/feature.json", "\ufeff"+`{"feature_directory":"specs/004-csv-export"}`)
	old := time.Now().Add(-time.Hour)
	touch(t, dir, "specs/004-csv-export/spec.md", old)
	touch(t, dir, "specs/004-csv-export", old)
	if f := Progress(dir, Detect(dir, nil), SpecKit, Thread{}, ""); f.ID != "004-csv-export" {
		t.Errorf("feature = %q", f.ID)
	}
}

// Spec Kit counts only "- [ ]", "- [x]" and "- [X]" lines, as its
// implement command does; OpenSpec keeps its own wider rule (TestParseTask).
func TestParseSpecKitTask(t *testing.T) {
	cases := []struct {
		line       string
		task, done bool
	}{
		{"- [ ] T001 Create project", true, false},
		{"- [x] T002 done", true, true},
		{"  * [X] T003 nested", true, true},
		{"- [X]", true, true},
		{"- [P] parallel legend", false, false},
		{"- [1] note", false, false},
		{"-[x] no space", false, false},
		{"- [~] in progress", false, false},
		{"- [x]done", false, false},
		{"- [x](https://example.com)", false, false},
		{"1. [ ] numbered", false, false},
	}
	for _, tc := range cases {
		if task, done := parseSpecKitTask(tc.line); task != tc.task || done != tc.done {
			t.Errorf("%q = %v, %v; want %v, %v", tc.line, task, done, tc.task, tc.done)
		}
	}
	dir := fixture(t, "speckit-implement")
	before := Progress(dir, Detect(dir, nil), SpecKit, Thread{}, "").Tasks.Total
	text := readFile(t, dir, "specs/002-report/tasks.md")
	write(t, dir, "specs/002-report/tasks.md", text+"\n- [P] parallel\n- [1] note\n-[x] tight\n")
	if after := Progress(dir, Detect(dir, nil), SpecKit, Thread{}, "").Tasks.Total; after != before {
		t.Errorf("tasks %d, then %d", before, after)
	}
}

// The user's own skills are looked at only for a configured OpenSpec.
func TestHomeSkillsOnlyWhenConfigured(t *testing.T) {
	dir := fixture(t, "speckit-clarify")
	home := t.TempDir()
	t.Setenv("HOME", home)
	write(t, home, ".agents/skills/openspec-propose/SKILL.md", "x")
	st := Detect(dir, nil)
	if o := st.Find(OpenSpec); o.CopilotSkills || len(o.Skills) != 0 {
		t.Errorf("openspec = %+v", o)
	}
}

// Progress reads the change Detect found, and an absolute apply.tracks is
// refused.
func TestProgressSharesDetect(t *testing.T) {
	dir := fixture(t, "openspec")
	st := Detect(dir, nil)
	write(t, dir, "openspec/changes/newer/proposal.md", "x")
	touch(t, dir, "openspec/changes/newer", time.Now().Add(time.Hour))
	if f := Progress(dir, st, OpenSpec, Thread{}, ""); f.ID != "add-export" {
		t.Errorf("change = %q", f.ID)
	}

	dir = fixture(t, "openspec-schema")
	schema := "openspec/schemas/research-first/schema.yaml"
	text := readFile(t, dir, schema)
	write(t, dir, schema, strings.Replace(text, "tracks: plan/tasks.md", "tracks: /plan/tasks.md", 1))
	f := Progress(dir, Detect(dir, nil), OpenSpec, Thread{}, "")
	if a := f.Steps[indexStep(f.Steps, "apply")]; a.Files != nil || f.Tasks != nil {
		t.Errorf("apply = %+v", a)
	}
}

func readFile(t *testing.T, dir, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(name)))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
