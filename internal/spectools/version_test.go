package spectools

import (
	"os"
	"testing"
)

// specKit1 marks dir as set up by Spec Kit 1.x, as init-options.json does.
func specKit1(t *testing.T, dir string) {
	t.Helper()
	write(t, dir, ".specify/init-options.json", `{"speckit_version":"1.5.1"}`)
}

// The fixtures hold the version files Spec Kit 1.5.1 and OpenSpec 2.4.1
// wrote in a new project: both read as supported.
func TestVersionOfGeneratedProjects(t *testing.T) {
	st := Detect(fixture(t, "speckit-clarify"), nil)
	if sk := st.Find(SpecKit); sk.Version != "1.5.1" || sk.Supported != "1.x" || sk.Problem != "" {
		t.Errorf("Spec Kit = %q %q %q", sk.Version, sk.Supported, sk.Problem)
	}
	if os := st.Find(OpenSpec); os.Version != "" || os.Supported != "2.x" || os.Problem != "" {
		t.Errorf("OpenSpec not configured = %q %q %q", os.Version, os.Supported, os.Problem)
	}
	st = Detect(fixture(t, "openspec-2.4.1"), found("openspec"))
	if os := st.Find(OpenSpec); !os.Configured || os.Version != "" || os.Supported != "2.x" || os.Problem != "" {
		t.Errorf("OpenSpec = %+v", os)
	}
}

func TestCheckVersion(t *testing.T) {
	const skill = ".github/skills/openspec-propose/SKILL.md"
	stamped := func(v string) string {
		return "---\nname: openspec-propose\nmetadata:\n  author: openspec\n  version: \"1.0\"\n  generatedBy: \"" + v + "\"\n---\n"
	}
	cases := []struct {
		name, fixture, tool string
		prepare             func(t *testing.T, dir string)
		version             string
		unsupported         bool
	}{
		{name: "Spec Kit 2 in the Copilot manifest", fixture: "speckit-clarify", tool: SpecKit, version: "2.0.0", unsupported: true,
			prepare: func(t *testing.T, dir string) {
				write(t, dir, ".specify/integrations/copilot.manifest.json", `{"integration":"copilot","version":"2.0.0"}`)
			}},
		{name: "Spec Kit init options only", tool: SpecKit, version: "1.2.0",
			prepare: func(t *testing.T, dir string) {
				write(t, dir, ".specify/init-options.json", "\ufeff"+`{"speckit_version":"1.2.0"}`)
			}},
		{name: "Spec Kit integration state only", tool: SpecKit, version: "1.0.0",
			prepare: func(t *testing.T, dir string) {
				write(t, dir, ".specify/integration.json", `{"version":"1.0.0","integration_state_schema":1}`)
			}},
		{name: "Spec Kit integration state schema 2", fixture: "speckit-clarify", tool: SpecKit, version: "1.5.1", unsupported: true,
			prepare: func(t *testing.T, dir string) {
				write(t, dir, ".specify/integration.json", `{"version":"1.5.1","integration_state_schema":2}`)
			}},
		{name: "Spec Kit before 1.0", tool: SpecKit, unsupported: true,
			prepare: func(t *testing.T, dir string) { write(t, dir, ".specify/memory/constitution.md", "# C\n") }},
		{name: "Spec Kit 0.x in init options", tool: SpecKit, version: "v0.9.0", unsupported: true,
			prepare: func(t *testing.T, dir string) {
				write(t, dir, ".specify/init-options.json", `{"speckit_version":"v0.9.0"}`)
			}},
		{name: "Spec Kit version unreadable", tool: SpecKit,
			prepare: func(t *testing.T, dir string) { write(t, dir, ".specify/init-options.json", "{not json") }},
		{name: "Spec Kit version not a number", tool: SpecKit, version: "unknown",
			prepare: func(t *testing.T, dir string) {
				write(t, dir, ".specify/init-options.json", `{"speckit_version":"unknown"}`)
			}},
		{name: "OpenSpec 1 skills", fixture: "openspec-2.4.1", tool: OpenSpec, version: "1.3.0", unsupported: true,
			prepare: func(t *testing.T, dir string) { write(t, dir, skill, stamped("1.3.0")) }},
		{name: "OpenSpec 2 skills", fixture: "openspec-2.4.1", tool: OpenSpec, version: "2.1.0",
			prepare: func(t *testing.T, dir string) { write(t, dir, skill, stamped("2.1.0")) }},
		{name: "OpenSpec 0 skills in the home folder", fixture: "openspec-2.4.1", tool: OpenSpec, version: "0.23.0", unsupported: true,
			prepare: func(t *testing.T, dir string) {
				write(t, os.Getenv("HOME"), ".agents/skills/openspec-explore/SKILL.md", stamped("0.23.0"))
			}},
		{name: "OpenSpec project.md without config", tool: OpenSpec, unsupported: true,
			prepare: func(t *testing.T, dir string) {
				write(t, dir, "openspec/project.md", "# Project\n")
				write(t, dir, "openspec/specs/reports/spec.md", "# R\n")
			}},
		{name: "OpenSpec AGENTS.md without config", tool: OpenSpec, unsupported: true,
			prepare: func(t *testing.T, dir string) {
				write(t, dir, "openspec/AGENTS.md", "# Agents\n")
				write(t, dir, "openspec/changes/a/proposal.md", "# P\n")
			}},
		{name: "OpenSpec AGENTS.md with config", fixture: "openspec-2.4.1", tool: OpenSpec,
			prepare: func(t *testing.T, dir string) { write(t, dir, "openspec/AGENTS.md", "# Agents\n") }},
		{name: "OpenSpec schema version 2", fixture: "openspec-2.4.1", tool: OpenSpec, unsupported: true,
			prepare: func(t *testing.T, dir string) {
				write(t, dir, "openspec/schemas/mine/schema.yaml", "name: mine\nversion: 2\nartifacts: []\n")
			}},
		{name: "OpenSpec schema version 1", fixture: "openspec-2.4.1", tool: OpenSpec,
			prepare: func(t *testing.T, dir string) {
				write(t, dir, "openspec/schemas/mine/schema.yaml", "name: mine\nversion: 1\nartifacts: []\n")
				write(t, dir, "openspec/schemas/broken/schema.yaml", "version: [\n")
				write(t, dir, "openspec/schemas/empty/README.md", "no schema\n")
			}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := fixture(t, tc.fixture)
			if tc.prepare != nil {
				tc.prepare(t, dir)
			}
			st := Detect(dir, found("specify", "openspec"))
			tl := st.Find(tc.tool)
			if !tl.Configured || tl.Version != tc.version || (tl.Problem == ProblemUnsupportedVersion) != tc.unsupported {
				t.Errorf("%s = configured %v, version %q, problem %q", tc.tool, tl.Configured, tl.Version, tl.Problem)
			}
		})
	}
}

