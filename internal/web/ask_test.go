package web

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func TestSummaryAskNamesTheRequestTheTaskWaitsOn(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	q := agentapi.Interaction{ID: "q1", Kind: agentapi.InteractionQuestion, Title: "Question from Copilot", State: agentapi.InteractionPending,
		Questions: []agentapi.Question{{Text: "\nWhich option?\n\nMore context.", Choices: []string{"A (Recommended)", "B"}, Multiple: true}}}
	conv.EmitInteraction(q)
	waitUntil(t, "question ask", func() bool { return mustSummary(t, m, sum.ID).Ask != nil })
	got := mustSummary(t, m, sum.ID)
	want := Ask{ID: "q1", Kind: agentapi.InteractionQuestion, Title: "Which option?", Cut: true, Choices: []string{"A (Recommended)", "B"}, Multiple: true}
	if a := got.Ask; !reflect.DeepEqual(*a, want) {
		t.Fatalf("question ask = %+v", a)
	}
	if again := mustSummary(t, m, sum.ID); again.Ask != got.Ask || again != got {
		t.Fatal("an unchanged ask must keep its pointer, so the summary compares equal")
	}

	// A permission outranks the question, as the state does.
	conv.EmitInteraction(permissionRequest("p1"))
	waitUntil(t, "permission ask", func() bool {
		a := mustSummary(t, m, sum.ID).Ask
		return a != nil && reflect.DeepEqual(*a, Ask{ID: "p1", Kind: agentapi.InteractionPermission, Title: "Run rm -rf build?", Options: permissionRequest("p1").Options})
	})

	if _, err := m.Answer(sum.ID, "p1", agentapi.Answer{Decision: "allow"}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "question ask again", func() bool {
		a := mustSummary(t, m, sum.ID).Ask
		return a != nil && a.Kind == agentapi.InteractionQuestion
	})
	if _, err := m.Answer(sum.ID, "q1", agentapi.Answer{Answers: [][]string{{"B"}}}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "no ask", func() bool { return mustSummary(t, m, sum.ID).Ask == nil })
}

