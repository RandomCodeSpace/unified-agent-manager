package spectools

import (
	"encoding/json"
	"fmt"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

// specKitSteps are Spec Kit's steps in order.
var specKitSteps = []Step{
	{ID: "constitution", Label: "Constitution"},
	{ID: "specify", Label: "Specify"},
	{ID: "clarify", Label: "Clarify", Optional: true},
	{ID: "plan", Label: "Plan"},
	{ID: "tasks", Label: "Tasks"},
	{ID: "analyze", Label: "Analyze", Optional: true},
	{ID: "implement", Label: "Implement"},
	{ID: "converge", Label: "Converge"},
}

// SpecKitSteps returns the IDs of Spec Kit's steps, and whether each may
// be skipped.
func SpecKitSteps() map[string]bool {
	out := map[string]bool{}
	for _, s := range specKitSteps {
		out[s.ID] = s.Optional
	}
	return out
}

const constitutionFile = ".specify/memory/constitution.md"

var (
	// placeholder is a token of Spec Kit's constitution template, such as
	// [PROJECT_NAME] or [PRINCIPLE_1_NAME]: every one has an underscore.
	placeholder    = regexp.MustCompile(`\[[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\]`)
	htmlComment    = regexp.MustCompile(`(?s)<!--.*?-->`)
	codeSpan       = regexp.MustCompile("`+[^`]*`+")
	clarification  = regexp.MustCompile(`\[NEEDS CLARIFICATION:\s*([^\]]*)\]`)
	phasePrefix    = regexp.MustCompile(`^Phase\s+\d+:\s*`)
	userStory      = regexp.MustCompile(`^User Story\s+(\d+)\s*[-–—:]\s*`)
	prioritySuffix = regexp.MustCompile(`\s*\(Priority:\s*P\d+\).*$`)
	convergence    = regexp.MustCompile(`^Phase\s+\d+:\s*Convergence\b`)
)

// maxOpen caps the open questions listed.
const maxOpen = 50

// specKitProgress reads the feature in t; base is t's absolute path when
// it is a Project's specs repo folder, whose feature.json may name the
// feature by its absolute path.
func specKitProgress(t *tree, th Thread, newest, base string) *Feature {
	f := &Feature{Steps: append([]Step(nil), specKitSteps...)}
	done := make([]bool, len(f.Steps))
	step := func(id string) *Step { return &f.Steps[indexStep(f.Steps, id)] }

	if text, ok := t.read(constitutionFile); ok {
		c := step("constitution")
		c.Files = []string{constitutionFile}
		if n := placeholders(text); n > 0 {
			c.Summary = plural(n, "placeholder") + " left"
		} else {
			done[0] = true
		}
	}

	f.ID = specKitFeature(t, newest, base)
	if f.ID != "" {
		f.Dir = "specs/" + f.ID
		file := func(name string) string { return f.Dir + "/" + name }
		if spec, ok := t.read(file("spec.md")); ok {
			done[1] = true
			s := step("specify")
			s.Files = []string{file("spec.md")}
			stories, requirements, section := 0, 0, false
			for line := range strings.SplitSeq(spec, "\n") {
				line = strings.TrimSpace(line)
				switch {
				case strings.HasPrefix(line, "### User Story"):
					stories++
				case strings.Contains(line, "**FR-"):
					requirements++
				case line == "## Clarifications":
					section = true
				}
			}
			s.Summary = plural(stories, "user story") + " · " + plural(requirements, "requirement")
			c := step("clarify")
			c.Files = s.Files
			for _, m := range clarification.FindAllStringSubmatch(spec, -1) {
				if len(c.Open) < maxOpen {
					c.Open = append(c.Open, strings.TrimSpace(m[1]))
				}
			}
			open := len(clarification.FindAllStringIndex(spec, -1))
			if open > 0 {
				c.Summary = fmt.Sprintf("%d open in spec.md", open)
				if !t.isFile(file("plan.md")) {
					f.Blockers = append(f.Blockers, Blocker{Kind: "clarifications", Count: open})
				}
			}
			done[2] = open == 0 && (section || contains(th.Ran, "clarify"))
		}
		if t.isFile(file("plan.md")) {
			done[3] = true
			step("plan").Files = []string{file("plan.md")}
		}
		done[5] = contains(th.Ran, "analyze")
		if text, ok := t.read(file("tasks.md")); ok {
			done[4] = true
			all, conv := countTasks(text, parseSpecKitTask, specKitGroup, convergence.MatchString)
			f.Tasks = &all
			main := Tasks{Done: all.Done - conv.Done, Total: all.Total - conv.Total}
			files := []string{file("tasks.md")}
			step("tasks").Files, step("implement").Files, step("converge").Files = files, files, files
			step("tasks").Summary = plural(all.Total, "task")
			step("implement").Summary = fmt.Sprintf("%d of %d tasks", main.Done, main.Total)
			done[6] = main.Total > 0 && main.Done == main.Total
			// Converge loops: Implement does the tasks it appends, and only a
			// run that appends none after they are all ticked ends it.
			done[7] = th.Converged && conv.Done == conv.Total
			if conv.Total > 0 {
				step("converge").Summary = fmt.Sprintf("%d of %d convergence tasks", conv.Done, conv.Total)
				f.Convergence = &Tasks{Done: conv.Done, Total: conv.Total}
			}
		}
	}

	f.Complete = settle(f, done, th.Skipped, func(s Step) bool { return s.Optional })
	if f.Current != "" {
		i := indexStep(f.Steps, f.Current)
		s := f.Steps[i]
		f.Next = &Next{Step: s.ID, Command: "/speckit-" + s.ID, Label: "Run " + s.Label}
		if c := f.Convergence; s.ID == "converge" && c != nil && c.Done < c.Total {
			// The convergence tasks are Implement's to do.
			f.Next = &Next{Step: "implement", Command: "/speckit-implement", Label: "Run Implement"}
		}
		if s.Optional && i+1 < len(f.Steps) {
			f.Next.SkipTo = f.Steps[i+1].ID
		}
	}
	return f
}

// placeholders counts the template tokens left in a constitution, outside
// HTML comments and code spans; a token followed by ( or [ is a link.
func placeholders(text string) int {
	text = codeSpan.ReplaceAllString(htmlComment.ReplaceAllString(text, ""), "")
	n := 0
	for _, m := range placeholder.FindAllStringIndex(text, -1) {
		if m[1] == len(text) || text[m[1]] != '(' && text[m[1]] != '[' {
			n++
		}
	}
	return n
}

// specKitFeature is the active feature's folder name under specs/:
// .specify/feature.json's feature_directory when it names one, else newest,
// the one modified last. An absolute feature_directory counts only below
// base, a specs repo folder; "" refuses every absolute one.
func specKitFeature(t *tree, newest, base string) string {
	if text, ok := t.read(".specify/feature.json"); ok {
		var v struct {
			Dir string `json:"feature_directory"`
		}
		err := json.Unmarshal([]byte(text), &v)
		if err == nil && filepath.IsAbs(v.Dir) && base != "" {
			if rel, relErr := filepath.Rel(base, filepath.Clean(v.Dir)); relErr == nil && filepath.IsLocal(rel) {
				v.Dir = rel
			}
		}
		if err == nil && v.Dir != "" && !filepath.IsAbs(v.Dir) {
			p := path.Clean(filepath.ToSlash(v.Dir))
			if name, ok := strings.CutPrefix(p, "specs/"); ok && name != "" && !strings.Contains(name, "/") && name != ".." && t.isDir(p) {
				return name
			}
		}
	}
	return newest
}

// specKitGroup names a tasks.md phase: "Phase 3: User Story 1 - Export a
// month (Priority: P1) 🎯 MVP" is "US1 Export a month".
func specKitGroup(heading string) string {
	h := phasePrefix.ReplaceAllString(heading, "")
	if m := userStory.FindStringSubmatch(h); m != nil {
		h = "US" + m[1] + " " + h[len(m[0]):]
	}
	return strings.TrimSpace(prioritySuffix.ReplaceAllString(h, ""))
}

func plural(n int, noun string) string {
	if n == 1 {
		return "1 " + noun
	}
	if strings.HasSuffix(noun, "y") {
		noun = strings.TrimSuffix(noun, "y") + "ie"
	}
	return fmt.Sprintf("%d %ss", n, noun)
}

// testWord marks a test task, or a tasks.md heading over test tasks.
var testWord = regexp.MustCompile(`(?i)\btests?\b`)

// TaskKinds reports whether the tasks.md of the Spec Kit feature in
// featureDir, relative to dir, has test tasks (a task, or the heading over
// it, names a test) and parallel tasks (marked [P]). Both false when there
// is no tasks.md.
func TaskKinds(dir, featureDir string) (test, parallel bool) {
	t := openTree(dir)
	defer t.close()
	text, ok := t.read(path.Join(featureDir, "tasks.md"))
	if !ok {
		return false, false
	}
	heading := ""
	for line := range strings.SplitSeq(text, "\n") {
		if strings.HasPrefix(line, "#") {
			heading = line
			continue
		}
		if task, _ := parseSpecKitTask(line); !task {
			continue
		}
		test = test || testWord.MatchString(line) || testWord.MatchString(heading)
		parallel = parallel || strings.Contains(line, "[P]")
	}
	return test, parallel
}
