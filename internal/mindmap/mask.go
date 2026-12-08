package mindmap

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
)

type maskFinding struct {
	File   string `json:"File"`
	Secret string `json:"Secret"`
	RuleID string `json:"RuleID"`
}

var (
	maskResolve = func() (string, error) { return findProgram("gitleaks") }
	maskRun     = func(ctx context.Context, exe string, args ...string) ([]byte, error) {
		// #nosec G204 -- exe is the gitleaks program findProgram resolved; the arguments are fixed.
		return exec.CommandContext(ctx, exe, args...).CombinedOutput()
	}
)

// findProgram looks in the fixed system directories first, then on uam's
// PATH: gitleaks is installed per user (go install, Homebrew) as often as
// system-wide.
func findProgram(name string) (string, error) {
	if exe, err := execpath.Resolve(name); err == nil {
		return exe, nil
	}
	return exec.LookPath(name)
}

// MaskAvailable reports why masking cannot run (gitleaks missing), or nil.
func MaskAvailable() error {
	if _, err := maskResolve(); err != nil {
		return fmt.Errorf("gitleaks unavailable: %w", err)
	}
	return nil
}

// Mask returns texts with every secret gitleaks finds replaced by [secret:<rule>]. It fails closed.
func Mask(ctx context.Context, texts []string) ([]string, error) {
	if len(texts) == 0 {
		return nil, nil
	}
	exe, err := maskResolve()
	if err != nil {
		return nil, fmt.Errorf("gitleaks unavailable; refusing to return unmasked text: %w", err)
	}
	tmp, err := os.MkdirTemp("", "uam-mindmap-mask-")
	if err != nil {
		return nil, err
	}
	defer func() { _ = os.RemoveAll(tmp) }()

	src := filepath.Join(tmp, "in")
	if err := os.Mkdir(src, 0o700); err != nil {
		return nil, err
	}
	// Write one raw file per non-empty text so gitleaks sees exact bytes and each finding maps back by index.
	for i, text := range texts {
		if text == "" {
			continue
		}
		if err := os.WriteFile(filepath.Join(src, strconv.Itoa(i)+".txt"), []byte(text), 0o600); err != nil {
			return nil, err
		}
	}

	report := filepath.Join(tmp, "report.json")
	runOut, err := maskRun(
		ctx,
		exe,
		"dir", src,
		"--no-banner",
		"--exit-code", "0",
		"--report-format", "json",
		"--report-path", report,
		"--log-level", "error",
	)
	if err != nil {
		return nil, fmt.Errorf("gitleaks failed (%w): %.300s", err, strings.TrimSpace(string(runOut)))
	}

	// #nosec G304 -- report is inside the private temp directory created above.
	data, err := os.ReadFile(report)
	if err != nil {
		return nil, err
	}
	var findings []maskFinding
	if len(data) > 0 {
		if err := json.Unmarshal(data, &findings); err != nil {
			return nil, err
		}
	}

	// Process wider secrets first so overlapping findings mask the full secret before any inner match.
	slices.SortStableFunc(findings, func(a, b maskFinding) int {
		return cmp.Compare(len(b.Secret), len(a.Secret))
	})

	out := append([]string(nil), texts...)
	masked := make([][]string, len(out))
	for _, f := range findings {
		num, ok := strings.CutSuffix(filepath.Base(f.File), ".txt")
		i, err := strconv.Atoi(num)
		if !ok || err != nil || i < 0 || i >= len(out) || f.Secret == "" {
			return nil, fmt.Errorf("gitleaks finding (%s) could not be mapped back; refusing to return unmasked text", f.RuleID)
		}
		if strings.Contains(out[i], f.Secret) {
			out[i] = strings.ReplaceAll(out[i], f.Secret, "[secret:"+f.RuleID+"]")
			masked[i] = append(masked[i], f.Secret)
			continue
		}
		// Duplicate findings for an already-masked (or wider) secret on the same text are safe;
		// anything else fails closed.
		if slices.ContainsFunc(masked[i], func(prev string) bool { return strings.Contains(prev, f.Secret) }) {
			continue
		}
		return nil, fmt.Errorf("gitleaks finding (%s) could not be mapped back; refusing to return unmasked text", f.RuleID)
	}
	return out, nil
}
