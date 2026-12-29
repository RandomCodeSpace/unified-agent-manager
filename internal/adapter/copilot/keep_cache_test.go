package copilot

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// waiting is a conversation whose main agent ended its turn and waits for
// agent-1, on a fake clock. Its cache lives for life after each model call.
type waiting struct {
	webHarness
	t      *testing.T
	c      *conversation
	life   time.Duration
	allow  bool
	counts map[string]int
	n      int // the model calls and turns so far, for the IDs
	from   int // the sink's length when the wait began
	aborts int // the aborts the test expects
}

// waits runs f with a conversation that waits. No abort goes that the test does
// not expect: one also ends the subagents (Copilot CLI 1.0.129).
func waits(t *testing.T, f func(t *testing.T, w *waiting)) {
	t.Helper()
	synctest.Test(t, func(t *testing.T) {
		w := newWaiting(t)
		w.delegate()
		f(t, w)
		synctest.Wait()
		if n := w.fs.abortCount(); n != w.aborts {
			t.Fatalf("aborts = %d, want %d", n, w.aborts)
		}
	})
}

func newWaiting(t *testing.T) *waiting {
	w := &waiting{webHarness: openWeb(t), t: t, life: 5 * time.Minute, allow: true, counts: map[string]int{}}
	w.c = w.conv.(*conversation)
	w.c.mu.Lock()
	w.c.execution = &agentapi.ExecutionState{Mode: "interactive", Known: true}
	w.c.hooks.KeepCache = func() bool { return w.allow }
	w.c.hooks.Count = func(name string) { w.counts[name]++ }
	w.c.mu.Unlock()
	return w
}

// allows sets the host's answer.
func (w *waiting) allows(yes bool) {
	w.c.mu.Lock()
	defer w.c.mu.Unlock()
	w.allow = yes
}

// on delivers a main-agent event at the clock's time.
func (w *waiting) on(data rpc.SessionEventData) {
	w.n++
	e := ev(fmt.Sprintf("e%d", w.n), data)
	e.Timestamp = time.Now()
	w.fs.onEvent(e)
}

// call is a main-agent model call that reads cached of 50,000 tokens.
func (w *waiting) call(cached int64) {
	expires := time.Now().Add(w.life)
	w.on(&rpc.AssistantUsageData{Model: "claude-x", InputTokens: option(int64(50_000)), CacheReadTokens: &cached, CacheExpiresAt: &expires})
}

// delegate is a turn that starts agent-1 in the background and ends.
func (w *waiting) delegate() {
	w.t.Helper()
	mustOK(w.t, w.conv.Send(context.Background(), agentapi.Prompt{Text: "delegate"}))
	w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
	w.on(&rpc.SessionUsageInfoData{CurrentTokens: 50_000, TokenLimit: 200_000})
	w.fs.onEvent(agentEv("start", "agent-1", &rpc.SubagentStartedData{ToolCallID: "call_1", ExecutionMode: copilot.String("background")}))
	w.call(40_000)
	w.on(&rpc.AssistantIdleData{})
	w.from = len(w.sink.all())
}

func (w *waiting) subagentEnds() {
	w.fs.onEvent(agentEv("done", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "call_1"}))
}

func (w *waiting) news() {
	w.on(&rpc.SystemNotificationData{Content: "<system_notification>done</system_notification>", Kind: &rpc.SystemNotificationAgentCompleted{AgentID: "agent-1", AgentType: "task", Status: rpc.SystemNotificationAgentCompletedStatusCompleted}})
}

// sent is how many messages went, the first prompt left out.
func (w *waiting) sent() int { return len(w.fs.sentMessages()) - 1 }

// sleep passes d and lets what is due then finish.
func sleep(d time.Duration) {
	time.Sleep(d)
	synctest.Wait()
}

// due passes the time to the next message, and wants it to go.
func (w *waiting) due() {
	w.t.Helper()
	before := w.sent()
	sleep(w.life - keepLead)
	if got := w.sent(); got != before+1 {
		w.t.Fatalf("messages = %d, want %d", got, before+1)
	}
}

func (w *waiting) taken(delivery rpc.UserMessageDelivery) {
	w.on(&rpc.UserMessageData{Content: keptNote, Source: option(keepSource), Delivery: &delivery, MessageID: option(fmt.Sprintf("keep-%d", w.n))})
}

func (w *waiting) message(text string, tools ...rpc.AssistantMessageToolRequest) {
	w.on(&rpc.AssistantMessageData{Content: text, MessageID: fmt.Sprintf("m-%d", w.n), ReasoningText: option("a thought"), ToolRequests: tools})
}

// ok is the answer to the message, as Copilot reports it, to its end.
func (w *waiting) ok() {
	w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
	w.on(&rpc.AssistantIntentData{Intent: "Answering"})
	w.on(&rpc.AssistantReasoningDeltaData{ReasoningID: "r", DeltaContent: "a thought"})
	w.on(&rpc.AssistantReasoningData{ReasoningID: "r", Content: "a thought"})
	w.on(&rpc.AssistantMessageDeltaData{MessageID: "m", DeltaContent: "ok"})
	w.call(49_900)
	w.message("ok")
	w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
	w.on(&rpc.AssistantIdleData{})
}

// keeps is one whole silent turn, when it is due.
func (w *waiting) keeps() {
	w.t.Helper()
	w.due()
	w.taken(rpc.UserMessageDeliveryIdle)
	w.ok()
	synctest.Wait()
}

// said are the main agent's items of evs, and the changes of the turn's state,
// in order.
func said(evs []agentapi.Event) []string {
	var out []string
	var state agentapi.TurnState
	for _, e := range evs {
		switch {
		case e.Kind == agentapi.EventTurn:
			if e.Turn.State != state {
				state = e.Turn.State
				out = append(out, string(state))
			}
		case e.Kind == agentapi.EventItem && e.Item.KeptCache:
			out = append(out, "note")
		case e.Kind == agentapi.EventItem && e.Item.Kind == agentapi.ItemAssistant, e.Kind == agentapi.EventItem && e.Item.Kind == agentapi.ItemUser:
			out = append(out, string(e.Item.Kind)+":"+e.Item.Text)
		case e.Kind == agentapi.EventDelta:
			out = append(out, "delta:"+e.Delta.Text)
		}
	}
	return out
}

func (w *waiting) wants(want ...string) {
	w.t.Helper()
	synctest.Wait()
	if got := said(w.sink.all()[w.from:]); !slices.Equal(got, want) {
		w.t.Fatalf("since the wait began: %q, want %q", got, want)
	}
}

func (w *waiting) silent() *silentTurn {
	w.c.mu.Lock()
	defer w.c.mu.Unlock()
	return w.c.keep.turn
}

// A message goes 45 seconds before the cache expires. The host hears nothing
// of its turn but the usage and one note, and the next one follows the new
// expiry.
func TestKeepCacheSendsOneSmallMessageBeforeTheExpiry(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		sleep(w.life - keepLead - time.Second)
		if w.sent() != 0 {
			t.Fatal("the message went too soon")
		}
		sleep(time.Second)
		if w.sent() != 1 {
			t.Fatal("no message 45 seconds before the expiry")
		}
		msg := w.fs.sentMessages()[1]
		if msg.Prompt != keepPrompt || msg.Source != keepSource || msg.DisplayPrompt != "UAM kept the cache active" || msg.Mode != "" {
			t.Fatalf("message = %+v", msg)
		}
		w.taken(rpc.UserMessageDeliveryIdle)
		w.ok()
		w.on(&rpc.SessionIdleData{})
		kinds := map[agentapi.EventKind]bool{}
		for _, e := range w.sink.all()[w.from:] {
			kinds[e.Kind] = true
		}
		delete(kinds, agentapi.EventModelUsage)
		if want := map[agentapi.EventKind]bool{agentapi.EventItem: true, agentapi.EventTokens: true, agentapi.EventContext: true}; !maps.Equal(kinds, want) {
			t.Fatalf("events of the silent turn = %v", kinds)
		}
		w.wants("note")
		w.keeps()
		w.wants("note", "note")
		if !maps.Equal(w.counts, map[string]int{"keep_cache_sent": 2, "keep_cache_waits": 1}) {
			t.Fatalf("counts = %v", w.counts)
		}
	})
}

