package charts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Pinned charts (docs/guide/agents-and-automation.md "Charts"): the owner or the Task's agent pins
// a Task's chart to its Project. The spec is stored with the Project in
// sessions.json and the rows live in charts/<id>.json beside it. A command
// is kept only on the owner's pin of a chart that has one, as the owner's
// approval of it: the owner's Refresh runs it again in the Project
// directory, without any model, at most once a minute. Any other pin is a
// snapshot, and opening the Project's charts runs nothing.

const (
	maxPinnedCharts  = 12
	chartManualEvery = time.Minute
)

// PinnedChart is a chart pinned to a Project with its latest rows. Error
// says why the latest refresh failed; the rows are then the last good ones.
type PinnedChart struct {
	ID        string    `json:"id"`
	ProjectID string    `json:"project_id"`
	PinnedAt  time.Time `json:"pinned_at"`
	ChartSpec
	ChartData
	Error   string    `json:"error,omitempty"`
	ErrorAt time.Time `json:"error_at,omitzero"`
	// ByOwner tells the browser the owner's Pin made it, so Refresh may run
	// its command; a peer that does not send it gets no Refresh button.
	ByOwner bool `json:"by_owner,omitempty"`
}

// pinData is a pinned chart's file: its rows and its latest failure.
type pinData struct {
	ChartData
	Error   string    `json:"error,omitempty"`
	ErrorAt time.Time `json:"error_at,omitzero"`
}

// pinSpec is the stored pin c's spec. Only the owner's pin keeps its
// command: an agent's pin, or one stored before pins recorded who made
// them, shows its last rows and never runs.
func pinSpec(c store.WebChart) ChartSpec {
	spec := ChartSpec{Title: c.Title, Kind: c.Kind, XLabel: c.XLabel, YLabel: c.YLabel, X: c.X, Y: append([]string{}, c.Y...)}
	if c.ByOwner {
		spec.Command, spec.Format = c.Command, c.Format
	}
	return spec
}

func (f *Feature) pinRoot() string { return filepath.Join(f.core.DataDir(), Dir) }

func (f *Feature) pinFile(id string) string { return filepath.Join(f.pinRoot(), id+".json") }

// pins returns the shown charts pinned to the Project id, oldest first.
func (f *Feature) pins(id string) ([]store.WebChart, error) {
	pins, err := f.core.Pins(id)
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(pins, func(c store.WebChart) bool { return !shownPin(c) }), nil
}

// shownPin reports whether this version shows the stored pin c. Only shown
// pins count, toward the cap too; the others stay stored untouched.
func shownPin(c store.WebChart) bool { return feature.ValidUUID(c.ID) && pinSpec(c).check() == nil }

// Shown counts the shown pins in charts.
func Shown(charts []store.WebChart) int {
	n := 0
	for _, c := range charts {
		if shownPin(c) {
			n++
		}
	}
	return n
}

// pinned is the API view of c with the rows its file holds, if any.
func (f *Feature) pinned(projectID string, c store.WebChart) PinnedChart {
	out := PinnedChart{ID: c.ID, ProjectID: projectID, PinnedAt: c.PinnedAt, ChartSpec: pinSpec(c), ByOwner: c.ByOwner}
	var d pinData
	if data, err := os.ReadFile(f.pinFile(c.ID)); err == nil && json.Unmarshal(data, &d) == nil {
		out.Error, out.ErrorAt = d.Error, d.ErrorAt
		if len(d.Series) == len(c.Y) {
			out.ChartData = d.ChartData
		}
	}
	if out.Labels == nil {
		out.Labels, out.Series = []string{}, []ChartSeries{}
	}
	return out
}

// Pinned returns the charts pinned to the Project id with their rows.
func (f *Feature) Pinned(id string) ([]PinnedChart, error) {
	pins, err := f.pins(id)
	if err != nil {
		return nil, err
	}
	out := make([]PinnedChart, 0, len(pins))
	for _, c := range pins {
		out = append(out, f.pinned(id, c))
	}
	return out, nil
}

