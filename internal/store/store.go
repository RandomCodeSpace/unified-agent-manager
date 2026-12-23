package store

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const CurrentSchemaVersion = 4

const configFileName = "sessions.json"

// DefaultAgentName is the fallback agent when an older config has none or
// names a retired agent.
const DefaultAgentName = "copilot"

type Mode string

const (
	ModeYolo Mode = "yolo"
	ModeSafe Mode = "safe"
	// ModeAssisted is a web Task's opt-in provider review of permission
	// requests; Task defaults and routines never use it.
	ModeAssisted Mode = "assisted"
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
	SchemaVersion int                      `json:"schema_version"`
	DefaultAgent  string                   `json:"default_agent"`
	Sessions      map[string]SessionRecord `json:"sessions"`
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
	// WebMessagePairs holds the pairs of Threads whose messages the owner of
	// an earlier uam declined, keyed by pair ID (message_pairs.go).
	WebMessagePairs map[string]WebMessagePair `json:"web_message_pairs,omitempty"`
	// WebBranches lists, by repository (the absolute path of its common git
	// directory), the branches uam made for Threads and has not deleted,
	// whatever their prefix. Only the service sets it.
	WebBranches map[string][]string `json:"web_branches,omitempty"`
	// WebRemoteBranches are the branches uam made and deleted whose copy on
	// origin is still to go. Only the service sets it.
	WebRemoteBranches []WebRemoteBranch `json:"web_remote_branches,omitempty"`

	// unknown captures any top-level JSON fields written by a newer binary so
	// they round-trip untouched instead of being silently dropped (F33). It is
	// never persisted directly — MarshalJSON merges it back into the object.
	unknown map[string]json.RawMessage
	// unreadable holds the entries of the lists above that this version
	// cannot use (unreadable.go). MarshalJSON writes them back.
	unreadable []unreadable
	// ReadOnly is set when the on-disk file declares a SchemaVersion newer than
	// this binary understands. The app must not write such a config (doing so
	// would drop fields it does not model), so Update refuses it (F33). It is
	// in-memory only and never serialized.
	ReadOnly bool `json:"-"`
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

// ErrReadOnly is returned by Update when asked to write a config loaded from a
// newer on-disk schema. Refusing the write prevents an older binary from
// clobbering fields it does not understand (F33).
var ErrReadOnly = errors.New("store: config loaded from a newer schema is read-only")

// ErrSetAside is returned by every write once this Store set the file aside:
// saving onto fresh defaults would leave the backup as the only copy of the
// owner's state and start a new one nobody chose. A new Store on the same
// path (a restart) finds no file and starts empty and writable.
var ErrSetAside = errors.New("the saved state could not be read and was set aside; nothing is saved until uam restarts")

// configAlias is Config without its JSON methods, so they can use the
// standard encoding without recursing.
type configAlias Config

// runtimeKeys are keys of a live connection, which older versions wrote and
// which must never enter the persistent unknown overflow.
var runtimeKeys = []string{"client_id", "controller_id", "requested_role", "assigned_role", "terminal_width", "terminal_height", "capabilities", "negotiated_protocol_version"}

var knownConfigFields = knownKeys[Config](slices.Concat(runtimeKeys, []string{
	"client_ids", "client_role", "controller", "controller_client_id", "controller_role", "role",
	"terminal_columns", "terminal_rows", "terminal_dimensions", "terminal_size",
	"capability", "capability_response", "capability_responses", "protocol_version",
})...)

func (c Config) MarshalJSON() ([]byte, error) {
	base, err := marshalUnknownJSON(configAlias(c), c.unknown, knownConfigFields)
	if err != nil {
		return nil, err
	}
	return putUnreadableBack(base, c.unreadable)
}

func (c *Config) UnmarshalJSON(data []byte) error {
	readOnly := c.ReadOnly // in memory only: a decode never sets or clears it
	err := decodeKnown(data, (*configAlias)(c), &c.unknown, knownConfigFields)
	c.ReadOnly, c.unreadable = readOnly, nil
	return err
}

// knownKeys returns the JSON keys T models, read from its struct tags, and
// the retired ones: keys no version models any more, which are known so that
// they are not kept as a newer version's fields and drop on the next save.
func knownKeys[T any](retired ...string) map[string]struct{} {
	keys := map[string]struct{}{}
	for _, key := range retired {
		keys[key] = struct{}{}
	}
	for _, field := range reflect.VisibleFields(reflect.TypeFor[T]()) {
		if field.Anonymous {
			continue // its own fields follow
		}
		name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
		if name == "" && field.IsExported() {
			name = field.Name
		}
		if name != "" && name != "-" {
			keys[name] = struct{}{}
		}
	}
	return keys
}

// decodeKnown decodes data into dst through A, dst's type without its JSON
// methods, replacing every field as a decode into a new value does, and sets
// unknown to the fields A does not model. The second decode that collects
// those runs only when data has a key outside known.
func decodeKnown[A any](data []byte, dst *A, unknown *map[string]json.RawMessage, known map[string]struct{}) error {
	var alias A
	if err := json.Unmarshal(data, &alias); err != nil {
		return err
	}
	var extra map[string]json.RawMessage
	if !onlyKnownKeys(data, known) {
		var err error
		if extra, err = decodeUnknownJSON(data, known); err != nil {
			return err
		}
	}
	*dst, *unknown = alias, extra
	return nil
}

// onlyKnownKeys reports whether every top-level key of data, a valid JSON
// value, is in known as it is written; a key written with an escape is not.
func onlyKnownKeys(data []byte, known map[string]struct{}) bool {
	depth := 0
	for i := 0; i < len(data); i++ {
		switch data[i] {
		case '{', '[':
			depth++
		case '}', ']':
			depth--
		case '"':
			start := i + 1
			for i++; data[i] != '"'; i++ {
				if data[i] == '\\' {
					i++
				}
			}
			if depth != 1 {
				continue
			}
			// Only a key is followed by a colon.
			if rest := bytes.TrimLeft(data[i+1:], " \t\r\n"); len(rest) > 0 && rest[0] == ':' {
				if _, ok := known[string(data[start:i])]; !ok {
					return false
				}
			}
		}
	}
	return true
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
	LastExitCode *int `json:"last_exit_code,omitempty"`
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
	ID string `json:"id"`
	// Origin is where the turn came from, for a continuation after a
	// restart: "owner" (the owner's message), "spec" (a spec step uam
	// sent), "ship" (a message of the Thread's Ship), or "" for anything else.
	Origin     string    `json:"origin,omitempty"`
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
	// CI is set when uam started the turn to send a failed pipeline back.
	CI *TurnCI `json:"ci,omitempty"`
	// UAMPrompt is set when uam sent the turn's prompt on its own: after a
	// restart (resume_answer, resume_permission or resume), at the budget
	// (wrap) or for the owner's Ship (ship). The page shows that prompt as uam's caption, not the owner's.
	UAMPrompt string `json:"uam_prompt,omitempty"`
	// SpecAuto is set when uam sent a guided spec step by itself.
	SpecAuto *TurnSpecAuto `json:"spec_auto,omitempty"`
	// BudgetWrapAt is the share of the Thread's budget used, in percent,
	// when uam told the agent in this turn to wrap up; zero when it did not.
	BudgetWrapAt int `json:"budget_wrap_at,omitempty"`
}

// TurnSpecAuto is a spec step uam started by itself when the step After
// ended: in Mode "yolo" (Allow all) at once, in "assisted" because the
// Decision model found nothing left for the owner, which Reason says, or to
// have the agent ask about open tasks (Ask).
type TurnSpecAuto struct {
	After  string `json:"after"`
	Mode   string `json:"mode"`
	Reason string `json:"reason,omitempty"`
	// Ask marks uam's turn that has the agent ask the owner about the
	// tasks an Implement (Apply) run left open.
	Ask bool `json:"ask,omitempty"`
}

// TurnCI names the failed pipeline a uam turn sent back to its Thread. A
// review round sets Ref (the pull or merge request, "pull request #12") and
// Comments, the review comments it sent, instead of Pipeline, Jobs and the
// rounds. A Ship's round sets Ref, the rounds and Why, what keeps the
// request from merging ("conflicts with main").
type TurnCI struct {
	Pipeline string   `json:"pipeline,omitempty"` // "#4182", the host's own number
	URL      string   `json:"url,omitempty"`
	Branch   string   `json:"branch"`
	Jobs     []string `json:"jobs,omitempty"`
	Round    int      `json:"round,omitempty"`
	Of       int      `json:"of,omitempty"`
	Ref      string   `json:"ref,omitempty"`
	Comments int      `json:"comments,omitempty"`
	Why      string   `json:"why,omitempty"`
}

// WebReviewLoop is what the review loop remembers of a Thread: the review
// comments it sent back (the newest MaxReviewSeen), and the head commit it
// last tried to merge, so neither happens twice.
type WebReviewLoop struct {
	Seen       []string `json:"seen,omitempty"`
	MergeTried string   `json:"merge_tried,omitempty"`
}

// MaxReviewSeen bounds the review comments a Thread remembers.
const MaxReviewSeen = 500

// WebCILoop is what the failed-pipeline loop remembers of a Thread: the
// rounds it sent since the owner's last message, and the failed pipelines it
// sent back, so a restart never sends one again.
type WebCILoop struct {
	Rounds int      `json:"rounds,omitempty"`
	Sent   []string `json:"sent,omitempty"`
}

// WebShip is a Thread's Ship (internal/web/ship.go): the owner's one click to
// take its branch to a merged pull or merge request, and how far it is.
type WebShip struct {
	StartedAt time.Time `json:"started_at"`
	// Merge is false when the owner chose to have the request opened only.
	Merge bool `json:"merge,omitempty"`
	// Branch is shipped into Base of Repo, origin's repository as gh or glab is
	// given it; all are fixed by the click.
	Branch string `json:"branch"`
	Base   string `json:"base"`
	Repo   string `json:"repo,omitempty"`
	// Prompt is the request ID of the message that asked the agent to open
	// the request; empty when one was open already.
	Prompt string `json:"prompt,omitempty"`
	State  string `json:"state"`
	// Reason says what a waiting Ship or one that needs the owner waits for,
	// and StateAt is since when.
	Reason  string    `json:"reason,omitempty"`
	StateAt time.Time `json:"state_at,omitzero"`
	// Number, Ref ("merge request !5") and URL name the request once read.
	Number string `json:"number,omitempty"`
	Ref    string `json:"ref,omitempty"`
	URL    string `json:"url,omitempty"`
	// Head is the request's head commit as last read, HeadAt when it was
	// first read, and MergeTries how often uam tried to merge it, the last
	// time at MergeAt.
	Head       string    `json:"head,omitempty"`
	HeadAt     time.Time `json:"head_at,omitzero"`
	MergeTries int       `json:"merge_tries,omitempty"`
	MergeAt    time.Time `json:"merge_at,omitzero"`
	// UpdateOf is the head uam last asked the host to bring up to date with
	// Base, at UpdatedAt; Updated are the ones it did (the newest
	// MaxShipUpdated), and Updates how often uam asked since the owner's click.
	UpdateOf  string    `json:"update_of,omitempty"`
	UpdatedAt time.Time `json:"updated_at,omitzero"`
	Updated   []string  `json:"updated,omitempty"`
	Updates   int       `json:"updates,omitempty"`
	// TheirHead is the request's head while it has Theirs commits that are not
	// the Thread's, which the owner was told; Accepted is the one a new click
	// took.
	TheirHead string `json:"their_head,omitempty"`
	Theirs    int    `json:"theirs,omitempty"`
	Accepted  string `json:"accepted,omitempty"`
	// Reviews counts the reviews by a second model this Ship started.
	// FaultyHead is the commit whose faults the owner was told, and
	// AcceptedReview the one whose faults the click took.
	Reviews        int    `json:"reviews,omitempty"`
	FaultyHead     string `json:"faulty_head,omitempty"`
	AcceptedReview string `json:"accepted_review,omitempty"`
	// Files are the changed files the agent was asked about once.
	Files []string `json:"files,omitempty"`
}

// WebShipReview is the last review of a Thread's request by a second model
// (internal/web/ship_review.go). It counts for the commit Head on its way into
// Base only, and outlives the Ship, so that a new click does not have the same
// commit read again.
type WebShipReview struct {
	Head string `json:"head"`
	Base string `json:"base"`
	// State is clean or faults, or says why there is no verdict: unseen, off,
	// limit, paused, time or failed.
	State string `json:"state"`
	// Faults are what it found, one line each; without a verdict, what the one
	// before found. Sent is set once the agent was told of them: they are read
	// again after its turn.
	Faults []string `json:"faults,omitempty"`
	Sent   bool     `json:"sent,omitempty"`
	// Left names the changed files it did not see, as a message does.
	Left []string `json:"left,omitempty"`
}

// MaxShipUpdated bounds the updated heads a Ship remembers.
const MaxShipUpdated = 50

// TurnWoke names a started Thread whose end note a uam wake turn delivered.
type TurnWoke struct {
	Thread string `json:"thread"` // "" for a note written by an older uam
	Name   string `json:"name,omitempty"`
	End    string `json:"end"` // finished | settled | archived | not created (Thread is "") | no answer
	// Why is why a message to the Thread got no answer.
	Why string `json:"why,omitempty"`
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
	Used           int64     `json:"used"`
	Limit          int64     `json:"limit"`
	Prompt         int64     `json:"prompt,omitempty"`
	Cached         int64     `json:"cached,omitempty"`
	CacheExpiresAt time.Time `json:"cache_expires_at,omitzero"`
}

type WebChildNote struct {
	Key  string `json:"key,omitempty"`
	Text string `json:"text"`
	Wake bool   `json:"wake,omitempty"`
	// Thread is the started Thread the note is about, and End how it ended
	// when the note is an end note; older notes have neither.
	Thread string `json:"thread,omitempty"`
	End    string `json:"end,omitempty"`
	// Name and Why are set in the note that a message to Thread got no
	// answer: the Thread's name and the reason.
	Name string `json:"name,omitempty"`
	Why  string `json:"why,omitempty"`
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
	// Report is the hand-off report uam made of the Thread's work after an
	// end (kind report, handoff.go).
	Report *WebHandoffReport `json:"report,omitempty"`
}

// WebHandoffReport is what uam checked of a started Thread's work when its
// turn ended: its failed and unverified checks only (it never lists passes),
// the commits its branch is ahead of its creator's, and a read-only merge
// check.
type WebHandoffReport struct {
	Failed     int               `json:"failed,omitempty"`
	Unverified int               `json:"unverified,omitempty"`
	Checks     []WebHandoffCheck `json:"checks,omitempty"` // failed first, at most a few
	Ahead      *int              `json:"ahead,omitempty"`  // commits Branch is ahead of Base, when known
	Branch     string            `json:"branch,omitempty"`
	Base       string            `json:"base,omitempty"`
	Merge      string            `json:"merge,omitempty"` // clean | merged | conflicts | unavailable; "" when there is no branch to merge
	Conflicts  []string          `json:"conflicts,omitempty"`
}

// WebHandoffCheck is one failed or unverified check of a hand-off report.
type WebHandoffCheck struct {
	Command string `json:"command"`
	Failed  bool   `json:"failed,omitempty"`
	Detail  string `json:"detail,omitempty"` // "exit 1, 3 passed, 1 failed" or why it is unverified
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
	RequestStatus string `json:"request_status,omitempty"`
	// RequestError is why that submission was not accepted.
	RequestError       string          `json:"request_error,omitempty"`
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
	// Directories are additional folders explicitly trusted by the owner.
	Directories []string `json:"directories,omitempty"`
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
	// CreateRequest is the client-generated ID of the request that created
	// the Task, so a repeat of it after a restart makes no second one.
	CreateRequest string `json:"create_request,omitempty"`
	// SpawnedBy is the ID of the Task whose uam_create_task call created
	// this one; empty for a Task the owner created or imported.
	SpawnedBy string `json:"spawned_by,omitempty"`
	// AutoInvestigation marks a Thread started by the GitLab monitor without the owner.
	AutoInvestigation bool `json:"auto_investigation,omitempty"`
	// ModeInherited is set while such a Task still has the yolo mode it
	// took from its creator; the owner setting its mode clears it.
	ModeInherited bool `json:"mode_inherited,omitempty"`
	// ExecutionMode is the execution mode ("interactive", "autopilot") the
	// Thread's conversation last reported, shown while none is open.
	ExecutionMode string `json:"execution_mode,omitempty"`
	// LeaveAutopilot is set when the owner reopens or unarchives the
	// Thread: its next conversation open starts interactive, whatever mode
	// the provider kept.
	LeaveAutopilot bool `json:"leave_autopilot,omitempty"`
	// WakeCreator is set when that call asked uam to start a turn in its
	// creator, when the creator is not running, to deliver this Task's end
	// notes.
	WakeCreator  bool             `json:"wake_creator,omitempty"`
	SteeredPeers []SteeredPeer    `json:"steered_peers,omitempty"`
	ChildNotes   []WebChildNote   `json:"child_notes,omitempty"`
	ChildThreads []WebChildThread `json:"child_threads,omitempty"`
	CILoop       *WebCILoop       `json:"ci_loop,omitempty"`
	// GateRounds counts the failed checks sent back since the owner's last
	// message, and Retries the continuations of a failed turn sent in a row, so
	// a restart starts neither again.
	GateRounds int            `json:"gate_rounds,omitempty"`
	Retries    int            `json:"retries,omitempty"`
	Review     *WebReviewLoop `json:"review,omitempty"`
	Ship       *WebShip       `json:"ship,omitempty"`
	ShipReview *WebShipReview `json:"ship_review,omitempty"`
	// RoutineID is the routine whose run created this Task; empty
	// otherwise.
	RoutineID string `json:"routine_id,omitempty"`
	// Pinned keeps an active Task at the top of the sidebar; leaving the
	// active stage clears it.
	Pinned bool `json:"pinned,omitempty"`
	// NoSettleSuggestion keeps the settle check, and so the suggestion to
	// settle, off this Task.
	NoSettleSuggestion bool `json:"no_settle_suggestion,omitempty"`
	// RerunOf is the ID of the Task whose last message this one runs again
	// (Run again, Try with another model); empty otherwise.
	RerunOf string `json:"rerun_of,omitempty"`
	// Issue is the open issue the owner started this Task from
	// (open_issues.go); zero otherwise.
	Issue WebSpecIssue `json:"issue,omitzero"`
	// Fork records a native prefix branch separately from a last-message rerun.
	Fork *ForkLineage `json:"fork,omitempty"`
	// Rewind is the latest native history rewind receipt.
	Rewind *WebRewind `json:"rewind,omitempty"`
	// Outcome is the one-line summary of the last completed turn.
	Outcome string `json:"outcome,omitempty"`
	// Suggestions are the replies suggested after the last completed turn.
	Suggestions *WebSuggestions `json:"suggestions,omitempty"`
	// SettleVerdict is the decision model's verdict on the last completed
	// turn, behind the "can be settled" suggestion.
	SettleVerdict *WebSettleVerdict `json:"settle_verdict,omitempty"`
	// SubagentLabels are the names an earlier uam gave the Thread's
	// subagents, by agent ID; new ones are named from their description.
	SubagentLabels map[string]string `json:"subagent_labels,omitempty"`
	// UnseenEnd marks a Task whose turn ended while no visible page showed
	// it, and that none has shown since: its unread mark in every browser.
	// Older versions set it for a failed or interrupted turn alone, so a
	// Task that finished under one counts as read.
	UnseenEnd bool `json:"unseen_end,omitempty"`
	// InterruptedAt is when uam's own stop interrupted the Thread's turn,
	// while it stays interrupted; zero otherwise, also after a crash.
	InterruptedAt time.Time `json:"interrupted_at,omitzero"`
	// ResumeTurn holds the previous running state for the next startup only.
	ResumeTurn string `json:"resume_turn,omitempty"`
	// RunningWork is what the Thread's conversation runs besides its turn;
	// once uam stopped, what that stop ended, for the next startup only.
	RunningWork *WebWork `json:"running_work,omitempty"`
	// Reasked marks a Thread a startup already asked to ask its unanswered
	// question again, until another prompt or the owner's answer.
	Reasked bool `json:"reasked,omitempty"`
	// PeerLed marks a Thread whose last turn another Thread started or
	// joined, until the owner's next one.
	PeerLed bool `json:"peer_led,omitempty"`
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
	// Retry is the continuation of the failed turn that waits; nil without one.
	Retry *WebRetry `json:"retry,omitempty"`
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
	// SentMessages are the messages the Thread's agent sent to other Threads
	// and what became of them, oldest first.
	SentMessages []WebPeerMessage `json:"sent_messages,omitempty"`
	// EndOwed marks a Thread that ended its turn to wait for an answer of the
	// Thread that started it, which was not told of that end.
	EndOwed bool `json:"end_owed,omitempty"`
	// Queue is the owner's prompts that wait for the Thread's turn, oldest
	// first, as the web service holds them: the text, the files and stored
	// attachments by reference, and the settings chosen when each was queued.
	Queue json.RawMessage `json:"queue,omitempty"`
	// QueueOpenAt is UpdatedAt while the queue goes on by itself, and unset
	// while it is paused. Of another time, it is of the past, as
	// WebWork.UpdatedAt.
	QueueOpenAt time.Time `json:"queue_open_at,omitzero"`
	// SentPrompt is the owner's message on its way to the provider, as the
	// web service holds it; empty once its outcome is known.
	SentPrompt json.RawMessage `json:"sent_prompt,omitempty"`
	// StartAfter is the Thread this one's first turn waits for; nil once it
	// started or when it waits for none.
	StartAfter *WebStartAfter `json:"start_after,omitempty"`
	// Spec is the Thread's Spec Kit or OpenSpec workflow; nil before the
	// owner was offered one.
	Spec *WebSpec `json:"spec,omitempty"`

	unknown map[string]json.RawMessage
}

// WebStartAfter is a Thread another one starts after: Thread is its ID and
// Title its title as last known, which outlives it. Ended says why it cannot
// let the other start: "failed", "stopped", "interrupted", "archived" or
// "deleted"; empty while it may still finish.
type WebStartAfter struct {
	Thread string `json:"thread"`
	Title  string `json:"title,omitempty"`
	Ended  string `json:"ended,omitempty"`
}

// WebWork is the work of a Thread that outlives its turn: running subagents
// and background commands. Stopped is set by uam's own stop, which already
// told of it: work without it was cut by a crash. UpdatedAt is the Thread's at
// the save: work of another time is of the past, kept by an older version
// that does not know the field.
type WebWork struct {
	Agents    []WebWorkItem `json:"agents,omitempty"`
	Commands  []WebWorkItem `json:"commands,omitempty"`
	Stopped   bool          `json:"stopped,omitempty"`
	UpdatedAt time.Time     `json:"updated_at"`
}

// WebWorkItem is one subagent or command: Name is what the owner is shown,
// and Own what the agent knows it by, a subagent's own name or the command.
type WebWorkItem struct {
	Name string `json:"name"`
	Own  string `json:"own,omitempty"`
}

// WebSpec is a Thread's spec workflow. Mode is "offered", "accepted" or
// "declined"; Tool is "speckit" or "openspec"; Change is the OpenSpec change
// the Thread works on, "" for the newest. Ran lists the steps whose skills
// the Thread loaded, and Skipped the optional steps the owner skipped, in
// order, without duplicates. Hold keeps uam from starting the next step by
// itself until the owner resumes; AutoSent lists the steps uam started by
// itself, each at most once. Critical counts the critical issues the last
// Analyze reported, until a later step starts. Wait says why uam did not
// start the next step by itself after the last one. Issue is the GitLab
// issue its first step started from; nil when none.
type WebSpec struct {
	Mode     string       `json:"mode"`
	Tool     string       `json:"tool,omitempty"`
	Change   string       `json:"change,omitempty"`
	Ran      []string     `json:"ran,omitempty"`
	Skipped  []string     `json:"skipped,omitempty"`
	Hold     bool         `json:"hold,omitempty"`
	AutoSent []string     `json:"auto_sent,omitempty"`
	Critical int          `json:"critical,omitempty"`
	Wait     *WebSpecWait `json:"wait,omitempty"`
	// TasksDone counts the tasks done when uam last looked at the next
	// step; nil before. Reruns counts the times uam ran Implement (Apply)
	// again for its open tasks, and Asked is set once it had the agent ask
	// the owner about tasks a run did not tick.
	TasksDone *int `json:"tasks_done,omitempty"`
	Reruns    int  `json:"reruns,omitempty"`
	Asked     bool `json:"asked,omitempty"`
	// RerunLimit bounds Reruns: the tasks open as Implement (Apply) started
	// the current chain of runs; zero before one.
	RerunLimit int `json:"rerun_limit,omitempty"`
	// ConvTotal counts the convergence tasks when uam last looked at the
	// next step; ConvergeRounds the Converge runs that appended tasks.
	// Converged is set once a Converge run appended none after every
	// convergence task was ticked: Spec Kit's feature is complete.
	ConvTotal      *int `json:"conv_total,omitempty"`
	ConvergeRounds int  `json:"converge_rounds,omitempty"`
	Converged      bool `json:"converged,omitempty"`
	// Last is the last of the tool's steps a turn ran: the step Resume
	// looks past.
	Last string `json:"last,omitempty"`
	// Pending is the step whose turn ended and whose next step is due once
	// the Thread is idle; nil when none is.
	Pending *WebSpecPending `json:"pending,omitempty"`
	// Hooks are the Spec Kit extension hook skills the Thread loaded, each
	// as "<step>:<when>:<skill>" (spectools.HookKey). Commands are the
	// extension skills it loaded outside a step's turn and not as a hook.
	Hooks    []string `json:"hooks,omitempty"`
	Commands []string `json:"commands,omitempty"`
	// Agents are the agents the last step UAM sent named; nil when it
	// named none.
	Agents *WebSpecAgents `json:"agents,omitempty"`
	Issue  *WebSpecIssue  `json:"issue,omitempty"`
}

// WebSpecAgents are the agents a step's turn named, sent at At.
type WebSpecAgents struct {
	Step   string         `json:"step"`
	Agents []WebSpecAgent `json:"agents"`
	At     time.Time      `json:"at"`
}

// WebSpecAgent is one agent a step's turn named: Kind is "step", "test" or
// "parallel". None marks a task kind tasks.md has no tasks of, whose line
// was left out.
type WebSpecAgent struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
	None bool   `json:"none,omitempty"`
}

