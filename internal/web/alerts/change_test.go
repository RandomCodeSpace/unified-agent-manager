package alerts

import (
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// serve runs f as the service does and returns what hands a notice over.
func serve(t *testing.T, f *Feature) func(feature.Notice) {
	t.Helper()
	if err := f.Start(); err != nil {
		t.Fatal(err)
	}
	var done sync.WaitGroup
	done.Go(f.Run)
	t.Cleanup(func() { f.Stop(); done.Wait() })
	return f.Notify
}

func numbered(i int) feature.Notice {
	return feature.Notice{Key: fmt.Sprintf("t1:finished:%d", i), Kind: "finished", Title: "A", State: "Finished"}
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(3 * time.Second); !ok(); time.Sleep(time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("timed out waiting for %s", what)
		}
	}
}

// A new address, or no alerts any more, ends the running attempt and the
// pause after a failed one, and drops what waits. Nothing of the old address
// reaches the new one or says how the last alert went.
func TestAChangeEndsWhatIsUnderWay(t *testing.T) {
	t.Parallel()
	for _, during := range []string{"attempt", "pause"} {
		for _, change := range []string{"new address", "off", "off and on", "removed"} {
			t.Run(change+" during the "+during, func(t *testing.T) {
				t.Parallel()
				ended := make(chan struct{}, 10)
				old, oldSeen := target(t, func(w http.ResponseWriter, r *http.Request) {
					if during == "attempt" {
						<-r.Context().Done()
						ended <- struct{}{}
						return
					}
					w.WriteHeader(http.StatusBadGateway)
				})
				next, nextSeen := target(t, nil)
				f, _ := quick(store.WebAlerts{On: true, URL: old})
				f.limit, f.pauses = 400*time.Millisecond, []time.Duration{200 * time.Millisecond, 200 * time.Millisecond}
				notify := serve(t, f)
				notify(numbered(1))
				eventually(t, "the first attempt", func() bool { return len(oldSeen()) == 1 })
				notify(numbered(2)) // waits
				time.Sleep(20 * time.Millisecond)

				at := time.Now()
				on := true
				for _, body := range map[string][]string{
					"new address": {`{"url":"` + next + `"}`},
					"off":         {`{"on":false}`},
					"off and on":  {`{"on":false}`, `{"url":"` + next + `","on":true}`},
					"removed":     {`{"url":""}`},
				}[change] {
					call(t, f, http.MethodPatch, "/api/alerts", body)
					on = !strings.Contains(body, "false") && !strings.Contains(body, `""`)
				}
				if during == "attempt" {
					<-ended
					if took := time.Since(at); took > 300*time.Millisecond {
						t.Errorf("the attempt went on for %v", took)
					}
				}
				time.Sleep(600 * time.Millisecond) // longer than what was left of it
				if n, m := len(oldSeen()), len(nextSeen()); n != 1 || m != 0 {
					t.Errorf("after the change: %d attempts at the old address, %d at the new one", n, m)
				}
				if last := f.Last(); last != (Result{}) {
					t.Errorf("the old address says how the last alert went: %+v", last)
				}
				if on {
					notify(numbered(3))
					eventually(t, "the next alert", func() bool { return len(nextSeen()) == 1 })
					if body := nextSeen()[0].body; !strings.Contains(body, ":3") {
						t.Errorf("the new address got %s", body)
					}
				}
			})
		}
	}
}

// A test of the old address ends with it, too, and says so.
func TestAChangeEndsATest(t *testing.T) {
	t.Parallel()
	for name, change := range map[string]string{"new address": `{"url":"https://hooks.example.invalid/x"}`, "off": `{"on":false}`} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			slow, seen := target(t, func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() })
			f, _ := quick(store.WebAlerts{On: true, URL: slow})
			f.limit = time.Second
			answered := make(chan string, 1)
			go func() {
				_, body := call(t, f, http.MethodPost, "/api/alerts/test", "{}")
				answered <- body
			}()
			eventually(t, "the test", func() bool { return len(seen()) == 1 })
			at := time.Now()
			call(t, f, http.MethodPatch, "/api/alerts", change)
			if body := <-answered; !strings.Contains(body, `"ok":false`) || !strings.Contains(body, "changed") || time.Since(at) > 500*time.Millisecond {
				t.Errorf("the test answered %s after %v", body, time.Since(at))
			}
			if last := f.Last(); last != (Result{}) {
				t.Errorf("the ended test says how the last alert went: %+v", last)
			}
		})
	}
}

// Alerts arrive in the order of their notices, one at a time, and exactly
// maxWaiting wait for the one being sent.
func TestAlertsKeepTheirOrder(t *testing.T) {
	t.Parallel()
	release := make(chan struct{})
	address, seen := target(t, func(http.ResponseWriter, *http.Request) { <-release })
	f, _ := quick(store.WebAlerts{On: true, URL: address})
	f.limit = time.Minute
	notify := serve(t, f)
	notify(numbered(0))
	eventually(t, "the first alert", func() bool { return len(seen()) == 1 })
	for i := 1; i <= maxWaiting; i++ {
		notify(numbered(i))
	}
	time.Sleep(20 * time.Millisecond)
	if last := f.Last(); last != (Result{}) {
		t.Fatalf("with %d alerts waiting: %+v", maxWaiting, last)
	}
	notify(numbered(maxWaiting + 1))
	eventually(t, "the alert that does not fit", func() bool { return f.Last().Failure == leftOutReason })
	close(release)
	eventually(t, "the waiting alerts", func() bool { return len(seen()) == maxWaiting+1 })
	time.Sleep(50 * time.Millisecond)
	all := seen()
	if len(all) != maxWaiting+1 {
		t.Fatalf("%d alerts arrived, want %d", len(all), maxWaiting+1)
	}
	for i, one := range all {
		if !strings.Contains(one.body, fmt.Sprintf(`finished:%d"`, i)) {
			t.Fatalf("alert %d = %s", i, one.body)
		}
	}
}

// An address this service cannot decrypt can be turned off and removed.
func TestAnUnusableAddressCanGo(t *testing.T) {
	t.Parallel()
	lost := store.WebAlerts{On: true, SealedURL: "enc1:x", URLError: "it cannot be used"}
	f, core := quick(lost)
	if code, body := call(t, f, http.MethodPatch, "/api/alerts", `{"on":false}`); code != http.StatusOK || !strings.Contains(body, `"on":false`) || !strings.Contains(body, "it cannot be used") || core.set.SealedURL == "" {
		t.Fatalf("off = %d %s", code, body)
	}
	if code, body := call(t, f, http.MethodPatch, "/api/alerts", `{"url":""}`); code != http.StatusOK || strings.Contains(body, "error") || core.set.SealedURL != "" || core.set.URLError != "" {
		t.Fatalf("removed = %d %s", code, body)
	}
}