// Pin pins the chart the Task taskID drew with the call callID to the
// Task's Project, with its rows; a chart pinned already is returned as it
// is. byOwner is the owner's Pin button, the only pin that keeps a command.
func (f *Feature) Pin(taskID, callID string, byOwner bool) (PinnedChart, error) {
	c, err := f.Chart(taskID, callID)
	if err != nil {
		return PinnedChart{}, err
	}
	thread, err := f.core.Thread(taskID)
	if err != nil {
		return PinnedChart{}, err
	}
	projectID := thread.ProjectID
	id, err := feature.NewUUID()
	if err != nil {
		return PinnedChart{}, fmt.Errorf("generate chart id: %w", err)
	}
	rec := store.WebChart{ID: id, Title: c.Title, Kind: c.Kind, XLabel: c.XLabel, YLabel: c.YLabel, Command: c.Command, Format: c.Format,
		X: c.X, Y: c.Y, PinnedAt: f.core.Now().UTC(), TaskID: taskID, CallID: callID, ByOwner: byOwner}
	if !byOwner {
		rec.Command, rec.Format = "", ""
	}
	// The rows are there before the pages hear of the pin.
	if err := feature.WritePrivateJSON(filepath.Dir(f.pinRoot()), f.pinFile(rec.ID), pinData{ChartData: c.ChartData}); err != nil {
		log.Warn("store a pinned chart's rows failed", "project", projectID, "error", err)
	}
	existing := -1
	err = f.core.ChangePins(projectID, func(pins *[]store.WebChart) error {
		if existing = slices.IndexFunc(*pins, func(w store.WebChart) bool { return w.TaskID == taskID && w.CallID == callID }); existing >= 0 {
			rec = (*pins)[existing]
			return nil
		}
		if Shown(*pins) >= maxPinnedCharts {
			return feature.Errorf(http.StatusConflict, "a project keeps at most %d pinned charts; unpin one first", maxPinnedCharts)
		}
		*pins = append(*pins, rec)
		return nil
	})
	if err != nil || existing >= 0 {
		_ = os.Remove(f.pinFile(id))
	}
	if err != nil {
		var apiErr *feature.Error
		if errors.As(err, &apiErr) {
			return PinnedChart{}, err
		}
		return PinnedChart{}, fmt.Errorf("save pinned chart: %w", err)
	}
	return f.pinned(projectID, rec), nil
}

// Unpin removes the chart id from the Project projectID, rows and all.
func (f *Feature) Unpin(projectID, id string) error {
	err := f.core.ChangePins(projectID, func(pins *[]store.WebChart) error {
		i := slices.IndexFunc(*pins, func(c store.WebChart) bool { return c.ID == id })
		if i < 0 {
			return errChartNotFound
		}
		*pins = slices.Delete(*pins, i, i+1)
		return nil
	})
	if err != nil {
		var apiErr *feature.Error
		if errors.As(err, &apiErr) {
			return err
		}
		return fmt.Errorf("save pinned charts: %w", err)
	}
	if err := os.Remove(f.pinFile(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Warn("remove a pinned chart's rows failed", "error", err)
	}
	return nil
}

// UnpinCall unpins the chart that the Task taskID drew with the call
// callID from the Project projectID and returns the pin's ID.
func (f *Feature) UnpinCall(projectID, taskID, callID string) (string, error) {
	pins, err := f.pins(projectID)
	if err != nil {
		return "", err
	}
	for _, p := range pins {
		if p.TaskID == taskID && p.CallID == callID {
			return p.ID, f.Unpin(projectID, p.ID)
		}
	}
	return "", errors.New("no chart of this thread with that call_id is pinned")
}

var errChartNotFound = feature.Errorf(http.StatusNotFound, "chart not found")

// Refresh runs the command of the owner's chart id pinned to the
// Project projectID again in the Project directory and keeps the rows it
// reads, or the reason it failed beside the last good rows. No model takes
// part. A chart refreshes at most once a minute: sooner, or while it
// refreshes, the call is refused. auto, the browser opening the Project's
// charts, returns the chart as it is: only the owner's Refresh runs a
// command.
func (f *Feature) Refresh(ctx context.Context, projectID, id string, auto bool) (PinnedChart, error) {
	pins, err := f.pins(projectID)
	if err != nil {
		return PinnedChart{}, err
	}
	i := slices.IndexFunc(pins, func(c store.WebChart) bool { return c.ID == id })
	if i < 0 {
		return PinnedChart{}, errChartNotFound
	}
	rec := pins[i]
	dir, err := f.core.ProjectDir(projectID)
	if err != nil {
		return PinnedChart{}, err
	}
	cur := f.pinned(projectID, rec)
	if auto {
		return cur, nil
	}
	if cur.Command == "" {
		return PinnedChart{}, feature.Errorf(http.StatusConflict, "this chart is a snapshot of its rows; it has no command to run again")
	}
	now := f.core.Now()
	r := &f.runs
	r.mu.Lock()
	last := r.last[id]
	for _, t := range []time.Time{cur.At, cur.ErrorAt} {
		if t.After(last) {
			last = t
		}
	}
	switch wait := chartManualEvery - now.Sub(last); {
	case r.running[id]:
		r.mu.Unlock()
		return PinnedChart{}, feature.Errorf(http.StatusConflict, "this chart is refreshing already")
	case wait > 0:
		r.mu.Unlock()
		return PinnedChart{}, feature.Errorf(http.StatusTooManyRequests, "this chart refreshed less than a minute ago; try again in %ds", int(math.Ceil(wait.Seconds())))
	}
	if r.running == nil {
		r.running, r.last = map[string]bool{}, map[string]time.Time{}
	}
	r.running[id], r.last[id] = true, now
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		delete(r.running, id)
		r.mu.Unlock()
	}()

	data, err := readChart(ctx, pinSpec(rec), dir, chartInput{})
	if ctx.Err() != nil {
		return PinnedChart{}, context.Cause(ctx)
	}
	next := pinData{ChartData: data}
	if err != nil {
		next = pinData{ChartData: cur.ChartData, Error: feature.ShortError(err), ErrorAt: f.core.Now().UTC()}
	}
	if err := feature.WritePrivateJSON(filepath.Dir(f.pinRoot()), f.pinFile(id), next); err != nil {
		return PinnedChart{}, fmt.Errorf("store the chart's rows: %w", err)
	}
	return f.pinned(projectID, rec), nil
}

