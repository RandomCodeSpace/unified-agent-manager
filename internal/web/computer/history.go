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

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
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
	decidedNone    = "none" // the question ended without an answer
)

// How a command that ran ended.
const (
	endedDone    = "done"
	endedFailed  = "failed" // an error ended it before its end
	endedTimeout = "timeout"
	endedStopped = "stopped"
	endedLost    = "lost" // UAM does not know: the connection or UAM ended first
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

// history keeps the commands in a file, one JSON line for each. A command is
// written before it starts and again after its end: the last line of an ID
// counts, and the next clean-up leaves only that one.
type history struct {
	mu   sync.Mutex
	path string
	now  func() time.Time
	list []entry // the oldest first
	// broken asks for a whole new file: the last write can have cut a line.
	broken bool
	// unread is why the file could not be read. Then nothing is written over it.
	unread error
}

// load reads the file. What still ran or waited when UAM ended gets its end.
func (h *history) load() {
	h.mu.Lock()
	defer h.mu.Unlock()
	data, err := os.ReadFile(h.path) // #nosec G304 -- a fixed name in UAM's own config folder.
	if errors.Is(err, fs.ErrNotExist) {
		return
	}
	if err != nil {
		log.Error("read the history of the owner's computer failed", "error", err)
		h.unread = errors.New("UAM cannot read its history of commands, so it runs none. The owner can look at the file " + historyFile + " in the config folder of UAM")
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
	if h.pruneLocked() || lines != len(h.list) {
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
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.unread != nil {
		return h.unread
	}
	if i := slices.IndexFunc(h.list, func(x entry) bool { return x.ID == e.ID }); i >= 0 {
		h.list[i] = e
	} else {
		h.list = append(h.list, e)
	}
	if h.pruneLocked() || h.broken {
		return h.rewriteLocked()
	}
	line, err := json.Marshal(e)
	if err == nil {
		err = appendLine(h.path, append(line, '\n'))
	}
	h.broken = err != nil
	return err
}

func appendLine(path string, line []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600) // #nosec G304 -- a fixed name in UAM's own config folder.
	if err != nil {
		return err
	}
	_, err = f.Write(line)
	if err == nil {
		err = f.Sync()
	}
	return errors.Join(err, f.Close())
}

// pruneLocked drops what is too old, and over maxHistory a tenth more than it
// must, so that the next commands do not write the whole file again.
func (h *history) pruneLocked() bool {
	n := len(h.list)
	oldest := h.now().AddDate(0, 0, -historyDays)
	h.list = slices.DeleteFunc(h.list, func(e entry) bool { return e.At.Before(oldest) })
	if extra := len(h.list) - maxHistory; extra > 0 {
		h.list = slices.Delete(h.list, 0, extra+maxHistory/10)
	}
	return len(h.list) != n
}

func (h *history) rewriteLocked() error {
	err := atomicfile.Write(h.path, historyFile+".tmp.*", h.linesLocked())
	h.broken = err != nil
	return err
}

func (h *history) linesLocked() []byte {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	for _, e := range h.list {
		_ = enc.Encode(e) // an entry has only texts and numbers
	}
	return b.Bytes()
}

// all is the whole history as the download gives it.
func (h *history) all() []byte {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.linesLocked()
}

// newest are the last commands that have text in the command or in the name of
// the Thread, the newest first.
func (h *history) newest(text string) []entry {
	h.mu.Lock()
	defer h.mu.Unlock()
	text = strings.ToLower(strings.TrimSpace(text))
	out := []entry{}
	for _, e := range slices.Backward(h.list) {
		if len(out) == shownHistory {
			break
		}
		if strings.Contains(strings.ToLower(e.Command), text) || strings.Contains(strings.ToLower(e.Thread), text) {
			out = append(out, e)
		}
	}
	return out
}

// threads are, by Thread, the computer it last used and how many commands ran there.
func (h *history) threads() map[string]used {
	h.mu.Lock()
	defer h.mu.Unlock()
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