// The lead is at most a quarter of the cache's life.
func TestKeepCacheLeadsByAQuarterOfAShortLife(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		w := newWaiting(t)
		w.life = 20 * time.Second
		w.delegate()
		sleep(15*time.Second - time.Millisecond)
		if w.sent() != 0 {
			t.Fatal("the message went too soon")
		}
		if sleep(time.Millisecond); w.sent() != 1 {
			t.Fatal("no message a quarter of the life before the expiry")
		}
	})
}

// Nothing goes for a cache that expired while something held the message, as
// when the machine slept.
func TestKeepCacheSendsNothingAfterTheExpiry(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.allows(false)
		sleep(w.life)
		w.allows(true)
		if sleep(time.Hour); w.sent() != 0 {
			t.Fatal("a message went for an expired cache")
		}
	})
	waits(t, func(t *testing.T, w *waiting) {
		// A timer that comes late.
		w.c.mu.Lock()
		w.c.keep.expires = time.Now()
		w.c.mu.Unlock()
		if sleep(time.Hour); w.sent() != 0 {
			t.Fatal("a late timer sent a message")
		}
	})
}

// Nor does one go when less than half of the 45 seconds is left: it could
// come too late.
func TestKeepCacheSendsNothingShortlyBeforeTheExpiry(t *testing.T) {
	for left, want := range map[time.Duration]int{25 * time.Second: 1, 20 * time.Second: 0} {
		t.Run(left.String(), func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.allows(false)
				sleep(w.life - left - time.Second)
				w.allows(true)
				if sleep(time.Minute); w.sent() != want {
					t.Fatalf("messages = %d, want %d", w.sent(), want)
				}
			})
		})
	}
}

// What holds the message, and that it goes when that ends before the expiry.
func TestKeepCacheLooksAtEverythingBeforeItSends(t *testing.T) {
	for name, hold := range map[string]func(w *waiting) (release func()){
		"the host": func(w *waiting) func() {
			w.allow = false
			return func() { w.allow = true }
		},
		"a prompt on its way": func(w *waiting) func() {
			w.c.sending++
			return func() { w.c.sending-- }
		},
		"a steer on its way": func(w *waiting) func() {
			w.c.steering++
			return func() { w.c.steering-- }
		},
		"a compaction": func(w *waiting) func() {
			w.c.compaction = compactionBlocking
			return func() { w.c.compaction = compactionNone }
		},
		"a Stop": func(w *waiting) func() {
			w.c.stopping = &stopWatch{idles: w.c.idles, timer: time.NewTimer(time.Hour)}
			return func() { w.c.stopping = nil }
		},
		"autopilot": func(w *waiting) func() {
			w.c.execution = &agentapi.ExecutionState{Mode: "autopilot", Known: true}
			return func() { w.c.execution = &agentapi.ExecutionState{Mode: "interactive", Known: true} }
		},
		"a mode not known": func(w *waiting) func() {
			w.c.execution = nil
			return func() { w.c.execution = &agentapi.ExecutionState{Mode: "interactive", Known: true} }
		},
		"a small context": func(w *waiting) func() {
			w.c.usage.Used = keepContext - 1
			return func() { w.c.usage.Used = keepContext }
		},
		"Fusion": func(w *waiting) func() {
			w.c.selected = fusionModel
			return func() { w.c.selected = "" }
		},
		"no subagent": func(w *waiting) func() {
			w.c.subs.byID["agent-1"].Status = agentapi.SubagentIdle
			return func() { w.c.subs.byID["agent-1"].Status = agentapi.SubagentRunning }
		},
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.c.mu.Lock()
				release := hold(w)
				w.c.mu.Unlock()
				if sleep(w.life - keepLead + time.Second); w.sent() != 0 {
					t.Fatal("the message went all the same")
				}
				w.c.mu.Lock()
				release()
				w.c.mu.Unlock()
				if sleep(keepAgain); w.sent() != 1 {
					t.Fatalf("messages after the hold = %d", w.sent())
				}
			})
		})
	}
	for name, end := range map[string]func(w *waiting){
		"a turn":  func(w *waiting) { mustOK(w.t, w.conv.Send(context.Background(), agentapi.Prompt{Text: "more"})) },
		"a close": func(w *waiting) { mustOK(w.t, w.conv.Close(context.Background())) },
		"a switch of the model": func(w *waiting) {
			mustOK(w.t, w.conv.SetModel(context.Background(), "other", "", "default"))
			// A report without a model call does not bring the old expiry back.
			w.on(&rpc.SessionUsageInfoData{CurrentTokens: 50_000, TokenLimit: 200_000})
		},
		"a change of the model by Copilot": func(w *waiting) {
			w.on(&rpc.SessionModelChangeData{NewModel: "other"})
			w.on(&rpc.SessionUsageInfoData{CurrentTokens: 50_000, TokenLimit: 200_000})
		},
		"no time reported": func(w *waiting) {
			w.on(&rpc.AssistantUsageData{Model: "claude-x", InputTokens: option(int64(50_000)), CacheReadTokens: option(int64(49_000))})
		},
		"an own model": func(w *waiting) {
			expires := time.Now().Add(w.life)
			w.on(&rpc.AssistantUsageData{Model: "own/model", IsByok: copilot.Bool(true), InputTokens: option(int64(50_000)), CacheExpiresAt: &expires})
		},
		"a compaction that ended": func(w *waiting) {
			w.on(&rpc.SessionCompactionStartData{})
			w.on(&rpc.SessionCompactionCompleteData{Success: true, PostCompactionTokens: option(int64(45_000))})
			w.on(&rpc.SessionUsageInfoData{CurrentTokens: 45_000, TokenLimit: 200_000})
		},
		"no hook": func(w *waiting) {
			w.c.mu.Lock()
			w.c.hooks.KeepCache = nil
			w.c.armKeepLocked()
			w.c.mu.Unlock()
		},
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				end(w)
				before := w.sent()
				if sleep(w.life); w.sent() != before {
					t.Fatal("the message went all the same")
				}
			})
		})
	}
}

// prompt is a whole turn of the main agent that a message of source starts, ""
// for the owner's.
func (w *waiting) prompt(source string) {
	d := &rpc.UserMessageData{Content: "go on", Delivery: option(rpc.UserMessageDeliveryIdle), MessageID: option(fmt.Sprintf("p-%d", w.n))}
	if source != "" {
		d.Source = &source
	}
	w.on(d)
	w.turn()
}

func (w *waiting) turn() { w.answers("I wait.") }

// answers is the last model call of a turn, to its end. Copilot reports what the
// call takes, a steer or the news of a subagent, some 10 ms after its start.
func (w *waiting) answers(text string, takes ...func()) {
	w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
	w.takes(text, takes...)
}

