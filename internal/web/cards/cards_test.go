package cards

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// fakeCore is a service whose Threads keep their files below dir and all work
// in workdir. It keeps the frames and prompts it gets.
type fakeCore struct {
	dir, workdir string
	threads      []string
	// gone is the Thread that was deleted while a call wrote its cards.
	gone string
	// refuse is why the service takes no prompt; queued runs once it took one.
	refuse  error
	queued  func()
	frames  []feature.Frame
	prompts []string
	taken   map[string]feature.Submission
}

func (c *fakeCore) Now() time.Time             { return time.Date(2026, 12, 23, 8, 0, 0, 0, time.UTC) }
func (c *fakeCore) ThreadDir(id string) string { return filepath.Join(c.dir, id) }

func (c *fakeCore) Thread(id string) (feature.Thread, error) {
	if !slices.Contains(c.threads, id) {
		return feature.Thread{}, feature.Errorf(http.StatusNotFound, "session not found")
	}
	return feature.Thread{ID: id, Workdir: c.workdir}, nil
}

func (c *fakeCore) StartCall(ctx context.Context, id string) (context.Context, func(), error) {
	_, err := c.Thread(id)
	return ctx, func() {}, err
}

func (c *fakeCore) ThreadWritten(id string, frames ...feature.Frame) error {
	if id == c.gone {
		return feature.Errorf(http.StatusNotFound, "session not found")
	}
	c.frames = append(c.frames, frames...)
	return nil
}

func (c *fakeCore) Submission(_, requestID string) (feature.Submission, bool) {
	sub, ok := c.taken[requestID]
	return sub, ok
}

func (c *fakeCore) QueuePrompt(_, requestID, text string) (feature.Submission, error) {
	if c.refuse != nil {
		return feature.Submission{}, c.refuse
	}
	if c.taken == nil {
		c.taken = map[string]feature.Submission{}
	}
	c.prompts = append(c.prompts, text)
	c.taken[requestID] = feature.Submission{RequestID: requestID, Status: feature.SubmissionQueued}
	if c.queued != nil {
		c.queued()
	}
	return c.taken[requestID], nil
}

// newCards are the cards of a service with the Threads "t1" and "t2".
func newCards(t *testing.T) (*Feature, *fakeCore) {
	t.Helper()
	c := &fakeCore{dir: filepath.Join(t.TempDir(), "uploads"), workdir: t.TempDir(), threads: []string{"t1", "t2"}}
	return New(c), c
}