// WebSpecIssue is an issue of the Thread's Project on GitHub or GitLab: its
// number in the project and its web address.
type WebSpecIssue struct {
	IID int64  `json:"iid"`
	URL string `json:"url"`
}

// WebSpecPending is a step whose end uam looks past once the Thread is
// idle: After ended, in a turn that ran it when Ran is set, with the counts
// TasksDone and ConvTotal recorded before it. State is "" while the next
// step is due and "sending" from just before uam sends Next, saved before
// the send. Held, when set, keeps it for the owner's Resume: "restart"
// (it was due as UAM restarted), "sent" (UAM may have sent it before it
// restarted) or "guard" (Reason says what refused it). ID tells one from
// the next in memory; it is not saved.
type WebSpecPending struct {
	After     string `json:"after"`
	Ran       bool   `json:"ran,omitempty"`
	TasksDone *int   `json:"tasks_done,omitempty"`
	ConvTotal *int   `json:"conv_total,omitempty"`
	State     string `json:"state,omitempty"`
	Next      string `json:"next,omitempty"`
	Held      string `json:"held,omitempty"`
	Reason    string `json:"reason,omitempty"`
	ID        uint64 `json:"-"`
	// Resumed is set, in memory, once the owner Resumed a step UAM may
	// have sent: it goes even from an interrupted turn.
	Resumed bool `json:"-"`
}

