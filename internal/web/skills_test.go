package web

import (
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

func TestBuiltinSkillsHaveFrontmatter(t *testing.T) {
	t.Parallel()
	names, err := fs.Glob(builtinSkills, "skills/*/SKILL.md")
	if err != nil || !slices.Contains(names, "skills/uam/SKILL.md") || !slices.Contains(names, "skills/uam-design/SKILL.md") {
		t.Fatalf("built-in skills = %v, %v", names, err)
	}
	for _, name := range names {
		data, err := builtinSkills.ReadFile(name)
		noErr(t, err)
		head, _, ok := strings.Cut(strings.TrimPrefix(string(data), "---\n"), "\n---\n")
		if !ok || !strings.HasPrefix(string(data), "---\n") {
			t.Fatalf("%s has no frontmatter", name)
		}
		fields := map[string]string{}
		for line := range strings.Lines(head) {
			k, v, _ := strings.Cut(strings.TrimSpace(line), ": ")
			fields[k] = v
		}
		if want := path.Base(path.Dir(name)); fields["name"] != want || fields["description"] == "" || len(fields["description"]) > 1024 {
			t.Fatalf("%s frontmatter = %q, want name %q and a description", name, fields, want)
		}
	}
}

// uamSkill is the whole uam skill: SKILL.md and its reference files.
func uamSkill(t *testing.T) string {
	t.Helper()
	var b strings.Builder
	err := fs.WalkDir(builtinSkills, "skills/uam", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := builtinSkills.ReadFile(name)
		b.Write(data)
		return err
	})
	noErr(t, err)
	return b.String()
}

// SKILL.md names each reference file once, and every file it names exists.
func TestUamSkillReferencesResolve(t *testing.T) {
	t.Parallel()
	data, err := builtinSkills.ReadFile("skills/uam/SKILL.md")
	noErr(t, err)
	named := map[string]bool{}
	for _, m := range regexp.MustCompile("`(references/[a-z-]+\\.md)`").FindAllStringSubmatch(string(data), -1) {
		if named[m[1]] {
			t.Errorf("SKILL.md names %s twice", m[1])
		}
		named[m[1]] = true
	}
	files, err := fs.Glob(builtinSkills, "skills/uam/references/*")
	if err != nil || len(files) == 0 {
		t.Fatalf("reference files = %v, %v", files, err)
	}
	for _, f := range files {
		rel := strings.TrimPrefix(f, "skills/uam/")
		if !named[rel] {
			t.Errorf("SKILL.md does not name %s", rel)
		}
		delete(named, rel)
	}
	for rel := range named {
		t.Errorf("SKILL.md names %s, which does not exist", rel)
	}
}

// The uam skill documents every tool a Task gets from uam, and points agents
// at those tools rather than uam's web API.
func TestUamSkillCoversHostTools(t *testing.T) {
	t.Parallel()
	skill := uamSkill(t)
	tools, _ := (&Manager{}).taskToolsLocked(&webSession{id: "task"}, ownerDevices{})
	names := []string{"uam_show_file"}
	for _, tool := range tools {
		names = append(names, tool.Name)
	}
	for _, name := range names {
		if !strings.Contains(skill, "`"+name+"`") {
			t.Errorf("the uam skill does not document %s", name)
		}
	}
	if !strings.Contains(skill, "Do not call uam's web API or read its credentials") {
		t.Error("the uam skill lacks the rule against calling uam's web API")
	}
	if strings.Contains(skill, "/api/") {
		t.Error("the uam skill names a web API route")
	}
}

// The system message of every Thread says these already; the skill costs
// tokens again each time it is loaded.
func TestUamSkillLeavesOutTheSystemMessagesRules(t *testing.T) {
	t.Parallel()
	skill := uamSkill(t)
	for _, rule := range []string{"requestedSchema", "`oneOf`", "repeat the tracker", "handoff prompt", "Continue independent work until", "Only the owner can\ngrant authority"} {
		if strings.Contains(skill, rule) {
			t.Errorf("the uam skill repeats %q", rule)
		}
	}
}

func TestInstallSkillsWritesAndRefreshes(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "skills")
	noErr(t, installSkills(dir))
	target := filepath.Join(dir, "uam", "SKILL.md")
	want, err := builtinSkills.ReadFile("skills/uam/SKILL.md")
	noErr(t, err)
	if got, err := os.ReadFile(target); err != nil || string(got) != string(want) {
		t.Fatalf("installed skill = %q, %v", got, err)
	}
	// Reference files land beside it, where the agent reads them by path.
	if _, err := os.Stat(filepath.Join(dir, "uam", "references", "uam-tool.md")); err != nil {
		t.Fatalf("reference file not installed: %v", err)
	}
	// An unchanged file is left alone.
	old := time.Now().Add(-time.Hour).Truncate(time.Second)
	noErr(t, os.Chtimes(target, old, old))
	noErr(t, installSkills(dir))
	if info, err := os.Stat(target); err != nil || !info.ModTime().Equal(old) {
		t.Fatalf("unchanged skill rewritten: %v, %v", info.ModTime(), err)
	}
	// A file from another version is replaced.
	noErr(t, os.WriteFile(target, []byte("stale"), 0o600))
	noErr(t, installSkills(dir))
	if got, err := os.ReadFile(target); err != nil || string(got) != string(want) {
		t.Fatalf("stale skill = %q, %v", got, err)
	}
}

// Threads open without the built-in skills when they cannot be written.
func TestStartGoesOnWithoutTheBuiltinSkills(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	noErr(t, os.WriteFile(filepath.Join(filepath.Dir(st.Path()), "skills"), nil, 0o600))
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, st, prov)
	createSession(t, m, prov)
	if got := prov.Last().Request().SkillDirectories; len(got) != 0 {
		t.Fatalf("skill folders = %q", got)
	}
}

func TestTaskConversationsLoadBuiltinSkills(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	createSession(t, m, prov)
	dir := filepath.Join(filepath.Dir(st.Path()), "skills")
	opens := prov.Opens()
	if len(opens) != 1 || !reflect.DeepEqual(opens[0].SkillDirectories, []string{dir}) {
		t.Fatalf("opens = %+v, want skill directories [%s]", opens, dir)
	}
	if _, err := os.Stat(filepath.Join(dir, "uam", "SKILL.md")); err != nil {
		t.Fatal(err)
	}
}
