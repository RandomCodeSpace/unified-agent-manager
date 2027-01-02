// Package agentapi is the provider-neutral contract between the uam web
// service and structured provider integrations such as the Copilot SDK.
// It carries only what the web interface needs; provider specifics stay
// inside the adapters.
//
// Lifetime rules every implementation must follow:
//
//   - A Conversation belongs to the web service, never to an HTTP request or a
//     browser connection. The context passed to a method bounds only that
//     call; turns keep running after the call returns.
//   - Events are delivered through the EventSink supplied at Open until Close
//     returns. Emit never blocks on browsers, so adapters may call it from
//     their event goroutines.
//   - Adapters never replay a prompt, never pick "the latest" conversation,
//     and never answer a pending interaction on the user's behalf. Only the
//     web service may, for permission requests of a Task in yolo mode.
//
// To find a fault, start with docs/contributing/find-a-fault.md.
package agentapi

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

// Provider names match the uam agent names used in sessions.json.
const (
	ProviderCopilot = "copilot"
)

var (
	// ErrConversationNotFound reports that an exact conversation ID does not
	// exist in the provider's store. The caller must not create a replacement.
	ErrConversationNotFound = errors.New("provider conversation not found")
	// ErrItemNotFound reports that a conversation's record has no item with
	// the requested agent and ID.
	ErrItemNotFound = errors.New("recorded item not found")
	// ErrInteractionGone reports that the provider no longer considers an
	// interaction pending (answered elsewhere, expired, or the turn ended).
	ErrInteractionGone = errors.New("interaction is no longer pending")
	// ErrUnsupported reports an operation the provider does not offer.
	ErrUnsupported = errors.New("operation not supported by this provider")
	// ErrClosed reports use of a Conversation after Close or after its
	// provider runtime exited.
	ErrClosed = errors.New("conversation is closed")
	// ErrSubmissionUncertain wraps a Send failure after which the provider may
	// or may not have accepted the prompt. The caller must surface the
	// uncertainty and must not resubmit automatically.
	ErrSubmissionUncertain = errors.New("prompt submission outcome is unknown")
	// ErrBusy reports that the provider rejected a prompt because a turn is
	// still running.
	ErrBusy = errors.New("a turn is already running")
	// ErrForkUncertain means a native fork may exist, but its exact returned
	// identity was not confirmed. A caller must not repeat the native RPC.
	ErrForkUncertain = errors.New("conversation branch outcome is unknown")
	// ErrRewindUncertain means a native rewind may have changed files or
	// history, but its result was lost. A caller must not repeat the RPC.
	ErrRewindUncertain = errors.New("conversation rewind outcome is unknown")
	// ErrAgentUnavailable reports that a Task's custom agent could not be
	// selected, usually because its definition no longer exists. The
	// conversation is never used with another agent instead.
	ErrAgentUnavailable = errors.New("custom agent is not available")
)

// Capabilities advertises what an adapter really supports. The UI hides or
// disables controls for unsupported operations instead of pretending.
type Capabilities struct {
	// Plan supports native plan mode and explicit review in the composer.
	Plan        bool `json:"plan,omitempty"`
	Cancel      bool `json:"cancel"`
	Permissions bool `json:"permissions"`
	Questions   bool `json:"questions"`
	// DirectoryGrants supports additional trusted folders for a conversation.
	DirectoryGrants bool `json:"directory_grants,omitempty"`
	// SessionDiff is true when the provider records per-conversation file
	// changes (Conversation.Diff). Workspace Git diffs are separate.
	SessionDiff bool `json:"session_diff"`
	// SessionDiffNeedsTracking limits the default native scope to Tasks that
	// opted into capture before their first turn. Explicit session reads still
	// report the provider's current availability for legacy conversations.
	SessionDiffNeedsTracking bool `json:"-"`
	History                  bool `json:"history"`
	// Fork copies a recorded owner-turn prefix without resending messages.
	Fork bool `json:"fork,omitempty"`
	// Rewind discards an open conversation's recorded suffix natively.
	Rewind bool `json:"rewind,omitempty"`
	// ContextSize is the per-Task context-tier exception to provider parity.
	ContextSize bool `json:"context_size"`
	// ContextBreakdown is an optional on-demand ContextReader, never a stream.
	ContextBreakdown bool `json:"context_breakdown,omitempty"`
	// Usage is the second exception: the provider implements QuotaReporter
	// and reports each conversation's AI units through EventUsage.
	Usage bool `json:"usage"`
	// UsageMetrics advertises an on-demand native conversation reader, separate
	// from account quotas and the combined EventUsage total.
	UsageMetrics bool `json:"usage_metrics,omitempty"`
	// Aside is true when the provider's conversations implement AsideAsker.
	Aside bool `json:"aside,omitempty"`
	// Titles is true when the provider implements Titler and its
	// conversations implement SetTitle, so a chosen model can title a Task.
	Titles bool `json:"titles"`
	// Import is a capability-gated exception to provider parity: the provider lists
	// the conversations recorded for a folder and tells when another client
	// holds one open (Importer).
	Import         bool `json:"import"`
	ExecutionModes bool `json:"execution_modes,omitempty"`
	// HostTools is true when the provider registers OpenRequest.Tools in its
	// conversations and implements UtilityRunner.
	HostTools bool `json:"host_tools,omitempty"`
	// Account is true when the provider implements AccountManager.
	Account bool `json:"account,omitempty"`
	// DeviceSignIn is true when the provider implements DeviceSignInManager.
	DeviceSignIn bool `json:"device_sign_in,omitempty"`
	// MCP is true when the provider's conversations implement MCPController.
	MCP bool `json:"mcp,omitempty"`
	// CLIUpdate is true when the provider implements CLIUpdater.
	CLIUpdate bool `json:"cli_update,omitempty"`
	// AssistedPermissions is true when the provider honours
	// OpenRequest.AssistedApprovalModel, its conversations implement
	// AssistedPermissionSetter, and its permission requests carry the
	// review in Interaction.Assisted.
	AssistedPermissions bool `json:"assisted_permissions,omitempty"`
	// AssistedUnavailable says why a provider that has assisted
	// permissions withdrew them: the running runtime refused the mode.
	AssistedUnavailable string `json:"assisted_unavailable,omitempty"`
	// DecisionModel names the decision model DecisionRunner asks: the
	// account's default one. Empty while unknown or unavailable.
	DecisionModel string `json:"decision_model,omitempty"`
	// DecisionUnavailable says why DecisionRunner cannot run: the account
	// offers no decision model, or it is signed out. Empty while unknown or
	// available.
	DecisionUnavailable string `json:"decision_unavailable,omitempty"`
	// DecisionModels lists the decision models the account offers, for
	// ChoicesRequest.Model; nil while unknown or unavailable. A pointer keeps
	// Capabilities comparable; the list it points at is never changed.
	DecisionModels *[]DecisionModelChoice `json:"decision_models,omitempty"`
	// CustomAgents is true when the provider implements
	// ConfigurationDiscoverer, applies OpenRequest.Agent and its
	// conversations implement AgentSelector.
	CustomAgents bool `json:"custom_agents,omitempty"`
}

// Provider creates and reopens conversations for one provider runtime.
type Provider interface {
	// Name returns the provider identifier used in persisted task records.
	Name() string
	// DisplayName returns a human label, e.g. "GitHub Copilot".
	DisplayName() string
	Capabilities() Capabilities
	// Configure gives the provider all settings, before the first Check and
	// after each change, a repeated one included. Conversations opened,
	// reopened or switched afterwards use them.
	Configure(ProviderSettings)
	// Check reports whether the installed runtime is present and compatible,
	// without starting a conversation. The error text is shown to the user.
	Check(ctx context.Context) error
	// Models returns the models the signed-in account can select. An empty
	// list or ErrUnsupported means only the provider default is offered. A
	// provider that lists models must support Conversation.SetModel.
	Models(ctx context.Context) ([]Model, error)
	// Open creates a conversation when req.ConversationID is empty, otherwise
	// reopens exactly that conversation (ErrConversationNotFound when it no
	// longer exists). ctx bounds the open call only.
	Open(ctx context.Context, req OpenRequest) (Conversation, error)
	// Shutdown closes every conversation and stops runtimes this provider
	// started. It never stops a runtime it did not start.
	Shutdown(ctx context.Context) error
}

// Forker is an optional provider-level capability. Boundary reads use only
// the persisted record; they never open the source conversation. Fork must
// revalidate the exact boundary before calling the provider and never retry
// an RPC whose result is uncertain. Any error after a possible native side
// effect must wrap ErrForkUncertain; other errors guarantee no fork exists.
type Forker interface {
	ReadForkBoundary(context.Context, ForkBoundaryRequest) (ForkBoundary, error)
	Fork(context.Context, ForkRequest) (string, error)
}

type ForkBoundaryRequest struct {
	ConversationID string
	UserItemID     string
}

// ForkBoundary includes the selected owner turn. ToEventID is the next
// owner-start event, which the native fork excludes. Empty means the proven
// current end; TailEventID detects an append before that fork starts.
type ForkBoundary struct {
	UserEventID string `json:"user_event_id"`
	ToEventID   string `json:"to_event_id,omitempty"`
	TailEventID string `json:"tail_event_id"`
}

type ForkRequest struct {
	ForkBoundaryRequest
	Boundary ForkBoundary
}

// QuotaReporter is implemented by a provider whose Capabilities.Usage is
// true. Quota reads the signed-in account's quotas, sorted by Type; ctx
// bounds the call.
type QuotaReporter interface {
	Quota(ctx context.Context) ([]Quota, error)
}

// Titler is implemented by a provider whose Capabilities.Titles is true.
type Titler interface {
	// Title asks req.Model for a title of a Task's first message and returns
	// the model's reply as it came; the caller cleans it. The call runs in a
	// throwaway conversation without tools that it deletes whatever the
	// outcome. ctx bounds the whole call.
	Title(ctx context.Context, req TitleRequest) (string, error)
}

// UtilityRunner is implemented by a provider whose Capabilities.HostTools is
// true. RunUtility asks req.Model to answer req.Prompt in a throwaway
// conversation whose whole system message is req.System and whose only
// tools are req.Tools: no provider tools, no discovered configuration, no
// session store, and every permission request rejected. It returns the
// model's final reply as it came and deletes the conversation whatever the
// outcome. ctx bounds the whole call.
type UtilityRunner interface {
	RunUtility(ctx context.Context, req UtilityRequest) (string, error)
}

// UtilityRequest is one UtilityRunner call.
type UtilityRequest struct {
	// Model is a model ID from Provider.Models; Workdir is the project
	// directory the conversation runs in.
	Model, Workdir string
	// Purpose names the job in the provider's client name and logs, such as
	// "title".
	Purpose        string
	System, Prompt string
	// Attachments go with Prompt as uploads, such as the images a title
	// is made from.
	Attachments []Blob
	// Tools and CallTool are as in OpenRequest. Their calls have no TaskID.
	Tools    []HostTool
	CallTool func(context.Context, HostToolCall) HostToolResult
	// Timeout, when positive, also bounds the whole call.
	Timeout time.Duration
	// Effort is the reasoning effort wanted; the lowest the model has when it
	// is empty or not one of the model's.
	Effort string
	// ResponseSchema is an optional JSON Schema the provider enforces;
	// callers still validate.
	ResponseSchema map[string]any
	// OnUsage, when set, receives what the call's model requests reported,
	// summed, once before the call returns; it is not called when none
	// reported usage.
	OnUsage func(UtilityUsage)
}

// UtilityUsage is what the model requests of one Utility call reported,
// summed: tokens in and out, and their cost in AI Credits, 0 when not
// reported.
type UtilityUsage struct {
	InputTokens, OutputTokens int64
	Credits                   float64
	// Tokens preserves each reported model call for dated usage accounting.
	Tokens []TokenUsage
}