// callSurface calls uam_surface in the Thread "t1" with args.
func callSurface(t *testing.T, f *Feature, callID, args string) agentapi.HostToolResult {
	t.Helper()
	return f.Call(t.Context(), "t1", agentapi.HostToolCall{TaskID: "t1", Name: ToolName, CallID: callID, Arguments: json.RawMessage(args)})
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

func surfaceArgs(msgs ...string) json.RawMessage {
	return json.RawMessage(`{"messages":[` + strings.Join(msgs, ",") + `]}`)
}

func surfaceCreate(id, components string) string {
	return `{"version":"1.0","createSurface":{"surfaceId":"` + id + `","catalogId":"urn:uam:catalog:v1","components":[` + components + `]}}`
}

// applySurfaceArgs applies a call's raw arguments to t as a uam_surface call does.
func applySurfaceArgs(t *threadSurfaces, callID string, raw json.RawMessage) ([]*Surface, []string, error) {
	msgs, err := surfaceMessages(raw)
	if err != nil {
		return nil, nil, err
	}
	return applySurfaceCall(t, callID, "/w", msgs)
}

// Adapted from a2ui catalogs/basic/v1/examples/00_interactive-button.json.
const surfaceButtonExample = `{"version":"1.0","createSurface":{"surfaceId":"gallery-interactive-button","catalogId":"urn:uam:catalog:v1"}},
{"version":"1.0","updateComponents":{"surfaceId":"gallery-interactive-button","components":[
 {"id":"root","component":"Column","children":["title","action_button"],"justify":"center","align":"center"},
 {"id":"title","component":"Text","text":"Click the button below","variant":"title"},
 {"id":"action_button","component":"Button","child":"button_label","variant":"primary","action":{"event":{"name":"button_clicked","context":{}}}},
 {"id":"button_label","component":"Text","text":"Click Me"}]}}`

// Adapted from 07_task-card.json, without sendDataModel.
const surfaceTaskExample = `{"version":"1.0","createSurface":{"surfaceId":"gallery-task-card","catalogId":"urn:uam:catalog:v1"}},
{"version":"1.0","updateComponents":{"surfaceId":"gallery-task-card","components":[
 {"id":"root","component":"Card","child":"main_row"},
 {"id":"main_row","component":"Row","children":["status_checkbox","content","priority"],"align":"start"},
 {"id":"status_checkbox","component":"CheckBox","label":"","value":{"@path":"/completed"}},
 {"id":"content","component":"Column","children":["title","description","meta_row"],"weight":1},
 {"id":"title","component":"Text","text":{"@path":"/title"},"variant":"title"},
 {"id":"description","component":"Text","text":{"@path":"/description"},"variant":"body"},
 {"id":"meta_row","component":"Row","children":["due_date","project"],"align":"center"},
 {"id":"due_date","component":"Text","text":{"@path":"/dueDate"},"variant":"caption","weight":0.5},
 {"id":"project","component":"Text","text":{"@path":"/project"},"variant":"caption","weight":12},
 {"id":"priority","component":"Status","label":"Priority","tone":{"@path":"/tone"}}]}},
{"version":"1.0","updateDataModel":{"surfaceId":"gallery-task-card","value":{"completed":false,"title":"Review pull request","description":"Review the auth changes.","dueDate":"2025-12-15","project":"Backend","tone":"warn"}}}`

// A Modal's trigger Button needs no action: pressing it opens the dialog.
const surfaceModalExample = `{"version":"1.0","createSurface":{"surfaceId":"m","catalogId":"urn:uam:catalog:v1","components":[
 {"id":"root","component":"Modal","trigger":"open","content":"body"},
 {"id":"open","component":"Button","child":"ol","variant":"borderless"},
 {"id":"ol","component":"Text","text":"Details"},
 {"id":"body","component":"Text","text":"Long notes"}]}}`

func surfaceDoc(t *testing.T) json.RawMessage {
	t.Helper()
	doc, err := os.ReadFile("../skills/uam/references/surfaces.md")
	noErr(t, err)
	example := regexp.MustCompile("(?s)```json\n(.*?)```").FindSubmatch(doc)
	if example == nil {
		t.Fatal("surfaces.md has no json example")
	}
	return example[1]
}

func TestSurfaceAccepts(t *testing.T) {
	t.Parallel()
	for name, args := range map[string]json.RawMessage{
		"button":  surfaceArgs(surfaceButtonExample),
		"task":    surfaceArgs(surfaceTaskExample),
		"modal":   surfaceArgs(surfaceModalExample),
		"doc":     surfaceDoc(t),
		"release": releaseCard(t),
		// A media path may also be absolute under the working folder.
		"absolute": surfaceArgs(surfaceCreate("s", `{"id":"root","component":"Column","children":["v","t"]},
 {"id":"v","component":"Video","url":"/w/out/clip.webm","posterUrl":"out/./clip.PNG"},
 {"id":"t","component":"DateTimeInput","value":"2026-11-13T14:30:05Z","enableDate":true,"enableTime":true,"min":"2026-11-13T09:00"}`)),
	} {
		state := &threadSurfaces{}
		changed, lines, err := applySurfaceArgs(state, "call-1", args)
		if err != nil || len(changed) != 1 || len(lines) == 0 {
			t.Fatalf("%s: refused: %v", name, err)
		}
		s := state.Surfaces[0]
		if s.CallID != "call-1" || s.Version != len(lines) || lines[0] != "created surface "+s.SurfaceID {
			t.Errorf("%s: call %q version %d lines %q", name, s.CallID, s.Version, lines)
		}
	}

	// The doc's follow-up update, then an append and a delete.
	state := &threadSurfaces{}
	if _, _, err := applySurfaceArgs(state, "c1", surfaceDoc(t)); err != nil {
		t.Fatal(err)
	}
	_, lines, err := applySurfaceArgs(state, "c2", surfaceArgs(
		`{"version":"1.0","updateDataModel":{"surfaceId":"ci","path":"/jobs/0/tone","value":"ok"}}`,
		`{"version":"1.0","updateDataModel":{"surfaceId":"ci","path":"/jobs/-","value":{"name":"e2e","tone":"neutral"}}}`,
		`{"version":"1.0","updateDataModel":{"surfaceId":"ci","path":"/jobs/1","value":null}}`))
	if err != nil || strings.HasPrefix(lines[0], surfaceCreatedLine) {
		t.Fatalf("update: %q, %v", lines, err)
	}
	b, _ := json.Marshal(state.byID("ci"))
	if want := `"data_model":{"jobs":[{"id":"lint","name":"lint","pct":40,"tone":"ok"},{"name":"e2e","tone":"neutral"}]}`; !strings.Contains(string(b), want) || !strings.Contains(string(b), `"call_id":"c1","catalog_id":"urn:uam:catalog:v1","version":4`) {
		t.Errorf("surface JSON = %s", b)
	}
}

func TestSurfaceRefuses(t *testing.T) {
	t.Parallel()
	create := func(components string) string { return surfaceCreate("s", components) }
	root := `{"id":"root","component":"Text","text":"hi"}`
	for name, tc := range map[string]struct {
		args json.RawMessage
		want string
	}{
		"version":       {surfaceArgs(`{"version":"0.9","deleteSurface":{"surfaceId":"s"}}`), `"version" must be "1.0"`},
		"two kinds":     {surfaceArgs(`{"version":"1.0","deleteSurface":{"surfaceId":"s"},"updateDataModel":{"surfaceId":"s","value":1}}`), "exactly one of"},
		"unsupported":   {surfaceArgs(`{"version":"1.0","callRendererFunction":{}}`), "unknown field"},
		"catalog":       {surfaceArgs(`{"version":"1.0","createSurface":{"surfaceId":"s","catalogId":"x"}}`), `"catalogId" must be`},
		"two creates":   {surfaceArgs(create(root), surfaceCreate("t", root)), `this call already created surface "s"`},
		"data model":    {surfaceArgs(`{"version":"1.0","createSurface":{"surfaceId":"s","catalogId":"urn:uam:catalog:v1","components":[` + root + `],"dataModel":[1]}}`), `"dataModel" must be an object`},
		"no root":       {surfaceArgs(create(`{"id":"a","component":"Text","text":"hi"}`)), `no component with id "root"`},
		"unknown":       {surfaceArgs(create(`{"id":"root","component":"Map","url":"x"}`)), `component "root": "Map" is not in the catalog`},
		"prop":          {surfaceArgs(create(`{"id":"root","component":"Text","text":"a","color":"red"}`)), `component "root" (Text) "color" is not a property`},
		"enum":          {surfaceArgs(create(`{"id":"root","component":"Text","text":"a","variant":"h1"}`)), `"variant" must be one of title, body, caption`},
		"weight zero":   {surfaceArgs(create(`{"id":"root","component":"Text","text":"a","weight":0}`)), `(Text) "weight" must be a number above 0 and at most 12`},
		"weight big":    {surfaceArgs(create(`{"id":"root","component":"Text","text":"a","weight":13}`)), `"weight" must be a number`},
		"weight text":   {surfaceArgs(create(`{"id":"root","component":"Text","text":"a","weight":"1"}`)), `"weight" must be a number`},
		"required":      {surfaceArgs(create(`{"id":"root","component":"Card"}`)), `component "root" (Card) "child" is required`},
		"no action":     {surfaceArgs(create(`{"id":"root","component":"Button","child":"l"},{"id":"l","component":"Text","text":"Go"}`)), `component "root" (Button) "action" is required unless the Button is a Modal's trigger`},
		"modal content": {surfaceArgs(create(`{"id":"root","component":"Modal","trigger":"t","content":"b"},{"id":"t","component":"Text","text":"x"},{"id":"b","component":"Button","child":"t"}`)), `component "b" (Button) "action" is required`},
		"dangling":      {surfaceArgs(create(`{"id":"root","component":"Card","child":"x"}`)), `component "root" refers to "x"`},
		"duplicate":     {surfaceArgs(create(root + `,` + root)), `component id "root" appears twice`},
		"cycle":         {surfaceArgs(create(`{"id":"root","component":"Card","child":"a"},{"id":"a","component":"Column","children":["root"]}`)), "contains itself"},
		"pointer":       {surfaceArgs(create(`{"id":"root","component":"Text","text":{"@path":"/a~2"}}`)), "valid JSON Pointer"},
		"call":          {surfaceArgs(create(`{"id":"root","component":"Text","text":{"@call":"now"}}`)), "@call is not supported"},
		"format call":   {surfaceArgs(create(`{"id":"root","component":"Text","text":{"@call":"formatString","args":{"value":"x"}}}`)), "@call is not supported"},
		"deep literal":  {surfaceArgs(create(`{"id":"root","component":"Button","child":"l","action":{"event":{"name":"go","context":{"x":` + strings.Repeat("[", 40) + strings.Repeat("]", 40) + `}}}},{"id":"l","component":"Text","text":"Go"}`)), `component "root" nests more than 32 levels deep`},
		"function":      {surfaceArgs(create(`{"id":"root","component":"Button","child":"root","action":{"functionCall":{"call":"x"}}}`)), "functionCall is not supported"},
		"missing":       {surfaceArgs(`{"version":"1.0","updateDataModel":{"surfaceId":"nope","value":{}}}`), `there is no surface "nope"`},
		"path":          {surfaceArgs(create(root), `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"a/b","value":1}}`), "is not a JSON Pointer"},
		"index sign":    {surfaceArgs(create(root), `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l","value":[1]}}`, `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l/+0","value":2}}`), `"+0" is not an index of the list at that path, which has 1 items`},
		"index zero":    {surfaceArgs(create(root), `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l","value":[1]}}`, `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l/00","value":2}}`), `"00" is not an index`},
		"index range":   {surfaceArgs(create(root), `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l","value":[1]}}`, `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l/2","value":2}}`), `"2" is not an index`},
		"through":       {surfaceArgs(create(root), `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/n","value":1}}`, `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/n/x","value":2}}`), "goes through a float64"},
		"whole model":   {surfaceArgs(create(root), `{"version":"1.0","updateDataModel":{"surfaceId":"s","value":[1]}}`), `"value" must be an object (the whole model)`},
		"media https":   {surfaceArgs(create(`{"id":"root","component":"Image","url":"https://example.com/a.png"}`)), `(Image) "url" must be the literal path of a file in the thread's working folder; save the file`},
		"media http":    {surfaceArgs(create(`{"id":"root","component":"Video","url":"http://example.com/a.mp4"}`)), `(Video) "url" must be the literal path`},
		"media data":    {surfaceArgs(create(`{"id":"root","component":"Image","url":"data:image/png;base64,AAAA"}`)), `(Image) "url" must be the literal path`},
		"media file":    {surfaceArgs(create(`{"id":"root","component":"AudioPlayer","url":"file:///w/a.mp3"}`)), `(AudioPlayer) "url" must be the literal path`},
		"media host":    {surfaceArgs(create(`{"id":"root","component":"Image","url":"//example.com/a.png"}`)), `(Image) "url" must be the literal path`},
		"media escape":  {surfaceArgs(create(`{"id":"root","component":"Image","url":"shots/../../a.png"}`)), `(Image) "url" must be the literal path`},
		"media encoded": {surfaceArgs(create(`{"id":"root","component":"Image","url":"%2e%2e/a.png"}`)), `(Image) "url" must be the literal path`},
		"media windows": {surfaceArgs(create(`{"id":"root","component":"Image","url":"shots\\..\\..\\a.png"}`)), `(Image) "url" must be the literal path`},
		"media drive":   {surfaceArgs(create(`{"id":"root","component":"Image","url":"C:/w/a.png"}`)), `(Image) "url" must be the literal path`},
		"media outside": {surfaceArgs(create(`{"id":"root","component":"Video","url":"/w2/a.mp4"}`)), `(Video) "url" must be the literal path`},
		"media bound":   {surfaceArgs(create(`{"id":"root","component":"AudioPlayer","url":{"@path":"/u"}}`)), `(AudioPlayer) "url" must be the literal path`},
		"media poster":  {surfaceArgs(create(`{"id":"root","component":"Video","url":"a.mp4","posterUrl":"https://x/p.png"}`)), `(Video) "posterUrl" must be the literal path`},
		"media type":    {surfaceArgs(create(`{"id":"root","component":"Video","url":"clip.mov"}`)), `(Video) "url" must name a .mp4, .webm file`},
		"audio type":    {surfaceArgs(create(`{"id":"root","component":"AudioPlayer","url":"a.png"}`)), `must name a .mp3, .ogg, .wav, .m4a file`},
		"icon name":     {surfaceArgs(create(`{"id":"root","component":"Icon","name":"rocket"}`)), `(Icon) "name": "rocket" is not one of accountCircle`},
		"svg chars":     {surfaceArgs(create(`{"id":"root","component":"Icon","name":{"svgPath":"M0 0\"/><script>"}}`)), `{"svgPath": ...} must be a literal SVG path`},
		"svg long":      {surfaceArgs(create(`{"id":"root","component":"Icon","name":{"svgPath":"` + strings.Repeat("M1 1", 600) + `"}}`)), `at most 2048 characters`},
		"svg bound":     {surfaceArgs(create(`{"id":"root","component":"Icon","name":{"svgPath":{"@path":"/p"}}}`)), `must be a literal SVG path`},
		"date shape":    {surfaceArgs(create(`{"id":"root","component":"DateTimeInput","value":"2026-13-01","enableDate":true}`)), `"value" "2026-13-01" is not ISO 8601 a date such as 2026-11-13`},
		"time shape":    {surfaceArgs(create(`{"id":"root","component":"DateTimeInput","value":"","enableTime":true,"max":"2026-11-13"}`)), `"max" "2026-11-13" is not ISO 8601 a time`},
		"stamp shape":   {surfaceArgs(create(`{"id":"root","component":"DateTimeInput","value":"2026-11-13","enableDate":true,"enableTime":true}`)), `is not ISO 8601 a date and time`},
		"no shape":      {surfaceArgs(create(`{"id":"root","component":"DateTimeInput","value":""}`)), `"enableDate" and "enableTime" are both off`},
		"modal cycle":   {surfaceArgs(create(`{"id":"root","component":"Modal","trigger":"b","content":"root"},{"id":"b","component":"Text","text":"x"}`)), "contains itself"},
		"modal dangle":  {surfaceArgs(create(`{"id":"root","component":"Modal","trigger":"b","content":"x"},{"id":"b","component":"Text","text":"x"}`)), `component "root" refers to "x"`},
		"too big":       {json.RawMessage(`{"messages":["` + strings.Repeat("x", maxSurfaceCall) + `"]}`), "the limit is 32 KiB"},
		"deep pointer":  {surfaceArgs(create(root), `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"`+strings.Repeat("/", 10001)+`","value":1}}`), "at most 32 levels deep"},
		"deep binding":  {surfaceArgs(create(`{"id":"root","component":"Text","text":{"@path":"` + strings.Repeat("/a", 33) + `"}}`)), "of at most 32 levels"},
		"deep model":    {surfaceArgs(create(root), `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/a","value":`+strings.Repeat("[", 32)+strings.Repeat("]", 32)+`}}`), "nests more than 32 levels"},
		"overflow":      {surfaceArgs(create(root), `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/n","value":1e400}}`), `"value": json: cannot unmarshal number 1e400`},
		"overflow data": {surfaceArgs(`{"version":"1.0","createSurface":{"surfaceId":"s","catalogId":"urn:uam:catalog:v1","components":[` + root + `],"dataModel":{"n":-1e400}}}`), `"dataModel" must be an object of finite numbers`},
		"overflow prop": {surfaceArgs(create(`{"id":"root","component":"Text","text":"a","weight":1e400}`)), "cannot unmarshal number 1e400"},
		"dash delete":   {surfaceArgs(create(root), `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l","value":[1]}}`, `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l/-","value":null}}`), `"-" only appends a value to a list`},
		"dash through":  {surfaceArgs(create(root), `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l","value":[1]}}`, `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l/-/x","value":2}}`), `"-" only appends a value to a list`},
		"root list":     {surfaceArgs(create(root), `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/","value":[1]}}`), `without a path, or at "/", "value" must be an object`},
		// 13 levels of a component referring twice to the next show 2^14-1.
		"shared": {surfaceArgs(create(sharedChain(13))), `would show at least 2001 components`},
		// 50 items, each a row of 50: 2,551 components.
		"template": {surfaceArgs(`{"version":"1.0","createSurface":{"surfaceId":"s","catalogId":"urn:uam:catalog:v1","components":[
 {"id":"root","component":"Column","children":{"componentId":"row","path":"/rows"}},
 {"id":"row","component":"Row","children":{"componentId":"cell","path":"/cells"}},
 {"id":"cell","component":"Text","text":"x"}],
 "dataModel":{"rows":[` + strings.Repeat("{},", 49) + `{}],"cells":[` + strings.Repeat("1,", 49) + `1]}}}`), `would show at least 2001 components`},
	} {
		state := &threadSurfaces{}
		if _, _, err := applySurfaceArgs(state, "c", tc.args); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want %q", name, err, tc.want)
		}
	}

	// The data model and component limits hold across calls.
	big := func(k string) string {
		return `{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/` + k + `","value":"` + strings.Repeat("x", 15000) + `"}}`
	}
	text := func(k string) string {
		return `{"version":"1.0","updateComponents":{"surfaceId":"s","components":[{"id":"` + k + `","component":"Text","text":"` + strings.Repeat("x", 15000) + `"}]}}`
	}
	for _, step := range []struct {
		next func(string) string
		want string
	}{{big, "data model is"}, {text, "its components are"}} {
		state := &threadSurfaces{}
		_, _, err := applySurfaceArgs(state, "c", surfaceArgs(create(root)))
		for _, k := range []string{"a", "b", "c", "d", "e"} {
			if err != nil {
				break
			}
			_, _, err = applySurfaceArgs(state, "c", surfaceArgs(step.next(k)))
		}
		if err == nil || !strings.Contains(err.Error(), step.want) {
			t.Errorf("limit %q: err = %v", step.want, err)
		}
	}

	// A deleted id is never reused, and the surface limit counts deleted
	// surfaces too.
	state := &threadSurfaces{}
	for i := range maxSurfaces - 1 {
		state.Surfaces = append(state.Surfaces, &Surface{SurfaceID: string(rune('a' + i)), Deleted: i == 0})
	}
	if _, _, err := applySurfaceArgs(state, "c", surfaceArgs(surfaceCreate("a", root))); err == nil || !strings.Contains(err.Error(), "choose a new id") {
		t.Errorf("reusing a deleted id: err = %v", err)
	}
	if _, _, err := applySurfaceArgs(state, "c", surfaceArgs(create(root))); err != nil {
		t.Fatalf("eighth surface: %v", err)
	}
	if _, _, err := applySurfaceArgs(state, "c2", surfaceArgs(surfaceCreate("z", root))); err == nil || !strings.Contains(err.Error(), "card limit is reached") {
		t.Errorf("ninth surface: err = %v", err)
	}
}