func (w *waiting) takes(text string, takes ...func()) {
	for _, take := range takes {
		time.Sleep(10 * time.Millisecond)
		take()
	}
	w.call(49_000)
	w.message(text)
	w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
	w.on(&rpc.AssistantIdleData{})
}

// Twenty messages, then the cache may go. Only news for the main agent starts
// the count again, not any turn.
func TestKeepCacheGivesUpAfterTwentyMessages(t *testing.T) {
	for name, tc := range map[string]struct {
		turn  func(w *waiting)
		again bool
	}{
		"the owner's message":         {func(w *waiting) { w.prompt("") }, true},
		"news of a subagent":          {func(w *waiting) { w.news(); w.turn() }, true},
		"a schedule of Copilot's":     {func(w *waiting) { w.prompt("schedule-1") }, false},
		"a turn Copilot began itself": {(*waiting).turn, false},
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				for range 7 {
					w.keeps()
				}
				tc.turn(w)
				want := 20
				if tc.again {
					want = 27
				}
				for range want - 7 {
					w.keeps()
				}
				if sleep(time.Hour); w.sent() != want {
					t.Fatalf("messages = %d, want %d", w.sent(), want)
				}
				if w.counts["keep_cache_sent"] != want || w.counts["keep_cache_gave_up"] != 1 {
					t.Fatalf("counts = %v", w.counts)
				}
				w.prompt("")
				w.keeps()
			})
		})
	}
}

// The notes that wait for the main agent do not go to the silent message, and
// uam's own item says nothing to the turn's accounts.
func TestKeepCacheMessageTakesNoNotesAndIsNoPrompt(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.on(&rpc.UserMessageData{Content: "delegate", MessageID: option("owner"), Delivery: option(rpc.UserMessageDeliverySteering)})
		w.c.mu.Lock()
		w.c.turnChangeUser = "owner"
		w.c.mu.Unlock()
		given := 0
		w.c.hooks.Prompt = func(context.Context) string { given++; return "uam place: moved" }
		if out, err := w.c.userPromptSubmitted(copilot.UserPromptSubmittedHookInput{Prompt: keepPrompt}, copilot.HookInvocation{}); out != nil || err != nil || given != 0 {
			t.Fatalf("notes for the silent message = %+v, %v", out, err)
		}
		w.keeps()
		w.c.mu.Lock()
		user, prompt := w.c.turnChangeUser, w.c.tr.completions.users[""]
		w.c.mu.Unlock()
		if user != "owner" || strings.HasPrefix(prompt, "keep-") {
			t.Fatalf("the turn's message became %q, the receipt's %q", user, prompt)
		}
		if out, _ := w.c.userPromptSubmitted(copilot.UserPromptSubmittedHookInput{Prompt: "next"}, copilot.HookInvocation{}); out == nil || given != 1 {
			t.Fatalf("notes for the next prompt = %+v", out)
		}
	})
}

// Copilot can report the answer of one model call in several messages, the
// first with no text. They are one answer, and the wait goes on.
func TestSilentAnswerInParts(t *testing.T) {
	for _, parts := range [][]string{{"", "ok"}, {"ok", ""}, {"ok", "."}, {"Okay.", " I wait."}} {
		t.Run(strings.Join(parts, "|"), func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.asked()
				w.call(49_900)
				for i, part := range parts {
					w.on(&rpc.AssistantMessageData{Content: part, MessageID: fmt.Sprintf("part-%d", i), ChunkIndex: option(int64(i)), ChunkCount: option(int64(len(parts))), ReasoningText: option("a thought")})
				}
				w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
				w.on(&rpc.AssistantIdleData{})
				w.wants("note")
				w.keeps()
			})
		})
	}
}

// A silent turn becomes a real one when something real happens in it.
func TestSilentTurnBecomesReal(t *testing.T) {
	t.Run("a tool", func(t *testing.T) {
		waits(t, func(t *testing.T, w *waiting) {
			w.due()
			w.taken(rpc.UserMessageDeliveryIdle)
			w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
			w.message("I look first.", rpc.AssistantMessageToolRequest{ToolCallID: "c", Name: "view"})
			w.on(&rpc.ToolExecutionStartData{ToolCallID: "c", ToolName: "view"})
			w.on(&rpc.ToolExecutionCompleteData{ToolCallID: "c", Success: true})
			w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
			w.on(&rpc.AssistantTurnStartData{TurnID: "1"})
			w.call(49_900)
			w.message("done")
			w.on(&rpc.AssistantIdleData{})
			w.wants("working", "note", "assistant:I look first.", "assistant:done", "completed")
			if sleep(time.Hour); w.sent() != 1 { // the next one could do the same
				t.Fatalf("messages = %d: the wait did not end", w.sent())
			}
		})
	})
	// A useful answer is never hidden, also when it comes in parts.
	for name, parts := range map[string][]string{
		"another answer":              {"The build is broken, look at it."},
		"a long ok":                   {"ok, but the build is broken, look at it now."},
		"another answer in two parts": {"ok", "but the build is broken, look at it now."},
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.asked()
				w.call(49_900)
				want := []string{"working", "note"}
				if len(parts) > 1 {
					want = []string{"note", "working"}
				}
				for _, part := range parts {
					w.message(part)
					want = append(want, "assistant:"+part)
				}
				w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
				w.on(&rpc.AssistantIdleData{})
				if sleep(time.Hour); w.sent() != 1 {
					t.Fatalf("messages = %d: the wait did not end", w.sent())
				}
				w.wants(append(want, "completed")...)
			})
		})
	}
	// Race 3: the silent call takes the news of a subagent, or a steer, and its
	// answer is about that, also one that begins as uam asked.
	steer := func(w *waiting) func() {
		return func() { w.steered("Stop the second one.", rpc.UserMessageDeliverySteering) }
	}
	for name, tc := range map[string]struct {
		run  func(w *waiting)
		want []string
	}{
		"news": {func(w *waiting) {
			w.subagentEnds()
			w.answers("OK, it found 3 files.", w.news)
		}, []string{"working", "note", "assistant:OK, it found 3 files.", "completed"}},
		"a steer": {func(w *waiting) { w.answers("OK, I stop the second one.", steer(w)) },
			[]string{"working", "user:Stop the second one.", "note", "assistant:OK, I stop the second one.", "completed"}},
		"a steer that the next call takes": {func(w *waiting) {
			w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
			w.message("ok")
			w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
			w.answers("OK, I stop the second one.", steer(w))
		}, []string{"note", "working", "user:Stop the second one.", "assistant:OK, I stop the second one.", "completed"}},
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.due()
				w.taken(rpc.UserMessageDeliveryIdle)
				tc.run(w)
				sleep(time.Minute)
				w.wants(tc.want...)
			})
		})
	}
	t.Run("news before the message", func(t *testing.T) {
		waits(t, func(t *testing.T, w *waiting) {
			w.due()
			w.news()
			w.taken(rpc.UserMessageDeliveryIdle)
			w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
			w.message("The subagent found 3 files.")
			w.on(&rpc.AssistantIdleData{})
			w.wants("working", "note", "assistant:The subagent found 3 files.", "completed")
		})
	})
}

// News that a turn took is answered with that turn: the silent turn after it is
// a silent one.
func TestSilentTurnAfterATurnThatTookNews(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.answers("It is done.", w.news)
		w.keeps()
		w.wants("working", "assistant:It is done.", "completed", "note")
	})
}