// WebSpecWait is why uam left the step Next, after the step After ended,
// for the owner: Kind "held" (a blocker, or Next already started by itself
// once), "question" (the Decision model found a question or an open point)
// or "error" (the Decision model could not answer). Reason is one line.
type WebSpecWait struct {
	Kind   string `json:"kind"`
	Next   string `json:"next"`
	After  string `json:"after,omitempty"`
	Reason string `json:"reason,omitempty"`
}

// WebNativePaths is a native session diff read: the files it listed, with a
// renamed file's old path too, and when a read first listed them.
type WebNativePaths struct {
	Paths []string  `json:"paths"`
	At    time.Time `json:"at"`
}

// Budget limits what a Thread may spend: Credits more AI units from the
// conversation total From it had when the budget was set, and the account
// quota used up to QuotaPercent. QuotaFrom is the quota used, in percent,
// when the quota limit was set or first read after, lowered by a lower
// reading; nil in a budget kept before uam recorded it, and while
// QuotaFromPending waits for the first reading. A zero limit is no limit.
// Reached is set
// once either is met, and holds until the owner changes the budget.
// WrapUp is set while the Thread, at its limit, writes its handoff; a
// Thread loaded with it set was interrupted in its wrap-up.
type Budget struct {
	Credits      float64  `json:"credits,omitempty"`
	From         float64  `json:"from,omitempty"`
	QuotaPercent float64  `json:"quota_percent,omitempty"`
	QuotaFrom    *float64 `json:"quota_from,omitempty"`
	// QuotaFromPending is set until QuotaFrom is read.
	QuotaFromPending bool `json:"quota_from_pending,omitempty"`
	Reached          bool `json:"reached,omitempty"`
	WrapUp           bool `json:"wrap_up,omitempty"`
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
	// merged, so a reopen may start it again from where the work is: origin's
	// default branch, or the branch MergedInto names.
	BranchRemoved bool   `json:"branch_removed,omitempty"`
	MergedInto    string `json:"merged_into,omitempty"`
	// PortBase is the first of the ten ports the Threads in the worktree
	// have to themselves; 0 when none were free or an older version made it.
	PortBase int `json:"port_base,omitempty"`
	// SetupDue is set from the worktree's making until its Project's setup
	// command ended there.
	SetupDue bool `json:"setup_due,omitempty"`
	// SetupNote tells the agent with its next prompt how the setup command
	// failed; CopyNote tells the owner what was not copied. Each is said once.
	SetupNote string `json:"setup_note,omitempty"`
	CopyNote  string `json:"copy_note,omitempty"`
	// Prepared are the ignored files uam copied into the worktree and those
	// its setup command left there; replaced, never changed in place.
	Prepared *[]WebPreparedFile `json:"prepared,omitempty"`
}