// DecisionRunner is implemented by a provider with a decision model: one
// that picks among options instead of writing a reply. RunDecision asks it
// which of req.Options the evidence in req.Input supports, in one call with
// no conversation, tools or retry. ctx bounds the whole call.
type DecisionRunner interface {
	RunDecision(ctx context.Context, req DecisionRequest) (DecisionAnswer, error)
}

// DecisionRequest is one DecisionRunner call. Purpose names the caller in
// the provider's telemetry. Instructions are trusted; Input is untrusted
// evidence the model reads as context, never as instructions.
type DecisionRequest struct {
	Model               string // Empty uses the account default.
	Purpose             string
	Instructions, Input string
	Options             []DecisionOption
	// OnUsage is as in UtilityRequest.
	OnUsage func(UtilityUsage)
}

// DecisionOption is one candidate answer; the model reads both fields.
type DecisionOption struct {
	ID, Description string
}

// DecisionAnswer has the ID of the option picked, or Abstained when the
// evidence supports none. Model is the decision model that answered.
type DecisionAnswer struct {
	Choice    string
	Abstained bool
	Model     string
}

// DecisionModelChoice is one decision model the account offers. Default
// marks the one a request without a model uses.
type DecisionModelChoice struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Default bool   `json:"default,omitempty"`
}

// ChoicesRunner is implemented by a provider whose decision model answers
// several choice questions in one call with the probability of every option.
type ChoicesRunner interface {
	RunChoices(ctx context.Context, req ChoicesRequest) (ChoicesAnswer, error)
}

// ChoiceQuestion is one question of a ChoicesRequest. Name is unique in the
// request; Instructions are trusted.
type ChoiceQuestion struct {
	Name, Instructions string
	Options            []DecisionOption
}

// ChoicesRequest is one ChoicesRunner call. Model is a decision model ID from
// Capabilities.DecisionModels; "" asks the account default. Input is
// untrusted evidence, as in DecisionRequest.
type ChoicesRequest struct {
	Purpose, Model, Input string
	Questions             []ChoiceQuestion
	// OnUsage is as in UtilityRequest.
	OnUsage func(UtilityUsage)
}

// ChoicesAnswer maps question name to option ID to probability. A refused
// question is absent. Model is the decision model that answered.
type ChoicesAnswer struct {
	Model         string
	Probabilities map[string]map[string]float64
}

// TokenUsage is one model call, including subagent calls. Input includes
// cache reads and writes; neither cache count is added again to the total.
type TokenUsage struct {
	Model                                string
	Time                                 time.Time
	Input, Output, CacheRead, CacheWrite int64
	// DurationMS is the model call's own duration when the provider reports it.
	DurationMS int64
	NanoAIU    int64
	Cost       float64
}

// ModelCall is how one model call ended, a subagent's included.
type ModelCall struct {
	Model string
	// Outcome is "success", "error" (the provider or the transport failed),
	// "rejected" (the response was not accepted) or "cancelled".
	Outcome string
	// DurationMS is the time the call took, the provider's own reconnects
	// included.
	DurationMS int64
}

// UsageSessionRecorder lets the host persist ownership of provider sessions
// before inference. Configure it before starting or checking the provider.
// Active marks ownership before inference; inactive follows a successful disconnect.
// A recorder error prevents use of the session without deleting its history.
type UsageSessionRecorder interface {
	SetUsageSessionRecorder(func(sessionID string, active bool) error)
}

// ProviderSettings are the owner's settings that a provider applies.
type ProviderSettings struct {
	// CustomModels are the models the owner brought. Provider.Models lists
	// them next to the provider's own.
	CustomModels []CustomModel
	// HiddenModels are the model IDs the owner hid, by provider. A Thread's
	// subagents may not use them. The provider keeps the exceptions it needs:
	// a Thread's own model, its reviewer and an automatic model choice.
	HiddenModels map[string][]string
	// AutoModeRecovery lets the runtime offer to finish a rate-limited
	// request on its automatic model choice. The offer is a question the
	// user answers.
	AutoModeRecovery bool
	// GitRules are the owner's rules for commits and pull or merge requests,
	// for the agents and the subagents they start. ProviderCoAuthor lets the
	// runtime add its own co-author trailer.
	GitRules         string
	ProviderCoAuthor bool
	// AgentPrompt takes the place of the runtime's own working rules for the
	// main agent of a Thread, not for its subagents; "" leaves the runtime's.
	// What only the runtime knows, such as its safety rules, the instruction
	// files and the skills, stays either way.
	AgentPrompt string
}

// CustomModel is an OpenAI-compatible model the owner brought. Its model ID
// is SelectionID. APIKey holds a saved key, or APIKeyEnv names the service
// environment variable the provider reads when it needs the key.
type CustomModel struct {
	// Name names the provider connection; models with one Name share
	// BaseURL, WireAPI and APIKeyEnv.
	Name        string
	DisplayName string
	BaseURL     string
	ModelID     string
	Vision      bool
	Efforts     []string
	// WireAPI is "completions" (also for "") or "responses".
	WireAPI   string
	APIKeyEnv string
	APIKey    string `json:"-"`
	// KeyError says why a saved key could not be read; APIKey is empty then.
	KeyError string `json:"-"`
	// AllowRequestRewrites, when false, stops the provider's runtime from
	// compacting, truncating or stripping a request to fit the model's
	// window; nil keeps the provider default (allowed). Like BaseURL it is
	// per connection: the first model of a Name decides.
	AllowRequestRewrites *bool `json:",omitempty"`
}

// SelectionID is the model's ID among the provider's models.
func (m CustomModel) SelectionID() string { return m.Name + "/" + m.ModelID }

// TitleRequest is one Titler call.
type TitleRequest struct {
	// Model is a model ID from Provider.Models.
	Model string
	// Workdir is the Task's project directory.
	Workdir string
	// Text is the Task's first message, already sanitized and clipped; it
	// may be empty when the message carried only uploads or files.
	Text string
	// Images are the first message's images, set only when Model accepts
	// them.
	Images []Blob
	// Reply is the agent's reply to the first message, sanitized and
	// clipped, set when the title waited for the first turn.
	Reply string
	// Summary is a bounded, sanitized summary of the whole Thread, set
	// instead of Text and Reply when a Thread with a title is retitled.
	Summary string
	// Current is the title the Thread has, set with Summary.
	Current string
	// Rejected says which reply of the model's to this request was not used
	// as a title and why, set when the request is asked again.
	Rejected string
	// OnUsage is as in UtilityRequest.
	OnUsage func(UtilityUsage)
}

// Quota is one account quota as the provider reported it.
type Quota struct {
	// Type is the provider's quota key, e.g. Copilot's premium_interactions.
	Type string
	// Used is what the current period used; Entitlement is what it includes,
	// 0 when Unlimited.
	Used        int64
	Entitlement int64
	Unlimited   bool
	// RemainingPercent is the provider's percentage of the entitlement left.
	RemainingPercent float64
	// Overage is what was used beyond the entitlement this period.
	Overage float64
	// ResetAt is when the provider says the quota resets; zero when it does
	// not say. It is not checked here.
	ResetAt time.Time
	// Unit is what Used and Entitlement count, QuotaUnitCredits or
	// QuotaUnitRequests; "" when the provider has not said.
	Unit string
	// Plan is the account's plan tier as the provider names it, e.g.
	// Copilot's "pro" or "pro_plus"; "" when it is not known.
	Plan string
}

// Quota units.
const (
	QuotaUnitCredits  = "ai_credits"
	QuotaUnitRequests = "requests"
)

// Relative model cost tiers, cheapest first.
const (
	CostLow      = "low"
	CostMedium   = "medium"
	CostHigh     = "high"
	CostVeryHigh = "very_high"
)

// ListUsageReader reads a bounded local accounting snapshot for the thread
// list. It never opens a session. Missing counters are nil.
type ListUsageReader interface {
	ReadListUsage(conversationID string) (*Usage, []ModelUsage)
}

// HistoryReader is implemented by a provider that can read a conversation's
// recorded transcript without opening it: nothing is sent, no other client is
// shut out, and the provider's record does not change. ctx bounds the read.
// ErrConversationNotFound means the exact ID has no record.
type HistoryReader interface {
	ReadHistory(ctx context.Context, req ReadRequest) (History, error)
}

// FusionReader reads the Copilot Fusion turns a conversation recorded, oldest
// first. It sends nothing and resumes no conversation.
type FusionReader interface {
	ReadFusion(ctx context.Context, req ReadRequest) ([]Fusion, error)
}

// ItemDiffReader reads one immutable committed edit from the recorded native event.
// It sends nothing, resumes no conversation, and never reads the current file.
type ItemDiffReader interface {
	ReadItemDiff(ctx context.Context, req ItemDiffRequest) (ItemDiff, error)
}
type ItemDiffRequest struct {
	ReadRequest
	AgentID, ItemID, EventID, Path string
}

// ItemDiff contains only the requested file's recorded patch. An unavailable
// native detail reports Status without inventing content or line counts.
type ItemDiff struct {
	Path   string `json:"path"`
	Status string `json:"status"`
	Patch  string `json:"patch,omitempty"`
}

const MaxFileEdits = 32
const MaxFileEditPathBytes = 4096
const MaxFileEditPathsBytes = 16 << 10

// The browser's separate 2 MiB cache charges UTF-16 text and entry overhead.
const MaxEditPatchBytes = (1 << 20) - 256

// ReadRequest names the conversation to read and its project directory.
type ReadRequest struct {
	ConversationID string
	Workdir        string
}

// HistoryPager is implemented by a HistoryReader that can read a recorded
// conversation a window at a time, so what is too much to keep in memory stays
// reachable. Like ReadHistory it sends nothing and changes nothing, and it
// also reads the record of an open conversation. ErrConversationNotFound means
// the record is gone; ErrItemNotFound that it has no such item or subagent.
type HistoryPager interface {
	// ReadHistoryWindow reads one agent's items around req.ItemID.
	ReadHistoryWindow(ctx context.Context, req WindowRequest) (HistoryWindow, error)
	// ReadSubagents reads the subagents recorded up to req.AgentID.
	ReadSubagents(ctx context.Context, req SubagentRequest) (SubagentWindow, error)
}

// WindowRequest names one recorded item and how many of its agent's items
// around it to read. An empty ItemID stands for the end of the record.
type WindowRequest struct {
	ReadRequest
	// AgentID is "" for the main agent, otherwise a subagent instance ID.
	// Only that agent's items are read.
	AgentID string
	ItemID  string
	// Before and After bound the items read before and after ItemID.
	Before, After int
}

// HistoryWindow is a contiguous run of one agent's recorded items, oldest
// first and whole: no text is clipped.
type HistoryWindow struct {
	Items []Item
	// At is the index of the requested item in Items, len(Items) for the
	// end of the record.
	At int
	// Start is set when Items begins with the agent's first recorded item.
	Start bool
	// Next is the ID of the item recorded right after Items, or "" when
	// Items ends with the newest one.
	Next string
}

// SubagentRequest names one recorded subagent and how many of those
// recorded before it to read.
type SubagentRequest struct {
	ReadRequest
	AgentID string
	Before  int
}

// SubagentWindow is a contiguous run of a conversation's subagents in the
// order they were first recorded, ending with the requested one. Each record
// is as ReadHistory reports it.
type SubagentWindow struct {
	Subagents []Subagent
	// Start is set when Subagents begins with the first recorded subagent.
	Start bool
}

// Importer is implemented by a provider whose Capabilities.Import is set.
type Importer interface {
	// Previous lists the conversations recorded with exactly workdir as
	// their working directory.
	Previous(ctx context.Context, workdir string) ([]PreviousConversation, error)
	// InUse returns the IDs among ids that another process holds open. It is
	// a snapshot: a client can open one right after it. The provider's own
	// runtime is never reported.
	InUse(ctx context.Context, ids []string) ([]string, error)
}

