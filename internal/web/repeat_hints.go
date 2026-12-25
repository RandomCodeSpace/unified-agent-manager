package web

import (
	"encoding/json"
	"os"
	"regexp"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/stats"
)

const (
	repeatedReadHint = "uam repeat: this file has not changed since you made the same read earlier in this turn."
	repeatedFailHint = "uam repeat: this command failed the same way twice, and nothing but reads came between. Unless it waits for something outside this thread, change something before you run it again."

	// maxKeptReads bounds the reads of a turn repeatHint compares with.
	maxKeptReads = 1024
)

// lookTools change nothing, so a command fails the same way after them.
var lookTools = map[string]bool{"view": true, "read_file": true, "grep": true, "glob": true, "report_intent": true}

// runDetails are the parts of a command's output that differ when it fails the
// same way: how long something took, and the shell tool's own last line.
var runDetails = regexp.MustCompile(`(?m)\b(?:\d+(?:\.\d+)?(?:h|m|s|ms|µs))+\b|^<[^>\n]*exit code \d+>\s*$`)

// threadHints is what the hints to a Thread's agent know.
type threadHints struct {
	// reads are the files the reads of the turn that began at readsTurn found.
	readsTurn time.Time
	reads     map[[2]string]os.FileInfo // agent ID, arguments
	// trailPaths are the files of the turn that began at trailTurn for which
	// an agent was told of another Thread's edit (trails.go).
	trailTurn  time.Time
	trailPaths map[[2]string]bool // agent ID ("" is the main agent), path
	// failedHosts counts the failed web fetches of all its agents, whatever
	// the turn, by host (fetchHint).
	failedHosts map[string]int
}

// repeatHint is one line for the agent on a call that will tell it nothing new:
// a read of a file that did not change since its same read in this turn, or a
// command that failed twice the same way with nothing but reads between. The
// call always runs: uam cannot see all a command depends on, as a server that
// starts. "" for any other call.
func (m *Manager) repeatHint(s *webSession, use agentapi.ToolUse) string {
	path, _ := use.Args["path"].(string)
	command, _ := use.Args["command"].(string)
	hint := ""
	switch {
	case permissionToolKind(use.Tool) == "read" && path != "":
		info, err := os.Stat(editPath(use.Workdir, path))
		if err != nil || !info.Mode().IsRegular() {
			return ""
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		if s.readUnchanged(use, info) {
			hint = repeatedReadHint
		}
	case commandTools[use.Tool] && command != "" && !stats.ShellPoll.MatchString(command):
		m.mu.Lock()
		defer m.mu.Unlock()
		if s.failedTwice(use, command) {
			hint = repeatedFailHint
		}
	}
	if hint != "" {
		m.count("repeat_hints")
	}
	return hint
}

// readUnchanged reports whether the agent of use made the same read in this
// turn, and info is the file it read then. It keeps info for the next one. The
// caller holds mu.
func (s *webSession) readUnchanged(use agentapi.ToolUse, info os.FileInfo) bool {
	args, err := json.Marshal(use.Args)
	if err != nil {
		return false
	}
	if !s.hints.readsTurn.Equal(s.turn.start) || len(s.hints.reads) >= maxKeptReads {
		s.hints.readsTurn, s.hints.reads = s.turn.start, nil
	}
	key := [2]string{use.AgentID, string(args)}
	last := s.hints.reads[key]
	if s.hints.reads == nil {
		s.hints.reads = map[[2]string]os.FileInfo{}
	}
	s.hints.reads[key] = info
	// A file moved here can be older than the read, so the time alone does not
	// tell.
	if last == nil || !os.SameFile(last, info) || last.Size() != info.Size() || !last.ModTime().Equal(info.ModTime()) {
		return false
	}
	// The call before may have been refused, or have failed.
	for _, it := range slices.Backward(s.items.all) {
		if it.Time.Before(s.turn.start) {
			return false
		}
		if it.Tool == nil || it.AgentID != use.AgentID || it.Tool.Name != use.Tool || it.Tool.Status != agentapi.ToolCompleted {
			continue
		}
		var input map[string]any
		if json.Unmarshal([]byte(it.Tool.Input), &input) == nil {
			if same, err := json.Marshal(input); err == nil && string(same) == key[1] {
				return true
			}
		}
	}
	return false
}

// failedTwice reports whether the last two calls of this turn that were not
// reads are both this agent's command, failed with the same exit code and
// output. The caller holds mu.
func (s *webSession) failedTwice(use agentapi.ToolUse, command string) bool {
	var last *agentapi.ToolCall
	for _, it := range slices.Backward(s.items.all) {
		switch {
		case it.Time.Before(s.turn.start):
			return false
		case it.Kind == agentapi.ItemAssistant || it.Kind == agentapi.ItemReasoning || it.Tool != nil && (lookTools[it.Tool.Name] || it.ID == use.ToolCallID):
			continue
		case it.Tool == nil || it.AgentID != use.AgentID || !commandTools[it.Tool.Name] || toolCommand(it.Tool) != command:
			return false // the owner, uam or another call can have changed what it depends on
		}
		exit := exitOf(it.Tool)
		if exit == nil || *exit == 0 {
			return false
		}
		if last != nil {
			return *exitOf(last) == *exit && runDetails.ReplaceAllString(last.Output, "") == runDetails.ReplaceAllString(it.Tool.Output, "")
		}
		last = it.Tool
	}
	return false
}
