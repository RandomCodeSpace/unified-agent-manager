package web

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// yoloResolution and assistedResolution are the recorded resolutions of a
// permission request that yolo mode or an approving assisted review allowed;
// switchedResolution, of one that waited for the owner until they switched
// the Thread to Allow all.
const (
	yoloResolution     = "allowed (yolo)"
	assistedResolution = "allowed (assisted review)"
	switchedResolution = "allowed (switched to Allow all)"
	shipResolution     = "allowed (Ship)"
)

// assistedApprovalModel is the only reviewer assisted Tasks use. A
// configuration without it is refused, never left to the runtime default.
const assistedApprovalModel = "gpt-6-luna"

// sandboxHold is the Hold of a request to leave the provider's sandbox that
// Assisted does not allow.
const sandboxHold = "It asks to run outside Copilot's sandbox, so Assisted leaves it to you."

// threadModeChange is what a change of a Thread's permission mode (its mode)
// left, and where the mode came from.
type threadModeChange struct {
	// leavingAssisted is set while the runtime leaves assisted mode: its
	// approving reviews no longer allow requests; not persisted.
	leavingAssisted bool
	// unknown is set when a failed mode change left the runtime's mode
	// unreadable: nothing is allowed automatically until a change or an open
	// sets it again; not persisted.
	unknown bool
	// inherited is set while a started Task still has the yolo mode it took
	// from its creator: a creator that leaves yolo takes it to safe
	// (safeChildrenLocked). The owner setting this Task's mode clears it.
	inherited bool
	// leftYolo counts the times this Task left yolo, and creatorLeftYolo is
	// its creator's count when a Task being created took the creator's yolo:
	// a count that moved before the Task is listed means the creator left
	// yolo meanwhile, even if it is back in it (register).
	leftYolo, creatorLeftYolo int
}

// mainAgent reports whether a call is the main agent's of a Thread that is no
// automated run. A Thread that another one started has the same rights as one
// the owner started, but for ownerAgent's.
func (s *webSession) mainAgent(agentID string) bool {
	return agentID == "" && s.origin.routineID == "" && !s.origin.autoInvestigation
}

// ownerAgent is mainAgent in a Thread the owner started. Only it starts
// Threads, also through a routine: a child asks the Thread that started it, so
// that each Thread has its place under the one the owner works in.
func (s *webSession) ownerAgent(agentID string) bool {
	return s.mainAgent(agentID) && s.origin.spawnedBy == ""
}

// Subagents in an Allow all Thread share its read scope.
func (s *webSession) allowAllThread() bool {
	return s.mainAgent("") && s.mode == store.ModeYolo && !s.modeChange.unknown
}

func (s *webSession) allowAllAgent(agentID string) bool {
	return agentID == "" && s.allowAllThread()
}

// launchesFreeLocked reports whether s's turn may start Threads and routine
// runs without the owner's card: Settings allow it, and no other Thread started
// or joined the turn. The caller holds mu.
func (m *Manager) launchesFreeLocked(s *webSession) bool {
	return m.settings.AllowAllLaunch && !s.peers.led
}

func autoResolution(ix *interaction) string {
	if ix.assisted {
		return assistedResolution
	}
	if ix.switched {
		return switchedResolution
	}
	if ix.shipped {
		return shipResolution
	}
	return yoloResolution
}

// approvalModel is the OpenRequest.AssistedApprovalModel of a Task mode.
func approvalModel(mode store.Mode) string {
	if mode == store.ModeAssisted {
		return assistedApprovalModel
	}
	return ""
}

// assistedSupportLocked refuses assisted mode unless the provider supports
// it and offers assistedApprovalModel.
func (m *Manager) assistedSupportLocked(provider string) error {
	if why := m.infos[provider].Capabilities.AssistedUnavailable; why != "" {
		return newError(http.StatusConflict, "Assisted is unavailable: %s", why)
	}
	if !m.infos[provider].Capabilities.AssistedPermissions {
		return newError(http.StatusConflict, "this provider does not support assisted permissions")
	}
	if m.modelLocked(provider, assistedApprovalModel).ID == "" {
		if info := m.infos[provider]; info.SignedOut {
			return newError(http.StatusConflict, "%s", signedOutAssisted(info.DisplayName))
		}
		return newError(http.StatusConflict, "assisted permissions need the %s reviewer model, which this account does not offer", assistedApprovalModel)
	}
	return nil
}

