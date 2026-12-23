// Package feature holds what internal/web and the features in packages below
// it share: copies of the service's state, failures, HTTP replies and helpers
// (docs/adr/0008-feature-packages.md).
//
// A feature imports this package and never internal/web. internal/web imports
// the feature, so the compiler refuses the opposite import, and a feature
// cannot reach the Manager, its lock or its sessions.
package feature

import (
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Thread is a copy of what a feature may know about a Thread. It holds
// values only: changing it changes nothing in the service.
type Thread struct {
	ID string
	// ConversationID is the provider's conversation, "" before it has one.
	ConversationID string
	// Workdir is the folder its agent works in.
	Workdir string
	// ProjectID is its Project.
	ProjectID string
}

// Frame is an event for the browser. The service numbers its events: it
// writes the event's number to Seq, a field of Data, before it encodes Data.
type Frame struct {
	Event string
	Seq   *uint64
	Data  any
}

// The outcomes of a request that the agent has, or gets after the turn that
// runs. internal/web has the others.
const (
	SubmissionAccepted = "accepted"
	SubmissionQueued   = "queued"
)

// Submission is the recorded outcome of one prompt request.
type Submission struct {
	RequestID     string                  `json:"request_id"`
	Status        string                  `json:"status"`
	Error         string                  `json:"error"`
	Time          time.Time               `json:"time"`
	CommandResult *agentapi.CommandResult `json:"command_result,omitempty"`
}

// Notice is one notice about a Thread or a full disk, as it goes to places
// outside uam. It has no text of the conversation and no path.
type Notice struct {
	// Key names the notice, the same wherever it goes; Kind is question,
	// permission, failed, finished or disk.
	Key, Kind string
	// Title is the Thread's title, State its state in the Thread list's
	// words, and URL its address; of a full disk, what is left and uam's
	// address.
	Title, State, URL string
}
