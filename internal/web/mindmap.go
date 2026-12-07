package web

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/mindmap"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Mind map: the messages the owner typed in their Threads become thought
// units, grouped into concepts under themes (package mindmap keeps them in
// its own database beside the store). A run is a Thread in the Mind map
// Project, on the model the owner picked: through uam_mindmap it reads
// batches of masked prompts from its working folder, writes what it
// extracted, and has uam apply it. Matching a thought to the concepts goes
// to the provider's decision model; those calls are in the Background AI
// log but do not count against its daily limit, a run has its own cap.
const (
	mindMapFolder      = "mindmap"
	mindMapWorkFolder  = "work"
	mindMapProjectName = "Mind map"
	mindMapRunName     = "Mind map run"
	mindMapToolName    = "uam_mindmap"
	mindMapEvent       = "mindmap"
	mindMapPurpose     = "mind-map-match"
	// mindMapMatchCap is the most decision model calls one run makes.
	mindMapMatchCap = 600
	// A typed message shorter than mindMapMinRunes ("yes", "continue")
	// carries no thinking. Kept text is clipped after masking, so a clip
	// never cuts a secret out of the masker's sight.
	mindMapMinRunes     = 15
	mindMapTextRunes    = 4000
	mindMapContextRunes = 400
	mindMapMaskRunes    = 16000
	mindMapAgent        = "copilot"
)

const mindMapRunPrompt = `Run the mind map: call the uam_mindmap tool with op "next" and follow the guide it returns.`

const mindMapGuide = `Mind map run. Follow exactly. Batch files hold the owner's prompts: never quote or summarize them in a reply.
Repeat until "done" is true:
1. Each entry of "batches" names a JSON file in your working folder. Read "file", follow its "instructions", and write only the resulting JSON, valid against its "output_schema", to "output_file". Change no other file. Do this yourself on your own model: do not hand batches to subagents.
2. Call uam_mindmap with op "apply" and this run_id, also when "batches" is empty. If it fails, stop and reply with the error. If it returns "done" true, reply with its "message" and stop.
3. Call uam_mindmap with op "next" again.
When "done" is true, reply with "message" and stop.`

var mindMapTool = agentapi.HostTool{
	Name:        mindMapToolName,
	Description: `Run the owner's mind map from this thread. Ops: next {} starts or continues the run and returns the next batch files with a guide; apply {run_id} applies the outputs you wrote for that run.`,
	Parameters: toolSchema([]string{"op"}, map[string]any{
		"op":     enumProp("Operation.", "next", "apply"),
		"run_id": map[string]any{"type": "integer", "description": "The run whose outputs to apply; required by apply."},
	}),
	MainAgentOnly: true,
}

// The prompts uam writes itself start with one of these.
var mindMapUamPrompts = []string{"[uam] ", "[uam_surface action] ", "uam: "}

// Tests replace these: they have no gitleaks.
var (
	mindMapMask          = mindmap.Mask
	mindMapMaskAvailable = mindmap.MaskAvailable
)

var errMindMapThread = errors.New("uam_mindmap runs only in a thread of the Mind map project")

// mindMapStore opens the mind map database on first use.
func (m *Manager) mindMapStore() (*mindmap.Store, error) {
	m.mindMapOnce.Do(func() {
		m.mindMapDB, m.mindMapErr = mindmap.Open(filepath.Join(filepath.Dir(m.store.Path()), mindMapFolder))
		if m.mindMapErr == nil {
			m.mindMapDB.Mask = mindMapMask
		}
	})
	if m.mindMapErr != nil {
		return nil, newError(http.StatusInternalServerError, "the mind map database could not be opened: %s", shortError(m.mindMapErr))
	}
	return m.mindMapDB, nil
}

// mindMapWorkdir is the Mind map Project's folder, where a run's batch
// files are written.
func (m *Manager) mindMapWorkdir() string {
	return filepath.Join(filepath.Dir(m.store.Path()), mindMapFolder, mindMapWorkFolder)
}

// mindMapProjectLocked is the ID of the Mind map Project, "" before the
// first run made it. The caller holds mu.
func (m *Manager) mindMapProjectLocked() string {
	dir := m.mindMapWorkdir()
	if canonical, err := canonicalWorkdir(dir); err == nil {
		dir = canonical
	}
	for _, p := range m.projects {
		if p.Dir == dir {
			return p.ID
		}
	}
	return ""
}