// signedOutAssisted says why Assisted is unavailable while the provider is
// signed out: its catalog holds only custom models, so a sign-in is missing.
func signedOutAssisted(displayName string) string {
	return displayName + " is signed out; sign in to use the " + assistedApprovalModel + " reviewer model"
}

// syncAssisted copies provider's current assisted-permission and decision
// support into its info: a runtime that refused either withdraws it until it
// changes. The provider is asked without mu held.
func (m *Manager) syncAssisted(provider string) {
	m.mu.Lock()
	prov := m.providers[provider]
	m.mu.Unlock()
	if prov == nil {
		return
	}
	caps := prov.Capabilities()
	m.mu.Lock()
	defer m.mu.Unlock()
	info, ok := m.infos[provider]
	if !ok {
		return
	}
	info.Capabilities.AssistedPermissions, info.Capabilities.AssistedUnavailable = caps.AssistedPermissions, caps.AssistedUnavailable
	info.Capabilities.DecisionModels = caps.DecisionModels
	info.Capabilities.DecisionModel, info.Capabilities.DecisionUnavailable = caps.DecisionModel, caps.DecisionUnavailable
	m.infos[provider] = info
}

// autoAllowLocked answers a pending permission request with the provider's
// single-use allow option, through the same claim as a browser's answer:
// any request of a yolo Task, a request of an assisted Task that
// assistedApprovalModel reviewed and approved, and in any mode what the
// owner's Ship allowed (shipAllowsLocked). Questions and requests without
// that option (the provider's policy says a person must decide) stay with
// the user. Assisted answers with the decision its review carries, none when
// the provider's policy or the request (one to leave the sandbox) leaves it to
// a person, and also holds requests that use UAM itself (usesUAMLocked) and
// calls preToolUse made ask.
// It reports whether it claimed ix, which it also does until it is known
// whether the Ship allows it: then it runs again.
func (m *Manager) autoAllowLocked(s *webSession, ix *interaction) (claimed bool) {
	ix.Hold = ""
	if !m.autoAnswerableLocked(s, ix) {
		return false
	}
	claimed, ix.gate = m.decideLocked(s, ix)
	return claimed
}

// decideLocked is autoAllowLocked for a request uam may answer. It also names
// the gate that decided, "" while a Ship's limits are not read yet.
func (m *Manager) decideLocked(s *webSession, ix *interaction) (claimed bool, gate string) {
	assisted := s.mode == store.ModeAssisted && !s.modeChange.leavingAssisted && ix.Assisted.Recommendation == "approve" && ix.Assisted.Model == assistedApprovalModel
	shipped := false
	if s.mode != store.ModeYolo && !assisted {
		if shipped = m.shipAllowsLocked(s, ix); ix.judged() {
			return true, ""
		} else if !shipped {
			return false, "the mode leaves it to the owner"
		}
	} else {
		ix.ship = nil // its verdict no longer decides
	}
	decision := allowOnceDecision(ix)
	gate = "allow all"
	if s.mode != store.ModeYolo {
		gate = "ship"
		if !shipped {
			decision, gate = ix.Assisted.Accept, "assisted review"
		}
		// The request the CLI raises for a call preToolUse made ask says
		// why in its own text; another held one tells the owner here.
		if s.askedLocked(ix) {
			return false, "asked before the call"
		}
		if ix.Hold = m.usesUAMLocked(append([]string{ix.Command, ix.ToolArgs}, ix.URLs...)...); ix.Hold != "" {
			return false, "uses UAM"
		}
		if ix.LeavesSandbox && decision == "" {
			ix.Hold = sandboxHold
			return false, "leaves the sandbox"
		}
	}
	if decision == "" {
		return false, "the provider wants a person"
	}
	ix.shipped = shipped
	m.allowOnceLocked(s, ix, decision, assisted)
	return true, gate
}

