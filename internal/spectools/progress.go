package spectools

import (
	"regexp"
	"strings"
)

// Thread is what a Thread holds about its spec workflow: its pinned
// OpenSpec change, and the steps it ran or the owner skipped.
type Thread struct {
	Change  string
	Ran     []string
	Skipped []string
	// Converged is set once a Spec Kit Converge run appended no task after
	// every convergence task was ticked: the feature's last step is done.
	Converged bool
}

// Feature is the progress of a Spec Kit feature or an OpenSpec change.
type Feature struct {
	// ID is the feature or change folder's name; "" before the first one.
	ID string `json:"id"`
	// Dir is the folder, relative to the Thread's folder, or with Specs
	// set to the Project's specs repo folder, as Files are.
	Dir string `json:"dir"`
	// Specs names the specs repo folder the feature is in, such as
	// team-specs/ledger-app; "" when it is in the Thread's folder.
	Specs string `json:"specs,omitempty"`
	// Current is the first step neither done nor skipped; "" when complete.
	Current string `json:"current"`
	// Running is set while a turn runs one of the tool's skills.
	Running  bool      `json:"running"`
	Steps    []Step    `json:"steps"`
	Next     *Next     `json:"next,omitempty"`
	Blockers []Blocker `json:"blockers,omitempty"`
	Tasks    *Tasks    `json:"tasks,omitempty"`
	// Convergence counts the tasks Spec Kit's Converge appended, in all;
	// absent when it appended none.
	Convergence *Tasks  `json:"convergence,omitempty"`
	Deltas      []Delta `json:"deltas,omitempty"`
	Complete    bool    `json:"complete"`
	// Archived marks an OpenSpec change under changes/archive.
	Archived bool `json:"archived,omitempty"`
	// Offered are the optional extension hooks at the current step
	// boundary (AddHooks); RunningHook is the hook skill the running turn
	// loaded after its step's skill. Both only with extension steps shown.
	Offered     []Hook `json:"offered,omitempty"`
	RunningHook string `json:"running_hook,omitempty"`
}

// The step states.
const (
	StateDone    = "done"
	StateCurrent = "current"
	StateRunning = "running"
	StatePending = "pending"
	StateSkipped = "skipped"
)

// Step is one workflow step. Files are relative to the Thread's folder;
// Open lists the questions still open in the spec (Spec Kit's clarify).
type Step struct {
	ID       string   `json:"id"`
	Label    string   `json:"label"`
	State    string   `json:"state"`
	Optional bool     `json:"optional,omitempty"`
	Summary  string   `json:"summary,omitempty"`
	Files    []string `json:"files,omitempty"`
	Open     []string `json:"open,omitempty"`
	// Hooks counts the extension hooks registered on the step, each skill
	// once, and HooksRan those the Thread ran (AddHooks).
	Hooks    int `json:"hooks,omitempty"`
	HooksRan int `json:"hooks_ran,omitempty"`
}

// Next is the step to run next: Command is the tool's own skill command.
// SkipTo, for an optional step, is the step after it.
type Next struct {
	Step    string `json:"step"`
	Command string `json:"command"`
	Label   string `json:"label"`
	SkipTo  string `json:"skip_to,omitempty"`
}

// Blocker is something open that holds the current step back.
type Blocker struct {
	Kind  string `json:"kind"`
	Count int    `json:"count"`
}

// Tasks counts a tasks file's checkboxes, in all and by group.
type Tasks struct {
	Done   int         `json:"done"`
	Total  int         `json:"total"`
	Groups []TaskGroup `json:"groups,omitempty"`
}

// TaskGroup is one heading's tasks.
type TaskGroup struct {
	Title string `json:"title"`
	Done  int    `json:"done"`
	Total int    `json:"total"`
}

// Delta counts one capability's requirement changes in an OpenSpec change.
type Delta struct {
	Capability string `json:"capability"`
	Added      int    `json:"added"`
	Modified   int    `json:"modified"`
	Removed    int    `json:"removed"`
	Renamed    int    `json:"renamed"`
}

// Progress reads the progress of tool's feature or change in dir for a
// Thread; skill is the tool skill the Thread's running turn loaded last,
// "" when none. Nil when tool is not configured in st.
func Progress(dir string, st Status, tool string, th Thread, skill string) *Feature {
	t := st.Find(tool)
	if t == nil || !t.Configured {
		return nil
	}
	base := ""
	var tr *tree
	if st.inSpecs[tool] {
		base, tr = st.specs.Dir, openSpecsTree(st.specs)
	} else {
		tr = openTree(dir)
	}
	defer tr.close()
	var f *Feature
	if tool == SpecKit {
		f = specKitProgress(tr, th, t.newest, base)
	} else {
		f = openSpecProgress(tr, th, t.Skills, st.config, t.newest)
	}
	if base != "" {
		f.Specs = st.specs.Label
	}
	if t.Problem == ProblemUnsupportedVersion {
		f.Next = nil
	}
	if step, ok := SkillStep(skill); ok && strings.HasPrefix(skill, skillPrefix(tool)) {
		f.Running = true
		i := indexStep(f.Steps, step)
		if i < 0 {
			i = indexStep(f.Steps, f.Current)
		}
		if i >= 0 {
			f.Steps[i].State = StateRunning
		}
	}
	return f
}

