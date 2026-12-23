package charts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// fakeCore is a service with the Threads "t1" and "t2" of the Project "p1",
// whose folder is work. It keeps the pins, and the pin count that the pages
// last got.
type fakeCore struct {
	dir, work string
	at        time.Time
	pins      []store.WebChart
	count     int
	// gone is the Thread that was deleted while a call wrote its chart, and
	// full why the service saves nothing.
	gone string
	full error
}

func (c *fakeCore) Now() time.Time             { return c.at }
func (c *fakeCore) DataDir() string            { return c.dir }
func (c *fakeCore) ThreadDir(id string) string { return filepath.Join(c.dir, "uploads", id) }

func (c *fakeCore) Thread(id string) (feature.Thread, error) {
	if id != "t1" && id != "t2" {
		return feature.Thread{}, feature.Errorf(http.StatusNotFound, "session not found")
	}
	return feature.Thread{ID: id, ProjectID: "p1"}, nil
}

func (c *fakeCore) StartCall(ctx context.Context, id string) (context.Context, func(), error) {
	_, err := c.Thread(id)
	return ctx, func() {}, err
}

func (c *fakeCore) ThreadWritten(id string, _ ...feature.Frame) error {
	if id == c.gone {
		return feature.Errorf(http.StatusNotFound, "session not found")
	}
	return nil
}

func (c *fakeCore) ProjectDir(id string) (string, error) {
	if id != "p1" {
		return "", feature.Errorf(http.StatusNotFound, "project not found")
	}
	return c.work, nil
}

func (c *fakeCore) Pins(id string) ([]store.WebChart, error) {
	if _, err := c.ProjectDir(id); err != nil {
		return nil, err
	}
	return slices.Clone(c.pins), nil
}

func (c *fakeCore) ChangePins(id string, change func(*[]store.WebChart) error) error {
	pins, err := c.Pins(id)
	if err == nil {
		err = change(&pins)
	}
	if err == nil {
		err = c.full
	}
	if err != nil {
		return err
	}
	c.pins, c.count = pins, Shown(pins)
	return nil
}

func newCharts(t *testing.T) (*Feature, *fakeCore) {
	t.Helper()
	c := &fakeCore{dir: t.TempDir(), work: t.TempDir(), at: time.Now()}
	return New(c), c
}

// chartCall calls uam_chart in the Thread "t1".
func chartCall(t *testing.T, f *Feature, callID, args string) agentapi.HostToolResult {
	t.Helper()
	return f.Call(t.Context(), "t1", agentapi.HostToolCall{TaskID: "t1", Name: ToolName, CallID: callID, Arguments: json.RawMessage(args)})
}

// storeChart stores c as the chart the Thread "t1" drew with the call callID,
// as an earlier uam_chart did for a command chart.
func storeChart(t *testing.T, f *Feature, callID string, c Chart) {
	t.Helper()
	noErr(t, feature.WritePrivateJSON(f.core.DataDir(), f.chartFile("t1", callID), c))
}

func writeFile(t *testing.T, path, text string) {
	t.Helper()
	noErr(t, os.WriteFile(path, []byte(text), 0o600))
}

