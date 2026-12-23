// Package web is the `uam web` service: a detached per-user process that owns
// web-surface managed sessions, drives providers through agentapi, and serves
// the browser interface described in docs/adr/0004-web-interface.md.
//
// Provider conversations and turns belong to the Manager, never to an HTTP
// request or an event-stream connection. Browsers only observe and submit.
package web

import (
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Session states reported to browsers.
const (
	StateIdle               = "idle"
	StateStarting           = "starting"
	StateWorking            = "working"
	StateAwaitingPermission = "awaiting_permission"
	StateAwaitingAnswer     = "awaiting_answer"
	StateCompleted          = "completed"
	StateCancelled          = "cancelled"
	StateFailed             = "failed"
	StateInterrupted        = "interrupted"
	StateClosed             = "closed"
)

// Submission outcomes. A queued prompt is "queued" until it is sent, then
// takes the send's outcome; one removed from the queue unsent is "cancelled".
const (
	SubmissionAccepted  = "accepted"
	SubmissionRejected  = "rejected"
	SubmissionUncertain = "uncertain"
	SubmissionQueued    = "queued"
	SubmissionCancelled = "cancelled"
)

// Task stages. A Task is active until the user settles or archives it;
// archived is read-only until explicitly unarchived.
const (
	StageActive   = ""
	StageSettled  = "settled"
	StageArchived = "archived"
)

// Transcript states of SessionDetail.History. A Task whose conversation is
// not open has its recorded transcript read without opening it: loading
// until a "history" event carries it, unavailable when it could not be read.
const (
	HistoryLoaded      = "loaded"
	HistoryLoading     = "loading"
	HistoryUnavailable = "unavailable"
)

// MaxPromptBytes is the longest prompt the service takes.
const MaxPromptBytes = 256 << 10

// Prompt modes. While a turn runs, send is refused, queue holds the prompt
// until the turn completes, and steer adds it to the running turn. While the
// Task is idle, all three send it.
const (
	ModeSend  = "send"
	ModeQueue = "queue"
	ModeSteer = "steer"
)

// Change scopes.
const (
	ScopeSession   = "session"
	ScopeWorkspace = "workspace"
	// ScopeTask is the files this Task's agent edited, and ScopeTurn those
	// it edited in its latest turn, each compared with HEAD.
	ScopeTask = "task"
	ScopeTurn = "turn"
)

// ProviderInfo describes one provider for the create form.
type ProviderInfo struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	Available   bool   `json:"available"`
	Reason      string `json:"reason"`
	// SignedOut is set when the provider is unavailable because its runtime
	// has no account sign-in; Reason then says to sign in in Settings.
	SignedOut bool `json:"signed_out,omitempty"`
	// AccountMismatch is set when the provider is unavailable because its
	// runtime is signed in as another account than the one this server is
	// linked to; Reason then says which.
	AccountMismatch bool `json:"account_mismatch,omitempty"`
	// CLITooOld is set when the provider is unavailable because its runtime
	// CLI is older than the oldest release this uam drives: the one CLI
	// update the owner must act on.
	CLITooOld bool `json:"cli_too_old,omitempty"`
	// SignInRejected is set, with SignedOut, while the runtime reports a
	// sign-in its host refuses (revoked or expired); Reason then says to
	// sign in again.
	SignInRejected bool                  `json:"sign_in_rejected,omitempty"`
	Capabilities   agentapi.Capabilities `json:"capabilities"`
	// Models are the selectable models; empty means the provider default only.
	Models []agentapi.Model `json:"models"`
	// CheapestModel is the cheapest priced model not hidden in Settings: the
	// Utility model when Settings name none. Omitted when none is priced.
	CheapestModel string `json:"cheapest_model,omitempty"`
	// UtilityNote says which model Background AI uses and why, when it is
	// not the Utility model Settings name or, with none named, the cheapest
	// one were no model hidden. Omitted otherwise.
	UtilityNote string `json:"utility_note,omitempty"`
	// CLIUpdate is the newest release of the provider's CLI while an update
	// to it is available (ProviderCLI.UpdateAvailable).
	CLIUpdate string `json:"cli_update,omitempty"`
}

// Project is a directory the user added; its Tasks are web sessions whose
// project_id is ID.
type Project struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Dir       string    `json:"dir"`
	CreatedAt time.Time `json:"created_at"`
	Badge     Badge     `json:"badge"`
	// Branch is the branch checked out in Dir's git work tree, read from git
	// and never stored. It is empty when Dir is not in a work tree, HEAD is
	// detached, or git cannot tell.
	Branch string `json:"branch,omitempty"`
	// NoGit says why Dir has no changes or git-listed files to show:
	// "not_installed" (no git in a standard location) or "not_repository"
	// (git reports Dir is in no work tree). It is empty in a work tree and
	// when git cannot tell. Read with Branch and never stored.
	NoGit string `json:"no_git,omitempty"`
	// DefaultBranch is the default branch of Dir's origin as its local refs
	// record it (readDefaultBranch), read with Branch and never stored. It
	// is empty without an origin or when git cannot tell.
	DefaultBranch string `json:"default_branch,omitempty"`
	// WorktreeFromDefault says Copilot's worktreeBaseRef is "defaultBranch"
	// with DefaultBranch known, so a new worktree given no base starts from
	// it (worktreeStart). Read with Branch and never stored.
	WorktreeFromDefault bool `json:"worktree_from_default,omitempty"`
	// Unavailable names the options that cannot work here
	// (projectUnavailable), so the browser leaves them out. Read with Branch
	// and never stored.
	Unavailable []string `json:"unavailable,omitempty"`
	// Charts counts the charts pinned to the Project (chart_pins.go).
	Charts int `json:"charts,omitempty"`
	// BranchLink is an https address with {branch} where a branch name goes
	// (branch_link.go). Nil until detected from origin or set; empty once
	// the owner cleared it, which turns the link off and is never detected
	// again.
	BranchLink *string `json:"branch_link,omitempty"`
	// OutputStyle names the Project's style (output_style.go); "" uses the
	// default.
	OutputStyle string `json:"output_style,omitempty"`
	// Skills is the skill list its new Threads start with (skills_choice.go);
	// nil offers every skill.
	Skills *[]string `json:"skills,omitempty"`
	// BranchPrefix starts the names of the branches uam makes for the
	// Project's Threads; "" uses Settings.BranchPrefix.
	BranchPrefix string `json:"branch_prefix,omitempty"`
	// CheckCommand is the owner's check command for the check gate
	// (check_gate.go); "" uses the one found in the Thread's folder.
	CheckCommand string `json:"check_command,omitempty"`
	// SetupCommand is the owner's command to set up each new worktree
	// (worktree_setup.go); "" runs none.
	SetupCommand string `json:"setup_command,omitempty"`
	// Scratch marks No Project (scratch.go): each Thread gets a folder of
	// its own under Dir and is deleted when that folder is.
	Scratch bool `json:"scratch,omitempty"`
	// StepAgents are the step agents the Project sets apart from Settings
	// (spec_agents.go); "" is Copilot decides.
	StepAgents map[string]string `json:"step_agents,omitempty"`
	// SpecsRepo is the specs repo the Project's new specs go to
	// (specs_repo.go); nil keeps them in Dir. Sent whatever the setting.
	SpecsRepo *store.WebSpecsRepo `json:"specs_repo,omitempty"`
	// SpecsRepoNote says UAM removed the Project's specs repo choice as
	// invalid, "" otherwise.
	SpecsRepoNote string   `json:"specs_repo_note,omitempty"`
	directories   []string // Immutable owner grants, served by the directories endpoint.
	// specSetupDismissed is the owner's "Not in this Project" for setting up
	// Spec Kit or OpenSpec (spec.go).
	specSetupDismissed bool
	// specSuggest is the stored record of the Project's Spec Kit extension
	// suggestions (spec_suggest.go); nil before the first check.
	specSuggest *store.WebSpecSuggest
	// linkTried is set once this run tried to detect a nil BranchLink.
	linkTried bool
	// originWeb is the web address Dir's origin remote gives (originWebURL),
	// read with Branch and never stored. MarshalJSON sends it as web_url
	// when BranchLink gives none.
	originWeb string
	// The latest local image is immutable and never stored in the config.
	image *projectImage
}

