package store

import (
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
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
// repository path with a valid name, sorted and without duplicates.
func dropInvalidBranches(cfg *Config) {
	for repo, names := range cfg.WebBranches {
		kept := slices.DeleteFunc(slices.Clone(names), func(n string) bool { return !ValidMadeBranch(n) })
		slices.Sort(kept)
		kept = slices.Compact(kept)
		if !filepath.IsAbs(repo) || hasControlChar(repo) || len(kept) == 0 {
			if len(names) > 0 {
				log.Warn("dropping invalid recorded branches", "count", len(names))
			}
			delete(cfg.WebBranches, repo)
			continue
		}
		if len(kept) != len(names) {
			log.Warn("dropping invalid recorded branches", "count", len(names)-len(kept))
		}
		cfg.WebBranches[repo] = kept
	}
	if len(cfg.WebBranches) == 0 {
		cfg.WebBranches = nil
	}
}
