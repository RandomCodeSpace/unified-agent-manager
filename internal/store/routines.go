package store

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// Routine schedule kinds: daily at a time, Monday to Friday at a time, every
// N hours, weekly on one day at a time, or once on a date at a time. Times are
// the service's local time.
// The event kinds fire on the Project repository's events, polled with gh or
// glab: an open issue gets Label, a pull or merge request opens, or a
// pipeline fails on the default branch.
const (
	ScheduleDaily    = "daily"
	ScheduleWeekdays = "weekdays"
	ScheduleHours    = "hours"
	ScheduleWeekly   = "weekly"
	ScheduleOnce     = "once"

	ScheduleIssueLabel     = "issue_label"
	ScheduleRequestOpened  = "request_opened"
	SchedulePipelineFailed = "pipeline_failed"
)

// Routine bounds: every N hours takes 1 to MaxRoutineHours; a day allows 1 to
// MaxRoutineRunsPerDay runs, and a run 1 to MaxRoutineMinutes minutes.
// MaxRoutineRuns is how many runs a routine's history keeps, newest last.
const (
	MaxRoutineHours      = 24
	MaxRoutineRunsPerDay = 100
	MaxRoutineMinutes    = 720
	MaxRoutineRuns       = 100
	// MaxRoutineLabelBytes bounds an issue label; MaxRoutineSeen the events
	// a routine remembers as seen, newest last.
	MaxRoutineLabelBytes = 100
	MaxRoutineSeen       = 500
)

// RoutineSchedule is when a routine runs. Time is "HH:MM" (24-hour) for every
// kind but hours; Hours is set only for hours, and Weekday (0 Sunday to 6
// Saturday) only for weekly. Weekday is always written: 0 is Sunday. Date is
// "YYYY-MM-DD", only for once.
type RoutineSchedule struct {
	Kind    string `json:"kind"`
	Time    string `json:"time,omitempty"`
	Hours   int    `json:"hours,omitempty"`
	Weekday int    `json:"weekday"`
	Date    string `json:"date,omitempty"`
	// Label is the issue label of an issue_label schedule.
	Label string `json:"label,omitempty"`
}

// Event reports whether s fires on a repository event, not the clock.
func (s RoutineSchedule) Event() bool {
	switch s.Kind {
	case ScheduleIssueLabel, ScheduleRequestOpened, SchedulePipelineFailed:
		return true
	}
	return false
}

// Clock returns the schedule's hour and minute.
func (s RoutineSchedule) Clock() (hour, minute int, err error) {
	t, err := time.Parse("15:04", s.Time)
	if err != nil || len(s.Time) != 5 {
		return 0, 0, fmt.Errorf("time must be HH:MM, such as 09:00")
	}
	return t.Hour(), t.Minute(), nil
}

// Validate reports why s is not a schedule a routine can have.
func (s RoutineSchedule) Validate() error {
	if s.Event() {
		switch {
		case s.Time != "" || s.Hours != 0 || s.Weekday != 0 || s.Date != "":
			return fmt.Errorf("an event takes no time, hours, day or date")
		case s.Kind == ScheduleIssueLabel && (strings.TrimSpace(s.Label) != s.Label || s.Label == "" || len(s.Label) > MaxRoutineLabelBytes || hasControlChar(s.Label)):
			return fmt.Errorf("a label is 1 to %d bytes without control characters or surrounding spaces", MaxRoutineLabelBytes)
		case s.Kind != ScheduleIssueLabel && s.Label != "":
			return fmt.Errorf("only an issue label event takes a label")
		}
		return nil
	}
	if s.Label != "" {
		return fmt.Errorf("only an issue label event takes a label")
	}
	if s.Date != "" && s.Kind != ScheduleOnce {
		return fmt.Errorf("only once takes a date")
	}
	switch s.Kind {
	case ScheduleHours:
		if s.Hours < 1 || s.Hours > MaxRoutineHours {
			return fmt.Errorf("every N hours takes 1 to %d hours", MaxRoutineHours)
		}
		if s.Time != "" || s.Weekday != 0 {
			return fmt.Errorf("every N hours takes no time or day")
		}
		return nil
	case ScheduleOnce:
		if _, err := time.Parse(time.DateOnly, s.Date); err != nil {
			return fmt.Errorf("date must be YYYY-MM-DD, such as 2026-12-24")
		}
	case ScheduleDaily, ScheduleWeekdays, ScheduleWeekly:
	default:
		return fmt.Errorf("schedule must be daily, weekdays, hours, weekly, once, issue_label, request_opened or pipeline_failed")
	}
	if _, _, err := s.Clock(); err != nil {
		return err
	}
	if s.Hours != 0 {
		return fmt.Errorf("only every N hours takes hours")
	}
	if s.Weekday < 0 || s.Weekday > 6 || (s.Kind != ScheduleWeekly && s.Weekday != 0) {
		return fmt.Errorf("weekday must be 0 (Sunday) to 6 (Saturday), and only for weekly")
	}
	return nil
}

