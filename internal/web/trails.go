package web

import (
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func trailPaths(use agentapi.ToolUse) []string {
	paths := toolPaths(use)
	for i, path := range paths {
		paths[i] = editPath(use.Workdir, path)
	}
	slices.Sort(paths)
	return slices.Compact(paths)
}

// toolPaths are the paths an edit-tool call writes, as the call gives them.
func toolPaths(use agentapi.ToolUse) []string {
	var paths []string
	switch use.Tool {
	case "edit", "create":
		if path, _ := use.Args["path"].(string); path != "" {
			paths = append(paths, path)
		}
	case "apply_patch":
		patch, _ := use.Args["patch"].(string)
		for line := range strings.SplitSeq(patch, "\n") {
			for _, prefix := range []string{"*** Update File: ", "*** Add File: ", "*** Delete File: ", "*** Move to: "} {
				if path, ok := strings.CutPrefix(line, prefix); ok && strings.TrimSpace(path) != "" {
					paths = append(paths, strings.TrimSpace(path))
				}
			}
		}
	}
	return paths
}

// trailContextLocked reads sibling edits under the Manager lock. An agent
// gets the note on its first read of the file too: a hook's context reaches
// the model after the call it rides on, so on a read it comes before an
// edit that follows. No mode refuses or holds a call for the note. A read shows
// the file as it is now, so only an edit is told to read it again.
func (m *Manager) trailContextLocked(s *webSession, use agentapi.ToolUse) string {
	paths, next := trailPaths(use), " Re-read it first."
	if path, _ := use.Args["path"].(string); permissionToolKind(use.Tool) == "read" && path != "" {
		paths, next = []string{editPath(use.Workdir, path)}, ""
	}
	if len(paths) == 0 {
		return ""
	}
	if !s.hints.trailTurn.Equal(s.turn.start) {
		s.hints.trailTurn = s.turn.start
		s.hints.trailPaths = nil
	}
	var notes []string
	now := m.now()
	for _, path := range paths {
		// The main agent and each subagent get the note once: one's does
		// not reach the others.
		key := [2]string{use.AgentID, path}
		if s.hints.trailPaths[key] || s.isPlanPath(path) {
			continue
		}
		n := 0
		for _, edit := range m.siblingEditsLocked(s, path) {
			sibling := edit.Session
			if sibling.stage != StageActive || (!turnRunning(sibling.base) && sibling.subagents.running() == 0) || now.Sub(edit.At) > 30*time.Minute || edit.At.After(now) {
				continue
			}
			display := path
			if relative, err := filepath.Rel(s.workdir, path); err == nil {
				display = relative
			}
			notes = append(notes, fmt.Sprintf("uam trail: Thread %q (%s) edited %s %d min ago and is still running.%s", firstNonEmpty(sibling.name, sibling.title, "New thread"), sibling.id, display, int(now.Sub(edit.At)/time.Minute), next))
			n++
			if n == 3 {
				break
			}
		}
		if n > 0 {
			if s.hints.trailPaths == nil {
				s.hints.trailPaths = map[[2]string]bool{}
			}
			s.hints.trailPaths[key] = true
		}
	}
	m.countN("trail_notes", len(notes))
	return strings.Join(notes, "\n")
}
