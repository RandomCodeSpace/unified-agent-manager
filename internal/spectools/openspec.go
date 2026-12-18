package spectools

import (
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	changesDir = "openspec/changes"
	archiveDir = changesDir + "/archive"
	// maxFiles caps the files listed for one step.
	maxFiles = 20
	// maxCapabilities caps the capabilities counted in one change.
	maxCapabilities = 100
	// maxArtifacts caps the artifacts read of a schema.
	maxArtifacts = 32
)

// openSpecConfig is what UAM reads of openspec/config.yaml.
type openSpecConfig struct {
	Schema string `yaml:"schema"`
	Store  any    `yaml:"store"`
}

// schemaFile is what UAM reads of a schema.yaml or a change's .openspec.yaml.
type schemaFile struct {
	Schema    string `yaml:"schema"`
	Artifacts []struct {
		ID        string `yaml:"id"`
		Generates string `yaml:"generates"`
	} `yaml:"artifacts"`
	Apply *struct {
		Tracks *string `yaml:"tracks"`
	} `yaml:"apply"`
}

type artifact struct{ id, generates string }

// specDriven is OpenSpec's built-in spec-driven schema.
var specDriven = []artifact{{"proposal", "proposal.md"}, {"specs", "specs/**/*.md"}, {"design", "design.md"}, {"tasks", "tasks.md"}}

