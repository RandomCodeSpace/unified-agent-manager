package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/cards"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

func surfaceArgs(msgs ...string) json.RawMessage {
	return json.RawMessage(`{"messages":[` + strings.Join(msgs, ",") + `]}`)
}

func surfaceCreate(id, components string) string {
	return `{"version":"1.0","createSurface":{"surfaceId":"` + id + `","catalogId":"urn:uam:catalog:v1","components":[` + components + `]}}`
}

func surfaceDoc(t *testing.T) json.RawMessage {
	t.Helper()
	doc, err := builtinSkills.ReadFile("skills/uam/references/surfaces.md")
	noErr(t, err)
	example := regexp.MustCompile("(?s)```json\n(.*?)```").FindSubmatch(doc)
	if example == nil {
		t.Fatal("surfaces.md has no json example")
	}
	return example[1]
}

// callSurface calls uam_surface in conv's Task with args.
func callSurface(t *testing.T, conv *agenttest.Conversation, callID, args string) agentapi.HostToolResult {
	t.Helper()
	res, err := conv.CallTool(context.Background(), agentapi.HostToolCall{Name: cards.ToolName, CallID: callID, Arguments: json.RawMessage(args)})
	noErr(t, err)
	return res
}

// A Thread's surfaces are kept in its surfaces file: a new manager reads
// them, a deleted surface still answers for its calls, and deleting the
// Thread removes the file.
func TestSurfacesPersistPerThread(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	root := `{"id":"root","component":"Text","text":{"@path":"/t"}}`
	steps := []struct{ call, args string }{
		{"c1", string(surfaceArgs(surfaceCreate("a", root)))},
		{"c2", string(surfaceArgs(`{"version":"1.0","updateDataModel":{"surfaceId":"a","path":"/t","value":"hi"}}`))},
		{"c3", string(surfaceArgs(surfaceCreate("b", root), `{"version":"1.0","deleteSurface":{"surfaceId":"b"}}`))},
		{"c4", string(surfaceArgs(`{"version":"1.0","deleteSurface":{"surfaceId":"a"}}`))},
		{"c5", string(surfaceArgs(surfaceCreate("a2", root)))},
	}
	for _, s := range steps {
		if res := callSurface(t, conv, s.call, s.args); res.Failed {
			t.Fatalf("%s: %s", s.call, res.Text)
		}
	}
	path := filepath.Join(m.taskUploadDir(sum.ID), cards.File)
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("surfaces file: %v", err)
	}
	noErr(t, m.Shutdown(context.Background()))
	prov2 := agenttest.NewProvider("fake", allCaps)
	prov2.AddConversation(sum.ConversationID, nil)
	m = startManager(t, st, prov2)
	for call, want := range map[string]string{
		"c1": `"surface_id":"a","call_id":"c1","catalog_id":"urn:uam:catalog:v1","version":3,"deleted":true,"components":[],"data_model":{}`,
		"c3": `"surface_id":"b","call_id":"c3","catalog_id":"urn:uam:catalog:v1","version":2,"deleted":true`,
		"c5": `"surface_id":"a2","call_id":"c5","catalog_id":"urn:uam:catalog:v1","version":1,"deleted":false,"components":[{"component":"Text","id":"root"`,
	} {
		s, err := m.features.cards.Surface(sum.ID, call)
		b, _ := json.Marshal(s)
		if err != nil || !strings.Contains(string(b), want) {
			t.Errorf("%s = %s, %v", call, b, err)
		}
	}
	for _, call := range []string{"c2", "c4", "nope", ""} {
		if _, err := m.features.cards.Surface(sum.ID, call); statusOf(err) != http.StatusNotFound {
			t.Errorf("%s: %v, want 404", call, err)
		}
	}
	if _, err := m.Archive(sum.ID); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.Delete(sum.ID))
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("surfaces file after delete: %v", err)
	}
}

// The compact transcript marks the call that created a surface, from its
// own result, so the mark outlives the surface and a restart.
func TestCompactToolMarksCreatedSurface(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		tool agentapi.ToolCall
		want string
	}{
		"created": {agentapi.ToolCall{Name: cards.ToolName, Status: agentapi.ToolCompleted, Output: "created surface build-board\nupdated data model of build-board at \"/a\""}, "build-board"},
		"update":  {agentapi.ToolCall{Name: cards.ToolName, Status: agentapi.ToolCompleted, Output: "updated data model of build-board at \"\""}, ""},
		"failed":  {agentapi.ToolCall{Name: cards.ToolName, Status: agentapi.ToolFailed, Output: "created surface x"}, ""},
		"other":   {agentapi.ToolCall{Name: "bash", Status: agentapi.ToolCompleted, Output: "created surface x"}, ""},
		"bad id":  {agentapi.ToolCall{Name: cards.ToolName, Status: agentapi.ToolCompleted, Output: "created surface a b"}, ""},
	} {
		tool := tc.tool
		it := projectItem(agentapi.Item{ID: "i", Kind: agentapi.ItemTool, Tool: &tool})
		b, _ := json.Marshal(it)
		if it.Tool.SurfaceID != tc.want || tc.want == "" && strings.Contains(string(b), "surface_id") {
			t.Errorf("%s: surface_id %q in %s", name, it.Tool.SurfaceID, b)
		}
	}
}

