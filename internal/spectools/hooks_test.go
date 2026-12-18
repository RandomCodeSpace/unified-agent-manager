package spectools

import (
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
)

const hooksYAML = `installed:
  - git
  - agent-context
  - bug
  - github
  - gone
hooks:
  before_implement:
    - extension: git
      command: speckit.git.commit
      enabled: true
      optional: true
      prompt: Commit outstanding changes before implementation?
      description: Auto-commit before implementation
  after_implement:
    - extension: git
      command: speckit.git.commit
      optional: true
      prompt: Commit implementation changes?
      description: Auto-commit after implementation
    - extension: corp
      command: speckit.corp.scan
      enabled: false
    - extension: corp
      command: speckit.corp.audit
      condition: "config.audit == true"
    - extension: corp
      command: rm -rf
  before_specify:
    extension: git
    command: speckit.git.feature
    optional: false
    description: Create feature branch before specification
  after_plan:
    - extension: git
      command: speckit.git.commit
      prompt: Commit plan changes?
    - command: speckit.agent-context.update
      extension: ../x
  after_taskstoissues:
    - extension: git
      command: speckit.git.commit
  sideways_plan:
    - command: speckit.git.commit
`

const bugManifest = `extension:
  id: bug
  name: "Bug Triage Workflow"
provides:
  commands:
    - name: speckit.bug.assess
      description: " Assess a bug report "
    - name: speckit.bug.fix
      description: "Apply the remediation"
    - name: not a command
tags: ["bug", "workflow"]
`

const githubManifest = `extension:
  id: github
  name: "GitHub Integration"
provides:
  commands:
    - name: speckit.github.taskstoissues
      description: "Convert tasks into GitHub issues"
tags: ["github"]
`

