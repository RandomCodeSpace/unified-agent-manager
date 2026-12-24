package copilot

import (
	"context"
	"maps"
	"slices"
	"strings"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// webTasksRetry is how long after a failed read of the task list it is read
// again. A failed read of the mode a turn's end waits for waits as long at
// first, and at most modeRetryMax times that. Tests shorten it.
var webTasksRetry = 15 * time.Second

const modeRetryMax = 16

// checkTasksLocked reads background shells and watched agents on its own
// goroutine: a request made on the event goroutine stalls the connection its
// answer arrives on. One read runs at a time; asking during it adds one more.
func (c *conversation) checkTasksLocked() {
	if c.closed {
		return
	}
	if c.sess == nil {
		c.relist = true
		return
	}
	if c.listing {
		c.relist = true
		return
	}
	c.listing = true
	sess := c.sess
	c.goOwned("copilot tasks read", &c.taskRPC, func(ctx context.Context) { c.readTasks(ctx, sess) })
}

func (c *conversation) readTasks(ctx context.Context, sess sdkSession) {
	// Only a read started after the idle can show the CLI still defers it.
	c.mu.Lock()
	afterIdle := c.idleUnresolved
	c.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, webTasksTimeout)
	tasks, err := sess.ListTasks(ctx)
	cancel()
	// Not deferred: after a panic below, listing stays set and no later read
	// would start. The lock that stays held has the service restart (goOwned).
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	if err != nil {
		c.p.poke()
		if c.backgroundTasks != nil {
			snapshot := *c.backgroundTasks
			snapshot.Known = false
			c.backgroundTasks = &snapshot
			c.emitLocked(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &snapshot})
		}
		// Unknown shells and unsettled follow-ups keep the Thread busy;
		// no CLI event may come to read the list again.
		if c.retryTasks == nil {
			c.retryTasks = time.AfterFunc(webTasksRetry, func() {
				c.mu.Lock()
				defer c.mu.Unlock()
				c.retryTasks = nil
				c.checkTasksLocked()
			})
		}
	} else {
		c.applyShellTasksLocked(tasks)
		c.applyTasksLocked(tasks)
		if afterIdle && c.idleUnresolved && attachedShellRunning(tasks) {
			c.finishTurnLocked(nil, time.Now())
		}
	}
	again := c.relist
	c.listing, c.relist = false, false
	if again {
		c.checkTasksLocked()
	}
	c.mu.Unlock()
}

