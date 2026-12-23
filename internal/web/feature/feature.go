// Package feature holds what internal/web and the features in packages below
// it share: copies of the service's state, failures and HTTP replies
// (docs/adr/0008-feature-packages.md).
//
// A feature imports this package and never internal/web. internal/web imports
// the feature, so the compiler refuses the opposite import, and a feature
// cannot reach the Manager, its lock or its sessions.
package feature

// Thread is a copy of what a feature may know about a Thread. It holds
// values only: changing it changes nothing in the service.
type Thread struct {
	ID string
	// ConversationID is the provider's conversation, "" before it has one.
	ConversationID string
}
