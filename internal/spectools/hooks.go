package spectools

import (
	"path"
	"regexp"
	"slices"
	"strings"

	"go.yaml.in/yaml/v3"
)

// Hook is a Spec Kit extension hook that .specify/extensions.yml registers
// on a step: Spec Kit's step command prints it before or after its work,
// and runs it itself when it is not optional.
type Hook struct {
	Extension string `json:"extension"`
	// Command is the hook's command as Spec Kit names it, "speckit.git.commit";
	// Skill is the skill that runs it, "speckit-git-commit".
	Command     string `json:"command"`
	Skill       string `json:"skill"`
	Optional    bool   `json:"optional"`
	Prompt      string `json:"prompt,omitempty"`
	Description string `json:"description,omitempty"`
	// When is "before" or "after"; Step the step's ID.
	When string `json:"when"`
	Step string `json:"step"`
}

// CommandSet is an installed extension that registers no hooks: its own
// commands, run apart from the steps. NewThread marks a workflow of its own
// (its manifest has the "workflow" tag), which starts in a new Thread.
type CommandSet struct {
	ID        string             `json:"id"`
	Name      string             `json:"name"`
	NewThread bool               `json:"new_thread"`
	Commands  []ExtensionCommand `json:"commands"`
}

// ExtensionCommand is one command of a CommandSet.
type ExtensionCommand struct {
	Command     string `json:"command"`
	Skill       string `json:"skill"`
	Description string `json:"description,omitempty"`
}

// extensionCommand is the form of an extension's command: speckit, its
// extension's id and its own name.
var extensionCommand = regexp.MustCompile(`^speckit\.[a-z0-9][a-z0-9-]{0,127}\.[a-z0-9][a-z0-9-]{0,63}$`)

// maxHooks caps the hooks read, and maxSetCommands one set's commands.
const (
	maxHooks       = 256
	maxSetCommands = 64
)

// commandSkill is the skill that runs command, or false when command is not
// an extension's command.
func commandSkill(command string) (string, bool) {
	if !extensionCommand.MatchString(command) {
		return "", false
	}
	return strings.ReplaceAll(command, ".", "-"), true
}

// ExtensionHooks lists the hooks dir's .specify/extensions.yml registers on
// Spec Kit's steps that its step commands print: enabled, with no condition
// (the agent leaves those to Spec Kit's own executor) and a valid command.
func ExtensionHooks(dir string) []Hook {
	t := openTree(dir)
	defer t.close()
	text, ok := t.read(".specify/extensions.yml")
	if !ok {
		return nil
	}
	var doc struct {
		Hooks map[string]any `yaml:"hooks"`
	}
	if yaml.Unmarshal([]byte(text), &doc) != nil {
		return nil
	}
	steps := SpecKitSteps()
	events := make([]string, 0, len(doc.Hooks))
	for event := range doc.Hooks {
		events = append(events, event)
	}
	slices.Sort(events)
	var out []Hook
	for _, event := range events {
		when, step, ok := strings.Cut(event, "_")
		if _, known := steps[step]; !ok || (when != "before" && when != "after") || !known {
			continue
		}
		entries, _ := doc.Hooks[event].([]any)
		if entry, single := doc.Hooks[event].(map[string]any); single {
			entries = []any{entry}
		}
		for _, raw := range entries {
			if h, ok := hookEntry(raw, when, step); ok && len(out) < maxHooks {
				out = append(out, h)
			}
		}
	}
	return out
}

// hookEntry reads one registered hook; false for one the step command
// would not print.
func hookEntry(raw any, when, step string) (Hook, bool) {
	e, _ := raw.(map[string]any)
	str := func(key string) string { s, _ := e[key].(string); return strings.TrimSpace(s) }
	command := str("command")
	skill, ok := commandSkill(command)
	if !ok || e["enabled"] == false {
		return Hook{}, false
	}
	if c, set := e["condition"]; set && c != nil && c != "" {
		return Hook{}, false
	}
	ext := str("extension")
	if !extensionID.MatchString(ext) {
		ext = strings.Split(command, ".")[1]
	}
	optional, isBool := e["optional"].(bool)
	return Hook{Extension: ext, Command: command, Skill: skill, Optional: optional || !isBool, Prompt: str("prompt"), Description: str("description"), When: when, Step: step}, true
}