// Race 1: Copilot starts the wake-up turn first and holds the silent message.
// The wake-up is an ordinary turn, and the message starts no second one.
func TestWakeUpBeforeTheSilentMessage(t *testing.T) {
	for _, idle := range []bool{true, false} {
		t.Run(fmt.Sprintf("idle between the two %v", idle), func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.due()
				w.subagentEnds()
				w.news()
				w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
				if w.silent() != nil {
					t.Fatal("the wake-up runs as a silent turn")
				}
				w.message("The subagent is done.")
				if idle {
					w.on(&rpc.AssistantIdleData{})
				}
				w.taken(rpc.UserMessageDeliveryQueued)
				w.ok()
				sleep(time.Minute)
				if w.silent() != nil {
					t.Fatal("the silent turn did not end")
				}
				want := []string{"working", "assistant:The subagent is done.", "completed", "note"}
				if !idle {
					want = []string{"working", "assistant:The subagent is done.", "note", "completed"}
				}
				w.wants(want...)
			})
		})
	}
}

// Race 2: a subagent ends while the silent turn runs. The thread works from
// then on, the end of the silent turn does not end that, and it finishes once.
func TestSubagentEndsDuringTheSilentTurn(t *testing.T) {
	for _, tc := range []struct {
		early bool // before Copilot took the message
		slow  time.Duration
	}{{false, 0}, {true, 0}, {false, 30 * time.Second}} {
		slow := tc.slow
		t.Run(fmt.Sprintf("early %v, %v", tc.early, slow), func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.due()
				if tc.early {
					w.subagentEnds()
				}
				w.taken(rpc.UserMessageDeliveryIdle)
				w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
				if !tc.early {
					w.subagentEnds()
				}
				w.wants("working")
				sleep(slow) // longer than wakeGrace: the silent turn comes first
				w.message("ok")
				w.on(&rpc.AssistantIdleData{})
				w.on(&rpc.SessionIdleData{})
				w.wants("working", "note")
				w.news()
				w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
				w.message("The subagent is done.")
				w.on(&rpc.AssistantIdleData{})
				sleep(time.Minute)
				w.wants("working", "note", "assistant:The subagent is done.", "completed")
			})
		})
	}
	// The silent call fails: that is not the end of the wake-up.
	waits(t, func(t *testing.T, w *waiting) {
		w.asked()
		w.subagentEnds()
		w.on(&rpc.SessionErrorData{ErrorType: "query", Message: "the model is gone"})
		w.on(&rpc.AssistantIdleData{})
		w.wants("working")
		w.news()
		w.turn()
		w.wants("working", "assistant:I wait.", "completed")
	})
	// Copilot never starts the wake-up: the turn that shows ends, as without
	// the feature.
	waits(t, func(t *testing.T, w *waiting) {
		w.due()
		w.taken(rpc.UserMessageDeliveryIdle)
		w.subagentEnds()
		w.ok()
		sleep(wakeGrace - time.Second)
		w.wants("working", "note")
		sleep(time.Second)
		w.wants("working", "note", "completed")
	})
}

// Race 4: a subagent fails during the silent turn. Copilot tells the main agent
// after that turn, so the thread works until then, as for a result. When
// Copilot tells nothing, the thread ends as after any other.
func TestSubagentFailsDuringTheSilentTurn(t *testing.T) {
	fails := func(w *waiting) {
		w.asked()
		w.fs.onEvent(agentEv("failed", "agent-1", &rpc.SubagentFailedData{ToolCallID: "call_1", Error: "gone"}))
		if sa := w.sink.subagent("agent-1"); sa.Status != agentapi.SubagentFailed {
			w.t.Fatalf("subagent = %+v", sa)
		}
		w.wants("working")
		sleep(30 * time.Second)
		w.takes("ok")
	}
	waits(t, func(t *testing.T, w *waiting) {
		fails(w)
		w.news()
		w.answers("The subagent failed.")
		sleep(time.Minute)
		w.wants("working", "note", "assistant:The subagent failed.", "completed")
	})
	waits(t, func(t *testing.T, w *waiting) {
		fails(w)
		sleep(time.Hour)
		w.wants("working", "note", "completed")
		if w.sent() != 1 {
			t.Fatal("a message went with no subagent at work")
		}
	})
	// Between turns Copilot tells it at once: nothing changes.
	waits(t, func(t *testing.T, w *waiting) {
		w.fs.onEvent(agentEv("failed", "agent-1", &rpc.SubagentFailedData{ToolCallID: "call_1", Error: "gone"}))
		w.wants()
	})
}

// Race 5 and rule 8: what needs an idle conversation waits for the end of the
// silent turn, and is neither refused nor lost.
func TestSilentTurnHoldsWhatNeedsAnIdleConversation(t *testing.T) {
	for name, do := range map[string]func(w *waiting) error{
		"a model": func(w *waiting) error { return w.conv.SetModel(context.Background(), "other", "", "default") },
		"a command": func(w *waiting) error {
			w.fs.commands = []rpc.SlashCommandInfo{{Name: "compact", Kind: rpc.SlashCommandKindBuiltin}}
			w.fs.invoke = &rpc.SlashCommandCompletedResult{}
			return w.c.RunCommand(context.Background(), "compact", agentapi.Prompt{})
		},
		"a branch": func(w *waiting) error {
			_, err := w.p.ReadForkBoundary(context.Background(), agentapi.ForkBoundaryRequest{ConversationID: w.c.id, UserItemID: "u"})
			return ignore(err)
		},
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.due()
				done := make(chan error, 1)
				go func() { done <- do(w) }()
				sleep(time.Second)
				w.taken(rpc.UserMessageDeliveryIdle)
				w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
				sleep(time.Second)
				select {
				case err := <-done:
					t.Fatalf("it did not wait: %v", err)
				default:
				}
				w.message("ok")
				w.on(&rpc.AssistantIdleData{})
				mustOK(t, <-done)
			})
		})
	}
}

// ignore passes the refusals of a fake that has no such call: they come after
// the wait.
func ignore(err error) error {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, agentapi.ErrBusy) {
		return err
	}
	return nil
}

// What the host refuses while a subagent works does not wait: it is busy.
func TestSilentTurnRefusesWhatDoesNotWait(t *testing.T) {
	for name, do := range map[string]func(c *conversation) error{
		"an agent": func(c *conversation) error { return c.SelectAgent(context.Background(), "") },
		"a reload": func(c *conversation) error { return c.ReloadCustomizations(context.Background()) },
		"a preview": func(c *conversation) error {
			c.sess = &rewindFakeSession{fakeSession: c.sess.(*fakeSession)}
			return ignoreValue(c.PreviewRewind(context.Background(), "u"))
		},
		"a rewind": func(c *conversation) error {
			c.sess = &rewindFakeSession{fakeSession: c.sess.(*fakeSession)}
			return ignoreValue(c.Rewind(context.Background(), "u", agentapi.RewindConversation))
		},
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.asked()
				if err := do(w.c); !errors.Is(err, agentapi.ErrBusy) {
					t.Fatalf("in a silent turn = %v", err)
				}
			})
		})
	}
}

func ignoreValue[T any](_ T, err error) error { return err }

// asked starts a silent turn, up to its model call.
func (w *waiting) asked() {
	w.t.Helper()
	w.due()
	w.taken(rpc.UserMessageDeliveryIdle)
	w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
}

// sends sends the owner's message, which never waits.
func (w *waiting) sends(text string) {
	w.t.Helper()
	began := time.Now()
	mustOK(w.t, w.conv.Send(context.Background(), agentapi.Prompt{Text: text}))
	if msgs := w.fs.sentMessages(); time.Since(began) != 0 || msgs[len(msgs)-1].Prompt != text {
		w.t.Fatalf("the message waited %v: %+v", time.Since(began), msgs)
	}
}

