package spectools

import (
	"encoding/json"
	"os"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"go.yaml.in/yaml/v3"
)

// ProblemUnsupportedVersion: the folder uses a major version of the tool, or
// a layout, that UAM does not read. Detect sets it before any other problem.
const ProblemUnsupportedVersion = "unsupported_version"

// supportedMajor is the major version of each tool UAM reads: Spec Kit 1
// (tested with 1.5.1) and OpenSpec 2 (tested with 2.4.1).
var supportedMajor = map[string]int{SpecKit: 1, OpenSpec: 2}

// generatedBy matches the line OpenSpec stamps into a skill's frontmatter,
// as its tool-detection.ts reads it: `  generatedBy: "2.4.1"`.
var generatedBy = regexp.MustCompile(`^[ \t]*generatedBy:[ \t]*["']?([^"'\n]+)["']?[ \t]*$`)

// checkVersion sets tool's Version and Supported and, when the folder uses
// a version or layout UAM does not read, its Problem. A version that cannot
// be read does not block a current layout.
func checkVersion(t *tree, tool *Tool) {
	major := supportedMajor[tool.Tool]
	tool.Supported = strconv.Itoa(major) + ".x"
	if !tool.Configured {
		return
	}
	var ok bool
	if tool.Tool == SpecKit {
		tool.Version, ok = specKitVersion(t)
	} else {
		tool.Version, ok = openSpecVersion(t)
	}
	if m, known := majorOf(tool.Version); !ok || known && m != major {
		tool.Problem = ProblemUnsupportedVersion
	}
}

// majorOf returns the major number of a version such as "1.5.1" or
// "v2.0.0-beta.1"; false when version does not start with one.
func majorOf(version string) (int, bool) {
	v := strings.TrimPrefix(strings.TrimSpace(version), "v")
	end := strings.IndexFunc(v, func(r rune) bool { return r < '0' || r > '9' })
	if end < 0 {
		end = len(v)
	}
	m, err := strconv.Atoi(v[:end])
	return m, err == nil
}

// specKitVersion reads the Spec Kit version that set the folder up: the
// Copilot integration's manifest, else init-options.json, else
// integration.json, as Spec Kit 1.x writes them. False when the folder uses
// a layout UAM does not read: an integration state schema other than 1, or
// none of those files (Spec Kit before 1.0).
func specKitVersion(t *tree) (string, bool) {
	var state struct {
		Version string `json:"version"`
		Schema  any    `json:"integration_state_schema"`
	}
	hasState := readJSON(t, ".specify/integration.json", &state)
	if state.Schema != nil && state.Schema != float64(1) {
		return state.Version, false
	}
	var manifest struct {
		Version string `json:"version"`
	}
	var options struct {
		Version string `json:"speckit_version"`
	}
	hasManifest := readJSON(t, ".specify/integrations/copilot.manifest.json", &manifest)
	hasOptions := readJSON(t, ".specify/init-options.json", &options)
	for _, v := range []string{manifest.Version, options.Version, state.Version} {
		if v = strings.TrimSpace(v); v != "" {
			return v, true
		}
	}
	return "", hasState || hasManifest || hasOptions
}

// readJSON decodes file name into v; true when the file exists, whether
// or not it decodes.
func readJSON(t *tree, name string, v any) bool {
	if !t.isFile(name) {
		return false
	}
	if text, ok := t.read(name); ok {
		_ = json.Unmarshal([]byte(strings.TrimPrefix(text, "\ufeff")), v)
	}
	return true
}

// openSpecVersion reads the OpenSpec version from the generatedBy line of
// its installed skills, in the folder's skill folders, else the user's
// ~/.agents/skills. OpenSpec 2 leaves the line out of shared skills, so ""
// is common and allowed. False when the folder uses a layout UAM does not
// read: OpenSpec 0.x's project.md or AGENTS.md without a config.yaml, or a
// project schema whose version is not 1.
func openSpecVersion(t *tree) (string, bool) {
	version := skillsGeneratedBy(t, skillDirs)
	if version == "" {
		if home, err := os.UserHomeDir(); err == nil {
			h := openTree(home)
			version = skillsGeneratedBy(h, []string{".agents/skills"})
			h.close()
		}
	}
	if _, hasConfig := readConfig(t); !hasConfig && (t.isFile("openspec/project.md") || t.isFile("openspec/AGENTS.md")) {
		return version, false
	}
	for _, name := range t.dirs("openspec/schemas") {
		text, ok := t.read(path.Join("openspec/schemas", name, "schema.yaml"))
		if !ok {
			continue
		}
		var s struct {
			Version any `yaml:"version"`
		}
		if yaml.Unmarshal([]byte(text), &s) == nil && s.Version != nil && s.Version != 1 {
			return version, false
		}
	}
	return version, true
}

// skillsGeneratedBy returns the generatedBy version of the first OpenSpec
// skill, by folder and then name, that has one; "" when none does.
func skillsGeneratedBy(t *tree, dirs []string) string {
	for _, dir := range dirs {
		names := skillNames(t, dir, "openspec")
		slices.Sort(names)
		for _, name := range names {
			text, ok := t.read(path.Join(dir, name, "SKILL.md"))
			if !ok {
				continue
			}
			for line := range strings.SplitSeq(text, "\n") {
				if m := generatedBy.FindStringSubmatch(strings.TrimRight(line, "\r")); m != nil {
					return strings.TrimSpace(m[1])
				}
			}
		}
	}
	return ""
}