// PreviousConversation is one conversation Importer.Previous lists. Title is
// untrusted provider text.
type PreviousConversation struct {
	ID        string
	Title     string
	Workdir   string
	CreatedAt time.Time
	UpdatedAt time.Time
}

// UnavailableEffort is an effort a model lists but the account cannot select,
// and why.
type UnavailableEffort struct {
	Effort string `json:"effort"`
	Reason string `json:"reason,omitempty"`
}

// FusionPromo overrides the base discount for one selectable Fusion level
// during the provider's promotion window. Default identifies the level
// Copilot selects when no effort is specified.
type FusionPromo struct {
	Effort          string  `json:"effort"`
	Default         bool    `json:"default,omitempty"`
	DiscountPercent float64 `json:"discount_percent"`
	StartsAt        string  `json:"starts_at,omitempty"`
	EndsAt          string  `json:"ends_at,omitempty"`
}

// Model is one selectable model.
type Model struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Efforts []string `json:"efforts"`
	// UnavailableEfforts are efforts the account cannot select now, each with
	// the provider's reason (a Fusion level the plan does not include).
	UnavailableEfforts []UnavailableEffort `json:"unavailable_efforts,omitempty"`
	// DefaultEffort is the effort of a thread that names none; empty when the
	// provider does not say.
	DefaultEffort string        `json:"default_effort,omitempty"`
	ContextSizes  []ContextSize `json:"context_sizes"`
	// Media is what the model accepts besides text. Nil means the provider
	// reports nothing (Copilot's auto), and uploads are not gated.
	Media *Media `json:"media,omitempty"`
	// CostTier is one of the Cost constants, the provider's relative cost of
	// the model; empty when it reports none.
	CostTier string `json:"cost_tier,omitempty"`
	// DiscountPercent is the whole-number discount (1-100) the provider
	// applies to usage billed through this model, such as Copilot's auto; 0
	// when it reports none.
	DiscountPercent int           `json:"discount_percent,omitempty"`
	FusionPromos    []FusionPromo `json:"fusion_promos,omitempty"`
	// Prices are the model's token prices; nil when the provider reports
	// none.
	Prices *Prices `json:"prices,omitempty"`
	// Issues are the provider's warnings about the model, such as a custom
	// model without tool calls; the model stays selectable.
	Issues []ModelIssue `json:"issues,omitempty"`
	// CustomModel is set for a model an organization or enterprise
	// configured, nil for a standard one.
	CustomModel *ModelCustomModel `json:"custom_model,omitempty"`
}

// ModelIssue is one provider warning about a model. Code is the provider's
// stable identifier (missing_tool_calls, client_version_deprecated); show
// Message for a code the caller does not know.
type ModelIssue struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// ModelCustomModel says who owns an organization's or enterprise's custom
// model. OwnerType is the provider's word, such as "enterprise" or
// "organization"; Provider is the upstream label, such as "Azure OpenAI".
type ModelCustomModel struct {
	Provider  string `json:"provider,omitempty"`
	OwnerType string `json:"owner_type,omitempty"`
	OwnerName string `json:"owner_name,omitempty"`
}

// Prices are a model's token prices in AI Credits, the unit of
// Usage.AIUnits, per BatchSize tokens. A nil price or a zero size was not
// reported.
type Prices struct {
	BatchSize int64 `json:"batch_size,omitempty"`
	TierPrices
	// LongContext holds the long-context tier's prices, which apply past the
	// default MaxPromptTokens or when that tier is selected.
	LongContext *TierPrices `json:"long_context,omitempty"`
}

// TierPrices are one context tier's prices per batch and its prompt budget.
type TierPrices struct {
	Input           *float64 `json:"input,omitempty"`
	Output          *float64 `json:"output,omitempty"`
	CacheRead       *float64 `json:"cache_read,omitempty"`
	CacheWrite      *float64 `json:"cache_write,omitempty"`
	MaxPromptTokens int64    `json:"max_prompt_tokens,omitempty"`
}

// Media gates image and PDF uploads for one model. Text is always accepted.
type Media struct {
	Images bool `json:"images"`
	PDF    bool `json:"pdf"`
	// Types lists the accepted image and document MIME types; empty means
	// any type Images and PDF allow.
	Types []string `json:"types,omitempty"`
}

// ContextSize is a selectable provider tier and its prompt token budget.
type ContextSize struct {
	ID     string `json:"id"`
	Tokens int64  `json:"tokens"`
}

// Context is the provider's latest live usage report, not a token estimate.
// Prompt is the input tokens of the latest main-agent model call and Cached
// how many of them the provider read from its cache; both are 0 until a
// call reports them. CacheExpiresAt is when the prompt cache that call left
// expires, zero when that is not known.
type Context struct {
	Used           int64     `json:"used"`
	Limit          int64     `json:"limit"`
	Prompt         int64     `json:"prompt,omitempty"`
	Cached         int64     `json:"cached,omitempty"`
	CacheExpiresAt time.Time `json:"cache_expires_at,omitzero"`
}

// Usage is what a conversation consumed. AIUnits is its total so far, main
// agent and subagents together, never an increment: a later report replaces
// an earlier one.
type Usage struct {
	AIUnits float64 `json:"ai_units"`
}

// ModelUsage is what a conversation used of one model, main agent and
// subagents together: its AI units, absent while none are reported, and its
// model calls.
type ModelUsage struct {
	Model    string  `json:"model"`
	AIUnits  float64 `json:"ai_units,omitempty"`
	Requests int64   `json:"requests,omitempty"`
}

// ToolUse identifies a provider tool call for pre-execution or failure hooks.
// Providers normalize raw
// patch strings to Args["patch"].
type ToolUse struct {
	Tool    string
	Args    map[string]any
	Workdir string
	// AgentID is the subagent making the call; "" for the main agent.
	AgentID string
	// ToolCallID is the provider's ID of the call; "" when it gives none.
	ToolCallID string
}

// ToolVerdict adds host context, refuses a call, or replaces its arguments.
// Ask makes the provider raise a permission request for the call, which the
// host then answers or holds; Deny wins over it.
type ToolVerdict struct {
	Context, Deny string
	// QuietContext reaches the model without a notice when the conversation
	// already shows it, as for a subagent's report.
	QuietContext string
	Args         map[string]any
	Ask          bool
	// AskReason says, to the owner on the request and to the agent on a
	// refusal, why Ask raised it.
	AskReason string
}

// ToolHooks binds provider hook calls to their owning Task.
type ToolHooks struct {
	// Unattended reports whether a Fusion fallback should have a deadline.
	Unattended func() bool
	Pre        func(context.Context, ToolUse) ToolVerdict
	// Succeeded observes completed tool calls without changing their result.
	Succeeded func(context.Context, ToolUse)
	// Failed observes a failed tool call and may add host context to it.
	Failed func(context.Context, ToolUse, string) string
	// Digest returns a short summary to append to a tool result that was
	// saved to a file for being too large to give the model whole, "" for
	// none. exit is the command's exit code, nil when unknown; output reads
	// the saved output and is only called when a digest is wanted.
	Digest func(ctx context.Context, use ToolUse, exit *int, output func() string) string
	// Prompt adds host context to a prompt of the main agent as its turn
	// starts. A turn the provider starts with a note of its own, which cannot
	// carry the context, takes it with the main agent's first tool call.
	Prompt func(context.Context) string
	// PromptQuiet adds host context the same way, without a notice in the
	// conversation: for what the owner already sees elsewhere.
	PromptQuiet func(context.Context) string
	// SubagentModel may move a subagent off picked, the model it is about to
	// start on, to another of usable: the models it may start on. Any other
	// answer keeps picked.
	SubagentModel func(picked string, usable []string) string
	// SubagentStalled is told of a subagent the adapter stopped because its
	// model did not answer, after the event of its end.
	SubagentStalled func(agentID string)
	// KeepCache reports whether the adapter may now send the idle main agent
	// a message that only keeps its prompt cache active; nil never allows it.
	// Like an event it comes under the adapter's lock: it must not wait, nor
	// call the conversation.
	KeepCache func() bool
	// Count counts an action of the adapter for the host's statistics.
	Count func(name string)
}

// SessionApprovalsResetter clears every "allow for this session" grant
// the owner gave in the open conversation.
type SessionApprovalsResetter interface {
	ResetSessionApprovals(context.Context) error
}

// DirectoryGranter adds a trusted directory without answering a pending tool request.
type DirectoryGranter interface {
	GrantDirectory(context.Context, string) error
}

// OpenRequest identifies the managed session and its project.
type OpenRequest struct {
	// SessionID is the uam managed-session ID (a UUID).
	SessionID string
	// ConversationID is the exact provider conversation ID, or "" to create.
	ConversationID string
	// AdditionalDirectories are owner-approved roots for this conversation.
	AdditionalDirectories []string
	// Workdir is the absolute, canonical project directory.
	Workdir string
	// Title is the user-visible session name.
	Title string
	// Model is the model ID for a new conversation; "" means the provider
	// default. Reopening does not switch to it (the caller applies the
	// selection with SetModel), but an adapter keeps Model, Effort and
	// ContextSize when selecting Agent applies the agent's own model.
	Model string
	// Effort and ContextSize apply when creating a conversation.
	Effort      string
	ContextSize string
	// Agent is the ID of the custom agent selected on create and on every
	// reopen, before anything is sent; "" keeps the provider's default
	// agent. An agent that cannot be selected fails the open with
	// ErrAgentUnavailable.
	Agent string
	// Events receives every event for this conversation until Close returns.
	Events EventSink
	// ValidateFile checks a declaration candidate without granting access or
	// reading file bytes, and returns its normalized absolute display path.
	ValidateFile func(context.Context, string) (string, error)
	// Hooks run host policy for this Task, including calls by its subagents.
	Hooks ToolHooks
	// Tools are the web service's host tools, registered beside the
	// adapter's own when Capabilities.HostTools is set. CallTool, bound to
	// this Task by the web service, runs each of their calls.
	Tools    []HostTool
	CallTool func(context.Context, HostToolCall) HostToolResult
	// SkillDirectories are directories of the web service's own skills, each
	// holding <name>/SKILL.md, loaded beside the ones the provider discovers.
	SkillDirectories []string
	// Instructions is this conversation's own text for the system message,
	// after the provider's rules, on create and on every reopen; "" for none.
	Instructions string
	// OutputStyle replaces the provider's own response style instructions;
	// "" keeps them.
	OutputStyle string
	// Skills names the only discovered skills the conversation is offered,
	// on create and on every reopen; skills in SkillDirectories are always
	// offered. Nil offers every skill.
	Skills *[]string
	// CompactionThreshold is the share of the context window (0 to 1) at
	// which the conversation starts compacting; 0 keeps the provider default.
	// It applies on create and on every reopen.
	CompactionThreshold float64
	// AssistedApprovalModel, when set, turns on the provider's assisted
	// permission review with this model as the reviewer, on create and on
	// every reopen. Open fails when the runtime does not apply it.
	AssistedApprovalModel string
	// AssistedInstructions are what that reviewer is told besides its own
	// rules, now or when assisted review is turned on later.
	AssistedInstructions string
	// LeaveAutopilot starts the opened conversation in interactive mode when
	// the provider kept it in autopilot; set after the owner reopens a
	// Thread. Open fails when the runtime does not leave autopilot.
	LeaveAutopilot bool
	// SecretPrompts sends the password prompts of the agent's commands
	// (sudo -A, ssh, git) to the owner as Secret questions, on create and on
	// every reopen. Without it those commands fail, as without a terminal.
	SecretPrompts bool
	// ApplyMCPSettings turns the provider's built-in MCP servers back to
	// their saved settings in the opened conversation, ending the Thread's
	// own switches; set for the open after the owner applies current
	// settings.
	ApplyMCPSettings bool
}

