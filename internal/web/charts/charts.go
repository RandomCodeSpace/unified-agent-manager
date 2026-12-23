// Package charts keeps the charts that agents draw with uam_chart, and those
// pinned to a Project.
package charts

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// uam_chart is the host tool through which a Task shows the owner a line or
// bar chart (docs/guide/agents-and-automation.md "Charts"). The rows come inline: uam runs no
// command for an agent, which runs its own with its shell tool, where every
// guard applies. The model gets a short summary. The chart, rows included,
// is kept with the Task and the browser draws it. A chart a Task drew before
// may hold a command; only the owner's Pin keeps it for Refresh
// (pins.go).

const (
	// ToolName is the tool that draws a chart.
	ToolName       = "uam_chart"
	maxChartRows   = 500
	maxChartSeries = 4
	// Text limits, in runes; maxChartCommand is in bytes.
	maxChartTitle   = 120
	maxChartLabel   = 60
	maxChartField   = 64
	maxChartValue   = 80
	maxChartCommand = 4000
	// chartTimeout bounds one command run, maxChartOutput what it may print
	// and chartErrTail how much of its error output a failure quotes.
	chartTimeout   = 30 * time.Second
	maxChartOutput = 1 << 20
	chartErrTail   = 1 << 10
	// Dir holds a Task's charts in its upload directory, and the
	// pinned charts' rows beside sessions.json.
	Dir = "charts"
)

const chartReply = "The chart and its rows appear inline. Skip captions, repeated values and duplicate tables. Add text only for requested analysis, a separate copy the owner asked for, or an important caveat."

// Tool is uam_chart as a Thread's conversation registers it.
var Tool = agentapi.HostTool{
	Name: ToolName,
	Description: "Show the owner a chart in this conversation; their browser draws it. " +
		chartReply + " " +
		"uam runs no command for a chart: compute the rows with your shell tool, aggregated to what the chart shows, and pass them as `data`; you get back a short summary (row count, ranges). " +
		fmt.Sprintf("Line and bar charts take at most %d rows and %d series; x values must be unique, y values numbers. ", maxChartRows, maxChartSeries) +
		"Use line, bar, scatter, heatmap, pie/donut, boxplot, treemap or sankey charts. For charts beyond line/bar, use kind echarts with options. " +
		"For tabular ECharts data, prefer one dataset.source with named dimensions and an explicit sourceHeader so the same data can be inspected as a sortable, filterable table. " +
		"Do not pass x, y or data with echarts. Options are bounded JSON only: no JavaScript, external images, maps, custom series, toolbox or force layouts. " +
		"Use Mermaid for graphs and trees. Animations are disabled. The owner can pin the chart to the project as a snapshot of its rows.",
	Parameters: feature.ToolSchema([]string{"title", "kind"}, map[string]any{
		"title":   feature.StringProp(fmt.Sprintf("What the chart shows, up to %d characters, e.g. \"Commits per day, September\".", maxChartTitle)),
		"kind":    feature.EnumProp("line for a trend, bar to compare categories, echarts for other standard 2D chart families.", "line", "bar", "echarts"),
		"x_label": feature.StringProp(fmt.Sprintf("The x axis title, up to %d characters.", maxChartLabel)),
		"y_label": feature.StringProp(fmt.Sprintf("The y axis title, up to %d characters.", maxChartLabel)),
		"x":       feature.StringProp("Required for line/bar: the field holding each row's x value, a CSV column or JSON object key. Rows keep their order."),
		"y": feature.ListProp(fmt.Sprintf("Required for line/bar: the fields holding the numbers, one series each, 1 to %d.", maxChartSeries),
			map[string]any{"type": "string"}),
		"data": feature.ListProp("Required for line/bar: the rows, objects holding the x and y fields.", map[string]any{"type": "object"}),
		"options": map[string]any{"type": "object", "description": "For kind echarts only: an Apache ECharts option object with 1 to 32 series. Use line, bar, scatter, heatmap, pie (including donut), boxplot, treemap or sankey. Use Mermaid for graphs and trees. " +
			fmt.Sprintf("The whole call, options included, is at most %d KiB of JSON; at most 32 levels and 20000 JSON values. ", agentapi.MaxHostToolArguments>>10) + "Use explicit axes/coordinates. No maps, custom series, external assets or JavaScript."},
	}),
}

