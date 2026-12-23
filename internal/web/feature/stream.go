package feature

import "time"

// What the event streams (text/event-stream) of the service and its features
// share.
const (
	// Heartbeat is how often a stream with nothing to say sends a
	// KeepAliveFrame.
	Heartbeat = 15 * time.Second
	// StreamWriteWait bounds one write to a stream.
	StreamWriteWait = 15 * time.Second
)

// KeepAliveFrame is the heartbeat of a stream: an event, not a comment, so an
// EventSource in the browser sees it too and can tell a silent stream (a
// half-open connection) from an idle one.
var KeepAliveFrame = []byte("event: keep-alive\ndata: {}\n\n")