// TaskDefaults are the settings a new Task starts with (Settings). The
// browser resolves them against the live models when it creates a Task.
// ContextSize is "default" unless a tier is chosen; Mode is safe, yolo or
// assisted. A new Task whose provider cannot offer Assisted starts in Safe.
type TaskDefaults struct {
	Provider    string `json:"provider"`
	Model       string `json:"model"`
	Effort      string `json:"effort"`
	ContextSize string `json:"context_size"`
	Mode        string `json:"mode"`
}

// Badge is a Project's badge: Text is two uppercase ASCII letters or digits,
// unique among Projects. Icon falls back to a symbol derived from Text.
// A Project image takes precedence unless the owner pinned the badge.
type Badge struct {
	Text   string `json:"text"`
	Color  string `json:"color"`
	Icon   string `json:"icon,omitempty"`
	Pinned bool   `json:"pinned,omitempty"`
}

// Settings are the web interface's settings, shared by every browser.
type Settings struct {
	TokenPrices map[string]map[string]store.WebTokenPrice `json:"token_prices,omitempty"`
	// SendDefault is what Enter does while a turn runs: steer or queue.
	SendDefault string `json:"send_default"`
	// DefaultProjectDir is the initial folder for browsing on this instance; empty uses home.
	DefaultProjectDir string `json:"default_project_dir,omitempty"`
	// Terminal lets anyone signed in open a shell, as the service user, at a
	// Project's directory (terminal.go). Off by default.
	Terminal bool `json:"terminal"`
	// HiddenModels lists, by provider, the model IDs the browser does not
	// offer, sorted; omitted when none is hidden. IDs the provider no longer
	// lists are kept. The service never refuses a hidden model.
	HiddenModels map[string][]string `json:"hidden_models,omitempty"`
	// TitleModel maps a provider to its Utility model, the model UAM uses for
	// its own small AI jobs such as titling new Tasks: a model ID, or
	// store.WebTitleModelNone when the provider keeps its own title. A
	// provider without an entry uses ProviderInfo.CheapestModel. Omitted when
	// no provider has an entry.
	TitleModel map[string]string `json:"title_model,omitempty"`
	// DecisionModel is provider/id or custom:name/id. Empty uses the account default.
	DecisionModel string `json:"decision_model,omitempty"`
	// CustomModels are the OpenAI-compatible models the owner brought;
	// omitted when there are none. Their model IDs are name/model_id.
	CustomModels []CustomModel `json:"custom_models,omitempty"`
	// TaskDefaults are the settings a new Task starts with; omitted when
	// unset, and the browser then starts from the provider's own defaults.
	TaskDefaults TaskDefaults `json:"task_defaults,omitzero"`
	// UtilityDailyLimit is how many Utility model calls UAM makes a day, 0
	// for none; omitted for store.DefaultUtilityDailyLimit (utility.go).
	UtilityDailyLimit *int `json:"utility_daily_limit,omitempty"`
	// UtilityUnlimited lifts the daily limit; UtilityDailyLimit is kept for
	// when it is turned off.
	UtilityUnlimited bool `json:"utility_unlimited,omitempty"`
	// SuggestReplies is false when replies to send next are not offered
	// after a turn (assist.go); omitted while they are, the default.
	SuggestReplies *bool `json:"suggest_replies,omitempty"`
	// SuggestSettle is false when Threads are not marked as ready to settle
	// (settle_suggestion.go); omitted while they are, the default.
	SuggestSettle *bool `json:"suggest_settle,omitempty"`
	// SettleCheckMinutes is how often finished Threads are checked for the
	// settle suggestion (settle_suggestion.go), one of
	// store.SettleCheckMinutes; omitted for the default,
	// store.DefaultSettleCheckMinutes.
	SettleCheckMinutes *int `json:"settle_check_minutes,omitempty"`
	// ToolsOnDemand is false when every request carries the runtime's own
	// lists of tool definitions and skill descriptions
	// (agentapi.ToolsOnDemandUser); omitted while they are kept out until
	// the model searches for one, the default.
	ToolsOnDemand *bool `json:"tools_on_demand,omitempty"`
	// CompactionThreshold is the share of the context, in percent, at which
	// a Task's conversation starts compacting; omitted for the provider
	// default, store.DefaultCompactionThreshold.
	CompactionThreshold *int `json:"compact_threshold,omitempty"`
	// GitHubMCP lets Tasks start the provider's built-in GitHub MCP server
	// (agentapi.GitHubMCPUser); omitted while off, the default.
	GitHubMCP bool `json:"github_mcp,omitempty"`
	// ToolPrograms lets agents call tools from a short program
	// (agentapi.ToolProgramsUser); omitted while off, the default.
	ToolPrograms bool `json:"tool_programs,omitempty"`
	// CheckGate runs a Project's check command after a turn that edited
	// files (check_gate.go); omitted while off, the default.
	CheckGate bool `json:"check_gate,omitempty"`
	// FailureRetry continues a turn that failed on a rate limit or a full
	// context by itself (failure_retry.go); omitted while off, the default.
	FailureRetry bool `json:"failure_retry,omitempty"`
	// RetitleThreads has the Decision model check a Thread's title every
	// third turn that ends with a reply, and the Utility model retitle it
	// when it is out of date (titles.go); omitted while off, the default.
	RetitleThreads bool `json:"retitle_threads,omitempty"`
	// AutoModeRecovery lets the provider offer to finish a rate-limited
	// request on Fusion (agentapi.AutoModeRecoveryUser); omitted while off,
	// the default.
	AutoModeRecovery bool `json:"auto_mode_recovery,omitempty"`
	// ResumeInterrupted asks agents to continue turns interrupted by the last service stop.
	ResumeInterrupted bool `json:"resume_interrupted,omitempty"`
	// SecretInput lets the owner give a command a password or a token that the
	// agent does not see (secret_run.go); omitted while off, the default.
	SecretInput bool `json:"secret_input,omitempty"`
	// RepoTool gives Threads the read-only uam_repo tool (uam_repo.go);
	// omitted while off, the default.
	RepoTool bool `json:"repo_tool,omitempty"`
	// CheckDigest adds a short digest (exit code, counts, first failing
	// lines) to a check command's output that was saved to a file for being
	// too large (check_digest.go); omitted while off, the default.
	CheckDigest bool `json:"check_digest,omitempty"`
	// UAMToolsOnDemand loads the rarely used uam tools (onDemandTools)
	// through the provider's tool search instead of sending their definitions
	// with every request; omitted while off, the default.
	UAMToolsOnDemand bool `json:"uam_tools_on_demand,omitempty"`
	// CIFixLoop sends a Thread's failed pipeline back to it as a uam turn
	// (ci_loop.go); omitted while off, the default.
	CIFixLoop bool `json:"ci_fix_loop,omitempty"`
	// MergeWhenGreen merges a Thread's green pull or merge request (review_loop.go); omitted while off, the default.
	MergeWhenGreen bool `json:"merge_when_green,omitempty"`
	// ReviewFeedback sends new review comments back to the Thread (review_loop.go); omitted while off, the default.
	ReviewFeedback bool `json:"review_feedback,omitempty"`
	// RoutineEvents lets routines fire on repository events
	// (routine_events.go); omitted while off, the default.
	RoutineEvents bool `json:"routine_events,omitempty"`
	// Backups turns on Settings → Backups and its routes (backups.go);
	// omitted while off, the default.
	Backups bool `json:"backups,omitempty"`
	// ThreadMessages lets Threads message each other with uam_send
	// (messages.go); omitted while off, the default.
	ThreadMessages bool `json:"thread_messages,omitempty"`
	// HandoffEvidence adds a child Thread's outcome, failed or unverified
	// checks, commits ahead and merge check to its creator's end notes
	// (handoff.go); omitted while off, the default.
	HandoffEvidence bool `json:"handoff_evidence,omitempty"`
	// ProviderIcons shows on each Thread's sidebar row the brands of the
	// models it used (SessionSummary.Usage); omitted while off, the default.
	ProviderIcons bool `json:"provider_icons,omitempty"`
	// Autopilot lets the owner turn autopilot on in a Thread
	// (autopilot.go); omitted while off, the default.
	Autopilot bool `json:"autopilot,omitempty"`
	// AllowAllLaunch lets an explicit owner command skip one launch card
	// in an unbudgeted Allow all Thread. Send false to confirm every launch.
	AllowAllLaunch bool `json:"allow_all_launch"`
	// GitLabAutoInvestigate starts an investigation when a Task's own
	// GitLab pipeline fails; omitted while off, the default.
	GitLabAutoInvestigate bool `json:"gitlab_auto_investigate,omitempty"`
	// GitLabMRPrompt is the owner's instructions for pull and merge requests
	// (git_rules.go); omitted while the default is used.
	GitLabMRPrompt string `json:"gitlab_mr_prompt,omitempty"`
	// CommitPrompt is the owner's instructions for commit messages
	// (git_rules.go); omitted while the default is used.
	CommitPrompt string `json:"commit_prompt,omitempty"`
	// OutputStyles is the library of response styles (output_style.go);
	// OutputStyle names the default, "" for the provider's own.
	OutputStyles []store.WebOutputStyle `json:"output_styles,omitempty"`
	OutputStyle  string                 `json:"output_style,omitempty"`
	// CoAuthor is the Co-authored-by trailer of agents' commits; omitted
	// while off, the default.
	CoAuthor store.WebCoAuthor `json:"coauthor,omitzero"`
	// WorktreesDir is a folder earlier versions put Thread worktrees in,
	// still listed (worktreeRoots); new worktrees do not go there.
	WorktreesDir string `json:"worktrees_dir,omitempty"`
	// BranchPrefix starts the names of the branches uam makes for Threads
	// (cleanBranchPrefix); nil is store.DefaultBranchPrefix, "" no prefix.
	BranchPrefix *string `json:"branch_prefix,omitempty"`
	// GitLabHosts are the GitLab hosts with their own credential settings
	// (gitlab_auth.go); omitted when there are none.
	GitLabHosts []GitLabHostSetting `json:"gitlab_hosts,omitempty"`
	// TrustedDomains are host names, wildcard subdomains or IPv4 addresses
	// (with optional port) added to the CSP of agent-made pages; omitted when
	// empty.
	TrustedDomains []string `json:"trusted_domains,omitempty"`
	// SpecTools reads Spec Kit and OpenSpec set-ups and progress for
	// Threads (spec.go); on by default. Off, nothing of either workflow is
	// read or run, and SpecKitEnabled and OpenSpecEnabled keep their values.
	SpecTools bool `json:"spec_tools"`
	// SpecKitEnabled and OpenSpecEnabled choose the workflows SpecTools
	// reads, each on by default and whether or not its CLI is installed.
	// SpecTools is never on with both off.
	SpecKitEnabled  bool `json:"speckit_enabled"`
	OpenSpecEnabled bool `json:"openspec_enabled"`
	// SDDSuggestExtensions suggests Spec Kit extensions for each Project
	// with Spec Kit set up (spec_suggest.go); off by default.
	SDDSuggestExtensions bool `json:"sdd_suggest_extensions,omitempty"`
	// SDDStepAgents sends guided steps to the agents SDDStepAgentMap names
	// by step key (spec_agents.go); off by default, and an unnamed step is
	// Copilot decides.
	SDDStepAgents   bool              `json:"sdd_step_agents,omitempty"`
	SDDStepAgentMap map[string]string `json:"sdd_step_agent_map,omitempty"`
	// SDDGitLabIssues starts a first spec step from a GitLab issue read
	// with glab (spec_issue.go); off by default.
	SDDGitLabIssues bool `json:"sdd_gitlab_issues,omitempty"`
	// SDDExtensionSteps shows Spec Kit extension hooks and command sets in
	// a Thread's spec state (spec.go); off by default.
	SDDExtensionSteps bool `json:"sdd_extension_steps,omitempty"`
	// SDDSpecsRepo lets a Project keep its specs in a specs repo
	// (specs_repo.go); off by default.
	SDDSpecsRepo bool `json:"sdd_specs_repo,omitempty"`
	// SDDSpecKitConstitution, SDDSpecKitCatalogs and SDDOpenSpecConfig are
	// the org files a setup adds to a Project (spectools.CleanOrgSource);
	// omitted when unset.
	SDDSpecKitConstitution string `json:"sdd_speckit_constitution,omitempty"`
	SDDSpecKitCatalogs     string `json:"sdd_speckit_catalogs,omitempty"`
	SDDOpenSpecConfig      string `json:"sdd_openspec_config,omitempty"`
	// SDDSpecKitFirstExisting, SDDSpecKitFirstNew, SDDOpenSpecFirstExisting
	// and SDDOpenSpecFirstNew are the text the UI sends after the first
	// step's command once a setup ends, by tool and by the folder's kind:
	// the owner's, or the default (sdd_first.go). "" sends the step alone.
	SDDSpecKitFirstExisting  string `json:"sdd_speckit_first_existing"`
	SDDSpecKitFirstNew       string `json:"sdd_speckit_first_new"`
	SDDOpenSpecFirstExisting string `json:"sdd_openspec_first_existing"`
	SDDOpenSpecFirstNew      string `json:"sdd_openspec_first_new"`
	// SpecAutoRun has uam start a Thread's next guided spec step by itself
	// when one ends (spec_auto.go); off by default.
	SpecAutoRun bool `json:"spec_auto_run"`
	// sddFirstSet marks the first-step texts the owner set, in
	// sddFirstSteps order; the others are defaults.
	sddFirstSet [4]bool
	// SDDFound says which spec-tool CLIs are on UAM's PATH, as last looked
	// up: at start and on each GET /api/settings; omitted when neither is.
	SDDFound SDDFound `json:"sdd_found,omitzero"`
}