func noErr(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func statusOf(err error) int {
	status, _ := feature.ErrorStatus(err)
	return status
}

// commandChart is a chart an earlier uam drew from spec's command, run in dir.
func commandChart(t *testing.T, spec ChartSpec, dir string) Chart {
	t.Helper()
	data, err := readChart(t.Context(), spec, dir, chartInput{})
	noErr(t, err)
	return Chart{ChartSpec: spec, ChartData: data}
}

// A chart an earlier uam drew from a command keeps it only on the owner's
// pin. The owner's Refresh runs it again in the Project folder without the
// model, at most once a minute; opening the Project's charts runs nothing.
func TestOwnerPinOfACommandChartRunsOnlyOnRefresh(t *testing.T) {
	t.Parallel()
	f, core := newCharts(t)
	dir := core.work
	writeFile(t, filepath.Join(dir, "rows.csv"), "day,commits,files\n09-01,3,1\n09-02,5,4\n09-03,0,0\n")
	storeChart(t, f, "call-1", commandChart(t, ChartSpec{Title: "Commits per day", Kind: "line", X: "day", Y: []string{"commits", "files"}, Command: "cat rows.csv", Format: "csv"}, dir))
	chart, err := f.Chart("t1", "call-1")
	if err != nil || chart.Command != "cat rows.csv" || !slices.Equal(chart.Labels, []string{"09-01", "09-02", "09-03"}) ||
		len(chart.Series) != 2 || !slices.Equal(chart.Series[1].Values, []float64{1, 4, 0}) || chart.PinnedID != "" {
		t.Fatalf("chart = %+v, %v", chart, err)
	}

	pin, err := f.Pin("t1", "call-1", true)
	if err != nil || pin.Command != "cat rows.csv" || !pin.ByOwner || pin.ProjectID != "p1" || !slices.Equal(pin.Labels, chart.Labels) {
		t.Fatalf("pin = %+v, %v", pin, err)
	}
	if again, err := f.Pin("t1", "call-1", true); err != nil || again.ID != pin.ID {
		t.Fatalf("pinning again = %+v, %v", again, err)
	}
	if chart, _ := f.Chart("t1", "call-1"); chart.PinnedID != pin.ID {
		t.Fatalf("pinned id = %q", chart.PinnedID)
	}
	if n := core.count; n != 1 {
		t.Fatalf("project charts = %d", n)
	}

	writeFile(t, filepath.Join(dir, "rows.csv"), "day,commits,files\n09-01,3,1\n09-02,5,4\n09-03,2,2\n09-04,7,3\n")
	if _, err := f.Refresh(t.Context(), "p1", pin.ID, false); statusOf(err) != 429 || !strings.Contains(err.Error(), "less than a minute") {
		t.Fatalf("refresh within a minute = %v", err)
	}
	core.at = time.Now().Add(2 * time.Minute)
	got, err := f.Refresh(t.Context(), "p1", pin.ID, false)
	if err != nil || len(got.Labels) != 4 || got.Series[0].Values[3] != 7 || got.Error != "" {
		t.Fatalf("refresh = %+v, %v", got, err)
	}
	writeFile(t, filepath.Join(dir, "rows.csv"), "day,commits,files\n09-01,1,1\n")
	core.at = time.Now().Add(2 * time.Hour)
	if got, err := f.Refresh(t.Context(), "p1", pin.ID, true); err != nil || len(got.Labels) != 4 {
		t.Fatalf("opening the charts after an hour = %+v, %v; want the rows as they were", got, err)
	}

	// A failing refresh keeps the last good rows and says why.
	writeFile(t, filepath.Join(dir, "rows.csv"), "day,commits,files\n09-01,x,1\n")
	core.at = time.Now().Add(3 * time.Hour)
	if got, err := f.Refresh(t.Context(), "p1", pin.ID, false); err != nil || len(got.Labels) != 4 || !strings.Contains(got.Error, `commits is "x", not a number`) {
		t.Fatalf("a failed refresh = %+v, %v", got, err)
	}
	if list, err := f.Pinned("p1"); err != nil || len(list) != 1 || list[0].Error == "" {
		t.Fatalf("pinned = %+v, %v", list, err)
	}

	noErr(t, f.Unpin("p1", pin.ID))
	if list, err := f.Pinned("p1"); err != nil || len(list) != 0 || core.count != 0 {
		t.Fatalf("after unpin = %+v, %v", list, err)
	}
	if _, err := os.Stat(f.pinFile(pin.ID)); !os.IsNotExist(err) {
		t.Fatalf("the rows outlived the pin: %v", err)
	}
}

// A pin stored with a command but not by the owner's Pin (an agent's pin
// from before, which recorded no maker) shows its last rows as a snapshot:
// neither Refresh nor opening the charts runs it.
func TestStoredPinNotByTheOwnerNeverRuns(t *testing.T) {
	t.Parallel()
	f, core := newCharts(t)
	marker := filepath.Join(core.work, "ran")
	id, err := feature.NewUUID()
	noErr(t, err)
	core.pins = []store.WebChart{{ID: id, Title: "Agent pin", Kind: "bar", X: "k", Y: []string{"v"},
		Command: "touch " + marker + "; printf 'k,v\\na,1\\n'", Format: "csv", PinnedAt: time.Now()}}
	noErr(t, feature.WritePrivateJSON(filepath.Dir(f.pinRoot()), f.pinFile(id), pinData{ChartData: ChartData{Labels: []string{"old"}, Series: []ChartSeries{{Name: "v", Values: []float64{2}}}}}))
	list, err := f.Pinned("p1")
	if err != nil || len(list) != 1 || list[0].Command != "" || list[0].Format != "" || list[0].ByOwner || !slices.Equal(list[0].Labels, []string{"old"}) {
		t.Fatalf("pinned = %+v, %v", list, err)
	}
	if _, err := f.Refresh(t.Context(), "p1", id, false); statusOf(err) != 409 {
		t.Fatalf("refresh = %v, want the snapshot refusal", err)
	}
	if got, err := f.Refresh(t.Context(), "p1", id, true); err != nil || !slices.Equal(got.Labels, []string{"old"}) {
		t.Fatalf("opening = %+v, %v", got, err)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("the stored pin's command ran")
	}
}

// uam_chart runs no command: the agent runs it with its shell
// tool, where the owner's rules apply, and passes the rows. Inline rows
// make a chart that pins as a snapshot that never re-runs.
func TestChartRefusesACommandAndTakesRows(t *testing.T) {
	t.Parallel()
	f, core := newCharts(t)
	marker := filepath.Join(core.work, "ran")
	for i, args := range []string{
		fmt.Sprintf(`{"title":"t","kind":"bar","x":"k","y":"v","command":"touch %s; echo k,v","format":"csv"}`, marker),
		fmt.Sprintf(`{"title":"t","kind":"bar","x":"k","y":"v","command":"touch %s; echo k,v"}`, marker),
		fmt.Sprintf(`{"title":"t","kind":"echarts","command":"touch %s","format":"json"}`, marker),
	} {
		id := fmt.Sprint("c", i)
		if res := chartCall(t, f, id, args); !res.Failed || !strings.Contains(res.Text, "runs no commands") || !strings.Contains(res.Text, "shell tool") {
			t.Fatalf("a command = %+v", res)
		}
		if _, err := f.Chart("t1", id); statusOf(err) != 404 {
			t.Fatalf("a refused call left a chart: %v", err)
		}
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("the command ran")
	}
	res := chartCall(t, f, "c2", `{"title":"Lines per file type","kind":"bar","x":"ext","y":"lines","data":[{"ext":"go","lines":1200},{"ext":"ts","lines":"800"}]}`)
	if res.Failed || !strings.Contains(res.Text, "from 2 rows") {
		t.Fatalf("inline rows = %+v", res)
	}
	pin, err := f.Pin("t1", "c2", true)
	if err != nil || pin.Command != "" || !slices.Equal(pin.Series[0].Values, []float64{1200, 800}) {
		t.Fatalf("pin = %+v, %v", pin, err)
	}
	if _, err := f.Refresh(t.Context(), "p1", pin.ID, false); statusOf(err) != 409 {
		t.Fatalf("refreshing a snapshot = %v", err)
	}
	if got, err := f.Refresh(t.Context(), "p1", pin.ID, true); err != nil || got.ID != pin.ID {
		t.Fatalf("opening a snapshot = %+v, %v", got, err)
	}
}

// A pinned chart's command that fails, prints too much or prints no usable
// rows gives the reason, which a refresh keeps beside the last rows.
func TestChartCommandOutputRefusals(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	for _, tc := range []struct{ y, command, format, want string }{
		{"n", `printf 'k,v\na,1\n'`, "csv", `no field "n"; their fields are: k, v`},
		{"v", "echo oops >&2; exit 3", "csv", "exit status 3: oops"},
		{"v", "head -c 1100000 /dev/zero", "csv", "more than 1024 KiB"},
		{"v", "echo '[1,'", "json", "not a JSON array of objects"},
		{"v", "true", "json", "no rows"},
	} {
		spec := ChartSpec{Title: "t", Kind: "bar", X: "k", Y: []string{tc.y}, Command: tc.command, Format: tc.format}
		if _, err := readChart(t.Context(), spec, dir, chartInput{}); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("command %q: %v; want %q", tc.command, err, tc.want)
		}
	}
}