// Core is what charts need of the service.
type Core interface {
	Now() time.Time
	// DataDir is the folder that holds the service's saved files.
	DataDir() string
	// ThreadDir is the folder that holds what uam keeps for a Thread.
	ThreadDir(id string) string
	// Thread is a Thread uam has; any other is not found.
	Thread(id string) (feature.Thread, error)
	// StartCall ties a tool call to its Thread, which must be active: the
	// context ends when the Thread is settled or archived. end must run when
	// the call returns.
	StartCall(ctx context.Context, id string) (call context.Context, end func(), err error)
	// ThreadWritten ends a write to ThreadDir: it sends frames to the
	// Thread's pages. If the Thread was deleted meanwhile, it removes the
	// folder again and answers not found.
	ThreadWritten(id string, frames ...feature.Frame) error
	// ProjectDir is the folder of a Project; any other is not found.
	ProjectDir(id string) (string, error)
	// Pins are the charts saved with a Project, oldest first.
	Pins(projectID string) ([]store.WebChart, error)
	// ChangePins changes the charts saved with a Project and tells the pages
	// how many of them Shown counts. An error of change saves nothing.
	ChangePins(projectID string, change func(*[]store.WebChart) error) error
}

// Feature draws the Threads' charts and keeps the pinned ones.
type Feature struct {
	core Core
	runs chartRuns
}

// New builds the charts over core.
func New(core Core) *Feature { return &Feature{core: core} }

// ChartSpec is what a chart shows and where its rows come from: Command,
// when set (a chart drawn before uam_chart dropped it, or a pin of one),
// printed them in Format; X and Y name the fields read.
type ChartSpec struct {
	Title   string   `json:"title"`
	Kind    string   `json:"kind"`
	XLabel  string   `json:"x_label,omitempty"`
	YLabel  string   `json:"y_label,omitempty"`
	Command string   `json:"command,omitempty"`
	Format  string   `json:"format,omitempty"`
	X       string   `json:"x"`
	Y       []string `json:"y"`
}

// ChartSeries is one y field's values, one per label.
type ChartSeries struct {
	Name   string    `json:"name"`
	Values []float64 `json:"values"`
}

// ChartData is a chart's rows or validated ECharts options, and when they were read.
type ChartData struct {
	Labels  []string        `json:"labels"`
	Series  []ChartSeries   `json:"series"`
	Options json.RawMessage `json:"options,omitempty"`
	At      time.Time       `json:"at"`
}

// Chart is a chart a Task drew. PinnedID is the Project's pinned chart made
// from it, if any.
type Chart struct {
	ChartSpec
	ChartData
	PinnedID string `json:"pinned_id,omitempty"`
}

// chartArgs are uam_chart's arguments. Command and Format are read only to
// refuse them with how to chart instead.
type chartArgs struct {
	Title   string           `json:"title"`
	Kind    string           `json:"kind"`
	XLabel  string           `json:"x_label"`
	YLabel  string           `json:"y_label"`
	X       string           `json:"x"`
	Y       fieldList        `json:"y"`
	Command string           `json:"command"`
	Format  string           `json:"format"`
	Data    []map[string]any `json:"data"`
	Options json.RawMessage  `json:"options"`
}

// chartInput holds one of the two inline forms.
type chartInput struct {
	rows    []map[string]any
	options json.RawMessage
}

// fieldList is a list of field names; a model that passes one name as a
// string means a list of it.
type fieldList []string

func (f *fieldList) UnmarshalJSON(data []byte) error {
	var one string
	if json.Unmarshal(data, &one) == nil {
		*f = fieldList{one}
		return nil
	}
	var many []string
	if err := json.Unmarshal(data, &many); err != nil {
		return errors.New("y must be a list of field names")
	}
	*f = many
	return nil
}