func TestSummaryAskSkipsRequestsYoloAnswers(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createTask(t, m, prov, "yolo")
	mustSubmit(t, m, sum.ID, "work", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	// Hold yolo's answer, so the request stays pending while yolo answers it.
	release, answering := make(chan struct{}), make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	conv.SetRespondHook(func(context.Context, string, agentapi.Answer) error {
		close(answering)
		<-release
		return nil
	})
	conv.EmitInteraction(onceRequest("p1", ""))
	<-answering
	if ix := interactionOf(t, m, sum.ID, "p1"); ix.State != agentapi.InteractionPending || !ix.Auto {
		t.Fatalf("held request = %+v", ix)
	}
	if got := mustSummary(t, m, sum.ID); got.Ask != nil {
		t.Fatalf("ask while yolo answers = %+v", got.Ask)
	}
	unblock()
	waitAllowed(t, m, sum.ID, "p1")
	if got := mustSummary(t, m, sum.ID); got.Ask != nil || got.EventAt.IsZero() || got.EventAt.Second() != 0 {
		t.Fatalf("summary = ask %+v, event_at %v", got.Ask, got.EventAt)
	}
}

// An Ask has what answers the request from the list, and says what it leaves
// out: a permission must not be allowed on a text that is cut.
func TestAskOfSaysWhatItLeavesOut(t *testing.T) {
	t.Parallel()
	options := []agentapi.Option{
		{ID: "deny", Label: "Deny", Reject: true},
		{ID: "session", Label: "Allow all go commands in this session", Hint: "Allows every go command."},
		{ID: "once", Label: "Allow once", AllowOnce: true},
	}
	long, longer := strings.Repeat("x", maxAskRunes+1), strings.Repeat("x", maxAskCommand+1)
	permission := func(title, detail, command string) agentapi.Interaction {
		return agentapi.Interaction{ID: "p", Kind: agentapi.InteractionPermission, Title: title, Detail: detail, Command: command, Options: options}
	}
	question := func(q ...agentapi.Question) agentapi.Interaction {
		return agentapi.Interaction{ID: "q", Kind: agentapi.InteractionQuestion, Title: "Question from Copilot", Questions: q}
	}
	form := func(source, message string, q ...agentapi.Question) agentapi.Interaction {
		ix := question(q...)
		ix.Title, ix.Detail, ix.Elicitation = "Form from Copilot", message, &agentapi.Elicitation{Mode: agentapi.ElicitationForm, Source: source}
		return ix
	}
	outside := permission("Fetch URL", "https://example.com/a\n\nRequests to run outside the sandbox. It needs the net.", "")
	outside.URLs, outside.LeavesSandbox = []string{"https://example.com/a"}, true
	both := permission("Run shell command", "rm -r a\n\nWarning: deletes files\n\nRequests to run outside the sandbox.", "rm -r a\n")
	both.LeavesSandbox = true
	many := permission("Run shell command", "go test ./...", "go test ./...")
	many.Options = append(options[:3:3], agentapi.Option{ID: "wide", Label: "Allow all", Hint: long})
	colours := agentapi.Question{Text: "Which colour?", Choices: []string{"Blue (Recommended) — as now", "Red"}, Custom: true}
	several := agentapi.Question{Text: "Which ones?", Choices: []string{"1", "2", "3", "4", "5", "6", "7", "8"}, Multiple: true}
	second := agentapi.Question{Text: "Which one?", Choices: []string{"1", long, "3"}}
	secret := question(agentapi.Question{Text: "Password for the package host\nIt is not kept.", Custom: true})
	secret.Title = "Secret for TOKEN"
	two := permission("Fetch URL", "https://example.com/a", "")
	two.URLs = []string{"https://example.com/a", "https://example.com/b"}
	secret.Secret = &agentapi.SecretRequest{Name: "TOKEN", Command: "deploy --with $TOKEN", Input: agentapi.SecretInputSecret}
	computer := question(agentapi.Question{Text: "Run this command on your computer?", Choices: []string{"Run once"}})
	computer.Detail = "rm -r a"
	link := form("tracker", "Sign in to the tracker")
	link.Elicitation.Mode = agentapi.ElicitationURL
	for name, c := range map[string]struct {
		ix   agentapi.Interaction
		want Ask
	}{
		"a whole command": {permission("Run shell command", "go test ./...", "go test ./..."),
			Ask{Title: "Run shell command", Detail: "go test ./...", Options: options}},
		"Copilot's marks": {both, Ask{Title: "Run shell command", Detail: "rm -r a", Warned: true, Unsandboxed: true, Options: options}},
		"an address":      {outside, Ask{Title: "Fetch URL", Detail: "https://example.com/a", Unsandboxed: true, Options: options}},
		"a command with an empty line": {permission("Run shell command", "echo a\n\nrm -r a", "echo a\n\nrm -r a"),
			Ask{Title: "Run shell command", Detail: "echo a\n\nrm -r a", Options: options}},
		"a command that writes a warning itself": {permission("Run shell command", "cat <<E\n\nWarning: x\nE\nrm -r a", "cat <<E\n\nWarning: x\nE\nrm -r a"),
			Ask{Title: "Run shell command", Detail: "cat <<E\n\nWarning: x\nE\nrm -r a", Options: options}},
		"a command of some lines": {permission("Run shell command", long, long), Ask{Title: "Run shell command", Detail: long, Options: options}},
		"a long command": {permission("Run shell command", longer, longer),
			Ask{Title: "Run shell command", Detail: long[1:] + "…", Cut: true, Options: options}},
		"another command than the request": {permission("Run shell command", "rm -r a", "rm"),
			Ask{Title: "Run shell command", Detail: "rm -r a", Cut: true, Options: options}},
		"a part of the command": {permission("Run shell command", "go vet ./...", "go vet ./...; rm -r a"),
			Ask{Title: "Run shell command", Detail: "go vet ./...", Cut: true, Options: options}},
		"a command with a sign that shows nothing": {permission("Run shell command", "rm a\u202eb", "rm a\u202eb"),
			Ask{Title: "Run shell command", Detail: "rm a\u202eb", Cut: true, Options: options}},
		"a command with a sign without a width": {permission("Run shell command", "echo a\u200bb", "echo a\u200bb"),
			Ask{Title: "Run shell command", Detail: "echo a\u200bb", Cut: true, Options: options}},
		"a command in other letters": {permission("Run shell command", "echo 'Größe 数 ✓'", "echo 'Größe 数 ✓'"),
			Ask{Title: "Run shell command", Detail: "echo 'Größe 数 ✓'", Options: options}},
		"some addresses": {two, Ask{Title: "Fetch URL", Detail: "https://example.com/a", Cut: true, Options: options}},
		"paths and the command that needs them": {permission("Access paths outside the workspace", "/etc/hosts\n\ncat /etc/hosts", "cat /etc/hosts"),
			Ask{Title: "Access paths outside the workspace", Detail: "/etc/hosts", Cut: true, Options: options}},
		"a file and its diff": {permission("Write file", "a.go\n\ndiff --git a/a.go b/a.go", ""),
			Ask{Title: "Write file", Detail: "a.go", Cut: true, Options: options}},
		"arguments of a tool":         {permission("Run MCP tool a/b", `{"path":"a"}`, ""), Ask{Title: "Run MCP tool a/b", Cut: true, Options: options}},
		"a decision with a long hint": {many, Ask{Title: "Run shell command", Detail: "go test ./...", Cut: true}},

		"a question":                 {question(colours), Ask{Title: "Which colour?", Choices: colours.Choices, Custom: true}},
		"more choices than fit":      {question(several), Ask{Title: "Which ones?", Choices: several.Choices[:6], MoreChoices: 2, Multiple: true}},
		"a long choice":              {question(second), Ask{Title: "Which one?", Choices: []string{"1"}, MoreChoices: 2}},
		"a question with a reason":   {form("", "The theme has two.", colours), Ask{Title: "Which colour?", Reason: "The theme has two.", Choices: colours.Choices, Custom: true}},
		"a question with a long one": {form("", long, colours), Ask{Title: "Which colour?", Reason: long[1:] + "…", Cut: true, Choices: colours.Choices, Custom: true}},
		"a question about a command": {computer, Ask{Title: "Run this command on your computer?", Cut: true, Choices: []string{"Run once"}}},
		"some questions":             {question(colours, several), Ask{Title: "Which colour?", Fields: 2}},
		"a form":                     {form("tracker", "Describe the fault\n\nAll of it.", colours, several), Ask{Title: "Describe the fault", Cut: true, Fields: 2}},
		"a form of a server":         {form("tracker", "Describe the fault", colours), Ask{Title: "Describe the fault", Fields: 1}},
		"a link":                     {link, Ask{Title: "Sign in to the tracker"}},
		"a password":                 {secret, Ask{Title: "Secret for TOKEN"}},
		"a plan": {agentapi.Interaction{ID: "r", Kind: agentapi.InteractionPlanReview, Title: "Plan ready", Detail: "All of the plan"},
			Ask{Title: "Plan ready"}},
	} {
		c.want.ID, c.want.Kind = c.ix.ID, c.ix.Kind
		if got := askOf(c.ix); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s:\n got %+v\nwant %+v", name, got, c.want)
		}
	}
}

