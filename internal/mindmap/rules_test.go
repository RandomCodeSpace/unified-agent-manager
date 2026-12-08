package mindmap

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func ruleTestTargets(t *testing.T, createDirs bool) (string, []RuleTarget) {
	t.Helper()
	base := t.TempDir()
	targets := []RuleTarget{
		{Name: "CLAUDE.md", Path: filepath.Join(base, "claude", "CLAUDE.md")},
		{Name: "AGENTS.md", Path: filepath.Join(base, "codex", "AGENTS.md")},
		{Name: "GEMINI.md", Path: filepath.Join(base, "gemini", "GEMINI.md")},
	}
	if createDirs {
		for _, target := range targets {
			if err := os.MkdirAll(filepath.Dir(target.Path), 0o700); err != nil {
				t.Fatal(err)
			}
		}
	}
	return base, targets
}

func ruleTestWriteFile(t *testing.T, path, content string, perm os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), perm); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, perm); err != nil {
		t.Fatal(err)
	}
}

func ruleTestReadFile(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return string(data)
}

func TestListRulesStatusesAndJSON(t *testing.T) {
	_, targets := ruleTestTargets(t, true)

	ruleTestWriteFile(t, targets[0].Path, strings.Join([]string{
		"# Personal Rules",
		"   - Always remember: I   keep   functions small!!!   ",
		"",
		ruleMarkerStart,
		"- I test edge cases first",
		ruleMarkerEnd,
		"",
	}, "\n"), 0o600)

	concepts := []RuleConcept{
		{ID: "c-alpha", Text: "Alpha fallback\n  label"},
		{ID: "c-beta", Text: "I keep functions small."},
		{ID: "c-gamma", Text: "I test\tedge   cases first"},
	}

	rules, err := ListRules(concepts, targets)
	if err != nil {
		t.Fatalf("ListRules: %v", err)
	}
	if len(rules) != 3 {
		t.Fatalf("got %d rules, want 3: %+v", len(rules), rules)
	}

	wantTargets := []string{"CLAUDE.md", "AGENTS.md", "GEMINI.md"}
	if rules[0].ConceptID != "c-alpha" || rules[0].Text != "Alpha fallback label" || rules[0].Status != "proposed" || rules[0].CoveredBy != "" || !slices.Equal(rules[0].Targets, wantTargets) {
		t.Fatalf("rule[0] = %+v", rules[0])
	}
	if rules[1].ConceptID != "c-beta" || rules[1].Text != "I keep functions small." || rules[1].Status != "covered" || rules[1].CoveredBy != "- Always remember: I   keep   functions small!!!" {
		t.Fatalf("rule[1] = %+v", rules[1])
	}
	if rules[2].ConceptID != "c-gamma" || rules[2].Text != "I test edge cases first" || rules[2].Status != "written" || rules[2].CoveredBy != "" {
		t.Fatalf("rule[2] = %+v", rules[2])
	}

	// Verify snake_case JSON tags and covered_by omitempty.
	rawProposed, err := json.Marshal(rules[0])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawProposed), `"concept_id":"c-alpha"`) || strings.Contains(string(rawProposed), `"covered_by"`) {
		t.Fatalf("unexpected proposed JSON: %s", rawProposed)
	}
	rawCovered, err := json.Marshal(rules[1])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawCovered), `"covered_by":"- Always remember:`) {
		t.Fatalf("unexpected covered JSON: %s", rawCovered)
	}
	rawTarget, err := json.Marshal(targets[0])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawTarget), `"name":"CLAUDE.md"`) || !strings.Contains(string(rawTarget), `"path":`) {
		t.Fatalf("unexpected target JSON: %s", rawTarget)
	}
}

