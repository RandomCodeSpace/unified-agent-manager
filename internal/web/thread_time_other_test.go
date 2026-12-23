//go:build !linux

package web

import "time"

var threadStart = time.Now()

// threadTime is the clock where a thread's own time is not known.
func threadTime() time.Duration { return time.Since(threadStart) }
