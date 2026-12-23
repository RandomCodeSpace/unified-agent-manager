package cli

import (
	"context"
	"encoding/json"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web"
)

var (
	// followUpWait is how long a Thread whose last background command ended
	// must stay finished: Copilot usually starts a turn of its own at once
	// to report the command. The service's notices wait as long.
	followUpWait = 3 * time.Second
	// endWait is how long any other end must stay: UAM can pause a queue for a
	// moment before it sends the next message by itself.
	endWait = time.Second
	// resumeWait is how long a Thread may stay interrupted after a restart
	// while UAM continues interrupted turns (Settings) one after the other.
	resumeWait = time.Minute
)

// waited is a Thread uam thread wait waits for: its last known summary, and
// until when its end does not count yet.
type waited struct {
	id    string
	t     web.SessionSummary
	seen  bool
	until time.Time
}

// waiting follows Threads on the event stream.
type waiting struct {
	threads []*waited
	// restarted is set once the stream ended and came back.
	restarted bool
	// settings are the service's: they say which interrupted turns it
	// continues by itself.
	settings web.Settings
}

// wait waits until none of the Threads ids works any more, at most limit
// unless that is 0, and returns them with the exit code of their end. The
// service tells of each change; when it goes away, wait waits for it.
func (s *service) wait(ctx context.Context, ids []string, limit time.Duration) ([]web.SessionSummary, int, error) {
	if limit > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, limit)
		defer cancel()
	}
	w := &waiting{}
	for _, id := range ids {
		w.threads = append(w.threads, &waited{id: id})
	}
	err := s.follow(ctx, w)
	code := 0
	var threads []web.SessionSummary
	for _, th := range w.threads {
		if !th.seen {
			continue
		}
		threads = append(threads, th.t)
		if _, c := stateOf(th.t); c > 0 && (code == 0 || c < code) {
			code = c
		}
	}
	return threads, code, err
}

func (s *service) follow(ctx context.Context, w *waiting) error {
	for {
		done, err := s.followStream(ctx, w)
		if done {
			return err
		}
		if err := s.again(ctx, err); err != nil {
			return err
		}
		w.restarted = true
	}
}

// followStream reads one event stream; done is false when it ended before
// the Threads did, or did not open.
func (s *service) followStream(ctx context.Context, w *waiting) (done bool, err error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	events, err := s.events(ctx)
	if err != nil {
		return false, err
	}
	for {
		var hold <-chan time.Time
		if left, works := w.left(); !works {
			if left <= 0 {
				return true, nil
			}
			hold = time.After(left)
		}
		select {
		case e, open := <-events:
			if !open {
				return false, &awayError{errStreamEnded}
			}
			s.away = time.Time{}
			if err := w.take(e); err != nil {
				return true, err
			}
		case <-hold:
		}
	}
}

var errStreamEnded = exitErrorf(exitCall, "its event stream ended")

// left is how long the Threads' end does not count yet; works is set while
// one of them works, or is not known yet.
func (w *waiting) left() (left time.Duration, works bool) {
	for _, th := range w.threads {
		if _, code := stateOf(th.t); !th.seen || code == stillWorks {
			return 0, true
		}
		left = max(left, time.Until(th.until))
	}
	return left, false
}

// take notes what e says about the Threads.
func (w *waiting) take(e streamEvent) error {
	switch e.name {
	case "snapshot":
		var all struct {
			Sessions []web.SessionSummary `json:"sessions"`
			Settings web.Settings         `json:"settings"`
		}
		if err := json.Unmarshal(e.data, &all); err != nil {
			return err
		}
		w.settings = all.Settings
		byID := map[string]web.SessionSummary{}
		for _, t := range all.Sessions {
			byID[t.ID] = t
		}
		for _, th := range w.threads {
			t, ok := byID[th.id]
			if !ok {
				return th.gone()
			}
			w.update(th, t)
		}
	case "session":
		var one struct {
			Session web.SessionSummary `json:"session"`
		}
		if err := json.Unmarshal(e.data, &one); err != nil {
			return err
		}
		for _, th := range w.threads {
			if th.id == one.Session.ID {
				w.update(th, one.Session)
			}
		}
	case "session_removed":
		var one struct {
			ID string `json:"session_id"`
		}
		if err := json.Unmarshal(e.data, &one); err != nil {
			return err
		}
		for _, th := range w.threads {
			if th.id == one.ID {
				return th.gone()
			}
		}
	}
	return nil
}

func (th *waited) gone() error {
	if th.seen {
		return exitErrorf(exitFailed, "the Thread %s was deleted", th.id)
	}
	return exitErrorf(exitCall, "UAM has no Thread with the ID %q", th.id)
}

func (w *waiting) update(th *waited, t web.SessionSummary) {
	was, worked := stateOf(th.t)
	now, works := stateOf(t)
	switch {
	case now == stateFinished && th.t.State == web.StateCompleted && th.t.BackgroundTasksRunning > 0:
		th.until = time.Now().Add(followUpWait)
	case now == stateInterrupted && w.restarted && w.settings.ResumesIn(t.Mode, t.ModeUnknown) && was != stateInterrupted:
		th.until = time.Now().Add(resumeWait)
	case th.seen && worked == stillWorks && works != stillWorks:
		th.until = time.Now().Add(endWait)
	case now != was:
		th.until = time.Time{}
	}
	th.t, th.seen = t, true
}