// Bad input is refused with a message the model can act on.
func TestChartRefusals(t *testing.T) {
	t.Parallel()
	f, _ := newCharts(t)
	many := make([]string, maxChartRows+1)
	for i := range many {
		many[i] = fmt.Sprintf(`{"k":"%d","v":1}`, i)
	}
	for _, tc := range []struct{ args, want string }{
		{`{"title":"t","kind":"pie","x":"k","y":["v"],"data":[{"k":"a","v":1}]}`, "kind must be line or bar"},
		{`{"title":"","kind":"bar","x":"k","y":["v"],"data":[{"k":"a","v":1}]}`, "title is required"},
		{`{"title":"t","kind":"bar","x":"k","y":["v"]}`, "pass the rows as data"},
		{`{"title":"t","kind":"bar","x":"k","y":["v"],"command":"echo","format":"csv","data":[]}`, "runs no commands"},
		{`{"title":"t","kind":"bar","x":"k","y":["a","b","c","d","e"],"data":[{"k":"a"}]}`, "at most 4 series"},
		{`{"title":"t","kind":"bar","x":"k","y":["v"],"data":[{"k":"a","v":1},{"k":"a","v":2}]}`, "same x value \"a\""},
		{`{"title":"t","kind":"bar","x":"k","y":["v"],"data":[{"k":"a","v":"many"}]}`, `row 1: v is "many", not a number`},
		{`{"title":"t","kind":"bar","x":"k","y":["v"],"data":[` + strings.Join(many, ",") + `]}`, "501 rows; a chart takes at most 500"},
		{`{"title":"t\u0007","kind":"bar","x":"k","y":["v"],"data":[{"k":"a","v":1}]}`, "control character"},
	} {
		if res := chartCall(t, f, "bad", tc.args); !res.Failed || !strings.Contains(res.Text, tc.want) {
			t.Errorf("uam_chart %.80s = %+v; want %q", tc.args, res, tc.want)
		}
	}
}