// mindMapThreadLocked reports whether the Thread id runs in the Mind map
// Project. The caller holds mu.
func (m *Manager) mindMapThreadLocked(id string) bool {
	s := m.sessions[id]
	return s != nil && s.projectID != "" && s.projectID == m.mindMapProjectLocked()
}

func (m *Manager) mindMapChanged() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.broadcastLocked(mindMapEvent, "", func(seq uint64) any { return mindMapChange{Seq: seq} })
}

type mindMapChange struct {
	Seq uint64 `json:"seq"`
}

// MindMapStatus says whether a run can start, and what waits for one.
type MindMapStatus struct {
	Available bool `json:"available"`
	// Reason is why a run cannot start.
	Reason        string `json:"reason,omitempty"`
	DecisionModel string `json:"decision_model,omitempty"`
	// PendingPrompts counts the stored prompts no run has read yet; the
	// Threads are read again when a run starts.
	PendingPrompts int             `json:"pending_prompts"`
	ProjectID      string          `json:"project_id,omitempty"`
	Run            *MindMapOpenRun `json:"run,omitempty"`
}

// MindMapOpenRun is the run in progress and the Thread doing it.
type MindMapOpenRun struct {
	ID       int64  `json:"id"`
	ThreadID string `json:"thread_id"`
}

// mindMapDeciderLocked is the decision model matching uses, of the first
// provider with one: id is the model Settings name, "" for the account's
// default, and shown its name. why is set when there is none. The caller
// holds mu.
func (m *Manager) mindMapDeciderLocked() (id, shown, why string) {
	for _, name := range m.order {
		caps := m.infos[name].Capabilities
		if _, ok := m.providers[name].(agentapi.ChoicesRunner); !ok || !m.infos[name].Available {
			continue
		}
		if caps.DecisionModel == "" {
			why = cmp.Or(why, caps.DecisionUnavailable)
			continue
		}
		// Capabilities.DecisionModel is the default's name, not an ID to ask with.
		id, shown = m.mindMapDecisionModelLocked(name), caps.DecisionModel
		if caps.DecisionModels != nil {
			for _, choice := range *caps.DecisionModels {
				if choice.ID == id {
					shown = cmp.Or(choice.Name, choice.ID)
				}
			}
		}
		return id, shown, ""
	}
	return "", "", cmp.Or(why, "no provider has a decision model")
}

// MindMapStatus reports the mind map's state.
func (m *Manager) MindMapStatus() (MindMapStatus, error) {
	st, err := m.mindMapStore()
	if err != nil {
		return MindMapStatus{}, err
	}
	m.mu.Lock()
	_, shown, why := m.mindMapDeciderLocked()
	out := MindMapStatus{DecisionModel: shown, ProjectID: m.mindMapProjectLocked()}
	m.mu.Unlock()
	switch err := mindMapMaskAvailable(); {
	case err != nil:
		out.Reason = "Mind map masks secrets with the gitleaks program, which is not installed: " + shortError(err)
	case why != "":
		out.Reason = "Mind map matches thoughts with a decision model: " + why
	default:
		out.Available = true
	}
	if out.PendingPrompts, err = st.Pending(); err != nil {
		return out, err
	}
	run, err := st.OpenRun()
	if err != nil {
		return out, err
	}
	if run != nil {
		out.Run = &MindMapOpenRun{ID: run.ID, ThreadID: run.ThreadID}
	}
	return out, nil
}

// MindMapRunRequest starts a run on the model the owner picked.
type MindMapRunRequest struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	Effort   string `json:"effort"`
}

