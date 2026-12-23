package copilot

import (
	"context"
	"strings"
	"testing"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// attributingSession records who each permission answer was attributed to.
type attributingSession struct {
	*fakeSession
	who map[string]*rpc.PermissionDecisionContext
}

func (s *attributingSession) RespondPermissionAs(ctx context.Context, id string, d rpc.PermissionDecision, who *rpc.PermissionDecisionContext) (bool, error) {
	s.who[id] = who
	return s.RespondPermission(ctx, id, d)
}

func isHuman(who *rpc.PermissionDecisionContext) bool {
	return who != nil && who.Source == rpc.PermissionDecisionSourceHumanResponse && who.Surface == rpc.PermissionDecisionSurfaceSDK && who.Outcome == rpc.PermissionDecisionOutcomePromptedUser &&
		who.ResponseCapability != nil && *who.ResponseCapability == rpc.PermissionResponseCapabilityInteractive
}

// A person's permission answer, approve or reject, carries human provenance;
// an automated one is sent unattributed.
func TestWebPermissionAnswersCarryHumanProvenance(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	s := &attributingSession{fakeSession: h.fs, who: map[string]*rpc.PermissionDecisionContext{}}
	c := h.conv.(*conversation)
	c.mu.Lock()
	c.sess = s
	c.mu.Unlock()
	for id, ans := range map[string]agentapi.Answer{
		"human-yes": {Decision: "approve_once"},
		"human-no":  {Decision: "reject"},
		"auto":      {Decision: "approve_once", Auto: true},
	} {
		h.fs.onEvent(ev("e-"+id, shellRequest(id)))
		mustOK(t, h.conv.Respond(context.Background(), id, ans))
		if h.fs.answer(id) == nil {
			t.Fatalf("%s was not answered", id)
		}
	}
	if !isHuman(s.who["human-yes"]) || !isHuman(s.who["human-no"]) {
		t.Fatalf("human answers = %+v, %+v", s.who["human-yes"], s.who["human-no"])
	}
	if who, attributed := s.who["auto"]; attributed {
		t.Fatalf("automated answer attributed to %+v", who)
	}
}

// uam's own acceptance of an assisted review is attributed to that review
// when the runtime's policy lets the host accept it; any other automated
// answer to the same request is not.
func TestWebAssistedAcceptanceIsAttributed(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	s := &attributingSession{fakeSession: h.fs, who: map[string]*rpc.PermissionDecisionContext{}}
	c := h.conv.(*conversation)
	c.mu.Lock()
	c.sess = s
	c.mu.Unlock()
	acceptable := &rpc.PermissionApprovalPolicy{HostAutoApprovalAllowed: true, CanAcceptAssistedApproval: true}
	for id, tc := range map[string]struct {
		policy *rpc.PermissionApprovalPolicy
		ans    agentapi.Answer
		want   bool
	}{
		"accepted":    {acceptable, agentapi.Answer{Decision: "approve_once", Auto: true, Assisted: true}, true},
		"yolo":        {acceptable, agentapi.Answer{Decision: "approve_once", Auto: true}, false},
		"review only": {&rpc.PermissionApprovalPolicy{CanAcceptAssistedApproval: true}, agentapi.Answer{Decision: "approve_once", Auto: true, Assisted: true}, true},
		"no accept":   {&rpc.PermissionApprovalPolicy{HostAutoApprovalAllowed: true}, agentapi.Answer{Decision: "approve_once", Auto: true, Assisted: true}, false},
		"no policy":   {nil, agentapi.Answer{Decision: "approve_once", Auto: true, Assisted: true}, false},
	} {
		d := shellRequest(id)
		d.ApprovalPolicy = tc.policy
		mode := rpc.PermissionModeAssisted
		d.PermissionMode, d.AssistedApprovalAssessment = &mode, &rpc.AssistedApprovalAssessmentCompleted{Recommendation: rpc.AssistedApprovalCompletedRecommendationApprove}
		h.fs.onEvent(ev("e-"+id, d))
		mustOK(t, h.conv.Respond(context.Background(), id, tc.ans))
		if once, ok := h.fs.answer(id).(*rpc.PermissionDecisionApproveOnce); !ok || once.ApprovedInteractively != nil {
			t.Errorf("%s: answered %+v, want a plain approve once", id, h.fs.answer(id))
		}
		who, attributed := s.who[id]
		if attributed != tc.want || attributed && (who.Source != rpc.PermissionDecisionSourceAssistedApproval || who.Outcome != rpc.PermissionDecisionOutcomeAutoApproved) {
			t.Errorf("%s: attributed %v to %+v, want %v", id, attributed, who, tc.want)
		}
	}
}

// The owner's plan answer is attributed to a person; an answer uam gives by
// itself is not.
func TestWebPlanReviewCarriesHumanProvenance(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	review := h.fc.create[0].Interaction.OnAttributedExitPlanModeRequest
	if review == nil || h.fc.create[0].Interaction.OnExitPlanModeRequest != nil {
		t.Fatal("create does not register the attributed plan handler alone")
	}
	done := make(chan copilot.AttributedExitPlanModeResult, 1)
	go func() {
		result, _ := review(copilot.ExitPlanModeRequest{PlanContent: "# Plan", Actions: []string{"interactive"}}, copilot.ExitPlanModeInvocation{})
		done <- result
	}()
	waitFor(t, "plan review", func() bool { return pendingPlan(h.sink) != nil })
	mustOK(t, h.conv.Respond(t.Context(), pendingPlan(h.sink).ID, agentapi.Answer{Plan: &agentapi.PlanAnswer{Action: agentapi.PlanInteractive}}))
	if got := <-done; !got.Approved || !isHuman(got.DecisionContext) {
		t.Fatalf("owner's answer = %+v", got)
	}
	refused, err := review(copilot.ExitPlanModeRequest{PlanContent: strings.Repeat("x", maxPlanContent+1), Actions: []string{"interactive"}}, copilot.ExitPlanModeInvocation{})
	if err != nil || refused.Approved || refused.DecisionContext != nil {
		t.Fatalf("automatic refusal = %+v, %v", refused, err)
	}
}

// Sessions leave GitHub.InteractiveUser unset (false default) so UAM does
// not opt user-authored messages into extra analysis telemetry, while keeping
// attributed human provenance on permissions, questions, elicitations and plans.
func TestWebSessionsKeepInteractiveTelemetryOffAndAttributeElicitation(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	_, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", ConversationID: "conv-2", Workdir: "/work", Events: &recSink{}})
	mustOK(t, err)
	if h.fc.create[0].GitHub.InteractiveUser != nil {
		t.Fatalf("create set InteractiveUser = %v, want nil", *h.fc.create[0].GitHub.InteractiveUser)
	}
	if h.fc.resume[0].GitHub.InteractiveUser != nil {
		t.Fatalf("resume set InteractiveUser = %v, want nil", *h.fc.resume[0].GitHub.InteractiveUser)
	}
	if h.fc.create[0].Interaction.OnAttributedElicitationRequest == nil || h.fc.create[0].Interaction.OnElicitationRequest != nil {
		t.Fatal("create does not register the attributed elicitation handler alone")
	}
	if h.fc.resume[0].Interaction.OnAttributedElicitationRequest == nil || h.fc.resume[0].Interaction.OnElicitationRequest != nil {
		t.Fatal("resume does not register the attributed elicitation handler alone")
	}
}

// A resume that repaired a damaged journal tells the owner what was lost.
func TestWebTranscriptRecoveryIsReported(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	items := func() (out []string) {
		for _, e := range h.sink.all() {
			if e.Kind == agentapi.EventItem && e.Item.Kind == agentapi.ItemNotice && strings.HasPrefix(e.Item.ID, "transcript-recovery:") {
				out = append(out, e.Item.Text)
			}
		}
		return out
	}
	c.mu.Lock()
	c.transcriptRecoveredLocked(nil)
	c.mu.Unlock()
	if got := items(); len(got) != 0 {
		t.Fatalf("clean resume reported %v", got)
	}
	c.mu.Lock()
	c.transcriptRecoveredLocked(&copilot.TranscriptRecoveryReport{PlannedBackupPath: "/state/events.jsonl.bak", InvalidLineNumbers: []int{7, 9}})
	c.mu.Unlock()
	got := items()
	if len(got) != 1 || !strings.Contains(got[0], "2 unreadable line(s)") || !strings.Contains(got[0], "/state/events.jsonl.bak") {
		t.Fatalf("recovery notice = %v", got)
	}
	var _ interface {
		TranscriptRecovery() *copilot.TranscriptRecoveryReport
	} = sdkSessionAdapter{}
}

func TestWebQuestionAttributesOnlyOwnerAnswers(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	for _, auto := range []bool{false, true} {
		done := askAsync(h.fs, copilot.UserInputRequest{Question: "The run needs your answer. Continue?"})
		waitFor(t, "question", func() bool { q := h.sink.question(); return q != nil && q.State == agentapi.InteractionPending })
		mustOK(t, h.conv.Respond(t.Context(), h.sink.question().ID, agentapi.Answer{Answers: [][]string{{"yes"}}, Auto: auto}))
		r := <-done
		mustOK(t, r.err)
		if who := r.resp.DecisionContext; auto && who != nil || !auto && !isHuman(who) {
			t.Errorf("auto=%v, decision context = %+v", auto, who)
		}
	}
}
