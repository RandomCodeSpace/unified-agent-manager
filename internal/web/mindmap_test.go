package web

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// matchProvider is a fake provider whose decision model says every thought
// states the same idea as the first concept offered, and nothing else.
type matchProvider struct {
	*agenttest.Pager
	mu    sync.Mutex
	asked []agentapi.ChoicesRequest
}

func (p *matchProvider) RunChoices(_ context.Context, req agentapi.ChoicesRequest) (agentapi.ChoicesAnswer, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.asked = append(p.asked, req)
	out := agentapi.ChoicesAnswer{Model: "decider", Probabilities: map[string]map[string]float64{}}
	for _, q := range req.Questions {
		pick := "none"
		if q.Name == "match" {
			pick = "c0"
		}
		probs := map[string]float64{}
		for _, o := range q.Options {
			probs[o.ID] = 0
		}
		probs[pick] = 1
		out.Probabilities[q.Name] = probs
	}
	return out, nil
}

// fakeMask stands in for gitleaks: it masks the word "hunter2".
func fakeMask(_ context.Context, texts []string) ([]string, error) {
	out := make([]string, len(texts))
	for i, text := range texts {
		out[i] = strings.ReplaceAll(text, "hunter2", "[secret:test]")
	}
	return out, nil
}

func callMindMap(t *testing.T, m *Manager, thread, args string, v any) agentapi.HostToolResult {
	t.Helper()
	res := m.mindMapCall(context.Background(), thread, agentapi.HostToolCall{Name: mindMapToolName, TaskID: thread, Arguments: json.RawMessage(args)})
	if v != nil && !res.Failed {
		noErr(t, json.Unmarshal([]byte(res.Text), v))
	}
	return res
}

