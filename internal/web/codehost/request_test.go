package codehost

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// The questions of several routines at the same moment are one.
func TestTheSameIsAskedOnce(t *testing.T) {
	t.Parallel()
	hold := make(chan struct{})
	var asked atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked.Add(1)
		<-hold
		_, _ = io.WriteString(w, "[]")
	}))
	t.Cleanup(srv.Close)
	gate := Repo{Host: codehosttest.Host, Path: codehosttest.Path, c: gitLabTestClient(srv)}
	shared := Ask{Keep: time.Minute, Refused: true}
	errs := make(chan error)
	for range 8 {
		go func() {
			var rows []struct{}
			errs <- gate.Get(ByItself(t.Context()), "projects/42/merge_requests?state=opened", &rows, shared)
		}()
	}
	close(hold)
	for range 8 {
		noErr(t, <-errs)
	}
	if n := asked.Load(); n != 1 {
		t.Fatalf("%d questions", n)
	}
	gone, cancel := context.WithCancel(t.Context())
	cancel()
	gate.c.mu.Lock()
	gate.c.reading[gate.knownKey("user")] = make(chan struct{})
	gate.c.mu.Unlock()
	var me struct{}
	if err := gate.Get(gone, "user", &me, shared); !errors.Is(err, context.Canceled) {
		t.Fatalf("one that went away waits for the other: %v", err)
	}
}