// steered delivers the owner's message as Copilot does.
func (w *waiting) steered(text string, delivery rpc.UserMessageDelivery) {
	w.on(&rpc.UserMessageData{Content: text, MessageID: option("msg-1"), Delivery: &delivery})
}

// The owner's message joins the silent turn at once, which shows from then on;
// the answer to uam's message still does not. Copilot takes the message after
// that answer (Copilot CLI 1.0.129), or before uam's when that is still on its
// way.
func TestMessageJoinsTheSilentTurn(t *testing.T) {
	for name, tc := range map[string]struct {
		before, rest func(w *waiting)
		want         []string
	}{
		"at the start of the call": {func(w *waiting) {}, func(w *waiting) {
			w.message("ok")
			w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
			w.steered("hello", rpc.UserMessageDeliveryQueued)
			w.answers("Hello to you.")
		}, []string{"user:hello", "working", "note", "user:hello", "assistant:Hello to you.", "completed"}},
		"in a slow call": {func(w *waiting) { sleep(time.Hour) }, func(w *waiting) {
			w.message("ok")
			w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
			w.steered("hello", rpc.UserMessageDeliveryQueued)
			w.answers("Hello to you.")
		}, []string{"user:hello", "working", "note", "user:hello", "assistant:Hello to you.", "completed"}},
		"after an idle": {func(w *waiting) {}, func(w *waiting) {
			w.message("ok")
			w.on(&rpc.AssistantIdleData{})
			w.on(&rpc.SessionIdleData{})
			sleep(time.Minute) // the thread does not read finished
			w.steered("hello", rpc.UserMessageDeliveryIdle)
			w.answers("Hello to you.")
		}, []string{"user:hello", "working", "note", "user:hello", "assistant:Hello to you.", "completed"}},
		"as a steer of the next call": {func(w *waiting) {}, func(w *waiting) {
			w.message("ok")
			w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
			w.answers("Hello to you.", func() { w.steered("hello", rpc.UserMessageDeliverySteering) })
		}, []string{"user:hello", "working", "note", "user:hello", "assistant:Hello to you.", "completed"}},
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.asked()
				tc.before(w)
				w.sends("hello")
				if msg := w.fs.sentMessages()[2]; msg.Mode != string(rpc.SendModeImmediate) {
					t.Fatalf("message = %+v", msg)
				}
				w.wants("user:hello", "working")
				tc.rest(w)
				sleep(time.Minute)
				w.wants(tc.want...)
				if w.silent() != nil {
					t.Fatal("the silent turn did not end")
				}
			})
		})
	}
	t.Run("before uam's message", func(t *testing.T) {
		waits(t, func(t *testing.T, w *waiting) {
			w.due()
			w.sends("hello")
			w.steered("hello", rpc.UserMessageDeliveryIdle)
			w.answers("Hello to you.")
			w.taken(rpc.UserMessageDeliveryQueued)
			w.answers("ok")
			sleep(time.Minute)
			w.wants("user:hello", "working", "user:hello", "assistant:Hello to you.", "completed", "note")
		})
	})
	t.Run("the host hears its ID", func(t *testing.T) {
		waits(t, func(t *testing.T, w *waiting) {
			w.asked()
			got := ""
			mustOK(t, w.conv.Send(context.Background(), agentapi.Prompt{Text: "hello", SteerAccepted: func(id string) { got = id }}))
			if got != "msg-3" {
				t.Fatalf("ID = %q", got)
			}
		})
	})
}

// All else waits until the silent turn is 15 seconds old, and is then refused as
// in any other running turn. The late end of the silent turn frees it.
func TestSilentTurnThatTakesTooLong(t *testing.T) {
	model := func(w *waiting) error { return w.conv.SetModel(context.Background(), "other", "", "default") }
	waits(t, func(t *testing.T, w *waiting) {
		w.asked()
		began := time.Now()
		sleep(silentPatience - time.Second)
		for range 2 { // the second one does not wait again
			if err := model(w); !errors.Is(err, agentapi.ErrBusy) || time.Since(began) != silentPatience {
				t.Fatalf("the wait = %v after %v", err, time.Since(began))
			}
		}
	})
	for name, begin := range map[string]func(w *waiting){
		"its call is slow": func(w *waiting) {
			w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
			sleep(2 * silentLimit)
		},
		"its call starts late": func(w *waiting) {
			sleep(2 * silentLimit)
			w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
		},
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.due()
				w.taken(rpc.UserMessageDeliveryIdle)
				begin(w)
				w.takes("ok")
				if sleep(time.Hour); w.sent() != 1 {
					t.Fatalf("messages = %d: the wait did not end", w.sent())
				}
				w.wants("note")
				mustOK(t, model(w))
			})
		})
	}
}

// Rule 9: a silent turn that fails, or that Copilot does not start, ends the
// wait, shows nothing and is not tried again.
func TestSilentTurnThatFailsShowsNothing(t *testing.T) {
	for name, fail := range map[string]func(w *waiting){
		"an error": func(w *waiting) {
			w.taken(rpc.UserMessageDeliveryIdle)
			w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
			w.on(&rpc.ModelCallFailureData{})
			w.on(&rpc.AssistantTurnRetryData{TurnID: "0"})
			w.on(&rpc.SessionWarningData{WarningType: "retry", Message: "the model does not answer"})
			w.on(&rpc.SessionErrorData{ErrorType: "query", Message: "the model is gone"})
			w.on(&rpc.AssistantIdleData{})
		},
		"no start": func(w *waiting) { sleep(silentLimit) },
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.due()
				fail(w)
				if w.silent() != nil {
					t.Fatal("the silent turn still runs")
				}
				sleep(time.Hour)
				w.wants()
				if w.sent() != 1 {
					t.Fatalf("messages = %d", w.sent())
				}
				for _, e := range w.sink.all()[w.from:] {
					if e.Kind == agentapi.EventItem || e.Kind == agentapi.EventActivity {
						t.Fatalf("it shows %+v", e)
					}
				}
				// It fails no later turn.
				mustOK(t, w.conv.Send(context.Background(), agentapi.Prompt{Text: "hello"}))
				w.on(&rpc.AssistantIdleData{})
				w.wants("working", "completed")
			})
		})
	}
	t.Run("a refused message", func(t *testing.T) {
		waits(t, func(t *testing.T, w *waiting) {
			w.fs.mu.Lock()
			w.fs.sendErr = errors.New("refused")
			w.fs.mu.Unlock()
			sleep(w.life - keepLead)
			w.fs.mu.Lock()
			w.fs.sendErr = nil
			w.fs.mu.Unlock()
			sleep(time.Hour)
			if w.silent() != nil || w.sent() != 0 || len(w.counts) != 0 {
				t.Fatalf("messages = %d, counts = %v", w.sent(), w.counts)
			}
			w.wants()
		})
	})
}

// aborted is what Copilot reports of an abort.
func (w *waiting) aborted() {
	w.on(&rpc.AbortData{Reason: "user_initiated"})
	w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
	w.on(&rpc.AssistantIdleData{Aborted: option(true)})
	synctest.Wait()
}

// Copilot took the message but never started its call. Once the last
// subagent ends, its result still gets the full wait for the main agent.
func TestWakeUpWhenTheSilentCallNeverStarts(t *testing.T) {
	for _, news := range []bool{true, false} {
		t.Run(fmt.Sprintf("news %v", news), func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.due()
				w.taken(rpc.UserMessageDeliveryIdle)
				w.subagentEnds()
				sleep(silentLimit + wakeGrace - time.Second)
				w.wants("working")
				if w.silent() != nil {
					t.Fatal("the silent turn still holds the wake-up")
				}
				if news {
					w.news()
					w.answers("The subagent is done.")
					w.wants("working", "assistant:The subagent is done.", "completed")
				} else {
					sleep(time.Second)
					w.wants("working", "completed")
				}
				w.sends("next")
			})
		})
	}
}