// JSON output is an array of objects or one object per line; numbers may
// be strings, and x values may be numbers.
func TestChartReadsJSONOutput(t *testing.T) {
	t.Parallel()
	spec := ChartSpec{Title: "t", Kind: "line", X: "n", Y: []string{"v"}, Command: "x", Format: "json"}
	for _, out := range []string{`[{"n":1,"v":2.5},{"n":2,"v":"3"}]`, "{\"n\":1,\"v\":2.5}\n{\"n\":2,\"v\":\"3\"}\n"} {
		rows, fields, err := parseChartOutput("json", []byte(out))
		noErr(t, err)
		labels, series, err := chartRows(spec, rows, fields)
		if err != nil || !slices.Equal(labels, []string{"1", "2"}) || !slices.Equal(series[0].Values, []float64{2.5, 3}) {
			t.Fatalf("%q: %q %+v %v", out, labels, series, err)
		}
	}
}

// A call draws a chart for its own Thread only, and answers not found when
// the thread was deleted while it wrote.
func TestChartCall(t *testing.T) {
	t.Parallel()
	f, core := newCharts(t)
	args := json.RawMessage(`{"title":"t","kind":"bar","x":"k","y":"v","data":[{"k":"a","v":1}]}`)
	for name, call := range map[string]agentapi.HostToolCall{
		"another thread's call": {TaskID: "t2", CallID: "c1", Arguments: args},
		"no id":                 {TaskID: "t1", Arguments: args},
		"long id":               {TaskID: "t1", CallID: strings.Repeat("c", feature.MaxCallID+1), Arguments: args},
	} {
		if res := f.Call(t.Context(), "t1", call); !res.Failed || res.Text == "" {
			t.Errorf("%s = %+v", name, res)
		}
	}
	if res := f.Call(t.Context(), "gone", agentapi.HostToolCall{TaskID: "gone", CallID: "c1", Arguments: args}); !res.Failed || res.Text != "session not found" {
		t.Errorf("a missing Thread's call = %+v", res)
	}
	if res := chartCall(t, f, "c1", string(args)); res.Failed || !strings.Contains(res.Text, "from 1 row.") || !strings.Contains(res.Text, `pin_chart is "c1"`) {
		t.Fatalf("call = %+v", res)
	}
	for _, id := range []string{"", "c2", strings.Repeat("c", feature.MaxCallID+1)} {
		if _, err := f.Chart("t1", id); statusOf(err) != http.StatusNotFound {
			t.Errorf("chart %.5q = %v", id, err)
		}
	}
	if _, err := f.Chart("t2", "c1"); statusOf(err) != http.StatusNotFound {
		t.Errorf("another Thread's chart = %v", err)
	}
	core.gone = "t1"
	if res := chartCall(t, f, "c3", string(args)); !res.Failed || res.Text != "session not found" {
		t.Fatalf("a call of a deleted Thread = %+v", res)
	}
	// A folder that is a file takes no chart.
	noErr(t, os.WriteFile(core.ThreadDir("t2"), nil, 0o600))
	if res := f.Call(t.Context(), "t2", agentapi.HostToolCall{TaskID: "t2", CallID: "c1", Arguments: args}); !res.Failed || !strings.Contains(res.Text, "try again") {
		t.Fatalf("a chart that was not stored = %+v", res)
	}
}

