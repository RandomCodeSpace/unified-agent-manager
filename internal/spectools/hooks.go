package spectools

import (
	"errors"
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
var (
	extensionCommand = regexp.MustCompile(`^speckit\.[a-z0-9][a-z0-9-]{0,127}\.[a-z0-9][a-z0-9-]{0,63}$`)
	extensionSkill   = regexp.MustCompile(`^speckit-[a-z0-9][a-z0-9-]{0,192}$`)
)

// maxHooks caps the hooks read, maxSetCommands one set's commands and
// maxHookText a prompt or description, in runes. maxYAMLNodes caps the
// nodes of a document UAM decodes, each alias counted as what it expands
// to.
const (
	maxHooks       = 256
	maxSetCommands = 64
	maxHookText    = 500
	maxYAMLNodes   = 50_000
)

// decodeYAML decodes b into v, refusing a document whose aliases would
// expand it past maxYAMLNodes. Every YAML file UAM reads from a Project or
// an org source goes through it.
func decodeYAML(b []byte, v any) error {
	var doc yaml.Node
	if err := yaml.Unmarshal(b, &doc); err != nil {
		return err
	}
	// An empty document decodes to nothing, as yaml.Unmarshal leaves it.
	if doc.Kind == 0 {
		return nil
	}
	budget := maxYAMLNodes
	if !withinBudget(&doc, &budget) {
		return errors.New("the document is too large once its aliases are expanded")
	}
	return doc.Decode(v)
}

func withinBudget(n *yaml.Node, budget *int) bool {
	if *budget--; *budget < 0 {
		return false
	}
	if n.Kind == yaml.AliasNode && n.Alias != nil {
		return withinBudget(n.Alias, budget)
	}
	for _, c := range n.Content {
		if !withinBudget(c, budget) {
			return false
		}
	}
	return true
}

// clip trims s and keeps its first maxHookText runes.
func clip(s string) string {
	s = strings.TrimSpace(s)
	if r := []rune(s); len(r) > maxHookText {
		return strings.TrimSpace(string(r[:maxHookText])) + "…"
	}
	return s
}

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
	if decodeYAML([]byte(text), &doc) != nil {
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
	return Hook{Extension: ext, Command: command, Skill: skill, Optional: optional || !isBool, Prompt: clip(str("prompt")), Description: clip(str("description")), When: when, Step: step}, true
}

// CommandSets lists the installed extensions in dir that register no
// hooks, with their commands, in the order extensions.yml installs them.
func CommandSets(dir string) []CommandSet {
	_, installed := InstalledExtensions(dir)
	t := openTree(dir)
	defer t.close()
	// The folder may go between the two reads.
	if t == nil {
		return nil
	}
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
				set.Commands = append(set.Commands, ExtensionCommand{Command: name, Skill: skill, Description: clip(desc)})
			}
		}
		if len(set.Commands) > 0 {
			out = append(out, set)
		}
	}
	return out
}

// AddHooks counts each step's hooks, one per phase and skill, and those
// that ran, and lists in Offered the optional hooks at the current
// boundary: after the last step done, then before the current one, each
// skill once. A hook that ran there, at either side of the boundary, is
// not offered. ran holds "<step>:<when>:<skill>" for each hook skill a
// Thread loaded; resolveRan places one loaded inside a step's turn, whose
// when is "".
func (f *Feature) AddHooks(hooks []Hook, ran []string) {
	if f == nil {
		return
	}
	done := resolveRan(hooks, ran)
	for i := range f.Steps {
		var keys []string
		for _, h := range hooks {
			if k := hookKey(h.Step, h.When, h.Skill); h.Step == f.Steps[i].ID && !slices.Contains(keys, k) {
				keys = append(keys, k)
			}
		}
		f.Steps[i].Hooks, f.Steps[i].HooksRan = len(keys), 0
		for _, k := range keys {
			if done[k] {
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
				done[hookKey(prev, "after", h.Skill)] || done[hookKey(f.Current, "before", h.Skill)] {
				continue
			}
			f.Offered = append(f.Offered, h)
		}
	}
	add("after", prev)
	add("before", f.Current)
}

func hookKey(step, when, skill string) string { return step + ":" + when + ":" + skill }

// resolveRan is the set of hooks that ran, as hookKey. An entry without a
// phase, a load inside a step's turn, takes the phase of the step's
// mandatory hook with that skill (before first, as the agent runs it
// first), else the only phase the skill is registered in on the step,
// else after.
func resolveRan(hooks []Hook, ran []string) map[string]bool {
	done := map[string]bool{}
	for _, entry := range ran {
		parts := strings.SplitN(entry, ":", 3)
		if len(parts) != 3 {
			continue
		}
		step, when, skill := parts[0], parts[1], parts[2]
		if when == "" {
			var phases, mandatory []string
			for _, h := range hooks {
				if h.Step == step && h.Skill == skill {
					phases = append(phases, h.When)
					if !h.Optional {
						mandatory = append(mandatory, h.When)
					}
				}
			}
			switch {
			case slices.Contains(mandatory, "before"):
				when = "before"
			case len(mandatory) > 0:
				when = mandatory[0]
			case len(phases) == 1:
				when = phases[0]
			default:
				when = "after"
			}
		}
		done[hookKey(step, when, skill)] = true
	}
	return done
}

// ExtensionSkill reports whether skill is one of a Spec Kit extension's,
// "speckit-<extension>-<command>".
func ExtensionSkill(skill string) bool {
	rest, ok := strings.CutPrefix(skill, "speckit-")
	return ok && strings.Contains(rest, "-") && extensionSkill.MatchString(skill)
}

// HookKey is how a Thread records a hook that ran: its step, its phase
// ("before", "after", or "" when a step's turn loaded it) and its skill.
func HookKey(step, when, skill string) string { return hookKey(step, when, skill) }
