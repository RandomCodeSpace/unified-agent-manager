// Package charts keeps the charts that agents draw with uam_chart.
package charts

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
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
// is kept with the Task and the browser draws it.

const (
	// ToolName is the tool that draws a chart.
	ToolName       = "uam_chart"
	maxChartRows   = 500
	maxChartSeries = 4
	// Text limits, in runes.
	maxChartTitle = 120
	maxChartLabel = 60
	maxChartField = 64
	maxChartValue = 80
	// Dir holds a Task's charts in its upload directory. Beside
	// uam.db it holds the rows of the charts that earlier versions
	// pinned to a Project: nothing reads them, and a backup includes them.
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
		"Use Mermaid for graphs and trees. Animations are disabled.",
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
	// ThreadDir is the folder that holds what uam keeps for a Thread.
	ThreadDir(id string) string
	// Thread is a Thread uam has; any other is not found.
	Thread(id string) (feature.Thread, error)
	// StartCall ties a tool call to its Thread, which must be active: the
	// context ends when the Thread is settled or archived. end must run when
	// the call returns.
	StartCall(ctx context.Context, id string) (call context.Context, end func(), err error)
	// ThreadWritten ends a write to ThreadDir. If the Thread was deleted
	// meanwhile, it removes the folder again and answers not found.
	ThreadWritten(id string) error
}

// Feature draws the Threads' charts.
type Feature struct {
	core    Core
	records *store.Records
}

// New builds the charts over core.
func New(core Core) *Feature { return NewWithRecords(core, nil) }

// NewWithRecords is New with the charts in records, or on disk when records is
// nil.
func NewWithRecords(core Core, records *store.Records) *Feature {
	return &Feature{core: core, records: records}
}

// ChartSpec is what a chart shows and where its rows come from: Command,
// when set (a chart drawn before uam_chart dropped it), printed them in
// Format and never runs again; X and Y name the fields read.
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

// Chart is a chart a Task drew.
type Chart struct {
	ChartSpec
	ChartData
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

// check refuses a spec a chart cannot be drawn from.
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

// chartRows turns rows into a chart's labels and series, in row order. It
// refuses too many rows, a missing field, a repeated x value and a y value
// that is not a finite number.
func chartRows(spec ChartSpec, rows []map[string]any) ([]string, []ChartSeries, error) {
	switch {
	case len(rows) == 0:
		return nil, nil, errors.New("there are no rows to chart")
	case len(rows) > maxChartRows:
		return nil, nil, fmt.Errorf("there are %d rows; a chart takes at most %d. Aggregate them, or keep the last ones (for example `| tail -n %d`)", len(rows), maxChartRows, maxChartRows)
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

// readChart reads the rows or options of spec from inline.
func readChart(spec ChartSpec, inline chartInput) (ChartData, error) {
	if spec.Kind == "echarts" {
		checked, err := chartOptions(inline.options)
		if err != nil {
			return ChartData{}, err
		}
		return ChartData{Labels: []string{}, Series: []ChartSeries{}, Options: checked, At: time.Now().UTC()}, nil
	}
	labels, series, err := chartRows(spec, inline.rows)
	if err != nil {
		return ChartData{}, err
	}
	return ChartData{Labels: labels, Series: series, At: time.Now().UTC()}, nil
}

// chartSummary is what the model gets back: the rows' extent, never the
// rows.
func chartSummary(spec ChartSpec, data ChartData) string {
	if spec.Kind == "echarts" {
		return fmt.Sprintf("Charted %q (echarts) for the owner. %s", spec.Title, chartReply)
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
	_, end, err := f.core.StartCall(ctx, threadID)
	if err != nil {
		return "", err
	}
	defer end()
	data, err := readChart(spec, inline)
	if err != nil {
		return "", err
	}
	if err := feature.WriteRecord(f.records, filepath.Dir(f.core.ThreadDir(threadID)), f.chartFile(threadID, call.CallID), Chart{ChartSpec: spec, ChartData: data}); err != nil {
		log.Warn("store a chart failed", "thread", threadID, "error", err)
		return "", errors.New("uam could not store the chart; try again")
	}
	if err := f.core.ThreadWritten(threadID); err != nil {
		return "", err
	}
	return chartSummary(spec, data), nil
}

// Chart returns the chart the Thread id drew with the call callID.
func (f *Feature) Chart(id, callID string) (Chart, error) {
	if _, err := f.core.Thread(id); err != nil {
		return Chart{}, err
	}
	if callID == "" || len(callID) > feature.MaxCallID {
		return Chart{}, feature.Errorf(http.StatusNotFound, "chart not found")
	}
	data, err := f.records.Read(f.chartFile(id, callID))
	var c Chart
	if err != nil || json.Unmarshal(data, &c) != nil {
		return Chart{}, feature.Errorf(http.StatusNotFound, "chart not found")
	}
	return c, nil
}

// Routes registers the charts' HTTP route.
func (f *Feature) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/sessions/{id}/chart", func(w http.ResponseWriter, r *http.Request) {
		feature.Respond(w, http.StatusOK)(f.Chart(r.PathValue("id"), r.URL.Query().Get("call")))
	})
}