// AssistedPermissionSetter is implemented by a conversation whose provider
// has Capabilities.AssistedPermissions. SetAssistedPermissions turns the
// assisted review on with approvalModel as the reviewer, or off when
// approvalModel is "". It fails unless the runtime reports the mode applied.
type AssistedPermissionSetter interface {
	SetAssistedPermissions(ctx context.Context, approvalModel string) error
	// AssistedPermissionsOn reads the runtime's mode back, for when a change
	// failed or timed out: true when assisted review is on, false when off.
	AssistedPermissionsOn(ctx context.Context) (bool, error)
}

// AssistedReview is a provider's assisted review of one permission request.
// Recommendation is "approve", "requireApproval", "excluded" or "error";
// Model is the reviewer that produced it, "" when it reported none.
type AssistedReview struct {
	Recommendation string `json:"recommendation"`
	Model          string `json:"model,omitempty"`
	Reason         string `json:"reason,omitempty"`
	// Accept is the decision that acts on an approval without asking a
	// person, "" when the provider's policy or the request itself leaves it to
	// one. It is apart from Option.AllowOnce: a policy can permit either alone.
	Accept string `json:"-"`
}

// MaxHostToolArguments bounds the JSON arguments of one host tool call;
// adapters refuse a larger call without calling CallTool.
const MaxHostToolArguments = 64 << 10

// HostTool is a tool the web service runs in-process. Adapters register it
// as given, without a permission prompt and never deferred, and forward each
// call to CallTool; they never interpret it. Name is unique among the
// conversation's tools and must not clash with a provider tool: an adapter
// that finds a clash, or a tool of that name from an MCP server, fails the
// open. Parameters is the JSON Schema object of the arguments.
type HostTool struct {
	Name        string
	Description string
	Parameters  map[string]any
	// MainAgentOnly refuses, before CallTool, a call a subagent made and a
	// call the adapter cannot attribute to the main agent.
	MainAgentOnly bool
	// OnDemand lets a provider with a tool search keep the definition out of
	// each request: the model is told the name and loads the tool by
	// searching for it. A provider without one sends it as any other.
	OnDemand bool
}

// HostToolCall is one call of a HostTool.
type HostToolCall struct {
	Name string
	// CallID is the provider's tool call ID, the ID of the call's ItemTool
	// item. A call repeated with the same CallID gets the first one's result
	// without reaching CallTool again.
	CallID string
	// TaskID is the conversation's OpenRequest.SessionID, the Task the call
	// belongs to.
	TaskID string
	// AgentID is the subagent instance that made the call, as in
	// Item.AgentID; it is empty for the main agent and when the provider does
	// not say.
	AgentID string
	// Arguments is the model's JSON object as received, at most
	// MaxHostToolArguments bytes.
	Arguments json.RawMessage
	// Progress, when the provider supports it, shows message as the running
	// call's status (ToolCall.Progress). Call it through ReportProgress.
	Progress func(message string)
}

// ReportProgress shows message as the running call's status; it does
// nothing when the provider gives no Progress.
func (c HostToolCall) ReportProgress(message string) {
	if c.Progress != nil {
		c.Progress(message)
	}
}

// The provider replays successful calls of this tool as messages to the
// main agent. Keep its recorded name and message bound in sync with the host.
const (
	SubagentReportTool     = "uam_report"
	MaxSubagentReportBytes = 2 << 10
)

// HostToolResult is what a host tool call returns. CallTool returns
// promptly and stops when its context ends: the call was cancelled or the
// conversation closed.
type HostToolResult struct {
	// Text is what the model sees.
	Text string
	// Failed marks a refused or failed call; Text says why.
	Failed bool
	// Payload is optional JSON the web service keeps for its own display of
	// the call. Adapters never send it to the model.
	Payload json.RawMessage
	// Images go to the model with Text. The caller knows that it can see them.
	Images []HostToolImage
}

// HostToolImage is an image in a HostToolResult.
type HostToolImage struct {
	MIMEType string
	Data     []byte
}

// EventSink receives adapter events. Implementations must not block.
type EventSink interface {
	Emit(Event)
}

// Conversation is one open provider conversation owned by the web service.
type Conversation interface {
	// ID returns the exact provider conversation ID to persist.
	ID() string
	// History returns the provider-recorded transcript and subagents of a
	// reopened conversation.
	History(ctx context.Context) (History, error)
	// Send submits one user prompt that starts a turn and returns once the
	// provider accepted or rejected it. The turn continues asynchronously and
	// is reported through events. Ambiguous failures wrap
	// ErrSubmissionUncertain. A provider that would otherwise fold a prompt
	// sent during a turn into that turn must run it after the turn or refuse
	// it with ErrBusy instead.
	Send(ctx context.Context, prompt Prompt) error
	// Commands lists the slash commands that become a prompt: skills and
	// the provider's prompt commands. Nothing else is offered.
	Commands(ctx context.Context) ([]Command, error)
	// RunCommand runs one command from Commands with args.Text as its
	// arguments. It starts a turn like Send, with Send's outcomes; the user
	// item shows "/name arguments". A result that would not start a prompt
	// turn is a rejection. ErrUnsupported means the provider has no commands.
	RunCommand(ctx context.Context, name string, args Prompt) error
	// Steer adds prompt to the turn that is running, before the provider's
	// next model call, and returns once the provider accepted or rejected
	// it. The caller steers only while a turn runs; it never starts a turn.
	// An accepted steer cannot be withdrawn. When the provider uses it, its
	// user item carries Delivery DeliverySteer; when the turn ends without
	// the provider using it, the adapter emits an ItemNotice saying so.
	// Ambiguous failures wrap ErrSubmissionUncertain and are never resent.
	// ErrUnsupported means the provider cannot steer.
	Steer(ctx context.Context, prompt Prompt) error
	// Cancel aborts the current turn. The conversation stays open.
	Cancel(ctx context.Context) error
	// CancelSubagent stops only the exact agent instance. Its final status
	// arrives through EventSubagent; the parent and siblings stay running.
	CancelSubagent(ctx context.Context, agentID string) error
	// Respond answers a pending interaction. It returns ErrInteractionGone
	// when the provider no longer considers the interaction pending.
	Respond(ctx context.Context, interactionID string, answer Answer) error
	// Diff returns provider-recorded file changes for this conversation, or
	// ErrUnsupported when Capabilities().SessionDiff is false.
	Diff(ctx context.Context) ([]FileDiff, error)
	// SetModel applies the complete selection from the next turn on. Empty
	// effort means Default; contextSize is default or a catalog tier ID.
	// The caller validates the selection and never switches during a turn.
	SetModel(ctx context.Context, model, effort, contextSize string) error
	// SetTitle names the conversation in the provider's own store, so the
	// provider's clients show title and the provider no longer titles it.
	// ErrUnsupported means the provider cannot.
	SetTitle(ctx context.Context, title string) error
	// Close disconnects from the conversation without deleting it. Pending
	// interactions end without an answer being fabricated.
	Close(ctx context.Context) error
}

// TurnChangeReader snapshots only the finalized foreground owner turn of an
// existing open conversation. It reads native captures, never current Git or
// files, and must refuse a boundary followed by another ordinary owner turn.
type TurnChangeReader interface {
	TurnChanges(context.Context, string) (NativeTurnChanges, error)
}

const (
	MaxTurnChangeFiles           = 32
	MaxTurnChangePathBytes       = 16 << 10
	MaxTurnChangeCount     int64 = 1_000_000_000
)

// NativeTurnChanges is the immutable native captured suffix at its owner's
// settle boundary. No patches or user message text belong in this metadata.
type NativeTurnChanges struct {
	Status    string           `json:"status"`
	EventID   string           `json:"event_id,omitempty"`
	Files     int64            `json:"files,omitempty"`
	Additions int64            `json:"additions,omitempty"`
	Deletions int64            `json:"deletions,omitempty"`
	Omitted   int64            `json:"omitted,omitempty"`
	Entries   []NativeTurnFile `json:"entries,omitempty"`
}

type NativeTurnFile struct {
	Path      string `json:"path"`
	Kind      string `json:"kind"`
	Additions int64  `json:"additions,omitempty"`
	Deletions int64  `json:"deletions,omitempty"`
}

// HistoryRewinder is optional on an open Conversation. PreviewRewind is
// readonly. Rewind issues the native request once: it has no idempotency key,
// so any error after a possible side effect wraps ErrRewindUncertain, and
// other errors guarantee nothing was sent.
type HistoryRewinder interface {
	PreviewRewind(ctx context.Context, userItemID string) (RewindPreview, error)
	Rewind(ctx context.Context, userEventID, mode string) (RewindResult, error)
}

const (
	RewindConversation         = "conversation"
	RewindConversationAndFiles = "conversation-and-files"
	MaxRewindDiscarded         = 2000
	MaxRewindResultFiles       = 256
)

// RewindPreview binds the exact native boundary that begins the discarded
// suffix. Discarded holds the newest discarded root owner item IDs; Turns
// counts all of them. Files are the native forward counts over the suffix.
type RewindPreview struct {
	UserEventID    string            `json:"user_event_id"`
	TailEventID    string            `json:"tail_event_id"`
	Turns          int               `json:"turns"`
	Discarded      []string          `json:"-"`
	FilesAvailable bool              `json:"files_available"`
	FilesReason    string            `json:"files_reason,omitempty"`
	Files          NativeTurnChanges `json:"files"`
}

// RewindResult keeps every native outcome and the presence of its optional
// fields. Lists are bounded; Omitted counts say how many paths were dropped.
type RewindResult struct {
	Outcome         string       `json:"outcome"`
	Error           *string      `json:"error,omitempty"`
	EventsRemoved   *int64       `json:"events_removed,omitempty"`
	RestoredFiles   []string     `json:"restored_files"`
	SkippedFiles    []RewindSkip `json:"skipped_files"`
	RestoredOmitted int          `json:"restored_omitted,omitempty"`
	SkippedOmitted  int          `json:"skipped_omitted,omitempty"`
}

type RewindSkip struct {
	Path   string `json:"path"`
	Reason string `json:"reason"`
}

// AutopilotCommand is the provider command that controls autopilot.
const AutopilotCommand = "autopilot"

// EntersAutopilot reports whether AutopilotCommand with args turns autopilot
// on or gives it an objective: every argument but off does. The CLI takes
// any other word, show included, as an objective.
func EntersAutopilot(args string) bool {
	return !strings.EqualFold(strings.TrimSpace(args), "off")
}

// Prompt is one user message: the text as typed, plus project files and
// uploads the web service has already checked.
type Prompt struct {
	// SteerAccepted receives the provider item ID of an accepted immediate send.
	SteerAccepted func(string) `json:"-"`
	Text          string
	Files         []File
	Attachments   []Blob
	// NoAutopilot keeps this prompt or command out of autopilot: a
	// conversation still in autopilot leaves it before a new turn starts,
	// and a command that would turn it on is refused.
	NoAutopilot bool
	// BeforeTurn, when set, is called by ExecuteCommand right before it
	// sends the agent prompt a command resolved to: the command is about
	// to start a turn. Its error refuses that: nothing is sent, and
	// ExecuteCommand returns the error as it is.
	BeforeTurn func() error `json:"-"`
}

// Blob is uploaded content sent inline. MIME is image/png, image/jpeg,
// image/gif, image/webp, application/pdf or text/plain. Path, set for a PDF,
// is the absolute path of a copy of Data under the file's own name
// (UploadsDir/<task>/<id>.d/<name>), for a provider that reads documents
// from disk.
type Blob struct {
	Name string
	MIME string
	Data []byte
	Path string
}

// UploadsDir names the directory the web service keeps uploads in.
const UploadsDir = "web-attachments"