func TestWriteRulesMissingFilesPermissionsAndIdempotence(t *testing.T) {
	_, targets := ruleTestTargets(t, true)
	concepts := []RuleConcept{
		{ID: "c-1", Text: "I keep diffs focused"},
	}

	written, err := WriteRules(concepts, targets, nil)
	if err != nil {
		t.Fatalf("WriteRules: %v", err)
	}
	wantPaths := []string{targets[0].Path, targets[1].Path, targets[2].Path}
	if !slices.Equal(written, wantPaths) {
		t.Fatalf("written = %v, want %v", written, wantPaths)
	}

	wantContent := ruleMarkerStart + "\n- I keep diffs focused\n" + ruleMarkerEnd + "\n"
	for _, p := range wantPaths {
		info, err := os.Stat(p)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm() != 0o600 {
			t.Errorf("%s perm = %o, want 600", p, info.Mode().Perm())
		}
		if got := ruleTestReadFile(t, p); got != wantContent {
			t.Errorf("%s content = %q, want %q", p, got, wantContent)
		}
		if _, err := os.Stat(p + ruleBackupSuffix); !os.IsNotExist(err) {
			t.Errorf("unexpected backup for newly created file %s", p)
		}
	}

	// Second write is idempotent and returns no paths.
	again, err := WriteRules(concepts, targets, nil)
	if err != nil {
		t.Fatalf("second WriteRules: %v", err)
	}
	if len(again) != 0 {
		t.Fatalf("second WriteRules returned %v, want empty", again)
	}

	// Status should now report written.
	rules, err := ListRules(concepts, targets)
	if err != nil {
		t.Fatalf("ListRules: %v", err)
	}
	if len(rules) != 1 || rules[0].Status != "written" {
		t.Fatalf("rules after write = %+v", rules)
	}
}

func TestWriteRulesMissingParentDirError(t *testing.T) {
	_, targets := ruleTestTargets(t, false)
	// Create parent dir for target[0] only; leave target[1] and target[2] missing.
	if err := os.MkdirAll(filepath.Dir(targets[0].Path), 0o700); err != nil {
		t.Fatal(err)
	}
	concepts := []RuleConcept{{ID: "c-1", Text: "I keep diffs focused"}}

	if _, err := WriteRules(concepts, targets, nil); err == nil {
		t.Fatal("WriteRules succeeded with missing parent directory")
	}
	// Target[0] must not have been created because planning failed first.
	if _, err := os.Stat(targets[0].Path); !os.IsNotExist(err) {
		t.Fatalf("target[0] unexpectedly created despite missing parent dir on target[1]")
	}
}

func TestWriteRulesAppendWithoutMarkersBackupAndModePreservation(t *testing.T) {
	_, targets := ruleTestTargets(t, true)
	concepts := []RuleConcept{
		{ID: "c-1", Text: "I prefer explicit errors"},
		{ID: "c-2", Text: "I use short names"},
	}

	claudeOrig := "# Claude\nI use short names.\n"
	agentsOrig := "# Codex\nNo trailing newline"
	ruleTestWriteFile(t, targets[0].Path, claudeOrig, 0o644)
	ruleTestWriteFile(t, targets[1].Path, agentsOrig, 0o640)

	written, err := WriteRules(concepts, targets, nil)
	if err != nil {
		t.Fatalf("WriteRules: %v", err)
	}
	if len(written) != 3 {
		t.Fatalf("written = %v, want 3 files", written)
	}

	section := ruleMarkerStart + "\n- I prefer explicit errors\n" + ruleMarkerEnd + "\n"
	if got := ruleTestReadFile(t, targets[0].Path); got != claudeOrig+"\n"+section {
		t.Fatalf("CLAUDE.md =\n%q\nwant:\n%q", got, claudeOrig+"\n"+section)
	}
	if got := ruleTestReadFile(t, targets[1].Path); got != agentsOrig+"\n\n"+section {
		t.Fatalf("AGENTS.md =\n%q\nwant:\n%q", got, agentsOrig+"\n\n"+section)
	}
	if got := ruleTestReadFile(t, targets[2].Path); got != section {
		t.Fatalf("GEMINI.md =\n%q\nwant:\n%q", got, section)
	}

	// Verify target file modes are preserved.
	if info, err := os.Stat(targets[0].Path); err != nil {
		t.Fatalf("stat CLAUDE.md: %v", err)
	} else if info.Mode().Perm() != 0o644 {
		t.Fatalf("CLAUDE.md perm = %o, want 644", info.Mode().Perm())
	}
	if info, err := os.Stat(targets[1].Path); err != nil {
		t.Fatalf("stat AGENTS.md: %v", err)
	} else if info.Mode().Perm() != 0o640 {
		t.Fatalf("AGENTS.md perm = %o, want 640", info.Mode().Perm())
	}

	// Verify backups exist with original content and original permissions.
	if got := ruleTestReadFile(t, targets[0].Path+ruleBackupSuffix); got != claudeOrig {
		t.Fatalf("CLAUDE.md backup = %q, want %q", got, claudeOrig)
	}
	if info, err := os.Stat(targets[0].Path + ruleBackupSuffix); err != nil {
		t.Fatalf("stat CLAUDE.md backup: %v", err)
	} else if info.Mode().Perm() != 0o644 {
		t.Fatalf("CLAUDE.md backup perm = %o, want 644", info.Mode().Perm())
	}
	if got := ruleTestReadFile(t, targets[1].Path+ruleBackupSuffix); got != agentsOrig {
		t.Fatalf("AGENTS.md backup = %q, want %q", got, agentsOrig)
	}
	if info, err := os.Stat(targets[1].Path + ruleBackupSuffix); err != nil {
		t.Fatalf("stat AGENTS.md backup: %v", err)
	} else if info.Mode().Perm() != 0o640 {
		t.Fatalf("AGENTS.md backup perm = %o, want 640", info.Mode().Perm())
	}
}

