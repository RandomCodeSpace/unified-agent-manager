package store

import (
	"time"
)

// The states of a message pair an earlier uam stored.
const (
	PairPending  = "pending"
	PairAllowed  = "allowed"
	PairDenied   = "denied"
	PairUnlinked = "unlinked"
)

// maxHeldMessageText bounds a message an earlier uam held, in bytes.
const maxHeldMessageText = 16 << 10

// WebMessagePair is what an earlier uam stored about messages between two
// Threads: A and B are their IDs, sorted. It asked the owner about them; uam
// keeps only what the owner declined (State denied), until one of the Threads
// is settled, archived or deleted. Held is a message that waited for the
// owner and Messages are the pair's: both are read once, at the first start.
// Limit is written for the earlier uam, which refuses a pair without one.
type WebMessagePair struct {
	ID        string           `json:"id"`
	A         string           `json:"a"`
	B         string           `json:"b"`
	State     string           `json:"state"`
	Limit     int              `json:"limit"`
	Held      *WebHeldMessage  `json:"held,omitempty"`
	Messages  []WebPeerMessage `json:"messages"`
	UpdatedAt time.Time        `json:"updated_at"`
}

type WebHeldMessage struct {
	ID   string `json:"id"`
	From string `json:"from"`
	To   string `json:"to"`
	Text string `json:"text"`
}

// WebPeerMessage is one message a Thread sent to the Thread To and what
// became of it (queued, working, replying, replied, stopped, failed,
// interrupted, cancelled or undelivered).
type WebPeerMessage struct {
	ID string `json:"id"`
	// From is set in the pairs of an earlier uam only: a Thread keeps the
	// messages it sent itself (WebState.SentMessages).
	From      string    `json:"from,omitempty"`
	To        string    `json:"to"`
	CallID    string    `json:"call_id,omitempty"`
	Status    string    `json:"status"`
	Detail    string    `json:"detail,omitempty"`
	At        time.Time `json:"at"`
	UpdatedAt time.Time `json:"updated_at"`
}

type SteeredPeer struct {
	ID   string   `json:"id"`
	Peer TurnPeer `json:"peer"`
}

// TurnPeer marks a turn another Thread's message started: Message is that
// message's ID and From the sending Thread, with its name and Project as
// they were. Reply is set for the automatic reply to a message this Thread
// sent.
type TurnPeer struct {
	Message     string `json:"message"`
	From        string `json:"from"`
	FromName    string `json:"from_name,omitempty"`
	FromProject string `json:"from_project,omitempty"`
	Reply       bool   `json:"reply,omitempty"`
}

// dropInvalidMessagePairs sets aside pairs whose untrusted on-disk fields fail
// the checks below.
func dropInvalidMessagePairs(cfg *Config, a *aside) {
	for key, p := range cfg.WebMessagePairs {
		reason := ""
		switch {
		case p.ID == "" || p.ID != key || isUnsafeArgv(p.ID):
			reason = "invalid id"
		case p.A == "" || p.B == "" || p.A >= p.B || isUnsafeArgv(p.A) || isUnsafeArgv(p.B):
			reason = "invalid threads"
		case p.State != PairPending && p.State != PairAllowed && p.State != PairDenied && p.State != PairUnlinked:
			reason = "invalid state"
		case p.State == PairDenied && p.Limit < 1:
			reason = "invalid limits"
		case p.Held != nil && (len(p.Held.Text) > maxHeldMessageText || p.Held.From != p.A && p.Held.From != p.B):
			reason = "invalid held message"
		}
		if reason != "" {
			a.keep("message permission", reason, a.raw().WebMessagePairs[key], key, "web_message_pairs")
			delete(cfg.WebMessagePairs, key)
		}
	}
	if len(cfg.WebMessagePairs) == 0 {
		cfg.WebMessagePairs = nil
	}
}
