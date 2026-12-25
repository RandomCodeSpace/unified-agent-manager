package store

import (
	"reflect"
	"strings"
)

// WebSwitches are the web settings that are off until the owner turns them
// on. A field here is the only Go declaration of a switch: its JSON key in the
// settings file and in the HTTP API, its default and its description. A
// switch that is off is left out of both. The two places in the browser are in
// docs/reference/http-api.md, "Add a switch to the settings".
type WebSwitches struct {
	// CheckGate runs a Project's check command after a turn that edited
	// files and sends a failure back to the agent (check_gate.go).
	CheckGate bool `json:"check_gate,omitempty"`
	// RetitleThreads has the Decision model check a Thread's title every
	// third turn that ends with a reply, and the Utility model retitle it
	// when it is out of date (titles.go).
	RetitleThreads bool `json:"retitle_threads,omitempty"`
	// AutoModeRecovery lets the provider offer to finish a rate-limited
	// request on Fusion, after the owner agrees (agentapi.ProviderSettings).
	AutoModeRecovery bool `json:"auto_mode_recovery,omitempty"`
	// SecretInput sends password prompts of agents' commands to the owner and
	// gives Threads the uam_run_with_secret tool, whose value the agent does
	// not see (secret_run.go).
	SecretInput bool `json:"secret_input,omitempty"`
	// TokenWarning has the browser hold a message with a token of a known form
	// until the owner takes it out or sends it anyway. Only the browser reads
	// the text (web/packages/ui/src/lib/tokens.ts).
	TokenWarning bool `json:"token_warning,omitempty"`
	// CIFixLoop sends a Thread's failed pipeline back to it as a uam turn
	// (ci_loop.go).
	CIFixLoop bool `json:"ci_fix_loop,omitempty"`
	// ReviewFeedback sends new review comments on a Thread's pull or merge
	// request back to it (review_loop.go).
	ReviewFeedback bool `json:"review_feedback,omitempty"`
	// MergeWhenGreen merges a Thread's pull or merge request once it is green
	// (review_loop.go).
	MergeWhenGreen bool `json:"merge_when_green,omitempty"`
	// Ship offers Ship, which takes one Thread's work to a merged pull or
	// merge request (ship.go).
	Ship bool `json:"ship,omitempty"`
	// ShipReview has a second model look at the changes a Ship is about to
	// merge, once (ship_review.go).
	ShipReview bool `json:"ship_review,omitempty"`
	// KeepRemoteBranches leaves the copy on origin of a merged branch uam made,
	// which uam deletes with the local one otherwise (branch_remote.go).
	KeepRemoteBranches bool `json:"keep_remote_branches,omitempty"`
	// ThreadsInFolder has the browser start new Threads in the Project's folder,
	// not in a new worktree from origin's default branch.
	ThreadsInFolder bool `json:"threads_in_folder,omitempty"`
	// RoutineEvents lets routines fire on repository events
	// (routine_events.go).
	RoutineEvents bool `json:"routine_events,omitempty"`
	// OpenIssues lists the open issues of the Project's repository, and on
	// GitLab those assigned to the account, on the new thread page
	// (open_issues.go).
	OpenIssues bool `json:"open_issues,omitempty"`
	// SpecKit offers new Threads to build their first message with Spec Kit
	// (spec_kit.go).
	SpecKit bool `json:"spec_kit,omitempty"`
	// Backups turns on Settings → Backups and its routes: making and
	// restoring backups of UAM's data (backups.go).
	Backups bool `json:"backups,omitempty"`
	// ThreadMessages lets Threads message each other with uam_send
	// (messages.go).
	ThreadMessages bool `json:"thread_messages,omitempty"`
	// HandoffEvidence adds a child Thread's outcome, failed or unverified
	// checks, commits ahead and merge check to its creator's end notes
	// (handoff.go).
	HandoffEvidence bool `json:"handoff_evidence,omitempty"`
	// KeepCache keeps the prompt cache of a Thread active while its main agent
	// waits for subagents, with very small messages (the Copilot adapter's
	// keep_cache.go).
	KeepCache bool `json:"keep_cache,omitempty"`
	// ProviderIcons shows on each Thread's sidebar row the brands of the
	// models it used (SessionSummary.Usage).
	ProviderIcons bool `json:"provider_icons,omitempty"`
	// MyBrowser gives Threads the uam_browser tool, which gets the browser on
	// the owner's own computer ready for playwright-cli (browser).
	MyBrowser bool `json:"my_browser,omitempty"`
	// ServerBrowser gives Threads the same tool for a Chrome that uam runs on
	// this server.
	ServerBrowser bool `json:"server_browser,omitempty"`
	// ServerBrowserNoSandbox starts that Chrome without its sandbox, for a server
	// on which it cannot make one, as in many containers.
	ServerBrowserNoSandbox bool `json:"server_browser_no_sandbox,omitempty"`
	// MyComputer gives Threads the uam_powershell tool, which runs commands on
	// the owner's own Windows computer (computer).
	MyComputer bool `json:"my_computer,omitempty"`
	// Autopilot lets the owner turn autopilot on in a Thread (autopilot.go);
	// a routine's own choice does not depend on it.
	Autopilot bool `json:"autopilot,omitempty"`
	// GitLabAutoInvestigate starts an investigation when a Task's own GitLab
	// pipeline fails (gitlab_monitor.go).
	GitLabAutoInvestigate bool `json:"gitlab_auto_investigate,omitempty"`
}

// webSwitchFields is each switch's field by its JSON key.
var webSwitchFields = func() map[string]int {
	fields := map[string]int{}
	t := reflect.TypeFor[WebSwitches]()
	for i := range t.NumField() {
		key, _, _ := strings.Cut(t.Field(i).Tag.Get("json"), ",")
		fields[key] = i
	}
	return fields
}()

// IsWebSwitch reports whether key is the JSON key of a switch.
func IsWebSwitch(key string) bool {
	_, ok := webSwitchFields[key]
	return ok
}

// All is every switch by its JSON key.
func (w WebSwitches) All() map[string]bool {
	all := make(map[string]bool, len(webSwitchFields))
	for key, field := range webSwitchFields {
		all[key] = reflect.ValueOf(w).Field(field).Bool()
	}
	return all
}

// Set turns the switch with the JSON key on or off, and reports whether there
// is one.
func (w *WebSwitches) Set(key string, on bool) bool {
	field, ok := webSwitchFields[key]
	if ok {
		reflect.ValueOf(w).Elem().Field(field).SetBool(on)
	}
	return ok
}
