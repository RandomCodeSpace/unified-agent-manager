package web

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
)

// chartTask creates a Task in mode in a new Project and returns it, its
// conversation and its directory.
func chartTask(t *testing.T, m *Manager, prov *agenttest.Provider, mode string) (SessionSummary, *agenttest.Conversation, string) {
	t.Helper()
	dir := t.TempDir()
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, dir), Name: "task", Mode: mode})
	noErr(t, err)
	return sum, prov.Last(), dir
}

func chartCall(t *testing.T, conv *agenttest.Conversation, callID, args string) agentapi.HostToolResult {
	t.Helper()
	res, err := conv.CallTool(context.Background(), agentapi.HostToolCall{Name: charts.ToolName, CallID: callID, Arguments: json.RawMessage(args)})
	noErr(t, err)
	return res
}

// storeChart stores c as the chart the Task taskID drew with the call
// callID, as an earlier uam_chart did for a command chart.
func storeChart(t *testing.T, m *Manager, taskID, callID string, c charts.Chart) {
	t.Helper()
	sum := sha256.Sum256([]byte(callID))
	noErr(t, writePrivateJSON(m.uploadRoot(), filepath.Join(m.taskUploadDir(taskID), charts.Dir, hex.EncodeToString(sum[:16])+".json"), c))
}

// pinCap is how many charts a Project keeps.
const pinCap = 12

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
	noErr(t, os.WriteFile(path, []byte(text), 0o600))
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
	results := make(chan []charts.PinnedChart, callers)
	for range callers {
		go func() {
			list, err := m.features.charts.Pinned(project)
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
	noErr(t, <-wrote)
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
	if got, err := m.features.charts.Pinned(project); err != nil || len(got) != 2 || got[1].Title != "Second" {
		t.Fatalf("pinned after a write = %+v, %v", got, err)
	}
	if _, err := m.features.charts.Pinned(mustUUID(t)); err != errProjectNotFound {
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
		for range pinCap {
			p.Charts = append(p.Charts, store.WebChart{ID: mustUUID(t), Title: "From a newer uam", Kind: "radar", X: "a", Y: []string{"b"}, Command: "true", Format: "csv"})
		}
		cfg.WebProjects[task.ProjectID] = p
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.features.charts.Pin(task.ID, "call-1", true); err != nil {
		t.Fatalf("pin = %v", err)
	}
	if n := pinCount(m, task.ProjectID); n != 1 {
		t.Fatalf("project charts = %d, want 1", n)
	}
	// Reading leaves what is stored as it was, the unshown pins included.
	for range 2 {
		if list, err := m.features.charts.Pinned(task.ProjectID); err != nil || len(list) != 1 {
			t.Fatalf("pinned = %+v, %v", list, err)
		}
	}
	if cfg, err := st.Load(); err != nil || len(cfg.WebProjects[task.ProjectID].Charts) != pinCap+1 || cfg.WebProjects[task.ProjectID].Charts[0].Kind != "radar" {
		t.Fatalf("stored pins = %+v, %v", cfg.WebProjects[task.ProjectID].Charts, err)
	}
	noErr(t, m.Shutdown(context.Background()))
	if n := pinCount(startManager(t, st, prov), task.ProjectID); n != 1 {
		t.Fatalf("project charts after a restart = %d, want 1", n)
	}
}

func TestEChartsSafeModeInlineAndRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Assets: frameAssets()})
	task, conv, dir := chartTask(t, ts.m, ts.prov, "safe")
	marker := filepath.Join(dir, "command-ran")
	res := chartCall(t, conv, "refused", fmt.Sprintf(`{"title":"Pie","kind":"echarts","command":"touch %s","format":"json"}`, marker))
	if !res.Failed || !strings.Contains(res.Text, "runs no commands") {
		t.Fatalf("safe command = %+v", res)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("command ran in Safe mode")
	}
	res = chartCall(t, conv, "invalid-zoom", `{"title":"Pie","kind":"echarts","options":{"series":[{"type":"pie","data":[1]}],"dataZoom":[null]}}`)
	if !res.Failed || !strings.Contains(res.Text, "dataZoom") {
		t.Fatalf("malformed zoom accepted: %+v", res)
	}
	res = chartCall(t, conv, "inline", `{"title":"Pie","kind":"echarts","options":{"series":[{"type":"pie","data":[{"name":"private chart data","value":17}]}]}}`)
	if res.Failed || strings.Contains(res.Text, "private chart data") {
		t.Fatalf("inline options = %+v", res)
	}
	path := "/api/sessions/" + task.ID + "/chart?call=inline"
	if w := ts.do(http.MethodGet, path, ""); w.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated chart = %d", w.Code)
	}
	w := ts.do(http.MethodGet, path, "", withCookie(ts))
	var got charts.Chart
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != http.StatusOK || got.Kind != "echarts" || len(got.Options) == 0 || got.Labels == nil || got.Series == nil {
		t.Fatalf("chart route = %d %s, %v", w.Code, w.Body, err)
	}
	w = ts.do(http.MethodPost, "/api/sessions/"+task.ID+"/chart/pin", `{"call_id":"inline"}`, withCookie(ts))
	var pin charts.PinnedChart
	if err := json.Unmarshal(w.Body.Bytes(), &pin); err != nil || w.Code != http.StatusOK || !bytes.Equal(pin.Options, got.Options) {
		t.Fatalf("pin route = %d %s, %v", w.Code, w.Body, err)
	}
	if _, err := ts.m.features.charts.Refresh(context.Background(), task.ProjectID, pin.ID, false); statusOf(err) != http.StatusConflict {
		t.Fatalf("snapshot refresh = %v", err)
	}
	// The Pin route is the owner's: it keeps the command of a chart an earlier uam drew from one.
	storeChart(t, ts.m, task.ID, "earlier", charts.Chart{ChartSpec: charts.ChartSpec{Title: "Pie", Kind: "echarts", Command: "cat options.json", Format: "json"}, ChartData: got.ChartData})
	w = ts.do(http.MethodPost, "/api/sessions/"+task.ID+"/chart/pin", `{"call_id":"earlier"}`, withCookie(ts))
	if err := json.Unmarshal(w.Body.Bytes(), &pin); err != nil || w.Code != http.StatusOK || pin.Command != "cat options.json" {
		t.Fatalf("owner pin of a command chart = %d %s, %v", w.Code, w.Body, err)
	}
}