func TestWriteRulesReplaceBetweenMarkersPreservesOutsideByteForByte(t *testing.T) {
	_, targets := ruleTestTargets(t, true)
	concepts := []RuleConcept{{ID: "c-1", Text: "I keep commits small"}}

	before := "# Header   \r\n\tindented line\r\n\n"
	after := "\n# Footer\r\nno final newline   "
	orig := before + ruleMarkerStart + "\n- stale line 1\n- stale line 2\n" + ruleMarkerEnd + after

	ruleTestWriteFile(t, targets[0].Path, orig, 0o600)
	// Seed an older backup to verify it gets overwritten.
	ruleTestWriteFile(t, targets[0].Path+ruleBackupSuffix, "very old backup", 0o644)

	written, err := WriteRules(concepts, targets, nil)
	if err != nil {
		t.Fatalf("WriteRules: %v", err)
	}
	if !slices.Contains(written, targets[0].Path) {
		t.Fatalf("CLAUDE.md not in written: %v", written)
	}

	want := before + ruleMarkerStart + "\n- I keep commits small\n" + ruleMarkerEnd + after
	if got := ruleTestReadFile(t, targets[0].Path); got != want {
		t.Fatalf("CLAUDE.md mismatch:\ngot:  %q\nwant: %q", got, want)
	}
	if got := ruleTestReadFile(t, targets[0].Path+ruleBackupSuffix); got != orig {
		t.Fatalf("backup not overwritten with pre-edit content: %q", got)
	}
	if info, err := os.Stat(targets[0].Path + ruleBackupSuffix); err != nil {
		t.Fatalf("stat backup: %v", err)
	} else if info.Mode().Perm() != 0o600 {
		t.Fatalf("backup perm = %o, want 600", info.Mode().Perm())
	}
}

