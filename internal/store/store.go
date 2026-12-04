package store

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const CurrentSchemaVersion = 4

const configFileName = "sessions.json"

// UI defaults and bounds. normalize clamps/coerces out-of-range or unknown
// on-disk values so a hand-edited or corrupt config can never feed an invalid
// value downstream (F44).
const (
	DefaultAgentName = "copilot"
	defaultSort      = "state"
	defaultPeekWidth = 60
	minPeekWidth     = 20
	maxPeekWidth     = 200
)

// knownSorts is the set of sort modes the UI understands; anything else is
// reset to defaultSort.
var knownSorts = map[string]struct{}{defaultSort: {}}

type Mode string

const (
	ModeYolo Mode = "yolo"
	ModeSafe Mode = "safe"
	// ModeAssisted is a web Task's opt-in provider review of permission
	// requests; Task defaults, profiles and routines never use it.
	ModeAssisted Mode = "assisted"
)

type MousePolicy string

const (
	MousePolicyAuto MousePolicy = "auto"
	MousePolicyOn   MousePolicy = "on"
	MousePolicyOff  MousePolicy = "off"
)

// Status distinguishes records that should keep behaving as live sessions
// (StatusActive — recoverable on attach) from records the user deliberately
// retired (StatusClosedByUser).
type Status string

const (
	StatusActive       Status = "active"
	StatusClosedByUser Status = "closed_by_user"
)

type Config struct {
	SchemaVersion  int                      `json:"schema_version"`
	DefaultAgent   string                   `json:"default_agent"`
	DefaultProfile string                   `json:"default_profile"`
	Profiles       map[string]Profile       `json:"profiles"`
	Sessions       map[string]SessionRecord `json:"sessions"`
	UI             UISettings               `json:"ui"`
	// WebProjects holds the web interface's Projects, keyed by Project ID.
	WebProjects map[string]WebProject `json:"web_projects,omitempty"`
	// WebSettings are the web interface's settings, shared by every browser.
	WebSettings WebSettings `json:"web_settings,omitzero"`
	// WebRoutines holds the web interface's routines, keyed by routine ID.
	WebRoutines map[string]WebRoutine `json:"web_routines,omitempty"`
	// WebAccountLinks holds the one account each provider is linked to,
	// keyed by provider name. Only the service sets it; no settings PATCH.
	WebAccountLinks map[string]AccountLink `json:"web_account_links,omitempty"`
	// WebForks reserves native fork requests before their RPC. Only unresolved
	// requests stay here; registered Tasks carry their own exact receipt.
	WebForks map[string]WebFork `json:"web_forks,omitempty"`
	// WebGitLab records commits made by Tasks and the investigation reserved
	// for each pipeline. Receipts remain after an investigation Task is deleted.
	WebGitLab map[string]WebGitLabCommit `json:"web_gitlab,omitempty"`
	// WebMessagePairs holds the owner's decisions about messages between
	// Threads, keyed by pair ID (message_pairs.go).
	WebMessagePairs map[string]WebMessagePair `json:"web_message_pairs,omitempty"`
	// WebBranches lists, by repository (the absolute path of its common git
	// directory), the branches uam made for Threads and has not deleted,
	// whatever their prefix. Only the service sets it.
	WebBranches map[string][]string `json:"web_branches,omitempty"`

	// unknown captures any top-level JSON fields written by a newer binary so
	// they round-trip untouched instead of being silently dropped (F33). It is
	// never persisted directly — MarshalJSON merges it back into the object.
	unknown map[string]json.RawMessage
	// ReadOnly is set when the on-disk file declares a SchemaVersion newer than
	// this binary understands. The app must not write such a config (doing so
	// would drop fields it does not model), so Save/Update refuse it (F33). It
	// is in-memory only and never serialized.
	ReadOnly bool
}

// AccountLink is the account a provider's runtime must be signed in as: the
// first sign-in links it, and a sign-in as another account is refused until
// it is unlinked.
type AccountLink struct {
	Login    string    `json:"login"`
	Host     string    `json:"host,omitempty"`
	LinkedAt time.Time `json:"linked_at"`
}

// WebGitLabCommit ties a repository commit to the Task that made it.
type WebGitLabCommit struct {
	TaskID         string                            `json:"task_id"`
	ProjectID      string                            `json:"project_id"`
	Host           string                            `json:"host"`
	Path           string                            `json:"path"`
	SHA            string                            `json:"sha"`
	Branch         string                            `json:"branch"`
	CreatedAt      time.Time                         `json:"created_at"`
	Investigations map[string]WebGitLabInvestigation `json:"investigations,omitempty"`
	// Failures holds what each failed job of the commit's pipelines failed
	// on, keyed by job ID, so each job log is read once. An empty Kind means
	// the log was read and nothing was recognised.
	Failures map[int64]WebGitLabFailure `json:"failures,omitempty"`
}

// WebGitLabFailure is a failed job's failure kind ("tests", "infra") and
// a short detail such as "2 tests". It never holds job log text.
type WebGitLabFailure struct {
	Kind   string `json:"kind,omitempty"`
	Detail string `json:"detail,omitempty"`
}

// WebGitLabInvestigation reserves one Task for a numeric project ID and
// pipeline ID. Registered distinguishes a deleted Task from an interrupted
// creation that can still use its reserved ID.
type WebGitLabInvestigation struct {
	TaskID     string `json:"task_id"`
	Registered bool   `json:"registered,omitempty"`
}

// ErrReadOnly is returned by Save/Update when asked to write a config loaded
// from a newer on-disk schema. Refusing the write prevents an older binary
// from clobbering fields it does not understand (F33).
var ErrReadOnly = errors.New("store: config loaded from a newer schema is read-only")

// ErrSetAside is returned by every write once this Store set the file aside:
// saving onto fresh defaults would leave the backup as the only copy of the
// owner's state and start a new one nobody chose. A new Store on the same
// path (a restart) finds no file and starts empty and writable.
var ErrSetAside = errors.New("the saved state could not be read and was set aside; nothing is saved until uam restarts")

// configAlias mirrors Config without the custom marshaller (and without the
// in-memory-only fields) so (Un)MarshalJSON can delegate to the stdlib encoder
// without recursing.
type configAlias struct {
	SchemaVersion   int                        `json:"schema_version"`
	DefaultAgent    string                     `json:"default_agent"`
	DefaultProfile  string                     `json:"default_profile"`
	Profiles        map[string]Profile         `json:"profiles"`
	Sessions        map[string]SessionRecord   `json:"sessions"`
	UI              UISettings                 `json:"ui"`
	WebProjects     map[string]WebProject      `json:"web_projects,omitempty"`
	WebSettings     WebSettings                `json:"web_settings,omitzero"`
	WebRoutines     map[string]WebRoutine      `json:"web_routines,omitempty"`
	WebAccountLinks map[string]AccountLink     `json:"web_account_links,omitempty"`
	WebForks        map[string]WebFork         `json:"web_forks,omitempty"`
	WebGitLab       map[string]WebGitLabCommit `json:"web_gitlab,omitempty"`
	WebMessagePairs map[string]WebMessagePair  `json:"web_message_pairs,omitempty"`
	WebBranches     map[string][]string        `json:"web_branches,omitempty"`
}

// knownConfigFields lists modeled keys and runtime-only keys that must never
// enter the persistent unknown overflow.
var knownConfigFields = map[string]struct{}{
	"schema_version":              {},
	"default_agent":               {},
	"default_profile":             {},
	"profiles":                    {},
	"sessions":                    {},
	"ui":                          {},
	"web_projects":                {},
	"web_settings":                {},
	"web_routines":                {},
	"web_account_links":           {},
	"web_forks":                   {},
	"web_gitlab":                  {},
	"web_message_pairs":           {},
	"web_branches":                {},
	"client_id":                   {},
	"client_ids":                  {},
	"client_role":                 {},
	"controller":                  {},
	"controller_id":               {},
	"controller_client_id":        {},
	"controller_role":             {},
	"role":                        {},
	"requested_role":              {},
	"assigned_role":               {},
	"terminal_width":              {},
	"terminal_height":             {},
	"terminal_columns":            {},
	"terminal_rows":               {},
	"terminal_dimensions":         {},
	"terminal_size":               {},
	"capability":                  {},
	"capabilities":                {},
	"capability_response":         {},
	"capability_responses":        {},
	"protocol_version":            {},
	"negotiated_protocol_version": {},
}

func (c Config) MarshalJSON() ([]byte, error) {
	return marshalUnknownJSON(configAlias{
		SchemaVersion:   c.SchemaVersion,
		DefaultAgent:    c.DefaultAgent,
		DefaultProfile:  c.DefaultProfile,
		Profiles:        c.Profiles,
		Sessions:        c.Sessions,
		UI:              c.UI,
		WebProjects:     c.WebProjects,
		WebSettings:     c.WebSettings,
		WebRoutines:     c.WebRoutines,
		WebAccountLinks: c.WebAccountLinks,
		WebForks:        c.WebForks,
		WebGitLab:       c.WebGitLab,
		WebMessagePairs: c.WebMessagePairs,
		WebBranches:     c.WebBranches,
	}, c.unknown, knownConfigFields)
}

func (c *Config) UnmarshalJSON(data []byte) error {
	var alias configAlias
	if err := json.Unmarshal(data, &alias); err != nil {
		return err
	}
	c.SchemaVersion = alias.SchemaVersion
	c.DefaultAgent = alias.DefaultAgent
	c.DefaultProfile = alias.DefaultProfile
	c.Profiles = alias.Profiles
	c.Sessions = alias.Sessions
	c.UI = alias.UI
	c.WebProjects = alias.WebProjects
	c.WebSettings = alias.WebSettings
	c.WebRoutines = alias.WebRoutines
	c.WebAccountLinks = alias.WebAccountLinks
	c.WebForks = alias.WebForks
	c.WebGitLab = alias.WebGitLab
	c.WebMessagePairs = alias.WebMessagePairs
	c.WebBranches = alias.WebBranches
	unknown, err := decodeUnknownJSON(data, knownConfigFields)
	if err != nil {
		return err
	}
	c.unknown = unknown
	return nil
}

// marshalUnknownJSON encodes a method-free alias and restores unmodeled fields.
func marshalUnknownJSON(value any, unknown map[string]json.RawMessage, known map[string]struct{}) ([]byte, error) {
	base, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	return mergeUnknownJSON(base, unknown, known)
}

func mergeUnknownJSON(base []byte, unknown map[string]json.RawMessage, known map[string]struct{}) ([]byte, error) {
	if len(unknown) == 0 {
		return base, nil
	}
	var merged map[string]json.RawMessage
	if err := json.Unmarshal(base, &merged); err != nil {
		return nil, err
	}
	for key, value := range unknown {
		if _, exists := known[key]; !exists {
			merged[key] = value
		}
	}
	return json.Marshal(merged)
}