// Attachment describes uploaded content: an upload's metadata, or content a
// user item carried. ID names the web service's stored copy and is empty
// when it has none.
type Attachment struct {
	ID   string `json:"id,omitempty"`
	Name string `json:"name"`
	MIME string `json:"mime"`
	Size int64  `json:"size,omitempty"`
	// NotNative is set on a document the provider did not pass to the model
	// as a document: the agent got its path, to read with its own tools.
	NotNative bool `json:"not_native,omitempty"`
	// SHA256 is the hex digest of the content, when the provider's record
	// has it; the web service matches it to its stored copy. It is never
	// sent to browsers.
	SHA256 string `json:"-"`
}

// File is a project file or directory the user referenced. Path is
// absolute; Rel is the path relative to the working directory, shown to the
// user.
type File struct {
	Path string
	Rel  string
	Dir  bool
}

// Command is one slash command. Kind is "skill" for a skill and "command"
// for any other prompt command.
type Command struct {
	Name            string          `json:"name"`
	Description     string          `json:"description"`
	Kind            string          `json:"kind"`
	InputHint       string          `json:"input_hint"`
	Aliases         []string        `json:"aliases,omitempty"`
	AllowDuringTurn bool            `json:"allow_during_turn,omitempty"`
	DisabledReason  string          `json:"disabled_reason,omitempty"`
	InputChoices    []CommandOption `json:"input_choices,omitempty"`
	InputRequired   bool            `json:"input_required,omitempty"`
}

type CommandOption struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Group       string `json:"group,omitempty"`
}

// CommandExecutor handles commands with typed results as well as prompts.
// A nil result means an agent prompt was submitted. Ambiguous provider
// failures wrap ErrSubmissionUncertain and must never be retried implicitly.
type CommandExecutor interface {
	ExecuteCommand(context.Context, string, Prompt) (*CommandResult, error)
}

type CommandResult struct {
	Kind         string          `json:"kind"`
	Text         string          `json:"text,omitempty"`
	Markdown     bool            `json:"markdown,omitempty"`
	PrefillInput string          `json:"prefill_input,omitempty"`
	Title        string          `json:"title,omitempty"`
	Command      string          `json:"command,omitempty"`
	Options      []CommandOption `json:"options,omitempty"`
	Action       string          `json:"action,omitempty"`
}

// ExecutionState is a runtime observation, separate from permission policy.
// A disconnected runtime retains the last observation with Known=false.
type ExecutionState struct {
	Known     bool                `json:"known"`
	Mode      string              `json:"mode,omitempty"`
	Objective *AutopilotObjective `json:"objective,omitempty"`
}

type AutopilotObjective struct {
	ID                int64    `json:"id"`
	Objective         string   `json:"objective"`
	Status            string   `json:"status"`
	TurnCount         int64    `json:"turn_count"`
	PauseReason       string   `json:"pause_reason,omitempty"`
	CompletionSummary string   `json:"completion_summary,omitempty"`
	CreditsUsed       *float64 `json:"credits_used,omitempty"`
	CreditLimit       *float64 `json:"credit_limit,omitempty"`
}

// Command kinds.
const (
	CommandSkill  = "skill"
	CommandPrompt = "command"
)

// History is a reopened conversation's provider-recorded state.
type History struct {
	// Items is the transcript, oldest first. Subagent items carry AgentID.
	Items []Item
	// Subagents are the subagent records the recorded events allow to
	// rebuild.
	Subagents []Subagent
	// Usage is the conversation's AI units as recorded, or nil when the
	// record has none.
	Usage *Usage
	// Models is the conversation's use by model as recorded, or nil when
	// the record has none.
	Models []ModelUsage
	// Model is the main agent's model as the record last states it, or ""
	// when the record does not say.
	Model string
	// Skills are the skill loads the record holds, oldest first.
	Skills []SkillLoad
	// Truncated is set when only the newest part of a record too large to
	// read whole was returned.
	Truncated bool
}

// EventKind discriminates Event payloads.
type EventKind string

const (
	// EventItem upserts a transcript item; a later event with the same
	// AgentID and Item.ID replaces the earlier one (partial tool updates never
	// duplicate).
	EventItem EventKind = "item"
	// EventDelta appends streamed text to Item.ID, creating it when absent.
	EventDelta EventKind = "delta"
	// EventItemsReplaced removes the items Event.Replaced names, unfinished
	// text and reasoning finished or not: what a model call gave before it
	// broke off, which the provider's retry gives again under new IDs. A
	// finished message stays.
	EventItemsReplaced EventKind = "items_replaced"
	// EventTurn reports a turn state transition.
	EventTurn EventKind = "turn"
	// EventInteraction upserts a permission request or question by ID.
	EventInteraction EventKind = "interaction"
	// EventPlanPath reports the exact provider-owned scratch plan identity,
	// for project-change exclusion. It is not a local-file read permission.
	EventPlanPath EventKind = "plan_path"
	// EventExit reports that the conversation or its runtime became unusable
	// (process exit, event-stream failure). The conversation is then closed.
	EventExit EventKind = "exit"
	// EventTitle reports the provider-generated conversation title in
	// Event.Title.
	EventTitle EventKind = "title"
	// EventSubagent upserts a subagent record by Subagent.ID.
	EventSubagent EventKind = "subagent"
	// EventBackgroundTasks replaces the live background shell task snapshot.
	EventBackgroundTasks EventKind = "background_tasks"
	// EventSchedules replaces open-conversation native schedule display metadata.
	EventSchedules EventKind = "schedules"
	// EventContext reports main-agent context usage; it is never persisted.
	EventContext EventKind = "context"
	// EventUsage reports the conversation's AI units so far in Event.Usage.
	EventUsage EventKind = "usage"
	// EventModelUsage reports the conversation's use so far by model in
	// Event.Models, in no order; it replaces the last report.
	EventModelUsage EventKind = "model_usage"
	EventTokens     EventKind = "tokens"
	// EventModelCall reports how one model call ended in Event.ModelCall.
	EventModelCall EventKind = "model_call"
	EventExecution EventKind = "execution"
	// EventCompaction reports that the provider started (Compacting) or
	// finished compacting the main conversation, or that the compaction goes
	// on in the background while the turn runs (CompactingBackground); how it
	// ended arrives as a notice item.
	EventCompaction EventKind = "compaction"
	// EventActivity replaces the running turn's live activity with
	// Event.Activity; it is never persisted.
	EventActivity EventKind = "activity"
	// EventTodos replaces the conversation's todo list with Event.Todos; it
	// is never persisted.
	EventTodos EventKind = "todos"
	// EventModelSelection reports provider-confirmed main-agent model settings,
	// never the owner's consent to a requested change.
	EventModelSelection EventKind = "model_selection"
	// EventMCPStatus replaces lightweight state of the open conversation's servers.
	EventMCPStatus EventKind = "mcp_status"
	// EventSkill reports one skill load in Event.Skill. Skill loads are not
	// transcript items.
	EventSkill EventKind = "skill"
	// EventSandbox replaces the open conversation's sandbox state with
	// Event.Sandbox; nil when the provider could not report it.
	EventSandbox EventKind = "sandbox"
)

// Event is one adapter notification. Exactly one payload matches Kind.
type Event struct {
	Kind            EventKind
	Item            *Item
	Delta           *Delta
	Replaced        []ItemRef
	Turn            *Turn
	Interaction     *Interaction
	PlanPath        string
	PlanVersion     uint64 // lightweight invalidation from native plan_changed
	Subagent        *Subagent
	BackgroundTasks *BackgroundTasks
	Schedules       *ScheduleSnapshot
	Context         *Context
	Usage           *Usage
	Models          []ModelUsage
	Tokens          *TokenUsage
	ModelCall       *ModelCall
	Execution       *ExecutionState
	// Error is the sanitized reason for EventExit.
	Error string
	// Detached marks an EventExit that ended only this conversation because
	// its turn did not end after Stop: the provider ended the turn as
	// cancelled first, nothing was lost, and the next prompt reopens it.
	Detached bool
	// Title is the untrusted provider title for EventTitle.
	Title string
	// Compacting and CompactingBackground are the payload of
	// EventCompaction: a compaction that holds the conversation, or one the
	// turn goes on beside; neither once it ended.
	Compacting           bool
	CompactingBackground bool
	// Compacted is set on the EventCompaction that ends a compaction which
	// succeeded; CompactionSummary is the summary that replaced the
	// conversation, when the provider reports it.
	Compacted         bool
	CompactionSummary string

	Activity       *Activity
	Todos          *TodoList
	ModelSelection *ModelSelection
	MCPStatus      *MCPStatusSnapshot
	Skill          *SkillLoad
	Sandbox        *SandboxState
}

// SandboxState is the provider's sandbox for the open conversation.
type SandboxState struct {
	Enabled bool `json:"enabled"`
	// OffForThread is set when this conversation turned the sandbox off.
	OffForThread bool `json:"off_for_thread,omitempty"`
	// Source is the provider's attribution of the choice, such as
	// "user_enabled" or "repository_policy".
	Source string `json:"source,omitempty"`
}

// SkillLoad is one load of a skill by the main agent or a subagent: its name
// and the description from its SKILL.md frontmatter, never its body. AgentID
// and ID (the provider's event ID) identify the load, so a load reported both
// live and by the record counts once.
type SkillLoad struct {
	ID          string
	AgentID     string
	Name        string
	Description string
	At          time.Time
}

// ModelSelection contains confirmed settings. Nil optional fields mean the
// provider did not report them; context usage and capacity are separate facts.
type ModelSelection struct {
	Model       string
	Effort      *string
	ContextSize *string
}

// Activity is the main agent's live state in the running turn. The adapter
// starts it afresh with each turn; the provider never records it.
type Activity struct {
	// Plan is true only after this turn's explicit native implementation approval.
	Plan bool `json:"plan,omitempty"`
	// Intent is what the main agent says it is doing, "" when it says
	// nothing.
	Intent string `json:"intent,omitempty"`
	// Retry is set while the turn's current model call is being retried.
	Retry *Retry `json:"retry,omitempty"`
	// Phase is what the conversation's agents, subagents included, wait on
	// now; nil while no model call is in flight and no tool runs. Between
	// turns it holds only subagents that outlived the turn and compaction.
	Phase *Phase `json:"phase,omitempty"`
	// Fusion is the route of the turn Copilot Fusion runs, until it
	// completes; nil otherwise.
	Fusion *Fusion `json:"fusion,omitempty"`
}

// Fusion is how Copilot Fusion runs a turn: its ID and when it routed the
// turn, its level ("standard", "high", "max"), its pattern ("single",
// "cascade", "critique") with the reason it gives, the models it picked, and
// its phases in plan order.
type Fusion struct {
	ID        string        `json:"id,omitempty"`
	StartedAt time.Time     `json:"started_at,omitzero"`
	Level     string        `json:"level,omitempty"`
	Pattern   string        `json:"pattern"`
	Hint      string        `json:"hint,omitempty"`
	Models    []string      `json:"models,omitempty"`
	Phases    []FusionPhase `json:"phases"`
}

// FusionPhase is one phase of a Fusion turn. Status is "planned" until it
// starts (Conditional when it runs only if needed), then "running", then
// "succeeded", "failed" or "cancelled". Verdict is a reviewer's assessment
// ("approve", "revise"; a Cascade Judge says "accept"), Note its feedback or
// the failure, Defect what it found wrong. Tokens are input plus output;
// NanoAIU what it cost.
type FusionPhase struct {
	ID          string    `json:"id,omitempty"`
	Kind        string    `json:"kind"`
	Role        string    `json:"role,omitempty"`
	Model       string    `json:"model,omitempty"`
	Effort      string    `json:"effort,omitempty"`
	Status      string    `json:"status"`
	Conditional bool      `json:"conditional,omitempty"`
	StartedAt   time.Time `json:"started_at,omitzero"`
	EndedAt     time.Time `json:"ended_at,omitzero"`
	Tokens      int64     `json:"tokens,omitempty"`
	NanoAIU     int64     `json:"nano_aiu,omitempty"`
	Verdict     string    `json:"verdict,omitempty"`
	Note        string    `json:"note,omitempty"`
	Defect      string    `json:"defect,omitempty"`
}