// SDDFound says whether the Spec Kit and OpenSpec CLIs are on UAM's PATH.
type SDDFound struct {
	SpecKit  bool `json:"speckit"`
	OpenSpec bool `json:"openspec"`
}

// GitLabHostSetting is one GitLab host in Settings. No token value is ever
// sent: TokenPresent says a personal access token is saved, TokenError why a
// saved one cannot be used.
type GitLabHostSetting struct {
	Host         string `json:"host"`
	AuthSource   string `json:"auth_source,omitempty"`
	TokenPresent bool   `json:"token_present"`
	TokenError   string `json:"token_error,omitempty"`
}

// GitLabHostPatch is one GitLab host in a settings change. An empty Token
// keeps the host's saved token unless ClearToken is set.
type GitLabHostPatch struct {
	Host       string `json:"host"`
	AuthSource string `json:"auth_source"`
	Token      string `json:"token"`
	ClearToken bool   `json:"clear_token"`
}

// CustomModel is one custom model in Settings. APIKeyEnv names an environment
// source, or is empty for a saved key. KeyPresent reports availability; no key
// value is ever sent. KeyError says why a saved key is not available.
type CustomModel struct {
	Name        string   `json:"name"`
	DisplayName string   `json:"display_name,omitempty"`
	BaseURL     string   `json:"base_url"`
	ModelID     string   `json:"model_id"`
	Vision      bool     `json:"vision,omitempty"`
	Role        string   `json:"role,omitempty"`
	SystemOne   bool     `json:"system_one,omitempty"`
	WireAPI     string   `json:"wire_api,omitempty"`
	APIKeyEnv   string   `json:"api_key_env"`
	KeyPresent  bool     `json:"key_present"`
	KeyError    string   `json:"key_error,omitempty"`
	Efforts     []string `json:"efforts,omitempty"`
}