// JSON Pointer tokens decode ~1 then ~0, allow empty keys, and a deletion
// of what is not there changes nothing.
func TestSurfaceSetPointer(t *testing.T) {
	t.Parallel()
	doc := map[string]any{"l": []any{"a", "b"}}
	steps := []struct {
		path  string
		value any
	}{
		{"/x~1y", 1.0}, {"/x~0y", 2.0}, {"/~01", 3.0}, {"/e//k", 5.0},
		{"/l/-", "c"}, {"/l/0", nil}, {"/l/2", "d"}, {"/gone/deep", nil}, {"/l/3/x", nil},
	}
	var got any = doc
	for _, s := range steps {
		var err error
		if got, err = setPointer(got, s.path, s.value); err != nil {
			t.Fatalf("%s: %v", s.path, err)
		}
	}
	b, _ := json.Marshal(got)
	if want := `{"e":{"":{"k":5}},"l":["b","c","d"],"x/y":1,"x~y":2,"~1":3}`; string(b) != want {
		t.Errorf("doc = %s, want %s", b, want)
	}
	// "/" is the whole model (A2UI v1.0), as no path is.
	if got, err := setPointer(doc, "/", map[string]any{"a": 1.0}); err != nil || len(got.(map[string]any)) != 1 {
		t.Errorf(`"/" = %v, %v`, got, err)
	}
}