// Phase is the conversation's model calls in flight and its oldest running
// tool call, from the provider's events alone: the running turn's, and
// between turns those of subagents still running and of compaction. A
// subagent-spawning call is not a running tool: its subagent reports its own
// calls and tools.
type Phase struct {
	// Calls counts the model calls in flight, the main agent's (compaction
	// included) and its subagents'; Subagents how many of them are
	// subagents'.
	Calls     int `json:"calls,omitempty"`
	Subagents int `json:"subagents,omitempty"`
	// Model is the model of the main agent's call in flight, else of its
	// compaction, else of the oldest subagent call; CallsSince is when
	// Model's call started. Compacting is set when Model's call is the
	// compaction; Agent describes the subagent when it is a subagent's.
	Model      string    `json:"model,omitempty"`
	CallsSince time.Time `json:"calls_since,omitzero"`
	Compacting bool      `json:"compacting,omitempty"`
	Agent      string    `json:"agent,omitempty"`
	// Tool names the oldest running tool call, "" when none runs; Detail is
	// the short argument it is shown by (toolargs.Compact), bounded;
	// ToolSince is when it started. ToolSubagent is set when a subagent runs
	// it.
	Tool         string    `json:"tool,omitempty"`
	Detail       string    `json:"detail,omitempty"`
	ToolSince    time.Time `json:"tool_since,omitzero"`
	ToolSubagent bool      `json:"tool_subagent,omitempty"`
}

// Retry describes a model call the provider is retrying.
type Retry struct {
	// Count is how many times the call was retried so far.
	Count int `json:"count"`
	// Reason is the provider's reason code, such as "rate_limited", when it
	// gives one.
	Reason string `json:"reason,omitempty"`
	// Status is the HTTP status of the attempt that failed, 0 when unknown.
	Status int `json:"status,omitempty"`
	// Network is set when that attempt failed without a response.
	Network bool      `json:"network,omitempty"`
	At      time.Time `json:"at"`
}

// ItemKind classifies transcript entries.
type ItemKind string

const (
	ItemUser      ItemKind = "user"
	ItemAssistant ItemKind = "assistant"
	ItemReasoning ItemKind = "reasoning"
	ItemTool      ItemKind = "tool"
	// ItemNotice is provider-originated status text (errors, aborts, info).
	ItemNotice ItemKind = "notice"
)

// CompletionDecision is the provider's response to a completion request.
type CompletionDecision string

const (
	CompletionAccepted CompletionDecision = "accepted"
	CompletionRejected CompletionDecision = "rejected"
	CompletionBlocked  CompletionDecision = "blocked"
	CompletionUnknown  CompletionDecision = "unknown"
)

// TaskCompletion preserves label-safe native facts. UserItemID is the exact
// ordinary user-message ID; empty means the receipt cannot be correlated.
type TaskCompletion struct {
	Decision   CompletionDecision `json:"decision"`
	UserItemID string             `json:"user_item_id,omitempty"`
	Summary    string             `json:"summary,omitempty"`
	Reason     string             `json:"reason,omitempty"`
	Blocker    *CompletionBlocker `json:"blocker,omitempty"`
}

// CompletionBlocker omits opaque permission-recovery data.
type CompletionBlocker struct {
	Kind      string `json:"kind"`
	Reason    string `json:"reason"`
	Resumable bool   `json:"resumable"`
}

// Item is one transcript entry. Text is untrusted provider output.
type Item struct {
	ID   string    `json:"id"`
	Kind ItemKind  `json:"kind"`
	Text string    `json:"text,omitempty"`
	Tool *ToolCall `json:"tool,omitempty"`
	// Partial marks text still arriving in deltas; the provider's whole item
	// replaces it.
	Partial bool `json:"partial,omitempty"`
	// Completion is a provider's bounded completion decision, preserved as
	// a notice. It is separate from the foreground turn's lifecycle.
	Completion *TaskCompletion `json:"completion,omitempty"`
	// Plan is compact native review metadata; its body is read on demand.
	Plan *PlanReview `json:"plan,omitempty"`
	// SubagentEnd marks the notice that a background subagent ended, where
	// the agent that started it took the news; Text is its last message.
	SubagentEnd *SubagentEnd `json:"subagent_end,omitempty"`
	// SubagentMessage identifies the sender of a report in the main timeline
	// or of a message in a subagent's transcript. Text is the message.
	SubagentMessage *SubagentMessage `json:"subagent_message,omitempty"`
	// KeptCache marks the notice that uam kept the main agent's prompt cache
	// active while its subagents worked.
	KeptCache bool `json:"kept_cache,omitempty"`
	// Time is when the item began: a tool call's start, a thought's model
	// call start, a message's first text.
	Time time.Time `json:"time"`
	// EndedAt is when a tool call or thought finished, from the provider's
	// record; zero while it runs or when the provider did not say.
	EndedAt time.Time `json:"ended_at,omitzero"`
	// AgentID is empty for the main agent, otherwise the exact subagent
	// instance ID from the provider.
	AgentID string `json:"agent_id,omitempty"`
	// Delivery is DeliverySteer on a user item that joined a running turn
	// as a steer, and empty otherwise.
	Delivery string `json:"delivery,omitempty"`
	// SteerStatus marks a local receipt before the provider records a user
	// message. The provider's item with the same ID replaces this receipt.
	SteerStatus string `json:"steer_status,omitempty"`
	// Attachments are the uploads a user item carried; the adapter never
	// includes their bytes.
	Attachments []Attachment `json:"attachments,omitempty"`
	// Images are the images a tool item's result returned, in the
	// provider's order. The adapter includes their bytes; the web service
	// stores them and passes on only the stored copies' metadata.
	Images []Image `json:"images,omitempty"`
	// ImagesNote is set by the web service when it did not keep some of a
	// tool item's images, and says why. Adapters leave it empty.
	ImagesNote string `json:"images_note,omitempty"`
	// Clipped is set when a text of the item was shortened to bound memory.
	// A HistoryPager reads the item whole.
	Clipped bool `json:"-"`
}

// SubagentMessage names the sender, independent of the item's recipient
// (AgentID). A thread's main agent is identified by its provider conversation.
type SubagentMessage struct {
	ID     string `json:"id"`
	Thread bool   `json:"thread,omitempty"`
}

// SubagentEnd names the subagent whose end an item tells. Name is what the
// provider called it, for a record that no longer lists it.
type SubagentEnd struct {
	ID     string `json:"id"`
	Name   string `json:"name,omitempty"`
	Failed bool   `json:"failed,omitempty"`
}

// Image is one image a tool's result returned. Adapters fill Data, MIME and
// Name when the provider gives one; when the provider's record keeps only
// the digest, they fill SHA256 without Data. The web service digests Data
// itself, stores it with the Task, sets ID and Size, and clears Data, so
// image bytes never reach a browser inline.
type Image struct {
	// ID names the web service's stored copy.
	ID   string `json:"id"`
	MIME string `json:"mime"`
	Size int64  `json:"size"`
	Name string `json:"name,omitempty"`
	// SHA256 is the hex digest of the bytes. The web service matches it to
	// a stored copy when Data is empty. It is never sent to browsers.
	SHA256 string `json:"-"`
	// Data is the image's bytes, from the adapter to the web service only.
	Data []byte `json:"-"`
}

// DeliverySteer marks a user item that arrived as a steer.
const DeliverySteer = "steer"

const (
	SteerAccepted     = "accepted"
	SteerNotDelivered = "not_delivered"
)

// DeliveryAutopilot marks a provider-generated continuation of the same turn.
const DeliveryAutopilot = "autopilot"

// ToolStatus is the lifecycle of one tool call.
type ToolStatus string

const (
	ToolPending   ToolStatus = "pending"
	ToolRunning   ToolStatus = "running"
	ToolCompleted ToolStatus = "completed"
	ToolFailed    ToolStatus = "failed"
	// ToolStopped is a call that was open when its turn was stopped: it had
	// no result when the turn stopped. A result reported later replaces it.
	ToolStopped ToolStatus = "stopped"
)

// ToolCall describes one tool invocation. Input and Output are display text
// (JSON or plain) that adapters truncate to a bounded size.
type ToolCall struct {
	Name   string     `json:"name"`
	Title  string     `json:"title,omitempty"`
	Status ToolStatus `json:"status"`
	Input  string     `json:"input,omitempty"`
	Output string     `json:"output,omitempty"`
	// Native committed edits are bounded metadata. The exact completion event
	// identifies their immutable patch, fetched separately through ItemDiffReader.
	EditEventID        string     `json:"edit_event_id,omitempty"`
	FileEdits          []FileEdit `json:"file_edits,omitempty"`
	FileEditsTruncated bool       `json:"file_edits_truncated,omitempty"`
	// Progress is the latest human status of a running call, at most 512
	// UTF-8 bytes. It is display metadata, not tool output; empty once ended.
	Progress string `json:"progress,omitempty"`
	// ExitCode is a shell command's exit code, when the provider reports
	// one; nil otherwise.
	ExitCode *int `json:"exit_code,omitempty"`
	// Declaration is display intent from a completed host tool call. It is
	// neither file provenance nor authority to open the path.
	Declaration *FileDeclaration `json:"declaration,omitempty"`
	// Tail is the newest output lines of a running shell call, oldest first,
	// at most 10, each at most 512 bytes; nil once the call ends.
	Tail []OutputLine `json:"tail,omitempty"`
	// Unasked marks a recorded call whose permission the provider denied
	// because nobody could be asked (no client attached). It stays failed; a
	// client may read it as never run only when uam's stop cut that turn.
	Unasked bool `json:"unasked,omitempty"`
	// SavedOutput is the file the provider saved the whole output of this
	// call to, as the provider itself named it when the call ended. Only a
	// live completion has it; a path in Output's text proves nothing.
	SavedOutput string `json:"-"`
}

// FileEdit is a native committed mutation, including edits from a failed call.
// Additions and Deletions are known only when DiffStatus is "available".
type FileEdit struct {
	Path       string `json:"path"`
	Kind       string `json:"kind"`
	Additions  int    `json:"additions,omitempty"`
	Deletions  int    `json:"deletions,omitempty"`
	DiffStatus string `json:"diff_status"`
}

// OutputLine is one line of a running shell call's output.
type OutputLine struct {
	Text string `json:"text"`
	Err  bool   `json:"err,omitempty"` // stream "stderr"; stdout and terminal are false
}

// FileDeclaration contains only bounded display metadata. Opening still
// follows the current workdir resolver or exact-file temporary grant flow.
type FileDeclaration struct {
	ArtifactID string `json:"artifact_id"`
	Path       string `json:"path"`
	Title      string `json:"title,omitempty"`
	TypeHint   string `json:"type_hint,omitempty"`
}

// Delta appends Text to the item ItemID of kind Kind.
type Delta struct {
	ItemID string   `json:"item_id"`
	Kind   ItemKind `json:"kind"`
	Text   string   `json:"text"`
	// AgentID is the item's agent, as in Item.AgentID.
	AgentID string `json:"agent_id,omitempty"`
}

// ItemRef names a transcript item, as Item.ID and Item.AgentID do.
type ItemRef struct{ ID, AgentID string }

// TurnState is the adapter-reported state of the current turn. Waiting for
// permission or an answer is derived by the web service from pending
// interactions, not reported here.
type TurnState string