// autoAnswerableLocked reports whether uam may answer ix on its own at all:
// a pending permission request of an open Thread whose mode is known, not
// already being answered. The caller holds m.mu.
func (m *Manager) autoAnswerableLocked(s *webSession, ix *interaction) bool {
	return !s.modeChange.unknown && !m.closed && !s.removed && s.conv != nil && ix.Kind == agentapi.InteractionPermission &&
		ix.State == agentapi.InteractionPending && !ix.answering
}

// askedLocked reports whether ix is the request of a call preToolUse made
// ask. The caller holds m.mu.
func (s *webSession) askedLocked(ix *interaction) bool {
	return ix.ToolCallID != "" && slices.Contains(s.asks.calls, ix.ToolCallID)
}

// allowOnceDecision is ix's single-use allow option, "" without one: the
// provider's policy then says a person must decide.
func allowOnceDecision(ix *interaction) string {
	for _, o := range ix.Options {
		if o.AllowOnce && !o.Reject {
			return o.ID
		}
	}
	return ""
}

// allowOnceLocked claims ix and answers it with decision, a single-use
// allow, recorded as allowed by an assisted review or yolo. The caller holds
// m.mu.
func (m *Manager) allowOnceLocked(s *webSession, ix *interaction, decision string, assisted bool) {
	conv, id, answer := s.conv, ix.ID, agentapi.Answer{Decision: decision, Auto: true, Assisted: assisted}
	mode, stopSeq, retried := s.mode, s.stop.seq, ix.autoRetried
	ix.answering, ix.yolo, ix.assisted, ix.ship = true, true, assisted, nil
	m.wg.Add(1)
	go func() {
		defer log.Recover("automatic approval", &m.mu)
		defer m.wg.Done()
		if _, err := m.respond(s, ix, conv, id, answer); err != nil {
			log.Warn("web automatic approval failed", "thread", s.id, "request", id, "error", err)
			var failure *Error
			if retried || !errors.As(err, &failure) || failure.Status != http.StatusBadGateway {
				return
			}
			select {
			case <-m.ctx.Done():
				return
			case <-time.After(time.Second):
			}
			m.mu.Lock()
			defer m.mu.Unlock()
			if s.conv == conv && s.mode == mode && s.stop.seq == stopSeq && s.asks.index[id] == ix && !ix.autoRetried && !s.budget.limit.Reached && s.stage == StageActive {
				ix.autoRetried, ix.ship = true, nil
				before := m.summaryLocked(s)
				if m.autoAllowLocked(s, ix) {
					m.publishInteractionLocked(s, ix)
					m.changedLocked(s, before)
				}
			}
		}
	}()
}

// autoAllowPendingLocked applies yolo mode to every pending permission
// request of s; the browser learns each claimed one no longer waits for the
// user, and each one whose hold changed. With switched, the owner has just
// switched s to Allow all, and a request yolo mode claims is recorded as
// allowed by that switch.
func (m *Manager) autoAllowPendingLocked(s *webSession, switched bool) {
	for _, ix := range s.asks.all {
		hold, judged := ix.Hold, ix.judged()
		if m.autoAllowLocked(s, ix) {
			ix.switched = switched && s.mode == store.ModeYolo && !ix.assisted
			m.publishInteractionLocked(s, ix)
		} else if judged && !ix.judged() {
			m.childAskOnceLocked(s, ix)
			m.publishInteractionLocked(s, ix)
		} else if ix.Hold != hold {
			m.publishInteractionLocked(s, ix)
		}
	}
}

// parseMode validates a Task mode.
func parseMode(mode string) (store.Mode, error) {
	switch store.Mode(mode) {
	case store.ModeSafe, store.ModeYolo, store.ModeAssisted:
		return store.Mode(mode), nil
	}
	return "", newError(http.StatusBadRequest, "mode must be safe, yolo or assisted")
}

