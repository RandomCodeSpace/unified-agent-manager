// Package spectools reads Spec Kit (github/spec-kit) and OpenSpec
// (Fission-AI/OpenSpec) set-ups and progress from a folder's files. It runs
// nothing and keeps nothing: every call reads the folder again, and no read
// leaves it.
package spectools

import (
	"os"
	"path"
	"strings"
	"time"
)

// The tools.
const (
	SpecKit  = "speckit"
	OpenSpec = "openspec"
)

// The problems a configured tool can have; Tool.Problem holds the first
// that applies, in this order.
const (
	// ProblemCLIMissing: OpenSpec's skills call its CLI, which is not on PATH.
	ProblemCLIMissing = "cli_missing"
	// ProblemNotForCopilot: no skill Copilot loads is installed.
	ProblemNotForCopilot = "not_for_copilot"
	// ProblemStoreElsewhere: OpenSpec's config keeps specs in a store
	// outside the folder, which is never read.
	ProblemStoreElsewhere = "store_elsewhere"
)

// LookPathFunc finds a command on PATH, as exec.LookPath does.
type LookPathFunc func(file string) (string, error)

// Status is what Detect found.
type Status struct {
	// Tool is the configured tool a Thread uses; "" when none is. When both
	// are, the one whose newest feature or change was modified last.
	Tool  string `json:"tool"`
	Tools []Tool `json:"tools"`

	// noFolder: the folder could not be opened, so nothing can be set up.
	noFolder bool
	// config is OpenSpec's config.yaml, for Progress.
	config openSpecConfig
	// specs is the Project's specs repo folder, nil for specs in the
	// folder; inSpecs lists the tools Progress reads there.
	specs   *Specs
	inSpecs map[string]bool
}

// Specs is a Project's own folder in a specs repo: a separate git
// checkout, maybe shared by several Projects. Dir, its absolute path,
// holds Spec Kit's .specify/ and specs/, and the OpenSpec store StoreID.
// Label names it for the owner, such as team-specs/ledger-app.
type Specs struct {
	// Repo is the specs repo; Dir is the Project's folder in it, read
	// through Repo (openSpecsTree), "" when it cannot be read now.
	Repo    string
	Dir     string
	StoreID string
	Label   string
}

// Tool is one tool's set-up in the folder.
type Tool struct {
	Tool          string `json:"tool"`
	Label         string `json:"label"`
	Configured    bool   `json:"configured"`
	CLI           CLI    `json:"cli"`
	CopilotSkills bool   `json:"copilot_skills"`
	Problem       string `json:"problem"`
	// Version is the tool version the folder was set up with, "" when
	// unknown; Supported is the range UAM reads, such as "1.x".
	Version   string `json:"version"`
	Supported string `json:"supported"`
	// CanSetup: the folder opened, the CLI is on PATH, the tool is not
	// configured and the owner did not turn the offer off for the Project
	// (Offer).
	CanSetup bool   `json:"can_setup"`
	Setup    *Setup `json:"setup,omitempty"`
	// Specs is the specs repo folder the tool's specs are in, such as
	// team-specs/ledger-app; "" when they are in the Project's folder.
	Specs string `json:"specs,omitempty"`
	// Skills are the names of the tool's skills found.
	Skills []string `json:"-"`

	// newest is the feature or change folder modified last, and when.
	newest     string
	newestTime time.Time
}

// CLI is the tool's command on PATH.
type CLI struct {
	Found bool   `json:"found"`
	Path  string `json:"path,omitempty"`
}

// Setup previews what setting the tool up in the folder runs and adds.
// Mode is "init" for a folder without the tool, or "add_copilot" to add
// Copilot skills to a Spec Kit set up for another agent. Kind is "new"
// when the folder holds nothing but dotfiles, a README and a LICENSE,
// otherwise "existing".
type Setup struct {
	Mode      string   `json:"mode"`
	Kind      string   `json:"kind"`
	Command   string   `json:"command"`
	Adds      []string `json:"adds"`
	FirstStep string   `json:"first_step,omitempty"`
	// OrgFiles are the org files an init adds first (PreviewOrgFiles).
	OrgFiles []OrgFile `json:"org_files,omitempty"`
	// Store is the OpenSpec store an init registers the Project's specs
	// repo folder as, before it runs Command in the Project's folder.
	Store string `json:"store,omitempty"`
}