// A silent request that hangs is left alone while a subagent or a shell works.
// With nothing left to lose uam ends it, and the thread is free again.
func TestHangingSilentTurnEndsWithTheWork(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.asked()
		sleep(time.Hour)
		mustOK(t, w.c.CancelSubagent(context.Background(), "agent-1"))
		synctest.Wait() // it reads the tasks
		w.c.mu.Lock()
		w.c.backgroundTasks = &agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "shell", Status: "running"}}}
		w.c.mu.Unlock()
		if sleep(time.Hour); w.fs.abortCount() != 0 {
			t.Fatal("aborted with work at hand")
		}
		w.c.mu.Lock()
		w.c.backgroundTasks = nil
		w.c.mu.Unlock()
		sleep(silentLimit)
		w.aborts = 1
		w.aborted()
		w.wants()
		mustOK(t, w.conv.SetModel(context.Background(), "other", "", "default"))
	})
}

// Once a turn shows in which the silent request hangs, the stall watch works on
// it as on any other: the thread does not hang.
func TestStallWatchOfATurnThatShowsInASilentOne(t *testing.T) {
	for name, tc := range map[string]struct {
		show func(w *waiting)
		want []string
	}{
		"the owner's message": {func(w *waiting) {
			w.sends("hello")
		}, []string{"user:hello", "working", "user:hello", "assistant:I go on.", "completed"}},
		"the wake-up":                 {(*waiting).subagentEnds, []string{"working", "assistant:I go on.", "completed"}},
		"the wake-up after the bound": {func(w *waiting) { sleep(time.Hour); w.subagentEnds() }, []string{"working", "assistant:I go on.", "completed"}},
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.asked()
				tc.show(w)
				before := w.sent()
				sleep(webStallAfter)
				w.aborts = 1
				w.aborted()
				if msgs := w.fs.sentMessages(); w.sent() != before+1 || msgs[len(msgs)-1].Source != stallSource {
					t.Fatalf("the request was not sent again: %+v", msgs)
				}
				w.on(&rpc.UserMessageData{Content: "again", Source: option(stallSource), Delivery: option(rpc.UserMessageDeliveryIdle)})
				w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
				w.message("I go on.")
				w.on(&rpc.AssistantIdleData{})
				w.wants(tc.want...)
			})
		})
	}
}

// The silent call fails after the owner's message joined its turn: the turn
// fails, and says that the message did not arrive.
func TestSilentTurnFailsAfterAMessageJoined(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.asked()
		w.sends("hello")
		w.on(&rpc.SessionErrorData{ErrorType: "query", Message: "the model is gone"})
		w.on(&rpc.AssistantIdleData{})
		w.wants("user:hello", "working", "user:hello", "failed")
		w.told("hello")
	})
}

// Copilot can report an error before it takes the message. Nobody asked for
// that call, so the thread says nothing, and the next message goes as usual.
func TestSilentTurnFailsBeforeCopilotTakesIt(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.due()
		w.on(&rpc.SessionErrorData{ErrorType: "query", Message: "the model is gone"})
		w.wants()
		w.sends("hello")
		w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
		w.message("Hello.")
		w.on(&rpc.AssistantIdleData{})
		w.wants("user:hello", "working", "assistant:Hello.", "completed")
	})
}

// Copilot can fail the silent call and end the turn before it returns the
// ID of the message that joined it. The owner must hear of both failures.
func TestSilentTurnFailsBeforeTheJoiningSendReturns(t *testing.T) {
	for name, begin := range map[string]func(*waiting){
		"the cache message is on its way": (*waiting).due,
		"the model call has begun":        (*waiting).asked,
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				begin(w)
				w.fs.beforeReturn = func(string) {
					w.on(&rpc.SessionErrorData{ErrorType: "query", Message: "the model is gone"})
					w.on(&rpc.AssistantIdleData{})
				}
				w.sends("hello")
				w.fs.beforeReturn = nil
				if turn := lastTurn(w.sink); turn.State != agentapi.TurnFailed || turn.Error != "the model is gone" {
					t.Fatalf("turn after the send = %+v", turn)
				}
				w.told("hello")
				w.sends("next")
				w.on(&rpc.AssistantIdleData{})
				w.wants("working", "failed", "user:hello", "user:hello", "working", "completed")
			})
		})
	}
}

// The owner's message can also be the one waiting for a call that never
// starts. A subagent finishing then must not leave the turn working.
func TestMessageJoinsASilentCallThatNeverStarts(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.due()
		w.taken(rpc.UserMessageDeliveryIdle)
		// The silent turn's own time runs out during the send.
		sleep(silentLimit - time.Second)
		w.fs.beforeReturn = func(string) { sleep(2 * time.Second) }
		mustOK(t, w.conv.Send(context.Background(), agentapi.Prompt{Text: "hello"}))
		w.fs.beforeReturn = nil
		w.subagentEnds()
		sleep(silentLimit - time.Second)
		w.wants("user:hello", "working")
		sleep(time.Second)
		if turn := lastTurn(w.sink); turn.State != agentapi.TurnFailed || turn.Error == "" {
			t.Fatalf("turn after the wait = %+v", turn)
		}
		w.told("hello")
		w.sends("next")
	})
}

// The silent call fails after the owner steered the wake-up that shows: Copilot
// drops the steer with the call, and the thread says so. The wake-up goes on.
func TestSilentTurnFailsUnderASteeredWakeUp(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.asked()
		w.subagentEnds()
		mustOK(t, w.conv.Steer(context.Background(), agentapi.Prompt{Text: "stop the second one"}))
		w.on(&rpc.SessionErrorData{ErrorType: "query", Message: "the model is gone"})
		w.on(&rpc.AssistantIdleData{})
		w.told("stop the second one")
		w.news()
		w.turn()
		w.wants("working", "user:stop the second one", "user:stop the second one", "assistant:I wait.", "completed")
	})
}

// Copilot refuses uam's message while the wake-up shows and the owner's message
// waits: no call failed, so nothing says that the owner's did not arrive.
func TestRefusedSilentMessageDropsNoSteer(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.due()
		w.subagentEnds()
		mustOK(t, w.conv.Steer(context.Background(), agentapi.Prompt{Text: "stop the second one"}))
		w.fs.sendErr = errors.New("refused")
		w.c.sendKeep(context.Background(), w.fs, w.silent(), false)
		w.fs.sendErr = nil
		w.answers("I stop it.", w.news)
		w.wants("working", "user:stop the second one", "assistant:I stop it.", "completed")
	})
}

// told wants the notice that the owner's message text did not arrive.
func (w *waiting) told(text string) {
	w.t.Helper()
	for _, e := range w.sink.all()[w.from:] {
		if e.Kind == agentapi.EventItem && strings.HasPrefix(e.Item.Text, "Steer not delivered") && strings.Contains(e.Item.Text, text) {
			return
		}
	}
	w.t.Fatal("the message is lost without a word")
}