// An unsupported version takes the place of any other problem, and its
// progress still reads but offers no step to run.
func TestUnsupportedVersionProgress(t *testing.T) {
	dir := fixture(t, "speckit-clarify")
	write(t, dir, ".specify/integrations/copilot.manifest.json", `{"version":"2.0.0"}`)
	st := Detect(dir, nil)
	f := Progress(dir, st, SpecKit, Thread{}, "")
	if f == nil || f.Next != nil || f.Current != "clarify" || len(f.Steps) == 0 {
		t.Errorf("feature = %+v", f)
	}

	dir = fixture(t, "openspec")
	write(t, dir, "openspec/project.md", "# Project\n")
	if err := os.Remove(dir + "/openspec/config.yaml"); err != nil {
		t.Fatal(err)
	}
	st = Detect(dir, nil)
	if os := st.Find(OpenSpec); os.Problem != ProblemUnsupportedVersion {
		t.Errorf("OpenSpec without its CLI = %q, want %q first", os.Problem, ProblemUnsupportedVersion)
	}
	if f := Progress(dir, st, OpenSpec, Thread{}, ""); f == nil || f.Next != nil || f.ID == "" {
		t.Errorf("feature = %+v", f)
	}
}

func TestMajorOf(t *testing.T) {
	for v, want := range map[string]int{"1.5.1": 1, "v2.0.0-beta.1": 2, " 0.0.90 ": 0, "10": 10} {
		if m, ok := majorOf(v); !ok || m != want {
			t.Errorf("majorOf(%q) = %d, %v", v, m, ok)
		}
	}
	for _, v := range []string{"", "unknown", "v", ".1"} {
		if _, ok := majorOf(v); ok {
			t.Errorf("majorOf(%q) is a number", v)
		}
	}
}