// The pages get a summary when another request is the first, and none for a
// request that says the same again.
func TestSummaryFrameFollowsTheFirstRequest(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "the turn", func() bool { return mustSummary(t, m, sum.ID).State == StateWorking })
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	defer m.Unsubscribe(sub)
	next := func(step string) *Ask {
		t.Helper()
		var got SessionSummary
		noErr(t, json.Unmarshal(frameOf(t, sub, "session").data["session"], &got))
		if got.Ask == nil || got.Pending == 0 {
			t.Fatalf("%s: ask %+v, %d wait", step, got.Ask, got.Pending)
		}
		return got.Ask
	}
	conv.EmitInteraction(permissionRequest("p1"))
	if a := next("the first request"); a.ID != "p1" || len(a.Options) != 2 {
		t.Fatalf("first request = %+v", a)
	}
	conv.EmitInteraction(permissionRequest("p2"))
	if a := next("a second one that waits"); a.ID != "p1" {
		t.Fatalf("with a second one = %+v", a)
	}
	conv.EmitInteraction(permissionRequest("p1")) // the same again: no frame
	if _, err := m.Answer(sum.ID, "p1", agentapi.Answer{Decision: "allow"}); err != nil {
		t.Fatal(err)
	}
	// Both have the same words; only the ID tells which one is answered.
	if a := next("the second one"); a.ID != "p2" {
		t.Fatalf("after the first = %+v", a)
	}
}

// An answer from the list goes the way of one from the Thread, so it is refused
// for the same reasons.
func TestAnAnswerFromTheListIsRefusedAsInTheThread(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := ts.login(t, testHost)
	sum, conv := createSession(t, ts.m, ts.prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	ask := func(want string) *Ask {
		t.Helper()
		waitUntil(t, "request "+want, func() bool {
			a := mustSummary(t, ts.m, sum.ID).Ask
			return a != nil && a.ID == want
		})
		return mustSummary(t, ts.m, sum.ID).Ask
	}
	answer := func(code int, id, body string, opts ...reqOpt) {
		t.Helper()
		ts.want(t, code, http.MethodPost, "/api/sessions/"+sum.ID+"/interactions/"+id, body, opts...)
	}
	conv.EmitInteraction(permissionRequest("p1"))
	conv.EmitInteraction(permissionRequest("p2"))
	conv.EmitInteraction(permissionRequest("p3"))
	a := ask("p1")
	allow := fmt.Sprintf(`{"decision":%q}`, a.Options[0].ID)
	answer(http.StatusBadRequest, "p1", `{"decision":"all"}`, auth)
	answer(http.StatusOK, "p1", allow, auth)
	answer(http.StatusConflict, "p1", allow, auth)
	ask("p2")
	conv.SetRespondHook(func(context.Context, string, agentapi.Answer) error { return agentapi.ErrInteractionGone })
	answer(http.StatusGone, "p2", allow, auth)
	answer(http.StatusGone, "p2", allow, auth)
	conv.SetRespondHook(nil)
	ask("p3")
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/logout", "", auth)
	answer(http.StatusUnauthorized, "p3", allow)
	if ix := interactionOf(t, ts.m, sum.ID, "p3"); ix.State != agentapi.InteractionPending {
		t.Fatalf("answered after the sign-out: %+v", ix)
	}
}
