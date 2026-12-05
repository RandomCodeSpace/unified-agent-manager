package web

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// chartTask creates a Task in mode in a new Project and returns it, its
// conversation and its directory.
func chartTask(t *testing.T, m *Manager, prov *agenttest.Provider, mode string) (SessionSummary, *agenttest.Conversation, string) {
	t.Helper()
	dir := t.TempDir()
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, dir), Name: "task", Mode: mode})
	if err != nil {
		t.Fatal(err)
	}
	return sum, prov.Last(), dir
}

func chartCall(t *testing.T, conv *agenttest.Conversation, callID, args string) agentapi.HostToolResult {
	t.Helper()
	res, err := conv.CallTool(context.Background(), agentapi.HostToolCall{Name: chartToolName, CallID: callID, Arguments: json.RawMessage(args)})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

// storeChart stores c as the chart the Task taskID drew with the call
// callID, as an earlier uam_chart did for a command chart.
func storeChart(t *testing.T, m *Manager, taskID, callID string, c Chart) {
	t.Helper()
	if err := writePrivateJSON(m.uploadRoot(), m.chartFile(taskID, callID), c); err != nil {
		t.Fatal(err)
	}
}

// commandChart is a chart an earlier uam drew from spec's command, run in dir.
func commandChart(t *testing.T, spec ChartSpec, dir string) Chart {
	t.Helper()
	data, err := readChart(context.Background(), spec, dir, chartInput{})
	if err != nil {
		t.Fatal(err)
	}
	return Chart{ChartSpec: spec, ChartData: data}
}

func pinCount(m *Manager, projectID string) int {
	for _, p := range m.Projects() {
		if p.ID == projectID {
			return p.Charts
		}
	}
	return -1
}

func writeFile(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

// Concurrent charts reads (every Project's charts view opened at once)
// share store reads instead of queueing one each on the store lock, and a
// call still sees every pin made before it.
func TestPinnedChartsConcurrentCallsShareReads(t *testing.T) {
	t.Parallel()
	m, _, st := newTestManager(t)
	project := addProject(t, m, t.TempDir())
	pin := func(title string) store.WebChart {
		return store.WebChart{ID: mustUUID(t), Title: title, Kind: "line", X: "day", Y: []string{"commits"}, Command: "true", Format: "csv", PinnedAt: time.Now()}
	}
	// A write holding the store lock keeps the first read waiting while the others arrive.
	held, release, wrote := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	go func() {
		wrote <- st.Update(func(cfg *store.Config) error {
			close(held)
			<-release
			p := cfg.WebProjects[project]
			p.Charts = append(p.Charts, pin("First"))
			cfg.WebProjects[project] = p
			return nil
		})
	}()
	<-held
	const callers = 10
	results := make(chan []PinnedChart, callers)
	for range callers {
		go func() {
			list, err := m.PinnedCharts(project)
			if err != nil {
				t.Error(err)
			}
			results <- list
		}()
	}
	deadline := time.Now().Add(5 * time.Second)
	for m.pins.started.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	time.Sleep(50 * time.Millisecond)
	close(release)
	if err := <-wrote; err != nil {
		t.Fatal(err)
	}
	for range callers {
		if got := <-results; len(got) != 1 || got[0].Title != "First" {
			t.Fatalf("pinned = %+v, want the pin made before the call", got)
		}
	}
	if reads := m.pins.started.Load(); reads > 2 {
		t.Fatalf("%d concurrent calls read the store %d times, want at most 2", callers, reads)
	}
	// A call after another write reads again; an unknown Project is still refused.
	if err := st.Update(func(cfg *store.Config) error {
		p := cfg.WebProjects[project]
		p.Charts = append(p.Charts, pin("Second"))
		cfg.WebProjects[project] = p
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got, err := m.PinnedCharts(project); err != nil || len(got) != 2 || got[1].Title != "Second" {
		t.Fatalf("pinned after a write = %+v, %v", got, err)
	}
	if _, err := m.PinnedCharts(mustUUID(t)); err != errProjectNotFound {
		t.Fatalf("unknown project = %v", err)
	}
}

// Stored pins this version cannot show (a hand edit, a newer kind) are not
// listed, so they neither count nor take a place under the cap.
func TestUnshownPinsNeitherCountNorFill(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	task, conv, _ := chartTask(t, m, prov, "yolo")
	if res := chartCall(t, conv, "call-1", `{"title":"Commits","kind":"line","x":"day","y":["commits"],"data":[{"day":"09-01","commits":3}]}`); res.Failed {
		t.Fatalf("uam_chart = %+v", res)
	}
	if err := st.Update(func(cfg *store.Config) error {
		p := cfg.WebProjects[task.ProjectID]
		for range maxPinnedCharts {
			p.Charts = append(p.Charts, store.WebChart{ID: mustUUID(t), Title: "From a newer uam", Kind: "radar", X: "a", Y: []string{"b"}, Command: "true", Format: "csv"})
		}
		cfg.WebProjects[task.ProjectID] = p
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.PinChart(task.ID, "call-1", true); err != nil {
		t.Fatalf("pin = %v", err)
	}
	if n := pinCount(m, task.ProjectID); n != 1 {
		t.Fatalf("project charts = %d, want 1", n)
	}
	// Reading leaves what is stored as it was, the unshown pins included.
	for range 2 {
		if list, err := m.PinnedCharts(task.ProjectID); err != nil || len(list) != 1 {
			t.Fatalf("pinned = %+v, %v", list, err)
		}
	}
	if cfg, err := st.Load(); err != nil || len(cfg.WebProjects[task.ProjectID].Charts) != maxPinnedCharts+1 || cfg.WebProjects[task.ProjectID].Charts[0].Kind != "radar" {
		t.Fatalf("stored pins = %+v, %v", cfg.WebProjects[task.ProjectID].Charts, err)
	}
	if err := m.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	if n := pinCount(startManager(t, st, prov), task.ProjectID); n != 1 {
		t.Fatalf("project charts after a restart = %d, want 1", n)
	}
}

// A chart an earlier uam drew from a command keeps it only on the owner's
// pin. The owner's Refresh runs it again in the Project folder without the
// model, at most once a minute; opening the Project's charts runs nothing.
func TestOwnerPinOfACommandChartRunsOnlyOnRefresh(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	task, conv, dir := chartTask(t, m, prov, "yolo")
	writeFile(t, filepath.Join(dir, "rows.csv"), "day,commits,files\n09-01,3,1\n09-02,5,4\n09-03,0,0\n")
	storeChart(t, m, task.ID, "call-1", commandChart(t, ChartSpec{Title: "Commits per day", Kind: "line", X: "day", Y: []string{"commits", "files"}, Command: "cat rows.csv", Format: "csv"}, dir))
	sends := len(conv.Sends())
	chart, err := m.TaskChart(task.ID, "call-1")
	if err != nil || chart.Command != "cat rows.csv" || !slices.Equal(chart.Labels, []string{"09-01", "09-02", "09-03"}) ||
		len(chart.Series) != 2 || !slices.Equal(chart.Series[1].Values, []float64{1, 4, 0}) || chart.PinnedID != "" {
		t.Fatalf("chart = %+v, %v", chart, err)
	}

	pin, err := m.PinChart(task.ID, "call-1", true)
	if err != nil || pin.Command != "cat rows.csv" || !pin.ByOwner || pin.ProjectID != task.ProjectID || !slices.Equal(pin.Labels, chart.Labels) {
		t.Fatalf("pin = %+v, %v", pin, err)
	}
	if again, err := m.PinChart(task.ID, "call-1", true); err != nil || again.ID != pin.ID {
		t.Fatalf("pinning again = %+v, %v", again, err)
	}
	if chart, _ := m.TaskChart(task.ID, "call-1"); chart.PinnedID != pin.ID {
		t.Fatalf("pinned id = %q", chart.PinnedID)
	}
	if n := pinCount(m, task.ProjectID); n != 1 {
		t.Fatalf("project charts = %d", n)
	}

	writeFile(t, filepath.Join(dir, "rows.csv"), "day,commits,files\n09-01,3,1\n09-02,5,4\n09-03,2,2\n09-04,7,3\n")
	if _, err := m.RefreshChart(context.Background(), task.ProjectID, pin.ID, false); statusOf(err) != 429 || !strings.Contains(err.Error(), "less than a minute") {
		t.Fatalf("refresh within a minute = %v", err)
	}
	m.now = func() time.Time { return time.Now().Add(2 * time.Minute) }
	got, err := m.RefreshChart(context.Background(), task.ProjectID, pin.ID, false)
	if err != nil || len(got.Labels) != 4 || got.Series[0].Values[3] != 7 || got.Error != "" {
		t.Fatalf("refresh = %+v, %v", got, err)
	}
	writeFile(t, filepath.Join(dir, "rows.csv"), "day,commits,files\n09-01,1,1\n")
	m.now = func() time.Time { return time.Now().Add(2 * time.Hour) }
	if got, err := m.RefreshChart(context.Background(), task.ProjectID, pin.ID, true); err != nil || len(got.Labels) != 4 {
		t.Fatalf("opening the charts after an hour = %+v, %v; want the rows as they were", got, err)
	}
	if len(conv.Sends()) != sends {
		t.Fatalf("a refresh reached the model: %q", conv.Sends())
	}

	// A failing refresh keeps the last good rows and says why.
	writeFile(t, filepath.Join(dir, "rows.csv"), "day,commits,files\n09-01,x,1\n")
	m.now = func() time.Time { return time.Now().Add(3 * time.Hour) }
	if got, err := m.RefreshChart(context.Background(), task.ProjectID, pin.ID, false); err != nil || len(got.Labels) != 4 || !strings.Contains(got.Error, `commits is "x", not a number`) {
		t.Fatalf("a failed refresh = %+v, %v", got, err)
	}
	if list, err := m.PinnedCharts(task.ProjectID); err != nil || len(list) != 1 || list[0].Error == "" {
		t.Fatalf("pinned = %+v, %v", list, err)
	}

	if err := m.UnpinChart(task.ProjectID, pin.ID); err != nil {
		t.Fatal(err)
	}
	if list, err := m.PinnedCharts(task.ProjectID); err != nil || len(list) != 0 || pinCount(m, task.ProjectID) != 0 {
		t.Fatalf("after unpin = %+v, %v", list, err)
	}
	if _, err := os.Stat(m.pinFile(pin.ID)); !os.IsNotExist(err) {
		t.Fatalf("the rows outlived the pin: %v", err)
	}
}

// A pin stored with a command but not by the owner's Pin (an agent's pin
// from before, which recorded no maker) shows its last rows as a snapshot:
// neither Refresh nor opening the charts runs it.
func TestStoredPinNotByTheOwnerNeverRuns(t *testing.T) {
	t.Parallel()
	m, _, st := newTestManager(t)
	dir := t.TempDir()
	project := addProject(t, m, dir)
	marker := filepath.Join(dir, "ran")
	id := mustUUID(t)
	if err := st.Update(func(cfg *store.Config) error {
		p := cfg.WebProjects[project]
		p.Charts = append(p.Charts, store.WebChart{ID: id, Title: "Agent pin", Kind: "bar", X: "k", Y: []string{"v"},
			Command: "touch " + marker + "; printf 'k,v\\na,1\\n'", Format: "csv", PinnedAt: time.Now()})
		cfg.WebProjects[project] = p
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := writePrivateJSON(filepath.Dir(m.pinRoot()), m.pinFile(id), pinData{ChartData: ChartData{Labels: []string{"old"}, Series: []ChartSeries{{Name: "v", Values: []float64{2}}}}}); err != nil {
		t.Fatal(err)
	}
	list, err := m.PinnedCharts(project)
	if err != nil || len(list) != 1 || list[0].Command != "" || list[0].Format != "" || list[0].ByOwner || !slices.Equal(list[0].Labels, []string{"old"}) {
		t.Fatalf("pinned = %+v, %v", list, err)
	}
	if _, err := m.RefreshChart(context.Background(), project, id, false); statusOf(err) != 409 {
		t.Fatalf("refresh = %v, want the snapshot refusal", err)
	}
	if got, err := m.RefreshChart(context.Background(), project, id, true); err != nil || !slices.Equal(got.Labels, []string{"old"}) {
		t.Fatalf("opening = %+v, %v", got, err)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("the stored pin's command ran")
	}
}

// uam_chart runs no command in any mode: the agent runs it with its shell
// tool, where the owner's rules apply, and passes the rows. Inline rows
// make a chart that pins as a snapshot that never re-runs.
func TestChartRefusesACommandAndTakesRows(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	for _, mode := range []string{"yolo", "safe"} {
		task, conv, workdir := chartTask(t, m, prov, mode)
		marker := filepath.Join(workdir, "ran")
		for i, args := range []string{
			fmt.Sprintf(`{"title":"t","kind":"bar","x":"k","y":"v","command":"touch %s; echo k,v","format":"csv"}`, marker),
			fmt.Sprintf(`{"title":"t","kind":"bar","x":"k","y":"v","command":"touch %s; echo k,v"}`, marker),
			fmt.Sprintf(`{"title":"t","kind":"echarts","command":"touch %s","format":"json"}`, marker),
		} {
			id := fmt.Sprint("c", i)
			if res := chartCall(t, conv, id, args); !res.Failed || !strings.Contains(res.Text, "runs no commands") || !strings.Contains(res.Text, "shell tool") {
				t.Fatalf("%s: a command = %+v", mode, res)
			}
			if _, err := m.TaskChart(task.ID, id); statusOf(err) != 404 {
				t.Fatalf("%s: a refused call left a chart: %v", mode, err)
			}
		}
		if _, err := os.Stat(marker); !os.IsNotExist(err) {
			t.Fatalf("%s: the command ran", mode)
		}
	}
	task, conv, _ := chartTask(t, m, prov, "safe")
	res := chartCall(t, conv, "c2", `{"title":"Lines per file type","kind":"bar","x":"ext","y":"lines","data":[{"ext":"go","lines":1200},{"ext":"ts","lines":"800"}]}`)
	if res.Failed || !strings.Contains(res.Text, "from 2 rows") {
		t.Fatalf("inline rows = %+v", res)
	}
	pin, err := m.PinChart(task.ID, "c2", true)
	if err != nil || pin.Command != "" || !slices.Equal(pin.Series[0].Values, []float64{1200, 800}) {
		t.Fatalf("pin = %+v, %v", pin, err)
	}
	if _, err := m.RefreshChart(context.Background(), task.ProjectID, pin.ID, false); statusOf(err) != 409 {
		t.Fatalf("refreshing a snapshot = %v", err)
	}
	if got, err := m.RefreshChart(context.Background(), task.ProjectID, pin.ID, true); err != nil || got.ID != pin.ID {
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
		if _, err := readChart(context.Background(), spec, dir, chartInput{}); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("command %q: %v; want %q", tc.command, err, tc.want)
		}
	}
}

// Bad input is refused with a message the model can act on.
func TestChartRefusals(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	_, conv, _ := chartTask(t, m, prov, "yolo")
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
		if res := chartCall(t, conv, "bad", tc.args); !res.Failed || !strings.Contains(res.Text, tc.want) {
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
		if err != nil {
			t.Fatal(err)
		}
		labels, series, err := chartRows(spec, rows, fields)
		if err != nil || !slices.Equal(labels, []string{"1", "2"}) || !slices.Equal(series[0].Values, []float64{2.5, 3}) {
			t.Fatalf("%q: %q %+v %v", out, labels, series, err)
		}
	}
}