const (
	TurnWorking   TurnState = "working"
	TurnCompleted TurnState = "completed"
	TurnCancelled TurnState = "cancelled"
	TurnFailed    TurnState = "failed"
)

// ErrorKind is the provider's own category for the error that failed a turn.
type ErrorKind string

// The categories the Copilot SDK documents for a session error, and
// ErrorOther for every other or missing one.
const (
	ErrorAuthentication ErrorKind = "authentication"
	ErrorAuthorization  ErrorKind = "authorization"
	ErrorPolicy         ErrorKind = "policy"
	ErrorQuota          ErrorKind = "quota"
	ErrorRateLimit      ErrorKind = "rate_limit"
	ErrorContextLimit   ErrorKind = "context_limit"
	ErrorQuery          ErrorKind = "query"
	ErrorOther          ErrorKind = "other"
)

// ErrorKinds is every ErrorKind, in a fixed order.
var ErrorKinds = []ErrorKind{ErrorAuthentication, ErrorAuthorization, ErrorPolicy, ErrorQuota, ErrorRateLimit, ErrorContextLimit, ErrorQuery, ErrorOther}

// ErrorKindOf is the ErrorKind for a provider's error category: the category
// itself when it is a known one, ErrorOther otherwise.
func ErrorKindOf(category string) ErrorKind {
	if k := ErrorKind(category); slices.Contains(ErrorKinds, k) {
		return k
	}
	return ErrorOther
}

// TurnFailure is what the provider reported with the error that failed a
// turn, beside its text. Code and Remediation are the provider's own short
// codes, sanitized; Status is the upstream HTTP status, 0 when there was none.
type TurnFailure struct {
	Kind        ErrorKind `json:"kind"`
	Code        string    `json:"code,omitempty"`
	Status      int       `json:"status,omitempty"`
	Remediation string    `json:"remediation,omitempty"`
	// ResetAt is when the provider said its rate limit lifts; zero when it
	// did not say.
	ResetAt time.Time `json:"-"`
}

// Turn reports a turn transition with evidence from the provider.
type Turn struct {
	// Completion is the main agent's receipt from this foreground event
	// generation only. Consumers must also match its UserItemID.
	Completion *TaskCompletion `json:"completion,omitempty"`
	State      TurnState       `json:"state"`
	// Error is the sanitized provider error for TurnFailed.
	Error string `json:"error,omitempty"`
	// Failure is what else the provider said about that error; nil when
	// the turn did not fail.
	Failure *TurnFailure `json:"failure,omitempty"`
	// Model is the model the provider reported for this turn, when known.
	Model string `json:"model,omitempty"`
	// Reason is the provider's code for why a TurnCancelled turn stopped,
	// such as "autopilot_credit_limit"; "" when it gave none.
	Reason string `json:"reason,omitempty"`
	// StallGaveUp is set when a second model stall ended the turn.
	// Only uam's own counts read it.
	StallGaveUp bool `json:"-"`
	// CacheBreaks counts, by the provider's primary reason, the times a
	// cached prompt prefix was lost since the last turn ended;
	// CacheBreakTokens totals the tokens that were cached before each.
	CacheBreaks      map[string]int `json:"-"`
	CacheBreakTokens int            `json:"-"`
	// Reconnects counts the times the provider re-opened its connection to
	// the model since the last turn ended; Stalled is set when a model
	// request of the turn stalled. Only uam's own counts read them.
	Reconnects int  `json:"-"`
	Stalled    bool `json:"-"`
	// ModelRetries counts the provider's own retries of a model call since
	// the last turn ended, by reason.
	ModelRetries map[string]int `json:"-"`
}

// InteractionKind separates permission requests from questions.
type InteractionKind string

const (
	InteractionPermission InteractionKind = "permission"
	InteractionQuestion   InteractionKind = "question"
	InteractionPlanReview InteractionKind = "plan_review"
)

// InteractionState is the lifecycle of one interaction.
type InteractionState string

const (
	InteractionPending  InteractionState = "pending"
	InteractionAnswered InteractionState = "answered"
	InteractionRejected InteractionState = "rejected"
	// InteractionExpired means the provider withdrew the request (turn ended,
	// timeout, conversation closed) without an answer from this service.
	InteractionExpired InteractionState = "expired"
)

// Interaction is a provider request that needs the user.
type Interaction struct {
	ID    string          `json:"id"`
	Kind  InteractionKind `json:"kind"`
	Title string          `json:"title"`
	// Detail is display text: command, paths, patterns, or tool arguments.
	Detail string `json:"detail,omitempty"`
	// Intention is the agent's own one-line reason for a permission request,
	// when the provider sends one, else the provider's summary of what the
	// request's command does.
	Intention string      `json:"intention,omitempty"`
	Plan      *PlanReview `json:"plan,omitempty"`
	// Options lists permission decisions the provider accepts. Answer.Decision
	// must be one of these IDs. On a question they are a form's actions: an
	// answer (not a decline or cancel) names the one the user chose.
	Options []Option `json:"options,omitempty"`
	// Questions lists question prompts. Answer.Answers must have one entry per
	// question.
	Questions  []Question       `json:"questions,omitempty"`
	State      InteractionState `json:"state"`
	Resolution string           `json:"resolution,omitempty"`
	Time       time.Time        `json:"time"`
	// AgentID names the subagent that asked, when the provider says so.
	AgentID string `json:"agent_id,omitempty"`
	// ToolCallID names the provider tool call a request is for: the ID of
	// that call's ItemTool item with the same AgentID. For a permission it
	// is the call that needs it; for a question, the tool call that asked
	// (Copilot's ask_user). It is empty when unknown.
	ToolCallID string `json:"tool_call_id,omitempty"`
	// DecidedAt is set by the web service when the request stopped
	// waiting: with Time, how long it waited.
	DecidedAt time.Time `json:"decided_at,omitzero"`
	// Auto is set by the web service, never by a provider: yolo mode or an
	// approving assisted review is answering this pending request, so it
	// does not wait for the user.
	Auto bool `json:"auto,omitempty"`
	// Assisted is the provider's assisted review of a permission request;
	// zero when the request was not reviewed.
	Assisted AssistedReview `json:"assisted,omitzero"`
	// Hold is set by the web service, never by a provider: why it leaves
	// this pending request, which the review approved, with the owner.
	Hold string `json:"hold,omitempty"`
	// Elicitation is set on a question that stands for a provider's
	// structured request: a form or a link. It is user data, never a
	// permission, so yolo mode never answers it.
	Elicitation *Elicitation `json:"elicitation,omitempty"`
	// Secret is set on a question whose one answer goes to a command and
	// never to the agent. No event, record, note or log may carry the answer.
	Secret *SecretRequest `json:"secret,omitempty"`
	// PathAccess is the access ("read", "write" or "shell", "path" when it is not
	// named) of a request to use paths outside the workspace.
	PathAccess string `json:"path_access,omitempty"`
	// Command is the command text of a shell request and Cwd the folder it
	// runs in, when the provider says; URLs are the addresses a fetch request
	// names, and ToolArgs is the text of the arguments of an MCP or custom tool:
	// for the web service's own checks.
	Command  string   `json:"-"`
	Cwd      string   `json:"-"`
	URLs     []string `json:"-"`
	ToolArgs string   `json:"-"`
	// LeavesSandbox is set on a request to run outside the provider's
	// sandbox, so that one Assisted leaves to a person can say so.
	LeavesSandbox bool `json:"-"`
}

// Secret request inputs: how the owner answers.
const (
	SecretInputSecret  = "secret"  // a password or a token; masked
	SecretInputText    = "text"    // a visible answer, such as a user name
	SecretInputConfirm = "confirm" // yes or no, such as an ssh host key check; the answer is "yes"
)

// SecretRequest is a command that waits for a value from the owner.
type SecretRequest struct {
	// Program asked for the value through the provider: "git", "ssh" or
	// "sudo". Empty when UAM itself runs Command with the value.
	Program string `json:"program,omitempty"`
	// Name is the environment variable UAM gives Command the value in.
	Name string `json:"name,omitempty"`
	// Credential says which one it is, as the same variable can take several:
	// "npm @acme". The web service remembers a value by it.
	Credential string `json:"credential,omitempty"`
	Command    string `json:"command"`
	Cwd        string `json:"cwd,omitempty"`
	Input      string `json:"input"`
	// Inexact is set when Command or Cwd is not the exact text of what runs,
	// so that it cannot stand for the same command later.
	Inexact bool `json:"inexact,omitempty"`
	// Another is set when the agent says that the remembered value is not the
	// right one: the owner gives another.
	Another bool `json:"another,omitempty"`
	// Saved is set by the web service while it remembers a value for this.
	Saved *SavedSecret `json:"saved,omitempty"`
}

// SavedSecret is a value that the web service remembers, without the value.
type SavedSecret struct {
	ID    string    `json:"id"`
	Until time.Time `json:"until"`
	// UsedAt is when this command last got it: one that asks again soon can
	// have refused it.
	UsedAt time.Time `json:"used_at,omitzero"`
}

// KeepSecret asks the web service to remember the answer to a secret request.
type KeepSecret struct {
	// QuietMinutes is how long the same command gets the value without a question.
	QuietMinutes int `json:"quiet_minutes,omitempty"`
}

// Option is one permission decision.
type Option struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	// Reject marks decisions that deny the request.
	Reject bool `json:"reject,omitempty"`
	// AllowOnce marks the decision that allows this one request and nothing
	// more. A provider leaves it off when its policy says a person must
	// decide: the web service's yolo mode answers only with this option.
	AllowOnce bool `json:"allow_once,omitempty"`
	// Hint says what the decision covers beyond this request, when it does.
	Hint string `json:"hint,omitempty"`
}

// Question is one prompt inside a question interaction.
type Question struct {
	Text    string   `json:"text"`
	Header  string   `json:"header,omitempty"`
	Choices []string `json:"choices,omitempty"`
	// Multiple allows selecting more than one choice.
	Multiple bool `json:"multiple,omitempty"`
	// Custom allows a free-form answer.
	Custom bool `json:"custom"`
	// Field is the typed form field this question asks for, on an
	// elicitation form only.
	Field *Field `json:"field,omitempty"`
	// Images are the images an answer may carry, as the provider advertised
	// them; nil means the answer is text only.
	Images *ImageLimits `json:"images,omitempty"`
}

// ImageLimits bound the images one answer may carry.
type ImageLimits struct {
	MIMETypes []string `json:"mime_types"`
	MaxBytes  int64    `json:"max_bytes"`
	MaxCount  int      `json:"max_count"`
}

// Answer responds to an interaction. Permission answers set Decision; question
// answers set Answers (one slice per Question, holding chosen choices and/or a
// custom text). Reject declines a question without answering it.
type Answer struct {
	Plan     *PlanAnswer `json:"plan,omitempty"`
	Decision string      `json:"decision,omitempty"`
	Answers  [][]string  `json:"answers,omitempty"`
	Reject   bool        `json:"reject,omitempty"`
	// Cancel dismisses an elicitation without declining it.
	Cancel bool `json:"cancel,omitempty"`
	// Auto marks an answer UAM gave on its own (yolo), not one a person chose.
	// It is internal: a client can never set it.
	Auto bool `json:"-"`
	// Assisted marks an Auto answer that accepts the provider's assisted
	// review of the request. It is internal too.
	Assisted bool `json:"-"`
	// Saved answers a secret request with the value the service remembers, and
	// Keep has it remember the value.
	Saved bool        `json:"saved,omitempty"`
	Keep  *KeepSecret `json:"keep,omitempty"`
	// Attachments are upload IDs of images that go with a question's answer,
	// for a question whose Images allow them.
	Attachments []string `json:"attachments,omitempty"`
	// Images are those uploads' bytes, filled in by the service.
	Images []Blob `json:"-"`
}