// WebPreparedFile is a file as the worktree's preparation left it: Path from
// the worktree's top, and Hash, the SHA-256 of its content in hex.
type WebPreparedFile struct {
	Path string `json:"path"`
	Hash string `json:"hash"`
}

// Update sets every field this version models to v's and keeps the fields a
// newer uam wrote, so a writer never drops them.
func (w *WebState) Update(v WebState) {
	unknown := w.unknown
	*w = v
	w.unknown = unknown
}

// WebRetry is a failed turn's continuation uam will send: at At, the
// Attempt-th of Of in a row.
type WebRetry struct {
	At      time.Time `json:"at"`
	Attempt int       `json:"attempt"`
	Of      int       `json:"of"`
}

type webStateAlias WebState

var knownWebStateFields = knownKeys[WebState](
	// The generated subagent summaries of older versions, the removed
	// planner's mark on a lane Task (ADR 0007), the removed done-check
	// settle's reviewed item, the removed done check's verdict and the
	// undelivered messages of the removed message pairs.
	"subagent_summaries", "retired", "reviewed_item", "done", "message_outcomes",
)

func (w WebState) MarshalJSON() ([]byte, error) {
	return marshalUnknownJSON(webStateAlias(w), w.unknown, knownWebStateFields)
}

func (w *WebState) UnmarshalJSON(data []byte) error {
	return decodeKnown(data, (*webStateAlias)(w), &w.unknown, knownWebStateFields)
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
	// Directories are additional folders explicitly trusted by the owner.
	Directories []string `json:"directories,omitempty"`
	// BranchPrefix starts the names of the branches uam makes for the
	// Project's Threads; "" uses WebSettings.BranchPrefix.
	BranchPrefix string `json:"branch_prefix,omitempty"`
	// CheckCommand is the owner's check command for the check gate; ""
	// uses the one found in the Project's files.
	CheckCommand string `json:"check_command,omitempty"`
	// SetupCommand is the owner's command to set up each new worktree of the
	// Project; "" runs none.
	SetupCommand string `json:"setup_command,omitempty"`
	// Scratch marks No Project: each of its Threads runs in a folder of its
	// own under UAM's config folder, and is deleted with that folder.
	Scratch bool `json:"scratch,omitempty"`
	// SpecSetupDismissed turns the offer to set up Spec Kit or OpenSpec off
	// for the Project ("Not in this Project").
	SpecSetupDismissed bool `json:"spec_setup_dismissed,omitempty"`
	// SpecSuggest is the Project's Spec Kit extension suggestions for one
	// catalog content; nil before the first check.
	SpecSuggest *WebSpecSuggest `json:"spec_suggest,omitempty"`
	// StepAgents are the Project's own step agents, by step key as in
	// WebSettings.SDDStepAgentMap; "" is Copilot decides. A step not listed
	// follows Settings.
	StepAgents map[string]string `json:"step_agents,omitempty"`
	// SpecsRepo is the separate git checkout the Project's new Spec Kit
	// features and OpenSpec changes go to, in its own folder there; nil
	// keeps them in the Project's folder. Used only with
	// WebSettings.SDDSpecsRepo on.
	SpecsRepo *WebSpecsRepo `json:"specs_repo,omitempty"`
	// SpecsRepoNote says why UAM removed SpecsRepo, "Specs repo setting
	// was invalid and was removed", until the owner chooses again.
	SpecsRepoNote string `json:"specs_repo_note,omitempty"`

	unknown map[string]json.RawMessage
}

