package store

import "time"

// WebSuggestions are the replies suggested to the owner once the Task's
// main transcript ended with the item ItemID; Replies may be empty when
// none came. They are kept so the same state is never asked for again.
type WebSuggestions struct {
	ItemID  string   `json:"item_id"`
	Replies []string `json:"replies"`
}

// WebSettleVerdict is the decision model's answer on how the Task's last
// completed turn left the work, asked once when its main transcript ended
// with the item ItemID. Choice is the option it picked, "" when two options
// tied or it answered none, and Score that option's probability; At is when
// the check ended. It is kept so the same turn is not judged again unless
// the owner forces a check.
type WebSettleVerdict struct {
	ItemID string    `json:"item_id"`
	Choice string    `json:"choice,omitempty"`
	Score  float64   `json:"score,omitempty"`
	At     time.Time `json:"at,omitzero"`
}