// AccountUsage is the GET /api/usage response: the account quotas of every
// provider with the usage capability, from the last read that succeeded.
// Stale is set while the latest read failed; UpdatedAt is when the oldest of
// the shown quotas was read, omitted before any read succeeded.
type AccountUsage struct {
	Quotas    []Quota   `json:"quotas"`
	Stale     bool      `json:"stale"`
	UpdatedAt time.Time `json:"updated_at,omitzero"`
}

// Quota is one account quota. Entitlement is 0 when Unlimited; ResetAt is
// omitted unless the provider reported a time still in the future.
type Quota struct {
	Provider         string    `json:"provider"`
	Type             string    `json:"type"`
	Used             int64     `json:"used"`
	Entitlement      int64     `json:"entitlement"`
	Unlimited        bool      `json:"unlimited"`
	RemainingPercent float64   `json:"remaining_percent"`
	Overage          float64   `json:"overage"`
	ResetAt          time.Time `json:"reset_at,omitzero"`
	// Unit is agentapi.QuotaUnitCredits or QuotaUnitRequests, absent when
	// the provider has not said; Plan is the account's plan tier.
	Unit string `json:"unit,omitempty"`
	Plan string `json:"plan,omitempty"`
}

// Meta is the /api/meta response.
type Meta struct {
	Version         string         `json:"version"`
	Providers       []ProviderInfo `json:"providers"`
	RecentWorkdirs  []string       `json:"recent_workdirs"`
	TempRoot        string         `json:"temp_root,omitempty"`
	TempRootAliases []string       `json:"temp_root_aliases,omitempty"`
	// Service is the uam installed at the service's binary path and the
	// restart onto it (GET /api/service), as last read.
	Service *ServiceStatus `json:"service,omitempty"`
	// Disk is the filesystem holding the Thread worktrees, low below 10%
	// free; omitted when it cannot be read.
	Disk *DiskInfo `json:"disk,omitempty"`
	// OutputStyles are the built-in output styles (output_style.go), read
	// only and offered next to the owner's library.
	OutputStyles []store.WebOutputStyle `json:"output_styles,omitempty"`
	// Started is when the service started, so a page can tell a restart
	// from a reconnect and read again what only a start changes.
	Started time.Time `json:"started,omitzero"`
}