// sharedChain is a root and n levels of components, each referring to
// the next twice.
func sharedChain(n int) string {
	parts := []string{`{"id":"root","component":"Row","children":["c1","c1"]}`}
	for i := 1; i < n; i++ {
		parts = append(parts, fmt.Sprintf(`{"id":"c%d","component":"Row","children":["c%d","c%d"]}`, i, i+1, i+1))
	}
	return strings.Join(append(parts, fmt.Sprintf(`{"id":"c%d","component":"Text","text":"x"}`, n)), ",")
}

// The rendered count stops past the limit, however far a shared chain
// would go, and counts a template's items where the list is now.
func TestSurfaceRenderedCount(t *testing.T) {
	t.Parallel()
	state := &threadSurfaces{}
	if _, _, err := applySurfaceArgs(state, "c", surfaceArgs(surfaceCreate("s", sharedChain(9)))); err != nil {
		t.Fatalf("1,023 shown: %v", err)
	}
	parts := map[string]map[string]any{}
	var comps []map[string]any
	noErr(t, json.Unmarshal([]byte("["+sharedChain(60)+"]"), &comps))
	for _, c := range comps {
		parts[c["id"].(string)] = c
	}
	if n := renderedCount(parts, nil); n != maxSurfaceRender+1 {
		t.Errorf("chain of 60 counted %d", n)
	}
	// A template under the root's base reads its list relative to the item.
	parts = map[string]map[string]any{
		"root": {"id": "root", "component": "Column", "children": map[string]any{"componentId": "g", "path": "/groups"}},
		"g":    {"id": "g", "component": "Column", "children": map[string]any{"componentId": "t", "path": "items"}},
		"t":    {"id": "t", "component": "Text", "text": map[string]any{"@path": "name"}},
	}
	data := map[string]any{"groups": map[string]any{"a/b": map[string]any{"items": []any{1.0, 2.0}}, "c": map[string]any{"items": []any{1.0}}}}
	if n := renderedCount(parts, data); n != 6 {
		t.Errorf("groups counted %d, want 6", n)
	}
}

// A chain of 200 templates over a long list is refused, and counting it
// allocates for the components it counts, not for every item of every list.
func TestSurfaceTemplateChainBounded(t *testing.T) {
	const levels, items = maxSurfaceParts - 1, 15000
	s := &Surface{SurfaceID: "s"}
	for i := range levels {
		id, next := fmt.Sprintf("t%d", i), fmt.Sprintf("t%d", i+1)
		if i == 0 {
			id = "root"
		}
		s.Components = append(s.Components, map[string]any{"id": id, "component": "Column", "children": map[string]any{"componentId": next, "path": "/items"}})
	}
	s.Components = append(s.Components, map[string]any{"id": fmt.Sprintf("t%d", levels), "component": "Text", "text": "x"})
	noErr(t, json.Unmarshal([]byte(`{"items":[`+strings.Repeat("0,", items-1)+`0]}`), &s.DataModel))
	var errs surfaceErrs
	checkSurface(&errs, s)
	if len(errs) != 1 || !strings.Contains(errs[0], "would show at least") {
		t.Fatalf("errs = %v", errs)
	}
	parts := map[string]map[string]any{}
	for _, c := range s.Components {
		parts[c["id"].(string)] = c
	}
	// Eager enumeration made levels*items (about 3,000,000) index strings.
	if allocs := testing.AllocsPerRun(3, func() { renderedCount(parts, s.DataModel) }); allocs > 50*maxSurfaceRender {
		t.Errorf("counting allocated %.0f times", allocs)
	}
}

// Whole-model writes at "/" or no path, appends at the end of a list.
func TestSurfaceDataModelWrites(t *testing.T) {
	t.Parallel()
	state := &threadSurfaces{}
	_, _, err := applySurfaceArgs(state, "c", surfaceArgs(surfaceCreate("s", `{"id":"root","component":"Text","text":"hi"}`),
		`{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/old","value":1}}`,
		`{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/","value":{"l":[]}}}`,
		`{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l/-","value":"a"}}`,
		`{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l/1","value":"b"}}`,
		`{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/l/0","value":"A"}}`))
	if b, _ := json.Marshal(state.byID("s").DataModel); err != nil || string(b) != `{"l":["A","b"]}` {
		t.Errorf("data model = %s, %v", b, err)
	}
	_, _, err = applySurfaceArgs(state, "c2", surfaceArgs(`{"version":"1.0","updateDataModel":{"surfaceId":"s","value":{}}}`))
	if b, _ := json.Marshal(state.byID("s").DataModel); err != nil || string(b) != `{}` {
		t.Errorf("no path = %s, %v", b, err)
	}
}