// StartMindMapRun starts a run: a Thread in the Mind map Project, made on
// first use, that works through uam_mindmap. It runs in Allow all, limited
// as every Thread is to its own folder.
func (m *Manager) StartMindMapRun(req MindMapRunRequest) (SessionSummary, error) {
	status, err := m.MindMapStatus()
	if err != nil {
		return SessionSummary{}, err
	}
	if !status.Available {
		return SessionSummary{}, newError(http.StatusConflict, "%s", status.Reason)
	}
	m.mu.Lock()
	var busy string
	for _, s := range m.sessions {
		if s.projectID == status.ProjectID && status.ProjectID != "" && !s.removed && s.stage == StageActive &&
			slices.Contains([]string{StateStarting, StateWorking, StateAwaitingPermission, StateAwaitingAnswer}, s.state()) {
			busy = s.id
		}
	}
	m.mu.Unlock()
	if busy != "" {
		return SessionSummary{}, &Error{Status: http.StatusConflict, Message: "a mind map run is already going", Refs: []string{busy}}
	}
	if status.ProjectID == "" {
		dir := m.mindMapWorkdir()
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return SessionSummary{}, newError(http.StatusInternalServerError, "the Mind map folder could not be made: %s", shortError(err))
		}
		p, err := m.AddProject(dir, mindMapProjectName)
		if err != nil {
			return SessionSummary{}, err
		}
		status.ProjectID = p.ID
	}
	return m.Create(CreateRequest{ProjectID: status.ProjectID, Provider: req.Provider, Model: req.Model, Effort: req.Effort,
		Name: mindMapRunName, Prompt: mindMapRunPrompt, Mode: string(store.ModeYolo)})
}

type mindMapArgs struct {
	Op    string `json:"op"`
	RunID int64  `json:"run_id"`
}

// mindMapCall is uam_mindmap: next reads the Threads' new messages and
// plans the next batches, apply applies what the Thread wrote for them.
func (m *Manager) mindMapCall(ctx context.Context, taskID string, call agentapi.HostToolCall) agentapi.HostToolResult {
	text, err := m.mindMapRun(ctx, taskID, call)
	if err != nil {
		return agentapi.HostToolResult{Text: clampText(err.Error(), uamMaxBytes-len(truncatedMarker)), Failed: true}
	}
	return agentapi.HostToolResult{Text: text}
}

