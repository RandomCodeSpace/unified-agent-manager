package spectools

import (
	"reflect"
	"slices"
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
	// Plan done, Tasks current: the hooks after Plan are offered, each skill once.
	f := &Feature{Current: "tasks", Steps: steps("done", "done", "skipped", "done", "current", "pending", "pending", "pending")}
	f.AddHooks(hooks, []string{"specify:speckit-git-feature", "plan:speckit-agent-context-update"})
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
	if counts["specify"] != [2]int{1, 1} || counts["plan"] != [2]int{2, 1} || counts["implement"] != [2]int{1, 0} || counts["tasks"] != [2]int{} {
		t.Fatalf("counts = %v", counts)
	}
	// Implement current after Analyze was skipped: the boundary is after Tasks (none), then before Implement.
	f = &Feature{Current: "implement", Steps: steps("done", "done", "done", "done", "done", "skipped", "current", "pending")}
	f.AddHooks(hooks, nil)
	if len(f.Offered) != 1 || f.Offered[0].When != "before" || f.Offered[0].Step != "implement" {
		t.Fatalf("before implement = %+v", f.Offered)
	}
	// A hook that ran at the boundary is offered no more; a complete feature's boundary is after its last step.
	f.AddHooks(hooks, []string{"implement:speckit-git-commit"})
	if len(f.Offered) != 0 {
		t.Fatalf("after it ran = %+v", f.Offered)
	}
	f = &Feature{Complete: true, Steps: steps("done", "done", "done", "done", "done", "done", "done", "done")}
	f.AddHooks(hooks, nil)
	if len(f.Offered) != 0 {
		t.Fatalf("complete = %+v", f.Offered)
	}
	var none *Feature
	none.AddHooks(hooks, nil)
}

func TestHookStep(t *testing.T) {
	cases := []struct {
		skill, stepSkill string
		ran              []string
		step             string
		ok               bool
	}{
		{"speckit-git-commit", "speckit-implement", []string{"plan"}, "implement", true},
		{"speckit-git-commit", "", []string{"specify", "plan"}, "plan", true},
		{"speckit-git-commit", "openspec-apply-change", []string{"plan"}, "plan", true},
		{"speckit-git-commit", "", nil, "", false},
		{"speckit-plan", "speckit-plan", nil, "", false},
		{"tdd", "speckit-plan", nil, "", false},
	}
	for _, c := range cases {
		step, ok := HookStep(c.skill, c.stepSkill, c.ran)
		if step != c.step || ok != c.ok {
			t.Errorf("HookStep(%q, %q, %v) = %q %v", c.skill, c.stepSkill, c.ran, step, ok)
		}
	}
}
