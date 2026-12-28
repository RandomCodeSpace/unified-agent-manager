package web

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/stats"
)

// sessionStatsFile holds the last scan as key=value lines, beside the store.
const sessionStatsFile = "session-stats.txt"

// sessionStatsCacheFile holds each journal's counts beside the store, so a
// scan reads only the journals that changed. Like the journals it is local to
// this machine: it holds tool and model names and hashes, and no other text.
const sessionStatsCacheFile = "session-stats.cache"

// sessionStatsFresh is how long a scan is served before opening the page
// starts the next one.
const sessionStatsFresh = time.Hour

// SessionStat is one key=value line. Keys are "<group>.<name>".
type SessionStat struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// SessionStats is GET /api/session-stats: counts over every Copilot session
// journal on this server, uam's own counts and its configuration. Recent is the
// journal counts again over the events of the last 7 days. It holds no prompt,
// reply, command or tool output text.
//
// It is the last scan as stored. Scanning says a scan is running in the
// background and the counts will change; Error is why the last one failed.
type SessionStats struct {
	Path     string        `json:"path"`
	Stats    []SessionStat `json:"stats"`
	Recent   []SessionStat `json:"recent"`
	Scanning bool          `json:"scanning"`
	Error    string        `json:"error,omitempty"`
}

// statsScan is the one session-stats scan that may run in the background,
// and why the last one failed.
type statsScan struct {
	mu      sync.Mutex
	running bool
	failed  string
}

// LastSessionStats is GET /api/session-stats: the last scan as stored. When
// there is none, it is older than sessionStatsFresh or rescan is set, it
// starts a scan in the background unless one is running; Scanning says one
// is. Opening the page inside that hour reads no journal.
func (m *Manager) LastSessionStats(rescan bool, extra ...SessionStat) SessionStats {
	s := &m.statsScan
	s.mu.Lock()
	defer s.mu.Unlock()
	// Under the lock: a scan that has ended has written its file.
	out, ok := m.readSessionStats(filepath.Join(filepath.Dir(m.store.Path()), sessionStatsFile))
	var at time.Time
	for _, stat := range out.Stats {
		if stat.Key == "scan.at" {
			at, _ = time.Parse(time.RFC3339, stat.Value)
		}
	}
	if (rescan || !ok || m.now().Sub(at) >= sessionStatsFresh) && !s.running {
		m.mu.Lock()
		if s.running = !m.closed; s.running {
			m.wg.Add(1)
		}
		m.mu.Unlock()
		if s.running {
			s.failed = ""
			go func() {
				defer log.Recover("session stats scan")
				defer m.wg.Done()
				err := errors.New("the scan stopped")
				defer func() {
					s.mu.Lock()
					defer s.mu.Unlock()
					s.running = false
					if err != nil {
						s.failed = err.Error()
					}
				}()
				_, err = m.SessionStats(m.ctx, extra...)
			}()
		}
	}
	out.Scanning, out.Error = s.running, s.failed
	return out
}

// readSessionStats reads a scan back from its file; ok is false when there
// is none.
func (m *Manager) readSessionStats(path string) (SessionStats, bool) {
	out := SessionStats{Path: path, Stats: []SessionStat{}, Recent: []SessionStat{}}
	if m.store.Records() != nil {
		out.Path = m.store.Path()
	}
	data, err := m.store.Records().Read(path) // #nosec G304 -- uam's own file beside its store.
	if err != nil {
		return out, false
	}
	for line := range strings.Lines(string(data)) {
		key, value, ok := strings.Cut(strings.TrimSuffix(line, "\n"), "=")
		if !ok {
			continue
		}
		if recent, ok := strings.CutPrefix(key, "7d."); ok {
			out.Recent = append(out.Recent, SessionStat{recent, value})
		} else {
			out.Stats = append(out.Stats, SessionStat{key, value})
		}
	}
	return out, len(out.Stats) > 0
}

// SessionStats counts every session journal under COPILOT_HOME (stats.Count),
// adds uam's own counts and configuration (extra first among them), writes the
// summary to sessionStatsFile, the recent counts after it as "7d."-prefixed
// lines, and returns it as stored.
func (m *Manager) SessionStats(ctx context.Context, extra ...SessionStat) (SessionStats, error) {
	scope, err := m.configurationScope("")
	if err != nil {
		return SessionStats{}, err
	}
	journals, _ := filepath.Glob(filepath.Join(scope.base, "session-state", "*", "events.jsonl"))
	dir := filepath.Dir(m.store.Path())
	counts, err := stats.CountWithRecords(ctx, journals, filepath.Join(dir, sessionStatsCacheFile), time.Now(), m.store.Records())
	if err != nil {
		return SessionStats{}, err
	}
	var b strings.Builder
	write := func(prefix string, s SessionStat) {
		b.WriteString(prefix)
		b.WriteString(s.Key)
		b.WriteByte('=')
		b.WriteString(s.Value)
		b.WriteByte('\n')
	}
	for _, s := range counts.All {
		write("", SessionStat(s))
	}
	for _, s := range slices.Concat(m.uamStats(), extra, m.configStats(), m.skillStats(scope)) {
		write("", s)
	}
	for _, s := range counts.Recent {
		write("7d.", SessionStat(s))
	}
	path := filepath.Join(dir, sessionStatsFile)
	if err := m.store.Records().Write(path, ".session-stats-*", []byte(b.String())); err != nil {
		return SessionStats{}, err
	}
	if err := counts.SaveCache(); err != nil {
		return SessionStats{}, err
	}
	out, _ := m.readSessionStats(path)
	return out, nil
}

// skillStats counts the skills Copilot lists on this server now, and those
// switched on; none when it cannot list them.
func (m *Manager) skillStats(scope configurationScope) []SessionStat {
	provider, skillDirs, projectPaths := m.configurationDiscoverer(scope)
	if provider == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(m.ctx, 15*time.Second)
	defer cancel()
	catalog, err := provider.DiscoverSkills(ctx, projectPaths, skillDirs)
	if err != nil {
		return nil
	}
	enabled := 0
	for _, d := range catalog.Definitions {
		enabled += b2i(d.Enabled == nil || *d.Enabled)
	}
	return []SessionStat{{"config.skills_installed", strconv.Itoa(len(catalog.Definitions))}, {"config.skills_enabled", strconv.Itoa(enabled)}}
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

func (s *Server) handleSessionStats(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.m.LastSessionStats(r.URL.Query().Get("scan") == "1", SessionStat{"config.uam_version", cmp.Or(s.version, "unknown")}))
}