func decodeUnknownJSON(data []byte, known map[string]struct{}) (map[string]json.RawMessage, error) {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, err
	}
	for key := range raw {
		if _, exists := known[key]; exists {
			delete(raw, key)
		}
	}
	if len(raw) == 0 {
		return nil, nil
	}
	return raw, nil
}

type UISettings struct {
	GroupByDir bool `json:"group_by_dir"`
	// Sort and PeekWidth are retained schema-v3 compatibility fields. They are
	// normalized and round-tripped even when the TUI exposes no direct control.
	Sort      string `json:"sort"`
	PeekWidth int    `json:"peek_width"`
}

type Profile struct {
	Provider        *string      `json:"provider,omitempty"`
	Mode            *Mode        `json:"mode,omitempty"`
	CommandAlias    *string      `json:"command_alias,omitempty"`
	Mouse           *MousePolicy `json:"mouse,omitempty"`
	ControlPrefix   *string      `json:"control_prefix,omitempty"`
	BackDetach      *bool        `json:"back_detach,omitempty"`
	ScrollbackLines *int         `json:"scrollback_lines,omitempty"`

	unknown map[string]json.RawMessage
}

type profileAlias Profile

var knownProfileFields = map[string]struct{}{
	"provider":                    {},
	"mode":                        {},
	"command_alias":               {},
	"mouse":                       {},
	"control_prefix":              {},
	"back_detach":                 {},
	"scrollback_lines":            {},
	"client_id":                   {},
	"controller_id":               {},
	"requested_role":              {},
	"assigned_role":               {},
	"terminal_width":              {},
	"terminal_height":             {},
	"capabilities":                {},
	"negotiated_protocol_version": {},
}

func (p Profile) MarshalJSON() ([]byte, error) {
	return marshalUnknownJSON(profileAlias(p), p.unknown, knownProfileFields)
}

func (p *Profile) UnmarshalJSON(data []byte) error {
	var alias profileAlias
	if err := json.Unmarshal(data, &alias); err != nil {
		return err
	}
	*p = Profile(alias)
	unknown, err := decodeUnknownJSON(data, knownProfileFields)
	if err != nil {
		return err
	}
	p.unknown = unknown
	return nil
}

type SessionProfileOverrides struct {
	Mode            *Mode        `json:"mode,omitempty"`
	CommandAlias    *string      `json:"command_alias,omitempty"`
	Mouse           *MousePolicy `json:"mouse,omitempty"`
	ControlPrefix   *string      `json:"control_prefix,omitempty"`
	BackDetach      *bool        `json:"back_detach,omitempty"`
	ScrollbackLines *int         `json:"scrollback_lines,omitempty"`

	unknown map[string]json.RawMessage
}

type SessionRecord struct {
	ID           string `json:"id"`
	Agent        string `json:"agent"`
	CommandAlias string `json:"command_alias,omitempty"`
	Name         string `json:"name"`
	Prompt       string `json:"prompt,omitempty"`
	Mode         Mode   `json:"mode"`
	Workdir      string `json:"workdir"`
	// SessionName is the backend session name ("uam-<agent>-<id>"). The JSON
	// key keeps its historical "tmux_session" spelling so configs written by
	// tmux-backed releases load unchanged.
	SessionName string    `json:"tmux_session"`
	CreatedAt   time.Time `json:"created_at"`
	LastSeenAt  time.Time `json:"last_seen_at"`
	Pinned      bool      `json:"pinned"`
	Group       string    `json:"group"`
	SortIndex   int       `json:"sort_index"`
	Status      Status    `json:"status,omitempty"`
	// ProviderSessionID is the agent CLI's own session id, recorded when the
	// provider lets uam seed it at dispatch (e.g. claude --session-id). A
	// resume can then target the exact provider session instead of the
	// provider's "most recent" heuristic.
	ProviderSessionID string `json:"provider_session_id,omitempty"`
	// LastExitCode records the agent process's exit status from the most
	// recent close (-1 when it died on a signal). Pointer so records from
	// older schemas stay distinguishable from a real exit 0.
	LastExitCode     *int                     `json:"last_exit_code,omitempty"`
	PR               *PRRecord                `json:"pr,omitempty"`
	Profile          string                   `json:"profile,omitempty"`
	ProfileOverrides *SessionProfileOverrides `json:"profile_overrides,omitempty"`
	// Surface names the owner of a record. Empty means a terminal session host;
	// SurfaceWeb means the web service. Terminal commands never list, attach,
	// resume or prune records with a non-empty Surface, and the web service
	// only opens its own, so neither takes over the other's conversations.
	Surface string `json:"surface,omitempty"`
	// Web is the web service's durable state for a SurfaceWeb record.
	Web *WebState `json:"web,omitempty"`

	unknown map[string]json.RawMessage
}

// SurfaceWeb marks records owned by the `uam web` service.
const SurfaceWeb = "web"

// TurnTiming records foreground boundaries observed by the web service. An
// unfinished observation becomes unknown after its runtime connection is lost.
type TurnTiming struct {
	ID         string    `json:"id"`
	UserItemID string    `json:"user_item_id,omitempty"`
	StartedAt  time.Time `json:"started_at"`
	EndedAt    time.Time `json:"ended_at,omitzero"`
	PausedAt   time.Time `json:"paused_at,omitzero"`
	PausedMS   int64     `json:"paused_ms,omitempty"`
	State      string    `json:"state"`
	// Token usage the provider reported for the turn's model calls (the main
	// agent and its subagents), summed as the calls report: tokens in and out,
	// and the calls' own duration, so a reader can tell generation speed from
	// wall time spent in tools or waiting.
	InputTokens     int64   `json:"input_tokens,omitempty"`
	OutputTokens    int64   `json:"output_tokens,omitempty"`
	GenerationMS    int64   `json:"generation_ms,omitempty"`
	Model           string  `json:"model,omitempty"`
	CacheReadTokens int64   `json:"cache_read_tokens,omitempty"`
	Calls           int     `json:"calls,omitempty"`
	NanoAIU         int64   `json:"nano_aiu,omitempty"`
	PremiumCost     float64 `json:"premium_cost,omitempty"`
	// Todo counts the todo list as the turn left it, for a turn that
	// changed it; its rows are kept beside the Task's uploads.
	Todo TodoCounts `json:"todo,omitzero"`
	// Native captured changes as this finalized owner turn left them.
	Changes *TurnChangeCounts `json:"changes,omitempty"`
	// Peer is set when another Thread's message, or the reply to this
	// Thread's message, started the turn.
	Peer *TurnPeer `json:"peer,omitempty"`
	// Woke is set when uam started the turn to deliver the end notes of
	// Threads this one started with wake.
	Woke []TurnWoke `json:"woke,omitempty"`
}

// TurnWoke names a started Thread whose end note a uam wake turn delivered.
type TurnWoke struct {
	Thread string `json:"thread"` // "" for a note written by an older uam
	Name   string `json:"name,omitempty"`
	End    string `json:"end"` // finished | settled | archived | not created (Thread is "")
}

// TurnChangeCounts retains no file rows or patches. Rows are read on demand
// from the Task's bounded turn-changes snapshot file. Missing means the Task
// did not request native capture; unavailable status never claims zero.
type TurnChangeCounts struct {
	Status    string `json:"status"`
	EventID   string `json:"event_id,omitempty"`
	Files     int64  `json:"files,omitempty"`
	Additions int64  `json:"additions,omitempty"`
	Deletions int64  `json:"deletions,omitempty"`
	Omitted   int64  `json:"omitted,omitempty"`
}

// CloneTurnTimings gives each snapshot its own optional metadata.
func CloneTurnTimings(timings []TurnTiming) []TurnTiming {
	out := slices.Clone(timings)
	for i := range out {
		if out[i].Changes != nil {
			facts := *out[i].Changes
			switch facts.Status {
			case "available":
				if facts.EventID == "" || len(facts.EventID) > 256 || facts.Files < 0 || facts.Files > 1_000_000_000 || facts.Additions < 0 || facts.Additions > 1_000_000_000 || facts.Deletions < 0 || facts.Deletions > 1_000_000_000 || facts.Omitted < 0 || facts.Omitted > facts.Files {
					facts = TurnChangeCounts{Status: "unknown"}
				}
			case "unknown", "busy", "unsupported":
				facts = TurnChangeCounts{Status: facts.Status}
			default:
				facts = TurnChangeCounts{Status: "unknown"}
			}
			out[i].Changes = &facts
		}
	}
	return out
}

// TodoCounts counts the rows of a conversation's todo list by status:
// Open is InProgress plus Pending, the only split counts written before
// those two were (so Open past their sum is rows of either), and Omitted
// the rows a bounded copy left out.
type TodoCounts struct {
	Done       int `json:"done,omitempty"`
	Total      int `json:"total,omitempty"`
	Blocked    int `json:"blocked,omitempty"`
	InProgress int `json:"in_progress,omitempty"`
	Pending    int `json:"pending,omitempty"`
	Open       int `json:"open,omitempty"`
	Omitted    int `json:"omitted,omitempty"`
}

// WebContext is a conversation's context usage report, the fields of
// agentapi.Context.
type WebContext struct {
	Used   int64 `json:"used"`
	Limit  int64 `json:"limit"`
	Prompt int64 `json:"prompt,omitempty"`
	Cached int64 `json:"cached,omitempty"`
}

type WebChildNote struct {
	Key  string `json:"key,omitempty"`
	Text string `json:"text"`
	Wake bool   `json:"wake,omitempty"`
	// Thread is the started Thread the note is about, and End how it ended
	// when the note is an end note; older notes have neither.
	Thread string `json:"thread,omitempty"`
	End    string `json:"end,omitempty"`
	// Answers are the lines of an answers note ("question" → answer), the
	// oldest first, and Dropped how many older lines its bound cut; on an
	// end note, how many of its Thread's answers the notes' bound left out.
	Answers []string `json:"answers,omitempty"`
	Dropped int      `json:"dropped,omitempty"`
}

// WebChildThread is what a Thread knows of one Thread it started, for its card.
type WebChildThread struct {
	ID       string          `json:"id"`
	Name     string          `json:"name,omitempty"`    // at the last event; the UI prefers the live name
	CallID   string          `json:"call_id,omitempty"` // the uam_create_task tool item in the creator
	Answered int             `json:"answered,omitempty"`
	Omitted  int             `json:"omitted,omitempty"` // events cut between the first and the kept tail
	Events   []WebChildEvent `json:"events"`
}