// WebRoutineRun is one firing of a routine: when, what started it, the Task it
// created and how it ended. Outcome is running until the run ends; Reason
// explains a skip or a failure.
type WebRoutineRun struct {
	ID      string    `json:"id"`
	At      time.Time `json:"at"`
	Trigger string    `json:"trigger"`
	TaskID  string    `json:"task_id,omitempty"`
	Outcome string    `json:"outcome"`
	Reason  string    `json:"reason,omitempty"`
	EndedAt time.Time `json:"ended_at,omitzero"`
	// Event is the repository event that fired an event run.
	Event RoutineEvent `json:"event,omitzero"`
}

// RoutineTask keeps the most recent run that created a Thread, even after
// skipped attempts have pushed that run out of the visible history.
type RoutineTask struct {
	RunID   string    `json:"run_id"`
	TaskID  string    `json:"task_id"`
	At      time.Time `json:"at"`
	Outcome string    `json:"outcome"`
}

// RoutineEvent is a repository event a routine fired on: its reference
// ("issue #12", "pull request #7", "merge request !7", "pipeline #4182"),
// title and web address, as the host gave them.
type RoutineEvent struct {
	Ref   string `json:"ref"`
	Title string `json:"title,omitempty"`
	URL   string `json:"url,omitempty"`
}

// WebRoutineEvents is what an event routine has already seen: the keys of
// the events, newest last, at most MaxRoutineSeen. A nil one has not polled
// yet: its first poll takes what is there as seen and fires nothing.
type WebRoutineEvents struct {
	Seen []string `json:"seen"`
}

// WebRoutine is recurring work in a Project: on its schedule, the web service
// starts a Task with Prompt on Model. NextRun is the next due firing, zero
// while paused; Runs is the newest MaxRoutineRuns firings, oldest first.
// Autopilot turns autopilot on in each run's Task: it keeps working until
// the agent calls task_complete or the run's time limit stops it. NoSubagents
// keeps a run from starting subagents; a routine from before it has them.
// MyComputer and MyBrowser give a run the owner's own computer and browser,
// when they are on in the settings too. They say yes and not no, so that a
// routine from before them, or one that an older version wrote without them,
// has neither. Place is
// where each run's Task works: nil is the Project's folder; Mode "worktree"
// is a new worktree and branch for every run, started from Base ("" starts
// where a new Task's worktree does). Its Branch, Worktree and Named are a
// made place's and stay empty. Budget is the budget each run's Task starts
// with, its Credits and QuotaPercent only; nil is none. DoneRun is the run
// that used up a one-time routine, which is then not Enabled; "" before it,
// after a new time and for every other kind.
type WebRoutine struct {
	ID            string          `json:"id"`
	ProjectID     string          `json:"project_id"`
	Name          string          `json:"name"`
	Prompt        string          `json:"prompt"`
	Provider      string          `json:"provider"`
	Model         string          `json:"model"`
	Schedule      RoutineSchedule `json:"schedule"`
	Enabled       bool            `json:"enabled"`
	Mode          Mode            `json:"mode"`
	Autopilot     bool            `json:"autopilot,omitempty"`
	NoSubagents   bool            `json:"no_subagents,omitempty"`
	MyComputer    bool            `json:"my_computer,omitempty"`
	MyBrowser     bool            `json:"my_browser,omitempty"`
	MaxRunsPerDay int             `json:"max_runs_per_day"`
	MaxMinutes    int             `json:"max_minutes"`
	Place         *WebPlace       `json:"place,omitempty"`
	Budget        *Budget         `json:"budget,omitempty"`
	CreatedAt     time.Time       `json:"created_at"`
	NextRun       time.Time       `json:"next_run,omitzero"`
	DoneRun       string          `json:"done_run,omitempty"`
	Runs          []WebRoutineRun `json:"runs,omitempty"`
	// Launch attempts count on their local calendar day, including failures.
	RunDay    string      `json:"run_day,omitempty"`
	RunsOnDay int         `json:"runs_on_day,omitempty"`
	LastTask  RoutineTask `json:"last_task,omitzero"`
	// Events is what an event routine has seen; nil for a clock routine.
	Events *WebRoutineEvents `json:"events,omitempty"`

	unknown map[string]json.RawMessage
}