// A press names each sent value by the label of the input it reads, so the
// transcript can show what was asked beside the answer; a literal or an
// unlabelled input adds no name.
func TestSurfaceActionFieldLabels(t *testing.T) {
	t.Parallel()
	f, core := newCards(t)
	card := surfaceCreate("load", `{"id":"root","component":"Column","children":["users","traces","bare","run"]},
 {"id":"users","component":"TextField","label":"Concurrent users","value":{"@path":"/users"},"variant":"number"},
 {"id":"traces","component":"CheckBox","label":{"@path":"/tracesLabel"},"value":{"@path":"/traces"}},
 {"id":"bare","component":"TextField","label":"","value":{"@path":"/bare"}},
 {"id":"run","component":"Button","child":"run_label","action":{"event":{"name":"run","context":{"users":{"@path":"/users"},"traces":{"@path":"/traces"},"bare":{"@path":"/bare"},"env":"staging"}}}},
 {"id":"run_label","component":"Text","text":"Run"}`)
	data := `{"version":"1.0","updateDataModel":{"surfaceId":"load","value":{"tracesLabel":"Record traces"}}}`
	if res := callSurface(t, f, "c1", string(surfaceArgs(card, data))); res.Failed {
		t.Fatal(res.Text)
	}
	s, err := f.Surface("t1", "c1")
	noErr(t, err)
	if _, err := f.press("t1", SurfaceAction{SurfaceID: "load", Name: "run", SourceComponentID: "run", Version: s.Version,
		Context: json.RawMessage(`{"users":250,"traces":true,"bare":"x","env":"staging"}`)}); err != nil {
		t.Fatal(err)
	}
	if len(core.prompts) != 1 || !strings.Contains(core.prompts[0], `"fields":{"traces":"Record traces","users":"Concurrent users"}`) {
		t.Fatalf("queued = %q", core.prompts)
	}
}

// A taken press writes the values its card's inputs sent into the stored
// data model, bumps the version and sends a surface event, so a reload
// shows them; a literal or a value not bound to an input is not written.
func TestSurfaceActionKeepsSentValues(t *testing.T) {
	t.Parallel()
	f, core := newCards(t)
	card := surfaceCreate("load", `{"id":"root","component":"Column","children":["users","traces","done","run"]},
 {"id":"users","component":"TextField","label":"Concurrent users","value":{"@path":"/form/users"}},
 {"id":"traces","component":"CheckBox","label":"Record traces","value":{"@path":"/traces"}},
 {"id":"done","component":"Progress","value":{"@path":"/done"}},
 {"id":"run","component":"Button","child":"run_label","action":{"event":{"name":"run","context":{"users":{"@path":"/form/users"},"traces":{"@path":"/traces"},"done":{"@path":"/done"},"env":"staging"}}}},
 {"id":"run_label","component":"Text","text":"Run"}`)
	data := `{"version":"1.0","updateDataModel":{"surfaceId":"load","value":{"traces":false,"done":10}}}`
	if res := callSurface(t, f, "c1", string(surfaceArgs(card, data))); res.Failed {
		t.Fatal(res.Text)
	}
	before, err := f.Surface("t1", "c1")
	noErr(t, err)
	core.frames = nil
	if _, err := f.press("t1", SurfaceAction{SurfaceID: "load", Name: "run", SourceComponentID: "run", Version: before.Version,
		Context: json.RawMessage(`{"users":"250","traces":true,"done":99,"env":"staging"}`)}); err != nil {
		t.Fatal(err)
	}
	after, err := f.Surface("t1", "c1")
	noErr(t, err)
	got, _ := json.Marshal(after.DataModel)
	if after.Version != before.Version || string(got) != `{"done":10,"form":{"users":"250"},"traces":true}` {
		t.Fatalf("stored v%d %s, was v%d", after.Version, got, before.Version)
	}
	// The page that pressed already shows the values: no surface event, and
	// its next press on the same version is still taken.
	if len(core.frames) != 0 {
		t.Fatalf("a press sent an event: %+v", core.frames)
	}
	if _, err := f.press("t1", SurfaceAction{SurfaceID: "load", Name: "run", SourceComponentID: "run", Version: before.Version,
		Context: json.RawMessage(`{"users":"1"}`)}); err != nil {
		t.Fatalf("a second press on the same version: %v", err)
	}
	if again, _ := f.Surface("t1", "c1"); again.Version != before.Version || again.DataModel["form"].(map[string]any)["users"] != "1" {
		t.Fatalf("second press stored v%d %v", again.Version, again.DataModel)
	}
}

// releaseCard is the mock's release notes card, which uses the six media,
// icon, modal and date components, so the validator and the React mock agree.
func releaseCard(t *testing.T) json.RawMessage {
	t.Helper()
	b, err := os.ReadFile("../../../web/packages/ui/src/mock/surfaces/release.json")
	noErr(t, err)
	var card struct{ Create json.RawMessage }
	noErr(t, json.Unmarshal(b, &card))
	return card.Create
}

// An action line names the press: the Button's text in the pressed
// template item, and the card's title Text, else its first Text.
func TestSurfaceActionNames(t *testing.T) {
	t.Parallel()
	var comps []map[string]any
	if err := json.Unmarshal([]byte(`[
 {"id":"root","component":"Card","child":"col"},
 {"id":"col","component":"Column","children":["h","t","rows"]},
 {"id":"h","component":"Text","text":"  "},
 {"id":"t","component":"Text","text":{"@path":"/title"},"variant":"title"},
 {"id":"rows","component":"List","children":{"componentId":"b","path":"/jobs"}},
 {"id":"b","component":"Button","child":"bl","action":{"event":{"name":"go"}}},
 {"id":"bl","component":"Row","children":["i","l"]},
 {"id":"i","component":"Icon","name":"check"},
 {"id":"l","component":"Text","text":{"@path":"name"},"variant":"caption"}]`), &comps); err != nil {
		t.Fatal(err)
	}
	parts := map[string]map[string]any{}
	for _, c := range comps {
		parts[c["id"].(string)] = c
	}
	data := map[string]any{"title": "Deploys", "jobs": []any{map[string]any{"name": "alpha"}, map[string]any{"name": 2.5}}}
	for _, tc := range []struct{ id, base, variant, want string }{
		{"bl", "/jobs/1", "", "2.5"}, {"bl", "/jobs/0", "", "alpha"}, {"bl", "/jobs/9", "", ""},
		{"root", "", "title", "Deploys"}, {"col", "", "caption", ""},
	} {
		if got := surfaceText(parts, data, tc.id, tc.base, tc.variant); got != tc.want {
			t.Errorf("%s at %q (%s) = %q, want %q", tc.id, tc.base, tc.variant, got, tc.want)
		}
	}
}