type WebChildEvent struct {
	At     time.Time `json:"at"`
	Kind   string    `json:"kind"`             // started | ask | end | message
	IX     string    `json:"ix,omitempty"`     // ask: interaction ID
	Ask    string    `json:"ask,omitempty"`    // ask: the question or permission title, clipped
	Answer string    `json:"answer,omitempty"` // ask: the owner's answer, once given
	// Expired marks an ask nobody waits on any more: it ended unanswered.
	Expired bool   `json:"expired,omitempty"`
	End     string `json:"end,omitempty"`   // end: completed|failed|cancelled|owner|settled|archived
	Files   int    `json:"files,omitempty"` // end: files changed when known
}

// WebState is the small durable part of a web session. Transcripts stay with
// the provider; lifecycle metadata and request outcomes survive a service
// restart.
type WebState struct {
	// NativeChanges records capture requested before this Task's first turn.
	// It is not inferred when an older/imported conversation is resumed.
	NativeChanges bool `json:"native_changes,omitempty"`
	// Turn is the last known session state (for example "working" or
	// "completed").
	Turn        string       `json:"turn,omitempty"`
	TurnTimings []TurnTiming `json:"turn_timings,omitempty"`
	// RequestID is the client-generated ID of the last prompt submission.
	RequestID string `json:"request_id,omitempty"`
	// RequestStatus is that submission's outcome: accepted, rejected or
	// uncertain.
	RequestStatus      string          `json:"request_status,omitempty"`
	CommandResult      json.RawMessage `json:"command_result,omitempty"`
	CommandSubmissions json.RawMessage `json:"command_submissions,omitempty"`
	UpdatedAt          time.Time       `json:"updated_at"`
	// Detail is a sanitized, short explanation of the state (usually an error).
	Detail string `json:"detail,omitempty"`
	// ProjectID is the WebProject the session (a Task) belongs to.
	ProjectID string `json:"project_id,omitempty"`
	// Model is the selected model ID; empty means the provider default.
	Model       string `json:"model,omitempty"`
	Effort      string `json:"effort,omitempty"`
	ContextSize string `json:"context_size,omitempty"`
	// Agent is the ID of the selected custom agent; empty means the
	// provider's default agent.
	Agent string `json:"agent,omitempty"`
	// OutputStyle names the Thread's own style; "" uses its Project's.
	OutputStyle string `json:"output_style,omitempty"`
	// Skills names the only skills the Thread's agent is offered, besides
	// uam's own; nil offers every skill Copilot finds.
	Skills *[]string `json:"skills,omitempty"`
	// Title is the provider-generated conversation title, sanitized and
	// bounded.
	Title string `json:"title,omitempty"`
	// Stage is the Task's lifecycle stage: "" (active), "settled" or
	// "archived". Records written before stages existed are active.
	Stage string `json:"stage,omitempty"`
	// SettledAt is when the Task was settled; zero unless it is settled, or
	// was settled before it was archived.
	SettledAt time.Time `json:"settled_at,omitzero"`
	// SettledBy is "auto" when the Task settled itself after a quiet week,
	// "merged" when it did once its branch landed on the default branch,
	// "reviewed" when an older version settled it once the owner saw a reply
	// checked done; empty when the owner settled it.
	SettledBy string `json:"settled_by,omitempty"`
	// ArchivedAt is when the Task was archived.
	ArchivedAt time.Time `json:"archived_at,omitzero"`
	// TerminalSession is the ID of the terminal session record tied to the
	// same provider conversation when the Task was imported. That record
	// stays the terminal's.
	TerminalSession string `json:"terminal_session,omitempty"`
	// Imported marks a conversation created outside this web service.
	Imported bool `json:"imported,omitempty"`
	// SpawnedBy is the ID of the Task whose uam_create_task call created
	// this one; empty for a Task the owner created or imported.
	SpawnedBy string `json:"spawned_by,omitempty"`
	// ModeInherited is set while such a Task still has the yolo mode it
	// took from its creator; the owner setting its mode clears it.
	ModeInherited bool `json:"mode_inherited,omitempty"`
	// WakeCreator is set when that call asked uam to start a turn in its
	// creator, when the creator is not running, to deliver this Task's end
	// notes.
	WakeCreator  bool             `json:"wake_creator,omitempty"`
	SteeredPeers []SteeredPeer    `json:"steered_peers,omitempty"`
	ChildNotes   []WebChildNote   `json:"child_notes,omitempty"`
	ChildThreads []WebChildThread `json:"child_threads,omitempty"`
	// RoutineID is the routine whose run created this Task; empty
	// otherwise.
	RoutineID string `json:"routine_id,omitempty"`
	// RerunOf is the ID of the Task whose last message this one runs again
	// (Run again, Try with another model); empty otherwise.
	RerunOf string `json:"rerun_of,omitempty"`
	// Fork records a native prefix branch separately from a last-message rerun.
	Fork *ForkLineage `json:"fork,omitempty"`
	// Rewind is the latest native history rewind receipt.
	Rewind *WebRewind `json:"rewind,omitempty"`
	// Outcome is the one-line summary of the last completed turn.
	Outcome string `json:"outcome,omitempty"`
	// Suggestions are the replies suggested after the last completed turn.
	Suggestions *WebSuggestions `json:"suggestions,omitempty"`
	// SubagentLabels are the Utility model's short names of the Thread's
	// subagents, by agent ID.
	SubagentLabels map[string]string `json:"subagent_labels,omitempty"`
	// UnseenEnd marks a Task that failed or was interrupted while no page
	// showed it, and that no page has opened since.
	UnseenEnd bool `json:"unseen_end,omitempty"`
	// InterruptedAt is when uam's own stop interrupted the Thread's turn,
	// while it stays interrupted; zero otherwise, also after a crash.
	InterruptedAt time.Time `json:"interrupted_at,omitzero"`
	// StopReason says why the last turn was cancelled (owner, time_limit,
	// credit_limit, budget, remote or mcp); empty otherwise.
	StopReason string `json:"stop_reason,omitempty"`
	// OwnerStop is the sequence number of the owner's Stop that still holds
	// the Thread (no turn starts in it until the owner lets one), 0 when
	// none does; nil in a record written before the field existed.
	OwnerStop *uint64 `json:"owner_stop,omitempty"`
	// FailureKind is the provider's category for the error that failed the
	// last turn (an agentapi.ErrorKind); empty otherwise.
	FailureKind string `json:"failure_kind,omitempty"`
	// Budget is the owner's spending limit for the Thread; nil without one.
	Budget *Budget `json:"budget,omitempty"`
	// Handoff is what the Thread left for whoever continues its work when it
	// reached its budget; nil without one, and cleared by its next turn.
	Handoff *WebHandoff `json:"handoff,omitempty"`
	// MemoryNotes are the Thread's notes uam re-pins after a compaction:
	// verbatim quotes of its conversation the Utility model picked.
	MemoryNotes []WebMemoryNote `json:"memory_notes,omitempty"`
	// Place is the branch or worktree the Thread was started in; nil for a
	// Thread on its Project's current branch.
	Place *WebPlace `json:"place,omitempty"`
	// Context is the conversation's last context usage report, kept so a
	// reopened Thread shows it until the next one; nil before the first.
	Context *WebContext `json:"context,omitempty"`
	// NativePaths is the latest read of the conversation's native session
	// diff, kept so a closed Thread's Settle guard and file links still know
	// the files only that diff lists after a restart; nil before the first.
	NativePaths *WebNativePaths `json:"native_paths,omitempty"`
	// MessageOutcomes are the messages to or from the Thread that were not
	// delivered because settling or archiving one of the pair dropped their
	// pair, oldest first; the other Thread keeps the same records.
	MessageOutcomes []WebPeerMessage `json:"message_outcomes,omitempty"`
	// Queue is the owner's prompts that wait for the Thread's turn, oldest
	// first, as the web service holds them: the text, the files and stored
	// attachments by reference, and the settings chosen when each was queued.
	Queue json.RawMessage `json:"queue,omitempty"`

	unknown map[string]json.RawMessage
}

// WebNativePaths is a native session diff read: the files it listed, with a
// renamed file's old path too, and when a read first listed them.
type WebNativePaths struct {
	Paths []string  `json:"paths"`
	At    time.Time `json:"at"`
}

// Budget limits what a Thread may spend: Credits more AI units from the
// conversation total From it had when the budget was set, and the account
// quota used up to QuotaPercent. A zero limit is no limit. Reached is set
// once either is met, and holds until the owner changes the budget.
// WrapUp is set while the Thread, at its limit, writes its handoff; a
// Thread loaded with it set was interrupted in its wrap-up.
type Budget struct {
	Credits      float64 `json:"credits,omitempty"`
	From         float64 `json:"from,omitempty"`
	QuotaPercent float64 `json:"quota_percent,omitempty"`
	Reached      bool    `json:"reached,omitempty"`
	WrapUp       bool    `json:"wrap_up,omitempty"`
}

// WebMemoryNote is one memory note: Kind is "constraint", "decision" or
// "fact"; Quote is copied from the conversation item ItemID.
type WebMemoryNote struct {
	Kind   string    `json:"kind"`
	Quote  string    `json:"quote"`
	ItemID string    `json:"item_id"`
	At     time.Time `json:"at"`
}

// WebHandoff is a Thread's handoff at its budget: ReplyID is the main
// agent's reply that is the handoff, empty when it wrote none (NoReply
// says why), and Facts is the Markdown uam wrote from its own records.
type WebHandoff struct {
	At      time.Time `json:"at"`
	ReplyID string    `json:"reply_id,omitempty"`
	NoReply string    `json:"no_reply,omitempty"`
	Facts   string    `json:"facts"`
}

// WebPlace is where a Thread runs when it is not on its Project's current
// branch: Mode "branch" made Branch in the Project's folder; Mode
// "worktree" made Branch from Base in the worktree folder Worktree. Named is
// set once the branch took the Thread's title, or was left as it was
// because it had been pushed.
type WebPlace struct {
	Mode     string `json:"mode"`
	Branch   string `json:"branch"`
	Base     string `json:"base,omitempty"`
	Worktree string `json:"worktree,omitempty"`
	Named    bool   `json:"named,omitempty"`
	// Remote is a routine's choice to start each run's worktree from
	// origin's copy of Base, fetched first.
	Remote bool `json:"remote,omitempty"`
	// Existing marks a worktree on a branch the owner chose, not one uam
	// made: uam never deletes or recreates that branch.
	Existing bool `json:"existing,omitempty"`
	// BranchRemoved marks a uam/ branch uam deleted once its work was proven
	// on origin's default branch, so a reopen may start it again from there.
	BranchRemoved bool `json:"branch_removed,omitempty"`
}

// Update sets every field this version models to v's and keeps the fields a
// newer uam wrote, so a writer never drops them.
func (w *WebState) Update(v WebState) {
	unknown := w.unknown
	*w = v
	w.unknown = unknown
}

type webStateAlias WebState