func (m *Manager) mindMapRun(ctx context.Context, taskID string, call agentapi.HostToolCall) (string, error) {
	var in mindMapArgs
	if err := decodeToolArgs(call.Arguments, &in); err != nil {
		return "", err
	}
	ctx, end, err := m.startCall(ctx, taskID)
	if err != nil {
		return "", err
	}
	defer end()
	m.mu.Lock()
	s := m.sessions[taskID]
	ok := s != nil && m.mindMapThreadLocked(taskID)
	var provider, model, workdir string
	if ok {
		provider, model, workdir = s.provider, s.model, s.workdir
	}
	m.mu.Unlock()
	if !ok {
		return "", errMindMapThread
	}
	st, err := m.mindMapStore()
	if err != nil {
		return "", err
	}
	// One run step at a time: two Threads must not plan the same prompts.
	m.mindMapStep.Lock()
	defer m.mindMapStep.Unlock()
	defer m.mindMapChanged()
	var out any
	switch in.Op {
	case "next":
		if run, err := st.OpenRun(); err != nil {
			return "", err
		} else if run == nil {
			// The Threads are read when a run starts, not while one goes.
			if err := m.mindMapIngest(ctx, st); err != nil {
				return "", err
			}
		}
		plan, err := st.Plan(ctx, mindmap.PlanRequest{Dir: workdir, Provider: provider, Model: model, ThreadID: taskID})
		if err != nil {
			return "", err
		}
		out = struct {
			*mindmap.PlanOut
			Guide string `json:"guide,omitempty"`
		}{plan, mindMapGuide}
	case "apply":
		if in.RunID <= 0 {
			return "", errors.New("apply needs run_id")
		}
		if out, err = st.Apply(ctx, mindmap.ApplyRequest{RunID: in.RunID, Dir: workdir, Judge: m.mindMapJudge(taskID), MatchCap: mindMapMatchCap}); err != nil {
			return "", err
		}
	default:
		return "", errors.New(`op must be "next" or "apply"`)
	}
	data, err := json.Marshal(out)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

// mindMapJudge asks the decision model how a thought relates to concepts.
func (m *Manager) mindMapJudge(taskID string) mindmap.Judge {
	return func(ctx context.Context, statement string, questions map[string]mindmap.Question) (map[string]map[string]float64, string, error) {
		m.mu.Lock()
		model, _, why := m.mindMapDeciderLocked()
		m.mu.Unlock()
		if why != "" {
			return nil, "", errors.New("no decision model is available: " + why)
		}
		req := ChoicesRequest{Purpose: mindMapPurpose, Model: model, Input: statement, TaskID: taskID, Uncounted: true}
		for _, name := range slices.Sorted(mapKeys(questions)) {
			q := ChoiceQuestion{Name: name, Instructions: questions[name].Instructions}
			for _, id := range slices.Sorted(mapKeys(questions[name].Options)) {
				q.Options = append(q.Options, DecisionOption{ID: id, Description: questions[name].Options[id]})
			}
			req.Questions = append(req.Questions, q)
		}
		res, err := m.DecideChoices(ctx, req)
		return res.Probabilities, res.Model, err
	}
}

func mapKeys[K comparable, V any](m map[K]V) func(func(K) bool) {
	return func(yield func(K) bool) {
		for k := range m {
			if !yield(k) {
				return
			}
		}
	}
}

// mindMapIngest stores the messages the owner typed that it does not hold
// yet, masked. They are read from Copilot's own session store (as search
// reads it): one row a turn, with the reply before it as context. Left out
// are Threads the owner did not write the prompts of (started by
// uam_create_task or a routine, imported, or mind map runs) and the
// messages uam writes itself. A text that cannot be masked is not stored.
func (m *Manager) mindMapIngest(ctx context.Context, st *mindmap.Store) error {
	scope, err := m.configurationScope("")
	if err != nil {
		return err
	}
	path := filepath.Join(scope.base, sessionStoreFile)
	if _, err := os.Stat(path); errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	type thread struct{ id, title, project string }
	threads := map[string]thread{}
	m.mu.Lock()
	own := m.mindMapProjectLocked()
	for _, s := range m.sessions {
		if s.removed || s.convID == "" || s.spawnedBy != "" || s.routineID != "" || s.imported || s.projectID == own {
			continue
		}
		t := thread{id: s.id, title: cmp.Or(s.name, s.title)}
		if p := m.projects[s.projectID]; p != nil {
			t.project = p.Name
		}
		threads[s.convID] = t
	}
	m.mu.Unlock()
	db, err := sql.Open("sqlite", "file:"+(&url.URL{Path: path}).EscapedPath()+"?mode=ro&_pragma=busy_timeout(1000)")
	if err != nil {
		return newError(http.StatusBadGateway, "could not open Copilot's session store: %s", shortError(err))
	}
	defer func() { _ = db.Close() }()
	rows, err := db.QueryContext(ctx, `SELECT t.session_id, t.turn_index, t.user_message, t.timestamp,
		(SELECT p.assistant_response FROM turns p WHERE p.session_id = t.session_id AND p.turn_index = t.turn_index - 1)
		FROM turns t WHERE length(t.user_message) >= ? ORDER BY t.session_id, t.turn_index`, mindMapMinRunes)
	if err != nil {
		// The store is Copilot's own: a layout it changed is not a failure.
		return newError(http.StatusBadGateway, "Copilot's session store could not be read: %s", shortError(err))
	}
	defer func() { _ = rows.Close() }()
	var found []mindmap.Prompt
	for rows.Next() {
		var conv, text, at string
		var turn int64
		var reply sql.NullString
		if err := rows.Scan(&conv, &turn, &text, &at, &reply); err != nil {
			return newError(http.StatusBadGateway, "Copilot's session store could not be read: %s", shortError(err))
		}
		t, ok := threads[conv]
		ts, err := time.Parse(time.RFC3339Nano, at)
		if !ok || err != nil || !mindMapTyped(text) {
			continue
		}
		found = append(found, mindmap.Prompt{ID: conv + ":" + strconv.FormatInt(turn, 10), ThreadID: t.id, ThreadTitle: t.title,
			Project: t.project, Agent: mindMapAgent, TS: ts, Text: clipRunes(text, mindMapMaskRunes), Context: tailRunes(reply.String, mindMapMaskRunes)})
	}
	if err := rows.Err(); err != nil {
		return newError(http.StatusBadGateway, "Copilot's session store could not be read: %s", shortError(err))
	}
	ids := make([]string, len(found))
	for i, p := range found {
		ids[i] = p.ID
	}
	known, err := st.Known(ids)
	if err != nil {
		return err
	}
	found = slices.DeleteFunc(found, func(p mindmap.Prompt) bool { return known[p.ID] })
	if len(found) == 0 {
		return nil
	}
	texts := make([]string, 0, 2*len(found))
	for _, p := range found {
		texts = append(texts, p.Text, p.Context)
	}
	masked, err := mindMapMask(ctx, texts)
	if err != nil {
		return newError(http.StatusConflict, "the prompts could not be checked for secrets, so none was stored: %s", shortError(err))
	}
	for i := range found {
		found[i].Text, found[i].Context = clipRunes(masked[2*i], mindMapTextRunes), tailRunes(masked[2*i+1], mindMapContextRunes)
	}
	_, err = st.Ingest(ctx, found)
	return err
}

// mindMapTyped reports whether text is a message the owner typed, long
// enough to carry a thought, and not one uam wrote.
func mindMapTyped(text string) bool {
	text = strings.TrimSpace(text)
	return utf8.RuneCountInString(text) >= mindMapMinRunes &&
		!slices.ContainsFunc(mindMapUamPrompts, func(prefix string) bool { return strings.HasPrefix(text, prefix) })
}

// tailRunes is the last n runes of s.
func tailRunes(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[len(r)-n:])
	}
	return s
}