// The set-up commands, as the CLIs of Spec Kit v1.5.1 and OpenSpec v2.4.1
// take them.
const (
	SpecKitInit       = "specify init --here --force --non-interactive --integration copilot --script sh"
	SpecKitAddCopilot = "specify integration install copilot --force"
	OpenSpecInit      = "openspec init --tools github-copilot --scope project --no-copilot-cloud --no-animation"
)

// skillDirs are the project skill folders Copilot loads.
var skillDirs = []string{".github/skills", ".claude/skills", ".agents/skills"}

// Detect reads dir's Spec Kit and OpenSpec set-ups and looks their CLIs up
// with look. Cheap: a few Lstat calls and small reads. A folder that cannot
// be opened offers no set-up.
func Detect(dir string, look LookPathFunc) Status { return DetectIn(dir, nil, look) }

// DetectIn is Detect for a Project whose specs go to specs; nil is Detect.
// Spec Kit is read in specs.Dir only. OpenSpec's config is read in dir;
// its changes are read in specs.Dir when the config's store is
// specs.StoreID. Every read stays in one of the two folders.
func DetectIn(dir string, specs *Specs, look LookPathFunc) Status {
	return DetectEnabled(dir, specs, look, nil)
}

// DetectEnabled is DetectIn for the tools enabled reports; nil reads both.
// A tool left out is not read and is not in Tools, so it is never the
// Thread's tool, however recent its files.
func DetectEnabled(dir string, specs *Specs, look LookPathFunc, enabled func(tool string) bool) Status {
	if enabled == nil {
		enabled = func(string) bool { return true }
	}
	t := openTree(dir)
	defer t.close()
	sk := t
	if specs != nil {
		sk = openSpecsTree(specs)
		defer sk.close()
	}
	st := Status{Tools: []Tool{}, noFolder: t == nil, specs: specs, inSpecs: map[string]bool{}}
	var speckit, openspec Tool
	if enabled(SpecKit) {
		speckit = detectSpecKit(sk, look)
		checkVersion(sk, &speckit)
		if specs != nil {
			st.inSpecs[SpecKit] = true
			speckit.Specs = specs.Label
			if setup := speckit.Setup; setup != nil {
				setup.Adds = inFolder(setup.Adds, specs.Label)
			}
		}
		st.Tools = append(st.Tools, speckit)
	}
	if enabled(OpenSpec) {
		cfg, hasConfig := readConfig(t)
		st.config = cfg
		store := specs != nil && specs.StoreID != "" && cfg.storeID() == specs.StoreID
		changes := t
		if store {
			changes = sk
		}
		openspec = detectOpenSpec(t, changes, look, cfg, hasConfig, store)
		checkVersion(t, &openspec)
		if store {
			st.inSpecs[OpenSpec] = true
			openspec.Specs = specs.Label
		} else if specs != nil && !openspec.Configured && openspec.Setup != nil {
			openspec.Specs = specs.Label
			openspec.Setup.Store = specs.StoreID
			openspec.Setup.Adds = []string{"openspec/ in " + specs.Label + "/", "openspec/config.yaml with store: " + specs.StoreID, ".agents/skills/"}
		}
		st.Tools = append(st.Tools, openspec)
	}
	if t == nil {
		for i := range st.Tools {
			st.Tools[i].Setup = nil
		}
	}
	switch {
	case speckit.Configured && openspec.Configured:
		st.Tool = SpecKit
		if openspec.newestTime.After(speckit.newestTime) {
			st.Tool = OpenSpec
		}
	case speckit.Configured:
		st.Tool = SpecKit
	case openspec.Configured:
		st.Tool = OpenSpec
	}
	if speckit.Setup != nil || openspec.Setup != nil {
		kind := folderKind(t)
		for i := range st.Tools {
			if s := st.Tools[i].Setup; s != nil && s.Kind == "" {
				s.Kind = kind
			}
		}
	}
	return st
}

// inFolder names the folder each added path goes to.
func inFolder(adds []string, label string) []string {
	out := make([]string, len(adds))
	for i, a := range adds {
		out[i] = a + " in " + label + "/"
	}
	return out
}

// Offer sets each tool's CanSetup and drops an init preview the owner
// cannot use; dismissed is the Project's "Not in this Project".
func (s *Status) Offer(dismissed bool) {
	for i := range s.Tools {
		t := &s.Tools[i]
		t.CanSetup = !s.noFolder && t.CLI.Found && !t.Configured && !dismissed
		if t.Setup != nil && t.Setup.Mode == "init" && !t.CanSetup {
			t.Setup = nil
		}
	}
}