// A run reads what the owner typed, hands it to its Thread in batch files,
// applies what the Thread wrote and matches it on the decision model: only
// typed messages of the owner's own Threads are read, a secret never reaches
// a batch, the tool exists only in the Mind map Project, and the match is
// logged without counting against the day's limit.
func TestMindMapRun(t *testing.T) {
	mindMapMask, mindMapMaskAvailable = fakeMask, func() error { return nil }
	caps := assistCaps
	caps.DecisionModel, caps.DecisionModels = "First", &choicesDecisionModels
	prov := &matchProvider{Pager: agenttest.NewPager("fake", caps)}
	prov.SetModels(selectionModels(), nil)
	m := startManager(t, openTestStore(t), prov)
	m.copilotHome = filepath.Join(t.TempDir(), ".copilot")
	noErr(t, os.MkdirAll(m.copilotHome, 0o700))

	own, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, t.TempDir()), Name: "own"})
	noErr(t, err)
	ownTools := prov.Last().Request().Tools
	db, err := sql.Open("sqlite", filepath.Join(m.copilotHome, sessionStoreFile))
	noErr(t, err)
	_, err = db.Exec(`CREATE TABLE turns (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, turn_index INTEGER NOT NULL,
		user_message TEXT, assistant_response TEXT, timestamp TEXT)`)
	noErr(t, err)
	for i, text := range []string{
		"Keep every change as small as it can be, the password is hunter2",
		"yes",
		"[uam] Message from thread other: please keep every change small",
		"Again: I want the smallest change that works, nothing more",
	} {
		_, err = db.Exec(`INSERT INTO turns (session_id, turn_index, user_message, assistant_response, timestamp) VALUES (?, ?, ?, 'Done.', '2026-01-05T10:00:00.000Z')`,
			own.ConversationID, i, text)
		noErr(t, err)
	}
	_, err = db.Exec(`INSERT INTO turns (session_id, turn_index, user_message, timestamp) VALUES ('not-a-thread', 0, 'A long message from a conversation uam does not hold', '2026-01-05T10:00:00.000Z')`)
	noErr(t, err)
	noErr(t, db.Close())

	if res := callMindMap(t, m, own.ID, `{"op":"next"}`, nil); !res.Failed || !strings.Contains(res.Text, "Mind map project") {
		t.Fatalf("an ordinary Thread ran the mind map: %+v", res)
	}
	run, err := m.StartMindMapRun(MindMapRunRequest{Provider: prov.Name()})
	noErr(t, err)
	if _, err := m.StartMindMapRun(MindMapRunRequest{Provider: prov.Name()}); err == nil {
		t.Fatal("a second run started while the first works")
	}
	// The tools each conversation was opened with: the run Thread's is opened
	// before the Thread is registered.
	runTools := prov.Last().Request().Tools
	m.mu.Lock()
	workdir, mode := m.sessions[run.ID].workdir, m.sessions[run.ID].mode
	m.mu.Unlock()
	has := func(tools []agentapi.HostTool) bool {
		for _, tool := range tools {
			if tool.Name == mindMapToolName {
				return true
			}
		}
		return false
	}
	// The run's folder is inside uam's private folder: only a run Thread
	// uses it without asking, and the database beside it stays private.
	asks := func(thread, path string) bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.neverAutoLocked(m.sessions[thread], &interaction{Interaction: agentapi.Interaction{Files: []string{path}}})
	}
	batchFile, database := filepath.Join(workdir, "runs", "1", "r1-b000.json"), filepath.Join(filepath.Dir(workdir), "mindmap.db")
	if asks(run.ID, batchFile) || !asks(own.ID, batchFile) || !asks(run.ID, database) {
		t.Fatalf("asks: run Thread batch %v, own Thread batch %v, run Thread database %v", asks(run.ID, batchFile), asks(own.ID, batchFile), asks(run.ID, database))
	}
	if has(ownTools) || !has(runTools) || mode != "yolo" {
		t.Fatalf("uam_mindmap: own Thread %v, run Thread %v, mode %s", has(ownTools), has(runTools), mode)
	}

	var raw struct {
		RunID   int64 `json:"run_id"`
		Batches []struct {
			ID         string `json:"id"`
			File       string `json:"file"`
			OutputFile string `json:"output_file"`
		} `json:"batches"`
		Done  bool   `json:"done"`
		Guide string `json:"guide"`
	}
	if res := callMindMap(t, m, run.ID, `{"op":"next"}`, &raw); res.Failed {
		t.Fatalf("next: %s", res.Text)
	}
	if len(raw.Batches) != 1 || raw.Done || raw.Guide == "" {
		t.Fatalf("plan = %+v", raw)
	}
	data, err := os.ReadFile(filepath.Join(workdir, raw.Batches[0].File))
	noErr(t, err)
	var batch struct {
		Prompts []struct {
			ID   string `json:"id"`
			Text string `json:"text"`
		} `json:"prompts"`
	}
	noErr(t, json.Unmarshal(data, &batch))
	if len(batch.Prompts) != 2 || strings.Contains(string(data), "hunter2") || !strings.Contains(string(data), "[secret:test]") || strings.Contains(string(data), "[uam]") {
		t.Fatalf("batch = %s", data)
	}
	type unit struct {
		PromptID  string `json:"prompt_id"`
		Statement string `json:"statement"`
		Kind      string `json:"kind"`
		Quote     string `json:"quote"`
		Theme     string `json:"theme"`
		Scope     string `json:"scope"`
		NewLabel  string `json:"new_label"`
	}
	out := struct {
		BatchID string `json:"batch_id"`
		Units   []unit `json:"units"`
	}{BatchID: raw.Batches[0].ID}
	for _, p := range batch.Prompts {
		out.Units = append(out.Units, unit{PromptID: p.ID, Statement: "I keep every change as small as it can be", Kind: "principle",
			Quote: "smallest change", Theme: "work", Scope: "global", NewLabel: "Smallest change"})
	}
	data, err = json.Marshal(out)
	noErr(t, err)
	noErr(t, os.WriteFile(filepath.Join(workdir, raw.Batches[0].OutputFile), data, 0o600))
	var applied struct {
		Cards      int64    `json:"cards"`
		MatchCalls int64    `json:"match_calls"`
		Failed     []string `json:"failed"`
	}
	if res := callMindMap(t, m, run.ID, applyArgs(raw.RunID), &applied); res.Failed {
		t.Fatalf("apply: %s", res.Text)
	}
	// The first thought is held; the second matches it, which makes one card.
	if applied.Cards != 1 || applied.MatchCalls != 1 || len(applied.Failed) != 0 {
		t.Fatalf("applied = %+v", applied)
	}
	st, err := m.mindMapStore()
	noErr(t, err)
	runs, err := st.Runs()
	noErr(t, err)
	if len(runs) != 1 || runs[0].ThreadID != run.ID || runs[0].MatchModel != "decider" {
		t.Fatalf("runs = %+v", runs)
	}
	prov.mu.Lock()
	asked := prov.asked
	prov.mu.Unlock()
	// No model is set, so the account default answers: "" asks for it.
	if len(asked) != 1 || asked[0].Model != "" || asked[0].Purpose != mindMapPurpose {
		t.Fatalf("asked = %+v", asked)
	}
	log := m.UtilityLog(0, 10)
	if c := log.Calls[0]; c.Purpose != "decision-"+mindMapPurpose || !c.Uncounted || c.TaskID != run.ID || log.Today.Calls != 0 {
		t.Fatalf("log = %+v, today %d", c, log.Today.Calls)
	}
	raw.Batches, raw.Done = nil, false
	for i := 0; i < 3 && !raw.Done; i++ {
		if res := callMindMap(t, m, run.ID, `{"op":"next"}`, &raw); res.Failed {
			t.Fatalf("next: %s", res.Text)
		}
		if !raw.Done {
			if res := callMindMap(t, m, run.ID, applyArgs(raw.RunID), nil); res.Failed {
				t.Fatalf("apply: %s", res.Text)
			}
		}
	}
	status, err := m.MindMapStatus()
	noErr(t, err)
	_, err = m.UpdateSettings(SettingsPatch{MindMapDecisionModel: map[string]string{prov.Name(): "d2"}})
	noErr(t, err)
	m.mu.Lock()
	id, shown, _ := m.mindMapDeciderLocked()
	m.mu.Unlock()
	if id != "d2" || shown != "Second" {
		t.Fatalf("decider = %q, %q", id, shown)
	}
	if !raw.Done || !status.Available || status.Run != nil || status.PendingPrompts != 0 || status.DecisionModel != "First" {
		t.Fatalf("done = %v, status = %+v", raw.Done, status)
	}
}

