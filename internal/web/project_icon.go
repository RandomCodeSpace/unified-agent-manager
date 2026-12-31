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

// projectIcons names every line icon a badge may show, in the order the icon
// picker offers them.
var projectIcons = []string{
	"workflow", "database", "book", "git-branch", "terminal", "server", "chart", "shield", "globe", "code",
	"rocket", "puzzle", "palette", "zap", "flame", "sprout", "turtle", "test-tube", "orbit", "package",
	"bot", "library", "bar-chart", "lock", "app-window", "save", "wrench", "smartphone", "gamepad", "message",
}

// projectEmoji lists the emoji of older badges. They stay until the owner
// chooses again.
var projectEmoji = []string{"🚀", "🧩", "🎨", "⚡", "🔥", "🌱", "🐙", "🧪", "🪐", "📦", "🤖", "📚", "📊", "🔒", "🌐", "💾", "🔧", "📱", "🎮", "💬"}

// suggestedIcons are the icons the decision model chooses a new badge from.
// It takes at most maxDecisionOptions options.
var suggestedIcons = []DecisionOption{
	{ID: "rocket", Description: "Apps, products, launches or deployment"},
	{ID: "bot", Description: "AI, agents, bots or automation"},
	{ID: "library", Description: "Documentation, guides, notes or learning"},
	{ID: "bar-chart", Description: "Reporting, analytics, dashboards or monitoring"},
	{ID: "lock", Description: "Security, identity or access"},
	{ID: "app-window", Description: "Websites, web apps, APIs or networking"},
	{ID: "save", Description: "Storage, databases or data tools"},
	{ID: "wrench", Description: "Command line tools, scripts, infrastructure or developer tools"},
	{ID: "palette", Description: "Design, user interfaces or graphics"},
	{ID: "package", Description: "Libraries, packages, SDKs or general programming"},
}

func validProjectIcon(icon string) bool {
	return slices.Contains(projectIcons, icon) || slices.Contains(projectEmoji, icon)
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
	options := slices.DeleteFunc(slices.Clone(suggestedIcons), func(o DecisionOption) bool { return o.ID == body.Exclude })
	result, err := m.Decide(r.Context(), DecisionRequest{
		Purpose:      "project-icon",
		Instructions: "Choose the icon that best represents the project based only on its name. Abstain if the name gives no useful clue.",
		Input:        project.Name,
		Options:      options,
	})
	icon := result.Choice
	local := err != nil || result.Abstained
	if local {
		icon = options[randomPick(len(options))].ID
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
