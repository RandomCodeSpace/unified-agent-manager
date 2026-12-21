package copilot

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// A Thread's skill list disables every other skill discovery finds for its
// folder, on create and on resume, but never uam's own skills; no list, or
// failed discovery, disables none.
func TestSkillListDisablesTheRest(t *testing.T) {
	t.Parallel()
	uamSkill, other := "/uam/skills/uam/SKILL.md", "/home/u/.agents/skills/drop/SKILL.md"
	client := &configurationFakeClient{fakeClient: &fakeClient{}, skills: &rpc.ServerSkillList{Skills: []rpc.ServerSkill{
		{Name: "keep"}, {Name: "drop", Path: &other}, {Name: "drop"}, {Name: "uam", Path: &uamSkill}, {Name: "plugin:tool"},
	}}}
	p := newWebProvider(func() (sdkClient, error) { return client, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	open := func(convID string, skills *[]string) {
		t.Helper()
		workdir := t.TempDir()
		if _, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-" + convID, ConversationID: convID, Workdir: workdir, SkillDirectories: []string{"/uam/skills"}, Skills: skills, Events: &recSink{}}); err != nil {
			t.Fatal(err)
		}
		if skills != nil && (!slices.Equal(client.projects, []string{workdir}) || !slices.Equal(client.directories, []string{"/uam/skills"})) {
			t.Fatalf("discovered for %v %v", client.projects, client.directories)
		}
	}
	open("", &[]string{"keep"})
	if got := client.create[0].Skills.DisabledSkills; !slices.Equal(got, []string{"drop", "plugin:tool"}) {
		t.Fatalf("create disabled %v", got)
	}
	open("conv", &[]string{})
	if got := client.resume[0].Skills.DisabledSkills; !slices.Equal(got, []string{"keep", "drop", "plugin:tool"}) {
		t.Fatalf("resume with an empty list disabled %v", got)
	}
	open("", nil)
	if got := client.create[1].Skills.DisabledSkills; got != nil {
		t.Fatalf("no list disabled %v", got)
	}
	client.err = errors.New("discovery down")
	open("", &[]string{"keep"})
	if got := client.create[2].Skills.DisabledSkills; got != nil {
		t.Fatalf("failed discovery disabled %v", got)
	}
}

// Only selected workflows get an exception to the skill list.
func TestSkillListKeepsSpecSkills(t *testing.T) {
	t.Parallel()
	skills := []rpc.ServerSkill{{Name: "keep"}, {Name: "drop"}, {Name: "speckit-clarify"}, {Name: "openspec-apply-change"}, {Name: "openspec"}}
	req := agentapi.OpenRequest{Skills: &[]string{"keep"}, SpecKitSkills: true, OpenSpecSkills: true}
	if got := disabledSkills(skills, req); !slices.Equal(got, []string{"drop"}) {
		t.Fatalf("with spec skills disabled %v", got)
	}
	req.SpecKitSkills = false
	if got := disabledSkills(skills, req); !slices.Equal(got, []string{"drop", "speckit-clarify"}) {
		t.Fatalf("with OpenSpec only disabled %v", got)
	}
	req.OpenSpecSkills = false
	if got := disabledSkills(skills, req); !slices.Equal(got, []string{"drop", "speckit-clarify", "openspec-apply-change", "openspec"}) {
		t.Fatalf("without spec skills disabled %v", got)
	}
}

// One tool finds a skill by what it is for: among the enabled skills that are
// on for the session, a word of the name outweighing one of the description.
func TestSkillSearchFindsASkillByWhatItDoes(t *testing.T) {
	t.Parallel()
	skills := []rpc.ServerSkill{
		{Name: "release-notes", Description: "Writes the changelog\n for a release.", Enabled: true},
		{Name: "changelog", Description: "Keeps a file of changes.", Enabled: true},
		{Name: "changelog", Description: "A second skill of the same name.", Enabled: true},
		{Name: "off", Description: "Changelog helper.", Enabled: true},
		{Name: "disabled", Description: "Changelog helper."},
	}
	tools := skillSearch(skills, []string{"off"})
	if len(tools) != 1 || tools[0].Name != skillSearchName || tools[0].Defer != copilot.ToolDeferNever {
		t.Fatalf("tools %+v", tools)
	}
	search := func(query any) copilot.ToolResult {
		t.Helper()
		result, err := tools[0].Handler(copilot.ToolInvocation{Arguments: map[string]any{"query": query}})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	want := "Skills matching \"the Changelogs\", best first:\n- changelog: Keeps a file of changes.\n- release-notes: Writes the changelog for a release.\n" +
		"Invoke the one that fits with the skill tool (skill: its name), then follow its instructions."
	if got := search("the Changelogs"); got.ResultType != "success" || got.TextResultForLLM != want {
		t.Fatalf("found %q", got.TextResultForLLM)
	}
	if got := search("zebra").TextResultForLLM; !strings.HasPrefix(got, `No installed skill matches "zebra".`) {
		t.Fatalf("no match said %q", got)
	}
	for _, query := range []any{"", 7, strings.Repeat("a", maxSkillQuery+1)} {
		if got := search(query); got.ResultType != "failure" {
			t.Fatalf("query %v gave %+v", query, got)
		}
	}
	if tools := skillSearch(skills[3:], []string{"off"}); tools != nil {
		t.Fatalf("no skill to search gave %+v", tools)
	}
}

// Tools on demand, the default, opens a conversation with tool search forced
// and the skill search; turned off, the next one gets the CLI's own tool
// list at once, and loses the skill search only on a CLI that describes
// skills itself.
func TestToolsOnDemandCanBeTurnedOff(t *testing.T) {
	t.Parallel()
	client := &configurationFakeClient{fakeClient: &fakeClient{}, skills: &rpc.ServerSkillList{Skills: []rpc.ServerSkill{{Name: "keep", Description: "Kept.", Enabled: true}}}}
	p := newWebProvider(func() (sdkClient, error) { return client, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	opened := func() (search bool, skills bool) {
		t.Helper()
		if _, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s", Workdir: t.TempDir(), Events: &recSink{}}); err != nil {
			t.Fatal(err)
		}
		tools := client.create[len(client.create)-1].Tools
		return tools.Search != nil, slices.ContainsFunc(tools.Definitions, func(tool copilot.Tool) bool { return tool.Name == skillSearchName })
	}
	if search, skills := opened(); !search || !skills {
		t.Fatalf("on demand: tool search %v, skill search %v", search, skills)
	}
	p.SetToolsOnDemand(false)
	if search, skills := opened(); search || !skills {
		t.Fatalf("off, on a CLI that lists names: tool search %v, skill search %v", search, skills)
	}
	p.describedSkills.Store(true)
	if search, skills := opened(); search || skills {
		t.Fatalf("off, on a CLI that describes skills: tool search %v, skill search %v", search, skills)
	}
	p.SetToolsOnDemand(true)
	if search, _ := opened(); !search {
		t.Fatal("turned on again: no tool search")
	}
}