// A model change that waited for a silent turn is refused when that became a
// real one: the switch would be put off, and end the conversation.
func TestModelChangeIsRefusedWhenTheSilentTurnBecameReal(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.asked()
		done := make(chan error, 1)
		go func() { done <- w.conv.SetModel(context.Background(), "other", "", "default") }()
		synctest.Wait()
		w.on(&rpc.ToolExecutionStartData{ToolCallID: "c", ToolName: "view"})
		if err := <-done; !errors.Is(err, agentapi.ErrBusy) {
			t.Fatalf("model change = %v", err)
		}
		w.fs.mu.Lock()
		defer w.fs.mu.Unlock()
		if len(w.fs.modelRequests) != 0 {
			t.Fatal("the switch went all the same")
		}
	})
}

// Copilot held the silent message behind a wake-up, and the owner's next message
// is on its way or behind it. The end of the silent turn is not the end of the
// owner's, which Copilot has not begun.
func TestSilentTurnBeforeTheOwnersTurn(t *testing.T) {
	for _, during := range []bool{true, false} {
		t.Run(fmt.Sprintf("taken during the send %v", during), func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.due()
				w.subagentEnds()
				w.news()
				w.turn()
				w.wants("working", "assistant:I wait.", "completed")
				held := func(string) {
					w.taken(rpc.UserMessageDeliveryQueued)
					w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
				}
				if during {
					w.fs.mu.Lock()
					w.fs.beforeReturn = held
					w.fs.mu.Unlock()
				}
				mustOK(t, w.conv.Send(context.Background(), agentapi.Prompt{Text: "next"}))
				if !during {
					held("")
				}
				w.message("ok")
				w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
				w.on(&rpc.AssistantIdleData{})
				sleep(time.Minute)
				w.wants("working", "assistant:I wait.", "completed", "working", "note")
				w.steered("next", rpc.UserMessageDeliveryQueued)
				w.turn()
				w.wants("working", "assistant:I wait.", "completed", "working", "note", "user:next", "assistant:I wait.", "completed")
			})
		})
	}
}

// The held message fails: that is no failure of the owner's turn, which Copilot
// has not begun, nor of the wake-up before it.
func TestHeldSilentMessageFails(t *testing.T) {
	fails := func(w *waiting) {
		w.taken(rpc.UserMessageDeliveryQueued)
		w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
		w.on(&rpc.SessionErrorData{ErrorType: "rate_limit", Message: "too many requests"})
		w.on(&rpc.AssistantIdleData{})
	}
	t.Run("before the owner's turn", func(t *testing.T) {
		waits(t, func(t *testing.T, w *waiting) {
			w.due()
			w.subagentEnds()
			w.news()
			w.turn()
			mustOK(t, w.conv.Send(context.Background(), agentapi.Prompt{Text: "next"}))
			fails(w)
			w.wants("working", "assistant:I wait.", "completed", "working")
			w.steered("next", rpc.UserMessageDeliveryQueued)
			w.turn()
			w.wants("working", "assistant:I wait.", "completed", "working", "user:next", "assistant:I wait.", "completed")
		})
	})
	t.Run("after the wake-up, with no idle", func(t *testing.T) {
		waits(t, func(t *testing.T, w *waiting) {
			w.due()
			w.subagentEnds()
			w.news()
			w.on(&rpc.AssistantTurnStartData{TurnID: "0"})
			w.message("The subagent is done.")
			w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
			fails(w)
			w.wants("working", "assistant:The subagent is done.", "completed")
		})
	})
}

// A cache that was lost already is not paid for again: the call has to say
// that it read four fifths of what it has in common with the call before.
func TestKeepCacheStopsWhenTheCacheIsLost(t *testing.T) {
	for name, tc := range map[string]struct {
		prompt int64 // the call before had 50,000 tokens
		cached *int64
		want   int
	}{
		"four fifths":            {50_000, option(int64(40_000)), 2},
		"less":                   {50_000, option(int64(39_999)), 1},
		"not reported":           {50_000, nil, 1},
		"a prompt that grew":     {80_000, option(int64(40_000)), 2},
		"a prompt that shrank":   {30_000, option(int64(24_000)), 2},
		"what others began with": {50_000, option(int64(29_000)), 1},
	} {
		for _, late := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, after the end %v", name, late), func(t *testing.T) {
				waits(t, func(t *testing.T, w *waiting) {
					usage := func() {
						expires := time.Now().Add(w.life)
						w.on(&rpc.AssistantUsageData{Model: "claude-x", InputTokens: &tc.prompt, CacheReadTokens: tc.cached, CacheExpiresAt: &expires})
					}
					w.asked()
					if !late {
						usage()
					}
					w.message("ok")
					w.on(&rpc.AssistantTurnEndData{TurnID: "0"})
					w.on(&rpc.AssistantIdleData{})
					if late {
						usage()
					}
					if sleep(w.life); w.sent() != tc.want {
						t.Fatalf("messages = %d, want %d", w.sent(), tc.want)
					}
				})
			})
		}
	}
}

// The owner's Stop ends the silent turn and the wait: between turns nothing of
// it shows, and a turn that shows is stopped.
func TestStopDuringTheSilentTurn(t *testing.T) {
	for name, tc := range map[string]struct {
		before func(w *waiting)
		want   []string
	}{
		"between turns":     {func(w *waiting) {}, nil},
		"after a long wait": {func(w *waiting) { sleep(time.Hour) }, nil},
		"of the wake-up":    {(*waiting).subagentEnds, []string{"working", "cancelled"}},
	} {
		t.Run(name, func(t *testing.T) {
			waits(t, func(t *testing.T, w *waiting) {
				w.asked()
				tc.before(w)
				w.aborts = 1
				mustOK(t, w.conv.Cancel(context.Background()))
				w.on(&rpc.AbortData{Reason: "user_initiated"})
				w.on(&rpc.AssistantIdleData{Aborted: option(true)})
				sleep(time.Hour)
				w.wants(tc.want...)
				if w.silent() != nil || w.sent() != 1 {
					t.Fatalf("messages = %d", w.sent())
				}
				mustOK(t, w.conv.SetModel(context.Background(), "other", "", "default"))
			})
		})
	}
}

// Between turns the host stops the subagents one by one and sends no abort,
// which could end more than them. The silent turn ends with its answer, and
// nothing follows.
func TestSubagentsStoppedDuringTheSilentTurn(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.asked()
		mustOK(t, w.c.CancelSubagent(context.Background(), "agent-1"))
		w.message("ok")
		w.on(&rpc.AssistantIdleData{})
		if sleep(time.Hour); w.silent() != nil || w.sent() != 1 {
			t.Fatalf("messages = %d", w.sent())
		}
		w.wants("note")
	})
}

// The owner's Stop shortly after a message that joined the silent turn: the turn
// is stopped once, and the thread shows the words that did not arrive.
func TestStopOfAMessageThatJoinedTheSilentTurn(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.asked()
		w.sends("hello")
		sleep(500 * time.Millisecond)
		w.aborts = 1
		mustOK(t, w.conv.Cancel(context.Background()))
		w.aborted()
		w.wants("user:hello", "working", "user:hello", "cancelled")
		w.told("hello")
	})
}

// The end of the conversation ends the silent turn, frees what waits for it and
// waits for nothing itself.
func TestCloseDuringTheSilentTurn(t *testing.T) {
	waits(t, func(t *testing.T, w *waiting) {
		w.asked()
		done := make(chan error, 1)
		go func() { done <- w.conv.SetModel(context.Background(), "other", "", "default") }()
		sleep(time.Second)
		began := time.Now()
		mustOK(t, w.conv.Close(context.Background()))
		if err := <-done; !errors.Is(err, agentapi.ErrClosed) || time.Since(began) != 0 {
			t.Fatalf("what waited = %v, after %v", err, time.Since(began))
		}
		w.wants()
	})
}

