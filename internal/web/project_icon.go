package web

import (
	"net/http"
	"slices"
)

type badgePatch struct {
	Icon  string `json:"icon"`
	Color string `json:"color"`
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

func validProjectIcon(icon string) bool {
	return slices.ContainsFunc(projectIcons, func(o DecisionOption) bool { return o.ID == icon }) ||
		slices.Contains([]string{"🚀", "🧩", "🎨", "⚡", "🔥", "🌱", "🐙", "🧪", "🪐", "📦"}, icon)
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
	m.mu.Lock()
	p := m.projects[r.PathValue("id")]
	if p == nil {
		m.mu.Unlock()
		writeFailure(w, errProjectNotFound)
		return
	}
	project := *p
	m.mu.Unlock()
	if body.Assign && project.Badge.Icon != "" {
		writeJSON(w, http.StatusOK, map[string]any{"icon": project.Badge.Icon, "local": false})
		return
	}
	options := make([]DecisionOption, 0, len(projectIcons))
	for _, o := range projectIcons {
		if o.ID != body.Exclude {
			options = append(options, o)
		}
	}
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
