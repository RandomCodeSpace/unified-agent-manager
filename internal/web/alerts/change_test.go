package alerts

import (
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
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
	// Counts looks, not the clock: on a busy machine each takes longer, too.
	for range 3000 {
		if ok() {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

// addresses stands in for the network, so that a test can run on the clock of
// a synctest bubble: "old" gives no answer until the request ends, or fails
// with an error that another try can help; every other host takes the alert.
type addresses struct {
	silent bool
	mu     sync.Mutex
	seen   []string // host and body
}

func (a *addresses) RoundTrip(r *http.Request) (*http.Response, error) {
	body, _ := io.ReadAll(r.Body)
	a.mu.Lock()
	a.seen = append(a.seen, r.URL.Host+" "+string(body))
	a.mu.Unlock()
	code := http.StatusOK
	if r.URL.Host == "old" {
		if a.silent {
			<-r.Context().Done()
			return nil, r.Context().Err()
		}
		code = http.StatusBadGateway
	}
	return &http.Response{StatusCode: code, Body: http.NoBody, Request: r}, nil
}

// at is the requests that host got.
func (a *addresses) at(host string) []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.DeleteFunc(slices.Clone(a.seen), func(s string) bool { return !strings.HasPrefix(s, host+" ") })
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
				synctest.Test(t, func(t *testing.T) {
					net := &addresses{silent: during == "attempt"}
					f := New(t.Context(), &fakeCore{set: store.WebAlerts{On: true, URL: "https://old/x"}})
					f.client.Transport = net
					notify := serve(t, f)
					notify(numbered(1))
					synctest.Wait() // for an answer, or in the pause after one
					if n := len(net.at("old")); n != 1 {
						t.Fatalf("%d attempts at the old address, want the first", n)
					}
					notify(numbered(2)) // waits

					on := true
					for _, body := range map[string][]string{
						"new address": {`{"url":"https://next/x"}`},
						"off":         {`{"on":false}`},
						"off and on":  {`{"on":false}`, `{"url":"https://next/x","on":true}`},
						"removed":     {`{"url":""}`},
					}[change] {
						call(t, f, http.MethodPatch, "/api/alerts", body)
						on = !strings.Contains(body, "false") && !strings.Contains(body, `""`)
					}
					synctest.Wait()
					if last := f.Last(); last != (Result{}) {
						t.Errorf("the old address says how the last alert went: %+v", last)
					}
					if on {
						// It goes at once: neither the attempt nor the pause runs on.
						notify(numbered(3))
						synctest.Wait()
						if len(net.at("next")) == 0 {
							t.Error("the next alert waits")
						}
					}
					time.Sleep(time.Hour) // longer than each pause and each attempt
					if n := len(net.at("old")); n != 1 {
						t.Errorf("after the change: %d attempts at the old address", n)
					}
					switch got := net.at("next"); {
					case !on && len(got) != 0:
						t.Errorf("alerts are off, and the address got %q", got)
					case on && (len(got) != 1 || !strings.Contains(got[0], ":3")):
						t.Errorf("the new address got %q, want only the third notice", got)
					}
				})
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
			f.limit = time.Hour // only the change ends it
			answered := make(chan string, 1)
			go func() {
				_, body := call(t, f, http.MethodPost, "/api/alerts/test", "{}")
				answered <- body
			}()
			eventually(t, "the test", func() bool { return len(seen()) == 1 })
			call(t, f, http.MethodPatch, "/api/alerts", change)
			if body := <-answered; !strings.Contains(body, `"ok":false`) || !strings.Contains(body, "changed") {
				t.Errorf("the test answered %s", body)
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