// Find returns the tool named tool, or nil.
func (s *Status) Find(tool string) *Tool {
	for i := range s.Tools {
		if s.Tools[i].Tool == tool {
			return &s.Tools[i]
		}
	}
	return nil
}

func lookCLI(look LookPathFunc, name string) CLI {
	if look == nil {
		return CLI{}
	}
	p, err := look(name)
	if err != nil || p == "" {
		return CLI{}
	}
	return CLI{Found: true, Path: p}
}

func detectSpecKit(t *tree, look LookPathFunc) Tool {
	tool := Tool{Tool: SpecKit, Label: "Spec Kit", Configured: t.isDir(".specify"), CLI: lookCLI(look, "specify")}
	for _, d := range skillDirs {
		tool.Skills = append(tool.Skills, skillNames(t, d, "speckit-")...)
	}
	agents := false
	for _, e := range t.list(".github/agents") {
		if name := e.Name(); strings.HasPrefix(name, "speckit.") && strings.HasSuffix(name, ".agent.md") && e.Type().IsRegular() {
			agents = true
		}
	}
	tool.CopilotSkills = len(tool.Skills) > 0 || agents
	if tool.Configured {
		tool.newest, tool.newestTime = t.newest("specs")
		if !tool.CopilotSkills {
			tool.Problem = ProblemNotForCopilot
			if tool.CLI.Found {
				tool.Setup = &Setup{Mode: "add_copilot", Kind: "existing", Command: SpecKitAddCopilot, Adds: []string{".github/skills/ (9 skills)"}}
			}
		}
	} else if tool.CLI.Found {
		tool.Setup = &Setup{Mode: "init", Command: SpecKitInit, Adds: []string{".specify/", ".github/skills/ (9 skills)"}, FirstStep: "constitution"}
	}
	return tool
}

// detectOpenSpec reads OpenSpec's set-up in t, and its changes in os: t
// itself, or the specs repo folder that is the config's store (store).
func detectOpenSpec(t, changes *tree, look LookPathFunc, cfg openSpecConfig, hasConfig, store bool) Tool {
	tool := Tool{Tool: OpenSpec, Label: "OpenSpec", CLI: lookCLI(look, "openspec")}
	tool.Configured = hasConfig || t.isDir("openspec/specs") || t.isDir("openspec/changes")
	for _, d := range skillDirs {
		tool.Skills = append(tool.Skills, skillNames(t, d, "openspec")...)
	}
	// The user's own skills matter only to a configured OpenSpec.
	if home, err := os.UserHomeDir(); err == nil && tool.Configured {
		h := openTree(home)
		tool.Skills = append(tool.Skills, skillNames(h, ".agents/skills", "openspec")...)
		h.close()
	}
	tool.CopilotSkills = len(tool.Skills) > 0
	if !tool.Configured {
		if tool.CLI.Found {
			tool.Setup = &Setup{Mode: "init", Command: OpenSpecInit, Adds: []string{"openspec/", ".github/skills/"}, FirstStep: "explore"}
		}
		return tool
	}
	tool.newest, tool.newestTime = changes.newest(changesDir, "archive")
	switch {
	case !tool.CLI.Found:
		tool.Problem = ProblemCLIMissing
	case !tool.CopilotSkills:
		tool.Problem = ProblemNotForCopilot
	case cfg.Store != nil && !store:
		tool.Problem = ProblemStoreElsewhere
	}
	return tool
}

// skillNames lists the skills in folder dir whose names start with prefix
// and that have a SKILL.md, without duplicates.
func skillNames(t *tree, dir, prefix string) []string {
	var out []string
	for _, name := range t.dirs(dir) {
		if strings.HasPrefix(name, prefix) && t.isFile(path.Join(dir, name, "SKILL.md")) {
			out = append(out, name)
		}
	}
	return out
}

// folderKind is "new" when the folder holds only dotfiles, READMEs and
// LICENSEs, otherwise "existing".
func folderKind(t *tree) string {
	for _, e := range t.list(".") {
		name := strings.ToUpper(e.Name())
		if strings.HasPrefix(name, ".") || strings.HasPrefix(name, "README") || strings.HasPrefix(name, "LICENSE") {
			continue
		}
		return "existing"
	}
	return "new"
}