func TestExtensionHooks(t *testing.T) {
	dir := fixture(t, "")
	if got := ExtensionHooks(dir); got != nil {
		t.Fatalf("no extensions.yml = %+v", got)
	}
	write(t, dir, ".specify/extensions.yml", "hooks: [\n")
	if got := ExtensionHooks(dir); got != nil {
		t.Fatalf("broken YAML = %+v", got)
	}
	write(t, dir, ".specify/extensions.yml", hooksYAML)
	got := ExtensionHooks(dir)
	want := []Hook{
		{Extension: "git", Command: "speckit.git.commit", Skill: "speckit-git-commit", Optional: true, Prompt: "Commit implementation changes?", Description: "Auto-commit after implementation", When: "after", Step: "implement"},
		{Extension: "git", Command: "speckit.git.commit", Skill: "speckit-git-commit", Optional: true, Prompt: "Commit plan changes?", When: "after", Step: "plan"},
		{Extension: "agent-context", Command: "speckit.agent-context.update", Skill: "speckit-agent-context-update", Optional: true, When: "after", Step: "plan"},
		{Extension: "git", Command: "speckit.git.commit", Skill: "speckit-git-commit", Optional: true, Prompt: "Commit outstanding changes before implementation?", Description: "Auto-commit before implementation", When: "before", Step: "implement"},
		{Extension: "git", Command: "speckit.git.feature", Skill: "speckit-git-feature", Description: "Create feature branch before specification", When: "before", Step: "specify"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("hooks =\n%+v\nwant\n%+v", got, want)
	}
}

func TestCommandSets(t *testing.T) {
	dir := fixture(t, "")
	write(t, dir, ".specify/extensions.yml", hooksYAML)
	write(t, dir, ".specify/extensions/git/extension.yml", gitManifest)
	write(t, dir, ".specify/extensions/bug/extension.yml", bugManifest)
	write(t, dir, ".specify/extensions/github/extension.yml", githubManifest)
	write(t, dir, ".specify/extensions/agent-context/extension.yml", "extension:\n  id: agent-context\nprovides:\n  commands: []\n")
	got := CommandSets(dir)
	want := []CommandSet{
		{ID: "bug", Name: "Bug Triage Workflow", NewThread: true, Commands: []ExtensionCommand{
			{Command: "speckit.bug.assess", Skill: "speckit-bug-assess", Description: "Assess a bug report"},
			{Command: "speckit.bug.fix", Skill: "speckit-bug-fix", Description: "Apply the remediation"},
		}},
		{ID: "github", Name: "GitHub Integration", Commands: []ExtensionCommand{
			{Command: "speckit.github.taskstoissues", Skill: "speckit-github-taskstoissues", Description: "Convert tasks into GitHub issues"},
		}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("sets =\n%+v\nwant\n%+v", got, want)
	}
	if got := CommandSets(""); got != nil {
		t.Fatalf("no folder = %+v", got)
	}
}

func TestAddHooks(t *testing.T) {
	dir := fixture(t, "")
	write(t, dir, ".specify/extensions.yml", hooksYAML)
	hooks := ExtensionHooks(dir)
	steps := func(states ...string) []Step {
		out := slices.Clone(specKitSteps)
		for i := range out {
			out[i].State = states[i]
		}
		return out
	}
	// Plan done, Tasks current: the hooks after Plan are offered, each skill once. A load in a step's turn takes the
	// phase of the step's mandatory hook.
	f := &Feature{Current: "tasks", Steps: steps("done", "done", "skipped", "done", "current", "pending", "pending", "pending")}
	f.AddHooks(hooks, []string{"specify::speckit-git-feature", "plan:after:speckit-agent-context-update", "bad"})
	var offered []string
	for _, h := range f.Offered {
		offered = append(offered, h.When+"_"+h.Step+":"+h.Skill)
	}
	if !slices.Equal(offered, []string{"after_plan:speckit-git-commit"}) {
		t.Fatalf("offered = %v", offered)
	}
	counts := map[string][2]int{}
	for _, s := range f.Steps {
		counts[s.ID] = [2]int{s.Hooks, s.HooksRan}
	}
	if counts["specify"] != [2]int{1, 1} || counts["plan"] != [2]int{2, 1} || counts["implement"] != [2]int{2, 0} || counts["tasks"] != [2]int{} {
		t.Fatalf("counts = %v", counts)
	}
	// Implement current after Analyze was skipped: the boundary is after Tasks (none), then before Implement.
	f = &Feature{Current: "implement", Steps: steps("done", "done", "done", "done", "done", "skipped", "current", "pending")}
	f.AddHooks(hooks, nil)
	if len(f.Offered) != 1 || f.Offered[0].When != "before" || f.Offered[0].Step != "implement" {
		t.Fatalf("before implement = %+v", f.Offered)
	}
	// A hook that ran at the boundary is offered no more.
	f.AddHooks(hooks, []string{"implement:before:speckit-git-commit"})
	if len(f.Offered) != 0 || f.Steps[6].HooksRan != 1 {
		t.Fatalf("after it ran = %+v", f.Offered)
	}
	// The commit before Implement does not stand for the one after it, at the next boundary.
	f = &Feature{Current: "converge", Steps: steps("done", "done", "done", "done", "done", "done", "done", "current")}
	f.AddHooks(hooks, []string{"implement:before:speckit-git-commit"})
	if len(f.Offered) != 1 || f.Offered[0].When != "after" || f.Offered[0].Step != "implement" {
		t.Fatalf("after implement = %+v", f.Offered)
	}
	// A commit in Implement's own turn, optional both before and after, counts as the one after it.
	f.AddHooks(hooks, []string{"implement::speckit-git-commit"})
	if len(f.Offered) != 0 {
		t.Fatalf("after a load in the turn = %+v", f.Offered)
	}
	f = &Feature{Complete: true, Steps: steps("done", "done", "done", "done", "done", "done", "done", "done")}
	f.AddHooks(hooks, nil)
	if len(f.Offered) != 0 {
		t.Fatalf("complete = %+v", f.Offered)
	}
	var none *Feature
	none.AddHooks(hooks, nil)
}

func TestResolveRanPhases(t *testing.T) {
	hooks := []Hook{
		{Step: "plan", When: "after", Skill: "speckit-a-b", Optional: true},
		{Step: "plan", When: "before", Skill: "speckit-c-d"},
		{Step: "plan", When: "after", Skill: "speckit-c-d"},
		{Step: "plan", When: "after", Skill: "speckit-e-f"},
	}
	got := resolveRan(hooks, []string{"plan::speckit-a-b", "plan::speckit-c-d", "plan::speckit-e-f", "plan::speckit-x-y"})
	for _, k := range []string{"plan:after:speckit-a-b", "plan:before:speckit-c-d", "plan:after:speckit-e-f", "plan:after:speckit-x-y"} {
		if !got[k] {
			t.Errorf("missing %s in %v", k, got)
		}
	}
}

func TestExtensionSkill(t *testing.T) {
	for skill, want := range map[string]bool{"speckit-git-commit": true, "speckit-plan": false, "tdd": false, "speckit-git-commit;rm": false, "speckit-": false} {
		if ExtensionSkill(skill) != want {
			t.Errorf("ExtensionSkill(%q) != %v", skill, want)
		}
	}
	if HookKey("plan", "after", "speckit-git-commit") != "plan:after:speckit-git-commit" {
		t.Fatal("HookKey")
	}
}

// A document whose aliases expand past the cap is refused; long prompts and descriptions are cut.
func TestExtensionHooksLimits(t *testing.T) {
	dir := fixture(t, "")
	var b strings.Builder
	b.WriteString("a0: &a0 [x, x, x, x, x, x, x, x, x, x]\n")
	for i := 1; i < 9; i++ {
		fmt.Fprintf(&b, "a%d: &a%d [*a%d, *a%d, *a%d, *a%d, *a%d, *a%d, *a%d, *a%d, *a%d, *a%d]\n", i, i, i-1, i-1, i-1, i-1, i-1, i-1, i-1, i-1, i-1, i-1)
	}
	b.WriteString("installed: [git]\nhooks:\n  after_plan:\n    - {extension: git, command: speckit.git.commit, prompt: *a8}\n")
	write(t, dir, ".specify/extensions.yml", b.String())
	if got := ExtensionHooks(dir); got != nil {
		t.Fatalf("alias bomb = %d hooks", len(got))
	}
	// Every read of the file refuses it: the installed list too.
	if ok, list := InstalledExtensions(dir); !ok || len(list) != 0 {
		t.Fatalf("installed from an alias bomb = %v", list)
	}
	var empty struct{ A string }
	if err := decodeYAML(nil, &empty); err != nil || empty.A != "" {
		t.Fatalf("empty document = %v", err)
	}
	long := strings.Repeat("é", 2*maxHookText)
	write(t, dir, ".specify/extensions.yml", "hooks:\n  after_plan:\n    - {extension: git, command: speckit.git.commit, prompt: "+long+", description: "+long+"}\n")
	got := ExtensionHooks(dir)
	if len(got) != 1 || len([]rune(got[0].Prompt)) != maxHookText+1 || len([]rune(got[0].Description)) != maxHookText+1 {
		t.Fatalf("long = %d", len(got))
	}
	// A few aliases within the cap still read.
	write(t, dir, ".specify/extensions.yml", "x: &p Commit?\nhooks:\n  after_plan:\n    - {extension: git, command: speckit.git.commit, prompt: *p}\n")
	if got := ExtensionHooks(dir); len(got) != 1 || got[0].Prompt != "Commit?" {
		t.Fatalf("alias = %+v", got)
	}
}
