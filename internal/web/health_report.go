package web

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"reflect"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// The report is a text file the owner can send to someone who helps. It is
// built from what is known to be safe, not cleaned of what is not: the
// checks' own words, switches and numbers of the settings, counts, and log
// lines rebuilt from the fields below. Anything else is left out.

const (
	// reportLogLines is how many log lines the report ends with.
	reportLogLines = 200
	messageLeftOut = "(message left out)"
)

var (
	// logMessageRE is the form of uam's own log messages, which are constants
	// in its source (TestLogMessagesAreConstants). A message of another form
	// came from elsewhere.
	logMessageRE = regexp.MustCompile(`^[A-Za-z][A-Za-z ,;:'()_-]{0,159}$`)
	// reportNumbers are the log fields that hold a number or a switch.
	reportNumbers = []string{
		"canceled", "code", "commits", "conversations", "count", "dropped_lines", "entries", "errors", "failed", "files",
		"forced", "idle", "interrupted", "limit", "network", "new_token", "pid", "records", "replies", "silence_ms", "size",
		"status", "stopped", "tasks", "truncated",
	}
	// reportWords are the log fields that hold one of a few known words.
	reportWords = map[string]*regexp.Regexp{
		"method":   regexp.MustCompile(`^(GET|HEAD|POST|PUT|PATCH|DELETE)$`),
		"provider": regexp.MustCompile(`^copilot$`),
		"running":  releaseWordRE,
		"signal":   regexp.MustCompile(`^(terminated|interrupt|hangup)$`),
		"version":  releaseWordRE,
	}
	// releaseWordRE is a release, such as 1.0.127 or v0.9.0-alpha.20261223.1.
	releaseWordRE = regexp.MustCompile(`^v?\d{1,4}(\.\d{1,4}){2}(-(alpha|beta|rc)?(\.?\d{1,14}){1,3})?$`)
	// osNameRE is a distribution's name and version.
	osNameRE = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9 .()/_+-]{0,79}$`)
	// kernelRE is a kernel release, such as 6.8.0-45-generic.
	kernelRE = regexp.MustCompile(`^\d+\.\d+[A-Za-z0-9.+_-]{0,60}$`)
)

// Report is the report's text, with the checks as the page shows them.
func (s *Server) Report(ctx context.Context) string {
	h := s.lastHealth(ctx)
	var b strings.Builder
	line := func(format string, args ...any) { fmt.Fprintf(&b, format+"\n", args...) }
	line("UAM report, %s", s.m.now().UTC().Format(time.RFC3339))
	line("It has no names, paths, addresses, prompts, keys or values of environment variables.")

	line("\nVersions")
	line("  UAM %s, %s", s.version, runtime.Version())
	line("  %s, %s", osName("/etc/os-release"), kernelName())

	line("\nChecks, %s", h.CheckedAt.UTC().Format(time.RFC3339))
	states := map[string]string{healthOK: "OK", healthLook: "look at this", healthBroken: "broken"}
	for _, c := range h.Checks {
		line("  [%s] %s: %s", states[c.State], c.Name, c.Text)
	}

	line("\nSettings that are switches or numbers")
	for _, setting := range settingLines(s.m.Settings()) {
		line("  %s", setting)
	}

	line("\nCounts")
	projects, threads := s.m.reportCounts()
	line("  Projects: %d", projects)
	for _, state := range slices.Sorted(maps.Keys(threads)) {
		line("  Threads %s: %d", state, threads[state])
	}

	lines := lastLines(log.Files(), reportLogLines)
	line("\nLast %d log lines, with known fields only", len(lines))
	for _, l := range lines {
		line("  %s", reportLogLine(l))
	}
	return b.String()
}

// settingLines are the settings that are a switch or a number, by their key.
// Everything else can hold a name, a path, an address, a text or a key.
func settingLines(set Settings) []string {
	var out []string
	v := reflect.ValueOf(set)
	for _, field := range reflect.VisibleFields(v.Type()) {
		name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
		f := v.FieldByIndex(field.Index)
		kind := f.Kind()
		if kind == reflect.Pointer {
			kind = f.Type().Elem().Kind()
		}
		if kind < reflect.Bool || kind > reflect.Float64 {
			continue
		}
		switch {
		case f.Kind() == reflect.Pointer && f.IsNil():
			out = append(out, name+": default")
		default:
			out = append(out, fmt.Sprintf("%s: %v", name, reflect.Indirect(f).Interface()))
		}
	}
	slices.Sort(out)
	return out
}

// reportCounts counts the Projects, and the Threads by their stage and state.
func (m *Manager) reportCounts() (projects int, threads map[string]int) {
	threads = map[string]int{}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, p := range m.projects {
		if !p.Scratch {
			projects++
		}
	}
	for _, s := range m.sessions {
		threads[cmp.Or(s.stage, "active")+", "+strings.ReplaceAll(s.state(), "_", " ")]++
	}
	return projects, threads
}

// osName is the distribution as path (os-release) names it.
func osName(path string) string {
	data, _ := os.ReadFile(path) // #nosec G304 -- the system's own description.
	for l := range strings.Lines(string(data)) {
		if v, ok := strings.CutPrefix(strings.TrimSpace(l), "PRETTY_NAME="); ok {
			if name := strings.Trim(v, `"'`); osNameRE.MatchString(name) {
				return name
			}
		}
	}
	return runtime.GOOS
}

