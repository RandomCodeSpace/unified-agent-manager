package web

import (
	"context"
	"errors"
	"net/http"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// msgShellStopRefused says that a shell cannot be stopped from uam, which
// from then on does not count it as running.
const msgShellStopRefused = "UAM cannot stop this shell: Copilot refused the stop and still lists it as running, so it keeps running until it ends. End it from a terminal if you need to. UAM no longer counts it as running work."

type BackgroundTaskCancellation struct {
	Accepted        bool                     `json:"accepted"`
	BackgroundTasks agentapi.BackgroundTasks `json:"background_tasks"`
}

func (m *Manager) CancelBackgroundTask(id, taskID string) (BackgroundTaskCancellation, error) {
	s, err := m.lookup(id)
	if err != nil {
		return BackgroundTaskCancellation{}, err
	}
	s.op.Lock()
	defer s.op.Unlock()
	return m.cancelBackgroundTask(s, taskID, nil)
}

func (m *Manager) cancelBackgroundTask(s *webSession, taskID string, expected agentapi.Conversation) (BackgroundTaskCancellation, error) {
	m.mu.Lock()
	if expected != nil && s.conv != expected {
		m.mu.Unlock()
		return BackgroundTaskCancellation{}, nil
	}
	err := s.readOnlyLocked()
	if err == nil && (s.removed || m.closed || s.conv == nil || s.state() == StateStarting) {
		err = newError(http.StatusConflict, "the thread has no active provider conversation")
	}
	if err == nil && expected == nil && (s.subagents.backgroundTasks == nil || !s.subagents.backgroundTasks.Known) {
		err = newError(http.StatusConflict, "background shell state is unknown; refresh before stopping")
	}
	if err == nil && s.subagents.backgroundTasks != nil && s.subagents.backgroundTasks.Known {
		index := slices.IndexFunc(s.subagents.backgroundTasks.Tasks, func(task agentapi.BackgroundTask) bool { return task.ID == taskID })
		if expected != nil && (index < 0 || !s.subagents.backgroundTasks.Tasks[index].Running()) {
			m.mu.Unlock()
			return BackgroundTaskCancellation{}, nil
		}
		if index < 0 {
			err = newError(http.StatusNotFound, "background shell task not found")
		} else if s.subagents.backgroundTasks.Tasks[index].StopRefused {
			err = newError(http.StatusConflict, msgShellStopRefused)
		} else if !s.subagents.backgroundTasks.Tasks[index].Running() {
			err = newError(http.StatusConflict, "background shell task is not running")
		}
	}
	if err == nil && !m.infos[s.provider].Capabilities.Cancel {
		err = newError(http.StatusConflict, "this provider cannot stop background shell tasks")
	}
	conv := s.conv
	m.mu.Unlock()
	if err != nil {
		return BackgroundTaskCancellation{}, err
	}
	controller, ok := conv.(agentapi.BackgroundTaskController)
	if !ok {
		return BackgroundTaskCancellation{}, newError(http.StatusConflict, "this provider cannot stop background shell tasks")
	}
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	snapshot, err := controller.CancelBackgroundTask(ctx, taskID)
	cancel()
	m.mu.Lock()
	if s.conv == conv {
		before := m.summaryLocked(s)
		m.backgroundTasksLocked(s, snapshot)
		m.changedLocked(s, before)
	}
	m.mu.Unlock()
	switch {
	case expected != nil && (errors.Is(err, agentapi.ErrBackgroundTaskNotFound) || errors.Is(err, agentapi.ErrBackgroundTaskInactive)) &&
		!slices.ContainsFunc(snapshot.Tasks, func(task agentapi.BackgroundTask) bool { return task.ID == taskID && task.Running() }):
		// Already ended; a shell the provider still lists as running was not stopped.
		return BackgroundTaskCancellation{BackgroundTasks: snapshot}, nil
	case err == nil:
		return BackgroundTaskCancellation{Accepted: true, BackgroundTasks: snapshot}, nil
	case errors.Is(err, agentapi.ErrBackgroundTaskStopRefused):
		return BackgroundTaskCancellation{}, newError(http.StatusConflict, msgShellStopRefused)
	case errors.Is(err, agentapi.ErrBackgroundTaskNotFound):
		return BackgroundTaskCancellation{}, newError(http.StatusNotFound, "background shell task not found")
	case errors.Is(err, agentapi.ErrBackgroundTaskInactive), errors.Is(err, agentapi.ErrClosed):
		return BackgroundTaskCancellation{}, newError(http.StatusConflict, "the provider did not accept the shell stop: %s", shortError(err))
	default:
		return BackgroundTaskCancellation{}, newError(http.StatusBadGateway, "could not stop the background shell task: %s", shortError(err))
	}
}

func (s *Server) handleCancelBackgroundTask(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.CancelBackgroundTask(r.PathValue("id"), r.PathValue("task_id")))
}