// restoreIdle reads the task list once for a reopened conversation's
// completed and running subagents. Recorded events never say that one still
// takes follow-ups; only the live list does. Nor do they end a subagent the
// CLI stopped without recording its end (a restart killed it): one recorded
// running that the live list holds idle is idle, and one it does not hold
// running is cancelled.
func (c *conversation) restoreIdle(ctx context.Context, subs []agentapi.Subagent) {
	if !slices.ContainsFunc(subs, func(sa agentapi.Subagent) bool {
		return sa.Status == agentapi.SubagentCompleted || sa.Status == agentapi.SubagentRunning
	}) {
		return
	}
	c.taskRPC.Lock()
	defer c.taskRPC.Unlock()
	tasks, err := c.sess.ListTasks(ctx)
	if err != nil {
		c.p.poke()
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := range subs {
		sa := c.subs.byID[subs[i].ID]
		if sa == nil || sa.Status != subs[i].Status || sa.Status != agentapi.SubagentCompleted && sa.Status != agentapi.SubagentRunning {
			continue
		}
		task := agentTask(tasks, sa.ID)
		switch {
		case takesFollowUps(task):
			sa.Status, subs[i].Status = agentapi.SubagentIdle, agentapi.SubagentIdle
			subs[i] = subs[i].Snapshot()
		case sa.Status == agentapi.SubagentRunning && (task == nil || task.Status != rpc.TaskStatusRunning):
			sa.Status, subs[i].Status = agentapi.SubagentCancelled, agentapi.SubagentCancelled
			subs[i] = subs[i].Snapshot()
			c.expireSubagentLocked(sa.ID)
		}
	}
}

// attachedShellRunning reports whether tasks hold a running attached shell:
// work the CLI withholds session.idle for.
func attachedShellRunning(tasks []rpc.TaskInfo) bool {
	return slices.ContainsFunc(tasks, func(task rpc.TaskInfo) bool {
		shell, ok := task.(*rpc.TaskShellInfo)
		return ok && shell.AttachmentMode == rpc.TaskShellInfoAttachmentModeAttached && shell.Status == rpc.TaskStatusRunning
	})
}

// autopilotStoppedLocked notes the main agent's session.autopilot_stopped.
// CLI 1.0.103 sends it before the run's assistant.idle and session.idle,
// which then end the turn; an idle already withheld ends it here. Older CLIs
// keep the task_complete and task-list paths. A background timeout after an
// accepted task_complete leaves the task finished, as the SDK reports it.
func (c *conversation) autopilotStoppedLocked(d *rpc.SessionAutopilotStoppedData, at time.Time) {
	requestID := ""
	if d.RequestID != nil {
		requestID = *d.RequestID
	}
	log.Info("copilot autopilot stopped", "conversation", c.id, "reason", d.Reason, "request_id", requestID)
	if (c.turnRunning || c.sending > 0) && c.turnErr == "" && (d.Reason == "error" || d.Reason == "background_timeout" && !c.taskCompleted) {
		c.turnErr = "Autopilot stopped: " + strings.ReplaceAll(d.Reason, "_", " ")
		c.turnFailure = agentapi.TurnFailure{Kind: agentapi.ErrorOther}
	}
	c.autopilotStopped, c.taskCompleted = true, true
	if c.idleUnresolved {
		c.assistantIdleSeen = true
		c.finishTurnLocked(copilot.Bool(d.Reason == "aborted"), at)
	}
}

func (c *conversation) applyShellTasksLocked(tasks []rpc.TaskInfo) {
	snapshot := agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{}}
	for _, task := range tasks {
		shell, ok := task.(*rpc.TaskShellInfo)
		if !ok {
			continue
		}
		item := agentapi.BackgroundTask{
			ID: shell.ID, Command: clip(displaytext.Sanitize(shell.Command), maxToolText),
			Description: clip(displaytext.Sanitize(shell.Description), maxErrorText),
			Status:      string(shell.Status), StartedAt: shell.StartedAt,
			// The CLI keeps a readable log only for a detached shell.
			OutputUnreadable: shell.AttachmentMode == rpc.TaskShellInfoAttachmentModeAttached,
			Sync:             shell.ExecutionMode != nil && *shell.ExecutionMode == rpc.TaskExecutionModeSync,
			StopRefused:      c.stopRefused[shell.ID] && shell.Status == rpc.TaskStatusRunning,
		}
		if shell.CompletedAt != nil {
			item.EndedAt = *shell.CompletedAt
		}
		snapshot.Tasks = append(snapshot.Tasks, item)
	}
	// A mark goes with its running shell: one that ended or left the list
	// has none, and a shell that later takes its ID is not marked.
	maps.DeleteFunc(c.stopRefused, func(id string, _ bool) bool {
		return !slices.ContainsFunc(snapshot.Tasks, func(t agentapi.BackgroundTask) bool { return t.ID == id && t.StopRefused })
	})
	if c.backgroundTasks == nil && len(snapshot.Tasks) == 0 && !c.reportEmptyTasks {
		return
	}
	c.reportEmptyTasks = false
	if c.backgroundTasks != nil && c.backgroundTasks.Known && slices.Equal(c.backgroundTasks.Tasks, snapshot.Tasks) {
		return
	}
	c.backgroundTasks = &snapshot
	c.emitLocked(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &snapshot})
}