// SessionSummary is one web session (a Task) as listed.
type SessionSummary struct {
	ID       string `json:"id"`
	Provider string `json:"provider"`
	Name     string `json:"name"`
	Workdir  string `json:"workdir"`
	// RealWorkdir is Workdir with symbolic links resolved, when that differs,
	// so a path an agent writes through either spelling names the same file.
	RealWorkdir    string `json:"real_workdir,omitempty"`
	ConversationID string `json:"conversation_id"`
	State          string `json:"state"`
	StateDetail    string `json:"state_detail"`
	// InterruptedAt is when uam's own stop interrupted the turn, while the
	// Thread stays interrupted; absent otherwise, also after a crash.
	InterruptedAt time.Time `json:"interrupted_at,omitzero"`
	Open          bool      `json:"open"`
	Pending       int       `json:"pending"`
	CreatedAt     time.Time `json:"created_at"`
	UpdatedAt     time.Time `json:"updated_at"`
	// Capabilities come from the provider so the browser can hide controls
	// the provider does not really support.
	Capabilities agentapi.Capabilities `json:"capabilities"`
	ProjectID    string                `json:"project_id"`
	// Model is the selected model; empty means the provider default.
	Model       string `json:"model"`
	Effort      string `json:"effort"`
	ContextSize string `json:"context_size"`
	Agent       string `json:"agent,omitempty"` // custom agent ID; "" is the provider's default
	// OutputStyle names the Thread's own style; "" uses its Project's
	// (output_style.go).
	OutputStyle string `json:"output_style,omitempty"`
	// Skills names the only skills the Thread is offered, pinned when it
	// started (skills_choice.go); nil offers every skill.
	Skills  *[]string         `json:"skills,omitempty"`
	Context *agentapi.Context `json:"context,omitempty"`
	// Usage is the AI units the Task's conversation used, main agent and
	// subagents together, once the provider reports them; it is not
	// persisted and after a restart comes back only from provider history.
	Usage *agentapi.Usage `json:"usage,omitempty"`
	// ModelsUsed is what the conversation used by model brand, one row per
	// brand named by its model with the most use, most AI units first, then
	// most calls, at most 8. Models that report no AI units count too, while
	// Usage stays absent. Omitted while none is reported; not persisted.
	ModelsUsed *[]agentapi.ModelUsage `json:"models_used,omitempty"`
	// Budget is the Thread's spending limit and how much of it is used;
	// omitted without one.
	Budget *BudgetView `json:"budget,omitempty"`
	// Handoff is what the Thread left when it reached its budget: the main
	// agent's reply that is the handoff (reply_id; no_reply says why there
	// is none) and uam's facts in Markdown. Omitted without one; the
	// Thread's next turn clears it.
	Handoff *store.WebHandoff `json:"handoff,omitempty"`
	// Title is the provider-generated title. Name may be empty; browsers
	// display name || title || "New task".
	Title string `json:"title"`
	// TitlePending is set while a title job is queued or running, or waits
	// for the first turn's reply.
	TitlePending bool `json:"title_pending,omitempty"`
	// TitleJob counts the title jobs started for the Thread since uam
	// started. Regenerate title's reply carries the job it started, which
	// has ended once TitlePending is clear and TitleJob is at least that.
	TitleJob int `json:"title_job,omitempty"`
	// TitleKept is set when the last title job that ended kept the title:
	// no model gave one, or a rename made meanwhile won.
	TitleKept bool `json:"title_kept,omitempty"`
	// LastModel is the model the provider reported for the latest turn that
	// reported one. It is not persisted.
	LastModel string `json:"last_model"`
	// SubagentsRunning counts subagents that have not ended.
	SubagentsRunning int `json:"subagents_running"`
	// BackgroundTasksRunning counts the open conversation's background shell
	// tasks that have not finished.
	BackgroundTasksRunning int `json:"background_tasks_running"`
	// Queued counts prompts waiting in the Task's queue.
	Queued int `json:"queued"`
	// QueuePaused is set while the queue waits for the user to resume or
	// clear it; it is never set with an empty queue.
	QueuePaused bool `json:"queue_paused"`
	// Sending is set while the queue's head is on its way to the agent: it
	// has left Queued, and its turn has not started. The Task is not idle.
	Sending bool `json:"sending,omitempty"`
	// MessagesHeld counts the messages to or from this Thread that wait for
	// the owner to allow them (messages.go).
	MessagesHeld int `json:"messages_held,omitempty"`
	// Artifacts counts the pages the Thread published with uam_publish.
	Artifacts int `json:"artifacts,omitempty"`
	// ArtifactsRevision changes whenever its artifacts change, a version
	// added or deleted included, so open lists and cards read them again.
	ArtifactsRevision int `json:"artifacts_revision,omitempty"`
	// Mode is safe, yolo or assisted. A yolo Task's permission requests are
	// allowed once without asking, an assisted Task's when the provider's
	// assisted review approves them; questions still wait for the user.
	Mode      string                   `json:"mode"`
	Execution *agentapi.ExecutionState `json:"execution"`
	// Sandbox is the open or last open conversation's provider sandbox;
	// omitted while unknown.
	Sandbox *agentapi.SandboxState `json:"sandbox,omitempty"`
	// ModeUnknown is set when a failed change left the runtime's permission
	// mode unreadable: Mode is what UAM applies at the next change or open,
	// not a fact, and nothing is allowed automatically.
	ModeUnknown bool `json:"mode_unknown,omitempty"`
	// Stage is omitted for an active Task, otherwise StageSettled or
	// StageArchived; SettledAt and ArchivedAt say when.
	Stage      string    `json:"stage,omitempty"`
	SettledAt  time.Time `json:"settled_at,omitzero"`
	ArchivedAt time.Time `json:"archived_at,omitzero"`
	// SettledBy is "auto" when the Task settled itself after a quiet week,
	// "merged" when it did once its branch landed on the default branch,
	// "reviewed" when it settled once the owner saw a reply checked done;
	// omitted when the owner settled it.
	SettledBy string `json:"settled_by,omitempty"`
	// SpawnedBy is the ID of the Task whose uam_create_task call created
	// this one; omitted otherwise.
	SpawnedBy string `json:"spawned_by,omitempty"`
	// Ask is the request the Task waits on, for the Task list to answer in
	// place; omitted when nothing waits for the user.
	Ask *Ask `json:"ask,omitempty"`
	// Denied names the request the owner denied when that denial ended the
	// last turn with no reply (deniedLast); omitted otherwise.
	Denied string `json:"denied,omitempty"`
	// GrantsClearedAt is when the owner last cleared the conversation's
	// "Allow for this session" grants; grants given before it no longer
	// hold. Not persisted.
	GrantsClearedAt time.Time `json:"grants_cleared_at,omitzero"`
	// EventAt is when the provider last reported anything for the open
	// conversation, to the minute, so a quiet Task can say how long it has
	// been quiet. It is not persisted.
	EventAt time.Time `json:"event_at,omitzero"`
	// RoutineID is the ID of the routine whose run created this Task;
	// omitted otherwise.
	RoutineID string `json:"routine_id,omitempty"`
	// Pinned keeps an active Thread in the sidebar's Pinned section.
	Pinned bool `json:"pinned,omitempty"`
	// SpecRev changes each time uam changes the Thread's spec workflow on
	// its own (spec_auto.go), so a viewer reads its spec state again.
	SpecRev uint64 `json:"spec_rev,omitempty"`
	// NoSettleSuggestion: the owner turned the settle suggestion off for
	// this Thread; the settle check skips it.
	NoSettleSuggestion bool `json:"no_settle_suggestion,omitempty"`
	// Diff totals the Task's own changes (the task scope of Changes); omitted
	// while it has none or they are not known yet.
	Diff *DiffStat `json:"diff,omitempty"`
	// GitPending is the unsaved git work of the repository holding the
	// Task's directory, shared by every Task there (git_pending.go); omitted
	// outside a repository or before the first read.
	GitPending *GitPending `json:"git_pending,omitempty"`
	// RerunOf is the ID of the Task whose last message this one runs again
	// (Run again, Try with another model); omitted otherwise.
	RerunOf string `json:"rerun_of,omitempty"`
	// ForkOf is the source Task whose selected recorded prefix this Task copied.
	ForkOf         string `json:"fork_of,omitempty"`
	ForkUserItemID string `json:"fork_user_item_id,omitempty"`
	// NotStarted is set on a branch that has had no turn of its own: it is
	// closed only until its first message.
	NotStarted bool `json:"not_started,omitempty"`
	// Rewind is a native rewind that still holds the Task until reconciled.
	Rewind RewindStatus `json:"rewind,omitzero"`
	// Branch is the branch checked out in Workdir, as last read; omitted
	// when HEAD is detached, Workdir is in no git work tree, or git cannot
	// tell.
	Branch string `json:"branch,omitempty"`
	// BranchLinkURL is the Project's branch link filled with
	// BranchLinkBranch: Branch when origin has it, else origin's default
	// branch. Both are omitted without a link or a branch.
	BranchLinkURL    string `json:"branch_link_url,omitempty"`
	BranchLinkBranch string `json:"branch_link_branch,omitempty"`
	// Worktree is the git worktree the Thread was started in and the branch
	// made for it; omitted for a Thread in its Project's folder.
	Worktree WorktreeInfo `json:"worktree,omitzero"`
	// MergeRequest is the branch's GitLab merge request as uam last read
	// it, an open one first, then the newest; omitted while none is known.
	// Live only, never persisted.
	MergeRequest MergeRequestState `json:"merge_request,omitzero"`
	// Unread is set when an active Task's turn ended while no visible page
	// showed it, until one does or the owner marks it as read (notify.go).
	Unread bool `json:"unread,omitempty"`
	// Outcome is a one-line summary of the last completed turn: a short
	// phrase from the Utility model, when one ran, then what the turn's tool
	// calls show (files changed, tests, failed commands). Omitted while a
	// turn runs, after one that did not complete, and when there is nothing
	// to say.
	Outcome string `json:"outcome,omitempty"`
	// SettleSuggestion is why the Task can be settled, in a line: set while
	// the decision model judged its last completed turn finished and nothing
	// of it runs, waits or is unsaved (settle_suggestion.go). Omitted
	// otherwise. It only suggests: nothing settles a Task because of it.
	SettleSuggestion string `json:"settle_suggestion,omitempty"`
	// SettleCheck is the settle check of the last completed turn: the
	// option the decision model picked, "" for none, and when. Omitted
	// while the turn is not checked.
	SettleCheck SettleCheckResult `json:"settle_check,omitzero"`
	// Compacting is set while the open conversation is being compacted
	// (the /compact command or the provider's automatic compaction).
	Compacting bool `json:"compacting,omitempty"`
	// CompactingBackground is set while the provider's automatic compaction
	// runs beside the open conversation's turn, which goes on meanwhile: the
	// Task is working, not compacting. Live only, never persisted.
	CompactingBackground bool `json:"compacting_background,omitempty"`
	// CompactThreshold is the share of the context, in percent, at which
	// the open conversation starts compacting: Settings' value when it
	// opened, which a later change reaches only when it reopens. Omitted
	// while no conversation is open.
	CompactThreshold int `json:"compact_threshold,omitempty"`
	// CompactFirstAt is when the Thread's prompt cache expires, from which
	// a prompt may be sent with compact_first; omitted while that is not on
	// offer (compactFirstFrom).
	CompactFirstAt time.Time `json:"compact_first_at,omitzero"`
	// SetupStartedAt is when the Project's setup command started in the
	// Thread's new worktree, while it runs: the Thread is starting, and its
	// first prompt waits in the queue (worktree_setup.go). Not persisted.
	SetupStartedAt time.Time `json:"setup_started_at,omitzero"`
	// StopReason says why the last turn was cancelled, while the Task is:
	// owner (Stop), time_limit (a routine's), credit_limit (autopilot's),
	// budget (the Thread's), remote (a remote command) or mcp (an MCP server). Omitted otherwise,
	// also when the provider gave no reason.
	StopReason string `json:"stop_reason,omitempty"`
	// FailureKind is why the last turn failed, while the Task is Failed: the
	// provider's category for the error in StateDetail (authentication,
	// authorization, policy, quota, rate_limit, context_limit or query), or
	// other. Omitted when the failure has none, as when it could not open.
	FailureKind string `json:"failure_kind,omitempty"`
	// Retry is the continuation uam will send to the failed turn
	// (failure_retry.go); omitted when none is pending.
	Retry *FailureRetry `json:"retry,omitempty"`
}