// mindMapRuleTargets are the instruction files rules are written into:
// Copilot's own file for every project, nothing another agent reads.
func (m *Manager) mindMapRuleTargets() ([]mindmap.RuleTarget, error) {
	scope, err := m.configurationScope("")
	if err != nil {
		return nil, err
	}
	return []mindmap.RuleTarget{{Name: "copilot-instructions.md", Path: filepath.Join(scope.base, "copilot-instructions.md")}}, nil
}

// MindMapRules lists the concepts promoted to rules and the files they go to.
type MindMapRules struct {
	Rules   []mindmap.Rule       `json:"rules"`
	Targets []mindmap.RuleTarget `json:"targets"`
}

func (m *Manager) mindMapRules() (*mindmap.Store, []mindmap.RuleConcept, []mindmap.RuleTarget, error) {
	st, err := m.mindMapStore()
	if err != nil {
		return nil, nil, nil, err
	}
	targets, err := m.mindMapRuleTargets()
	if err != nil {
		return nil, nil, nil, err
	}
	promoted, err := st.Promoted()
	if err != nil {
		return nil, nil, nil, err
	}
	concepts := make([]mindmap.RuleConcept, len(promoted))
	for i, p := range promoted {
		concepts[i] = mindmap.RuleConcept(p)
	}
	return st, concepts, targets, nil
}

// mindMapFailure maps the package's errors to HTTP statuses.
func mindMapFailure(err error) error {
	switch {
	case errors.Is(err, mindmap.ErrNoCard):
		return newError(http.StatusNotFound, "%s", err)
	case errors.Is(err, mindmap.ErrLocked):
		return newError(http.StatusConflict, "%s", err)
	case errors.Is(err, mindmap.ErrBadOption), errors.Is(err, mindmap.ErrNoteTooLong):
		return newError(http.StatusBadRequest, "%s", err)
	}
	return err
}

// mindMapRead answers with what get reads from the mind map.
func (s *Server) mindMapRead(get func(*mindmap.Store, *http.Request) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		st, err := s.m.mindMapStore()
		if err != nil {
			writeFailure(w, err)
			return
		}
		respond(w, http.StatusOK)(get(st, r))
	}
}

// mindMapWrite answers 204, or with what change returns, and tells the
// browsers the mind map changed.
func (s *Server) mindMapWrite(change func(*mindmap.Store, *http.Request, http.ResponseWriter) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		st, err := s.m.mindMapStore()
		if err != nil {
			writeFailure(w, err)
			return
		}
		out, err := change(st, r, w)
		switch {
		case errors.Is(err, errBodyRejected):
		case err != nil:
			writeFailure(w, mindMapFailure(err))
		case out == nil:
			s.m.mindMapChanged()
			w.WriteHeader(http.StatusNoContent)
		default:
			s.m.mindMapChanged()
			writeJSON(w, http.StatusOK, out)
		}
	}
}

