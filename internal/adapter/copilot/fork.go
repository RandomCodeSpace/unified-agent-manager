package copilot

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// ForkSession is optional on the client seam so the existing non-fork
// fixtures retain their ordinary conversation behavior.
func (a sdkClientAdapter) ForkSession(ctx context.Context, req *rpc.SessionsForkRequest) (*rpc.SessionsForkResult, error) {
	server, err := a.server()
	if err != nil {
		return nil, err
	}
	return server.Sessions.Fork(ctx, req)
}

type nativeForkClient interface {
	ForkSession(context.Context, *rpc.SessionsForkRequest) (*rpc.SessionsForkResult, error)
}

// forkJournalClient bounds the existing forward fold without keeping any
// event bodies or SDK cursor beyond this call. A page can contain one
// oversized native event; the fold retains only small exact identities.
type forkJournalClient struct {
	sdkClient
	pages int
}

func (c *forkJournalClient) ReadEvents(ctx context.Context, req *rpc.SessionsReadPersistedEventsRequest) (*rpc.EventsReadResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	c.pages++
	page, err := c.sdkClient.ReadEvents(ctx, req)
	if err != nil || page == nil || c.pages <= webReadPages {
		return page, err
	}
	// Finish the pinned snapshot without folding any more events. There
	// is no release RPC, so readForward must follow the cursor to the end.
	if page.HasMore {
		return &rpc.EventsReadResult{Cursor: page.Cursor, CursorStatus: page.CursorStatus, HasMore: true}, nil
	}
	return nil, errors.New("conversation is too large to verify its branch boundary")
}

func (p *webProvider) ReadForkBoundary(ctx context.Context, req agentapi.ForkBoundaryRequest) (agentapi.ForkBoundary, error) {
	client, err := p.ensureStarted(ctx)
	if err != nil {
		return agentapi.ForkBoundary{}, err
	}
	return p.readForkBoundary(ctx, client, req)
}

func (p *webProvider) readForkBoundary(ctx context.Context, client sdkClient, req agentapi.ForkBoundaryRequest) (agentapi.ForkBoundary, error) {
	boundary, _, _, err := p.readBoundary(ctx, client, req)
	return boundary, err
}

// awaitIdle waits for the end of a silent turn (keep_cache.go) in the open
// conversation id: its events would change the record while it is read.
func (p *webProvider) awaitIdle(ctx context.Context, id string) error {
	p.mu.Lock()
	convs := slices.Collect(maps.Keys(p.convs))
	p.mu.Unlock()
	for _, c := range convs {
		if c.ID() == id {
			return c.awaitIdle(ctx)
		}
	}
	return nil
}

// readBoundary also returns the visible root owner IDs from the selected one
// on, newest MaxRewindDiscarded kept, and their total: a rewind's suffix.
func (p *webProvider) readBoundary(ctx context.Context, client sdkClient, req agentapi.ForkBoundaryRequest) (agentapi.ForkBoundary, []string, int, error) {
	if req.ConversationID == "" || req.UserItemID == "" || len(req.UserItemID) > 256 {
		return agentapi.ForkBoundary{}, nil, 0, agentapi.ErrItemNotFound
	}
	if err := p.awaitIdle(ctx, req.ConversationID); err != nil {
		return agentapi.ForkBoundary{}, nil, 0, err
	}
	for attempt := 1; ; attempt++ {
		scan := boundaryScan{user: req.UserItemID}
		tail, invalid, err := p.foldBoundary(ctx, client, req.ConversationID, scan.step)
		if errors.Is(err, errJournalChanged) && attempt < webWindowAttempts {
			continue
		}
		if err != nil {
			return agentapi.ForkBoundary{}, nil, 0, err
		}
		if invalid || scan.matches > 1 {
			return agentapi.ForkBoundary{}, nil, 0, errors.New("the recorded branch boundary is ambiguous")
		}
		if scan.matches == 0 {
			return agentapi.ForkBoundary{}, nil, 0, agentapi.ErrItemNotFound
		}
		if !scan.settled {
			return agentapi.ForkBoundary{}, nil, 0, agentapi.ErrBusy
		}
		scan.boundary.TailEventID = tail
		return scan.boundary, scan.suffix, scan.turns, nil
	}
}

type boundaryKind uint8

const (
	stepPrompt boundaryKind = iota // a root prompt
	stepSteer                      // a steering message or an autopilot continuation
	stepTurnStart
	stepMessage
	stepTurnEnd
	stepTaskComplete
	stepIdle
	stepKeep // a message that keeps the cache active
)

// boundaryStep is what a branch boundary reads of one recorded root event:
// small exact identities, never an event body.
type boundaryStep struct {
	kind boundaryKind
	// flag is, of a message, that it requested no tools; of a task
	// completion, that it was not rejected; of an idle, that it ends the run
	// whether or not the task completed.
	flag  bool
	event string // a root prompt's event ID
	owner string // a root prompt's visible item ID
}

// boundaryStepBytes is what a step holds besides its IDs.
const boundaryStepBytes = 40

