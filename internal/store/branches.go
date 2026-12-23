package store

import (
	"path/filepath"
	"slices"
	"strings"
)

// DefaultBranchPrefix starts the branches uam makes for Threads unless the
// owner sets another (WebSettings.BranchPrefix).
const DefaultBranchPrefix = "uam/"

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
}