func (s *Server) mindMapRoutes(mux *http.ServeMux) {
	cardID := func(r *http.Request) (int64, error) {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil {
			return 0, mindmap.ErrNoCard
		}
		return id, nil
	}
	mux.HandleFunc("GET /api/mindmap/status", func(w http.ResponseWriter, _ *http.Request) {
		respond(w, http.StatusOK)(s.m.MindMapStatus())
	})
	mux.HandleFunc("POST /api/mindmap/runs", func(w http.ResponseWriter, r *http.Request) {
		var in MindMapRunRequest
		if !decodeBody(w, r, &in) {
			return
		}
		summary, err := s.m.StartMindMapRun(in)
		if err != nil {
			writeFailure(w, err)
			return
		}
		s.m.mindMapChanged()
		writeJSON(w, http.StatusCreated, map[string]string{"thread_id": summary.ID})
	})
	mux.HandleFunc("GET /api/mindmap/graph", s.mindMapRead(func(st *mindmap.Store, _ *http.Request) (any, error) { return st.Graph() }))
	mux.HandleFunc("GET /api/mindmap/concepts/{id}/evidence", s.mindMapRead(func(st *mindmap.Store, r *http.Request) (any, error) { return st.Evidence(r.PathValue("id")) }))
	mux.HandleFunc("GET /api/mindmap/inbox", s.mindMapRead(func(st *mindmap.Store, _ *http.Request) (any, error) { return st.Inbox() }))
	mux.HandleFunc("GET /api/mindmap/runs", s.mindMapRead(func(st *mindmap.Store, _ *http.Request) (any, error) { return st.Runs() }))
	mux.HandleFunc("GET /api/mindmap/activity", s.mindMapRead(func(st *mindmap.Store, _ *http.Request) (any, error) { return st.Activity() }))
	mux.HandleFunc("GET /api/mindmap/ask", s.mindMapRead(func(st *mindmap.Store, r *http.Request) (any, error) { return st.Ask(r.URL.Query().Get("q")) }))
	mux.HandleFunc("GET /api/mindmap/rules", func(w http.ResponseWriter, _ *http.Request) {
		_, concepts, targets, err := s.m.mindMapRules()
		if err != nil {
			writeFailure(w, err)
			return
		}
		rules, err := mindmap.ListRules(concepts, targets)
		respond(w, http.StatusOK)(MindMapRules{Rules: rules, Targets: targets}, err)
	})
	mux.HandleFunc("POST /api/mindmap/inbox/{id}/answer", s.mindMapWrite(func(st *mindmap.Store, r *http.Request, w http.ResponseWriter) (any, error) {
		var in struct {
			Option string `json:"option"`
		}
		id, err := cardID(r)
		if err != nil {
			return nil, err
		}
		if !decodeBody(w, r, &in) {
			return nil, errBodyRejected
		}
		return nil, st.Answer(id, in.Option)
	}))
	mux.HandleFunc("POST /api/mindmap/inbox/{id}/note", s.mindMapWrite(func(st *mindmap.Store, r *http.Request, w http.ResponseWriter) (any, error) {
		var in struct {
			Text string `json:"text"`
		}
		id, err := cardID(r)
		if err != nil {
			return nil, err
		}
		if !decodeBody(w, r, &in) {
			return nil, errBodyRejected
		}
		return nil, st.SaveNote(r.Context(), id, in.Text)
	}))
	mux.HandleFunc("POST /api/mindmap/inbox/accept", s.mindMapWrite(func(st *mindmap.Store, r *http.Request, w http.ResponseWriter) (any, error) {
		var in struct {
			IDs  []string `json:"ids"`
			Undo bool     `json:"undo"`
		}
		if !decodeBody(w, r, &in) {
			return nil, errBodyRejected
		}
		ids := make([]int64, 0, len(in.IDs))
		for _, raw := range in.IDs {
			id, err := strconv.ParseInt(raw, 10, 64)
			if err != nil {
				return nil, mindmap.ErrNoCard
			}
			ids = append(ids, id)
		}
		changed, err := st.Accept(ids, in.Undo)
		return map[string]int64{"changed": changed}, err
	}))
	// The browser confirms with the list of files before it posts here.
	mux.HandleFunc("POST /api/mindmap/rules/write", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Only []string `json:"only"`
		}
		if !decodeBody(w, r, &in) {
			return
		}
		_, concepts, targets, err := s.m.mindMapRules()
		if err != nil {
			writeFailure(w, err)
			return
		}
		written, err := mindmap.WriteRules(concepts, targets, in.Only)
		if err != nil {
			writeFailure(w, newError(http.StatusConflict, "%s", shortError(err)))
			return
		}
		s.m.mindMapChanged()
		writeJSON(w, http.StatusOK, map[string][]string{"written": append([]string{}, written...)})
	})
}

// errBodyRejected marks a request whose body decodeBody already answered.
var errBodyRejected = errors.New("request body rejected")