func applyArgs(run int64) string {
	return `{"op":"apply","run_id":` + strconv.FormatInt(run, 10) + `}`
}

func TestMindMapTyped(t *testing.T) {
	t.Parallel()
	for text, want := range map[string]bool{
		"Prefer the standard library over a new dependency": true,
		"yes please": false,
		"[uam] Message from thread a: hello there, friend": false,
		"[uam_surface action] the owner pressed Approve":   false,
		"uam: this Thread reached the spending limit":      false,
	} {
		if got := mindMapTyped(text); got != want {
			t.Errorf("mindMapTyped(%q) = %v", text, got)
		}
	}
}

// The mind map routes answer from an empty map, need sign-in, and map a
// card that does not exist to 404.
func TestMindMapRoutes(t *testing.T) {
	mindMapMask, mindMapMaskAvailable = fakeMask, func() error { return nil }
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/mindmap/inbox", "")
	for _, path := range []string{"status", "graph", "inbox", "runs", "activity", "rules", "ask?q=small", "concepts/none/evidence"} {
		ts.want(t, http.StatusOK, http.MethodGet, "/api/mindmap/"+path, "", auth)
	}
	ts.want(t, http.StatusNotFound, http.MethodPost, "/api/mindmap/inbox/7/answer", `{"option":"global"}`, auth)
	ts.want(t, http.StatusNotFound, http.MethodPost, "/api/mindmap/inbox/x/note", `{"text":"a note"}`, auth)
	if w := ts.want(t, http.StatusOK, http.MethodPost, "/api/mindmap/inbox/accept", `{"ids":["7"]}`, auth); !strings.Contains(w.Body.String(), `"changed":0`) {
		t.Fatalf("accept = %s", w.Body)
	}
	// No provider of this server has a decision model, so no run starts.
	ts.want(t, http.StatusConflict, http.MethodPost, "/api/mindmap/runs", `{"provider":"fake"}`, auth)
}