// SetMode sets the Task's permission mode at any time, even while a turn
// runs. It applies to permission requests raised afterwards; switching to yolo
// also answers the ones already pending. Switching into or out of assisted
// changes the open conversation's mode first (setAssistedMode). Leaving yolo
// also sets the Tasks it started that still have its yolo to safe
// (safeChildrenLocked).
func (m *Manager) SetMode(id, mode string) (SessionSummary, error) {
	return m.setMode(id, mode, false)
}

// setMode is SetMode; opHeld says the caller already holds s.op (a
// permission command), which a change into or out of assisted needs.
func (m *Manager) setMode(id, mode string, opHeld bool) (SessionSummary, error) {
	md, err := parseMode(mode)
	if err != nil {
		return SessionSummary{}, err
	}
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if md == store.ModeAssisted || s.mode == store.ModeAssisted || s.modeChange.unknown {
		m.mu.Unlock()
		if !opHeld {
			s.op.Lock()
			defer s.op.Unlock()
		}
		return m.setAssistedMode(s, md)
	}
	defer m.mu.Unlock()
	if err := s.readOnlyLocked(); err != nil {
		return SessionSummary{}, err
	}
	before := m.summaryLocked(s)
	s.mode, s.modeChange.inherited = md, false
	m.autoAllowPendingLocked(s, before.Mode != string(store.ModeYolo))
	m.changedLocked(s, before)
	m.safeChildrenLocked(s, before.Mode)
	return m.summaryLocked(s), nil
}

// safeChildrenLocked runs after a change of s's mode from was. When s left
// yolo, what the owner approved for that free run ends, and the Tasks it
// started that still have the yolo they took from it (modeChange.inherited,
// and in yolo now) leave yolo too, to safe. One whose mode the owner set
// keeps it, and one whose mode is unknown allows nothing on its own until the
// owner sets it.
func (m *Manager) safeChildrenLocked(s *webSession, was string) {
	if was != string(store.ModeYolo) || s.mode == store.ModeYolo && !s.modeChange.unknown {
		return
	}
	s.modeChange.leftYolo++
	s.asks.withdrawApprovalLocked()
	for _, c := range m.sessions {
		if c.origin.spawnedBy != s.id || !c.modeChange.inherited || c.removed || c.mode != store.ModeYolo {
			continue
		}
		// A child whose runtime mode is unknown still records Safe, which
		// its next open or mode change applies.
		before := m.summaryLocked(c)
		c.mode, c.modeChange.inherited = store.ModeSafe, false
		m.changedLocked(c, before)
		m.safeChildrenLocked(c, before.Mode) // it left yolo too
	}
}