var knownWebStateFields = map[string]struct{}{
	"native_changes": {},
	"agent":          {},
	"output_style":   {},
	"skills":         {},
	"turn":           {},
	"steered_peers":  {},
	"child_notes":    {},
	"child_threads":  {},
	"turn_timings":   {},
	// Retired: the generated subagent summaries of older versions. Known, so
	// it is not kept as a newer version's field and drops on the next save.
	"subagent_summaries":  {},
	"request_id":          {},
	"request_status":      {},
	"command_result":      {},
	"command_submissions": {},
	"updated_at":          {},
	"detail":              {},
	"project_id":          {},
	"model":               {},
	"effort":              {},
	"context_size":        {},
	"title":               {},
	"stage":               {},
	"settled_at":          {},
	"settled_by":          {},
	"archived_at":         {},
	"terminal_session":    {},
	"imported":            {},
	"spawned_by":          {},
	"wake_creator":        {},
	"routine_id":          {},
	"rerun_of":            {},
	"fork":                {},
	"rewind":              {},
	"outcome":             {},
	"suggestions":         {},
	"subagent_labels":     {},
	"unseen_end":          {},
	"interrupted_at":      {},
	"stop_reason":         {},
	"owner_stop":          {},
	"failure_kind":        {},
	"budget":              {},
	"mode_inherited":      {},
	"handoff":             {},
	"memory_notes":        {},
	"place":               {},
	"context":             {},
	"native_paths":        {},
	"message_outcomes":    {},
	"queue":               {},
	// Retired: the removed planner's mark on a lane Task (ADR 0007), the
	// removed done-check settle's reviewed item and the removed done check's
	// verdict. Known, so they drop on the next save.
	"retired":       {},
	"reviewed_item": {},
	"done":          {},
}

func (w WebState) MarshalJSON() ([]byte, error) {
	return marshalUnknownJSON(webStateAlias(w), w.unknown, knownWebStateFields)
}

func (w *WebState) UnmarshalJSON(data []byte) error {
	var alias webStateAlias
	if err := json.Unmarshal(data, &alias); err != nil {
		return err
	}
	*w = WebState(alias)
	unknown, err := decodeUnknownJSON(data, knownWebStateFields)
	if err != nil {
		return err
	}
	w.unknown = unknown
	return nil
}

// WebProject is a directory the web interface groups Tasks under. There is
// at most one per Dir.
// WebOutputStyle is one named response style: Text replaces the provider's
// own style instructions.
type WebOutputStyle struct {
	Name string `json:"name"`
	Text string `json:"text"`
}

type WebProject struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Dir       string    `json:"dir"`
	CreatedAt time.Time `json:"created_at"`
	// LegacyDefaults are the per-Project Task defaults of versions before
	// WebSettings.TaskDefaults. Load reads them once, adopts the newest valid
	// ones as the setting when it is unset, and clears them, so the next save
	// drops the key. Nothing writes them.
	LegacyDefaults WebTaskDefaults `json:"defaults,omitzero"`
	// Badge is zero until the web service assigns one; it also replaces an
	// invalid one on load.
	Badge WebBadge `json:"badge,omitzero"`
	// Charts are the charts the owner pinned to the Project, oldest first.
	// The web service shows, and counts, only the ones it can check, and
	// keeps their rows elsewhere.
	Charts []WebChart `json:"charts,omitempty"`
	// BranchLink is the Project's branch link: absent until detected or
	// set, empty once the owner cleared it.
	BranchLink *string `json:"branch_link,omitempty"`
	// OutputStyle names the Project's style for its Threads; "" uses the
	// default.
	OutputStyle string `json:"output_style,omitempty"`
	// Skills is the skill list a new Thread of the Project starts with; nil
	// offers every skill.
	Skills *[]string `json:"skills,omitempty"`
	// BranchPrefix starts the names of the branches uam makes for the
	// Project's Threads; "" uses WebSettings.BranchPrefix.
	BranchPrefix string `json:"branch_prefix,omitempty"`

	unknown map[string]json.RawMessage
}

// WebChart is a chart pinned to a Project. Command, when set on a pin the
// owner made (ByOwner), is the shell command the owner approved by pinning
// it: the owner's Refresh runs it again in the Project directory and reads
// Format (csv or json) for the field X and the fields Y. Any other chart,
// including a pin made before ByOwner existed, is a snapshot of its rows.
type WebChart struct {
	ID       string    `json:"id"`
	Title    string    `json:"title"`
	Kind     string    `json:"kind"`
	XLabel   string    `json:"x_label,omitempty"`
	YLabel   string    `json:"y_label,omitempty"`
	Command  string    `json:"command,omitempty"`
	Format   string    `json:"format,omitempty"`
	X        string    `json:"x"`
	Y        []string  `json:"y"`
	PinnedAt time.Time `json:"pinned_at"`
	// TaskID and CallID name the Task's chart it was pinned from.
	TaskID string `json:"task_id,omitempty"`
	CallID string `json:"call_id,omitempty"`
	// ByOwner is set when the owner's Pin button made the pin.
	ByOwner bool `json:"by_owner,omitempty"`
}

// WebBadge is a Project's badge: Text is two uppercase ASCII letters or
// digits, Color a palette key the browser maps to a colour.
type WebBadge struct {
	Text  string `json:"text"`
	Color string `json:"color"`
}

// WebTaskDefaults are the settings a new Task starts with, shared by every
// browser. ContextSize is "default" unless a tier is chosen; Mode is safe or
// yolo. The zero value means unset: the browser then starts from the
// provider's own defaults.
type WebTaskDefaults struct {
	Provider    string `json:"provider"`
	Model       string `json:"model"`
	Effort      string `json:"effort"`
	ContextSize string `json:"context_size"`
	Mode        string `json:"mode"`
}

type webProjectAlias WebProject

var knownWebProjectFields = map[string]struct{}{
	"id":            {},
	"name":          {},
	"dir":           {},
	"created_at":    {},
	"defaults":      {},
	"badge":         {},
	"charts":        {},
	"branch_link":   {},
	"output_style":  {},
	"skills":        {},
	"branch_prefix": {},
}

func (p WebProject) MarshalJSON() ([]byte, error) {
	return marshalUnknownJSON(webProjectAlias(p), p.unknown, knownWebProjectFields)
}

func (p *WebProject) UnmarshalJSON(data []byte) error {
	var alias webProjectAlias
	if err := json.Unmarshal(data, &alias); err != nil {
		return err
	}
	*p = WebProject(alias)
	unknown, err := decodeUnknownJSON(data, knownWebProjectFields)
	if err != nil {
		return err
	}
	p.unknown = unknown
	return nil
}

// WebSettings are the web interface's settings. The zero value writes no
// web_settings key.
type WebSettings struct {
	TokenPrices map[string]map[string]WebTokenPrice `json:"token_prices,omitempty"`
	// SendDefault is what Enter does while a turn runs: WebSendSteer or
	// WebSendQueue. Empty or unrecognised values mean steer at runtime.
	SendDefault string `json:"send_default,omitempty"`
	// DefaultProjectDir is where project folder browsing starts on this instance. Empty uses home.
	DefaultProjectDir string `json:"default_project_dir,omitempty"`
	// Terminal turns on the web terminal: a shell as the service user for
	// anyone signed in. Off when absent.
	Terminal bool `json:"terminal,omitempty"`
	// HiddenModels lists, by provider, the model IDs the browser does not
	// offer: sorted, without duplicates, at most MaxHiddenModels each. It is
	// a display preference, never a check on requests.
	HiddenModels map[string][]string `json:"hidden_models,omitempty"`
	// SubagentModels lists, by provider, the model IDs its subagents may use,
	// the fallback first: without duplicates, valid as hidden model IDs are,
	// at most MaxHiddenModels each. A provider without an entry is not limited.
	SubagentModels map[string][]string `json:"subagent_models,omitempty"`
	// TitleModel maps a provider to its Utility model: the model UAM uses for
	// its own small AI jobs, such as titling new Tasks. The key keeps its
	// first name, title_model. A provider without an entry uses its cheapest
	// priced model; WebTitleModelNone opts it out (it keeps its own title).
	TitleModel map[string]string `json:"title_model,omitempty"`
	// CustomModels are the OpenAI-compatible models the owner brought
	// (BYOM), valid as ValidCustomModels checks. Direct keys are kept in this
	// private store, encrypted with the key file beside it; environment-backed
	// keys store only the variable name.
	CustomModels []WebCustomModel `json:"custom_models,omitempty"`
	// TaskDefaults are the settings a new Task starts with; zero when unset.
	TaskDefaults WebTaskDefaults `json:"task_defaults,omitzero"`
	// UtilityDailyLimit is how many Utility model calls UAM makes a day, 0
	// to make none; nil means DefaultUtilityDailyLimit.
	UtilityDailyLimit *int `json:"utility_daily_limit,omitempty"`
	// UtilityUnlimited lifts the daily limit: Utility calls are not counted
	// against UtilityDailyLimit, which is kept for when it is turned off.
	UtilityUnlimited bool `json:"utility_unlimited,omitempty"`
	// SuggestReplies, when false, stops suggesting replies after a turn;
	// absent means on.
	SuggestReplies *bool `json:"suggest_replies,omitempty"`
	// CompactionThreshold is the share of the context, in percent, at which
	// a Task's conversation starts compacting, MinCompactionThreshold to
	// MaxCompactionThreshold; nil means the provider default
	// (DefaultCompactionThreshold).
	CompactionThreshold *int `json:"compact_threshold,omitempty"`
	// GitHubMCP lets Tasks start the provider's built-in GitHub MCP server.
	// Off when absent.
	GitHubMCP bool `json:"github_mcp,omitempty"`
	// ThreadMessages lets Threads message each other (uam_send). Off when
	// absent.
	ThreadMessages bool `json:"thread_messages,omitempty"`
	// Autopilot lets the owner turn autopilot on in a Thread. Off when
	// absent; a routine's own choice does not depend on it.
	Autopilot bool `json:"autopilot,omitempty"`
	// ReviewHeld, when false, stops the decision model reviewing the
	// permission requests an Allow all Thread holds for the owner; absent
	// means on.
	ReviewHeld *bool `json:"review_held,omitempty"`
	// GitLabAutoInvestigate starts an investigation when a Task's own
	// GitLab pipeline fails. Off when absent.
	GitLabAutoInvestigate bool `json:"gitlab_auto_investigate,omitempty"`
	// GitLabMRPrompt is the instructions for pull and merge requests, which
	// also write GitLab merge request descriptions; the built-in ones when
	// empty.
	GitLabMRPrompt string `json:"gitlab_mr_prompt,omitempty"`
	// CommitPrompt is the instructions for commit messages; the built-in
	// ones when empty.
	CommitPrompt string `json:"commit_prompt,omitempty"`
	// OutputStyles is the owner's library of response styles, by unique
	// name; OutputStyle names the default one, "" for the provider's own.
	OutputStyles []WebOutputStyle `json:"output_styles,omitempty"`
	OutputStyle  string           `json:"output_style,omitempty"`
	// CoAuthor is the co-author trailer of agents' commits. Off when absent.
	CoAuthor WebCoAuthor `json:"coauthor,omitzero"`
	// WorktreesDir is a folder earlier versions put Thread worktrees in,
	// still listed; new worktrees do not go there.
	WorktreesDir string `json:"worktrees_dir,omitempty"`
	// WorktreeRoots are the folders WorktreesDir named before it last
	// changed; the worktrees left there are still listed.
	WorktreeRoots []string `json:"worktree_roots,omitempty"`
	// BranchPrefix starts the names of the branches uam makes for Threads;
	// nil means DefaultBranchPrefix, "" no prefix.
	BranchPrefix *string `json:"branch_prefix,omitempty"`

	unknown map[string]json.RawMessage
}