// CommandSets lists the installed extensions in dir that register no
// hooks, with their commands, in the order extensions.yml installs them.
func CommandSets(dir string) []CommandSet {
	_, installed := InstalledExtensions(dir)
	t := openTree(dir)
	defer t.close()
	var out []CommandSet
	for _, e := range installed {
		m, ok := readManifest(t.root, path.Join(".specify/extensions", e.ID, "extension.yml"), maxFileBytes)
		if !ok || len(m.Hooks) > 0 {
			continue
		}
		set := CommandSet{ID: e.ID, Name: e.Name, NewThread: slices.Contains(m.Tags, "workflow")}
		for _, raw := range m.Provides.Commands {
			c, _ := raw.(map[string]any)
			name, _ := c["name"].(string)
			desc, _ := c["description"].(string)
			if skill, ok := commandSkill(name); ok && len(set.Commands) < maxSetCommands {
				set.Commands = append(set.Commands, ExtensionCommand{Command: name, Skill: skill, Description: strings.TrimSpace(desc)})
			}
		}
		if len(set.Commands) > 0 {
			out = append(out, set)
		}
	}
	return out
}

// AddHooks counts each step's hooks and those that ran (ran holds
// "<step>:<skill>" for each hook skill a Thread loaded during or after a
// step), and lists in Offered the optional hooks at the current boundary:
// after the last step done, then before the current one, each skill once,
// leaving out those that ran there.
func (f *Feature) AddHooks(hooks []Hook, ran []string) {
	if f == nil {
		return
	}
	for i := range f.Steps {
		var skills []string
		for _, h := range hooks {
			if h.Step == f.Steps[i].ID && !slices.Contains(skills, h.Skill) {
				skills = append(skills, h.Skill)
			}
		}
		f.Steps[i].Hooks = len(skills)
		f.Steps[i].HooksRan = 0
		for _, s := range skills {
			if slices.Contains(ran, f.Steps[i].ID+":"+s) {
				f.Steps[i].HooksRan++
			}
		}
	}
	end := indexStep(f.Steps, f.Current)
	if end < 0 {
		end = len(f.Steps)
	}
	prev := ""
	for i := end - 1; i >= 0; i-- {
		if f.Steps[i].State == StateDone {
			prev = f.Steps[i].ID
			break
		}
	}
	f.Offered = nil
	add := func(when, step string) {
		for _, h := range hooks {
			if step == "" || h.When != when || h.Step != step || !h.Optional ||
				slices.ContainsFunc(f.Offered, func(o Hook) bool { return o.Skill == h.Skill }) ||
				slices.Contains(ran, prev+":"+h.Skill) || slices.Contains(ran, f.Current+":"+h.Skill) {
				continue
			}
			f.Offered = append(f.Offered, h)
		}
	}
	add("after", prev)
	add("before", f.Current)
}

// HookStep is the step a hook skill that loads now counts for: the step
// whose skill the running turn loaded (stepSkill), else the last step the
// Thread ran. False for a skill that is no extension's, or with no step.
func HookStep(skill, stepSkill string, ran []string) (string, bool) {
	rest, ok := strings.CutPrefix(skill, "speckit-")
	if !ok || !strings.Contains(rest, "-") {
		return "", false
	}
	if step, ok := SkillStep(stepSkill); ok && strings.HasPrefix(stepSkill, "speckit-") {
		return step, true
	}
	if len(ran) == 0 {
		return "", false
	}
	return ran[len(ran)-1], true
}
