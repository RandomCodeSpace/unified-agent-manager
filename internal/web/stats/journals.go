// Package stats counts what agents leave on disk: the journals of Copilot's
// sessions, as the rows of Session stats, and the usage in Claude Code's
// transcripts. Files go in and numbers come out: it knows no Thread, and no
// text of a prompt, a reply, a command or a tool leaves it.
package stats

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/gob"
	"errors"
	"io"
	"os"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/go-json-experiment/json/v1"
)

// recentWindow is the window of Counts.Recent.
const recentWindow = 7 * 24 * time.Hour

// Stat is one key=value line. Keys are "<group>.<name>".
type Stat struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// Counts is what Count found: the rows over every event, and those over the
// events of the last 7 days.
type Counts struct {
	All, Recent []Stat
	records     *store.Records
	cacheFile   string
	cache       journalCache
}

// Count counts the session journals at paths, as of now. It reads only the
// journals that changed since the counts in cacheFile were saved or have events
// in the recent window, whose counts move with the clock; the others' counts
// come from cacheFile.
func Count(ctx context.Context, paths []string, cacheFile string, now time.Time) (*Counts, error) {
	return CountWithRecords(ctx, paths, cacheFile, now, nil)
}

// CountWithRecords is Count with the cacheFile in records, or on disk when
// records is nil.
func CountWithRecords(ctx context.Context, paths []string, cacheFile string, now time.Time, records *store.Records) (*Counts, error) {
	since := now.Add(-recentWindow)
	cached := loadCache(records, cacheFile)
	kept := journalCache{Shape: cacheShape, Journals: make(map[string]cachedJournal, len(paths))}
	t, recent := newTally(), newTally()
	read := 0
	for _, path := range paths {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		// The size before the read: a journal that grows meanwhile is read again next time.
		info, statErr := os.Stat(path)
		entry, unchanged := cached[path], false
		if statErr == nil && entry.Size == info.Size() && entry.Modified == info.ModTime().UnixNano() {
			if last, err := time.Parse(time.RFC3339Nano, entry.Tally.Last); err == nil && last.Before(since) {
				unchanged = true
			} else if entry.Recent != nil && !since.Before(entry.Since) && !since.After(entry.RecentFirst) {
				// No event left the window since it was counted.
				unchanged = true
				recent.merge(entry.Recent)
			}
		}
		if !unchanged {
			late := newTally()
			entry = cachedJournal{Tally: newTally(), Recent: &late, Since: since}
			entry.RecentFirst = entry.Tally.scan(path, &late, since)
			recent.merge(&late)
			read++
		}
		t.merge(&entry.Tally)
		if statErr == nil {
			entry.Size, entry.Modified = info.Size(), info.ModTime().UnixNano()
			kept.Journals[path] = entry
		}
	}
	all := slices.Insert(t.stats(now), 2, Stat{"scan.journals", strconv.Itoa(len(paths))}, Stat{"scan.journals_read", strconv.Itoa(read)})
	last := slices.DeleteFunc(recent.stats(now), func(s Stat) bool { return strings.HasPrefix(s.Key, "scan.") })
	return &Counts{All: all, Recent: last, cacheFile: cacheFile, records: records, cache: kept}, nil
}

// SaveCache writes the counts of each journal to the cacheFile of Count.
func (c *Counts) SaveCache() error {
	var cache bytes.Buffer
	if err := gob.NewEncoder(&cache).Encode(c.cache); err != nil {
		return err
	}
	return c.records.Write(c.cacheFile, ".session-stats-cache-*", cache.Bytes())
}

// cachedJournal is one journal's counts and the size and modification time
// (nanoseconds) it had when they were counted.
type cachedJournal struct {
	Size, Modified int64
	Tally          tally
	// Recent is the journal's counts at or after Since. They hold for a
	// later window start up to RecentFirst, its earliest event counted.
	Recent             *tally
	Since, RecentFirst time.Time
}

// cacheShape names the tally a cache file holds: its fields, and a
// number to raise when a count changes meaning without a field changing. A
// file of another shape is ignored, so every journal is counted again.
var cacheShape = func() string {
	shape := "3"
	for _, f := range reflect.VisibleFields(reflect.TypeFor[tally]()) {
		shape += " " + f.Name + ":" + f.Type.String()
	}
	return shape
}()

type journalCache struct {
	Shape    string
	Journals map[string]cachedJournal
}

// loadCache is the cached counts by journal path, none when the file is
// missing, unreadable or of another shape.
func loadCache(records *store.Records, path string) map[string]cachedJournal {
	f, err := records.Open(path) // #nosec G304 -- uam's own file beside its store.
	if err != nil {
		return nil
	}
	defer func() { _ = f.Close() }()
	var c journalCache
	if gob.NewDecoder(bufio.NewReader(f)).Decode(&c) != nil || c.Shape != cacheShape {
		return nil
	}
	return c.Journals
}

// journalCount is one tally's state while a journal is read; seen is whether
// the journal counts as one of its sessions.
type journalCount struct {
	t              *tally
	js             *journalScan
	seen, prompted bool
}

func newJournalCount(t *tally, seen bool) *journalCount {
	return &journalCount{t: t, seen: seen, js: &journalScan{tools: map[string]string{}, asked: map[string]time.Time{}, commands: map[[32]byte]bool{}, turns: map[string]*openTurn{}, turnsSince: -1, shell: map[string]map[[32]byte]bool{},
		mainSince: -1, fetchHost: map[string]string{}, failedHosts: map[string]bool{}, last: map[string]*lastCall{}, stepScan: newStepScan()}}
}

func (c *journalCount) add(e *journalEvent) {
	c.seen = true
	c.prompted = c.t.add(e, c.js) || c.prompted
}

func (c *journalCount) done() {
	if !c.seen {
		return
	}
	c.t.endEdits(c.js)
	c.t.Sessions++
	c.t.WithPrompts += b2i(c.prompted)
	if c.js.turnsSince >= 0 {
		c.t.PromptTurns = append(c.t.PromptTurns, float64(c.js.turnsSince))
	}
	if c.js.mainSince > 0 {
		c.t.MainPerPrompt = append(c.t.MainPerPrompt, float64(c.js.mainSince))
	}
	for host := range c.js.failedHosts {
		c.t.FetchFailedHosts[sha256.Sum256([]byte(host))]++
	}
}

// scan counts one journal into t, and its events at or after since into
// recent, which counts it as a session only when one of them is. It returns
// the earliest of those events' times, zero when there is none.
func (t *tally) scan(path string, recent *tally, since time.Time) (first time.Time) {
	f, err := os.Open(path) // #nosec G304 -- a journal under the service's own COPILOT_HOME.
	if err != nil {
		t.Skipped++
		return
	}
	defer func() { _ = f.Close() }()
	all, last := newJournalCount(t, true), newJournalCount(recent, false)
	r := bufio.NewReader(f)
	for {
		line, err := r.ReadBytes('\n')
		if line = bytes.TrimSpace(line); len(line) > 0 {
			var e journalEvent
			if json.Unmarshal(line, &e) != nil {
				t.Skipped++
			} else {
				all.add(&e)
				if at, err := time.Parse(time.RFC3339Nano, e.Timestamp); err == nil && !at.Before(since) {
					last.add(&e)
					if first.IsZero() || at.Before(first) {
						first = at
					}
				}
			}
		}
		if err != nil {
			if !errors.Is(err, io.EOF) {
				t.Skipped++
			}
			break
		}
	}
	all.done()
	last.done()
	return first
}