// WebCoAuthor is the co-author setting: whether agents' commits carry a
// Co-authored-by trailer, and its value; the provider picks one when empty.
type WebCoAuthor struct {
	Enabled bool   `json:"enabled,omitempty"`
	Name    string `json:"name,omitempty"`
}

// DefaultUtilityDailyLimit is WebSettings.UtilityDailyLimit when unset.
const DefaultUtilityDailyLimit = 400

// The bounds of WebSettings.CompactionThreshold, in percent.
const (
	MinCompactionThreshold     = 50
	MaxCompactionThreshold     = 90
	DefaultCompactionThreshold = 80
)

// WebCustomModel is one OpenAI-compatible model. Name names its provider
// connection, and models with the same Name share BaseURL, WireAPI and
// APIKeyEnv; the selection ID is Name + "/" + ModelID.
type WebCustomModel struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name,omitempty"`
	BaseURL     string `json:"base_url"`
	ModelID     string `json:"model_id"`
	Vision      bool   `json:"vision,omitempty"`
	// WireAPI is "", "completions" (the default) or "responses".
	WireAPI   string `json:"wire_api,omitempty"`
	APIKeyEnv string `json:"api_key_env"`
	// APIKey is the saved key in clear; the state file holds it encrypted
	// (sealed_keys.go). After a load, SealedKey keeps a stored key this
	// process could not decrypt, so a save does not drop it, and KeyError
	// says why it is not available.
	APIKey    string `json:"api_key,omitempty"`
	SealedKey string `json:"-"`
	KeyError  string `json:"-"`
}

// Custom model limits: models, and bytes per field.
const (
	MaxCustomModels         = 100
	MaxCustomModelNameBytes = 64
	MaxCustomModelURLBytes  = 512
	MaxCustomModelKeyBytes  = 4096
	// CustomModelKeyPrefix starts every custom model's key variable name.
	CustomModelKeyPrefix = "UAM_BYOM_"
)

var (
	customModelName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
	// A key variable must be one exported for custom models, so a custom
	// model can never send another service variable to its endpoint.
	envVarName = regexp.MustCompile(`^` + CustomModelKeyPrefix + `[A-Za-z0-9_]+$`)
)

// ValidCustomModel reports why m cannot be stored, or nil. BaseURL is an
// http or https URL without credentials, query or fragment, so no secret
// can ride in it.
func ValidCustomModel(m WebCustomModel) error {
	switch {
	case len(m.Name) > MaxCustomModelNameBytes || !customModelName.MatchString(m.Name):
		return fmt.Errorf("provider name must be 1 to %d letters, digits, '.', '_' or '-', starting with a letter or digit", MaxCustomModelNameBytes)
	case len(m.DisplayName) > MaxHiddenModelBytes || !utf8.ValidString(m.DisplayName) || hasControlChar(m.DisplayName):
		return fmt.Errorf("display name must be at most %d bytes without control characters", MaxHiddenModelBytes)
	case !ValidHiddenModel(m.ModelID) || strings.ContainsFunc(m.ModelID, unicode.IsSpace):
		return fmt.Errorf("model ID must be 1 to %d bytes without spaces or control characters", MaxHiddenModelBytes)
	case m.WireAPI != "" && m.WireAPI != "completions" && m.WireAPI != "responses":
		return errors.New(`wire API must be "completions" or "responses"`)
	case m.APIKey == "" && m.SealedKey == "" && m.APIKeyEnv == "":
		return errors.New("enter an API key or choose an API key variable; changing a saved provider name or endpoint requires entering the key again")
	case m.APIKey != "" && m.APIKeyEnv != "":
		return errors.New("choose either an API key or an API key variable")
	case m.APIKeyEnv == "" && m.APIKey == "":
		// A stored key this process could not decrypt (SealedKey) is kept.
	case m.APIKeyEnv == "" && m.APIKey != "":
		if len(m.APIKey) > MaxCustomModelKeyBytes || !utf8.ValidString(m.APIKey) || hasControlChar(m.APIKey) {
			return errors.New("API key must be at most 4096 bytes without control characters")
		}
	case len(m.APIKeyEnv) > MaxCustomModelNameBytes || !envVarName.MatchString(m.APIKeyEnv):
		return fmt.Errorf("API key variable must be named %s<NAME>, with letters, digits and '_' after the prefix, at most %d bytes; only such variables are sent to custom model endpoints", CustomModelKeyPrefix, MaxCustomModelNameBytes)
	}
	u, err := url.Parse(m.BaseURL)
	if len(m.BaseURL) > MaxCustomModelURLBytes || err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.HasSuffix(m.BaseURL, "?") || hasControlChar(m.BaseURL) {
		return fmt.Errorf("base URL must be an http or https URL of at most %d bytes, without credentials, query or fragment", MaxCustomModelURLBytes)
	}
	return nil
}

// ValidCustomModels reports why list cannot be stored, or nil: at most
// MaxCustomModels valid entries, each selection ID once, and one connection
// (base URL, wire API, key variable) per provider name.
func ValidCustomModels(list []WebCustomModel) error {
	if len(list) > MaxCustomModels {
		return fmt.Errorf("at most %d custom models can be configured", MaxCustomModels)
	}
	seen := map[string]bool{}
	conn := map[string]WebCustomModel{}
	for _, m := range list {
		if err := ValidCustomModel(m); err != nil {
			return err
		}
		id := m.Name + "/" + m.ModelID
		if seen[id] {
			return fmt.Errorf("custom model %s is configured twice", id)
		}
		seen[id] = true
		if c, ok := conn[m.Name]; ok && (c.BaseURL != m.BaseURL || c.WireAPI != m.WireAPI || c.APIKeyEnv != m.APIKeyEnv || c.APIKey != m.APIKey) {
			return fmt.Errorf("models of provider %s must share its base URL, wire API and API key source", m.Name)
		}
		conn[m.Name] = m
	}
	return nil
}

// cleanCustomModels drops loaded custom models that could not be stored now.
func cleanCustomModels(w *WebSettings) {
	var keep []WebCustomModel
	for _, m := range w.CustomModels {
		if ValidCustomModels(append(slices.Clone(keep), m)) == nil {
			keep = append(keep, m)
		} else {
			log.Warn("dropping invalid stored custom model", "name", m.Name)
		}
	}
	w.CustomModels = keep
}

// Hidden model limits: IDs per provider, and bytes per ID.
const (
	MaxHiddenModels     = 200
	MaxHiddenModelBytes = 128
)

// ValidHiddenModel reports whether id can be stored as a hidden model ID:
// 1 to MaxHiddenModelBytes bytes of UTF-8 without control characters, as
// stored model IDs are checked.
func ValidHiddenModel(id string) bool {
	return id != "" && len(id) <= MaxHiddenModelBytes && utf8.ValidString(id) && !hasControlChar(id)
}

// cleanHiddenModels keeps the valid entries of loaded hidden models: a
// provider name like a stored provider, valid IDs sorted without duplicates,
// the first MaxHiddenModels of them.
func cleanHiddenModels(w *WebSettings) {
	for provider, ids := range w.HiddenModels {
		clean := slices.DeleteFunc(slices.Clone(ids), func(id string) bool { return !ValidHiddenModel(id) })
		slices.Sort(clean)
		clean = slices.Compact(clean)
		if len(clean) > MaxHiddenModels {
			clean = clean[:MaxHiddenModels]
		}
		if len(clean) != len(ids) {
			log.Warn("cleaning stored hidden models", "provider", provider)
		}
		if provider == "" || hasControlChar(provider) || len(provider) > maxWebModelBytes || len(clean) == 0 {
			delete(w.HiddenModels, provider)
			continue
		}
		w.HiddenModels[provider] = clean
	}
	if len(w.HiddenModels) == 0 {
		w.HiddenModels = nil
	}
}

// cleanSubagentModels keeps the valid entries of loaded subagent models as
// cleanHiddenModels does, in their stored order.
func cleanSubagentModels(w *WebSettings) {
	for provider, ids := range w.SubagentModels {
		clean := UniqueModelIDs(slices.DeleteFunc(slices.Clone(ids), func(id string) bool { return !ValidHiddenModel(id) }))
		if len(clean) > MaxHiddenModels {
			clean = clean[:MaxHiddenModels]
		}
		if len(clean) != len(ids) {
			log.Warn("cleaning stored subagent models", "provider", provider)
		}
		if provider == "" || hasControlChar(provider) || len(provider) > maxWebModelBytes || len(clean) == 0 {
			delete(w.SubagentModels, provider)
			continue
		}
		w.SubagentModels[provider] = clean
	}
	if len(w.SubagentModels) == 0 {
		w.SubagentModels = nil
	}
}

