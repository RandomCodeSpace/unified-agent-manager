package web

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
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

func writeFile(t *testing.T, path, text string) {
	t.Helper()
	noErr(t, os.WriteFile(path, []byte(text), 0o600))
}

// The charts that earlier versions pinned to a Project stay in the state file
// as they are, their rows too: an older uam shows them again.
func TestPinnedChartsStayInTheFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	st := openTestStore(t)
	const pins = `[
		{"id":"c1","title":"Commits","kind":"line","x":"day","y":["commits"],"command":"cat rows.csv","format":"csv","pinned_at":"2026-12-01T00:00:00Z","task_id":"t1","call_id":"call-1","by_owner":true},
		{"id":"c2","title":"From a newer uam","kind":"radar","x":"a","y":["b"],"pinned_at":"2026-12-02T00:00:00Z","shape":{"polygon":true}}]`
	writeFile(t, st.Path(), fmt.Sprintf(`{"schema_version":4,"default_agent":"copilot","sessions":{},"web_projects":{"p1":{"id":"p1","name":"work","dir":%q,"created_at":"2026-12-01T00:00:00Z","charts":%s}}}`, dir, pins))
	rows := filepath.Join(filepath.Dir(st.Path()), charts.Dir, "c1.json")
	noErr(t, writePrivateJSON(filepath.Dir(st.Path()), rows, map[string]any{"labels": []string{"09-01"}}))

	var want any
	noErr(t, json.Unmarshal([]byte(pins), &want))
	name := "renamed"
	for range 2 { // the second start reads what the first one saved
		m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
		if _, err := m.UpdateProject("p1", name); err != nil {
			t.Fatal(err)
		}
		noErr(t, m.Shutdown(context.Background()))
		data, err := os.ReadFile(st.Path())
		noErr(t, err)
		var file struct {
			Projects map[string]struct {
				Name   string
				Charts any
			} `json:"web_projects"`
		}
		noErr(t, json.Unmarshal(data, &file))
		if p := file.Projects["p1"]; p.Name != name || !reflect.DeepEqual(p.Charts, want) {
			t.Fatalf("saved project = %q with the charts %v; want %q with %v", p.Name, p.Charts, name, want)
		}
		if _, err := os.Stat(rows); err != nil {
			t.Fatalf("the rows of a pinned chart: %v", err)
		}
		name = "renamed again"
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
}