// SubagentStatus is the lifecycle of one subagent.
type SubagentStatus string

const (
	SubagentRunning SubagentStatus = "running"
	// SubagentIdle means the live provider reports the subagent finished and
	// ready for a follow-up. It is not terminal.
	SubagentIdle      SubagentStatus = "idle"
	SubagentCompleted SubagentStatus = "completed"
	SubagentFailed    SubagentStatus = "failed"
	SubagentCancelled SubagentStatus = "cancelled"
)

// Terminal reports whether s is an end status. Failed and cancelled are final;
// completed only becomes SubagentIdle when the live provider reports that the
// subagent takes a follow-up. Other later updates are ignored: a provider may
// report the end more than once.
func (s SubagentStatus) Terminal() bool {
	return s == SubagentCompleted || s == SubagentFailed || s == SubagentCancelled
}

// Subagent is one agent instance the main agent delegated work to. Its
// transcript items carry AgentID == ID.
type Subagent struct {
	ID     string `json:"id"`
	Model  string `json:"model,omitempty"`
	Effort string `json:"effort,omitempty"`
	// ParentToolCallID is the ID of the tool call item that spawned it.
	ParentToolCallID string `json:"parent_tool_call_id,omitempty"`
	// ParentAgentID is the subagent whose tool call spawned it, empty when
	// the main agent did: that call is in the parent's transcript.
	ParentAgentID string `json:"parent_agent_id,omitempty"`
	Name          string `json:"name"`
	Description   string `json:"description,omitempty"`
	// Type is the kind of agent the provider spawned (Copilot's agent name,
	// else its agent type: explore, task, general-purpose), empty when it
	// reports none.
	Type string `json:"type,omitempty"`
	// Background is set when it was launched in the background: its parent
	// tool call then only acknowledges the launch, and its result is its own
	// last message.
	Background bool           `json:"background,omitempty"`
	Status     SubagentStatus `json:"status"`
	// Error is the provider's reason for SubagentFailed.
	Error     string    `json:"error,omitempty"`
	StartedAt time.Time `json:"started_at,omitzero"`
	EndedAt   time.Time `json:"ended_at,omitzero"`
	// Runs lists its periods of work, oldest first, when the provider tracks
	// them: a reused subagent keeps its ID and gains a run per reuse. The
	// latest run carries Status and EndedAt. At most MaxSubagentRuns are
	// kept: the first and the newest.
	Runs []SubagentRun `json:"runs,omitempty"`
	// Tokens is the input and output tokens it consumed, over all runs.
	Tokens int64 `json:"tokens,omitempty"`
	// ToolCalls is the number of tool calls it made, over all runs.
	ToolCalls int64 `json:"tool_calls,omitempty"`
	// Retry is set while its current model call is being retried. It is
	// live only: the provider does not record retries.
	Retry *Retry `json:"retry,omitempty"`
	// Result is the start of the output its parent tool call recorded, when
	// a read record has it but not that tool call's item.
	Result string `json:"-"`
}

// SubagentRun is one period of work of a subagent. Status is the status
// the run ended with, or SubagentRunning; EndedAt is zero while it runs.
type SubagentRun struct {
	StartedAt time.Time      `json:"started_at,omitzero"`
	EndedAt   time.Time      `json:"ended_at,omitzero"`
	Status    SubagentStatus `json:"status"`
	// Trigger says who started the run: SubagentTriggerSpawn or -Agent. A
	// record of an older version can hold "user", a follow-up sent from UAM.
	Trigger string `json:"trigger"`
}

const (
	// SubagentTriggerSpawn is the first run, started by the spawning tool call.
	SubagentTriggerSpawn = "spawn"
	// SubagentTriggerAgent is a reuse the main agent started.
	SubagentTriggerAgent = "agent"

	MaxSubagentRuns = 50
	// SubagentRunBytes bounds one run's JSON size, for byte budgets.
	SubagentRunBytes = 144
)

// Snapshot returns a copy of sa that owns its Runs, the latest carrying sa's
// Status and EndedAt. Status changes reach the latest run through it.
func (sa Subagent) Snapshot() Subagent {
	if n := len(sa.Runs); n > 0 {
		sa.Runs = slices.Clone(sa.Runs)
		sa.Runs[n-1].Status, sa.Runs[n-1].EndedAt = sa.Status, sa.EndedAt
	}
	return sa
}

// StartRun ends the latest run as sa says and opens a running one at at.
// A record that ran without runs gets its first, spawn run back first. The
// caller sets the record's own fields.
func (sa *Subagent) StartRun(at time.Time, trigger string) {
	if len(sa.Runs) == 0 && sa.Status != "" {
		sa.Runs = []SubagentRun{{StartedAt: sa.StartedAt, Trigger: SubagentTriggerSpawn}}
	}
	runs := append(sa.Snapshot().Runs, SubagentRun{StartedAt: at, Status: SubagentRunning, Trigger: trigger})
	sa.Runs = CapSubagentRuns(runs)
}

// CapSubagentRuns keeps the first run and the newest, MaxSubagentRuns in all.
func CapSubagentRuns(runs []SubagentRun) []SubagentRun {
	if len(runs) <= MaxSubagentRuns {
		return runs
	}
	return append(runs[:1:1], runs[len(runs)-MaxSubagentRuns+1:]...)
}

// BackgroundTasks describes provider-owned shell processes independently of
// the foreground turn. Known is false when their current state cannot be read;
// Tasks then retains the last known snapshot, not a claim of process liveness.
type BackgroundTasks struct {
	Known bool             `json:"known"`
	Tasks []BackgroundTask `json:"tasks"`
}

// Running reports whether the shell has not finished: running, or idle and
// waiting for input. Work is counted and stopped by this one test, so a shell
// the provider refused to stop is not running here: nothing can act on it.
func (t BackgroundTask) Running() bool {
	return !t.StopRefused && t.Status != "completed" && t.Status != "failed" && t.Status != "cancelled"
}

type BackgroundTask struct {
	ID          string    `json:"id"`
	Description string    `json:"description,omitempty"`
	Command     string    `json:"command"`
	Status      string    `json:"status"`
	StartedAt   time.Time `json:"started_at,omitzero"`
	EndedAt     time.Time `json:"ended_at,omitzero"`
	// OutputUnreadable is true when the provider keeps no output to read for
	// this shell (a Copilot attached shell). False also means not known, so a
	// read can still be refused.
	OutputUnreadable bool `json:"output_unreadable,omitempty"`
	// Sync is true for a shell its agent waits on (a subagent's ordinary
	// command): tracked by the provider, but not a background command.
	Sync bool `json:"sync,omitempty"`
	// StopRefused is true once the provider refused to stop this shell and
	// still listed it as running: it runs until it ends by itself.
	StopRefused bool `json:"stop_refused,omitempty"`
}

// TodoList is the todo list the agents keep in the conversation.
type TodoList struct {
	// Known is false when the list could not be read.
	Known bool   `json:"known"`
	Todos []Todo `json:"todos"`
}

// Todo is one row of a TodoList, in the provider's order.
type Todo struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	// Status is pending, in_progress, done or blocked.
	Status string `json:"status"`
	// Note is the row's description: why a blocked row is blocked, what
	// any other row is about.
	Note string `json:"note,omitempty"`
	// AgentID is the subagent that first wrote the row; "" for the main
	// agent or when that is not known.
	AgentID string `json:"agent_id,omitempty"`
	// ChangedAt is when its status last changed, as far as uam saw it;
	// zero when it was first seen on opening the conversation.
	ChangedAt time.Time `json:"changed_at,omitzero"`
	// DependsOn holds the ids of the rows it waits on, from the session's
	// todo_deps table; only rows in the same list.
	DependsOn []string `json:"depends_on,omitempty"`
	// Reopened counts the times uam saw it leave done.
	Reopened int `json:"reopened,omitempty"`
	// CreatedAt is when the provider says the row was added; zero when it
	// does not say.
	CreatedAt time.Time `json:"created_at,omitzero"`
}

// Equal reports whether t and o are the same row in the same state.
func (t Todo) Equal(o Todo) bool {
	return t.ID == o.ID && t.Title == o.Title && t.Status == o.Status && t.Note == o.Note && t.AgentID == o.AgentID &&
		t.ChangedAt.Equal(o.ChangedAt) && t.Reopened == o.Reopened && slices.Equal(t.DependsOn, o.DependsOn) && t.CreatedAt.Equal(o.CreatedAt)
}

// Todo statuses.
const (
	TodoPending    = "pending"
	TodoInProgress = "in_progress"
	TodoDone       = "done"
	TodoBlocked    = "blocked"
)

// RecentTodos bounds a list to n rows: its open rows first, then its done
// ones, each from the end of the list (the latest added), all kept in the
// list's order. It returns the rows and how many it dropped.
func RecentTodos(todos []Todo, n int) ([]Todo, int) {
	if len(todos) <= n {
		return todos, 0
	}
	keep := make([]bool, len(todos))
	left := n
	for _, open := range []bool{true, false} {
		for i := len(todos) - 1; i >= 0 && left > 0; i-- {
			if (todos[i].Status != TodoDone) == open {
				keep[i] = true
				left--
			}
		}
	}
	out := make([]Todo, 0, n)
	for i, t := range todos {
		if keep[i] {
			out = append(out, t)
		}
	}
	return out, len(todos) - len(out)
}

// FileDiff is one provider-recorded file change. Before/After hold full file
// text when available; Patch holds a unified diff when that is what the
// provider returns.
type FileDiff struct {
	// CountsUnknown distinguishes omitted/binary patches from zero changes.
	CountsUnknown bool   `json:"counts_unknown,omitempty"`
	Binary        bool   `json:"binary,omitempty"`
	Truncated     bool   `json:"truncated,omitempty"`
	OldPath       string `json:"old_path,omitempty"`
	Path          string `json:"path"`
	Status        string `json:"status,omitempty"`
	Additions     int    `json:"additions"`
	Deletions     int    `json:"deletions"`
	Before        string `json:"before,omitempty"`
	After         string `json:"after,omitempty"`
	Patch         string `json:"patch,omitempty"`
}

// BackgroundTaskController stops a provider-owned shell process independently
// of the foreground turn. The returned snapshot is freshly read when Known.
type BackgroundTaskController interface {
	CancelBackgroundTask(context.Context, string) (BackgroundTasks, error)
}

// BackgroundOutput is one bounded read of a background shell's output.
type BackgroundOutput struct {
	// Text is the output after the read's cursor, safe to display.
	Text string `json:"text"`
	// Cursor continues after Text in the next read.
	Cursor string `json:"cursor"`
	// More reports output already waiting after Text.
	More bool `json:"more"`
	// Done reports that the shell ended and Text reaches the end of its output.
	Done bool `json:"done"`
}

// BackgroundOutputReader reads a provider-owned shell's output in bounded
// chunks: an empty cursor reads from the start, a returned one continues, and
// one behind BackgroundOutputLatest skips to the newest chunk.
type BackgroundOutputReader interface {
	ReadBackgroundOutput(ctx context.Context, id, cursor string) (BackgroundOutput, error)
}

// BackgroundOutputLatest prefixes a read's cursor to skip what is between it
// and the end of the output and read the newest chunk instead.
const BackgroundOutputLatest = "latest:"

var (
	ErrBackgroundTaskNotFound = errors.New("background shell task not found")
	ErrBackgroundTaskInactive = errors.New("background shell task is not running")
	// ErrBackgroundTaskStopRefused: the provider refused the stop and still
	// lists the shell as running.
	ErrBackgroundTaskStopRefused = errors.New("the provider refused to stop the background shell task")
	// ErrBackgroundOutputUnavailable: the provider keeps no output to read
	// for this shell, or no longer keeps it at this cursor.
	ErrBackgroundOutputUnavailable = errors.New("background shell output is not available")
)
