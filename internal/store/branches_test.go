package store

import (
	"path/filepath"
	"slices"
	"testing"
)

func TestRecordedBranchesRoundTripAndInvalidOnesDrop(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Update(func(cfg *Config) error {
		cfg.WebBranches = map[string][]string{
			"/repo/.git":  {"feat/b", "feat/a", "feat/a", "-x", "a*b", "a..b", "a b", ""},
			"relative":    {"feat/a"},
			"/empty/.git": {"--"},
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	cfg, err := s.Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.WebBranches) != 1 || !slices.Equal(cfg.WebBranches["/repo/.git"], []string{"feat/a", "feat/b"}) {
		t.Fatalf("loaded %v", cfg.WebBranches)
	}
}