// Two conversations keep their caches apart.
func TestTwoConversationsKeepTheirCaches(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a, b := newWaiting(t), newWaiting(t)
		a.delegate()
		b.delegate()
		sleep(a.life - keepLead)
		if a.sent() != 1 || b.sent() != 1 {
			t.Fatalf("messages = %d and %d", a.sent(), b.sent())
		}
		a.taken(rpc.UserMessageDeliveryIdle)
		a.ok()
		if a.silent() != nil || b.silent() == nil {
			t.Fatal("the end of one silent turn ended the other")
		}
	})
}

// Rule 10: the record reads as the live turn did, a message with no answer
// gives nothing, and a branch or a rewind sees no turn in either.
func TestKeptCacheInTheRecord(t *testing.T) {
	t.Parallel()
	keep := func(id string) copilot.SessionEvent {
		d := userMessage(id, rpc.UserMessageDeliveryIdle, keptNote)
		d.Source = option(keepSource)
		return ev("ev-"+id, d)
	}
	start := func(id string) copilot.SessionEvent { return ev(id, &rpc.AssistantTurnStartData{TurnID: "0"}) }
	say := func(id, text string) copilot.SessionEvent {
		return ev(id, &rpc.AssistantMessageData{MessageID: id, Content: text, ReasoningText: option("a thought")})
	}
	end := func(id string) copilot.SessionEvent { return ev(id, &rpc.AssistantTurnEndData{TurnID: "0"}) }
	journal := []copilot.SessionEvent{
		ev("turn-1", userMessage("first", rpc.UserMessageDeliveryIdle, "one")), start("s1"), say("a1", "I wait."), end("e1"),
		keep("k1"), start("s2"), say("a2", "ok"), end("e2"),
		// No answer: an error, an abort, or a service that stopped.
		keep("k2"), start("s3"), ev("error", &rpc.SessionErrorData{Message: "gone"}), ev("abort", &rpc.AbortData{}),
		keep("k3"), start("s4"),
	}
	var got []string
	for _, it := range history(journal).Items {
		got = append(got, fmt.Sprintf("%s %s %s %v", it.Kind, it.ID, it.Text, it.KeptCache))
	}
	if want := []string{"user first one false", "reasoning " + reasoningItemID("a1") + " a thought false", "assistant a1 I wait. false", "notice k1 UAM kept the cache active true"}; !slices.Equal(got, want) {
		t.Fatalf("items = %q, want %q", got, want)
	}
	f := &forkClient{fakeClient: &fakeClient{pageSize: 2, journal: journal}}
	p := forkProvider(t, f)
	b, suffix, turns, err := p.readBoundary(t.Context(), f, agentapi.ForkBoundaryRequest{ConversationID: "source", UserItemID: "first"})
	mustOK(t, err)
	if b.ToEventID != "" || turns != 1 || !slices.Equal(suffix, []string{"first"}) {
		t.Fatalf("boundary = %+v, %d turns %v", b, turns, suffix)
	}
	// An answer in parts, one that says more, and a warning before a failure.
	texts := func(events ...copilot.SessionEvent) (out []string) {
		for _, it := range history(append([]copilot.SessionEvent{keep("k"), start("s")}, events...)).Items {
			if it.Kind != agentapi.ItemReasoning {
				out = append(out, it.Text)
			}
		}
		return out
	}
	if got := texts(say("p1", ""), say("p2", "ok"), end("e")); !slices.Equal(got, []string{keptNote}) {
		t.Fatalf("an answer in parts = %q", got)
	}
	if got := texts(say("p1", "ok"), say("p2", "but the build is broken, look at it now."), end("e")); !slices.Equal(got, []string{keptNote, "ok", "but the build is broken, look at it now."}) {
		t.Fatalf("an answer that says more = %q", got)
	}
	if got := texts(ev("w", &rpc.SessionWarningData{WarningType: "retry", Message: "slow"}), ev("err", &rpc.SessionErrorData{Message: "gone"}), end("e")); got != nil {
		t.Fatalf("a failure = %q", got)
	}
	steer := userMessage("steer", rpc.UserMessageDeliverySteering, "Stop the second one.")
	if got := texts(ev("ev-steer", steer), say("a", "OK, I stop the second one."), end("e")); !slices.Equal(got, []string{"Stop the second one.", keptNote, "OK, I stop the second one."}) {
		t.Fatalf("a steer that the call took = %q", got)
	}
	news := ev("n", &rpc.SystemNotificationData{Kind: &rpc.SystemNotificationAgentCompleted{AgentID: "agent-1", AgentType: "task", Status: rpc.SystemNotificationAgentCompletedStatusCompleted}})
	if got := texts(news, say("a", "OK, it found 3 files."), end("e")); !slices.Equal(got, []string{"", keptNote, "OK, it found 3 files."}) { // "" is the news
		t.Fatalf("news that the call took = %q", got)
	}
	if got := texts(say("a", "ok"), end("e"), start("s2"), news, say("b", "It is done."), end("e2"), keep("k2"), start("s3"), say("c", "ok"), end("e3")); slices.Contains(got, "ok") {
		t.Fatalf("a silent turn after a turn that took news = %q", got)
	}
	// The silent call fails or says nothing, and a wake-up follows. Copilot's own
	// message that reads the result comes before the wake-up's call.
	gone := ev("err", &rpc.SessionErrorData{Message: "gone"})
	reads := ev("reads", &rpc.AssistantMessageData{MessageID: "reads", ToolRequests: []rpc.AssistantMessageToolRequest{{ToolCallID: "read", Name: "read_agent"}}})
	for name, call := range map[string][]copilot.SessionEvent{
		"refused":             {start("s"), end("e"), gone},
		"no answer":           {start("s"), say("a", ""), end("e")},
		"no call":             {gone},
		"the service stopped": {start("s"), end("e")},
	} {
		events := append([]copilot.SessionEvent{keep("k")}, call...)
		items := history(append(events, news, reads, start("s2"), say("b", "The subagent is done."), end("e2"))).Items
		if slices.ContainsFunc(items, func(it agentapi.Item) bool { return it.KeptCache || strings.HasPrefix(it.Text, "Error") }) || items[len(items)-1].Text != "The subagent is done." {
			t.Fatalf("%s, then a wake-up = %+v", name, items)
		}
	}
	if got := texts(gone, end("e"), ev("later", &rpc.SessionErrorData{Message: "signed out"})); !slices.Equal(got, []string{"Error: signed out"}) {
		t.Fatalf("an error after a failure = %q", got)
	}
	if got := texts(end("e"), ev("w", &rpc.SessionWarningData{WarningType: "steering_not_delivered", Message: "A steering message was not delivered."})); !slices.Equal(got, []string{"Warning: A steering message was not delivered."}) {
		t.Fatalf("the owner's message that a restart dropped = %q", got)
	}
	// The turn that follows shows, and is not settled while it runs.
	journal = append(journal, start("s5"), say("a5", "The subagent is done."))
	if items := history(journal).Items; items[len(items)-1].Text != "The subagent is done." {
		t.Fatalf("the last item = %+v", items[len(items)-1])
	}
	f = &forkClient{fakeClient: &fakeClient{pageSize: 2, journal: journal}}
	if _, err := forkProvider(t, f).ReadForkBoundary(t.Context(), agentapi.ForkBoundaryRequest{ConversationID: "source", UserItemID: "first"}); !errors.Is(err, agentapi.ErrBusy) {
		t.Fatalf("a boundary in a running turn = %v", err)
	}
}