// Sweep removes the rows of charts that are not in pins, all charts pinned to
// a Project: one unpinned while it refreshed, or a removed Project's.
func (f *Feature) Sweep(pins []store.WebChart) {
	entries, err := os.ReadDir(f.pinRoot())
	if err != nil {
		return
	}
	keep := map[string]bool{}
	for _, c := range pins {
		keep[c.ID+".json"] = true
	}
	for _, e := range entries {
		if !keep[e.Name()] && (strings.HasSuffix(e.Name(), ".json") || strings.HasPrefix(e.Name(), ".chart-")) {
			if err := os.Remove(filepath.Join(f.pinRoot(), e.Name())); err != nil {
				log.Warn("remove an unpinned chart's rows failed", "error", err)
			}
		}
	}
}

// Routes registers the charts' HTTP routes.
func (f *Feature) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/sessions/{id}/chart", func(w http.ResponseWriter, r *http.Request) {
		feature.Respond(w, http.StatusOK)(f.Chart(r.PathValue("id"), r.URL.Query().Get("call")))
	})
	mux.HandleFunc("POST /api/sessions/{id}/chart/pin", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			CallID string `json:"call_id"`
		}
		if !feature.DecodeBody(w, r, &body) {
			return
		}
		feature.Respond(w, http.StatusOK)(f.Pin(r.PathValue("id"), body.CallID, true))
	})
	mux.HandleFunc("GET /api/projects/{id}/charts", func(w http.ResponseWriter, r *http.Request) {
		charts, err := f.Pinned(r.PathValue("id"))
		if err != nil {
			feature.WriteFailure(w, err)
			return
		}
		feature.WriteJSON(w, http.StatusOK, map[string][]PinnedChart{"charts": charts})
	})
	mux.HandleFunc("POST /api/projects/{id}/charts/{chart_id}/refresh", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Auto bool `json:"auto"`
		}
		if !feature.DecodeBody(w, r, &body) {
			return
		}
		feature.Respond(w, http.StatusOK)(f.Refresh(r.Context(), r.PathValue("id"), r.PathValue("chart_id"), body.Auto))
	})
	mux.HandleFunc("DELETE /api/projects/{id}/charts/{chart_id}", func(w http.ResponseWriter, r *http.Request) {
		if err := f.Unpin(r.PathValue("id"), r.PathValue("chart_id")); err != nil {
			feature.WriteFailure(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