// pinRows are the rows files of the pinned charts.
func pinRows(t *testing.T, f *Feature) []string {
	t.Helper()
	entries, err := os.ReadDir(f.pinRoot())
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

// A pin that is refused, not saved or there already leaves no rows behind.
func TestPinKeepsRowsOnlyOfASavedPin(t *testing.T) {
	t.Parallel()
	f, core := newCharts(t)
	for i := range maxPinnedCharts + 1 {
		if res := chartCall(t, f, fmt.Sprint("c", i), `{"title":"t","kind":"bar","x":"k","y":"v","data":[{"k":"a","v":1}]}`); res.Failed {
			t.Fatal(res.Text)
		}
	}
	core.full = errors.New("the disk is full")
	if _, err := f.Pin("t1", "c0", true); err == nil || !strings.Contains(err.Error(), "save pinned chart: the disk is full") {
		t.Fatalf("a pin that was not saved = %v", err)
	}
	core.full = nil
	if rows := pinRows(t, f); len(rows) != 0 {
		t.Fatalf("rows after a pin that was not saved = %q", rows)
	}
	for i := range maxPinnedCharts {
		if _, err := f.Pin("t1", fmt.Sprint("c", i), true); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := f.Pin("t1", fmt.Sprint("c", maxPinnedCharts), true); statusOf(err) != http.StatusConflict {
		t.Fatalf("a pin past the limit = %v", err)
	}
	again, err := f.Pin("t1", "c0", true)
	if err != nil || again.ID != core.pins[0].ID || len(again.Labels) != 1 {
		t.Fatalf("a chart pinned again = %+v, %v", again, err)
	}
	if rows := pinRows(t, f); len(rows) != maxPinnedCharts || core.count != maxPinnedCharts {
		t.Fatalf("%d rows files and %d pins, want %d", len(rows), core.count, maxPinnedCharts)
	}
	if err := f.Unpin("p1", "nope"); statusOf(err) != http.StatusNotFound {
		t.Fatalf("unpinning no pin = %v", err)
	}
	core.full = errors.New("the disk is full")
	if err := f.Unpin("p1", again.ID); err == nil || !strings.Contains(err.Error(), "save pinned charts: the disk is full") {
		t.Fatalf("an unpin that was not saved = %v", err)
	}
	core.full = nil
	if _, err := f.UnpinCall("p1", "t2", "c0"); err == nil {
		t.Fatal("a Thread unpinned another Thread's chart")
	}
	if id, err := f.UnpinCall("p1", "t1", "c0"); err != nil || id != again.ID || len(core.pins) != maxPinnedCharts-1 {
		t.Fatalf("unpin by call = %q, %v", id, err)
	}
	if _, err := f.UnpinCall("p2", "t1", "c1"); statusOf(err) != http.StatusNotFound {
		t.Fatalf("unpin in an unknown Project = %v", err)
	}
}

// Sweep removes the rows of pins that are gone, and nothing else.
func TestSweep(t *testing.T) {
	t.Parallel()
	f, _ := newCharts(t)
	f.Sweep(nil) // no folder yet
	noErr(t, os.MkdirAll(f.pinRoot(), 0o700))
	for _, name := range []string{"kept.json", "gone.json", ".chart-1", "notes.txt"} {
		writeFile(t, filepath.Join(f.pinRoot(), name), "{}")
	}
	f.Sweep([]store.WebChart{{ID: "kept"}})
	if rows := pinRows(t, f); !slices.Equal(rows, []string{"kept.json", "notes.txt"}) {
		t.Fatalf("after the sweep = %q", rows)
	}
}

// One refresh of a chart runs at a time, and one whose page went ends.
func TestOneRefreshAtATime(t *testing.T) {
	t.Parallel()
	f, core := newCharts(t)
	id, err := feature.NewUUID()
	noErr(t, err)
	gate := filepath.Join(core.work, "gate")
	core.pins = []store.WebChart{{ID: id, Title: "t", Kind: "bar", X: "k", Y: []string{"v"}, ByOwner: true, Format: "csv",
		Command: "touch " + gate + "; while [ -e " + gate + " ]; do sleep 0.01; done; printf 'k,v\\na,1\\n'"}}
	done := make(chan error, 1)
	go func() {
		_, err := f.Refresh(context.Background(), "p1", id, false)
		done <- err
	}()
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(time.Millisecond) {
		if _, err := os.Stat(gate); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the command did not start")
		}
	}
	if _, err := f.Refresh(t.Context(), "p1", id, false); statusOf(err) != http.StatusConflict {
		t.Errorf("a refresh during another = %v", err)
	}
	noErr(t, os.Remove(gate))
	noErr(t, <-done)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	core.at = core.at.Add(time.Hour)
	if _, err := f.Refresh(ctx, "p1", id, false); !errors.Is(err, context.Canceled) {
		t.Errorf("a refresh whose page went = %v", err)
	}
	if _, err := f.Refresh(t.Context(), "p1", "nope", false); statusOf(err) != http.StatusNotFound {
		t.Errorf("refreshing no pin = %v", err)
	}
}

// A spec that a chart cannot be drawn or run again from is refused.
func TestChartSpecRefusals(t *testing.T) {
	t.Parallel()
	ok := ChartSpec{Title: "t", Kind: "bar", X: "k", Y: []string{"v"}}
	for want, change := range map[string]func(*ChartSpec){
		"title is longer than 120 characters": func(s *ChartSpec) { s.Title = strings.Repeat("x", maxChartTitle+1) },
		"y needs at least one field":          func(s *ChartSpec) { s.Y = nil },
		`y field "v" is repeated`:             func(s *ChartSpec) { s.Y = []string{"v", "v"} },
		`y field "k" is repeated or is the x`: func(s *ChartSpec) { s.Y = []string{"k"} },
		"command is longer than 4000 bytes": func(s *ChartSpec) {
			s.Command, s.Format = strings.Repeat("x", maxChartCommand+1), "csv"
		},
		"command has a control character":        func(s *ChartSpec) { s.Command, s.Format = "a\x00b", "csv" },
		"format must be csv or json":             func(s *ChartSpec) { s.Command = "true" },
		"format applies only to a command":       func(s *ChartSpec) { s.Format = "csv" },
		"format must be json for an echarts":     func(s *ChartSpec) { *s = ChartSpec{Title: "t", Kind: "echarts", Command: "true", Format: "csv"} },
		"echarts puts axes and data in options;": func(s *ChartSpec) { s.Kind = "echarts" },
	} {
		spec := ok
		change(&spec)
		if err := spec.check(); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%+.100v: %v; want %q", spec, err, want)
		}
	}
	if err := ok.check(); err != nil {
		t.Fatal(err)
	}
}