// check refuses a spec a chart cannot be drawn or re-run from.
func (c ChartSpec) check() error {
	text := func(name, v string, limit int, required bool) error {
		switch {
		case required && strings.TrimSpace(v) == "":
			return fmt.Errorf("%s is required", name)
		case utf8.RuneCountInString(v) > limit:
			return fmt.Errorf("%s is longer than %d characters", name, limit)
		case !utf8.ValidString(v) || strings.ContainsFunc(v, unicode.IsControl):
			return fmt.Errorf("%s has a control character", name)
		}
		return nil
	}
	advanced := c.Kind == "echarts"
	errs := []error{text("title", c.Title, maxChartTitle, true), text("x_label", c.XLabel, maxChartLabel, false),
		text("y_label", c.YLabel, maxChartLabel, false), text("x", c.X, maxChartField, !advanced)}
	if c.Kind != "line" && c.Kind != "bar" && !advanced {
		errs = append(errs, errors.New("kind must be line or bar, or echarts for other charts"))
	}
	if advanced && (c.X != "" || len(c.Y) != 0 || c.XLabel != "" || c.YLabel != "") {
		errs = append(errs, errors.New("echarts puts axes and data in options; do not pass x, y, x_label or y_label"))
	}
	switch {
	case !advanced && len(c.Y) == 0:
		errs = append(errs, errors.New("y needs at least one field"))
	case len(c.Y) > maxChartSeries:
		errs = append(errs, fmt.Errorf("y has %d fields; a chart shows at most %d series", len(c.Y), maxChartSeries))
	}
	for i, f := range c.Y {
		errs = append(errs, text("y", f, maxChartField, true))
		if f == c.X || slices.Contains(c.Y[:i], f) {
			errs = append(errs, fmt.Errorf("y field %q is repeated or is the x field", f))
		}
	}
	if c.Command != "" {
		switch {
		case len(c.Command) > maxChartCommand:
			errs = append(errs, fmt.Errorf("command is longer than %d bytes", maxChartCommand))
		case !utf8.ValidString(c.Command) || strings.ContainsFunc(c.Command, func(r rune) bool { return unicode.IsControl(r) && r != '\t' && r != '\n' }):
			errs = append(errs, errors.New("command has a control character other than a newline or a tab"))
		}
		if advanced && c.Format != "json" {
			errs = append(errs, errors.New("format must be json for an echarts command"))
		} else if c.Format != "csv" && c.Format != "json" {
			errs = append(errs, errors.New("format must be csv or json with a command"))
		}
	} else if c.Format != "" {
		errs = append(errs, errors.New("format applies only to a command"))
	}
	return errors.Join(errs...)
}

// chartFromArgs checks a uam_chart call's arguments and returns its spec
// and inline data.
func chartFromArgs(raw json.RawMessage) (ChartSpec, chartInput, error) {
	var in chartArgs
	if err := feature.DecodeToolArgs(raw, &in); err != nil {
		return ChartSpec{}, chartInput{}, err
	}
	if in.Command != "" || in.Format != "" {
		return ChartSpec{}, chartInput{}, errors.New("uam_chart runs no commands. Run the command with your shell tool, where the owner's rules apply, and pass its rows as data or its echarts option object as options")
	}
	spec := ChartSpec{Title: strings.TrimSpace(in.Title), Kind: in.Kind, XLabel: strings.TrimSpace(in.XLabel), YLabel: strings.TrimSpace(in.YLabel),
		X: in.X, Y: append([]string{}, in.Y...)}
	if spec.Kind == "echarts" {
		switch {
		case in.Data != nil:
			return ChartSpec{}, chartInput{}, errors.New("echarts takes options, not data rows")
		case in.Options == nil:
			return ChartSpec{}, chartInput{}, errors.New("pass the echarts option object as options")
		}
	} else {
		switch {
		case in.Options != nil:
			return ChartSpec{}, chartInput{}, errors.New("options requires kind echarts")
		case len(in.Data) == 0:
			return ChartSpec{}, chartInput{}, errors.New("pass the rows as data")
		}
	}
	if err := spec.check(); err != nil {
		return ChartSpec{}, chartInput{}, err
	}
	return spec, chartInput{rows: in.Data, options: in.Options}, nil
}