var (
	changeName   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
	openSpecTask = regexp.MustCompile(`^\d+\.\s*`)
	deltaHeading = regexp.MustCompile(`^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\s*$`)
	requirement  = regexp.MustCompile("^\\s*(?:[-*+]\\s*)?`?###\\s*Requirement:")
	renameFrom   = regexp.MustCompile(`^\s*[-*+]?\s*FROM:`)
	archiveDate  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}-`)
)

// storeID is the config's store id, from store: <id> or
// store: {id: <id>}; "" for none or any other value.
func (c openSpecConfig) storeID() string {
	switch v := c.Store.(type) {
	case string:
		return v
	case map[string]any:
		id, _ := v["id"].(string)
		return id
	}
	return ""
}

func readConfig(t *tree) (openSpecConfig, bool) {
	var cfg openSpecConfig
	for _, name := range []string{"openspec/config.yaml", "openspec/config.yml"} {
		if text, ok := t.read(name); ok {
			_ = decodeYAML([]byte(text), &cfg)
			return cfg, true
		}
	}
	return cfg, false
}

// openSpecProgress reads the Thread's change, else newest, the change
// modified last; cfg is the Project's config.yaml.
func openSpecProgress(t *tree, th Thread, skills []string, cfg openSpecConfig, newest string) *Feature {
	f := &Feature{}
	dir := ""
	if changeName.MatchString(th.Change) && th.Change != "archive" {
		if t.isDir(changesDir + "/" + th.Change) {
			f.ID, dir = th.Change, changesDir+"/"+th.Change
		} else if a := archived(t, th.Change); a != "" {
			f.ID, dir, f.Archived = th.Change, archiveDir+"/"+a, true
		}
	}
	if f.ID == "" {
		if newest != "" && t.isDir(changesDir+"/"+newest) {
			f.ID, dir = newest, changesDir+"/"+newest
		}
	}
	f.Dir = dir

	artifacts, tracks := openSpecSchema(t, dir, cfg)
	done := make([]bool, 0, len(artifacts)+2)
	for _, a := range artifacts {
		s := Step{ID: a.id, Label: label(a.id)}
		var files []string
		if dir != "" {
			if strings.ContainsAny(a.generates, "*?[") {
				files = t.glob(dir, a.generates, maxFiles)
			} else if p := path.Join(dir, a.generates); t.isFile(p) {
				files = []string{p}
			}
		}
		s.Files = files
		f.Steps = append(f.Steps, s)
		done = append(done, len(files) > 0)
	}
	apply := Step{ID: "apply", Label: "Apply"}
	applied := contains(th.Ran, "apply")
	if dir != "" && tracks != "" {
		if text, ok := t.read(path.Join(dir, tracks)); ok {
			all, _ := countTasks(text, parseTask, func(h string) string { return openSpecTask.ReplaceAllString(h, "") }, nil)
			f.Tasks = &all
			apply.Files = []string{path.Join(dir, tracks)}
			apply.Summary = fmt.Sprintf("%d of %d tasks", all.Done, all.Total)
			applied = all.Total > 0 && all.Done == all.Total
		}
	}
	// An archived change was applied, whatever its tasks say.
	applied = applied || f.Archived
	f.Steps = append(f.Steps, apply, Step{ID: "archive", Label: "Archive"})
	done = append(done, applied, f.Archived)
	if dir != "" {
		f.Deltas = deltas(t, dir)
	}
	if i := indexStep(f.Steps, "specs"); i >= 0 && len(f.Deltas) > 0 {
		f.Steps[i].Summary = plural(len(f.Deltas), "capability")
	}

	isArtifact := func(s Step) bool { return s.ID != "apply" && s.ID != "archive" }
	f.Complete = settle(f, done, nil, isArtifact)
	if f.Current != "" {
		s := f.Steps[indexStep(f.Steps, f.Current)]
		f.Next = &Next{Step: s.ID, Label: "Run " + s.Label}
		switch {
		case s.ID == "apply":
			f.Next.Command = "/openspec-apply-change " + f.ID
		case s.ID == "archive":
			f.Next.Command = "/openspec-archive-change " + f.ID
		case f.ID != "" && slices.Contains(skills, "openspec-continue-change"):
			f.Next.Command = "/openspec-continue-change " + f.ID
		default:
			f.Next.Command = "/openspec-propose"
		}
	}
	return f
}

// archived returns the folder under changes/archive that holds change id
// ("2026-01-02-<id>"), the last by name; "" when none.
func archived(t *tree, id string) string {
	best := ""
	for _, name := range t.dirs(archiveDir) {
		if d := archiveDate.FindString(name); d != "" && name[len(d):] == id && name > best {
			best = name
		}
	}
	return best
}

// openSpecSchema returns the artifacts of the change in dir and the tasks
// file apply tracks: the schema the change names, else the one config.yaml
// names, read from openspec/schemas/<name>/schema.yaml when the Project has
// one, else the built-in spec-driven. It reads at most maxArtifacts.
func openSpecSchema(t *tree, dir string, cfg openSpecConfig) ([]artifact, string) {
	name := cfg.Schema
	if dir != "" {
		if text, ok := t.read(dir + "/.openspec.yaml"); ok {
			var meta schemaFile
			if decodeYAML([]byte(text), &meta) == nil && meta.Schema != "" {
				name = meta.Schema
			}
		}
	}
	if name == "" {
		name = "spec-driven"
	}
	if changeName.MatchString(name) {
		if text, ok := t.read("openspec/schemas/" + name + "/schema.yaml"); ok {
			var s schemaFile
			if decodeYAML([]byte(text), &s) == nil && len(s.Artifacts) > 0 {
				var out []artifact
				for _, a := range s.Artifacts[:min(len(s.Artifacts), maxArtifacts)] {
					if a.ID != "" && a.Generates != "" && !path.IsAbs(a.Generates) && !strings.Contains(a.Generates, "..") {
						out = append(out, artifact{a.ID, a.Generates})
					}
				}
				tracks := ""
				if s.Apply != nil && s.Apply.Tracks != nil && !path.IsAbs(*s.Apply.Tracks) && !strings.Contains(*s.Apply.Tracks, "..") {
					tracks = *s.Apply.Tracks
				}
				if len(out) > 0 {
					return out, tracks
				}
			}
		}
	}
	return specDriven, "tasks.md"
}

// deltas counts each capability's requirement changes in the change's
// specs/<capability>/spec.md, where a capability path may hold folders: requirement headers under ADDED, MODIFIED and
// REMOVED Requirements, and FROM: lines under RENAMED.
func deltas(t *tree, dir string) []Delta {
	var out []Delta
	files := t.glob(dir+"/specs", "**/spec.md", maxCapabilities)
	slices.Sort(files)
	for _, file := range files {
		capability, ok := strings.CutSuffix(strings.TrimPrefix(file, dir+"/specs/"), "/spec.md")
		if !ok {
			continue
		}
		text, ok := t.read(file)
		if !ok {
			continue
		}
		d := Delta{Capability: capability}
		section := ""
		for line := range strings.SplitSeq(text, "\n") {
			line = strings.TrimRight(line, "\r")
			if m := deltaHeading.FindStringSubmatch(line); m != nil {
				section = m[1]
				continue
			}
			if strings.HasPrefix(line, "## ") {
				section = ""
				continue
			}
			switch {
			case section == "ADDED" && requirement.MatchString(line):
				d.Added++
			case section == "MODIFIED" && requirement.MatchString(line):
				d.Modified++
			case section == "REMOVED" && requirement.MatchString(line):
				d.Removed++
			case section == "RENAMED" && renameFrom.MatchString(line):
				d.Renamed++
			}
		}
		out = append(out, d)
	}
	return out
}

func label(id string) string {
	if id == "" {
		return ""
	}
	words := strings.FieldsFunc(id, func(r rune) bool { return r == '-' || r == '_' })
	if len(words) == 0 {
		return id
	}
	s := strings.Join(words, " ")
	r, size := utf8.DecodeRuneInString(s)
	return string(unicode.ToUpper(r)) + s[size:]
}