// boundaryStepOf is the step ev records; false for an event no boundary reads.
func boundaryStepOf(ev copilot.SessionEvent) (boundaryStep, bool) {
	if agentOf(ev) != "" {
		return boundaryStep{}, false
	}
	switch d := ev.Data.(type) {
	case *rpc.UserMessageData:
		if keepsCache(d) {
			return boundaryStep{kind: stepKeep}, true
		}
		root := (d.Delivery == nil || *d.Delivery != rpc.UserMessageDeliverySteering) && (d.IsAutopilotContinuation == nil || !*d.IsAutopilotContinuation) && !stallContinuation(d) && !autopilotNudge(d)
		if !root {
			return boundaryStep{kind: stepSteer}, true
		}
		owner := ev.ID
		if d.MessageID != nil && *d.MessageID != "" {
			owner = *d.MessageID
		}
		return boundaryStep{kind: stepPrompt, event: strings.Clone(ev.ID), owner: strings.Clone(owner)}, true
	case *rpc.AssistantTurnStartData:
		return boundaryStep{kind: stepTurnStart}, true
	case *rpc.AssistantMessageData:
		return boundaryStep{kind: stepMessage, flag: len(d.ToolRequests) == 0}, true
	case *rpc.AssistantTurnEndData:
		return boundaryStep{kind: stepTurnEnd}, true
	case *rpc.SessionTaskCompleteData:
		// Only an explicit request to continue keeps the run going.
		return boundaryStep{kind: stepTaskComplete, flag: completionDecision(d) != agentapi.CompletionRejected}, true
	case *rpc.SessionIdleData:
		return boundaryStep{kind: stepIdle, flag: d.Mode == nil || *d.Mode != rpc.SessionModeAutopilot || d.Aborted != nil && *d.Aborted}, true
	}
	return boundaryStep{}, false
}

// boundaryScan folds a journal's steps, oldest first, into the boundary of
// the root prompt user and the rewind suffix from it on.
type boundaryScan struct {
	user           string
	boundary       agentapi.ForkBoundary
	matches, turns int
	suffix         []string
	// The CLI journal records no session.idle. The latest turn has ended
	// at the root step end whose message requested no tools, or at an
	// accepted task completion; a later step start reopens it.
	settled, taskComplete, final bool
	// silent is set from a message that keeps the cache active to the end of
	// the model call that answers it, and asked once that call began: they are
	// no part of any turn, also when no answer came.
	silent, asked bool
}

// silentStep reports whether st belongs to a silent turn.
func (s *boundaryScan) silentStep(st boundaryStep) bool {
	switch {
	case st.kind == stepKeep:
		s.silent, s.asked = true, false
	case !s.silent:
		return false
	case st.kind == stepTurnStart && !s.asked:
		s.asked = true
	case st.kind == stepMessage && st.flag:
	case st.kind == stepTurnEnd:
		s.silent = false
	default: // it became a real turn, or another one follows
		s.silent = false
		return false
	}
	return true
}

func (s *boundaryScan) step(st boundaryStep) {
	if s.silentStep(st) {
		return
	}
	// The selected turn is the journal's latest so far.
	latest := s.boundary.UserEventID != "" && s.boundary.ToEventID == ""
	switch st.kind {
	case stepSteer:
		if latest {
			s.settled, s.taskComplete = false, false
		}
	case stepPrompt:
		if latest {
			s.boundary.ToEventID = st.event
			s.settled = true
		}
		if st.owner == s.user {
			s.matches++
			if s.matches == 1 {
				s.boundary.UserEventID = st.event
				s.settled, s.taskComplete = false, false
			}
		}
		if s.boundary.UserEventID != "" {
			s.turns++
			if len(s.suffix) == agentapi.MaxRewindDiscarded {
				s.suffix = slices.Delete(s.suffix, 0, 1)
			}
			s.suffix = append(s.suffix, st.owner)
		}
	case stepTurnStart:
		if latest {
			s.settled, s.final = false, false
		}
	case stepMessage:
		s.final = st.flag
	case stepTurnEnd:
		if latest && s.final {
			s.settled = true
		}
	case stepTaskComplete:
		s.taskComplete, s.final = true, st.flag
		if latest && s.final {
			s.settled = true
		}
	case stepIdle:
		if latest && (st.flag || s.taskComplete) {
			s.settled = true
		}
	}
}

func (p *webProvider) Fork(ctx context.Context, req agentapi.ForkRequest) (string, error) {
	client, err := p.ensureStarted(ctx)
	if err != nil {
		return "", err
	}
	forker, ok := client.(nativeForkClient)
	if !ok {
		return "", agentapi.ErrUnsupported
	}
	current, err := p.readForkBoundary(ctx, client, req.ForkBoundaryRequest)
	if err != nil {
		return "", err
	}
	if current != req.Boundary {
		return "", errors.New("the recorded conversation changed before branching; choose the turn again")
	}
	params := &rpc.SessionsForkRequest{SessionID: req.ConversationID}
	if current.ToEventID != "" {
		params.ToEventID = &current.ToEventID
	}
	res, err := forker.ForkSession(ctx, params)
	if err != nil {
		return "", fmt.Errorf("%w: %s", agentapi.ErrForkUncertain, errText(err))
	}
	if res == nil || res.SessionID == "" {
		return "", agentapi.ErrForkUncertain
	}
	return res.SessionID, nil
}