// Each x value is a short text and each y value a finite number.
func TestChartRowRefusals(t *testing.T) {
	t.Parallel()
	spec := ChartSpec{Title: "t", Kind: "bar", X: "k", Y: []string{"v"}}
	for want, row := range map[string]map[string]any{
		"k is missing":                     {"v": 1.0},
		"k is empty":                       {"k": " ", "v": 1.0},
		"k must be a string or a number":   {"k": []any{}, "v": 1.0},
		"k is longer than 80 characters":   {"k": strings.Repeat("x", maxChartValue+1), "v": 1.0},
		"k has a control character":        {"k": "a\x01b", "v": 1.0},
		"v is missing":                     {"k": "a"},
		"v must be a number":               {"k": "a", "v": true},
		"v must be a finite number":        {"k": "a", "v": "NaN"},
		`v is "12345678901234567890…", no`: {"k": "a", "v": strings.Repeat("1234567890", 3) + "x"},
	} {
		if _, _, err := chartRows(spec, []map[string]any{row}, nil); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%v: %v; want %q", row, err, want)
		}
	}
	labels, _, err := chartRows(spec, []map[string]any{{"k": true, "v": 1.0}, {"k": 2.5, "v": "2"}}, nil)
	if err != nil || !slices.Equal(labels, []string{"true", "2.5"}) {
		t.Fatalf("labels = %q, %v", labels, err)
	}
	for want, out := range map[string][2]string{
		"the output is empty":         {"csv", ""},
		"the output is not CSV":       {"csv", "a,b\n1\n"},
		"not JSON objects, one per l": {"json", "{\"a\":1}\n[1]\n"},
	} {
		if _, _, err := parseChartOutput(out[0], []byte(out[1])); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: %v; want %q", out[1], err, want)
		}
	}
	if _, _, err := chartFromArgs(json.RawMessage(`{"title":"t","kind":"bar","x":"k","y":1}`)); err == nil || !strings.Contains(err.Error(), "y must be a list of field names") {
		t.Errorf("y as a number = %v", err)
	}
}