// A surfaces file uam cannot read, or one over the size limit, is refused
// and kept, never replaced by an empty set.
func TestSurfacesUnreadableFileKept(t *testing.T) {
	t.Parallel()
	f, _ := newCards(t)
	root := `{"id":"root","component":"Text","text":"hi"}`
	if res := callSurface(t, f, "c1", string(surfaceArgs(surfaceCreate("a", root)))); res.Failed {
		t.Fatal(res.Text)
	}
	path := f.path("t1")
	live := `{"surface_id":"a","call_id":"c1","catalog_id":"urn:uam:catalog:v1","version":1,"deleted":false,"components":[` + root + `],"data_model":{}}`
	for name, body := range map[string][]byte{
		"corrupt":       []byte(`{"surfaces":[`),
		"oversized":     append([]byte(`{"surfaces":[]}`), bytes.Repeat([]byte(" "), maxSurfacesFile)...),
		"null":          []byte(`null`),
		"null surface":  []byte(`{"surfaces":[null]}`),
		"duplicate ids": []byte(`{"surfaces":[` + live + `,` + strings.Replace(live, `"c1"`, `"c9"`, 1) + `]}`),
		"bad component": []byte(`{"surfaces":[` + strings.Replace(live, `"Text"`, `"Script"`, 1) + `]}`),
		"no root":       []byte(`{"surfaces":[` + strings.Replace(live, `"root"`, `"top"`, 1) + `]}`),
		"version":       []byte(`{"version":2,"surfaces":[` + live + `]}`),
		"unknown field": []byte(`{"surfaces":[` + live + `],"extra":1}`),
		"zero version":  []byte(`{"surfaces":[` + strings.Replace(live, `"version":1`, `"version":0`, 1) + `]}`),
	} {
		noErr(t, os.WriteFile(path, body, 0o600))
		res := callSurface(t, f, "c2", string(surfaceArgs(surfaceCreate("b", root))))
		if got, err := os.ReadFile(path); !res.Failed || err != nil || !bytes.Equal(got, body) {
			t.Errorf("%s: call failed %v (%s); file kept %v", name, res.Failed, res.Text, bytes.Equal(got, body))
		}
		if _, err := f.Surface("t1", "c1"); err == nil || statusOf(err) == http.StatusNotFound {
			t.Errorf("%s: read = %v, want an error", name, err)
		}
	}
}

// A surfaces file of the earlier build keeps deleted surfaces whose id a
// later surface took in "retired"; they still read as deleted, the newer
// surface of the id stays the one calls change, and the next write drops
// the list.
func TestSurfacesReadRetired(t *testing.T) {
	t.Parallel()
	f, _ := newCards(t)
	root := `{"id":"root","component":"Text","text":"hi"}`
	if res := callSurface(t, f, "c0", string(surfaceArgs(surfaceCreate("b", root)))); res.Failed {
		t.Fatal(res.Text)
	}
	old := `{"surface_id":"a","call_id":"c1","catalog_id":"urn:uam:catalog:v1","version":2,"deleted":true,"components":[],"data_model":{}}`
	cur := `{"surface_id":"a","call_id":"c2","catalog_id":"urn:uam:catalog:v1","version":3,"deleted":false,"components":[` + root + `],"data_model":{}}`
	noErr(t, os.WriteFile(f.path("t1"), []byte(`{"surfaces":[`+cur+`],"retired":[`+old+`]}`), 0o600))
	if s, err := f.Surface("t1", "c1"); err != nil || !s.Deleted {
		t.Fatalf("retired call = %+v, %v", s, err)
	}
	if res := callSurface(t, f, "c3", string(surfaceArgs(`{"version":"1.0","updateDataModel":{"surfaceId":"a","path":"/x","value":1}}`))); res.Failed {
		t.Fatal(res.Text)
	}
	if res := callSurface(t, f, "c4", string(surfaceArgs(surfaceCreate("a", root)))); !res.Failed || !strings.Contains(res.Text, "already exists") {
		t.Fatalf("reusing a: %+v", res)
	}
	got, err := os.ReadFile(f.path("t1"))
	if err != nil || bytes.Contains(got, []byte("retired")) {
		t.Fatalf("rewritten file: %v %s", err, got)
	}
	for call, deleted := range map[string]bool{"c1": true, "c2": false} {
		if s, err := f.Surface("t1", call); err != nil || s.Deleted != deleted || s.Version < 2 {
			t.Errorf("%s = %+v, %v", call, s, err)
		}
	}
	if s, _ := f.Surface("t1", "c2"); s == nil || s.Version != 4 || s.DataModel["x"] != 1.0 {
		t.Errorf("c2 after update = %+v", s)
	}
}

// An earlier build's file with eight live surfaces and a retired one loads,
// survives a rewrite past the card limit, and still refuses a new card.
func TestSurfacesReadRetiredPastLimit(t *testing.T) {
	t.Parallel()
	f, _ := newCards(t)
	root := `{"id":"root","component":"Text","text":"hi"}`
	if res := callSurface(t, f, "c0", string(surfaceArgs(surfaceCreate("seed", root)))); res.Failed {
		t.Fatal(res.Text)
	}
	live := make([]string, 0, maxSurfaces)
	for i := range maxSurfaces {
		live = append(live, fmt.Sprintf(`{"surface_id":"s%d","call_id":"c%d","catalog_id":"urn:uam:catalog:v1","version":1,"deleted":false,"components":[%s],"data_model":{}}`, i, i+10, root))
	}
	old := `{"surface_id":"gone","call_id":"c1","catalog_id":"urn:uam:catalog:v1","version":2,"deleted":true,"components":[],"data_model":{}}`
	file := `{"surfaces":[` + strings.Join(live, ",") + `],"retired":[` + old + `]}`
	noErr(t, os.WriteFile(f.path("t1"), []byte(file), 0o600))
	if res := callSurface(t, f, "c2", string(surfaceArgs(`{"version":"1.0","updateDataModel":{"surfaceId":"s0","path":"/x","value":1}}`))); res.Failed {
		t.Fatal(res.Text)
	}
	if s, err := f.Surface("t1", "c1"); err != nil || !s.Deleted {
		t.Fatalf("retired call after rewrite = %+v, %v", s, err)
	}
	if res := callSurface(t, f, "c3", string(surfaceArgs(surfaceCreate("new", root)))); !res.Failed || !strings.Contains(res.Text, "card limit") {
		t.Fatalf("new card past the limit: %+v", res)
	}
}

func TestSurfacesFileTrailingData(t *testing.T) {
	t.Parallel()
	if _, err := loadSurfaces([]byte(`{"surfaces":[]} {"surfaces":[]}`), t.TempDir()); err == nil {
		t.Fatal("a second JSON value after the first was accepted")
	}
	if _, err := loadSurfaces([]byte(`{"surfaces":[]}`+"\n"), t.TempDir()); err != nil {
		t.Fatalf("a trailing newline was refused: %v", err)
	}
}

