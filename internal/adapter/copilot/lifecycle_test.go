package copilot

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// An event can arrive before the open knows the session's ID, and after the
// conversation ended. Neither leaves an entry in the journal cache, and
// reading the ID does not race with the open that sets it.
func TestWebEventsAroundAnOpenLeaveNoJournal(t *testing.T) {
	t.Parallel()
	var events sync.WaitGroup
	fc := &fakeClient{wrap: func(s *fakeSession) sdkSession {
		s.onEvent(ev("first", &rpc.SessionTitleChangedData{Title: "early"}))
		events.Go(func() {
			for i := range 50 {
				s.onEvent(ev(fmt.Sprint("early-", i), &rpc.SessionTitleChangedData{Title: "early"}))
			}
		})
		return s
	}}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Events: &recSink{}})
	mustOK(t, err)
	events.Wait()
	mustOK(t, conv.Close(context.Background()))
	fc.sessions[0].onEvent(ev("late", &rpc.SessionTitleChangedData{Title: "late"}))
	p.journals.mu.Lock()
	defer p.journals.mu.Unlock()
	if len(p.journals.live) != 0 {
		t.Fatalf("live journals = %v", p.journals.live)
	}
}

// The watchdog and the account reads call the client while another goroutine
// stops it: the SDK clears its RPC surface then, so no call may read it there.
func TestSDKClientAdapterCallsDuringAStop(t *testing.T) {
	t.Parallel()
	a := startFakeSDK(t, startFakeRuntime(t))
	var calls sync.WaitGroup
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	stopped := make(chan struct{})
	for range 4 {
		calls.Go(func() {
			for i := 0; ; i++ {
				select {
				case <-stopped:
					return
				default:
				}
				if i%2 == 0 {
					_ = a.Ping(ctx)
				} else {
					_, _ = a.AuthStatus(ctx)
				}
			}
		})
	}
	time.Sleep(20 * time.Millisecond)
	a.ForceStop()
	close(stopped)
	calls.Wait()
	if err := a.Ping(context.Background()); err == nil {
		t.Fatal("a stopped client answered")
	}
}