// WebSpecsRepo is a Project's place in a specs repo: Dir, the repo's
// absolute folder, and Folder, the one folder name in it that holds the
// Project's specs.
type WebSpecsRepo struct {
	Dir    string `json:"dir"`
	Folder string `json:"folder"`
}

// WebSpecSuggest is a Project's Spec Kit extension suggestions for the
// catalog content whose hash is Catalog, made of the hashes of each source
// in Sources. Ranked are the suggestions of the check at CheckedAt in their
// order, with the Utility model's reason ("" when the rules' reason
// stands); Failed says why the model gave none. Dismissed are the
// extensions the owner marked "Not useful". A record for other catalog
// content counts as none.
type WebSpecSuggest struct {
	Catalog   string              `json:"catalog"`
	Sources   map[string]string   `json:"sources,omitempty"`
	CheckedAt time.Time           `json:"checked_at,omitzero"`
	Ranked    []WebSpecSuggestion `json:"ranked,omitempty"`
	Failed    string              `json:"failed,omitempty"`
	Dismissed []WebSpecSuggestion `json:"dismissed,omitempty"`
}

// WebSpecSuggestion is one suggestion: extension ID from Source, with the
// Utility model's Reason when ranked.
type WebSpecSuggestion struct {
	ID     string `json:"id"`
	Source string `json:"source"`
	Reason string `json:"reason,omitempty"`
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
// digits. Color names a palette entry. Icon is an optional symbol key or emoji.
type WebBadge struct {
	Text  string `json:"text"`
	Color string `json:"color"`
	Icon  string `json:"icon,omitempty"`
	// Pinned keeps an owner's choice ahead of an icon found in the Project.
	Pinned bool `json:"pinned,omitempty"`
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

var knownWebProjectFields = knownKeys[WebProject]()

func (p WebProject) MarshalJSON() ([]byte, error) {
	return marshalUnknownJSON(webProjectAlias(p), p.unknown, knownWebProjectFields)
}

func (p *WebProject) UnmarshalJSON(data []byte) error {
	return decodeKnown(data, (*webProjectAlias)(p), &p.unknown, knownWebProjectFields)
}

// WebSettings are the web interface's settings. The zero value writes no
// web_settings key.
type WebSettings struct {
	// WebSwitches are the settings that are off when absent.
	WebSwitches

	// RemoteNoticeAt is when a page first said that uam deletes merged
	// branches on origin too, and RemoteNoticeClosed that the owner closed it.
	RemoteNoticeAt     time.Time `json:"remote_notice_at,omitzero"`
	RemoteNoticeClosed bool      `json:"remote_notice_closed,omitempty"`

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
	// TitleModel maps a provider to its Utility model: the model UAM uses for
	// its own small AI jobs, such as titling new Tasks. The key keeps its
	// first name, title_model. A provider without an entry uses its cheapest
	// priced model; WebTitleModelNone opts it out (it keeps its own title).
	TitleModel map[string]string `json:"title_model,omitempty"`
	// DecisionModel is provider/id or custom:name/id. Empty uses the account default.
	DecisionModel string `json:"decision_model,omitempty"`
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
	// UtilityUnlimited is set for no daily limit, whatever UtilityDailyLimit
	// holds; an older version kept a limit there for later.
	UtilityUnlimited bool `json:"utility_unlimited,omitempty"`
	// SuggestReplies, when false, stops suggesting replies after a turn;
	// absent means on.
	SuggestReplies *bool `json:"suggest_replies,omitempty"`
	// SuggestSettle, when false, stops suggesting that a Thread can be
	// settled; absent means on.
	SuggestSettle *bool `json:"suggest_settle,omitempty"`
	// SettleCheckMinutes is how often, in minutes, finished Threads are
	// checked for the settle suggestion, one of SettleCheckMinutes; nil
	// means DefaultSettleCheckMinutes.
	SettleCheckMinutes *int `json:"settle_check_minutes,omitempty"`
	// ThreadLimit is how many Threads work at the same time, 1 to
	// MaxThreadLimit; 0 means no limit.
	ThreadLimit int `json:"thread_limit,omitempty"`
	// CompactionThreshold is the share of the context, in percent, at which
	// a Task's conversation starts compacting, MinCompactionThreshold to
	// MaxCompactionThreshold; nil means the provider default
	// (DefaultCompactionThreshold).
	CompactionThreshold *int `json:"compact_threshold,omitempty"`
	// FailureRetry, when false, does not continue a turn that failed on a
	// rate limit or a full context by itself; absent means on.
	FailureRetry *bool `json:"failure_retry,omitempty"`
	// ResumeTurns says whose turns, interrupted by the last service stop,
	// uam asks the agents to continue: ResumeNever, ResumeAlways or, when
	// absent, those of Threads in Allow all.
	ResumeTurns string `json:"resume_turns,omitempty"`
	// LegacyResumeInterrupted is the switch ResumeTurns replaced, read once
	// into it: on is ResumeAlways.
	LegacyResumeInterrupted bool `json:"resume_interrupted,omitempty"`
	// AllowAllLaunch starts the Threads an unbudgeted Allow all Thread asks
	// for without a card. An explicit false keeps confirmations.
	AllowAllLaunch *bool `json:"allow_all_launch,omitempty"`
	// GitLabMRPrompt is the instructions for pull and merge requests, which
	// also write GitLab merge request descriptions; the built-in ones when
	// empty.
	GitLabMRPrompt string `json:"gitlab_mr_prompt,omitempty"`
	// GitLabHosts configures direct-HTTP authentication per GitLab host.
	// Direct PAT tokens are kept in this private store, encrypted with the
	// key file beside it.
	GitLabHosts []WebGitLabHost `json:"gitlab_hosts,omitempty"`
	// Alerts sends the notices also to a web address. Off when absent.
	Alerts WebAlerts `json:"alerts,omitzero"`
	// CommitPrompt is the instructions for commit messages; the built-in
	// ones when empty.
	CommitPrompt string `json:"commit_prompt,omitempty"`
	// OutputStyles is the owner's library of response styles, by unique
	// name; OutputStyle names the default one, "" for the provider's own.
	OutputStyles []WebOutputStyle `json:"output_styles,omitempty"`
	OutputStyle  string           `json:"output_style,omitempty"`
	// CoAuthor is the co-author trailer of agents' commits. Off when absent.
	CoAuthor WebCoAuthor `json:"coauthor,omitzero"`
	// WorktreesDir is the folder earlier versions put Thread worktrees in,
	// and WorktreeRoots the ones it named before; the worktrees left there
	// are still listed. Nothing sets either any more.
	WorktreesDir  string   `json:"worktrees_dir,omitempty"`
	WorktreeRoots []string `json:"worktree_roots,omitempty"`
	// BranchPrefix starts the names of the branches uam makes for Threads;
	// nil means DefaultBranchPrefix, "" no prefix.
	BranchPrefix *string `json:"branch_prefix,omitempty"`
	// TrustedDomains are host names, wildcard subdomains or IPv4 addresses
	// (with optional port) added to the CSP of agent-made pages.
	TrustedDomains []string `json:"trusted_domains,omitempty"`
	// SpecToolsOff turns off reading Spec Kit and OpenSpec set-ups and
	// progress. On when absent.
	SpecToolsOff bool `json:"spec_tools_off,omitempty"`
	// SpecKitOff and OpenSpecOff leave one workflow out while SpecToolsOff
	// is unset, and keep that choice while it is set. Both chosen when
	// absent, as in a store from before them.
	SpecKitOff  bool `json:"speckit_off,omitempty"`
	OpenSpecOff bool `json:"openspec_off,omitempty"`
	// SDDStepAgentMap names the agent of a guided step by step key
	// ("speckit.analyze", "speckit.implement.test", "openspec.apply"), while
	// SDDStepAgents is on; a step not listed is Copilot decides.
	SDDStepAgentMap map[string]string `json:"sdd_step_agent_map,omitempty"`
	// SpecAutoRun has uam start the next guided spec step by itself. Off
	// when absent.
	SpecAutoRun bool `json:"spec_auto_run,omitempty"`
	// SDDSpecKitConstitution, SDDSpecKitCatalogs and SDDOpenSpecConfig are
	// the org files a Spec Kit or OpenSpec setup adds to a Project: an
	// absolute path, a path starting with ~/ or an https address. None when
	// absent.
	SDDSpecKitConstitution string `json:"sdd_speckit_constitution,omitempty"`
	SDDSpecKitCatalogs     string `json:"sdd_speckit_catalogs,omitempty"`
	SDDOpenSpecConfig      string `json:"sdd_openspec_config,omitempty"`
	// SDDSpecKitFirstExisting, SDDSpecKitFirstNew, SDDOpenSpecFirstExisting
	// and SDDOpenSpecFirstNew are the text the first step after a setup
	// carries, by tool and by the folder's kind. nil is UAM's default; ""
	// sends the step alone.
	SDDSpecKitFirstExisting  *string `json:"sdd_speckit_first_existing,omitempty"`
	SDDSpecKitFirstNew       *string `json:"sdd_speckit_first_new,omitempty"`
	SDDOpenSpecFirstExisting *string `json:"sdd_openspec_first_existing,omitempty"`
	SDDOpenSpecFirstNew      *string `json:"sdd_openspec_first_new,omitempty"`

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

// SettleCheckMinutes are the intervals WebSettings.SettleCheckMinutes may
// take; DefaultSettleCheckMinutes is the one nil means.
var SettleCheckMinutes = []int{5, 15, 30, 60}

const DefaultSettleCheckMinutes = 15

// MaxThreadLimit bounds WebSettings.ThreadLimit.
const MaxThreadLimit = 20

// WebGitLabHost configures direct-HTTP authentication for one GitLab host.
// AuthSource is ""/"auto" (sealed PAT -> env -> git credential manager -> glab),
// or pinned to "pat", "env", "gcm", or "glab".
type WebGitLabHost struct {
	Host        string `json:"host"`
	AuthSource  string `json:"auth_source,omitempty"`
	Token       string `json:"token,omitempty"`
	SealedToken string `json:"-"`
	TokenError  string `json:"-"`
}

// WebAlerts is where the notices go besides the browsers
// (internal/web/alerts).
type WebAlerts struct {
	On bool `json:"on,omitempty"`
	// URL is the address, which can hold a secret: the state file has it
	// encrypted (sealed_keys.go). After a load, SealedURL keeps a stored
	// one this process could not decrypt, and URLError says why.
	URL       string `json:"url,omitempty"`
	SealedURL string `json:"-"`
	URLError  string `json:"-"`
	// Format is how the address reads an alert: "text" (Slack, Teams),
	// "ntfy", or plain JSON when empty.
	Format string `json:"format,omitempty"`
	// Skip lists the kinds of notices that are not sent.
	Skip []string `json:"skip,omitempty"`
}

// WebCustomModel is one OpenAI-compatible model. Name names its provider
// connection, and models with the same Name share BaseURL, WireAPI and
// APIKeyEnv; the selection ID is Name + "/" + ModelID.
type WebCustomModel struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name,omitempty"`
	BaseURL     string `json:"base_url"`
	ModelID     string `json:"model_id"`
	Vision      bool   `json:"vision,omitempty"`
	Role        string `json:"role,omitempty"`
	SystemOne   bool   `json:"system_one,omitempty"`
	// Efforts lists the chat reasoning levels the endpoint accepts for this model.
	Efforts []string `json:"efforts,omitempty"`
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
	switch m.Role {
	case "":
		if m.SystemOne {
			return errors.New("system one requires a decision role")
		}
	case "chat-decision":
	case "decision":
		if m.Vision {
			return errors.New("only chat models support vision")
		}
		if len(m.Efforts) != 0 {
			return errors.New("only chat models support reasoning effort")
		}
	default:
		return errors.New("unknown custom model role")
	}
	for i, effort := range m.Efforts {
		switch effort {
		case "none":
			if m.WireAPI != "responses" {
				return errors.New("reasoning effort none requires the Responses API")
			}
		case "minimal", "low", "medium", "high", "xhigh", "max":
		default:
			return errors.New("unknown custom model reasoning effort")
		}
		if slices.Contains(m.Efforts[:i], effort) {
			return errors.New("duplicate custom model reasoning effort")
		}
	}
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

// cleanGitLabHosts normalizes loaded GitLab host auth entries in place.
func cleanGitLabHosts(w *WebSettings) {
	for i := range w.GitLabHosts {
		w.GitLabHosts[i].Host = strings.ToLower(strings.TrimSpace(w.GitLabHosts[i].Host))
		w.GitLabHosts[i].AuthSource = strings.ToLower(strings.TrimSpace(w.GitLabHosts[i].AuthSource))
	}
}

// cleanCustomModels sets aside loaded custom models that could not be stored
// now, and drops one configured twice.
func cleanCustomModels(w *WebSettings, a *aside) {
	var keep []WebCustomModel
	for i, m := range w.CustomModels {
		if err := ValidCustomModels(append(slices.Clone(keep), m)); err == nil {
			keep = append(keep, m)
		} else if slices.ContainsFunc(w.CustomModels[:i], func(o WebCustomModel) bool { return o.Name == m.Name && o.ModelID == m.ModelID }) {
			log.Warn("dropping a custom model configured twice", "name", m.Name)
		} else if raw := a.raw().WebSettings.CustomModels; i < len(raw) {
			a.keepItem("custom model", m.Name+": "+err.Error(), raw[i], "web_settings", "custom_models")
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
// the first MaxHiddenModels of them. The others are set aside.
func cleanHiddenModels(w *WebSettings, a *aside) {
	for provider, ids := range w.HiddenModels {
		known := validProvider(provider)
		ids = slices.Compact(slices.Sorted(slices.Values(ids)))
		var clean []string
		for _, id := range ids {
			if known && ValidHiddenModel(id) && len(clean) < MaxHiddenModels {
				clean = append(clean, id)
			} else {
				a.keepItem("hidden model", "invalid, or more than a provider may have", jsonString(id), "web_settings", "hidden_models", provider)
			}
		}
		if len(clean) == 0 {
			delete(w.HiddenModels, provider)
			continue
		}
		w.HiddenModels[provider] = clean
	}
	if len(w.HiddenModels) == 0 {
		w.HiddenModels = nil
	}
}

// cleanResumeTurns reads the switch ResumeTurns replaced and drops a value
// this version does not know.
func cleanResumeTurns(w *WebSettings) {
	if w.ResumeTurns == "" && w.LegacyResumeInterrupted {
		w.ResumeTurns = ResumeAlways
	}
	w.LegacyResumeInterrupted = false
	if w.ResumeTurns != "" && w.ResumeTurns != ResumeNever && w.ResumeTurns != ResumeAlways {
		log.Warn("clearing unknown stored resume setting")
		w.ResumeTurns = ""
	}
}

func validProvider(name string) bool {
	return name != "" && !hasControlChar(name) && len(name) <= maxWebModelBytes
}

// cleanTitleModels sets aside loaded title models whose provider or model ID
// is empty, too long or holds a control character.
func cleanTitleModels(w *WebSettings, a *aside) {
	for provider, model := range w.TitleModel {
		if !validProvider(provider) || model == "" || hasControlChar(model) || len(model) > maxWebModelBytes {
			a.keep("Utility model choice", "invalid provider or model", jsonString(model), provider, "web_settings", "title_model")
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

// The stored values of WebSettings.ResumeTurns.
const (
	ResumeNever  = "never"
	ResumeAlways = "always"
)

// The values of WebSettings.SendDefault.
const (
	WebSendSteer = "steer"
	WebSendQueue = "queue"
)

type webSettingsAlias WebSettings

var knownWebSettingsFields = knownKeys[WebSettings](
	// The per-purpose Utility limits, the removed planner's switch (ADR 0007),
	// the removed draw.io editor's setting, the removed subagent model
	// allowlist and the tool settings that now have one fixed value.
	"utility_purpose_limits", "planner", "drawio", "subagent_models",
	"tools_on_demand", "uam_tools_on_demand", "tool_programs", "repo_tool", "check_digest", "github_mcp",
)

func (w WebSettings) MarshalJSON() ([]byte, error) {
	return marshalUnknownJSON(webSettingsAlias(w), w.unknown, knownWebSettingsFields)
}

func (w *WebSettings) UnmarshalJSON(data []byte) error {
	return decodeKnown(data, (*webSettingsAlias)(w), &w.unknown, knownWebSettingsFields)
}

// maxWebModelBytes bounds a persisted model ID; longer values are cleared.
const maxWebModelBytes = 256

type sessionRecordAlias SessionRecord

var knownSessionRecordFields = knownKeys[SessionRecord](runtimeKeys...)

func (r SessionRecord) MarshalJSON() ([]byte, error) {
	return marshalUnknownJSON(sessionRecordAlias(r), r.unknown, knownSessionRecordFields)
}

func (r *SessionRecord) UnmarshalJSON(data []byte) error {
	return decodeKnown(data, (*sessionRecordAlias)(r), &r.unknown, knownSessionRecordFields)
}

type Store struct {
	path            string
	migrationBackup func() error
	migrationWrite  func(Config) error

	// mu guards every field below (the file lock is invisible to -race).
	mu sync.Mutex
	// snap is the state file as this Store last read or wrote it (cache.go).
	snap *snapshot
	// setAside is the backup path of a file this Store set aside; non-empty
	// makes every write fail with ErrSetAside.
	setAside string
	// swept is set once Load removed the temp files of killed saves.
	swept bool
	// unreadable counts, for the owner, the entries the last load kept but
	// could not use; noted holds the ones already logged (unreadable.go).
	unreadable string
	noted      map[string]bool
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
		Sessions:      map[string]SessionRecord{},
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
	var cfg Config
	err := s.withLock(func() error {
		s.sweepTemp()
		var loadErr error
		cfg, loadErr = s.loadNoLock()
		return loadErr
	})
	return cfg, err
}

// sweepTemp removes, once per Store, the temp files that saves killed
// mid-write left beside the config file: only names of tempPattern. The
// caller holds the file lock, so no save is writing one.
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

func (s *Store) Update(fn func(*Config) error) error {
	return s.withLock(func() error {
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
	})
}

func (s *Store) loadNoLock() (Config, error) {
	if snap := s.remembered(); snap != nil {
		return cloneConfig(snap.cfg), nil
	}
	f, err := os.Open(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return DefaultConfig(), nil
	}
	if err != nil {
		return Config{}, err
	}
	defer func() { _ = f.Close() }()
	// Read before the bytes: a change in between then shows as a newer file.
	info, err := f.Stat()
	if err != nil {
		return Config{}, err
	}
	data, err := io.ReadAll(f)
	if err != nil {
		return Config{}, err
	}
	var cfg Config
	// Called directly: json.Unmarshal would scan data twice more to get here.
	if err := cfg.UnmarshalJSON(data); err != nil {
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
	keyFile := stat(s.keyPath()) // before clean reads the key
	dropped, plainKeys := s.clean(&cfg, data)
	// A newer-schema file is read-only: no save can remove its records.
	if cfg.SchemaVersion <= CurrentSchemaVersion {
		if err := s.keepDropped(data, dropped); err != nil {
			return Config{}, fmt.Errorf("keep dropped session records of %s: %w", s.path, err)
		}
	}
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
		// Every older schema has the current fields; normalize fills the empty ones.
		cfg.SchemaVersion = CurrentSchemaVersion
		cfg = normalize(cfg)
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
			log.Warn("could not re-save stored keys encrypted", "err", err)
		}
	} else if settled(info) && settled(keyFile) {
		cfg = normalize(cfg)
		s.remember(&snapshot{file: info, key: keyFile, cfg: cloneConfig(cfg)})
		return cfg, nil
	}
	return normalize(cfg), nil
}

// clean validates and coerces what the state file held, as every load must:
// the records are untrusted, on the read-only newer-schema path too. data is
// what cfg was decoded from; its sessions may be left out. It returns the
// keys of the session records it dropped, and whether a custom model key was
// stored in clear.
func (s *Store) clean(cfg *Config, data []byte) (dropped []string, plainKeys bool) {
	dropped = dropInvalidRecords(cfg)
	plain := map[string]bool{} // the custom models whose key the file has in clear
	for _, c := range cfg.WebSettings.CustomModels {
		if c.APIKey != "" && !strings.HasPrefix(c.APIKey, sealedKeyPrefix) {
			plain[c.Name+"/"+c.ModelID] = true
		}
	}
	s.openCustomKeys(&cfg.WebSettings)
	setUnreadableAside(cfg, data, s.firstUnreadable)
	// One set aside keeps its key as the file has it, so it asks for no save.
	plainKeys = slices.ContainsFunc(cfg.WebSettings.CustomModels, func(c WebCustomModel) bool { return plain[c.Name+"/"+c.ModelID] })
	s.mu.Lock()
	s.unreadable = cfg.unreadableText()
	s.mu.Unlock()
	if s.openGitLabTokens(&cfg.WebSettings) {
		plainKeys = true
	}
	if s.openAlertURL(&cfg.WebSettings) {
		plainKeys = true
	}
	cleanGitLabHosts(&cfg.WebSettings)
	cleanTaskDefaults(&cfg.WebSettings)
	if l := cfg.WebSettings.UtilityDailyLimit; l != nil && *l < 0 {
		log.Warn("clearing invalid stored utility daily limit")
		cfg.WebSettings.UtilityDailyLimit = nil
	}
	if t := cfg.WebSettings.CompactionThreshold; t != nil && (*t < MinCompactionThreshold || *t > MaxCompactionThreshold) {
		log.Warn("clearing invalid stored compaction threshold")
		cfg.WebSettings.CompactionThreshold = nil
	}
	if m := cfg.WebSettings.SettleCheckMinutes; m != nil && !slices.Contains(SettleCheckMinutes, *m) {
		log.Warn("clearing invalid stored settle check interval")
		cfg.WebSettings.SettleCheckMinutes = nil
	}
	cleanResumeTurns(&cfg.WebSettings)
	if n := cfg.WebSettings.ThreadLimit; n < 0 || n > MaxThreadLimit {
		log.Warn("clearing invalid stored thread limit")
		cfg.WebSettings.ThreadLimit = 0
	}
	migrateProjectDefaults(cfg)
	return dropped, plainKeys
}

// unsafeArgvChars are the shell metacharacters that must never appear in an ID
// or backend session name. The native backend execs argv directly (no shell)
// and session names are further allow-listed by session.ValidateName, but
// these fields are untrusted on disk, so classic shell metacharacters stay
// rejected as defense in depth. Whitespace and control runes are rejected
// separately. Note `:` is intentionally allowed: it is never a shell hazard,
// and real Key-derived values can carry it.
const unsafeArgvChars = "'\"`;&|$<>(){}[]*?!#\\~/ \t\n\r"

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
	if err := atomicfile.Write(kept, s.tempPattern(), out); err != nil {
		return err
	}
	// The records are untrusted and can hold prompts, so only the path is logged.
	log.Warn("kept the dropped session records in a file beside the config", "path", kept, "records", len(keys))
	return nil
}

// dropInvalidProjects sets aside web projects whose ID or directory fails the
// same checks as session records, so a bad entry cannot reach a provider as a
// working directory.
func dropInvalidProjects(cfg *Config, a *aside) {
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
			a.keep("project", reason, a.raw().WebProjects[key], key, "web_projects")
			delete(cfg.WebProjects, key)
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
	for k, rec := range cfg.Sessions {
		if coerceRecord(&rec) {
			cfg.Sessions[k] = rec
		}
	}
	return cfg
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

// saveNoLock writes cfg and remembers it as written; a failed save forgets
// what the Store knew of the file.
func (s *Store) saveNoLock(cfg Config) error {
	snap, err := s.save(cfg)
	s.remember(snap)
	return err
}

func (s *Store) save(cfg Config) (*snapshot, error) {
	if err := s.SetAside(); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return nil, err
	}
	// Saved custom model keys, GitLab host tokens and the alert address never
	// reach the file in clear.
	sealed, err := s.sealCustomKeys(cfg.WebSettings.CustomModels)
	if err != nil {
		return nil, err
	}
	cfg.WebSettings.CustomModels = sealed
	sealedHosts, err := s.sealGitLabTokens(cfg.WebSettings.GitLabHosts)
	if err != nil {
		return nil, err
	}
	cfg.WebSettings.GitLabHosts = sealedHosts
	if cfg.WebSettings.Alerts, err = s.sealAlertURL(cfg.WebSettings.Alerts); err != nil {
		return nil, err
	}
	keyFile := stat(s.keyPath()) // before encode reads the key
	data, snap, err := s.encode(cfg)
	if err != nil {
		return nil, err
	}
	var stamp time.Time
	var info os.FileInfo
	err = atomicfile.WriteFrom(s.path, s.tempPattern(), func(f *os.File) error {
		if _, err := f.Write(data); err != nil {
			return err
		}
		// A modification time to the nanosecond, which no later write repeats:
		// the kernel's own are a clock tick apart, so two writes can share one.
		stamp = time.Now()
		if os.Chtimes(f.Name(), stamp, stamp) != nil {
			snap = nil
		}
		var err error
		info, err = f.Stat()
		return err
	})
	if err != nil {
		return nil, err
	}
	// A file system that rounded the stamp, or a key file written just now,
	// could change again without stat showing it: such a file is read again.
	if snap == nil || !info.ModTime().Equal(stamp) || !settled(keyFile) {
		return nil, nil
	}
	snap.file, snap.key = info, keyFile
	return snap, nil
}

// tempPattern names the temp files of the store's writes, which sweepTemp
// removes when a run was killed before the rename.
func (s *Store) tempPattern() string { return filepath.Base(s.path) + ".tmp.*" }

func (s *Store) withLock(fn func() error) error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(s.path+".lock", os.O_CREATE|os.O_RDWR, 0o600) // #nosec G304 -- UAM intentionally writes its own config lock file path.
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	// An older build created the lock readable by others. Narrow it; a failed
	// change, such as on a lock another user owns, must not block the write.
	if info, err := f.Stat(); err == nil && info.Mode().Perm() != 0o600 {
		_ = f.Chmod(0o600)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	defer func() { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN) }()
	return fn()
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
	return atomicfile.WriteFrom(s.backupPath(), s.tempPattern(), func(out *os.File) error {
		_, err := io.Copy(out, in)
		return err
	})
}

func (s *Store) moveAside() (string, error) {
	backup := s.backupPath()
	return backup, os.Rename(s.path, backup)
}
