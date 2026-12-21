package copilot

import (
	"cmp"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
)

// discoverSkills lists the skills discovery finds for req's working
// directory. Nil when it fails, which offers every skill by name and no
// search of them rather than failing the open.
func (p *webProvider) discoverSkills(ctx context.Context, req agentapi.OpenRequest) []rpc.ServerSkill {
	c, err := p.configurationClient(ctx)
	if err != nil {
		log.Warn("skills not discovered", "session", req.SessionID, "error", err)
		return nil
	}
	res, err := c.DiscoverSkills(ctx, []string{req.Workdir}, req.SkillDirectories)
	if err != nil || res == nil {
		log.Warn("skills not discovered", "session", req.SessionID, "error", configurationDiscoveryError(err, "skills"))
		return nil
	}
	return res.Skills
}

// disabledSkills turns req's skill list into the session's disabled skills:
// every skill of skills, what discovery found for the working directory,
// that the list does not name, except those in req's own skill directories
// and, with req.SpecKitSkills or req.OpenSpecSkills, that tool's.
// Nil when req has no list, or when discovery failed (skills is nil), which
// offers every skill rather than failing the open.
func disabledSkills(skills []rpc.ServerSkill, req agentapi.OpenRequest) []string {
	if req.Skills == nil || skills == nil {
		return nil
	}
	off := []string{}
	for _, skill := range skills {
		if slices.Contains(*req.Skills, skill.Name) || slices.Contains(off, skill.Name) || (skill.Path != nil && inDirs(*skill.Path, req.SkillDirectories)) ||
			spectools.IsSkill(skill.Name, req.SpecKitSkills, req.OpenSpecSkills) {
			continue
		}
		off = append(off, skill.Name)
	}
	return off
}

// skillSearchName is the tool that finds a skill by what it is for, and
// maxSkillHits and maxSkillQuery bound one search.
const (
	skillSearchName = "skill_search"
	maxSkillHits    = 5
	maxSkillQuery   = 200
)

var skillWords = regexp.MustCompile(`[a-z0-9]+`)

// skillSearch is the one tool that finds a skill by what it is for: the CLI
// lists skills by name only (skillListBudget), and nothing else tells the
// model what one does. A request carries its definition and nothing per
// skill, where a deferred tool per skill put every skill's name in the tool
// reminder that ends each request (11,000 characters at 300 skills). It
// loads nothing: the model invokes what it found with the CLI's skill tool,
// which keeps the skill's events, and so the conversation's skill marks, as
// they are. It searches the enabled skills that are not off for this
// session, as discovered when the conversation opened; nil when there are
// none.
func skillSearch(skills []rpc.ServerSkill, off []string) []copilot.Tool {
	var on []rpc.ServerSkill
	for _, s := range skills {
		if s.Enabled && !slices.Contains(off, s.Name) && !slices.ContainsFunc(on, func(o rpc.ServerSkill) bool { return o.Name == s.Name }) {
			on = append(on, s)
		}
	}
	if len(on) == 0 {
		return nil
	}
	return []copilot.Tool{{
		Name: skillSearchName,
		Description: "Find an installed skill by what it does. The skill list gives names only, and may leave some out. " +
			"Search here before work a skill might cover, then load the best match with the skill tool.",
		Parameters: map[string]any{
			"type":                 "object",
			"properties":           map[string]any{"query": map[string]any{"type": "string", "description": "Words for what the skill should do."}},
			"required":             []string{"query"},
			"additionalProperties": false,
		},
		SkipPermission: true, Defer: copilot.ToolDeferNever,
		Handler: modelVisible(func(inv copilot.ToolInvocation) (copilot.ToolResult, error) {
			args, _ := inv.Arguments.(map[string]any)
			query, _ := args["query"].(string)
			if query = strings.TrimSpace(query); query == "" || len(query) > maxSkillQuery {
				return copilot.ToolResult{}, fmt.Errorf("%s needs a query of 1 to %d characters", skillSearchName, maxSkillQuery)
			}
			text := skillHits(on, query)
			return copilot.ToolResult{ResultType: "success", TextResultForLLM: text, SessionLog: text}, nil
		}),
	}}
}

// skillHits answers a search of skills: the maxSkillHits that share the
// most words with query, best first, a word of a skill's name counting
// three times one of its description.
func skillHits(skills []rpc.ServerSkill, query string) string {
	words := skillWords.FindAllString(strings.ToLower(query), -1)
	slices.Sort(words)
	words = slices.Compact(words)
	type hit struct {
		skill rpc.ServerSkill
		score int
	}
	var hits []hit
	for _, s := range skills {
		name, description := skillWords.FindAllString(strings.ToLower(s.Name), -1), skillWords.FindAllString(strings.ToLower(s.Description), -1)
		score := 0
		for _, w := range words {
			switch same := func(t string) bool { return sameWord(w, t) }; {
			case slices.ContainsFunc(name, same):
				score += 3
			case slices.ContainsFunc(description, same):
				score++
			}
		}
		if score > 0 {
			hits = append(hits, hit{s, score})
		}
	}
	if len(hits) == 0 {
		return fmt.Sprintf("No installed skill matches %q. Search with other words, or continue without a skill.", query)
	}
	slices.SortFunc(hits, func(a, b hit) int { return cmp.Or(b.score-a.score, strings.Compare(a.skill.Name, b.skill.Name)) })
	var b strings.Builder
	fmt.Fprintf(&b, "Skills matching %q, best first:\n", query)
	for _, h := range hits[:min(len(hits), maxSkillHits)] {
		fmt.Fprintf(&b, "- %s: %s\n", h.skill.Name, strings.Join(strings.Fields(h.skill.Description), " "))
	}
	b.WriteString("Invoke the one that fits with the skill tool (skill: its name), then follow its instructions.")
	return b.String()
}

// sameWord tells whether a and b are one word, or one starts the other
// ("note", "notes") when both have four letters or more.
func sameWord(a, b string) bool {
	return a == b || (len(a) >= 4 && len(b) >= 4 && (strings.HasPrefix(a, b) || strings.HasPrefix(b, a)))
}

func inDirs(path string, dirs []string) bool {
	return slices.ContainsFunc(dirs, func(dir string) bool {
		return strings.HasPrefix(filepath.Clean(path), filepath.Clean(dir)+string(os.PathSeparator))
	})
}
