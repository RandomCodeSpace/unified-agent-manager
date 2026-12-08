package mindmap

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"unicode"
)

const (
	ruleMarkerStart  = "<!-- uam:mind-map:start -->"
	ruleMarkerEnd    = "<!-- uam:mind-map:end -->"
	ruleBackupSuffix = ".uam-mindmap-bak"
)

// RuleConcept is a concept the owner promoted to a rule, and the rule sentence.
type RuleConcept struct {
	ID   string
	Text string
}

// RuleTarget is an agent instruction file rules are written into.
type RuleTarget struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

// Rule is a rule and where it stands in the target files.
type Rule struct {
	ConceptID string   `json:"concept_id"`
	Text      string   `json:"text"`
	Targets   []string `json:"targets"`
	Status    string   `json:"status"`
	CoveredBy string   `json:"covered_by,omitempty"`
}

type ruleLineSpan struct {
	start int
	end   int
	next  int
	text  string
}

type ruleManagedSection struct {
	exists    bool
	bodyStart int
	bodyEnd   int
	managed   []string
	outside   []string
}

type ruleOutsideLine struct {
	trimmed string
	normed  string
}

type ruleFilePlan struct {
	path    string
	existed bool
	perm    os.FileMode
	oldData []byte
	newData []byte
}