// setAssistedMode is SetMode into or out of assisted, or out of an unknown
// mode; the caller holds s.op, which keeps opens out, so the conversation it
// changes stays the open one. The mode is recorded only after the runtime
// applied it; a closed conversation gets it at its next open. While the
// runtime leaves assisted, its approving reviews no longer allow requests on
// their own. When the change fails or times out, the runtime's mode is read
// back and adopted; if that fails too, the mode is unknown and nothing is
// allowed automatically until a later change sets it.
func (m *Manager) setAssistedMode(s *webSession, md store.Mode) (SessionSummary, error) {
	if md == store.ModeAssisted {
		m.syncAssisted(s.provider)
	}
	m.mu.Lock()
	err := s.readOnlyLocked()
	switch {
	case s.removed:
		err = newError(http.StatusNotFound, msgSessionNotFound)
	case err == nil && md == store.ModeAssisted && s.mode != store.ModeAssisted:
		err = m.assistedSupportLocked(s.provider)
	}
	conv, toggle := s.conv, (md == store.ModeAssisted) != (s.mode == store.ModeAssisted) || s.modeChange.unknown
	if err == nil && conv != nil && toggle && s.mode == store.ModeAssisted {
		s.modeChange.leavingAssisted = true
	}
	m.mu.Unlock()
	if err != nil {
		return SessionSummary{}, err
	}
	if conv != nil && toggle {
		var uncertain bool
		ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
		uncertain, err = setAssistedPermissions(ctx, s.id, conv, approvalModel(md))
		cancel()
		if err != nil && md == store.ModeAssisted {
			m.syncAssisted(s.provider)
		}
		if err != nil {
			return m.assistedModeFailed(s, conv, md, err, uncertain)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s.modeChange.leavingAssisted = false
	if s.removed {
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	before := m.summaryLocked(s)
	s.mode, s.modeChange.unknown, s.modeChange.inherited = md, false, false
	m.autoAllowPendingLocked(s, before.Mode != string(store.ModeYolo))
	m.changedLocked(s, before)
	m.safeChildrenLocked(s, before.Mode)
	return m.summaryLocked(s), nil
}

// modeReadTimeout bounds reading the runtime's permission mode back.
const modeReadTimeout = 10 * time.Second

// assistedModeFailed records the outcome of a refused or uncertain change of
// conv's mode to md. A refusal changed nothing. After an uncertain one the
// runtime's mode is read back: the mode it reports is adopted, and the change
// succeeded if that is md; an unreadable mode is unknown.
func (m *Manager) assistedModeFailed(s *webSession, conv agentapi.Conversation, md store.Mode, setErr error, uncertain bool) (SessionSummary, error) {
	on, readErr := false, error(nil)
	if uncertain {
		ctx, cancel := context.WithTimeout(m.ctx, modeReadTimeout)
		on, readErr = conv.(agentapi.AssistedPermissionSetter).AssistedPermissionsOn(ctx)
		cancel()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s.modeChange.leavingAssisted = false
	if s.removed {
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	before := m.summaryLocked(s)
	switch {
	case !uncertain, errors.Is(readErr, agentapi.ErrClosed):
		// Unchanged, or the next open applies the recorded mode.
	case readErr != nil:
		m.warnThread(s.id, "web permission mode read-back failed", "error", readErr)
		s.modeChange.unknown = true
	default:
		// The runtime's mode is known again; when it is the one asked for,
		// the owner's choice stands as a confirmed change's does.
		s.modeChange.unknown = false
		if on == (md == store.ModeAssisted) {
			s.modeChange.inherited = false
		}
		switch {
		case on:
			s.mode = store.ModeAssisted
		case md != store.ModeAssisted:
			s.mode = md
		case before.ModeUnknown:
			// Manual read-back cannot confirm a previous Allow all choice.
			s.mode, s.modeChange.inherited = store.ModeSafe, false
		}
	}
	m.autoAllowPendingLocked(s, before.Mode != string(store.ModeYolo))
	m.changedLocked(s, before)
	m.safeChildrenLocked(s, before.Mode)
	if uncertain && readErr == nil && on == (md == store.ModeAssisted) {
		return m.summaryLocked(s), nil
	}
	return SessionSummary{}, setErr
}

// setAssistedPermissions changes conv's runtime permission mode; a closed
// conversation gets the recorded mode at its next open. Uncertain reports
// that the runtime may have applied the change despite the error.
func setAssistedPermissions(ctx context.Context, id string, conv agentapi.Conversation, approvalModel string) (uncertain bool, err error) {
	setter, ok := conv.(agentapi.AssistedPermissionSetter)
	if !ok {
		return false, newError(http.StatusConflict, "this provider does not support assisted permissions")
	}
	err = setter.SetAssistedPermissions(ctx, approvalModel)
	switch {
	case err == nil, errors.Is(err, agentapi.ErrClosed):
		return false, nil
	case errors.Is(err, agentapi.ErrUnsupported):
		return false, newError(http.StatusConflict, "this runtime does not support assisted permissions")
	default:
		log.Warn("web permission mode change failed", "thread", id, "error", err)
		return true, newError(http.StatusBadGateway, "could not change the permission mode: %s", shortError(err))
	}
}