func TestWriteRulesMalformedMarkersChangeNothing(t *testing.T) {
	cases := []struct {
		name      string
		badTarget int
		badBody   string
	}{
		{
			name:      "start without end in CLAUDE.md",
			badTarget: 0,
			badBody:   "header\n" + ruleMarkerStart + "\n- rule\n",
		},
		{
			name:      "end before start in CLAUDE.md",
			badTarget: 0,
			badBody:   ruleMarkerEnd + "\n- rule\n" + ruleMarkerStart + "\n",
		},
		{
			name:      "end without start in GEMINI.md",
			badTarget: 2,
			badBody:   "header\n" + ruleMarkerEnd + "\n",
		},
		{
			name:      "duplicate start markers in AGENTS.md",
			badTarget: 1,
			badBody:   ruleMarkerStart + "\n" + ruleMarkerStart + "\n" + ruleMarkerEnd + "\n",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, targets := ruleTestTargets(t, true)
			concepts := []RuleConcept{{ID: "c-1", Text: "Rule one"}}

			claudeOrig := "# Valid Claude\n"
			if tc.badTarget != 0 {
				ruleTestWriteFile(t, targets[0].Path, claudeOrig, 0o600)
			}
			badPath := targets[tc.badTarget].Path
			ruleTestWriteFile(t, badPath, tc.badBody, 0o600)

			if _, err := ListRules(concepts, targets); err == nil {
				t.Fatal("ListRules succeeded on malformed markers")
			}
			if _, err := WriteRules(concepts, targets, nil); err == nil {
				t.Fatal("WriteRules succeeded on malformed markers")
			}

			// Verify nothing was changed or created anywhere.
			if got := ruleTestReadFile(t, badPath); got != tc.badBody {
				t.Fatalf("bad file changed: %q", got)
			}
			if _, err := os.Stat(badPath + ruleBackupSuffix); !os.IsNotExist(err) {
				t.Fatalf("unexpected backup for bad file")
			}
			if tc.badTarget != 0 {
				if got := ruleTestReadFile(t, targets[0].Path); got != claudeOrig {
					t.Fatalf("CLAUDE.md was modified despite error in %s: %q", badPath, got)
				}
				if _, err := os.Stat(targets[0].Path + ruleBackupSuffix); !os.IsNotExist(err) {
					t.Fatalf("unexpected backup for CLAUDE.md")
				}
			}
			for i := 1; i < len(targets); i++ {
				if i == tc.badTarget {
					continue
				}
				if _, err := os.Stat(targets[i].Path); !os.IsNotExist(err) {
					t.Fatalf("%s was unexpectedly created", targets[i].Name)
				}
			}
		})
	}
}

func TestWriteRulesNoRulesClearsExistingSectionOnly(t *testing.T) {
	_, targets := ruleTestTargets(t, true)

	claudeOrig := "# Header\n\n" + ruleMarkerStart + "\n- old rule\n" + ruleMarkerEnd + "\n# Footer\n"
	agentsOrig := "# Plain Codex File\n"
	ruleTestWriteFile(t, targets[0].Path, claudeOrig, 0o600)
	ruleTestWriteFile(t, targets[1].Path, agentsOrig, 0o600)
	// targets[2] intentionally missing.

	written, err := WriteRules(nil, targets, nil)
	if err != nil {
		t.Fatalf("WriteRules: %v", err)
	}
	if !slices.Equal(written, []string{targets[0].Path}) {
		t.Fatalf("written = %v, want [%s]", written, targets[0].Path)
	}

	wantClaude := "# Header\n\n" + ruleMarkerStart + "\n" + ruleMarkerEnd + "\n# Footer\n"
	if got := ruleTestReadFile(t, targets[0].Path); got != wantClaude {
		t.Fatalf("CLAUDE.md = %q, want %q", got, wantClaude)
	}
	if got := ruleTestReadFile(t, targets[1].Path); got != agentsOrig {
		t.Fatalf("AGENTS.md modified: %q", got)
	}
	if _, err := os.Stat(targets[1].Path + ruleBackupSuffix); !os.IsNotExist(err) {
		t.Fatal("AGENTS.md unexpectedly backed up")
	}
	if _, err := os.Stat(targets[2].Path); !os.IsNotExist(err) {
		t.Fatal("GEMINI.md unexpectedly created")
	}

	// Second call with already-empty managed section touches nothing.
	again, err := WriteRules(nil, targets, nil)
	if err != nil {
		t.Fatalf("second WriteRules: %v", err)
	}
	if len(again) != 0 {
		t.Fatalf("second WriteRules returned %v, want empty", again)
	}
}