// applyTasksLocked discovers reused agents and settles watched follow-ups. Only
// the entry for the exact agent counts. It is idle when the list says idle;
// a finished agent is otherwise left completed, and a follow-up ends with the
// status the list reports. The end of a background agent's follow-up wakes
// the main agent, as the end of its first run does (expectWakeLocked).
func (c *conversation) applyTasksLocked(tasks []rpc.TaskInfo) {
	for _, task := range tasks {
		t, ok := task.(*rpc.TaskAgentInfo)
		if !ok || t.Status != rpc.TaskStatusRunning {
			continue
		}
		sa := c.subs.byID[t.ID]
		if sa == nil {
			continue
		}
		// Right after completion, the list can still describe the original
		// run. Reopen a watched record only with a newer active period.
		if _, watched := c.watch[t.ID]; watched && (t.ActiveStartedAt == nil || !t.ActiveStartedAt.After(sa.EndedAt)) {
			continue
		}
		started := time.Now()
		if t.ActiveStartedAt != nil {
			started = *t.ActiveStartedAt
		}
		c.resumeSubagentLocked(t.ID, started)
	}
	for id, sent := range c.watch {
		sa, t := c.subs.byID[id], agentTask(tasks, id)
		followUp := sa != nil && sa.Status == agentapi.SubagentRunning
		if !followUp && (sa == nil || sa.Status != agentapi.SubagentCompleted) {
			delete(c.watch, id) // an event ended it meanwhile
			continue
		}
		if t == nil && followUp || t != nil && t.Status == rpc.TaskStatusRunning || followUp && taskEndedBefore(t, sent) {
			continue // not settled yet
		}
		delete(c.watch, id)
		status := agentapi.SubagentCompleted
		switch {
		case takesFollowUps(t):
			status = agentapi.SubagentIdle
		case !followUp:
			continue
		case t.Status == rpc.TaskStatusFailed:
			status = agentapi.SubagentFailed
			if t.Error != nil {
				sa.Error = clip(displaytext.Sanitize(*t.Error), maxErrorText)
			}
		case t.Status == rpc.TaskStatusCancelled:
			status = agentapi.SubagentCancelled
			if cause := c.subs.cause[id]; cause != "" {
				sa.Error = cause
			}
			c.expireSubagentLocked(id)
		}
		sa.Status = status
		if followUp && sa.Background && (status == agentapi.SubagentIdle || status == agentapi.SubagentCompleted) {
			c.expectWakeLocked()
		}
		c.endAgentPhaseLocked(id)
		c.subagentEndedLocked(id)
		if sa.EndedAt.IsZero() {
			sa.EndedAt = time.Now()
			if t.IdleSince != nil && t.Status == rpc.TaskStatusIdle {
				sa.EndedAt = *t.IdleSince
			} else if t.CompletedAt != nil {
				sa.EndedAt = *t.CompletedAt
			}
		}
		v := sa.Snapshot()
		c.emitLocked(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &v})
	}
	c.settlePhaseLocked(tasks)
}

// agentTask returns the task list's entry for exactly agentID, or nil.
func agentTask(tasks []rpc.TaskInfo, agentID string) *rpc.TaskAgentInfo {
	for _, t := range tasks {
		if a, ok := t.(*rpc.TaskAgentInfo); ok && a.ID == agentID {
			return a
		}
	}
	return nil
}

// taskEndedBefore rejects an old idle or completed period as evidence that
// the new follow-up ended. Entries without a timestamp remain authoritative.
func taskEndedBefore(t *rpc.TaskAgentInfo, sent time.Time) bool {
	if sent.IsZero() || t == nil {
		return false
	}
	if t.Status == rpc.TaskStatusIdle {
		return t.IdleSince != nil && !t.IdleSince.After(sent)
	}
	return t.CompletedAt != nil && !t.CompletedAt.After(sent)
}

// takesFollowUps reports a task-list entry that waits for a follow-up: an
// idle one, in either execution mode. Copilot tells the main agent how a
// background agent's follow-up ended, not a synchronous one's.
func takesFollowUps(t *rpc.TaskAgentInfo) bool {
	return t != nil && t.Status == rpc.TaskStatusIdle
}