// parseChartOutput reads a command's output as rows: CSV with a header row,
// or JSON, an array of objects or a stream of them. fields lists the
// fields the rows have, for a refusal naming a missing one.
func parseChartOutput(format string, out []byte) (rows []map[string]any, fields []string, err error) {
	out = bytes.TrimPrefix(out, []byte("\xef\xbb\xbf"))
	if format == "csv" {
		r := csv.NewReader(bytes.NewReader(out))
		r.TrimLeadingSpace = true
		r.LazyQuotes = true
		records, err := r.ReadAll()
		if err != nil {
			return nil, nil, fmt.Errorf("the output is not CSV: %w", err)
		}
		if len(records) == 0 {
			return nil, nil, errors.New("the output is empty; it needs a header row and at least one row")
		}
		fields = make([]string, len(records[0]))
		for i, f := range records[0] {
			fields[i] = strings.TrimSpace(f)
		}
		for _, rec := range records[1:] {
			row := make(map[string]any, len(rec))
			for i, v := range rec {
				row[fields[i]] = v
			}
			rows = append(rows, row)
		}
		return rows, fields, nil
	}
	dec := json.NewDecoder(bytes.NewReader(out))
	trimmed := bytes.TrimSpace(out)
	if bytes.HasPrefix(trimmed, []byte("[")) {
		if err := dec.Decode(&rows); err != nil {
			return nil, nil, fmt.Errorf("the output is not a JSON array of objects: %w", err)
		}
	} else {
		for {
			var row map[string]any
			err := dec.Decode(&row)
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				return nil, nil, fmt.Errorf("the output is not JSON objects, one per line: %w", err)
			}
			rows = append(rows, row)
		}
	}
	if len(rows) > 0 {
		for f := range rows[0] {
			fields = append(fields, f)
		}
		slices.Sort(fields)
	}
	return rows, fields, nil
}

// chartRows turns rows into a chart's labels and series, in row order. It
// refuses too many rows, a missing field, a repeated x value and a y value
// that is not a finite number.
func chartRows(spec ChartSpec, rows []map[string]any, fields []string) ([]string, []ChartSeries, error) {
	switch {
	case len(rows) == 0:
		return nil, nil, errors.New("there are no rows to chart")
	case len(rows) > maxChartRows:
		return nil, nil, fmt.Errorf("there are %d rows; a chart takes at most %d. Aggregate them, or keep the last ones (for example `| tail -n %d`)", len(rows), maxChartRows, maxChartRows)
	}
	if fields != nil {
		for _, f := range append([]string{spec.X}, spec.Y...) {
			if !slices.Contains(fields, f) {
				return nil, nil, fmt.Errorf("the rows have no field %q; their fields are: %s", f, strings.Join(fields, ", "))
			}
		}
	}
	labels := make([]string, 0, len(rows))
	series := make([]ChartSeries, len(spec.Y))
	for i, f := range spec.Y {
		series[i] = ChartSeries{Name: f, Values: make([]float64, 0, len(rows))}
	}
	seen := make(map[string]int, len(rows))
	for n, row := range rows {
		x, err := chartLabel(row[spec.X])
		if err != nil {
			return nil, nil, fmt.Errorf("row %d: %s %w", n+1, spec.X, err)
		}
		if first, ok := seen[x]; ok {
			return nil, nil, fmt.Errorf("rows %d and %d have the same x value %q; x values must be unique, so aggregate the rows first", first, n+1, x)
		}
		seen[x] = n + 1
		labels = append(labels, x)
		for i, f := range spec.Y {
			v, err := chartValue(row[f])
			if err != nil {
				return nil, nil, fmt.Errorf("row %d: %s %w", n+1, f, err)
			}
			series[i].Values = append(series[i].Values, v)
		}
	}
	return labels, series, nil
}

func chartLabel(v any) (string, error) {
	var s string
	switch v := v.(type) {
	case string:
		s = strings.TrimSpace(v)
	case float64:
		s = strconv.FormatFloat(v, 'f', -1, 64)
	case bool:
		s = strconv.FormatBool(v)
	case nil:
		return "", errors.New("is missing")
	default:
		return "", errors.New("must be a string or a number")
	}
	switch {
	case s == "":
		return "", errors.New("is empty")
	case utf8.RuneCountInString(s) > maxChartValue:
		return "", fmt.Errorf("is longer than %d characters", maxChartValue)
	case !utf8.ValidString(s) || strings.ContainsFunc(s, unicode.IsControl):
		return "", errors.New("has a control character")
	}
	return s, nil
}

func chartValue(v any) (float64, error) {
	var f float64
	switch v := v.(type) {
	case float64:
		f = v
	case string:
		var err error
		if f, err = strconv.ParseFloat(strings.TrimSpace(v), 64); err != nil {
			return 0, fmt.Errorf("is %q, not a number", displaytext.Clip(v, 20))
		}
	case nil:
		return 0, errors.New("is missing")
	default:
		return 0, errors.New("must be a number")
	}
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, errors.New("must be a finite number")
	}
	return f, nil
}