// MergeRequestState is a merge request in the Thread list: State is
// GitLab's (opened, closed, locked or merged).
type MergeRequestState struct {
	IID   int64  `json:"iid"`
	State string `json:"state"`
	Draft bool   `json:"draft,omitempty"`
}

// TurnActivity is the open conversation's live activity in its running
// turn: what the main agent says it is doing, a model call being retried,
// and its todo list. It is never persisted.
type TurnActivity struct {
	Plan   bool            `json:"plan,omitempty"`
	Intent string          `json:"intent,omitempty"`
	Retry  *agentapi.Retry `json:"retry,omitempty"`
	Todos  TodoView        `json:"todos"`
	Phase  *Phase          `json:"phase,omitempty"`
	// Fusion is the route of the turn Copilot Fusion runs; live only.
	Fusion *agentapi.Fusion `json:"fusion,omitempty"`
}

// Phase kinds: waiting on the owner, a model call in flight, or a tool
// running with no model call in flight. The first that holds wins.
const (
	PhaseWaiting = "waiting"
	PhaseModel   = "model"
	PhaseLocal   = "local"
)

// Who a model or local phase is, when not the main agent's own turn: a
// subagent that outlived the turn, or the main agent compacting the
// conversation.
const (
	PhaseBySubagent   = "subagent"
	PhaseByCompaction = "compaction"
)

// Phase is what the running turn, or between turns a subagent or
// compaction, waits on now (phase.go); live only.
type Phase struct {
	Kind string `json:"kind"`
	// By is PhaseByCompaction while the call shown compacts, and
	// PhaseBySubagent between turns for a subagent's call or tool; ""
	// otherwise.
	By string `json:"by,omitempty"`
	// Since is when the request, the oldest model call or the tool shown
	// started.
	Since time.Time `json:"since"`
	// Model is the model a model phase calls; Tool is the tool a local
	// phase runs.
	Model string `json:"model,omitempty"`
	Tool  string `json:"tool,omitempty"`
	// Detail is the local tool's short argument, a subagent's description
	// for its call (By subagent), or what the owner is asked: "approve
	// bash", "answer question", "review plan".
	Detail string `json:"detail,omitempty"`
	// Calls counts the model calls in flight, the main agent's (compaction
	// included) and its subagents', in any phase; Subagents how many are
	// subagents'.
	Calls     int `json:"calls,omitempty"`
	Subagents int `json:"subagents,omitempty"`
}

