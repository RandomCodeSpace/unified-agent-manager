package web

import (
	"net/http"
	"slices"
)

type badgePatch struct {
	Icon   string `json:"icon"`
	Color  string `json:"color"`
	Pinned *bool  `json:"pinned"`
}

var projectIcons = []DecisionOption{
	{ID: "workflow", Description: "Automation, orchestration or pipelines"},
	{ID: "database", Description: "Storage, databases or data tools"},
	{ID: "book", Description: "Documentation, guides or learning"},
	{ID: "git-branch", Description: "Source control or collaboration"},
	{ID: "terminal", Description: "Command line or developer tools"},
	{ID: "server", Description: "Backends, infrastructure or services"},
	{ID: "chart", Description: "Reporting, analytics or monitoring"},
	{ID: "shield", Description: "Security, identity or access"},
	{ID: "globe", Description: "Websites, web apps or networking"},
	{ID: "code", Description: "Software, libraries or general programming"},
}

// projectEmoji lists every emoji a badge may show, in the order the icon
// picker offers them.
var projectEmoji = []string{"🚀", "🧩", "🎨", "⚡", "🔥", "🌱", "🐙", "🧪", "🪐", "📦", "🤖", "📚", "📊", "🔒", "🌐", "💾", "🔧", "📱", "🎮", "💬"}

// suggestedEmoji are the emoji the decision model chooses a new badge from,
// by an ASCII option ID (decision option IDs cannot be emoji). The model
// takes at most maxDecisionOptions options, so the line icons stay in the
// picker only.
var suggestedEmoji = []struct {
	DecisionOption
	emoji string
}{
	{DecisionOption{ID: "rocket", Description: "Apps, products, launches or deployment"}, "🚀"},
	{DecisionOption{ID: "robot", Description: "AI, agents, bots or automation"}, "🤖"},
	{DecisionOption{ID: "books", Description: "Documentation, guides, notes or learning"}, "📚"},
	{DecisionOption{ID: "bar-chart", Description: "Reporting, analytics, dashboards or monitoring"}, "📊"},
	{DecisionOption{ID: "lock", Description: "Security, identity or access"}, "🔒"},
	{DecisionOption{ID: "globe", Description: "Websites, web apps, APIs or networking"}, "🌐"},
	{DecisionOption{ID: "disk", Description: "Storage, databases or data tools"}, "💾"},
	{DecisionOption{ID: "wrench", Description: "Command line tools, scripts, infrastructure or developer tools"}, "🔧"},
	{DecisionOption{ID: "palette", Description: "Design, user interfaces or graphics"}, "🎨"},
	{DecisionOption{ID: "package", Description: "Libraries, packages, SDKs or general programming"}, "📦"},
}

func validProjectIcon(icon string) bool {
	return slices.ContainsFunc(projectIcons, func(o DecisionOption) bool { return o.ID == icon }) ||
		slices.Contains(projectEmoji, icon)
}

// The browser requests assignment once after creation. Regeneration returns
// a preview only, so cancelling an edit never changes the stored badge.
func (s *Server) handleProjectIcon(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Assign  bool   `json:"assign"`
		Exclude string `json:"exclude"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	m := s.m
	project, ok := m.refreshProjectImage(r.PathValue("id"))
	if !ok {
		writeFailure(w, errProjectNotFound)
		return
	}
	if project.image != nil {
		writeJSON(w, http.StatusOK, map[string]any{"icon": project.Badge.Icon, "image": project.image, "local": true})
		return
	}
	if body.Assign && project.Badge.Icon != "" {
		writeJSON(w, http.StatusOK, map[string]any{"icon": project.Badge.Icon, "local": false})
		return
	}
	options := make([]DecisionOption, 0, len(suggestedEmoji))
	emoji := make(map[string]string, len(suggestedEmoji))
	for _, o := range suggestedEmoji {
		if o.emoji != body.Exclude {
			options = append(options, o.DecisionOption)
			emoji[o.ID] = o.emoji
		}
	}
	result, err := m.Decide(r.Context(), DecisionRequest{
		Purpose:      "project-icon",
		Instructions: "Choose the emoji that best represents the project based only on its name. Abstain if the name gives no useful clue.",
		Input:        project.Name,
		Options:      options,
	})
	icon := emoji[result.Choice]
	local := err != nil || result.Abstained
	if local {
		icon = emoji[options[randomPick(len(options))].ID]
	}
	if body.Assign {
		saved, err := m.patchProject(project.ID, projectPatch{initial: &project, Badge: &badgePatch{Icon: icon, Color: project.Badge.Color}})
		if err != nil {
			writeFailure(w, err)
			return
		}
		icon = saved.Badge.Icon
	}
	writeJSON(w, http.StatusOK, map[string]any{"icon": icon, "local": local})
}