// capWriter keeps up to limit bytes and cancels the run past them.
type capWriter struct {
	buf    bytes.Buffer
	limit  int
	over   bool
	cancel context.CancelFunc
}

func (w *capWriter) Write(p []byte) (int, error) {
	if w.buf.Len()+len(p) > w.limit {
		w.over = true
		w.cancel()
		return 0, errors.New("output limit reached")
	}
	return w.buf.Write(p)
}

// tailWriter keeps the last limit bytes written to it.
type tailWriter struct {
	buf   []byte
	limit int
}

func (w *tailWriter) Write(p []byte) (int, error) {
	w.buf = feature.KeepTail(w.buf, p, w.limit)
	return len(p), nil
}

// runChartCommand runs command in a shell in dir, in its own process group
// with no input, and returns what it printed. A non-zero exit, the time
// limit and too much output are errors that say how to fix them.
func runChartCommand(ctx context.Context, dir, command string) ([]byte, error) {
	shell, err := feature.Shell()
	if err != nil {
		return nil, fmt.Errorf("no shell found: %w", err)
	}
	runCtx, cancel := context.WithTimeout(ctx, chartTimeout)
	defer cancel()
	c := exec.CommandContext(runCtx, shell, "-c", command) // #nosec G204 G702 -- an agent's command in yolo mode, or one the owner approved by pinning it, in the service user's shell.
	c.Dir = dir
	c.Env = feature.CommandEnv()
	c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	c.Cancel = func() error { return syscall.Kill(-c.Process.Pid, syscall.SIGKILL) }
	c.WaitDelay = time.Second
	stdout := &capWriter{limit: maxChartOutput, cancel: cancel}
	stderr := &tailWriter{limit: chartErrTail}
	c.Stdout, c.Stderr = stdout, stderr
	if err := c.Start(); err != nil {
		return nil, fmt.Errorf("the shell did not start: %w", err)
	}
	waitErr := c.Wait()
	_ = syscall.Kill(-c.Process.Pid, syscall.SIGKILL)
	switch {
	case ctx.Err() != nil:
		return nil, context.Cause(ctx)
	case stdout.over:
		return nil, fmt.Errorf("the command printed more than %d KiB; aggregate or limit its rows", maxChartOutput>>10)
	case runCtx.Err() != nil:
		return nil, fmt.Errorf("the command did not finish within %s", chartTimeout)
	case waitErr != nil:
		msg := fmt.Sprintf("the command failed with exit status %d", feature.ExitCode(c.ProcessState))
		if tail := strings.TrimSpace(strings.ToValidUTF8(string(stderr.buf), "")); tail != "" {
			msg += ": " + tail
		}
		return nil, errors.New(msg)
	}
	return stdout.buf.Bytes(), nil
}

// readChart reads the rows of spec: from its command, run in dir (a pinned
// chart's Refresh), or else from inline.
func readChart(ctx context.Context, spec ChartSpec, dir string, inline chartInput) (ChartData, error) {
	rows, fields := inline.rows, []string(nil)
	options := inline.options
	if spec.Command != "" {
		out, err := runChartCommand(ctx, dir, spec.Command)
		if err != nil {
			return ChartData{}, err
		}
		if spec.Kind == "echarts" {
			options = out
		} else if rows, fields, err = parseChartOutput(spec.Format, out); err != nil {
			return ChartData{}, err
		}
	}
	if spec.Kind == "echarts" {
		checked, err := chartOptions(options)
		if err != nil {
			return ChartData{}, err
		}
		return ChartData{Labels: []string{}, Series: []ChartSeries{}, Options: checked, At: time.Now().UTC()}, nil
	}
	labels, series, err := chartRows(spec, rows, fields)
	if err != nil {
		return ChartData{}, err
	}
	return ChartData{Labels: labels, Series: series, At: time.Now().UTC()}, nil
}