func ruleCollapse(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func ruleNorm(s string) string {
	s = strings.ToLower(ruleCollapse(s))
	return strings.TrimRightFunc(s, func(r rune) bool { return unicode.IsPunct(r) || unicode.IsSpace(r) })
}

func ruleSplitLines(data string) []ruleLineSpan {
	var spans []ruleLineSpan
	for pos := 0; pos < len(data); {
		nl := strings.IndexByte(data[pos:], '\n')
		var end, next int
		if nl == -1 {
			end, next = len(data), len(data)
		} else {
			end, next = pos+nl, pos+nl+1
		}
		spans = append(spans, ruleLineSpan{
			start: pos,
			end:   end,
			next:  next,
			text:  strings.TrimSuffix(data[pos:end], "\r"),
		})
		pos = next
	}
	return spans
}

func ruleParseSection(data string) (ruleManagedSection, error) {
	spans := ruleSplitLines(data)
	var starts, ends []int
	for i, sp := range spans {
		switch strings.TrimSpace(sp.text) {
		case ruleMarkerStart:
			starts = append(starts, i)
		case ruleMarkerEnd:
			ends = append(ends, i)
		}
	}
	if len(starts) == 0 && len(ends) == 0 {
		outside := make([]string, len(spans))
		for i, sp := range spans {
			outside[i] = sp.text
		}
		return ruleManagedSection{outside: outside}, nil
	}
	if len(starts) != 1 || len(ends) != 1 || starts[0] >= ends[0] {
		return ruleManagedSection{}, errors.New("malformed uam mind-map managed section markers")
	}
	s, e := starts[0], ends[0]
	var managed, outside []string
	for i, sp := range spans {
		switch {
		case i < s || i > e:
			outside = append(outside, sp.text)
		case i > s && i < e:
			managed = append(managed, sp.text)
		}
	}
	return ruleManagedSection{
		exists:    true,
		bodyStart: spans[s].next,
		bodyEnd:   spans[e].start,
		managed:   managed,
		outside:   outside,
	}, nil
}

func ruleRenderSection(lines []string) string {
	var b strings.Builder
	b.WriteString(ruleMarkerStart)
	b.WriteByte('\n')
	for _, l := range lines {
		b.WriteString(l)
		b.WriteByte('\n')
	}
	b.WriteString(ruleMarkerEnd)
	b.WriteByte('\n')
	return b.String()
}

func ruleTargetNames(targets []RuleTarget) []string {
	out := make([]string, len(targets))
	for i, t := range targets {
		out[i] = t.Name
	}
	return out
}

// ListRules evaluates each concept against the target instruction files and reports its status.
func ListRules(concepts []RuleConcept, targets []RuleTarget) ([]Rule, error) {
	managedSet := make(map[string]bool)
	var outside []ruleOutsideLine

	for _, target := range targets {
		if target.Path == "" {
			return nil, fmt.Errorf("rule target %q has empty path", target.Name)
		}
		// #nosec G304 -- target paths are explicitly supplied by the caller.
		raw, err := os.ReadFile(target.Path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		sec, err := ruleParseSection(string(raw))
		if err != nil {
			return nil, fmt.Errorf("%s: %w", target.Path, err)
		}
		for _, l := range sec.managed {
			managedSet[l] = true
		}
		for _, l := range sec.outside {
			outside = append(outside, ruleOutsideLine{
				trimmed: strings.TrimSpace(l),
				normed:  ruleNorm(l),
			})
		}
	}

	rules := make([]Rule, 0, len(concepts))
	for _, c := range concepts {
		text := ruleCollapse(c.Text)
		r := Rule{
			ConceptID: c.ID,
			Text:      text,
			Targets:   ruleTargetNames(targets),
			Status:    "proposed",
		}
		if managedSet["- "+text] {
			r.Status = "written"
		} else if nr := ruleNorm(text); nr != "" {
			for _, ol := range outside {
				if strings.Contains(ol.normed, nr) {
					r.Status = "covered"
					r.CoveredBy = ol.trimmed
					break
				}
			}
		}
		rules = append(rules, r)
	}
	return rules, nil
}

// WriteRules writes the rules of the given concept IDs (all when only is empty) into each target's managed section and returns the paths it changed.
func WriteRules(concepts []RuleConcept, targets []RuleTarget, only []string) (written []string, err error) {
	for _, target := range targets {
		if target.Path == "" {
			return nil, fmt.Errorf("rule target %q has empty path", target.Name)
		}
		if info, lerr := os.Lstat(target.Path); lerr == nil {
			if info.Mode()&os.ModeSymlink != 0 {
				return nil, fmt.Errorf("refusing to write through symlink %s", target.Path)
			}
		} else if !errors.Is(lerr, os.ErrNotExist) {
			return nil, lerr
		}
	}

	rules, err := ListRules(concepts, targets)
	if err != nil {
		return nil, err
	}

	var lines []string
	for _, r := range rules {
		if r.Status != "covered" && (len(only) == 0 || slices.Contains(only, r.ConceptID)) {
			lines = append(lines, "- "+r.Text)
		}
	}

	var plans []ruleFilePlan
	for _, target := range targets {
		path := target.Path
		info, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			if len(lines) == 0 {
				continue
			}
			dir := filepath.Dir(path)
			dirInfo, dirErr := os.Stat(dir)
			if dirErr != nil {
				return nil, fmt.Errorf("parent directory unavailable for %s: %w", path, dirErr)
			}
			if !dirInfo.IsDir() {
				return nil, fmt.Errorf("parent path is not a directory for %s", path)
			}
			plans = append(plans, ruleFilePlan{
				path:    path,
				existed: false,
				perm:    0o600,
				newData: []byte(ruleRenderSection(lines)),
			})
			continue
		}
		if err != nil {
			return nil, err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return nil, fmt.Errorf("refusing to write through symlink %s", path)
		}
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf("target is not a regular file: %s", path)
		}

		// #nosec G304 -- target path was verified non-symlink regular file above.
		oldData, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		oldStr := string(oldData)
		sec, err := ruleParseSection(oldStr)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", path, err)
		}
		var newStr string
		if sec.exists {
			var body strings.Builder
			for _, l := range lines {
				body.WriteString(l)
				body.WriteByte('\n')
			}
			newStr = oldStr[:sec.bodyStart] + body.String() + oldStr[sec.bodyEnd:]
		} else {
			if len(lines) == 0 {
				continue
			}
			switch {
			case oldStr == "":
				newStr = ruleRenderSection(lines)
			case strings.HasSuffix(oldStr, "\n"):
				newStr = oldStr + "\n" + ruleRenderSection(lines)
			default:
				newStr = oldStr + "\n\n" + ruleRenderSection(lines)
			}
		}
		if newStr == oldStr {
			continue
		}

		bak := path + ruleBackupSuffix
		if binfo, berr := os.Lstat(bak); berr == nil {
			if binfo.Mode()&os.ModeSymlink != 0 {
				return nil, fmt.Errorf("refusing to write backup through symlink %s", bak)
			}
			if !binfo.Mode().IsRegular() {
				return nil, fmt.Errorf("backup path is not a regular file: %s", bak)
			}
		} else if !errors.Is(berr, os.ErrNotExist) {
			return nil, berr
		}

		plans = append(plans, ruleFilePlan{
			path:    path,
			existed: true,
			perm:    info.Mode().Perm(),
			oldData: oldData,
			newData: []byte(newStr),
		})
	}

	written = []string{}
	for _, p := range plans {
		if p.existed {
			bak := p.path + ruleBackupSuffix
			if err := ruleWriteFileAtomic(bak, p.oldData, p.perm); err != nil {
				return written, err
			}
		}
		if err := ruleWriteFileAtomic(p.path, p.newData, p.perm); err != nil {
			return written, err
		}
		written = append(written, p.path)
	}
	return written, nil
}

func ruleWriteFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".uam-mindmap-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	keep := false
	defer func() {
		if !keep {
			_ = os.Remove(tmpName)
		}
	}()
	_, err = tmp.Write(data)
	if err == nil {
		err = tmp.Chmod(perm)
	}
	if err == nil {
		err = tmp.Sync()
	}
	if err = errors.Join(err, tmp.Close()); err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	keep = true
	return ruleSyncDir(dir)
}

func ruleSyncDir(dir string) error {
	// #nosec G304 -- dir is the parent directory of an explicitly supplied target path.
	f, err := os.Open(dir)
	if err != nil {
		return err
	}
	err = f.Sync()
	if errors.Is(err, syscall.EINVAL) || errors.Is(err, syscall.ENOTSUP) {
		err = nil
	}
	return errors.Join(err, f.Close())
}