// The web CI fixture (mock Cards Thread) is a real call sequence: the server
// takes every call, keeps the data model's uam_view as plain data, and counts
// one version per message.
func TestCIPipelineFixtureApplies(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "web", "packages", "ui", "src", "mock", "surfaces", "ci-pipeline.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Create  json.RawMessage   `json:"create"`
		Patches []json.RawMessage `json:"patches"`
		Passed  json.RawMessage   `json:"passed"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, ending := range [][]json.RawMessage{append([]json.RawMessage{fixture.Create}, fixture.Patches...), {fixture.Create, fixture.Passed}} {
		ts := &threadSurfaces{Version: surfacesFileVersion}
		messages := 0
		for i, call := range ending {
			if _, _, err := applySurfaceArgs(ts, fmt.Sprintf("call-%d", i), call); err != nil {
				t.Fatalf("call %d: %v", i, err)
			}
			msgs, _ := surfaceMessages(call)
			messages += len(msgs)
		}
		s := ts.byID("ci-main")
		if s == nil || s.Version != messages {
			t.Fatalf("surface = %+v, want version %d", s, messages)
		}
		view, _ := s.DataModel["uam_view"].(map[string]any)
		if view["list"] != "stage_list" {
			t.Fatalf("uam_view = %v", s.DataModel["uam_view"])
		}
	}
}

func TestForkWorktreeSurfaceCopyErrors(t *testing.T) {
	t.Parallel()
	f, core := newCards(t)
	noErr(t, f.CopyToWorktree("t1", "t2", core.workdir))
	video := filepath.ToSlash(filepath.Join(core.workdir, "clip.mp4"))
	root := `{"id":"root","component":"Video","url":"` + video + `"}`
	if res := callSurface(t, f, "c1", string(surfaceArgs(surfaceCreate("a", root)))); res.Failed {
		t.Fatal(res.Text)
	}
	// A relative base cannot rebase an absolute media path.
	if err := f.CopyToWorktree("t1", "t2", "."); err == nil {
		t.Fatal("copied a card without rebasing its media")
	}
	noErr(t, os.WriteFile(f.path("t1"), []byte("{"), 0o600))
	if err := f.CopyToWorktree("t1", "t2", core.workdir); err == nil {
		t.Fatal("copied unreadable cards")
	}
	if _, err := os.Stat(f.path("t2")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unexpected destination after missing or invalid cards: %v", err)
	}
}

func TestForkWorktreeSurfaceSchemeLikeName(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	image := map[string]any{"component": "Image", "url": filepath.Join(dir, "chart:daily.png")}
	noErr(t, makeMediaRelative(image, dir))
	if image["url"] != "./chart:daily.png" {
		t.Fatalf("media path looks like a URL: %v", image["url"])
	}
}

// A call draws a card for its own Thread only: it tells the Thread's pages
// about each changed card, and answers not found when the thread was deleted
// while it wrote.
func TestSurfaceCall(t *testing.T) {
	t.Parallel()
	f, core := newCards(t)
	args := string(surfaceArgs(surfaceCreate("a", `{"id":"root","component":"Text","text":"hi"}`)))
	for name, call := range map[string]agentapi.HostToolCall{
		"another thread's call": {TaskID: "t2", CallID: "c1", Arguments: json.RawMessage(args)},
		"no id":                 {TaskID: "t1", Arguments: json.RawMessage(args)},
		"long id":               {TaskID: "t1", CallID: strings.Repeat("c", feature.MaxCallID+1), Arguments: json.RawMessage(args)},
		"no messages":           {TaskID: "t1", CallID: "c1", Arguments: json.RawMessage(`{"messages":[]}`)},
		"unknown argument":      {TaskID: "t1", CallID: "c1", Arguments: json.RawMessage(`{"cards":[]}`)},
	} {
		if res := f.Call(t.Context(), "t1", call); !res.Failed || res.Text == "" {
			t.Errorf("%s = %+v", name, res)
		}
	}
	if res := f.Call(t.Context(), "gone", agentapi.HostToolCall{TaskID: "gone", CallID: "c1", Arguments: json.RawMessage(args)}); !res.Failed || res.Text != "session not found" {
		t.Errorf("a missing Thread's call = %+v", res)
	}
	if len(core.frames) != 0 {
		t.Fatalf("refused calls sent %+v", core.frames)
	}
	if res := callSurface(t, f, "c1", args); res.Failed || res.Text != "created surface a" {
		t.Fatalf("call = %+v", res)
	}
	if len(core.frames) != 1 || core.frames[0].Event != "surface" {
		t.Fatalf("frames = %+v", core.frames)
	}
	*core.frames[0].Seq = 7
	if b, err := json.Marshal(core.frames[0].Data); err != nil || string(b) != `{"seq":7,"session_id":"t1","call_id":"c1","surface_id":"a","version":1}` {
		t.Fatalf("frame = %s, %v", b, err)
	}
	core.gone = "t1"
	if res := callSurface(t, f, "c2", string(surfaceArgs(`{"version":"1.0","deleteSurface":{"surfaceId":"a"}}`))); !res.Failed || res.Text != "session not found" {
		t.Fatalf("a call of a deleted Thread = %+v", res)
	}
}

// A press that the service refuses leaves the card as it was, and one without
// a request ID gets one.
func TestSurfacePressRefused(t *testing.T) {
	t.Parallel()
	f, core := newCards(t)
	card := surfaceCreate("a", `{"id":"root","component":"Column","children":["in","go"]},
 {"id":"in","component":"TextField","label":"Name","value":{"@path":"/name"}},
 {"id":"go","component":"Button","child":"l","action":{"event":{"name":"go","context":{"name":{"@path":"/name"}}}}},
 {"id":"l","component":"Text","text":"Go"}`)
	if res := callSurface(t, f, "c1", string(surfaceArgs(card))); res.Failed {
		t.Fatal(res.Text)
	}
	press := SurfaceAction{SurfaceID: "a", Name: "go", SourceComponentID: "go", Version: 1, Context: json.RawMessage(`{"name":"x"}`)}
	if _, err := f.press("gone", press); statusOf(err) != http.StatusNotFound {
		t.Errorf("a press in a missing Thread = %v", err)
	}
	core.refuse = feature.Errorf(http.StatusConflict, "the thread is archived")
	if _, err := f.press("t1", press); statusOf(err) != http.StatusConflict {
		t.Fatalf("refused press = %v", err)
	}
	if s, err := f.Surface("t1", "c1"); err != nil || len(s.DataModel) != 0 {
		t.Fatalf("card after a refused press = %+v, %v", s, err)
	}
	core.refuse = nil
	sub, err := f.press("t1", press)
	if err != nil || !feature.ValidUUID(sub.RequestID) {
		t.Fatalf("press = %+v, %v", sub, err)
	}
	if s, _ := f.Surface("t1", "c1"); s.DataModel["name"] != "x" {
		t.Fatalf("card after the press = %+v", s)
	}
	// A card that the agent changed since the press keeps the agent's values.
	core.queued = func() {
		if res := callSurface(t, f, "c2", string(surfaceArgs(`{"version":"1.0","updateDataModel":{"surfaceId":"a","path":"/name","value":"agent"}}`))); res.Failed {
			t.Error(res.Text)
		}
	}
	press.Context = json.RawMessage(`{"name":"y"}`)
	if _, err := f.press("t1", press); err != nil {
		t.Fatal(err)
	}
	if s, _ := f.Surface("t1", "c1"); s.DataModel["name"] != "agent" || s.Version != 2 {
		t.Fatalf("card after a late press = %+v", s)
	}
}

// Each property takes only values of its kind, and the refusal says which.
func TestSurfaceRefusesValues(t *testing.T) {
	t.Parallel()
	for component, want := range map[string]string{
		`{"id":"root","component":"Text","text":{"x":1}}`:                                                                 `"text": expected a string or {"@path": ...}, got an object`,
		`{"id":"root","component":"Progress","value":"x"}`:                                                                `"value": expected a number`,
		`{"id":"root","component":"Progress","value":1,"max":"x"}`:                                                        `"max": expected a number`,
		`{"id":"root","component":"Slider","value":1,"max":"x"}`:                                                          `"max" must be a number`,
		`{"id":"root","component":"CheckBox","label":"","value":1}`:                                                       `"value": expected a boolean`,
		`{"id":"root","component":"ChoicePicker","value":["a",1],"options":[{"label":"A","value":"a"}]}`:                  `"value": expected a list`,
		`{"id":"root","component":"ChoicePicker","value":["a"],"options":[]}`:                                             `must be a non-empty list of {"label", "value"}`,
		`{"id":"root","component":"ChoicePicker","value":["a"],"options":[{"label":"A"}]}`:                                `[0] must be {"label": text, "value": string}`,
		`{"id":"a b","component":"Text","text":"x"}`:                                                                      `"id" must be 1 to 64 letters`,
		`{"id":"root","component":"DateTimeInput","value":"","enableDate":"yes"}`:                                         `"enableDate" must be true or false`,
		`{"id":"root","component":"Card","child":1}`:                                                                      `"child" must be a component id`,
		`{"id":"root","component":"Row","children":[1]}`:                                                                  `"children"[0] must be a component id`,
		`{"id":"root","component":"Row","children":"a"}`:                                                                  `must be a list of component ids or a template`,
		`{"id":"root","component":"Row","children":{"componentId":"a"}}`:                                                  `a template is {"componentId": id`,
		`{"id":"root","component":"Button","child":"root","action":{"event":{"name":"a b"}}}`:                             `.event.name must be 1 to 64 letters`,
		`{"id":"root","component":"Button","child":"root","action":{"event":{"name":"a","context":1}}}`:                   `.event.context must be an object`,
		`{"id":"root","component":"Button","child":"root","action":{"event":{"name":"a","wait":1}}}`:                      `.event.wait is not supported`,
		`{"id":"root","component":"TextField","label":"","value":"","@checks":1}`:                                         `"@checks" must be a list`,
		`{"id":"root","component":"TextField","label":"","value":"","@checks":[{"condition":{"@call":"regex"}}]}`:         `"@checks"[0]: only {"condition"`,
		strings.Repeat(`{"id":"root","component":"Text","text":"x"},`, maxSurfaceErrors+1) + `{"id":"b","component":"T"}`: `component id "root" appears twice`,
	} {
		if _, _, err := applySurfaceArgs(&threadSurfaces{}, "c", surfaceArgs(surfaceCreate("s", component))); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: err = %v, want %q", component, err, want)
		}
	}
	many := []string{`{"id":"root","component":"Text","text":"x"}`}
	for i := range maxSurfaceParts {
		many = append(many, fmt.Sprintf(`{"id":"c%d","component":"Text","text":"x"}`, i))
	}
	for name, tc := range map[string]struct{ msg, want string }{
		"too many":    {surfaceCreate("s", strings.Join(many, ",")), "has 201 components; the limit is 200"},
		"other kind":  {`{"version":"1.0","deleteSurface":{"surfaceId":"s","path":"/a"}}`, "has fields of another message kind"},
		"surface id":  {surfaceCreate("a b", many[0]), `"surfaceId" must be 1 to 64 letters`},
		"no parts":    {surfaceCreate("s", many[0]) + `,{"version":"1.0","updateComponents":{"surfaceId":"s","components":[]}}`, `"components" is empty`},
		"no value":    {surfaceCreate("s", many[0]) + `,{"version":"1.0","updateDataModel":{"surfaceId":"s","path":"/a"}}`, `"value" is required`},
		"not a kind":  {`{"version":"1.0"}`, "must have exactly one of"},
		"not a model": {surfaceCreate("s", many[0]) + `,{"version":"1.0","updateDataModel":{"surfaceId":"s","value":"x"}}`, "must be an object (the whole model)"},
	} {
		if _, _, err := applySurfaceArgs(&threadSurfaces{}, "c", surfaceArgs(tc.msg)); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want %q", name, err, tc.want)
		}
	}
	form := surfaceCreate("s", `{"id":"root","component":"Column","children":["p","f"]},
 {"id":"p","component":"ChoicePicker","value":["a"],"options":[{"label":"A","value":"a"}]},
 {"id":"f","component":"TextField","label":"Name","value":{"@path":"/n"},"@checks":[{"condition":{"@call":"required","args":{"value":{"@path":"/n"}}},"message":"Name it"}]}`)
	if _, _, err := applySurfaceArgs(&threadSurfaces{}, "c", surfaceArgs(form)); err != nil {
		t.Fatalf("a form with a check: %v", err)
	}
}

// A surfaces file is checked as a call's changes are.
func TestSurfacesFileRefused(t *testing.T) {
	t.Parallel()
	card := func(id, call, deleted, components string) string {
		return `{"surface_id":"` + id + `","call_id":"` + call + `","catalog_id":"urn:uam:catalog:v1","version":1,"deleted":` + deleted + `,"components":[` + components + `]}`
	}
	root := `{"id":"root","component":"Text","text":"x"}`
	list := func(n int) string {
		all := make([]string, n)
		for i := range all {
			all[i] = card(fmt.Sprintf("s%d", i), fmt.Sprintf("c%d", i), "true", "")
		}
		return strings.Join(all, ",")
	}
	for file, want := range map[string]string{
		`{"surfaces":[` + card("a", "c1", "false", root) + `,` + card("b", "c1", "false", root) + `]}`: `call "c1" appears twice`,
		`{"surfaces":[` + card("a", "c1", "false", root+","+root) + `]}`:                               `component id "root" appears twice`,
		`{"retired":[` + card("a", "c1", "false", root) + `]}`:                                         `retired surface "a" is not deleted`,
		`{"retired":[` + list(maxLegacyRetired+1) + `]}`:                                               "65 retired surfaces",
		`{"surfaces":[` + list(maxSurfaces+maxLegacyRetired+1) + `]}`:                                  "73 surfaces; the limit is 8",
	} {
		if _, err := loadSurfaces([]byte(file), "/w"); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%.80s: err = %v, want %q", file, err, want)
		}
	}
	got, err := loadSurfaces([]byte(`{"surfaces":[`+strings.Replace(card("a", "c1", "true", ""), `[]`, `null`, 1)+`]}`), "/w")
	if err != nil || got.Surfaces[0].Components == nil || got.Surfaces[0].DataModel == nil {
		t.Fatalf("a card without parts = %+v, %v", got, err)
	}
}

// A card that cannot be stored is not drawn.
func TestSurfaceNotStored(t *testing.T) {
	t.Parallel()
	f, core := newCards(t)
	noErr(t, os.MkdirAll(core.dir, 0o700))
	noErr(t, os.WriteFile(core.ThreadDir("t1"), nil, 0o600))
	res := callSurface(t, f, "c1", string(surfaceArgs(surfaceCreate("a", `{"id":"root","component":"Text","text":"x"}`))))
	if !res.Failed || !strings.Contains(res.Text, "try again") || len(core.frames) != 0 {
		t.Fatalf("call = %+v, frames %+v", res, core.frames)
	}
	if _, err := f.Surface("t1", "c1"); err == nil {
		t.Fatal("an unreadable folder has a card")
	}
}

func TestComponentHelp(t *testing.T) {
	t.Parallel()
	help := "\n" + ComponentHelp()
	for name, spec := range surfaceCatalog {
		_, line, found := strings.Cut(help, "\n- "+name+" ")
		if !found {
			t.Errorf("missing component %s", name)
			continue
		}
		line, _, _ = strings.Cut(line, "\n")
		for i, prop := range spec.props {
			key := prop
			if i >= spec.req {
				key += "?"
			}
			if values := surfaceEnums[name+"."+prop]; len(values) > 0 {
				key += "=" + strings.Join(values, "|")
			}
			if !slices.Contains(strings.Fields(line), key) {
				t.Errorf("missing %s.%s", name, key)
			}
		}
	}
}