func TestWriteRulesOnlyFilter(t *testing.T) {
	_, targets := ruleTestTargets(t, true)
	targets = targets[:1]

	ruleTestWriteFile(t, targets[0].Path, "# Existing\nI document invariants.\n", 0o644)
	concepts := []RuleConcept{
		{ID: "c-1", Text: "I keep functions small"},
		{ID: "c-2", Text: "I document invariants"},
		{ID: "c-3", Text: "I write focused tests"},
	}

	// Filter to c-1 and c-2 (c-2 is covered outside markers and must still be skipped).
	written, err := WriteRules(concepts, targets, []string{"c-1", "c-2"})
	if err != nil {
		t.Fatalf("WriteRules(only=[c-1,c-2]): %v", err)
	}
	if !slices.Equal(written, []string{targets[0].Path}) {
		t.Fatalf("written = %v", written)
	}
	got := ruleTestReadFile(t, targets[0].Path)
	want := "# Existing\nI document invariants.\n\n" + ruleMarkerStart + "\n- I keep functions small\n" + ruleMarkerEnd + "\n"
	if got != want {
		t.Fatalf("after filtered write:\ngot:  %q\nwant: %q", got, want)
	}

	// Empty non-nil only slice writes all non-covered rules.
	written, err = WriteRules(concepts, targets, []string{})
	if err != nil {
		t.Fatalf("WriteRules(only=[]): %v", err)
	}
	if !slices.Equal(written, []string{targets[0].Path}) {
		t.Fatalf("written = %v", written)
	}
	got = ruleTestReadFile(t, targets[0].Path)
	wantAll := "# Existing\nI document invariants.\n\n" + ruleMarkerStart + "\n- I keep functions small\n- I write focused tests\n" + ruleMarkerEnd + "\n"
	if got != wantAll {
		t.Fatalf("after empty-only write:\ngot:  %q\nwant: %q", got, wantAll)
	}
}

func TestWriteRulesRefusesSymlink(t *testing.T) {
	concepts := []RuleConcept{{ID: "c-1", Text: "I keep commits small"}}

	t.Run("live symlink target", func(t *testing.T) {
		base, targets := ruleTestTargets(t, true)
		realFile := filepath.Join(base, "real.md")
		ruleTestWriteFile(t, realFile, "# Real\n", 0o644)
		if err := os.Symlink(realFile, targets[1].Path); err != nil {
			t.Fatal(err)
		}

		_, err := WriteRules(concepts, targets, nil)
		if err == nil {
			t.Fatal("WriteRules succeeded on symlink target")
		}
		if !strings.Contains(err.Error(), targets[1].Path) {
			t.Fatalf("error %q does not name symlink path %q", err.Error(), targets[1].Path)
		}
		if got := ruleTestReadFile(t, realFile); got != "# Real\n" {
			t.Fatalf("symlink destination was modified: %q", got)
		}
		if _, statErr := os.Stat(targets[0].Path); !os.IsNotExist(statErr) {
			t.Fatalf("sibling target was unexpectedly created")
		}
	})

	t.Run("dangling symlink target", func(t *testing.T) {
		base, targets := ruleTestTargets(t, true)
		missing := filepath.Join(base, "does-not-exist.md")
		if err := os.Symlink(missing, targets[0].Path); err != nil {
			t.Fatal(err)
		}

		_, err := WriteRules(concepts, targets, nil)
		if err == nil {
			t.Fatal("WriteRules succeeded on dangling symlink target")
		}
		if !strings.Contains(err.Error(), targets[0].Path) {
			t.Fatalf("error %q does not name symlink path %q", err.Error(), targets[0].Path)
		}
		if _, statErr := os.Stat(missing); !os.IsNotExist(statErr) {
			t.Fatalf("dangling symlink destination was unexpectedly created")
		}
	})

	t.Run("symlink backup path", func(t *testing.T) {
		base, targets := ruleTestTargets(t, true)
		targets = targets[:1]
		ruleTestWriteFile(t, targets[0].Path, "# Existing\n", 0o600)
		decoy := filepath.Join(base, "decoy.md")
		ruleTestWriteFile(t, decoy, "untouched", 0o600)
		if err := os.Symlink(decoy, targets[0].Path+ruleBackupSuffix); err != nil {
			t.Fatal(err)
		}

		_, err := WriteRules(concepts, targets, nil)
		if err == nil {
			t.Fatal("WriteRules succeeded when backup path is a symlink")
		}
		if !strings.Contains(err.Error(), targets[0].Path+ruleBackupSuffix) {
			t.Fatalf("error %q does not name backup symlink", err.Error())
		}
		if got := ruleTestReadFile(t, decoy); got != "untouched" {
			t.Fatalf("backup symlink target modified: %q", got)
		}
		if got := ruleTestReadFile(t, targets[0].Path); got != "# Existing\n" {
			t.Fatalf("target modified despite backup symlink error: %q", got)
		}
	})
}
