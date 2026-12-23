package store

import (
	"path/filepath"
	"slices"
	"testing"
)

func TestRecordedBranchesRoundTripAndInvalidOnesStayAside(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "config.json"))
	ok(t, err)
	ok(t, s.Update(func(cfg *Config) error {
		cfg.WebBranches = map[string][]string{
			"/repo/.git":  {"feat/b", "feat/a", "feat/a", "-x", "a*b", "a..b", "a b", ""},
			"relative":    {"feat/a"},
			"/empty/.git": {"--"},
		}
		return nil
	}))
	cfg, err := s.Load()
	ok(t, err)
	if len(cfg.WebBranches) != 1 || !slices.Equal(cfg.WebBranches["/repo/.git"], []string{"feat/a", "feat/b"}) {
		t.Fatalf("loaded %v", cfg.WebBranches)
	}
	if n := cfg.Unreadable("web_branches", "/repo/.git"); n != 5 {
		t.Fatalf("%d names aside, want 5", n)
	}
}