// UniqueModelIDs returns ids in order, each once.
func UniqueModelIDs(ids []string) []string {
	var out []string
	for _, id := range ids {
		if !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}

// cleanTitleModels drops loaded title models whose provider or model ID is
// empty, too long or holds a control character.
func cleanTitleModels(w *WebSettings) {
	for provider, model := range w.TitleModel {
		if provider == "" || hasControlChar(provider) || len(provider) > maxWebModelBytes || model == "" || hasControlChar(model) || len(model) > maxWebModelBytes {
			log.Warn("clearing invalid stored title model", "provider", provider)
			delete(w.TitleModel, provider)
		}
	}
	if len(w.TitleModel) == 0 {
		w.TitleModel = nil
	}
}

// WebTitleModelNone is the WebSettings.TitleModel value that opts a provider
// out of the Utility model, so UAM makes no AI call of its own for it.
const WebTitleModelNone = "none"

// The values of WebSettings.SendDefault.
const (
	WebSendSteer = "steer"
	WebSendQueue = "queue"
)

type webSettingsAlias WebSettings

var knownWebSettingsFields = map[string]struct{}{
	"token_prices":            {},
	"send_default":            {},
	"default_project_dir":     {},
	"terminal":                {},
	"hidden_models":           {},
	"subagent_models":         {},
	"title_model":             {},
	"custom_models":           {},
	"task_defaults":           {},
	"utility_purpose_limits":  {}, // retired per-purpose Utility limits; known, so they drop on the next save
	"utility_daily_limit":     {},
	"utility_unlimited":       {},
	"suggest_replies":         {},
	"compact_threshold":       {},
	"github_mcp":              {},
	"thread_messages":         {},
	"autopilot":               {},
	"review_held":             {},
	"gitlab_auto_investigate": {},
	"gitlab_mr_prompt":        {},
	"commit_prompt":           {},
	"output_style":            {},
	"output_styles":           {},
	"coauthor":                {},
	"worktrees_dir":           {},
	"worktree_roots":          {},
	"branch_prefix":           {},
	// Retired: the removed planner's switch (ADR 0007) and the removed
	// draw.io editor's setting. Known, so they drop on the next save.
	"planner": {},
	"drawio":  {},
}

func (w WebSettings) MarshalJSON() ([]byte, error) {
	return marshalUnknownJSON(webSettingsAlias(w), w.unknown, knownWebSettingsFields)
}

func (w *WebSettings) UnmarshalJSON(data []byte) error {
	var alias webSettingsAlias
	if err := json.Unmarshal(data, &alias); err != nil {
		return err
	}
	*w = WebSettings(alias)
	unknown, err := decodeUnknownJSON(data, knownWebSettingsFields)
	if err != nil {
		return err
	}
	w.unknown = unknown
	return nil
}

// maxWebModelBytes bounds a persisted model ID; longer values are cleared.
const maxWebModelBytes = 256

type sessionRecordAlias SessionRecord

var knownSessionRecordFields = map[string]struct{}{
	"id":                          {},
	"agent":                       {},
	"command_alias":               {},
	"name":                        {},
	"prompt":                      {},
	"mode":                        {},
	"workdir":                     {},
	"tmux_session":                {},
	"created_at":                  {},
	"last_seen_at":                {},
	"pinned":                      {},
	"group":                       {},
	"sort_index":                  {},
	"status":                      {},
	"provider_session_id":         {},
	"last_exit_code":              {},
	"pr":                          {},
	"profile":                     {},
	"profile_overrides":           {},
	"surface":                     {},
	"web":                         {},
	"client_id":                   {},
	"controller_id":               {},
	"requested_role":              {},
	"assigned_role":               {},
	"terminal_width":              {},
	"terminal_height":             {},
	"capabilities":                {},
	"negotiated_protocol_version": {},
}

func (r SessionRecord) MarshalJSON() ([]byte, error) {
	return marshalUnknownJSON(sessionRecordAlias(r), r.unknown, knownSessionRecordFields)
}

func (r *SessionRecord) UnmarshalJSON(data []byte) error {
	var alias sessionRecordAlias
	if err := json.Unmarshal(data, &alias); err != nil {
		return err
	}
	*r = SessionRecord(alias)
	unknown, err := decodeUnknownJSON(data, knownSessionRecordFields)
	if err != nil {
		return err
	}
	r.unknown = unknown
	return nil
}

// SessionExit describes how a provider process left its native session host.
// UAMInitiated is true only for an explicit UAM stop/restart request; terminal
// provider exits and externally delivered signals remain natural exits.
type SessionExit struct {
	SessionName       string
	ProviderSessionID string
	ExitCode          int
	UAMInitiated      bool
}

type PRRecord struct {
	URL         string    `json:"url"`
	Number      int       `json:"number"`
	LastStatus  string    `json:"last_status"`
	LastChecked time.Time `json:"last_checked"`
}

type Store struct {
	path string
	// sessionExists, when set, reports whether a backend session name is
	// still live. It is injected by the caller (the store stays backend-free)
	// and is used only to reclassify Statusless v1 records during migration
	// (F07).
	sessionExists   func(string) bool
	migrationBackup func() error
	migrationWrite  func(Config) error

	// mu guards setAside (the file lock is invisible to -race).
	mu sync.Mutex
	// setAside is the backup path of a file this Store set aside; non-empty
	// makes every write fail with ErrSetAside.
	setAside string
	// swept is set once Load removed the temp files of killed saves.
	swept bool
}

func Open(path string) (*Store, error) {
	if path == "" {
		path = DefaultPath()
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	return &Store{path: path}, nil
}

// SetSessionProbe injects a callback that reports whether a backend session
// name is still live. Migration uses it to tell a reboot-survivor (live ->
// stays Active) apart from a user-stopped session (dead -> closed-by-user).
// When unset, migration conservatively keeps the legacy Active behavior (F07).
func (s *Store) SetSessionProbe(exists func(string) bool) { s.sessionExists = exists }

func (s *Store) Path() string { return s.path }

func DefaultPath() string {
	if v := os.Getenv("UAM_CONFIG_DIR"); v != "" {
		return filepath.Join(v, configFileName)
	}
	if v := os.Getenv("XDG_CONFIG_HOME"); v != "" {
		return filepath.Join(v, "uam", configFileName)
	}
	if dir, err := os.UserConfigDir(); err == nil && dir != "" {
		return filepath.Join(dir, "uam", configFileName)
	}
	return filepath.Join(".uam", configFileName)
}

func DefaultConfig() Config {
	return Config{
		SchemaVersion: CurrentSchemaVersion,
		DefaultAgent:  DefaultAgentName,
		Profiles:      map[string]Profile{},
		Sessions:      map[string]SessionRecord{},
		UI:            UISettings{Sort: "state", PeekWidth: 60},
	}
}

// PutSession inserts or updates rec under key with a guard against the 8-char
// ShortID map key collapsing two distinct full IDs into one slot (F22). The
// short key carries only 32 bits of entropy, so two same-agent sessions can
// collide; without this guard the second write would silently clobber the
// first, orphaning a live session whose only handle is that record. It returns
// true on a successful write (no record, or the same full ID) and false (with a
// log) when an existing record under key carries a different non-empty full ID.
func (c *Config) PutSession(key string, rec SessionRecord) bool {
	if c.Sessions == nil {
		c.Sessions = map[string]SessionRecord{}
	}
	if existing, ok := c.Sessions[key]; ok && existing.ID != "" && rec.ID != "" && existing.ID != rec.ID {
		log.Warn("refusing short-key collision overwrite", "key", key, "existing_id", existing.ID, "incoming_id", rec.ID)
		return false
	}
	c.Sessions[key] = rec
	return true
}

func Key(agent, id string) string {
	return strings.ToLower(agent) + ":" + ShortID(id)
}

func ShortID(id string) string {
	id = strings.TrimSpace(id)
	if len(id) <= 8 {
		return id
	}
	return id[:8]
}

func (s *Store) Load() (Config, error) {
	unlock, err := s.lock()
	if err != nil {
		return Config{}, err
	}
	defer unlock()
	s.sweepTemp()
	return s.loadNoLock()
}

// sweepTemp removes, once per Store, the temp files that saves killed
// mid-write left beside the config file: only names saveNoLock's CreateTemp
// can have made. The caller holds the file lock, so no save is writing one.
func (s *Store) sweepTemp() {
	s.mu.Lock()
	done := s.swept
	s.swept = true
	s.mu.Unlock()
	if done {
		return
	}
	entries, _ := os.ReadDir(filepath.Dir(s.path))
	for _, e := range entries {
		suffix, ok := strings.CutPrefix(e.Name(), filepath.Base(s.path)+".tmp.")
		if ok && suffix != "" && strings.Trim(suffix, "0123456789") == "" && e.Type().IsRegular() {
			_ = os.Remove(filepath.Join(filepath.Dir(s.path), e.Name()))
		}
	}
}

func (s *Store) Save(cfg Config) error {
	if cfg.ReadOnly {
		return ErrReadOnly
	}
	unlock, err := s.lock()
	if err != nil {
		return err
	}
	defer unlock()
	return s.saveNoLock(normalize(cfg))
}

func (s *Store) Update(fn func(*Config) error) error {
	unlock, err := s.lock()
	if err != nil {
		return err
	}
	defer unlock()
	cfg, err := s.loadNoLock()
	if err != nil {
		return err
	}
	if cfg.ReadOnly {
		return ErrReadOnly
	}
	if err := fn(&cfg); err != nil {
		return err
	}
	return s.saveNoLock(normalize(cfg))
}

func (s *Store) loadNoLock() (Config, error) {
	data, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return DefaultConfig(), nil
	}
	if err != nil {
		return Config{}, err
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		// Quarantine the corrupt file; writes are then refused (ErrSetAside).
		// If the move-aside fails the original is still on disk, so returning
		// DefaultConfig here would let the next Save overwrite it with defaults
		// and lose the only copy. Propagate the error instead so the app refuses to clobber it
		// (F43). normalize guarantees a non-nil Sessions map on the success path.
		backup, mvErr := s.moveAside()
		if mvErr != nil {
			return Config{}, fmt.Errorf("quarantine corrupt config %s: %w", s.path, mvErr)
		}
		// The decode error can quote the file, so only the paths are logged.
		log.Error("config file could not be read; set it aside and refusing writes until a restart", "path", s.path, "backup", backup)
		s.mu.Lock()
		// The first backup holds the state the owner last had; keep naming it.
		if s.setAside == "" {
			s.setAside = backup
		}
		s.mu.Unlock()
		return normalize(DefaultConfig()), nil
	}
	// Untrusted on-disk records are validated and coerced on every load path,
	// including the read-only newer-schema one below.
	dropped := dropInvalidRecords(&cfg)
	// A newer-schema file is read-only: no save can remove its records.
	if cfg.SchemaVersion <= CurrentSchemaVersion {
		if err := s.keepDropped(data, dropped); err != nil {
			return Config{}, fmt.Errorf("keep dropped session records of %s: %w", s.path, err)
		}
	}
	dropInvalidProjects(&cfg)
	dropInvalidRoutines(&cfg)
	dropInvalidMessagePairs(&cfg)
	dropInvalidBranches(&cfg)
	cleanHiddenModels(&cfg.WebSettings)
	cleanSubagentModels(&cfg.WebSettings)
	cleanTitleModels(&cfg.WebSettings)
	plainKeys := s.openCustomKeys(&cfg.WebSettings)
	cleanCustomModels(&cfg.WebSettings)
	cleanTaskDefaults(&cfg.WebSettings)
	if l := cfg.WebSettings.UtilityDailyLimit; l != nil && *l < 0 {
		log.Warn("clearing invalid stored utility daily limit")
		cfg.WebSettings.UtilityDailyLimit = nil
	}
	if t := cfg.WebSettings.CompactionThreshold; t != nil && (*t < MinCompactionThreshold || *t > MaxCompactionThreshold) {
		log.Warn("clearing invalid stored compaction threshold")
		cfg.WebSettings.CompactionThreshold = nil
	}
	migrateProjectDefaults(&cfg)
	// A file written by a newer binary carries fields this version does not
	// model. Surface it read-only (preserving the unknown overflow) instead of
	// erroring or clobbering it on the next save (F33).
	if cfg.SchemaVersion > CurrentSchemaVersion {
		cfg.ReadOnly = true
		return normalize(cfg), nil
	}
	if cfg.SchemaVersion < CurrentSchemaVersion {
		backupMigration := s.copyBackup
		if s.migrationBackup != nil {
			backupMigration = s.migrationBackup
		}
		if err := backupMigration(); err != nil {
			return Config{}, err
		}
		// Reclassify Statusless v1 records BEFORE normalize backfills them to
		// Active: a dead-pane record was a user-stopped session and must not
		// auto-resume on attach (F07). normalize stays unchanged.
		reclassifyV1Closed(&cfg, s.sessionExists)
		cfg = migrate(cfg)
		writeMigration := s.saveNoLock
		if s.migrationWrite != nil {
			writeMigration = s.migrationWrite
		}
		if err := writeMigration(cfg); err != nil {
			return Config{}, err
		}
	} else if plainKeys {
		// Keys stored in clear before encryption are re-saved encrypted
		// once; a failure here only defers that to the next save.
		if err := s.saveNoLock(normalize(cfg)); err != nil {
			log.Warn("could not re-save custom model keys encrypted", "err", err)
		}
	}
	return normalize(cfg), nil
}

// reclassifyV1Closed runs on the RAW pre-normalize config during a v1->v2
// migration. For each Statusless record it asks the injected probe whether the
// session is still alive: a live one is a reboot survivor (left Statusless so
// normalize/migrate backfill it to Active), while a dead pane was a deliberately
// stopped session and is marked closed-by-user so it does not auto-resume. With
// no probe it is a no-op, preserving the legacy all-Active behavior.
func reclassifyV1Closed(cfg *Config, exists func(string) bool) {
	if exists == nil || cfg.SchemaVersion >= 2 {
		return
	}
	for k, rec := range cfg.Sessions {
		if rec.Status == "" && !exists(rec.SessionName) {
			rec.Status = StatusClosedByUser
			cfg.Sessions[k] = rec
		}
	}
}

// unsafeArgvChars are the shell metacharacters that must never appear in an ID
// or backend session name. The native backend execs argv directly (no shell)
// and session names are further allow-listed by session.ValidateName, but
// these fields are untrusted on disk, so classic shell metacharacters stay
// rejected as defense in depth. Whitespace and control runes are rejected
// separately. Note `:` is intentionally allowed: it is never a shell hazard,
// and real Key-derived values can carry it.
const unsafeArgvChars = "'\"`;&|$<>(){}[]*?!#\\~/ \t\n\r"

// prURLRE validates GitHub PR metadata retained in legacy session records.
// Anchoring rejects unrelated or malformed URLs.
var prURLRE = regexp.MustCompile(`^https://github\.com/[^/\s]+/[^/\s]+/pull/\d+$`)

// dropInvalidRecords removes any session record whose untrusted on-disk fields
// fail validation, logging each drop. It runs on load ONLY (not on the write
// path via normalize) so a single corrupt or hostile record cannot brick the
// whole store — the bad record is discarded and the rest survive. It returns
// the keys it dropped.
func dropInvalidRecords(cfg *Config) []string {
	var dropped []string
	for key, rec := range cfg.Sessions {
		if reason := validateRecord(rec); reason != "" {
			log.Warn("dropping invalid session record", "key", key, "reason", reason)
			delete(cfg.Sessions, key)
			dropped = append(dropped, key)
			continue
		}
		// The PR URL is display metadata, never argv-bound: a malformed one
		// costs the record its PR field, not the session its only durable handle.
		if rec.PR != nil && !prURLRE.MatchString(rec.PR.URL) {
			log.Warn("clearing invalid pr url on session record", "key", key)
			rec.PR = nil
			cfg.Sessions[key] = rec
		}
		// The web references are lookups, never argv; a bad one costs the
		// record that reference (the web service reassigns a Project), not
		// the record itself.
		if web := rec.Web; web != nil && (isUnsafeArgv(web.ProjectID) || hasControlChar(web.Model) || len(web.Model) > maxWebModelBytes || hasControlChar(web.Effort) || len(web.Effort) > maxWebModelBytes || (web.ContextSize != "" && web.ContextSize != "default" && web.ContextSize != "long_context")) {
			log.Warn("clearing invalid web selection on session record", "key", key)
			clean := *web
			if isUnsafeArgv(clean.ProjectID) {
				clean.ProjectID = ""
			}
			if hasControlChar(clean.Model) || len(clean.Model) > maxWebModelBytes {
				clean.Model = ""
			}
			if hasControlChar(clean.Effort) || len(clean.Effort) > maxWebModelBytes {
				clean.Effort = ""
			}
			if clean.ContextSize != "default" && clean.ContextSize != "long_context" {
				clean.ContextSize = ""
			}
			rec.Web = &clean
			cfg.Sessions[key] = rec
		}
	}
	return dropped
}

// keepDropped writes the records a load dropped, as they are in data, to a
// file beside the config before a save can remove them from it. The name
// carries a hash of the records, so loading the same file again, from any
// process, keeps one copy. A failure is returned: the config file is then the
// only copy and must not be saved over.
func (s *Store) keepDropped(data []byte, keys []string) error {
	if len(keys) == 0 {
		return nil
	}
	var raw struct {
		Sessions map[string]json.RawMessage `json:"sessions"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	records := make(map[string]json.RawMessage, len(keys))
	for _, key := range keys {
		records[key] = raw.Sessions[key]
	}
	out, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		return err
	}
	sum := sha256.Sum256(out)
	kept := fmt.Sprintf("%s.dropped.%x", s.path, sum[:8])
	if _, err := os.Stat(kept); err == nil {
		return nil
	}
	// Written under saveNoLock's temp name, so sweepTemp removes a killed write.
	f, err := os.CreateTemp(filepath.Dir(s.path), filepath.Base(s.path)+".tmp.*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	_, err = f.Write(out)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(tmp, kept)
	}
	if err != nil {
		_ = os.Remove(tmp)
		return err
	}
	// The records are untrusted and can hold prompts, so only the path is logged.
	log.Warn("kept the dropped session records in a file beside the config", "path", kept, "records", len(keys))
	return syncDir(filepath.Dir(s.path))
}

// dropInvalidProjects removes web projects whose ID or directory fails the
// same checks as session records, so a bad entry cannot reach a provider as a
// working directory.
func dropInvalidProjects(cfg *Config) {
	for key, p := range cfg.WebProjects {
		reason := ""
		switch {
		case p.ID == "" || p.ID != key || isUnsafeArgv(p.ID):
			reason = "invalid id"
		case p.Dir == "" || !filepath.IsAbs(p.Dir):
			reason = "non-absolute dir"
		case hasControlChar(p.Dir):
			reason = "control char in dir"
		}
		if reason != "" {
			log.Warn("dropping invalid web project", "key", key, "reason", reason)
			delete(cfg.WebProjects, key)
			continue
		}
	}
}

// validTaskDefaults returns d with an empty context size made "default", and
// whether it is usable: a provider, no control characters or oversized
// values, a known context size and a safe, yolo or assisted mode. Defaults are
// lookups, never argv.
func validTaskDefaults(d WebTaskDefaults) (WebTaskDefaults, bool) {
	if d.ContextSize == "" {
		d.ContextSize = "default"
	}
	if d.Provider == "" || hasControlChar(d.Provider) || len(d.Provider) > maxWebModelBytes || hasControlChar(d.Model) || len(d.Model) > maxWebModelBytes || hasControlChar(d.Effort) || len(d.Effort) > maxWebModelBytes || (d.ContextSize != "default" && d.ContextSize != "long_context") || (Mode(d.Mode) != ModeSafe && Mode(d.Mode) != ModeYolo && Mode(d.Mode) != ModeAssisted) {
		return WebTaskDefaults{}, false
	}
	return d, true
}

// cleanTaskDefaults clears loaded task defaults that validTaskDefaults
// refuses; unset stays unset.
func cleanTaskDefaults(w *WebSettings) {
	if w.TaskDefaults == (WebTaskDefaults{}) {
		return
	}
	d, ok := validTaskDefaults(w.TaskDefaults)
	if !ok {
		log.Warn("clearing invalid stored task defaults")
	}
	w.TaskDefaults = d
}

// migrateProjectDefaults moves the per-Project Task defaults of older
// versions into the one setting: when it is unset, the valid defaults of the
// most recently created Project that has any become it. Every Project's
// legacy defaults are cleared, so the next save drops them.
func migrateProjectDefaults(cfg *Config) {
	var adopted WebTaskDefaults
	var adoptedAt time.Time
	for key, p := range cfg.WebProjects {
		if p.LegacyDefaults == (WebTaskDefaults{}) {
			continue
		}
		if d, ok := validTaskDefaults(p.LegacyDefaults); ok && (adopted == (WebTaskDefaults{}) || p.CreatedAt.After(adoptedAt)) {
			adopted, adoptedAt = d, p.CreatedAt
		}
		p.LegacyDefaults = WebTaskDefaults{}
		cfg.WebProjects[key] = p
	}
	if cfg.WebSettings.TaskDefaults == (WebTaskDefaults{}) && adopted != (WebTaskDefaults{}) {
		log.Info("adopting a project's task defaults as the setting", "provider", adopted.Provider, "model", adopted.Model)
		cfg.WebSettings.TaskDefaults = adopted
	}
}

// validateRecord returns a non-empty reason if the record must be dropped, or
// "" if it is safe to keep. It rejects only the values that carry real risk —
// shell metacharacters or control runes in the argv-bound ID/SessionName
// fields, and a non-absolute or control-char Workdir. Empty optional fields
// are allowed.
//
// The on-disk JSON key for SessionName remains "tmux_session" for backward
// compatibility, which is why the drop reasons below keep that spelling.
func validateRecord(rec SessionRecord) string {
	if isUnsafeArgv(rec.ID) {
		return "unsafe id"
	}
	if isUnsafeArgv(rec.SessionName) {
		return "unsafe tmux_session"
	}
	if rec.Workdir != "" {
		if !filepath.IsAbs(rec.Workdir) {
			return "non-absolute workdir"
		}
		if hasControlChar(rec.Workdir) {
			return "control char in workdir"
		}
	}
	if rec.CommandAlias != "" && !isSafeCommandAlias(rec.CommandAlias) {
		return "unsafe command_alias"
	}
	// The provider session id is passed as a resume argv value; constrain it
	// so a hand-edited record cannot smuggle a flag or shell hazard into the
	// agent's command line.
	if rec.ProviderSessionID != "" && !ValidProviderSessionID(rec.ProviderSessionID) {
		return "unsafe provider_session_id"
	}
	return ""
}

// providerSessionIDRE constrains persisted provider session ids to the id
// alphabets current and historical providers use — UUIDs and prefixed
// "ses_..." ids — with no shell metacharacters and no leading dash (a value
// starting with '-' could be parsed as a flag by the agent CLI).
var providerSessionIDRE = regexp.MustCompile(`^[0-9A-Za-z_][0-9A-Za-z_-]{0,63}$`)

// ValidProviderSessionID is the schema-v3 provider identity grammar. Runtime
// discovery must use this same boundary so it cannot persist a value that a
// later load would reject by dropping the containing session record.
func ValidProviderSessionID(id string) bool { return providerSessionIDRE.MatchString(id) }

func isSafeCommandAlias(alias string) bool {
	if alias == "" || strings.HasPrefix(alias, "-") {
		return false
	}
	for _, r := range alias {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '-' || r == '.' {
			continue
		}
		return false
	}
	return true
}

// isUnsafeArgv reports whether s contains a shell metacharacter or a control
// rune that has no place in a persisted ID or session name.
func isUnsafeArgv(s string) bool {
	if strings.ContainsAny(s, unsafeArgvChars) {
		return true
	}
	return hasControlChar(s)
}

func hasControlChar(s string) bool {
	for _, r := range s {
		if unicode.IsControl(r) {
			return true
		}
	}
	return false
}

func normalize(cfg Config) Config {
	if cfg.SchemaVersion == 0 {
		cfg.SchemaVersion = CurrentSchemaVersion
	}
	// OpenCode is retired. Keep its saved records, but never select it for a
	// new session when loading an older configuration.
	if cfg.DefaultAgent == "" || cfg.DefaultAgent == "opencode" {
		cfg.DefaultAgent = DefaultAgentName
	}
	if cfg.Sessions == nil {
		cfg.Sessions = map[string]SessionRecord{}
	}
	if cfg.Profiles == nil {
		cfg.Profiles = map[string]Profile{}
	}
	if _, ok := knownSorts[cfg.UI.Sort]; !ok {
		cfg.UI.Sort = defaultSort
	}
	cfg.UI.PeekWidth = clampPeekWidth(cfg.UI.PeekWidth)
	for k, rec := range cfg.Sessions {
		if coerceRecord(&rec) {
			cfg.Sessions[k] = rec
		}
	}
	normalizeProfileReferences(&cfg)
	return cfg
}

func normalizeProfileReferences(cfg *Config) {
	if cfg.DefaultProfile != "" {
		profile, exists := cfg.Profiles[cfg.DefaultProfile]
		if !exists || !validProfile(profile) {
			log.ProfileFallback("default", cfg.DefaultProfile)
			cfg.DefaultProfile = ""
		}
	}
	for key, record := range cfg.Sessions {
		if record.Profile == "" {
			continue
		}
		profile, exists := cfg.Profiles[record.Profile]
		if exists && validProfile(profile) {
			continue
		}
		log.ProfileFallback("session", record.Profile)
		record.Profile = ""
		cfg.Sessions[key] = record
	}
}

func validProfile(profile Profile) bool {
	return ValidateProfile(profile) == nil
}

// clampPeekWidth coerces an out-of-range peek width back into bounds. A
// non-positive value (unset or corrupt) falls back to the default; otherwise it
// is clamped into [minPeekWidth, maxPeekWidth].
func clampPeekWidth(w int) int {
	switch {
	case w <= 0:
		return defaultPeekWidth
	case w < minPeekWidth:
		return minPeekWidth
	case w > maxPeekWidth:
		return maxPeekWidth
	default:
		return w
	}
}

// coerceRecord normalizes a record's enum fields to valid values, reporting
// whether it changed anything. An empty or unknown Status becomes Active and an
// empty or unknown Mode fails closed to safe (logged) — unknown values are
// NEVER coerced to ClosedByUser or dropped, so a hostile/corrupt status can
// never silently retire a session.
func coerceRecord(rec *SessionRecord) bool {
	changed := false
	if rec.Status != StatusActive && rec.Status != StatusClosedByUser {
		rec.Status = StatusActive
		changed = true
	}
	if rec.Mode != ModeYolo && rec.Mode != ModeSafe && rec.Mode != ModeAssisted {
		log.Warn("coercing unknown session mode to safe", "id", rec.ID, "mode", string(rec.Mode))
		rec.Mode = ModeSafe
		changed = true
	}
	return changed
}

func migrate(cfg Config) Config {
	// v1 → v2 backfills Status. Pre-v2 records had no notion of user-closed,
	// so every existing row defaults to Active. Soft-closed records from
	// the legacy `uam stop` path are indistinguishable here and will surface
	// as Active until the user attaches or deletes them.
	if cfg.SchemaVersion < 2 {
		for k, rec := range cfg.Sessions {
			if rec.Status == "" {
				rec.Status = StatusActive
				cfg.Sessions[k] = rec
			}
		}
	}
	if cfg.SchemaVersion < 4 {
		cfg.DefaultProfile = ""
		for key, record := range cfg.Sessions {
			record.Profile = ""
			record.ProfileOverrides = nil
			cfg.Sessions[key] = record
		}
	}
	cfg.SchemaVersion = CurrentSchemaVersion
	return normalize(cfg)
}

func (s *Store) saveNoLock(cfg Config) error {
	if err := s.SetAside(); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	// Saved custom model keys never reach the file in clear.
	sealed, err := s.sealCustomKeys(cfg.WebSettings.CustomModels)
	if err != nil {
		return err
	}
	cfg.WebSettings.CustomModels = sealed
	// CreateTemp picks a randomly-suffixed name with O_EXCL in the SAME
	// directory as the target (filepath.Dir) — same dir is required because a
	// cross-device rename fails with EXDEV. The random suffix means a stale
	// orphan from a previously-killed run is never silently reused (F45).
	f, err := os.CreateTemp(filepath.Dir(s.path), filepath.Base(s.path)+".tmp.*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	enc := json.NewEncoder(f)
	enc.SetIndent("", "  ")
	if err := enc.Encode(cfg); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, s.path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return syncDir(filepath.Dir(s.path))
}

func syncDir(dir string) error {
	// dir is the containing directory of Store.path; opening that configured
	// path is the intended durability operation, not user-controlled inclusion.
	f, err := os.Open(dir) // #nosec G304 -- Store intentionally fsyncs its configured parent directory.
	if err != nil {
		return fmt.Errorf("open store directory for sync: %w", err)
	}
	defer func() { _ = f.Close() }()
	if err := f.Sync(); err != nil && !errors.Is(err, syscall.EINVAL) && !errors.Is(err, syscall.ENOTSUP) {
		return fmt.Errorf("sync store directory: %w", err)
	}
	return nil
}

func (s *Store) lock() (func(), error) {
	lockPath := s.path + ".lock"
	if err := os.MkdirAll(filepath.Dir(lockPath), 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0o600) // #nosec G304 -- UAM intentionally writes its own config lock file path.
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		_ = f.Close()
		return nil, err
	}
	return func() { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN); _ = f.Close() }, nil
}

// SetAside reports, once a load set the file aside, the ErrSetAside every
// write returns, naming the backup and how to recover; nil otherwise.
func (s *Store) SetAside() error {
	s.mu.Lock()
	backup := s.setAside
	s.mu.Unlock()
	if backup == "" {
		return nil
	}
	return fmt.Errorf("%w. The old file is kept as %s: to get it back, move it to %s and restart uam; to start empty, restart uam", ErrSetAside, backup, s.path)
}

func (s *Store) backupPath() string { return fmt.Sprintf("%s.bak.%d", s.path, time.Now().UnixNano()) }

func (s *Store) copyBackup() error {
	in, err := os.Open(s.path)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(s.backupPath(), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600) // #nosec G304 -- UAM intentionally writes migration backups next to its config.
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return syncDir(filepath.Dir(s.path))
}

func (s *Store) moveAside() (string, error) {
	backup := s.backupPath()
	return backup, os.Rename(s.path, backup)
}

// MarkSessionClosed flags the record whose backend session name matches as
// user-closed and records the agent's exit code. It is what a session host
// calls when its agent exits — the native replacement for the tmux
// session-closed hook driving `uam notify-closed`. Idempotent and a no-op
// when no record matches (e.g. uam already deleted it via `uam rm`).
func (s *Store) MarkSessionClosed(sessionName string, exitCode int) error {
	_, err := s.TryMarkSessionClosed(sessionName, exitCode)
	return err
}

// TryMarkSessionClosed is the compatibility entry point for older callers. It
// records an explicit UAM stop and returns whether a durable record matched.
func (s *Store) TryMarkSessionClosed(sessionName string, exitCode int) (bool, error) {
	return s.TryRecordSessionExit(SessionExit{SessionName: sessionName, ExitCode: exitCode, UAMInitiated: true})
}

// TryRecordSessionExit records the provider's latest exit while preserving
// resumability for natural exits. Only an explicit UAM stop/restart retires
// the record into the closed-by-user group.
func (s *Store) TryRecordSessionExit(exit SessionExit) (bool, error) {
	if exit.SessionName == "" {
		return false, nil
	}
	matched := false
	err := s.Update(func(cfg *Config) error {
		for key, rec := range cfg.Sessions {
			if rec.SessionName != exit.SessionName {
				continue
			}
			if exit.UAMInitiated {
				rec.Status = StatusClosedByUser
			} else {
				rec.Status = StatusActive
			}
			code := exit.ExitCode
			rec.LastExitCode = &code
			if exit.ProviderSessionID != "" {
				rec.ProviderSessionID = exit.ProviderSessionID
			}
			cfg.Sessions[key] = rec
			matched = true
			return nil
		}
		return nil
	})
	return matched, err
}

// PruneOld drops long-stale terminal records whose session is gone. Records
// owned by another surface are never pruned here: their liveness is not a
// terminal session host, so the probe cannot speak for them.
func PruneOld(cfg *Config, maxAge time.Duration, exists func(string) bool) {
	cutoff := time.Now().Add(-maxAge)
	for key, rec := range cfg.Sessions {
		// Retired-provider records are kept for manual export; their absence
		// from the active registry is not evidence that their data is stale.
		if rec.Surface != "" || rec.Agent == "opencode" {
			continue
		}
		if rec.LastSeenAt.Before(cutoff) && !exists(rec.SessionName) {
			delete(cfg.Sessions, key)
		}
	}
}