// A chart that cannot be read back is not found, and a refresh in a folder
// that is gone says so beside the last rows.
func TestChartFilesGone(t *testing.T) {
	t.Parallel()
	f, core := newCharts(t)
	noErr(t, feature.WritePrivateJSON(core.dir, f.chartFile("t1", "c1"), "not a chart"))
	if _, err := f.Pin("t1", "c1", true); statusOf(err) != http.StatusNotFound {
		t.Errorf("pinning an unreadable chart = %v", err)
	}
	id, err := feature.NewUUID()
	noErr(t, err)
	core.pins = []store.WebChart{{ID: id, Title: "t", Kind: "bar", X: "k", Y: []string{"v"}, ByOwner: true, Command: "true", Format: "csv"}}
	noErr(t, feature.WritePrivateJSON(core.dir, f.pinFile(id), pinData{ChartData: ChartData{Labels: []string{"a"}, Series: []ChartSeries{{Name: "v", Values: []float64{1}}}}}))
	core.work = filepath.Join(core.work, "gone")
	got, err := f.Refresh(t.Context(), "p1", id, false)
	if err != nil || !strings.Contains(got.Error, "the shell did not start") || len(got.Labels) != 1 {
		t.Errorf("a refresh without the folder = %+v, %v", got, err)
	}
	// Also when the rows are gone too.
	noErr(t, os.Remove(f.pinFile(id)))
	core.at = core.at.Add(time.Hour)
	got, err = f.Refresh(t.Context(), "p1", id, false)
	if err != nil || !strings.Contains(got.Error, "the shell did not start") || got.ErrorAt.IsZero() || got.Labels == nil || len(got.Labels) != 0 {
		t.Errorf("a refresh without the folder and the rows = %+v, %v", got, err)
	}
	if _, err := f.Pinned("p2"); statusOf(err) != http.StatusNotFound {
		t.Errorf("the charts of an unknown Project = %v", err)
	}
}