func kernelName() string {
	var u unix.Utsname
	if err := unix.Uname(&u); err != nil {
		return "kernel not known"
	}
	release := unix.ByteSliceToString(u.Release[:])
	if !kernelRE.MatchString(release) {
		release = "not known"
	}
	return "kernel " + release + " " + runtime.GOARCH
}

// lastLines are the last n lines of the log in files, newest file first.
func lastLines(files []string, n int) []string {
	var out []string
	for _, file := range files {
		data, err := os.ReadFile(file) // #nosec G304 -- uam's own log files.
		if err != nil {
			continue
		}
		lines := strings.Split(strings.TrimRight(string(data), "\n"), "\n")
		if lines[0] == "" {
			continue
		}
		if missing := n - len(out); len(lines) > missing {
			lines = lines[len(lines)-missing:]
		}
		out = append(lines, out...)
		if len(out) >= n {
			break
		}
	}
	return out
}

// safeMessage is msg when it has the form of uam's own messages.
func safeMessage(msg string) string {
	if logMessageRE.MatchString(msg) {
		return msg
	}
	return messageLeftOut
}

// reportLogLine rebuilds a log line from its time, level, message and the
// fields known to be safe, each only with a value of its own kind.
func reportLogLine(raw string) string {
	var fields map[string]any
	var rec logRecord
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	if dec.Decode(&fields) != nil || json.Unmarshal([]byte(raw), &rec) != nil {
		return "(line left out)"
	}
	level := rec.Level
	if !slices.Contains([]string{"DEBUG", "INFO", "WARN", "ERROR"}, level) {
		level = "?"
	}
	out := []string{rec.Time.UTC().Format(time.RFC3339), level, safeMessage(rec.Msg)}
	for _, key := range slices.Sorted(maps.Keys(fields)) {
		switch v := fields[key].(type) {
		case bool, json.Number:
			if slices.Contains(reportNumbers, key) {
				out = append(out, fmt.Sprintf("%s=%v", key, v))
			}
		case string:
			if re := reportWords[key]; re != nil && re.MatchString(v) {
				out = append(out, key+"="+v)
			}
		}
	}
	return strings.Join(out, " ")
}

// handleHealthReport is GET /api/health/report: the report as text, with
// the checks of the last run.
func (s *Server) handleHealthReport(w http.ResponseWriter, r *http.Request) {
	if otherOrigin(r) {
		writeError(w, http.StatusForbidden, "cross-origin request rejected")
		return
	}
	w.Header().Set(headerContentType, "text/plain; charset=utf-8")
	w.Header().Set(headerContentDisposition, fmt.Sprintf("attachment; filename=%q", "uam-report-"+s.m.now().Format("2006-01-02")+".txt"))
	_, _ = io.WriteString(w, s.Report(r.Context()))
}