func skillPrefix(tool string) string {
	if tool == SpecKit {
		return "speckit-"
	}
	return "openspec-"
}

// SkillStep returns the step a tool skill runs, for a Thread's ran list:
// "speckit-clarify" runs "clarify", "openspec-apply-change" runs "apply".
// False for any other skill, and for a Spec Kit extension's skill, named
// "speckit-<extension>-<command>" (Spec Kit's own commands have no hyphen),
// which an extension's hook runs inside a step's turn.
func SkillStep(skill string) (string, bool) {
	if step, ok := strings.CutPrefix(skill, "speckit-"); ok {
		if step == "" || strings.Contains(step, "-") {
			return "", false
		}
		return step, true
	}
	step, ok := strings.CutPrefix(skill, "openspec-")
	if !ok || step == "" {
		return "", false
	}
	if step == "sync-specs" {
		return "sync", true
	}
	return strings.TrimSuffix(step, "-change"), true
}

// IsSkill reports whether skill is one of Spec Kit's (speckit-*) with
// specKit set, or one of OpenSpec's (openspec*) with openSpec set.
func IsSkill(skill string, specKit, openSpec bool) bool {
	return specKit && strings.HasPrefix(skill, "speckit-") || openSpec && strings.HasPrefix(skill, "openspec")
}

func indexStep(steps []Step, id string) int {
	for i, s := range steps {
		if s.ID == id {
			return i
		}
	}
	return -1
}

// settle sets the state of every step from done, which says which steps
// have their evidence, and the Thread's skipped list. A step that is not
// done is skipped when the owner skipped it, or when it may be passed by
// (optional, or an OpenSpec artifact) and a later step is done. The first
// step left is current. It returns whether every step is done or skipped.
func settle(f *Feature, done []bool, skipped []string, passable func(Step) bool) bool {
	lastDone := -1
	for i, d := range done {
		if d {
			lastDone = i
		}
	}
	f.Current = ""
	for i := range f.Steps {
		s := &f.Steps[i]
		switch {
		case done[i]:
			s.State = StateDone
		case contains(skipped, s.ID) && s.Optional || i < lastDone && passable(*s):
			s.State = StateSkipped
		case f.Current == "":
			s.State = StateCurrent
			f.Current = s.ID
		default:
			s.State = StatePending
		}
	}
	return f.Current == ""
}

// taskLine matches a Markdown task as OpenSpec's task-progress.ts reads it:
// a checkbox with at most one marker under any list marker. Only x or X is
// done.
var taskLine = regexp.MustCompile(`^\s*(?:[-*+]|\d{1,9}[.)])\s*\[(\s*([^\]\s]?)\s*)\]`)

// specKitTask matches a task as Spec Kit's implement command counts it:
// "[ ]", "[x]" or "[X]" after a list bullet and a space, then a space or
// the end of the line.
var specKitTask = regexp.MustCompile(`^\s*[-*+]\s+\[([ xX])\](?:\s|$)`)

// parseSpecKitTask reports whether line is a Spec Kit task and whether it
// is done.
func parseSpecKitTask(line string) (task, done bool) {
	m := specKitTask.FindStringSubmatch(line)
	if m == nil {
		return false, false
	}
	return true, m[1] != " "
}

// parseTask reports whether line is an OpenSpec task and whether it is
// done. A box with a marker followed by ( or [ is a link, not a task.
func parseTask(line string) (task, done bool) {
	m := taskLine.FindStringSubmatchIndex(line)
	if m == nil {
		return false, false
	}
	inner, marker := line[m[2]:m[3]], line[m[4]:m[5]]
	blank := inner != "" && marker == "" // "[ ]": a task even before ( or [
	if end := m[1]; !blank && end < len(line) && (line[end] == '(' || line[end] == '[') {
		return false, false
	}
	return true, marker == "x" || marker == "X"
}

// countTasks counts the tasks of content, as parse reads them, by its
// level-two headings, named by title. inGroup, when not nil, splits the
// tasks: it gets each heading and the second count holds the tasks under
// headings it accepts.
func countTasks(content string, parse func(string) (bool, bool), title func(string) string, inGroup func(string) bool) (all, split Tasks) {
	var group *TaskGroup
	heading, grouped := "", false
	for line := range strings.SplitSeq(content, "\n") {
		line = strings.TrimRight(line, "\r")
		if h, ok := strings.CutPrefix(line, "## "); ok {
			heading = strings.TrimSpace(h)
			grouped = inGroup != nil && inGroup(heading)
			group = nil
			continue
		}
		task, done := parse(line)
		if !task {
			continue
		}
		if group == nil {
			all.Groups = append(all.Groups, TaskGroup{Title: title(heading)})
			group = &all.Groups[len(all.Groups)-1]
		}
		n := 0
		if done {
			n = 1
		}
		group.Total, group.Done = group.Total+1, group.Done+n
		all.Total, all.Done = all.Total+1, all.Done+n
		if grouped {
			split.Total, split.Done = split.Total+1, split.Done+n
		}
	}
	return all, split
}