// chartSummary is what the model gets back: the rows' extent, never the
// rows.
func chartSummary(spec ChartSpec, data ChartData) string {
	if spec.Kind == "echarts" {
		return fmt.Sprintf("Charted %q (echarts) for the owner. Pinning keeps a snapshot. %s", spec.Title, chartReply)
	}
	var b strings.Builder
	noun := "rows"
	if len(data.Labels) == 1 {
		noun = "row"
	}
	fmt.Fprintf(&b, "Charted %q (%s) for the owner from %d %s", spec.Title, spec.Kind, len(data.Labels), noun)
	if n := len(data.Labels); n > 1 {
		fmt.Fprintf(&b, ". %s: %s … %s.", spec.X, data.Labels[0], data.Labels[n-1])
	} else {
		fmt.Fprintf(&b, ". %s: %s.", spec.X, data.Labels[0])
	}
	for _, s := range data.Series {
		lo, hi, sum := s.Values[0], s.Values[0], 0.0
		for _, v := range s.Values {
			lo, hi, sum = min(lo, v), max(hi, v), sum+v
		}
		fmt.Fprintf(&b, " %s: min %s, max %s, total %s, last %s.", s.Name, chartNumber(lo), chartNumber(hi), chartNumber(sum), chartNumber(s.Values[len(s.Values)-1]))
	}
	b.WriteString(" " + chartReply)
	return b.String()
}

func chartNumber(v float64) string { return strconv.FormatFloat(v, 'g', 6, 64) }

// chartFile is where a Task keeps the chart of one uam_chart call: in its
// upload directory, so it goes with the Task, named by the call ID's digest.
func (f *Feature) chartFile(threadID, callID string) string {
	sum := sha256.Sum256([]byte(callID))
	return filepath.Join(f.core.ThreadDir(threadID), Dir, hex.EncodeToString(sum[:16])+".json")
}

// Call runs a uam_chart call of the Thread threadID.
func (f *Feature) Call(ctx context.Context, threadID string, call agentapi.HostToolCall) agentapi.HostToolResult {
	text, err := f.draw(ctx, threadID, call)
	if err != nil {
		return agentapi.HostToolResult{Text: err.Error(), Failed: true}
	}
	return agentapi.HostToolResult{Text: text}
}

func (f *Feature) draw(ctx context.Context, threadID string, call agentapi.HostToolCall) (string, error) {
	if call.TaskID != threadID {
		return "", errors.New("the call does not belong to this thread")
	}
	if call.CallID == "" || len(call.CallID) > feature.MaxCallID {
		return "", errors.New("the call has no usable ID")
	}
	spec, inline, err := chartFromArgs(call.Arguments)
	if err != nil {
		return "", err
	}
	ctx, end, err := f.core.StartCall(ctx, threadID)
	if err != nil {
		return "", err
	}
	defer end()
	data, err := readChart(ctx, spec, "", inline)
	if err != nil {
		return "", err
	}
	if err := feature.WritePrivateJSON(filepath.Dir(f.core.ThreadDir(threadID)), f.chartFile(threadID, call.CallID), Chart{ChartSpec: spec, ChartData: data}); err != nil {
		log.Warn("store a chart failed", "session", threadID, "error", err)
		return "", errors.New("uam could not store the chart; try again")
	}
	if err := f.core.ThreadWritten(threadID); err != nil {
		return "", err
	}
	return chartSummary(spec, data) + fmt.Sprintf(" Its call_id for uam op pin_chart is %q.", call.CallID), nil
}

// Chart returns the chart the Thread id drew with the call callID, with the
// Project's pin of it, if any.
func (f *Feature) Chart(id, callID string) (Chart, error) {
	thread, err := f.core.Thread(id)
	if err != nil {
		return Chart{}, err
	}
	if callID == "" || len(callID) > feature.MaxCallID {
		return Chart{}, feature.Errorf(http.StatusNotFound, "chart not found")
	}
	data, err := os.ReadFile(f.chartFile(id, callID))
	var c Chart
	if err != nil || json.Unmarshal(data, &c) != nil {
		return Chart{}, feature.Errorf(http.StatusNotFound, "chart not found")
	}
	if pins, err := f.pins(thread.ProjectID); err == nil {
		for _, p := range pins {
			if p.TaskID == id && p.CallID == callID {
				c.PinnedID = p.ID
			}
		}
	}
	return c, nil
}

// chartRuns bounds pinned chart refreshes: one run per chart at a time,
// and when each last ran.
type chartRuns struct {
	mu      sync.Mutex
	running map[string]bool
	last    map[string]time.Time
}
