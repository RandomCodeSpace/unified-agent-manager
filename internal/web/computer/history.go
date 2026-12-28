package computer

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

const (
	// historyFile is the history in UAM's config folder.
	historyFile = "computer-history.jsonl"
	historyDays = 90
	maxHistory  = 5000
	// shownHistory is how much of it Settings shows.
	shownHistory = 100
)

// How a command was decided.
const (
	decidedWaiting = "waiting" // the owner has the question
	decidedRule    = "rule"
	decidedOnce    = "once"
	decidedRefused = "refused"
	decidedNone    = "none" // it did not run, and the owner did not refuse it
)

// How a command that ran ended.
const (
	endedDone    = "done"
	endedErrors  = "errors" // to its end, with errors of PowerShell
	endedFailed  = "failed" // an error ended it before its end
	endedTimeout = "timeout"
	endedStopped = "stopped"
	endedRunning = "running" // it did not stop when it had to
	endedLost    = "lost"    // UAM does not know: the connection or UAM ended first
)

// entry is one command that an agent asked for. It has no output.
type entry struct {
	ID string    `json:"id"`
	At time.Time `json:"at"`
	// ThreadID and Thread are the Thread and its name at that time.
	ThreadID string `json:"thread_id"`
	Thread   string `json:"thread"`
	Computer string `json:"computer"`
	Command  string `json:"command"`
	Decided  string `json:"decided"`
	// Rule is the rule that allowed it.
	Rule string `json:"rule,omitempty"`
	// Ended is empty while it runs, and for a command that did not run.
	Ended string `json:"ended,omitempty"`
	Exit  int    `json:"exit"`
	// Millis is how long it ran.
	Millis int64 `json:"ms"`
}

func (e entry) ran() bool { return e.Decided == decidedRule || e.Decided == decidedOnce }

// open is whether it waits or runs.
func (e entry) open() bool { return e.Decided == decidedWaiting || e.ran() && e.Ended == "" }

// history keeps the commands in a file, one JSON line for each. A command is
// written before it starts and again after its end: the last line of an ID
// counts, and the next clean-up leaves only that one.
type history struct {
	records *store.Records
	mu      sync.Mutex
	path    string
	now     func() time.Time
	loaded  bool
	list    []entry // the oldest first
	// broken asks for a whole new file: the last write can have cut a line.
	broken bool
	// unread is why the file could not be read. Then nothing is written over it.
	unread error
}

// lock takes the history, and first reads the file: only what uses the history
// does, so with the feature off nothing reads it.
func (h *history) lock() (unlock func()) {
	h.mu.Lock()
	if !h.loaded {
		h.loaded = true
		h.loadLocked()
	}
	return h.mu.Unlock
}

// loadLocked reads the file. What still ran or waited when UAM ended gets its end.
func (h *history) loadLocked() {
	data, err := h.records.Read(h.path) // #nosec G304 -- a fixed name in UAM's own config folder.
	if errors.Is(err, fs.ErrNotExist) {
		return
	}
	if err == nil && h.records == nil {
		err = os.Chmod(h.path, 0o600)
	}
	if err != nil {
		log.Error("read the history of the owner's computer failed", "error", err)
		h.unread = errors.New("UAM cannot read its history of commands, so it runs none. The log of UAM has the reason")
		return
	}
	at := map[string]int{}
	lines := 0
	for line := range bytes.Lines(data) {
		lines++
		var e entry
		if json.Unmarshal(line, &e) != nil || e.ID == "" {
			h.broken = true
			continue
		}
		if i, ok := at[e.ID]; ok {
			h.list[i] = e
			continue
		}
		at[e.ID] = len(h.list)
		h.list = append(h.list, e)
	}
	for i := range h.list {
		switch e := &h.list[i]; {
		case e.Decided == decidedWaiting:
			e.Decided, h.broken = decidedNone, true
		case e.ran() && e.Ended == "":
			e.Ended, h.broken = endedLost, true
		}
	}
	if h.pruneLocked("") || lines != len(h.list) {
		h.broken = true
	}
	if h.broken {
		if err := h.rewriteLocked(); err != nil {
			log.Warn("clean the history of the owner's computer failed", "error", err)
		}
	}
}

// put writes e, a new command or the next state of one. A command must not start
// when that fails.
func (h *history) put(e entry) error {
	defer h.lock()()
	if h.unread != nil {
		return h.unread
	}
	if i := slices.IndexFunc(h.list, func(x entry) bool { return x.ID == e.ID }); i >= 0 {
		h.list[i] = e
	} else {
		h.list = append(h.list, e)
	}
	if h.pruneLocked(e.ID) || h.broken {
		return h.rewriteLocked()
	}
	line, err := json.Marshal(e)
	if err == nil {
		if h.records != nil {
			_, err = h.records.Append(h.path, append(line, '\n'))
		} else {
			err = appendLine(h.path, append(line, '\n'))
		}
	}
	h.broken = err != nil
	return err
}

func appendLine(path string, line []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600) // #nosec G304 -- a fixed name in UAM's own config folder.
	if err != nil {
		return err
	}
	if err = f.Chmod(0o600); err == nil { // also for a file that was there
		_, err = f.Write(line)
	}
	if err == nil {
		err = f.Sync()
	}
	return errors.Join(err, f.Close())
}

// pruneLocked drops what is too old, and over maxHistory a tenth more than it
// must, so that the next commands do not write the whole file again. What waits
// or runs stays, and so does the command id, which is written now.
func (h *history) pruneLocked(id string) bool {
	n, extra := len(h.list), 0
	if n > maxHistory {
		extra = n - maxHistory + maxHistory/10
	}
	oldest := h.oldest()
	h.list = slices.DeleteFunc(h.list, func(e entry) bool {
		if e.ID == id || e.open() || extra <= 0 && !e.At.Before(oldest) {
			return false
		}
		extra--
		return true
	})
	return len(h.list) != n
}

// oldest is how far back the history goes.
func (h *history) oldest() time.Time { return h.now().AddDate(0, 0, -historyDays) }

func (h *history) rewriteLocked() error {
	err := h.records.Write(h.path, historyFile+".tmp.*", h.linesLocked(time.Time{}))
	h.broken = err != nil
	return err
}

func (h *history) linesLocked(from time.Time) []byte {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	for _, e := range h.list {
		if !e.At.Before(from) {
			_ = enc.Encode(e) // an entry has only texts and numbers
		}
	}
	return b.Bytes()
}

// all is the whole history as the download gives it.
func (h *history) all() []byte {
	defer h.lock()()
	return h.linesLocked(h.oldest())
}

// newest are the last commands that have text in the command or in the name of
// the Thread, the newest first.
func (h *history) newest(text string) []entry {
	defer h.lock()()
	oldest := h.oldest()
	text = strings.ToLower(strings.TrimSpace(text))
	out := []entry{}
	for _, e := range slices.Backward(h.list) {
		if len(out) == shownHistory {
			break
		}
		if !e.At.Before(oldest) && (strings.Contains(strings.ToLower(e.Command), text) || strings.Contains(strings.ToLower(e.Thread), text)) {
			out = append(out, e)
		}
	}
	return out
}

// threads are, by Thread, the computer it last used and how many commands ran there.
func (h *history) threads() map[string]used {
	defer h.lock()()
	out := map[string]used{}
	for _, e := range h.list {
		if e.ran() {
			out[e.ThreadID] = used{e.Computer, out[e.ThreadID].commands + 1}
		}
	}
	return out
}

type used struct {
	computer string
	commands int
}
