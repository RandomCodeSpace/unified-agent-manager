package web

import (
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// secretArgsCall is a uam_run_with_secret call with args; see secretCall.
func (f approvalFixture) secretArgsCall(t *testing.T, args secretArgs) (agentapi.Interaction, <-chan agentapi.HostToolResult) {
	t.Helper()
	args.Name, args.Reason = "FAKE_TOKEN", "The step needs a token."
	return f.secretCallOf(t, args)
}

func newSavedFixture(t *testing.T) (approvalFixture, *atomic.Int64) {
	t.Helper()
	f := newSecretFixture(t)
	start, passed := time.Now(), &atomic.Int64{}
	f.m.mu.Lock()
	f.m.now = func() time.Time { return start.Add(time.Duration(passed.Load())) }
	f.m.mu.Unlock()
	return f, passed
}

func giveSecret(t *testing.T, f approvalFixture, ix agentapi.Interaction, answer agentapi.Answer) {
	t.Helper()
	if _, err := f.m.Answer(f.s.id, ix.ID, answer); err != nil {
		t.Fatal(err)
	}
}

func typedSecret(quiet int) agentapi.Answer {
	return agentapi.Answer{Answers: [][]string{{testSecret}}, Keep: &agentapi.KeepSecret{QuietMinutes: quiet}}
}

const printSecret = `test ${#FAKE_TOKEN} = 20 && echo right`

// A saved value fills the next card of the same credential, and no place
// outside the memory has it. Another credential in the same variable asks.
func TestASavedSecretIsForOneCredential(t *testing.T) {
	t.Parallel()
	f, passed := newSavedFixture(t)
	ix, done := f.secretArgsCall(t, secretArgs{Command: printSecret, Credential: "npm  @acme"})
	if ix.Secret.Credential != "npm @acme" || ix.Secret.Saved != nil {
		t.Fatalf("first card = %+v", ix.Secret)
	}
	giveSecret(t, f, ix, typedSecret(0))
	if res := awaitResult(t, done); !strings.Contains(res.Text, "right") {
		t.Fatalf("first = %+v", res)
	}

	ix, done = f.secretArgsCall(t, secretArgs{Command: "echo other", Credential: "npm @other"})
	if ix.Secret.Saved != nil {
		t.Fatal("another credential in the same variable got the saved value")
	}
	if _, err := f.m.Answer(f.s.id, ix.ID, agentapi.Answer{Saved: true}); err == nil || !strings.Contains(err.Error(), savedGone) {
		t.Fatalf("a value that is not saved: %v", err)
	}
	giveSecret(t, f, ix, agentapi.Answer{Reject: true})
	awaitResult(t, done)

	ix, done = f.secretArgsCall(t, secretArgs{Command: printSecret + " again", Credential: "NPM @acme"})
	if ix.Secret.Saved == nil || ix.Secret.Saved.ID == "" || ix.Secret.Saved.Until.Sub(f.m.now()) != secretKept {
		t.Fatalf("second card = %+v", ix.Secret)
	}
	giveSecret(t, f, ix, agentapi.Answer{Saved: true})
	res := awaitResult(t, done)
	if !strings.Contains(res.Text, "right again") {
		t.Fatalf("with the saved value = %+v", res)
	}
	var sense struct {
		Saved []string `json:"saved_credentials"`
	}
	uamReadJSON(t, f.conv, `{"op":"sense"}`, &sense)
	if len(sense.Saved) != 1 || sense.Saved[0] != "npm @acme" {
		t.Fatalf("sense = %+v", sense)
	}
	noErr(t, f.m.flush())
	shown, err := json.Marshal([]any{detail(t, f.m, f.s.id), f.m.SavedSecrets()})
	noErr(t, err)
	for where, text := range map[string]string{"result": res.Text, "state file": onDisk(t, f.m.store), "browser": string(shown)} {
		for _, form := range secretForms(testSecret) {
			if strings.Contains(text, form) {
				t.Errorf("the %s holds the secret as %q", where, form)
			}
		}
	}

	// Its use does not make it last longer.
	passed.Store(int64(secretKept))
	ix, done = f.secretArgsCall(t, secretArgs{Command: printSecret, Credential: "npm @acme"})
	if ix.Secret.Saved != nil || len(f.m.SavedSecrets()) != 0 {
		t.Fatalf("after a day = %+v", ix.Secret)
	}
	giveSecret(t, f, ix, agentapi.Answer{Reject: true})
	awaitResult(t, done)
}

// In the time without a question only the same command gets the value by
// itself, and a failed one ends it.
func TestACommandRunsWithoutAQuestion(t *testing.T) {
	t.Parallel()
	f, passed := newSavedFixture(t)
	command := `test ! -e fail && echo ran`
	ix, done := f.secretArgsCall(t, secretArgs{Command: command, Credential: "npm"})
	if _, err := f.m.Answer(f.s.id, ix.ID, typedSecret(7)); err == nil {
		t.Fatal("any number of minutes was taken")
	}
	giveSecret(t, f, ix, typedSecret(60))
	awaitResult(t, done)

	runs := func(want string) {
		t.Helper()
		ix, done := f.secretArgsCall(t, secretArgs{Command: command, Credential: "npm"})
		if ix.ID != "" {
			t.Fatal("the same command asked")
		}
		if res := awaitResult(t, done); !strings.Contains(res.Text, want) {
			t.Fatalf("result = %+v", res)
		}
	}
	asks := func(args secretArgs, saved bool) {
		t.Helper()
		args.Credential = "npm"
		ix, done := f.secretArgsCall(t, args)
		if ix.ID == "" || (ix.Secret.Saved != nil) != saved || ix.Secret.Another == saved {
			t.Fatalf("card = %+v, %+v", ix, ix.Secret)
		}
		giveSecret(t, f, ix, agentapi.Answer{Reject: true})
		awaitResult(t, done)
	}
	runs("ran")
	// The same command uses the value in another way through another variable.
	f.m.mu.Lock()
	ask := agentapi.Interaction{Secret: &agentapi.SecretRequest{Name: "HTTPS_PROXY", Credential: "npm", Command: command, Cwd: f.s.workdir, Input: agentapi.SecretInputSecret}}
	if _, ok := f.m.quietSecretLocked(f.s, ask); ok {
		t.Error("another variable got the value without a question")
	}
	ask.Secret.Name = "FAKE_TOKEN"
	f.s.stop.ownerSeq = 1
	if _, ok := f.m.quietSecretLocked(f.s, ask); ok {
		t.Error("a stopped Thread got the value without a question")
	}
	f.s.stop.ownerSeq = 0
	f.m.mu.Unlock()
	if rows := f.m.SavedSecrets(); len(rows) != 1 || rows[0].Name != "npm" || rows[0].ProjectID != f.s.projectID || rows[0].QuietUntil.Sub(f.m.now()) != time.Hour {
		t.Fatalf("rows = %+v", rows)
	}
	asks(secretArgs{Command: command + " # more"}, true)
	runs("ran")
	asks(secretArgs{Command: command + " # new", Another: true}, false)
	passed.Store(int64(time.Hour))
	asks(secretArgs{Command: command}, true)
}

func TestAFailedCommandAsksAgain(t *testing.T) {
	t.Parallel()
	f, _ := newSavedFixture(t)
	const command = `if test -e ran; then exit 4; fi; touch ran`
	ix, done := f.secretArgsCall(t, secretArgs{Command: command, Credential: "npm"})
	giveSecret(t, f, ix, typedSecret(1440))
	awaitResult(t, done)
	ix, done = f.secretArgsCall(t, secretArgs{Command: command, Credential: "npm"})
	if res := awaitResult(t, done); ix.ID != "" || !res.Failed || !strings.Contains(res.Text, "another set to true") {
		t.Fatalf("failed = %+v", res)
	}
	ix, done = f.secretArgsCall(t, secretArgs{Command: command, Credential: "npm"})
	if ix.ID == "" || ix.Secret.Saved == nil || ix.Secret.Saved.UsedAt.IsZero() {
		t.Fatalf("after a failure = %+v", ix.Secret)
	}
	// Forgetting it empties the card that waits; another value is not kept.
	noErr(t, f.m.ForgetSecret(ix.Secret.Saved.ID))
	if now := detail(t, f.m, f.s.id).Interactions; now[len(now)-1].Secret.Saved != nil {
		t.Fatal("the card still offers the value")
	}
	if err := f.m.ForgetSecret(ix.Secret.Saved.ID); err == nil {
		t.Fatal("forgotten twice")
	}
	giveSecret(t, f, ix, agentapi.Answer{Answers: [][]string{{testSecret}}})
	awaitResult(t, done)
	if rows := f.m.SavedSecrets(); len(rows) != 0 {
		t.Fatalf("rows = %+v", rows)
	}
}

// A password prompt of git gets the value by itself once; a second prompt soon
// after goes to the owner, as the value can be wrong.
func TestASavedPasswordOfAProgram(t *testing.T) {
	t.Parallel()
	f, passed := newSavedFixture(t)
	prompt := func(id, text, command string, change func(*agentapi.SecretRequest)) agentapi.Interaction {
		t.Helper()
		req := &agentapi.SecretRequest{Program: "git", Command: command, Cwd: "/w", Input: agentapi.SecretInputSecret}
		if change != nil {
			change(req)
		}
		f.conv.EmitInteraction(agentapi.Interaction{ID: id, Kind: agentapi.InteractionQuestion, State: agentapi.InteractionPending, Questions: []agentapi.Question{{Text: text, Custom: true}}, Secret: req})
		f.m.mu.Lock()
		defer f.m.mu.Unlock()
		return f.s.asks.index[id].public()
	}
	const host = "Password for 'https://dev@git.example.org':"
	giveSecret(t, f, prompt("p1", host, "git push", nil), typedSecret(240))
	passed.Add(int64(2 * time.Minute))
	if ix := prompt("p2", host, "git push", nil); !ix.Auto && ix.State == agentapi.InteractionPending {
		t.Fatalf("the same command asked: %+v", ix)
	}
	waitUntil(t, "the saved answer", func() bool {
		f.m.mu.Lock()
		defer f.m.mu.Unlock()
		ix := f.s.asks.index["p2"]
		return ix.State == agentapi.InteractionAnswered && ix.Resolution == savedResolution
	})
	if got := f.conv.Responds(); len(got) != 2 || got[1].Answer.Answers[0][0] != testSecret {
		t.Fatalf("answers = %d", len(got))
	}
	for id, ix := range map[string]agentapi.Interaction{
		"again at once":   prompt("p3", host, "git push", nil),
		"another command": prompt("p4", host, "git push --tags", nil),
		"not exact":       prompt("p5", host, "git push", func(r *agentapi.SecretRequest) { r.Inexact = true }),
	} {
		if ix.Auto || ix.Secret.Saved == nil {
			t.Errorf("%s: %+v, %+v", id, ix, ix.Secret)
		}
	}
	if ix := prompt("p6", "Password for 'https://dev@other.example.org':", "git push", nil); ix.Secret.Saved != nil {
		t.Error("another server got the saved value")
	}
	yes := prompt("p7", "Continue?", "ssh x", func(r *agentapi.SecretRequest) { r.Input = agentapi.SecretInputConfirm })
	if _, err := f.m.Answer(f.s.id, yes.ID, agentapi.Answer{Answers: [][]string{{"yes"}}, Keep: &agentapi.KeepSecret{}}); err == nil {
		t.Error("a yes was saved")
	}
	// Another Project has its own values, and a removed one takes its with it.
	f.m.mu.Lock()
	defer f.m.mu.Unlock()
	elsewhere := &webSession{id: "elsewhere", projectID: "another"}
	ask := agentapi.Interaction{State: agentapi.InteractionPending, Questions: []agentapi.Question{{Text: host}}, Secret: &agentapi.SecretRequest{Program: "git", Command: "git push", Input: agentapi.SecretInputSecret}}
	if f.m.showSavedLocked(elsewhere, &ask); ask.Secret.Saved != nil {
		t.Error("another Project got the saved value")
	}
	f.m.forgetProjectSecretsLocked(f.s.projectID)
	if len(f.m.savedSecrets) != 0 {
		t.Error("the values of a removed Project stay")
	}
}

// What says that a password of a program is wrong ends its time without a
// question: a failed call, its words in a pipe that ends well, a second prompt
// and the owner's Decline.
func TestARefusedPasswordAsksAgain(t *testing.T) {
	t.Parallel()
	one := 1
	for name, ends := range map[string]func(f approvalFixture, prompt func() agentapi.Interaction){
		"failed call": func(f approvalFixture, _ func() agentapi.Interaction) {
			f.conv.EmitItem(agentapi.Item{ID: "t", Kind: agentapi.ItemTool, Time: f.m.now().Add(-time.Second), Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolCompleted, ExitCode: &one}})
		},
		"its words": func(f approvalFixture, _ func() agentapi.Interaction) {
			f.conv.EmitItem(agentapi.Item{ID: "t", Kind: agentapi.ItemTool, Time: f.m.now().Add(time.Second), Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolCompleted, Output: "remote: HTTP Basic: Access denied\nfatal: Authentication failed for 'https://x'"}})
		},
		"second prompt": func(_ approvalFixture, prompt func() agentapi.Interaction) { prompt() },
		"decline": func(f approvalFixture, prompt func() agentapi.Interaction) {
			ix := prompt()
			giveSecret(t, f, ix, agentapi.Answer{Reject: true})
		},
	} {
		t.Run(name, func(t *testing.T) {
			f, passed := newSavedFixture(t)
			n := 0
			prompt := func() agentapi.Interaction {
				n++
				id := "p" + string(rune('0'+n))
				f.conv.EmitInteraction(agentapi.Interaction{ID: id, Kind: agentapi.InteractionQuestion, State: agentapi.InteractionPending, Questions: []agentapi.Question{{Text: "Password for 'https://x':", Custom: true}},
					Secret: &agentapi.SecretRequest{Program: "git", Command: "git push", Cwd: "/w", Input: agentapi.SecretInputSecret}})
				f.m.mu.Lock()
				defer f.m.mu.Unlock()
				return f.s.asks.index[id].public()
			}
			giveSecret(t, f, prompt(), typedSecret(240))
			passed.Add(int64(2 * time.Second))
			quiet := func() bool { return !f.m.SavedSecrets()[0].QuietUntil.IsZero() }
			f.conv.EmitItem(agentapi.Item{ID: "ok", Kind: agentapi.ItemTool, Time: f.m.now(), Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolCompleted, Output: "Everything up-to-date"}})
			if !quiet() {
				t.Fatal("a good call ended it")
			}
			if name == "failed call" {
				passed.Add(-int64(2 * time.Second)) // the call started before the prompt
			}
			ends(f, prompt)
			if quiet() {
				t.Fatal("the next one gets the value without a question")
			}
			passed.Add(int64(time.Hour))
			if ix := prompt(); ix.Auto || ix.Secret.Saved == nil {
				t.Fatalf("an hour later = %+v", ix)
			}
		})
	}
}