type webRoutineAlias WebRoutine

var knownWebRoutineFields = knownKeys[WebRoutine]()

func (r WebRoutine) MarshalJSON() ([]byte, error) {
	return marshalUnknownJSON(webRoutineAlias(r), r.unknown, knownWebRoutineFields)
}

func (r *WebRoutine) UnmarshalJSON(data []byte) error {
	return decodeKnown(data, (*webRoutineAlias)(r), &r.unknown, knownWebRoutineFields)
}

// dropInvalidRoutines sets aside stored routines this version cannot run: a
// bad ID, an unreadable Project, an unusable schedule, mode, limit or place.
// A routine with a place that is not a new worktree is set aside, not moved to
// the Project's folder, where its runs were not meant to work. A routine whose
// Project is gone is removed, so it never outlives one. Runs beyond
// MaxRoutineRuns are cut, oldest first.
func dropInvalidRoutines(cfg *Config, a *aside) {
	for key, r := range cfg.WebRoutines {
		reason := ""
		_, project := cfg.WebProjects[r.ProjectID]
		if _, unread := a.raw().WebProjects[r.ProjectID]; !project && !unread && r.ProjectID != "" {
			log.Warn("removing a routine whose project is gone", "key", key)
			delete(cfg.WebRoutines, key)
			continue
		}
		switch {
		case r.ID == "" || r.ID != key || isUnsafeArgv(r.ID):
			reason = "invalid id"
		case !project:
			reason = "its project cannot be used"
		case r.Schedule.Validate() != nil:
			reason = "invalid schedule"
		case r.Mode != ModeSafe && r.Mode != ModeYolo:
			reason = "invalid mode"
		case r.MaxRunsPerDay < 1 || r.MaxRunsPerDay > MaxRoutineRunsPerDay || r.MaxMinutes < 1 || r.MaxMinutes > MaxRoutineMinutes:
			reason = "invalid limits"
		case r.Provider == "" || hasControlChar(r.Provider) || len(r.Provider) > maxWebModelBytes || hasControlChar(r.Model) || len(r.Model) > maxWebModelBytes:
			reason = "invalid model"
		case r.Place != nil && r.Place.Mode != "worktree":
			reason = "invalid place"
		}
		if reason != "" {
			a.keep("routine", reason, a.raw().WebRoutines[key], key, "web_routines")
			delete(cfg.WebRoutines, key)
			continue
		}
		if n := len(r.Runs); n > MaxRoutineRuns {
			r.Runs = r.Runs[n-MaxRoutineRuns:]
			cfg.WebRoutines[key] = r
		}
	}
	if len(cfg.WebRoutines) == 0 {
		cfg.WebRoutines = nil
	}
}
