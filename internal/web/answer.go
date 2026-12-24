package web

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// threadAsks is what a Thread asks its owner, and what the owner allowed.
type threadAsks struct {
	all   []*interaction
	index map[string]*interaction // by ID
	// shown is the summary's Ask, kept while unchanged (asks.summary), and
	// shownCommand the command of the permission it stands for; its notice
	// names the first words.
	shown        *Ask
	shownCommand string
	// calls are the tool calls preToolUse made ask; their requests wait for
	// the owner until answered; not persisted.
	calls []string
	// Owner decisions are local to this turn, never persisted or inherited.
	approval *ownerApproval
	declined map[string]bool
	// secretRun stops the uam_run_with_secret call that waits for the owner or
	// runs its command; nil when there is none.
	secretRun context.CancelCauseFunc
	// grantsClearedAt is when the owner last cleared the session grants
	// (ClearSessionGrants); not persisted.
	grantsClearedAt time.Time
	// reasked is set once a startup asked the agent to ask its unanswered
	// question again, until another prompt or the owner's answer: a later
	// startup leaves that question waiting (resume.go). It survives a
	// restart.
	reasked bool
}

// pendingKinds counts the permissions and the questions that wait for the
// owner.
func (asks *threadAsks) pendingKinds() (permissions, questions int) {
	for _, ix := range asks.all {
		if ix.State != agentapi.InteractionPending || ix.claimed() {
			continue
		}
		if ix.Kind == agentapi.InteractionPermission {
			permissions++
		} else {
			questions++
		}
	}
	return permissions, questions
}