// ModelCalls counts, across this service's Threads, what waits on a model
// now and what runs locally; the model_calls frame and the snapshot carry
// it, never persisted.
type ModelCalls struct {
	// Threads counts the Threads whose main agent has a model call in
	// flight, compaction included; Subagents the subagent model calls in
	// flight, in a turn or after it; Background the Background AI (Utility)
	// calls in flight.
	Threads    int `json:"threads"`
	Subagents  int `json:"subagents"`
	Background int `json:"background"`
	// Local counts the Threads running a tool, a subagent's between turns
	// included, with no model call in flight.
	Local int `json:"local"`
	// Busy counts the Threads behind any of these, each once: a Thread whose
	// subagents alone call the model is in no other count.
	Busy int `json:"busy"`
	// ModelThreads, SubagentThreads and LocalThreads name the Threads the
	// counts come from, by ID, sorted: whose main agent has a model call in
	// flight, which have subagent calls in flight, and which run a tool. At
	// most maxModelCallThreads each; the counts stay whole.
	ModelThreads    []string `json:"model_threads"`
	SubagentThreads []string `json:"subagent_threads"`
	LocalThreads    []string `json:"local_threads"`
}

// TodoView is the open conversation's todo list.
type TodoView struct {
	// Known is false while the list could not be read, and while no
	// conversation is open.
	Known bool `json:"known"`
	// Touched is set once the list changed in the running turn; it keeps
	// the last turn's answer between turns.
	Touched bool `json:"touched"`
	// Todos holds at most maxTodoRows rows, in the provider's order: the
	// latest open rows, then the latest done ones (agentapi.RecentTodos).
	Todos []agentapi.Todo `json:"todos"`
	// Omitted counts the rows left out.
	Omitted int `json:"omitted,omitempty"`
	// Counts counts every row.
	Counts TodoCounts `json:"counts"`
	// Now is the id of the row in progress the work is at (todoNow).
	Now string `json:"now,omitempty"`
}

type TodoCounts = store.TodoCounts

// TurnTodos is the todo list as a turn that changed it left it, kept when
// the turn ended (turn_todos.go): the rows it added or changed, blocked, in
// progress and pending first, then done rows, newest first, at most
// maxSnapshotTodos.
type TurnTodos struct {
	TimingID string    `json:"timing_id"`
	EndedAt  time.Time `json:"ended_at"`
	// Intent is the turn's last intent.
	Intent string `json:"intent,omitempty"`
	// Prompt is the first line of the owner prompt behind the turn.
	Prompt string         `json:"prompt,omitempty"`
	Todos  []snapshotTodo `json:"todos"`
	// Counts counts every row in scope; Omitted those past Todos.
	Counts TodoCounts `json:"counts"`
}

// snapshotTodo is a kept row with the name its subagent had at the turn's
// end.
type snapshotTodo struct {
	agentapi.Todo
	Agent string `json:"agent,omitempty"`
}

// TodoHistory is every todo list uam kept for a Task: Live, the open
// conversation's list, else the last one uam wrote when a turn ended, else
// nil; Turns, the last record of each turn the Task still holds that
// changed the list, in the turns' order.
type TodoHistory struct {
	Live  *TodoView   `json:"live"`
	Turns []TurnTodos `json:"turns"`
}

// DiffStat totals a list of changed files.
type DiffStat struct {
	Files     int `json:"files"`
	Additions int `json:"additions"`
	Deletions int `json:"deletions"`
}

// SessionDetail is a summary plus the retained main-agent transcript,
// interactions and subagents.
type TurnTiming = store.TurnTiming

type SessionDetail struct {
	PlanVersion  uint64              `json:"plan_version,omitempty"`
	PlanPath     string              `json:"plan_path,omitempty"`
	TurnTimings  []TurnTiming        `json:"turn_timings"`
	SteeredPeers []store.SteeredPeer `json:"steered_peers,omitempty"`
	// ChildThreads is one entry for each Thread this one started: its card.
	ChildThreads []store.WebChildThread `json:"child_threads,omitempty"`
	// ForkWakes are the wake turns a branch inherited from its source.
	ForkWakes []store.ForkWake `json:"fork_wakes,omitempty"`
	SessionSummary
	// Seq orders this snapshot against events on the same service.
	Seq              uint64                    `json:"seq"`
	Items            []agentapi.Item           `json:"items"`
	Interactions     []agentapi.Interaction    `json:"interactions"`
	Subagents        []agentapi.Subagent       `json:"subagents"`
	HistoryTruncated bool                      `json:"history_truncated"`
	LastSubmission   *Submission               `json:"last_submission"`
	BackgroundTasks  *agentapi.BackgroundTasks `json:"background_tasks,omitempty"`
	TurnActivity     *TurnActivity             `json:"turn_activity,omitempty"`
	// Schedules is the open conversation's native schedules, display only.
	Schedules *agentapi.ScheduleSnapshot  `json:"schedules,omitempty"`
	MCPStatus *agentapi.MCPStatusSnapshot `json:"mcp_status,omitempty"`
	// SkillsLoaded lists the skills the Task's agents loaded, first loaded
	// first; skill loads are not transcript items.
	SkillsLoaded []LoadedSkill `json:"skills_loaded,omitempty"`
	// Queue holds the prompts waiting for the running turn, oldest first.
	Queue []QueuedPrompt `json:"queue"`
	// History says whether Items and Subagents hold the conversation's
	// recorded transcript (HistoryLoaded, HistoryLoading or
	// HistoryUnavailable); HistoryReason says why it is unavailable.
	History       string `json:"history"`
	HistoryReason string `json:"history_reason,omitempty"`
	// Present for paged clients, empty when all retained items are included.
	HistoryBefore *string `json:"history_before,omitempty"`
}

