package web

import (
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

// commandsBehind counts the commands that run behind the agents: not the ones
// an agent waits on, which are steps of its work.
func (s *webSession) commandsBehind() int {
	if s.conv == nil || s.subagents.backgroundTasks == nil {
		return 0
	}
	n := 0
	for _, task := range s.subagents.backgroundTasks.Tasks {
		if task.Running() && !task.Sync {
			n++
		}
	}
	return n
}

// runningBackgroundTasks counts the background shells of s's open
// conversation last reported as running. A closed conversation runs
// none, whatever its last snapshot said.
func (s *webSession) runningBackgroundTasks() int {
	if s.conv == nil || s.subagents.backgroundTasks == nil {
		return 0
	}
	n := 0
	for _, task := range s.subagents.backgroundTasks.Tasks {
		if task.Running() {
			n++
		}
	}
	return n
}

func (m *Manager) backgroundTasksLocked(s *webSession, snapshot agentapi.BackgroundTasks) {
	snapshot.Tasks = slices.Clone(snapshot.Tasks)
	for i := range snapshot.Tasks {
		task := &snapshot.Tasks[i]
		task.Command = clampText(displaytext.Sanitize(task.Command), maxToolText)
		task.Description = clampText(displaytext.Sanitize(task.Description), maxLabelText)
	}
	if commandEnded(s.subagents.backgroundTasks, snapshot) {
		m.filesChangedLocked(s.workdir, false)
	}
	s.subagents.backgroundTasks = &snapshot
	m.broadcastLocked("background_tasks", s.id, func(seq uint64) any {
		return backgroundTasksEvent{Seq: seq, SessionID: s.id, BackgroundTasks: snapshot}
	})
}

// schedulesLocked replaces s's native schedule snapshot with a bounded,
// sanitized copy of snapshot, or releases it (nil), and publishes it.
func (m *Manager) schedulesLocked(s *webSession, snapshot *agentapi.ScheduleSnapshot) {
	if snapshot != nil {
		own := *snapshot
		own.Reason = clampText(displaytext.Sanitize(own.Reason), maxLabelText)
		if len(own.Entries) > agentapi.MaxSchedules {
			own.Known, own.Truncated = false, true
		}
		own.Entries = slices.Clone(own.Entries[:min(len(own.Entries), agentapi.MaxSchedules)])
		if own.Entries == nil {
			own.Entries = []agentapi.ScheduleEntry{}
		}
		for i := range own.Entries {
			entry := &own.Entries[i]
			entry.ID = clampText(displaytext.Sanitize(entry.ID), maxLabelText)
			entry.Cron = clampText(displaytext.Sanitize(entry.Cron), maxLabelText)
			entry.Timezone = clampText(displaytext.Sanitize(entry.Timezone), maxLabelText)
		}
		snapshot = &own
	}
	s.schedules = snapshot
	m.broadcastLocked("schedules", s.id, func(seq uint64) any {
		return schedulesEvent{Seq: seq, SessionID: s.id, Schedules: snapshot}
	})
}

func (m *Manager) forgetBackgroundTaskStateLocked(s *webSession) {
	m.forgetMCPStatusLocked(s)
	m.peerGoneLocked(s)
	m.forgetTurnTimingLocked(s)
	m.forgetTodosLocked(s)
	// No subagent or compaction outlives its conversation here.
	s.turn.phase = nil
	m.updatePhaseLocked(s)
	if s.schedules != nil {
		m.schedulesLocked(s, nil)
	}
	if s.execution.state != nil {
		state := *s.execution.state
		state.Known = false
		s.execution.state = &state
	}
	if s.subagents.backgroundTasks != nil && s.subagents.backgroundTasks.Known {
		snapshot := *s.subagents.backgroundTasks
		snapshot.Known = false
		m.backgroundTasksLocked(s, snapshot)
	}
}