// Answer forwards the user's answer to a pending interaction. The first
// answer wins. The service answers on the user's behalf only for permission
// requests of a yolo Task or approved by an assisted review, and never for
// questions.
func (m *Manager) Answer(id, interactionID string, answer agentapi.Answer) (agentapi.Interaction, error) {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return agentapi.Interaction{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	ix := s.asks.index[interactionID]
	if ix == nil {
		m.mu.Unlock()
		return agentapi.Interaction{}, newError(http.StatusNotFound, "interaction not found")
	}
	if err := interactionOpen(ix); err != nil {
		m.mu.Unlock()
		return agentapi.Interaction{}, err
	}
	if err := validateAnswer(ix.Interaction, answer); err != nil {
		m.mu.Unlock()
		return agentapi.Interaction{}, err
	}
	if p := answer.Plan; p != nil && (p.Action == agentapi.PlanAutopilot || p.Action == agentapi.PlanAutopilotFleet) && !m.settings.Autopilot {
		m.mu.Unlock()
		return agentapi.Interaction{}, errAutopilotOff
	}
	images, err := answerImagesLocked(s, ix.Interaction, answer.Attachments)
	if err != nil {
		m.mu.Unlock()
		return agentapi.Interaction{}, err
	}
	defer m.holdUploadsLocked(images)()
	// An approval or an answer lets a Thread the owner stopped work again. A
	// Deny, a decline or a cancel does not, nor does an answer to a turn
	// that is still being stopped. The Stop is lifted before the answer is
	// given, so the work it starts is not taken for the provider's own; it
	// is put back when the answer does not get through, and a Stop that
	// comes meanwhile stands.
	state, _ := resolution(ix.Interaction, answer)
	lifts := state == agentapi.InteractionAnswered && !s.stopping()
	if state == agentapi.InteractionAnswered && s.asks.reasked {
		// The owner answered: a later question may be asked again once.
		s.asks.reasked = false
		m.dirty[s.id] = struct{}{}
	}
	if ix.reply != nil {
		defer m.mu.Unlock()
		if lifts {
			m.releaseStopLocked(s)
		}
		return m.answerOwnLocked(s, ix, answer), nil
	}
	conv := s.conv
	if conv == nil {
		before := m.summaryLocked(s)
		m.expireLocked(s, ix, msgConversationNotOpen)
		m.changedLocked(s, before)
		m.mu.Unlock()
		return agentapi.Interaction{}, newError(http.StatusGone, msgInteractionExpired)
	}
	ix.answering = true
	// Known before the answer is given: the turn's end can overtake its reply.
	ix.ownerDenied = ix.Kind == agentapi.InteractionPermission && state == agentapi.InteractionRejected
	var lift stopLift
	if lifts {
		lift = m.releaseStopLocked(s)
	}
	m.mu.Unlock()
	if len(images) > 0 {
		if answer.Images, err = m.readBlobs(s.id, images); err != nil {
			m.mu.Lock()
			ix.answering = false
			m.restoreStopLocked(s, lift)
			m.mu.Unlock()
			return agentapi.Interaction{}, err
		}
		m.markUsed(s, images)
	}
	out, err := m.respond(s, ix, conv, interactionID, answer)
	if err != nil {
		m.mu.Lock()
		m.restoreStopLocked(s, lift)
		m.mu.Unlock()
	}
	return out, err
}

// answerImagesLocked resolves an answer's image uploads against the limits
// the question advertised: each an upload of this Thread, of an allowed type
// and size, and no more of them than the question and a prompt take.
func answerImagesLocked(s *webSession, ix agentapi.Interaction, ids []string) ([]*upload, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	limits := ix.Questions[0].Images // validateAnswer checked it is set
	if n := min(limits.MaxCount, maxAttachments); len(ids) > n {
		return nil, newError(http.StatusBadRequest, "an answer can carry at most %d images", n)
	}
	out := make([]*upload, 0, len(ids))
	for _, id := range ids {
		u := s.uploads[id]
		switch {
		case u == nil || u.Tool:
			return nil, newError(http.StatusBadRequest, "attachment %q is not an upload of this thread", clipRunes(displaytext.Sanitize(id), maxDetailRunes))
		case slices.Contains(out, u):
			return nil, newError(http.StatusBadRequest, "attachment %s is listed twice", u.Name)
		case !slices.Contains(limits.MIMETypes, u.MIME):
			return nil, newError(http.StatusBadRequest, "this question does not take %s files", u.MIME)
		case u.Size > limits.MaxBytes:
			return nil, newError(http.StatusBadRequest, "%s is larger than this question takes (%d bytes)", u.Name, limits.MaxBytes)
		}
		out = append(out, u)
	}
	return out, nil
}

// respond sends answer to an interaction the caller claimed by setting
// ix.answering, and records the outcome. While it is claimed, every other
// answer is refused, so the first answer wins.
func (m *Manager) respond(s *webSession, ix *interaction, conv agentapi.Conversation, interactionID string, answer agentapi.Answer) (agentapi.Interaction, error) {
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	err := conv.Respond(ctx, interactionID, answer)
	cancel()

	m.mu.Lock()
	defer m.mu.Unlock()
	before := m.summaryLocked(s)
	ix.answering = false
	wasYolo := ix.yolo
	if err != nil {
		// Not answered: the request is the user's again.
		ix.yolo, ix.assisted, ix.switched, ix.ownerDenied = false, false, false, false
	}
	switch {
	case err == nil:
		m.countAnswer(ix.Interaction, answer)
		by := "owner"
		if wasYolo {
			by = ix.gate
		}
		defer func() { m.logAnsweredLocked(s, ix, by) }()
		s.asks.calls = slices.DeleteFunc(s.asks.calls, func(id string) bool { return id != "" && id == ix.ToolCallID })
		if ix.State == agentapi.InteractionPending {
			ix.State, ix.Resolution = resolution(ix.Interaction, answer)
			ix.DecidedAt = m.now()
			ix.Plan = clampPlanReview(ix.Plan, false)
			if ix.yolo {
				ix.Resolution = autoResolution(ix)
			}
			m.publishInteractionLocked(s, ix)
		}
		if wasYolo && ix.autoRetried {
			m.upsertItemLocked(s, agentapi.Item{ID: "auto-answer-" + ix.ID, Kind: agentapi.ItemNotice, Text: ix.Title + ": Automatically approved on retry.", Time: m.now()}, true)
		}
		if !wasYolo || ix.told {
			m.childAnswerLocked(s, ix, answer)
		}
		m.changedLocked(s, before)
		return ix.Interaction, nil
	case errors.Is(err, agentapi.ErrInteractionGone), errors.Is(err, agentapi.ErrClosed):
		if ix.State == agentapi.InteractionPending {
			m.expireLocked(s, ix, "the provider no longer waits for this answer")
		}
		m.changedLocked(s, before)
		return agentapi.Interaction{}, newError(http.StatusGone, msgInteractionExpired)
	default:
		if wasYolo && ix.State == agentapi.InteractionPending {
			ix.gate = "the automatic approval failed"
			ix.Resolution = "Automatic approval failed. You can answer this request."
			m.upsertItemLocked(s, agentapi.Item{ID: "auto-answer-" + ix.ID, Kind: agentapi.ItemNotice, Text: ix.Title + ": " + ix.Resolution, Time: m.now()}, true)
			// The request is the owner's now: the creator hears of it.
			m.childAskOnceLocked(s, ix)
			m.publishInteractionLocked(s, ix)
		}
		m.changedLocked(s, before)
		log.Warn("web interaction answer failed", "thread", s.id, "error", err)
		return agentapi.Interaction{}, newError(http.StatusBadGateway, "answer failed: %s", shortError(err))
	}
}

func interactionOpen(ix *interaction) error {
	switch ix.State {
	case agentapi.InteractionExpired:
		return newError(http.StatusGone, msgInteractionExpired)
	case agentapi.InteractionPending:
		if ix.answering || ix.judged() {
			return newError(http.StatusConflict, "the interaction is already being answered")
		}
		return nil
	default:
		return newError(http.StatusConflict, "the interaction was already resolved")
	}
}

func (s *Server) handleAnswer(w http.ResponseWriter, r *http.Request) {
	var answer agentapi.Answer
	if !decodeBody(w, r, &answer) {
		return
	}
	respond(w, http.StatusOK)(s.m.Answer(r.PathValue("id"), r.PathValue("iid"), answer))
}
