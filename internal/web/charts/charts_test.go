package charts

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// fakeCore is a service with the Threads "t1" and "t2" of the Project "p1".
type fakeCore struct {
	dir string
	// gone is the Thread that was deleted while a call wrote its chart.
	gone string
}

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

func newCharts(t *testing.T) (*Feature, *fakeCore) {
	t.Helper()
	c := &fakeCore{dir: t.TempDir()}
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
	noErr(t, feature.WritePrivateJSON(filepath.Dir(f.core.ThreadDir("t1")), f.chartFile("t1", callID), c))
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

// A chart an earlier uam drew from a command still shows, command included.
// One that cannot be read back is not found.
func TestSavedCharts(t *testing.T) {
	t.Parallel()
	f, core := newCharts(t)
	saved := Chart{ChartSpec: ChartSpec{Title: "Commits per day", Kind: "line", X: "day", Y: []string{"commits"}, Command: "cat rows.csv", Format: "csv"},
		ChartData: ChartData{Labels: []string{"09-01"}, Series: []ChartSeries{{Name: "commits", Values: []float64{3}}}, At: time.Now().UTC()}}
	storeChart(t, f, "call-1", saved)
	if got, err := f.Chart("t1", "call-1"); err != nil || !reflect.DeepEqual(got, saved) {
		t.Fatalf("chart = %+v, %v; want %+v", got, err, saved)
	}
	noErr(t, feature.WritePrivateJSON(core.dir, f.chartFile("t1", "call-2"), "not a chart"))
	if _, err := f.Chart("t1", "call-2"); statusOf(err) != http.StatusNotFound {
		t.Errorf("an unreadable chart = %v", err)
	}
}

// uam_chart runs no command: the agent runs it with its shell
// tool, where the owner's rules apply, and passes the rows.
func TestChartRefusesACommandAndTakesRows(t *testing.T) {
	t.Parallel()
	f, _ := newCharts(t)
	marker := filepath.Join(t.TempDir(), "ran")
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
	chart, err := f.Chart("t1", "c2")
	if err != nil || chart.Command != "" || !slices.Equal(chart.Series[0].Values, []float64{1200, 800}) {
		t.Fatalf("chart = %+v, %v", chart, err)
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
	if res := chartCall(t, f, "c1", string(args)); res.Failed || !strings.Contains(res.Text, "from 1 row.") {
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

// A spec that a chart cannot be drawn from is refused.
func TestChartSpecRefusals(t *testing.T) {
	t.Parallel()
	ok := ChartSpec{Title: "t", Kind: "bar", X: "k", Y: []string{"v"}}
	for want, change := range map[string]func(*ChartSpec){
		"title is longer than 120 characters":    func(s *ChartSpec) { s.Title = strings.Repeat("x", maxChartTitle+1) },
		"y needs at least one field":             func(s *ChartSpec) { s.Y = nil },
		`y field "v" is repeated`:                func(s *ChartSpec) { s.Y = []string{"v", "v"} },
		`y field "k" is repeated or is the x`:    func(s *ChartSpec) { s.Y = []string{"k"} },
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
		if _, _, err := chartRows(spec, []map[string]any{row}); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%v: %v; want %q", row, err, want)
		}
	}
	labels, _, err := chartRows(spec, []map[string]any{{"k": true, "v": 1.0}, {"k": 2.5, "v": "2"}})
	if err != nil || !slices.Equal(labels, []string{"true", "2.5"}) {
		t.Fatalf("labels = %q, %v", labels, err)
	}
	if _, _, err := chartFromArgs(json.RawMessage(`{"title":"t","kind":"bar","x":"k","y":1}`)); err == nil || !strings.Contains(err.Error(), "y must be a list of field names") {
		t.Errorf("y as a number = %v", err)
	}
}