// PreviousConversation is a provider conversation recorded for a Project's
// directory that no Task is linked to. InUse is set while another client
// holds it open.
type PreviousConversation struct {
	Provider       string    `json:"provider"`
	ConversationID string    `json:"conversation_id"`
	Title          string    `json:"title"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
	InUse          bool      `json:"in_use"`
}

// PromptSettings is the complete selection for one prompt's next turn.
type PromptSettings struct {
	Model       string `json:"model"`
	Effort      string `json:"effort"`
	ContextSize string `json:"context_size"`
}

// QueuedPrompt is one prompt in a Task's queue.
type QueuedPrompt struct {
	RequestID string    `json:"request_id"`
	Text      string    `json:"text"`
	QueuedAt  time.Time `json:"queued_at"`
	// Files are the project paths the prompt references; they are checked
	// again when it is sent.
	Files []string `json:"files,omitempty"`
	// Attachments are the uploads the prompt carries.
	Attachments []agentapi.Attachment `json:"attachments,omitempty"`
	Settings    PromptSettings        `json:"settings"`
	// From is set for another Thread's message, or the reply to this
	// Thread's message; it is sent with the Thread's current settings.
	From *store.TurnPeer `json:"from,omitempty"`
	// body is a peer message's own text, to wrap it again when it is steered.
	// It is not saved, so a message queued before a restart is not steered.
	body string
	// CompactFirst is set while the prompt waits for the compaction its
	// owner asked for (compact_first.go); it is sent once that ended.
	CompactFirst bool `json:"compact_first,omitempty"`
	// Unchecked is set when uam stopped while it sent the prompt and could
	// not check if it arrived (sent_prompt.go): the owner decides.
	Unchecked bool `json:"unchecked,omitempty"`
	// stopMark is the owner prompt's turnInput.stopMark; not saved, so after
	// a restart a Thread the owner stopped holds its whole queue.
	stopMark uint64
	// ci is the failed pipeline a ci round sends back (ci_loop.go).
	ci *store.TurnCI
	// step is a queued guided step's agents (turnInput.step); not saved.
	step *specStep
	// spec is the spec step uam sends by itself (spec_auto.go).
	spec *specQueued
	// routine is turnInput.routine; not saved.
	routine bool
}

// PromptRequest is the POST /api/sessions/{id}/prompt body.
type PromptRequest struct {
	Text      string `json:"text"`
	RequestID string `json:"request_id"`
	Mode      string `json:"mode"`
	// Files are project paths relative to the Task's directory, sent as
	// structured references.
	Files []string `json:"files"`
	// Attachments are IDs from POST /api/sessions/{id}/attachments.
	Attachments []string `json:"attachments"`
	// Omitted settings snapshot the Task's current selection. A running steer
	// may only use that same selection; new settings require a queued turn.
	Settings *PromptSettings `json:"settings,omitempty"`
	// CompactFirst compacts the conversation before the prompt is sent, on
	// a Thread with no turn running and nothing queued; otherwise it is
	// ignored (docs/guide/usage-and-budgets.md "Compact first").
	CompactFirst bool `json:"compact_first,omitempty"`
	// SpecStep marks a guided step's Run: Text starts with the step's
	// command, and the step's agent lines are added (SpecStepTurn).
	SpecStep bool `json:"spec_step,omitempty"`
}

// CommandRequest is the POST /api/sessions/{id}/command body. Name is a
// command from GET /api/sessions/{id}/commands, without the slash.
type CommandRequest struct {
	RequestID   string   `json:"request_id"`
	Name        string   `json:"name"`
	Arguments   string   `json:"arguments"`
	Files       []string `json:"files"`
	Attachments []string `json:"attachments"`
	// routine marks a routine run turning on the autopilot its routine
	// chose, which Settings → Autopilot does not gate; only a run sets it,
	// with the stopMark its launch took (turnInput.stopMark).
	routine  bool
	stopMark uint64
}

// SubagentDetail is one subagent and its retained transcript.
type SubagentDetail struct {
	// Seq is the SSE sequence captured with the transcript and metadata.
	Seq      uint64            `json:"seq"`
	Subagent agentapi.Subagent `json:"subagent"`
	Items    []agentapi.Item   `json:"items"`
}

// Submission is the recorded outcome of one prompt request.
type Submission struct {
	RequestID     string                  `json:"request_id"`
	Status        string                  `json:"status"`
	Error         string                  `json:"error"`
	Time          time.Time               `json:"time"`
	CommandResult *agentapi.CommandResult `json:"command_result,omitempty"`
}

// ChangedFile is one entry of a Changes listing.
type ChangedFile struct {
	CountsUnknown bool   `json:"counts_unknown,omitempty"`
	Binary        bool   `json:"binary,omitempty"`
	Truncated     bool   `json:"truncated,omitempty"`
	OldPath       string `json:"old_path,omitempty"`
	Path          string `json:"path"`
	Status        string `json:"status"`
	Additions     int    `json:"additions"`
	Deletions     int    `json:"deletions"`
	// Digest changes whenever the file's working-tree content may have
	// changed; it is empty where the scope cannot tell.
	Digest string `json:"digest,omitempty"`
	// Committed is "committed" when the Thread's commits hold all of the
	// file's change since the Thread started, "partly" when the working copy
	// has more, and empty when none of it is committed (task and turn scopes).
	Committed string `json:"committed,omitempty"`
	// SessionTracked marks a task-scope file only the provider's session
	// tracking lists (a shell write, say), not one the Thread's edit tools
	// touched. It says the session saw the file change, not who changed it.
	SessionTracked bool `json:"session_tracked,omitempty"`
	// NoRevert marks a task-scope file RevertChange refuses: in no commit
	// and not created by the Thread.
	NoRevert bool `json:"no_revert,omitempty"`
}

// ChangeCommit is one commit since the session base that touched the
// Thread's files, newest first: Files counts those files it touched.
type ChangeCommit struct {
	Hash    string `json:"hash"`
	Subject string `json:"subject"`
	Files   int    `json:"files"`
}

// ScopeCounts are the changed-file counts of the git-based scopes.
type ScopeCounts struct {
	Task      int `json:"task"`
	Turn      int `json:"turn"`
	Workspace int `json:"workspace"`
}

// Changes lists changed files for one scope. Label states plainly what the
// scope includes.
type Changes struct {
	Scope     string        `json:"scope"`
	Label     string        `json:"label"`
	Supported bool          `json:"supported"`
	Reason    string        `json:"reason"`
	Files     []ChangedFile `json:"files"`
	// Commits are the commits holding the task or turn scope's committed
	// files, at most maxChangeCommits, newest first.
	Commits []ChangeCommit `json:"commits,omitempty"`
	// Prefix is the Thread's folder inside the repository, such as "sub/",
	// on the git scopes: Files are repository paths, and files open in the
	// folder ("" when it is the top level).
	Prefix string `json:"prefix,omitempty"`
	// Counts is set on the task, turn and workspace scopes.
	Counts *ScopeCounts `json:"counts,omitempty"`
	// Others are, on the task scope, the other changed files in the Thread's
	// folder: attributed to no Thread, shown read-only, and never part of the
	// Settle guard.
	Others []ChangedFile `json:"others,omitempty"`
	// NoGit is noGitRepository when git says the Thread's folder is in no
	// repository.
	NoGit string `json:"no_git,omitempty"`
}

// Error is a failure with the HTTP status the server reports for it.
type Error = feature.Error

func newError(status int, format string, args ...any) *Error {
	return feature.Errorf(status, format, args...)
}

// Failure messages several operations report.
const (
	msgSessionNotFound     = "session not found"
	msgSubagentNotFound    = "subagent not found"
	msgHistoryChanged      = "history changed; reload the thread"
	msgConversationNotOpen = "the provider conversation is not open"
	msgConversationClosed  = "the provider conversation is closed"
	msgUnknownProvider     = "unknown provider %q"
	msgPromptTooLarge      = "prompt is too large"
	msgRequestIDNotUUID    = "request_id must be a UUID"
	msgInteractionExpired  = "the interaction expired"
)

// errorStatus maps err to an HTTP status and message.
func errorStatus(err error) (int, string) { return feature.ErrorStatus(err) }
