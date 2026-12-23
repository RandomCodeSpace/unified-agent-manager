package store

import (
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// DefaultBranchPrefix starts the branches uam makes for Threads unless the
// owner sets another (WebSettings.BranchPrefix).
const DefaultBranchPrefix = "uam/"

// WebRemoteBranch is a branch uam made and deleted in the repository whose
// common git directory is Repo, while its copy on origin is still to go
// (Config.WebRemoteBranches).
type WebRemoteBranch struct {
	Repo   string `json:"repo"`
	Branch string `json:"branch"`
	// Head is the commit that was deleted here. The copy goes only at it.
	Head string `json:"head,omitempty"`
	// At is when the branch was deleted here, Tries how often a deletion
	// failed, and Next when it is due again.
	At    time.Time `json:"at"`
	Tries int       `json:"tries,omitempty"`
	Next  time.Time `json:"next,omitzero"`
	// Refused is why it stays. With no Next it is only tried again when the
	// owner asks.
	Refused string `json:"refused,omitempty"`
}

// ValidMadeBranch reports whether name can be a branch uam recorded
// (Config.WebBranches): a git branch name that is no option and no pattern.
func ValidMadeBranch(name string) bool {
	return name != "" && len(name) <= 255 && !strings.HasPrefix(name, "-") && !strings.HasPrefix(name, "/") && !strings.HasSuffix(name, "/") &&
		!strings.Contains(name, "..") && !strings.Contains(name, "//") && !strings.Contains(name, "@{") &&
		!strings.ContainsAny(name, " ~^:?*[\\") && !hasControlChar(name)
}

// dropInvalidBranches keeps, of the recorded branches, those of an absolute
// repository path with a valid name, sorted and without duplicates. The others
// are set aside.
func dropInvalidBranches(cfg *Config, a *aside) {
	for repo, names := range cfg.WebBranches {
		known := filepath.IsAbs(repo) && !hasControlChar(repo)
		var valid []string
		for _, name := range slices.Compact(slices.Sorted(slices.Values(names))) {
			if known && ValidMadeBranch(name) {
				valid = append(valid, name)
			} else {
				a.keepItem("saved branch name", "invalid repository or name", jsonString(name), "web_branches", repo)
			}
		}
		if len(valid) == 0 {
			delete(cfg.WebBranches, repo)
			continue
		}
		cfg.WebBranches[repo] = valid
	}
	if len(cfg.WebBranches) == 0 {
		cfg.WebBranches = nil
	}
	// One that is not sound is only a branch that stays on origin.
	cfg.WebRemoteBranches = slices.DeleteFunc(cfg.WebRemoteBranches, func(r WebRemoteBranch) bool {
		return !filepath.IsAbs(r.Repo) || hasControlChar(r.Repo) || !ValidMadeBranch(r.Branch)
	})
}