// The routes of the pinned charts, with the real service: the Project's count
// follows a pin and an unpin, and a refresh runs in the Project's folder.
func TestPinnedChartRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Assets: frameAssets()})
	task, _, dir := chartTask(t, ts.m, ts.prov, "safe")
	writeFile(t, filepath.Join(dir, "rows.csv"), "k,v\na,1\nb,2\n")
	storeChart(t, ts.m, task.ID, "c1", charts.Chart{ChartSpec: charts.ChartSpec{Title: "Rows", Kind: "bar", X: "k", Y: []string{"v"}, Command: "cat rows.csv", Format: "csv"},
		ChartData: charts.ChartData{Labels: []string{"a"}, Series: []charts.ChartSeries{{Name: "v", Values: []float64{1}}}}})
	pin, err := ts.m.features.charts.Pin(task.ID, "c1", true)
	noErr(t, err)
	if n := pinCount(ts.m, task.ProjectID); n != 1 {
		t.Fatalf("project charts = %d, want 1", n)
	}
	list := "/api/projects/" + task.ProjectID + "/charts"
	auth := withCookie(ts)
	if body := ts.want(t, http.StatusOK, http.MethodGet, list, "", auth).Body.String(); !strings.Contains(body, `{"charts":[{"id":"`+pin.ID+`"`) || !strings.Contains(body, `"labels":["a"]`) {
		t.Fatalf("charts = %s", body)
	}
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/projects/"+mustUUID(t)+"/charts", "", auth)
	if body := ts.want(t, http.StatusOK, http.MethodPost, list+"/"+pin.ID+"/refresh", `{"auto":true}`, auth).Body.String(); !strings.Contains(body, `"labels":["a"]`) {
		t.Fatalf("opening the charts = %s, want the rows as they were", body)
	}
	if body := ts.want(t, http.StatusOK, http.MethodPost, list+"/"+pin.ID+"/refresh", `{}`, auth).Body.String(); !strings.Contains(body, `"labels":["a","b"]`) {
		t.Fatalf("refresh = %s", body)
	}
	ts.want(t, http.StatusTooManyRequests, http.MethodPost, list+"/"+pin.ID+"/refresh", `{}`, auth)
	ts.want(t, http.StatusNoContent, http.MethodDelete, list+"/"+pin.ID, "", auth)
	ts.want(t, http.StatusNotFound, http.MethodDelete, list+"/"+pin.ID, "", auth)
	if n := pinCount(ts.m, task.ProjectID); n != 0 {
		t.Fatalf("project charts after an unpin = %d, want 0", n)
	}
	if _, err := (core{ts.m}).ProjectDir(mustUUID(t)); err != errProjectNotFound {
		t.Fatalf("the folder of an unknown Project = %v", err)
	}
}

// A chart whose Thread was deleted while it was drawn leaves no folder.
func TestChartOfADeletedThread(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	task, _, _ := chartTask(t, m, prov, "safe")
	c := core{m}
	noErr(t, c.ThreadWritten(task.ID))
	if _, err := m.Archive(task.ID); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.Delete(task.ID))
	dir := c.ThreadDir(task.ID)
	noErr(t, os.MkdirAll(filepath.Join(dir, charts.Dir), 0o700))
	if err := c.ThreadWritten(task.ID); statusOf(err) != http.StatusNotFound {
		t.Fatalf("a deleted Thread's write = %v", err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("the deleted Thread's folder: %v", err)
	}
	if _, err := m.features.charts.Chart(task.ID, "c1"); statusOf(err) != http.StatusNotFound {
		t.Fatalf("a deleted Thread's chart = %v", err)
	}
	if err := c.ChangePins(mustUUID(t), nil); err != errProjectNotFound {
		t.Fatalf("pinning to an unknown Project = %v", err)
	}
}
