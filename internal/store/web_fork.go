package store

import "time"

// ForkLineage also makes a successfully registered fork request idempotent
// after a restart, even when the target's selected model later changes.
type ForkLineage struct {
	SourceTaskID string `json:"source_task_id"`
	UserItemID   string `json:"user_item_id"`
	UserEventID  string `json:"user_event_id"`
	ToEventID    string `json:"to_event_id,omitempty"`
	RequestID    string `json:"request_id"`
	Model        string `json:"model"`
	// Wakes are the source's turns uam started to deliver a started
	// Thread's note, up to the branch point: the branch has their prompts
	// and no timing of its own to tell them from the owner's messages.
	Wakes []ForkWake `json:"wakes,omitempty"`
}

// ForkWake is one inherited wake turn: its prompt's item, when it started
// and the Threads it was for.
type ForkWake struct {
	UserItemID string     `json:"user_item_id"`
	StartedAt  time.Time  `json:"started_at"`
	Woke       []TurnWoke `json:"woke"`
}

// WebFork is the small durable reservation of a UAM target identity. Empty
// ProviderSessionID means the native result is unknown; it must never cause
// another fork RPC. A returned exact identity allows registration to retry.
type WebFork struct {
	ID                   string `json:"id"`
	Provider             string `json:"provider"`
	SourceConversationID string `json:"source_conversation_id"`
	ProviderSessionID    string `json:"provider_session_id,omitempty"`
	ProjectID            string `json:"project_id"`
	Workdir              string `json:"workdir"`
	Effort               string `json:"effort,omitempty"`
	ContextSize          string `json:"context_size"`
	Agent                string `json:"agent,omitempty"`
	// Skills is the source Thread's skill list, which the branch keeps.
	Skills      *[]string   `json:"skills,omitempty"`
	Mode        Mode        `json:"mode"`
	CreatedAt   time.Time   `json:"created_at"`
	TailEventID string      `json:"tail_event_id"`
	Lineage     ForkLineage `json:"lineage"`
	// Place and Folder are the new worktree a branch of a Thread in its own
	// worktree runs in, and its folder there; Workdir stays the Project's.
	// Start is the commit its branch was made at.
	Place  *WebPlace `json:"place,omitempty"`
	Folder string    `json:"folder,omitempty"`
	Start  string    `json:"start,omitempty"`
}