// Over HTTP: the surface reads by its call, and a Button press queues the
// one-line action prompt; presses that do not match the card are refused,
// and a Thread never reaches another Thread's surfaces.
func TestSurfaceActionOverHTTP(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, conv := busySession(t, ts.m, ts.prov)
	other, _ := createSession(t, ts.m, ts.prov)
	if res := callSurface(t, conv, "c1", string(surfaceDoc(t))); res.Failed {
		t.Fatal(res.Text)
	}
	w := ts.do(http.MethodGet, "/api/sessions/"+sum.ID+"/surface?call=c1", "", withCookie(ts))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"surface_id":"ci","call_id":"c1"`) {
		t.Fatalf("GET surface = %d %s", w.Code, w.Body.String())
	}
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/sessions/"+other.ID+"/surface?call=c1", "", withCookie(ts))
	var drawn cards.Surface
	if err := json.Unmarshal(w.Body.Bytes(), &drawn); err != nil || drawn.Version < 1 {
		t.Fatalf("surface version: %v %d", err, drawn.Version)
	}
	// post sends body with the version the page shows, unless body has one.
	post := func(id, body string) *httptest.ResponseRecorder {
		if !strings.Contains(body, `"version"`) {
			body = fmt.Sprintf(`{"version":%d,%s`, drawn.Version, body[1:])
		}
		return ts.do(http.MethodPost, "/api/sessions/"+id+"/surface/action", body, withCookie(ts))
	}
	press := `{"surface_id":"ci","name":"retry","source_component_id":"retry","context":{"job":"test"},"base_path":"/jobs/1","request_id":"0f8fd0b2-6a8e-4f53-9d3c-3b1c1f1e2a10"}`
	for name, tc := range map[string]struct {
		id, body string
		code     int
	}{
		"other thread":  {other.ID, press, http.StatusNotFound},
		"no surface":    {sum.ID, `{"surface_id":"x","name":"retry","source_component_id":"retry"}`, http.StatusNotFound},
		"not a button":  {sum.ID, `{"surface_id":"ci","name":"retry","source_component_id":"rl"}`, http.StatusBadRequest},
		"wrong name":    {sum.ID, `{"surface_id":"ci","name":"other","source_component_id":"retry"}`, http.StatusBadRequest},
		"undeclared":    {sum.ID, `{"surface_id":"ci","name":"retry","source_component_id":"retry","context":{"cmd":"rm"}}`, http.StatusBadRequest},
		"array context": {sum.ID, `{"surface_id":"ci","name":"retry","source_component_id":"retry","context":[1]}`, http.StatusBadRequest},
		"bad id":        {sum.ID, `{"surface_id":"../x","name":"retry","source_component_id":"retry"}`, http.StatusBadRequest},
		"big context":   {sum.ID, `{"surface_id":"ci","name":"retry","source_component_id":"retry","context":{"job":"` + strings.Repeat("x", 4<<10) + `"}}`, http.StatusRequestEntityTooLarge},
		"request id":    {sum.ID, `{"surface_id":"ci","name":"retry","source_component_id":"retry","request_id":"press-1"}`, http.StatusBadRequest},
		"base path":     {sum.ID, `{"surface_id":"ci","name":"retry","source_component_id":"retry","base_path":"jobs/1"}`, http.StatusBadRequest},
		"no version":    {sum.ID, `{"version":0,"surface_id":"ci","name":"retry","source_component_id":"retry"}`, http.StatusBadRequest},
		"text version":  {sum.ID, `{"version":"1","surface_id":"ci","name":"retry","source_component_id":"retry"}`, http.StatusBadRequest},
		"newer version": {sum.ID, `{"version":99,"surface_id":"ci","name":"retry","source_component_id":"retry"}`, http.StatusConflict},
	} {
		if w := post(tc.id, tc.body); w.Code != tc.code {
			t.Errorf("%s: %d %s, want %d", name, w.Code, w.Body.String(), tc.code)
		}
	}
	// A retried press with the same request ID queues nothing new.
	for range 2 {
		if w := post(sum.ID, press); w.Code != http.StatusAccepted {
			t.Fatalf("press = %d %s", w.Code, w.Body.String())
		}
	}
	queue := detail(t, ts.m, sum.ID).Queue
	line := regexp.MustCompile(`^\[uam_surface action\] \{"version":"1\.0","action":\{"name":"retry","surfaceId":"ci","sourceComponentId":"retry","timestamp":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ","context":\{"job":"test"\},"label":"Retry","title":"CI on main"\}\}$`)
	if len(queue) != 1 || !line.MatchString(queue[0].Text) {
		t.Fatalf("queued = %+v", queue)
	}
	// The agent changes the card between render and press: the press is
	// refused and queues nothing; one on the new version names the new text.
	if res := callSurface(t, conv, "c3", string(surfaceArgs(`{"version":"1.0","updateDataModel":{"surfaceId":"ci","path":"/x","value":1}}`,
		`{"version":"1.0","updateComponents":{"surfaceId":"ci","components":[{"id":"rl","component":"Text","text":"Approve deployment"}]}}`))); res.Failed {
		t.Fatal(res.Text)
	}
	stale := strings.Replace(press, "0f8fd0b2", "2f8fd0b2", 1)
	if w := post(sum.ID, stale); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"error":"the card changed; review it and press again"`) {
		t.Fatalf("stale press = %d %s", w.Code, w.Body.String())
	}
	if queue := detail(t, ts.m, sum.ID).Queue; len(queue) != 1 {
		t.Fatalf("a stale press queued: %+v", queue)
	}
	// The page retries its first press under the same request ID: that
	// press's outcome, not a conflict, and nothing new queued.
	if w := post(sum.ID, press); w.Code != http.StatusAccepted {
		t.Fatalf("retried press = %d %s", w.Code, w.Body.String())
	}
	if queue := detail(t, ts.m, sum.ID).Queue; len(queue) != 1 {
		t.Fatalf("a retried press queued again: %+v", queue)
	}
	drawn.Version += 2
	if w := post(sum.ID, stale); w.Code != http.StatusAccepted {
		t.Fatalf("current press = %d %s", w.Code, w.Body.String())
	}
	if queue := detail(t, ts.m, sum.ID).Queue; len(queue) != 2 || !strings.Contains(queue[1].Text, `"label":"Approve deployment"`) {
		t.Fatalf("queued = %+v", queue)
	}
	if res := callSurface(t, conv, "c2", string(surfaceArgs(`{"version":"1.0","deleteSurface":{"surfaceId":"ci"}}`))); res.Failed {
		t.Fatal(res.Text)
	}
	if w := post(sum.ID, strings.Replace(press, "0f8fd0b2", "1f8fd0b2", 1)); w.Code != http.StatusNotFound {
		t.Fatalf("press on a deleted card = %d", w.Code)
	}
	if w := ts.do(http.MethodGet, "/api/sessions/"+sum.ID+"/surface?call=c1", "", withCookie(ts)); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"deleted":true`) {
		t.Fatalf("GET deleted surface = %d %s", w.Code, w.Body.String())
	}
}

// The raw file route serves surface audio and video by extension, with
// Range, from the working folder only; images are still sniffed.
func TestSurfaceMediaServed(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	for name, body := range map[string]string{"clip.mp4": "0123456789", "fake.png": "not a png"} {
		noErr(t, os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600))
	}
	outside := filepath.Join(t.TempDir(), "secret.mp4")
	noErr(t, os.WriteFile(outside, []byte("secret"), 0o600))
	noErr(t, os.Symlink(outside, filepath.Join(dir, "link.mp4")))
	f, err := openImage(dir, "clip.mp4")
	if err != nil || f.MIME != "video/mp4" {
		t.Fatalf("clip.mp4: %v", err)
	}
	defer func() { _ = f.File.Close() }()
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.Header.Set("Range", "bytes=2-4")
	w := httptest.NewRecorder()
	http.ServeContent(w, r, "", f.Info.ModTime(), f.File)
	if w.Code != http.StatusPartialContent || w.Body.String() != "234" {
		t.Errorf("range: %d %q", w.Code, w.Body.String())
	}
	for _, p := range []string{"../clip.mp4", "fake.png", "clip.mov", "link.mp4", outside} {
		if _, err := openImage(dir, p); err == nil {
			t.Errorf("%s was served", p)
		}
	}
}

// A Thread deleted while a feature wrote to its folder leaves no folder and
// gets no event.
func TestThreadWrittenAfterDelete(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	c := core{m}
	noErr(t, c.ThreadWritten(sum.ID))
	if _, err := m.Archive(sum.ID); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.Delete(sum.ID))
	dir := c.ThreadDir(sum.ID)
	noErr(t, os.MkdirAll(dir, 0o700))
	var seq uint64
	if err := c.ThreadWritten(sum.ID, feature.Frame{Event: "surface", Seq: &seq, Data: &seq}); statusOf(err) != http.StatusNotFound || seq != 0 {
		t.Fatalf("a deleted Thread's write = %v, event %d", err, seq)
	}
	if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the deleted Thread's folder: %v", err)
	}
	if _, ok := c.Submission(sum.ID, mustUUID(t)); ok {
		t.Fatal("a deleted Thread has a request")
	}
}
