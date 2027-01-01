package web

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Rewind receipt states. pending is saved before the native request; a
// restart reads it as uncertain. applied and uncertain hold the Task until a
// reread: applied clears itself once the record is read again, uncertain only
// through ReconcileRewind.
const (
	rewindPending   = "pending"
	rewindApplied   = "applied"
	rewindUncertain = "uncertain"
	rewindDone      = "done"

	rewindReasonSharedFolder      = "shared-folder"
	rewindReasonSharedCheckFailed = "shared-folder-check-failed"
)

// RewindPreview is the readonly effect of rewinding to before an owner
// message. Token binds the confirmation to this exact preview.
type RewindPreview struct {
	UserItemID     string                     `json:"user_item_id"`
	Token          string                     `json:"token"`
	Turns          int                        `json:"turns"`
	FilesAvailable bool                       `json:"files_available"`
	FilesReason    string                     `json:"files_reason,omitempty"`
	Files          agentapi.NativeTurnChanges `json:"files"`
}

// RewindRequest confirms one previewed rewind. Mode is conversation or
// conversation-and-files.
type RewindRequest struct {
	UserItemID string `json:"user_item_id"`
	Mode       string `json:"mode"`
	Token      string `json:"token"`
	RequestID  string `json:"request_id"`
}

// RewindReceipt is the recorded state and native result of one request.
type RewindReceipt struct {
	RequestID       string                 `json:"request_id"`
	UserItemID      string                 `json:"user_item_id"`
	Mode            string                 `json:"mode"`
	State           string                 `json:"state"`
	Result          *agentapi.RewindResult `json:"result,omitempty"`
	ReconcileFailed bool                   `json:"reconcile_failed,omitempty"`
	// Released means the owner cleared the hold with the outcome unknown.
	Released bool `json:"released,omitempty"`
}

// RewindStatus is the summary of a receipt that still holds the Task.
type RewindStatus struct {
	RequestID string `json:"request_id"`
	State     string `json:"state"`
	Mode      string `json:"mode"`
	Outcome   string `json:"outcome,omitempty"`
	// ReconcileFailed offers the explicit release.
	ReconcileFailed bool `json:"reconcile_failed,omitempty"`
}

var errRewindUnreconciled = &Error{Status: http.StatusConflict, Code: "rewind_unreconciled", Message: "the last rewind must be reconciled first: reread the conversation and check the files"}
var errRewindStale = &Error{Status: http.StatusConflict, Code: "rewind_stale", Message: "the conversation or its captured files changed; review the rewind again"}

func (s *webSession) rewindHoldLocked() error {
	if s.rewind != nil && s.rewind.State != rewindDone {
		return errRewindUnreconciled
	}
	return nil
}

func (s *webSession) rewindSummary() RewindStatus {
	r := s.rewind
	if r == nil || r.State == rewindDone {
		return RewindStatus{}
	}
	var res agentapi.RewindResult
	_ = json.Unmarshal(r.Result, &res)
	return RewindStatus{RequestID: r.RequestID, State: r.State, Mode: r.Mode, Outcome: res.Outcome, ReconcileFailed: r.ReconcileFailed}
}

func receiptOf(r *store.WebRewind) RewindReceipt {
	out := RewindReceipt{RequestID: r.RequestID, UserItemID: r.UserItemID, Mode: r.Mode, State: r.State, ReconcileFailed: r.ReconcileFailed, Released: r.Released}
	if len(r.Result) > 0 {
		var res agentapi.RewindResult
		if json.Unmarshal(r.Result, &res) == nil {
			out.Result = &res
		}
	}
	return out
}

// loadedRewind reads a request whose native result never landed as uncertain.
func loadedRewind(r *store.WebRewind) *store.WebRewind {
	r = r.Clone()
	if r != nil && r.State != rewindApplied && r.State != rewindUncertain && r.State != rewindDone {
		r.State = rewindUncertain
	}
	return r
}

// rereadOwed reports whether the record was not read again since r: the notes of
// the Thread can still tell of what it removed. A released receipt keeps
// ReconcileFailed until then, so a restart in between knows it too.
func rereadOwed(r *store.WebRewind) bool {
	return r != nil && (r.State != rewindDone || r.ReconcileFailed)
}

func validRewindUser(user string) bool {
	return user != "" && len(user) <= 256 && !strings.ContainsAny(user, "\x00\r\n")
}

// rewindTargetLocked admits only an idle, writable Task whose managed
// conversation is already open. Rewind never resumes a conversation.
func (m *Manager) rewindTargetLocked(s *webSession) (agentapi.HistoryRewinder, uint64, error) {
	switch {
	case m.closed:
		return nil, 0, errShuttingDown
	case s.removed:
		return nil, 0, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if err := s.readOnlyLocked(); err != nil {
		return nil, 0, err
	}
	if err := s.rewindHoldLocked(); err != nil {
		return nil, 0, err
	}
	if s.conv == nil || s.opening != nil {
		return nil, 0, newError(http.StatusConflict, "rewind needs the thread's open conversation; open the thread first")
	}
	rewinder, ok := s.conv.(agentapi.HistoryRewinder)
	if !ok || !m.infos[s.provider].Capabilities.Rewind {
		return nil, 0, newError(http.StatusConflict, "this provider cannot rewind recorded history")
	}
	if err := s.settleableLocked(); err != nil {
		return nil, 0, err
	}
	if s.runsOrWaitsLocked() {
		return nil, 0, newError(http.StatusConflict, "background work is still running; wait for it to finish first")
	}
	return rewinder, s.gen, nil
}

func rewindReadError(err error) error {
	switch {
	case errors.Is(err, agentapi.ErrItemNotFound), errors.Is(err, agentapi.ErrConversationNotFound):
		return newError(http.StatusNotFound, "the exact recorded owner message is no longer available")
	case errors.Is(err, agentapi.ErrBusy):
		return newError(http.StatusConflict, "the conversation is still working; wait for it to settle")
	case errors.Is(err, agentapi.ErrUnsupported):
		return newError(http.StatusConflict, "this conversation cannot rewind its recorded history")
	case errors.Is(err, agentapi.ErrClosed):
		return newError(http.StatusConflict, "the conversation closed; open the thread again")
	default:
		return newError(http.StatusBadGateway, "could not read the rewind preview: %s", shortError(err))
	}
}

func rewindToken(gen uint64, convID, user string, p agentapi.RewindPreview, disk []string) string {
	data, _ := json.Marshal(struct {
		Gen        uint64
		Conv, User string
		Preview    agentapi.RewindPreview
		Discarded  []string
		Disk       []string
	}{gen, convID, user, p, p.Discarded, disk})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// maxRewindDigestBytes bounds the content hashed per previewed file; a
// larger one is bound by its size and modification time only.
const maxRewindDigestBytes = 4 << 20

// rewindDiskState is the current state of each previewed file. The native
// preview reports only the recorded changes, so an outside edit after a
// preview leaves it unchanged; the token binds this state too.
func rewindDiskState(p agentapi.RewindPreview) []string {
	if !p.FilesAvailable {
		return nil
	}
	out := make([]string, 0, len(p.Files.Entries))
	for _, f := range p.Files.Entries {
		out = append(out, fileState(f.Path))
	}
	return out
}

func fileState(path string) string {
	state, _ := verifiedFileState(path)
	return state
}

// Only absence or a full content digest can support approval of a deletion.
func verifiedFileState(path string) (string, bool) {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return "absent", true
	}
	if err != nil {
		return "unreadable", false
	}
	state := fmt.Sprintf("%s %d %d", info.Mode(), info.Size(), info.ModTime().UnixNano())
	if !info.Mode().IsRegular() || info.Size() > maxRewindDigestBytes {
		return state, false
	}
	// O_NONBLOCK keeps a FIFO swapped in after the check from blocking.
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0) // #nosec G304 -- a path the provider previewed; only its digest is kept.
	if err != nil {
		return state + " unreadable", false
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	if n, err := io.Copy(h, io.LimitReader(f, maxRewindDigestBytes+1)); err != nil || n != info.Size() {
		return state + " unreadable", false
	}
	return state + " " + hex.EncodeToString(h.Sum(nil)), true
}

// rewindFolder returns the folder or git checkout root that a file rewind of
// workdir writes to. A missing workdir, or anything but git saying the
// folder is in no repository (git missing included), fails closed.
func rewindFolder(ctx context.Context, workdir string) (top string, isRepo bool, err error) {
	if workdir == "" {
		return "", false, errors.New("thread has no folder")
	}
	repo, reason, err := openRepo(ctx, workdir)
	if err != nil {
		return "", false, err
	}
	if repo != nil {
		return repo.top, true, nil
	}
	if reason != noWorkTree {
		return "", false, errors.New(reason)
	}
	return workdir, false, nil
}

func rewindFilesUnavailableError(reason string, shared []string) error {
	switch reason {
	case rewindReasonSharedFolder:
		return &Error{Status: http.StatusConflict, Code: codeSharedFolder,
			Message: fmt.Sprintf("cannot rewind files while %s; choose conversation only, settle the other thread, or use a worktree", formatSharedThreads(shared))}
	case rewindReasonSharedCheckFailed:
		return &Error{Status: http.StatusConflict, Code: codeSharedFolder,
			Message: "cannot rewind files because uam could not verify whether another active thread shares this folder; choose conversation only"}
	default:
		return newError(http.StatusConflict, "file restore is unavailable for this conversation; choose conversation only")
	}
}

type rewindRead struct {
	rewinder agentapi.HistoryRewinder
	preview  agentapi.RewindPreview
	token    string
	top      string
	isRepo   bool
	shared   []string
}

// readRewind previews under s.op and rechecks that the same conversation is
// still current and idle afterwards.
func (m *Manager) readRewind(s *webSession, user string) (rewindRead, error) {
	m.mu.Lock()
	rewinder, gen, err := m.rewindTargetLocked(s)
	conv, convID, workdir := s.conv, s.convID, s.workdir
	m.mu.Unlock()
	if err != nil {
		return rewindRead{}, err
	}
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	defer cancel()
	preview, err := rewinder.PreviewRewind(ctx, user)
	if err != nil {
		return rewindRead{}, rewindReadError(err)
	}
	// The token binds what the conversation offers, not who shares the
	// folder: Rewind rechecks that for the files mode under the write gate.
	token := rewindToken(gen, convID, user, preview, rewindDiskState(preview))
	var (
		top    string
		isRepo bool
		shared []string
	)
	if preview.FilesAvailable {
		var checkErr error
		top, isRepo, checkErr = rewindFolder(ctx, workdir)
		if checkErr == nil {
			shared, checkErr = m.sharedFolderThreads(ctx, top, isRepo, s)
		}
		switch {
		case checkErr != nil:
			preview.FilesAvailable = false
			preview.FilesReason = rewindReasonSharedCheckFailed
		case len(shared) > 0:
			preview.FilesAvailable = false
			preview.FilesReason = rewindReasonSharedFolder
		}
	}
	m.mu.Lock()
	_, now, err := m.rewindTargetLocked(s)
	changed := now != gen || s.conv != conv || s.convID != convID
	m.mu.Unlock()
	if err != nil {
		return rewindRead{}, err
	}
	if changed {
		return rewindRead{}, errRewindStale
	}
	return rewindRead{
		rewinder: rewinder,
		preview:  preview,
		token:    token,
		top:      top,
		isRepo:   isRepo,
		shared:   shared,
	}, nil
}

// PreviewRewind reads what rewinding to before the owner message user would
// remove and restore. It changes nothing.
func (m *Manager) PreviewRewind(id, user string) (RewindPreview, error) {
	if !validRewindUser(user) {
		return RewindPreview{}, newError(http.StatusBadRequest, "choose an exact recorded owner message")
	}
	s, err := m.lookup(id)
	if err != nil {
		return RewindPreview{}, err
	}
	s.op.Lock()
	defer s.op.Unlock()
	r, err := m.readRewind(s, user)
	if err != nil {
		return RewindPreview{}, err
	}
	p := r.preview
	return RewindPreview{UserItemID: user, Token: r.token, Turns: p.Turns, FilesAvailable: p.FilesAvailable, FilesReason: p.FilesReason, Files: p.Files}, nil
}

// Rewind executes a confirmed preview once. The receipt is saved before the
// native request; a repeated request ID returns it without another request.
func (m *Manager) Rewind(id string, req RewindRequest) (RewindReceipt, error) {
	if err := checkRewindRequest(req); err != nil {
		return RewindReceipt{}, err
	}
	done, err := m.beginChange()
	if err != nil {
		return RewindReceipt{}, err
	}
	defer done()
	s, err := m.lookup(id)
	if err != nil {
		return RewindReceipt{}, err
	}
	s.op.Lock()
	defer s.op.Unlock()
	if out, found, err := m.recordedRewind(s, req); found {
		return out, err
	}
	// Like a send, never under another process holding the conversation. The
	// check releases s.op, so a request that finished meanwhile is replayed.
	holderErr := m.checkHolder(s)
	if out, found, err := m.recordedRewind(s, req); found {
		return out, err
	}
	if holderErr != nil {
		return RewindReceipt{}, holderErr
	}
	r, err := m.readRewind(s, req.UserItemID)
	if err != nil {
		return RewindReceipt{}, err
	}
	if req.Mode == agentapi.RewindConversationAndFiles && !r.preview.FilesAvailable {
		return RewindReceipt{}, rewindFilesUnavailableError(r.preview.FilesReason, r.shared)
	}
	if r.token != req.Token {
		return RewindReceipt{}, errRewindStale
	}
	releaseWrite := func() {}
	if req.Mode == agentapi.RewindConversationAndFiles {
		if r.top == "" {
			return RewindReceipt{}, rewindFilesUnavailableError(rewindReasonSharedCheckFailed, nil)
		}
		unlock, err := m.beginWrite(r.top)
		if err != nil {
			return RewindReceipt{}, err
		}
		releaseWrite = sync.OnceFunc(unlock)
		defer releaseWrite()
		if err := m.refuseSharedRewind(s, r); err != nil {
			return RewindReceipt{}, err
		}
	}
	// The durable receipt precedes the native request.
	previous, err := m.reserveRewind(s, req, r.preview)
	if err != nil {
		return RewindReceipt{}, err
	}
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	defer cancel()
	result, err := r.rewinder.Rewind(ctx, r.preview.UserEventID, req.Mode)
	releaseWrite()
	if err != nil && !errors.Is(err, agentapi.ErrRewindUncertain) {
		m.dropRewind(s, previous, errors.Is(err, agentapi.ErrUnsupported))
		return RewindReceipt{}, rewindReadError(err)
	}
	if err != nil {
		log.Warn("native rewind result is unknown", "thread", id, "error", err)
		return m.recordRewind(s, nil), nil
	}
	return m.recordRewind(s, &result), nil
}

func checkRewindRequest(req RewindRequest) error {
	if !validRequestID(req.RequestID) {
		return newError(http.StatusBadRequest, msgRequestIDNotUUID)
	}
	if !validRewindUser(req.UserItemID) {
		return newError(http.StatusBadRequest, "choose an exact recorded owner message")
	}
	if req.Mode != agentapi.RewindConversation && req.Mode != agentapi.RewindConversationAndFiles {
		return newError(http.StatusBadRequest, "mode must be conversation or conversation-and-files")
	}
	return nil
}

// refuseSharedRewind refuses to restore files in a folder that another Thread
// works in. The caller holds the folder's write gate, so none starts there now.
func (m *Manager) refuseSharedRewind(s *webSession, r rewindRead) error {
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	shared, err := m.sharedFolderThreads(ctx, r.top, r.isRepo, s)
	cancel()
	if err != nil {
		return rewindFilesUnavailableError(rewindReasonSharedCheckFailed, nil)
	}
	if len(shared) > 0 {
		return rewindFilesUnavailableError(rewindReasonSharedFolder, shared)
	}
	return nil
}

// reserveRewind saves the pending receipt of a rewind that p previewed, and
// returns the receipt it replaces, for dropRewind. When it fails, that one is
// back. The caller holds s.op.
func (m *Manager) reserveRewind(s *webSession, req RewindRequest, p agentapi.RewindPreview) (previous *store.WebRewind, err error) {
	m.mu.Lock()
	_, gen, err := m.rewindTargetLocked(s)
	if err != nil {
		m.mu.Unlock()
		return nil, err
	}
	conv, previous := s.conv, s.rewind
	s.rewind = &store.WebRewind{RequestID: req.RequestID, UserItemID: req.UserItemID, UserEventID: p.UserEventID, Mode: req.Mode, State: rewindPending, Discarded: s.turn.usersAmong(p.Discarded), CreatedAt: m.now()}
	m.dirty[s.id] = struct{}{}
	m.mu.Unlock()
	if err := m.flush(); err != nil {
		m.mu.Lock()
		s.rewind = previous
		m.dirty[s.id] = struct{}{}
		m.mu.Unlock()
		return nil, newError(http.StatusServiceUnavailable, "could not save the rewind request; nothing was changed: %s", shortError(err))
	}
	m.mu.Lock()
	if s.removed || s.conv != conv || s.gen != gen {
		s.rewind = previous
		m.dirty[s.id] = struct{}{}
		m.mu.Unlock()
		if err := m.flush(); err != nil {
			log.Warn("release stale rewind receipt failed", "thread", s.id, "error", err)
		}
		return nil, errRewindStale
	}
	m.mu.Unlock()
	return previous, nil
}

// usersAmong are the owner messages of discarded that began a turn uam knows,
// in the order of the turns.
func (turn *threadTurn) usersAmong(discarded []string) []string {
	gone := make(map[string]bool, len(discarded))
	for _, user := range discarded {
		gone[user] = true
	}
	var out []string
	for _, t := range turn.timings {
		if t.UserItemID != "" && gone[t.UserItemID] && !slices.Contains(out, t.UserItemID) {
			out = append(out, t.UserItemID)
		}
	}
	return out
}

// dropRewind puts the previous receipt back: the provider refused the rewind
// before the native request was sent, so nothing changed. One that has no
// rewind is not offered it again.
func (m *Manager) dropRewind(s *webSession, previous *store.WebRewind, unsupported bool) {
	m.mu.Lock()
	s.rewind = previous
	m.dirty[s.id] = struct{}{}
	if unsupported {
		before := m.summaryLocked(s)
		info := m.infos[s.provider]
		info.Capabilities.Rewind = false
		m.infos[s.provider] = info
		m.changedLocked(s, before)
	}
	m.mu.Unlock()
	if err := m.flush(); err != nil {
		log.Warn("release refused rewind receipt failed", "thread", s.id, "error", err)
	}
}

// rewindOutcome is the state of a receipt with this native result, nil for one
// that is not known, and whether the record lost the turns.
func rewindOutcome(result *agentapi.RewindResult) (state string, truncated bool) {
	if result == nil {
		return rewindUncertain, false
	}
	switch result.Outcome {
	case "success", "checkpoint-cleanup-failed", "snapshot-prune-failed":
		return rewindApplied, true
	case "truncation-failed", "rollback-incomplete":
		return rewindApplied, false
	}
	return rewindDone, false
}

// recordRewind keeps the native result of the pending rewind, nil when it is
// not known. Unless the rewind changed nothing, it closes the conversation and
// reads the record again.
func (m *Manager) recordRewind(s *webSession, result *agentapi.RewindResult) RewindReceipt {
	state, truncated := rewindOutcome(result)
	// The prune must not run while a flush appends the records it removes.
	m.persistMu.Lock()
	m.mu.Lock()
	before := m.summaryLocked(s)
	rec := s.rewind.Clone()
	rec.State = state
	if result != nil {
		rec.Result, _ = json.Marshal(result)
	}
	if truncated {
		m.pruneRewoundLocked(s, rec.Discarded)
	}
	if state != rewindUncertain {
		rec.Discarded = nil
	}
	s.rewind = rec
	var closeConv agentapi.Conversation
	if state != rewindDone {
		closeConv = m.resetRewoundLocked(s)
	}
	m.dirty[s.id] = struct{}{}
	m.changedLocked(s, before)
	out := receiptOf(rec)
	m.mu.Unlock()
	m.persistMu.Unlock()
	if state != rewindDone {
		m.rereadRewound(s, closeConv)
	}
	if err := m.flush(); err != nil {
		log.Warn("persist rewind result failed", "thread", s.id, "error", err)
	}
	return out
}

// recordedRewind returns the receipt of a request ID already used on s.
func (m *Manager) recordedRewind(s *webSession, req RewindRequest) (RewindReceipt, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := s.rewind
	if r == nil || r.RequestID != req.RequestID {
		return RewindReceipt{}, false, nil
	}
	if r.UserItemID != req.UserItemID || r.Mode != req.Mode {
		return RewindReceipt{}, true, newError(http.StatusConflict, "this rewind request ID was already used for a different selection")
	}
	return receiptOf(r), true, nil
}

// pruneRewoundLocked drops the turn timings, and their pending snapshot rows,
// of the owner turns the provider confirmed it removed. The caller holds
// persistMu as well: flush takes the rows it appended from the same queues.
func (m *Manager) pruneRewoundLocked(s *webSession, discarded []string) {
	if len(discarded) == 0 {
		return
	}
	gone := make(map[string]bool, len(discarded))
	for _, user := range discarded {
		gone[user] = true
	}
	kept := map[string]bool{}
	s.turn.timings = slices.DeleteFunc(s.turn.timings, func(t TurnTiming) bool {
		if gone[t.UserItemID] {
			return true
		}
		kept[t.ID] = true
		return false
	})
	s.todos.unsaved = slices.DeleteFunc(s.todos.unsaved, func(r TurnTodos) bool { return !kept[r.TimingID] })
	s.turn.unsavedChanges = slices.DeleteFunc(s.turn.unsavedChanges, func(r TurnChanges) bool { return !kept[r.TimingID] })
	s.turn.timingRevision++
}

// resetRewoundLocked detaches the conversation and forgets everything
// derived from the old record. Billed usage is kept: a rewind is no refund.
// The caller closes the conversation and then rereads the record
// (rereadRewound).
func (m *Manager) resetRewoundLocked(s *webSession) agentapi.Conversation {
	var conv agentapi.Conversation
	if s.conv != nil {
		conv = m.suspendLocked(s, false, "the conversation is rewound")
	}
	s.retry.cancelLocked(false)
	s.history.stopReadLocked()
	m.dropHistoryLocked(s)
	m.expireOwnLocked(s, "the conversation was rewound")
	s.asks.all, s.asks.index, s.asks.shown = nil, map[string]*interaction{}, nil
	s.assist.outcome, s.assist.outcomeVerb, s.assist.suggestions, s.settle.verdict, s.settle.checking = "", nil, nil, nil, 0
	s.turn.activity, s.todos.base, s.todos.promptBase, s.turn.intent = TurnActivity{}, TodoView{}, nil, ""
	s.files.edits, s.files.created, s.files.editsKnown, s.files.editsCut, s.turn.start, s.turn.evidence, s.files.diff = nil, nil, false, false, time.Time{}, nil, nil
	s.files.invalidateNativeDiff()
	// The agent that waited for the subagent is gone. A started Thread stays.
	s.family.childNotes = slices.DeleteFunc(s.family.childNotes, func(n store.WebChildNote) bool { return strings.HasPrefix(n.Key, subagentNoteKey) })
	s.usage.context = nil
	s.listCache.diff, s.listCache.deniedTurn = nil, ""
	s.compaction.summary, s.titles.replies, s.titles.lastReply = "", 0, ""
	s.memory.rewind()
	m.publishHistoryLocked(s)
	return conv
}

// rereadRewound closes the conversation a rewind detached, then starts the
// authoritative reread of the record. The provider writes the conversation's
// usage total as it closes, so a reread started before it would report a
// lower total.
func (m *Manager) rereadRewound(s *webSession, conv agentapi.Conversation) {
	if conv != nil {
		m.closeConversation(conv)
	}
	m.mu.Lock()
	m.viewHistoryLocked(s)
	m.mu.Unlock()
}

// rereadRewindLocked drops the notes of what a rewind removed, and clears an
// applied hold, or the mark of a released one (rereadOwed), once the provider's
// record of the conversation was read again after the rewind.
func (m *Manager) rereadRewindLocked(s *webSession) {
	told := m.dropRewoundNotesLocked(s)
	r := s.rewind
	if r != nil && (r.State == rewindApplied || told && r.State == rewindDone && r.ReconcileFailed) {
		m.finishRewindLocked(s)
		s.rewind.ReconcileFailed = !told
	}
}

func (m *Manager) finishRewindLocked(s *webSession) {
	rec := s.rewind.Clone()
	rec.State, rec.Discarded, rec.ReconcileFailed = rewindDone, nil, false
	s.rewind = rec
	m.dirty[s.id] = struct{}{}
	select {
	case m.wake <- struct{}{}:
	default:
	}
}

// ReconcileRewind is the owner's explicit path out of an applied or uncertain
// rewind: it checks whether the boundary is still recorded, rereads the
// record and only then releases the Task. It never repeats the rewind.
func (m *Manager) ReconcileRewind(id, requestID string) (RewindReceipt, error) {
	out, err := m.reconcileRewind(id, requestID)
	if err != nil && !errors.Is(err, errNoRewindRequest) {
		m.reconcileFailed(id, requestID)
	}
	return out, err
}

var errNoRewindRequest = newError(http.StatusNotFound, "no such rewind request on this thread")

// reconcileFailed records that the record could not establish the outcome,
// which offers the owner's explicit release.
func (m *Manager) reconcileFailed(id, requestID string) {
	s, err := m.lookup(id)
	if err != nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.rewind == nil || s.rewind.RequestID != requestID || s.rewind.State == rewindDone || s.rewind.ReconcileFailed {
		return
	}
	before := m.summaryLocked(s)
	rec := s.rewind.Clone()
	rec.ReconcileFailed = true
	s.rewind = rec
	m.dirty[s.id] = struct{}{}
	m.changedLocked(s, before)
	select {
	case m.wake <- struct{}{}:
	default:
	}
}

// ReleaseRewind clears a hold whose reconcile failed, without any native
// history request. The outcome stays unknown and is recorded so; nothing is
// pruned. The record is read again afterwards.
func (m *Manager) ReleaseRewind(id, requestID string) (RewindReceipt, error) {
	s, err := m.lookup(id)
	if err != nil {
		return RewindReceipt{}, err
	}
	s.op.Lock()
	defer s.op.Unlock()
	m.mu.Lock()
	r := s.rewind
	switch {
	case s.removed:
		m.mu.Unlock()
		return RewindReceipt{}, newError(http.StatusNotFound, msgSessionNotFound)
	case r == nil || r.RequestID != requestID:
		m.mu.Unlock()
		return RewindReceipt{}, errNoRewindRequest
	case r.State == rewindDone:
		defer m.mu.Unlock()
		return receiptOf(r), nil
	case !r.ReconcileFailed:
		m.mu.Unlock()
		return RewindReceipt{}, newError(http.StatusConflict, "reread the conversation first; release is offered only when that fails")
	}
	before := m.summaryLocked(s)
	rec := r.Clone()
	rec.State, rec.Released, rec.Discarded = rewindDone, true, nil
	s.rewind = rec
	conv := m.resetRewoundLocked(s)
	m.dirty[s.id] = struct{}{}
	m.changedLocked(s, before)
	out := receiptOf(rec)
	m.mu.Unlock()
	m.rereadRewound(s, conv)
	if err := m.flush(); err != nil {
		log.Warn("persist released rewind failed", "thread", id, "error", err)
	}
	return out, nil
}

func (m *Manager) reconcileRewind(id, requestID string) (RewindReceipt, error) {
	s, err := m.lookup(id)
	if err != nil {
		return RewindReceipt{}, err
	}
	s.op.Lock()
	defer s.op.Unlock()
	m.mu.Lock()
	rec := s.rewind.Clone()
	prov, convID := m.providers[s.provider], s.convID
	m.mu.Unlock()
	if rec == nil || rec.RequestID != requestID {
		return RewindReceipt{}, errNoRewindRequest
	}
	if rec.State == rewindDone {
		return receiptOf(rec), nil
	}
	ctx, cancel := context.WithTimeout(m.ctx, openTimeout)
	defer cancel()
	truncated := false
	if rec.State == rewindUncertain && len(rec.Discarded) > 0 {
		forker, ok := prov.(agentapi.Forker)
		if !ok {
			return RewindReceipt{}, newError(http.StatusConflict, "this provider cannot check the recorded boundary")
		}
		_, err := forker.ReadForkBoundary(ctx, agentapi.ForkBoundaryRequest{ConversationID: convID, UserItemID: rec.UserItemID})
		switch {
		case errors.Is(err, agentapi.ErrItemNotFound):
			truncated = true
		case err != nil && !errors.Is(err, agentapi.ErrBusy):
			return RewindReceipt{}, newError(http.StatusBadGateway, "could not check the recorded conversation: %s", shortError(err))
		}
	}
	// The prune must not run while a flush appends the records it removes.
	m.persistMu.Lock()
	m.mu.Lock()
	if s.removed || s.rewind == nil || s.rewind.RequestID != requestID {
		m.mu.Unlock()
		m.persistMu.Unlock()
		return RewindReceipt{}, newError(http.StatusConflict, msgHistoryChanged)
	}
	before := m.summaryLocked(s)
	if truncated {
		m.pruneRewoundLocked(s, rec.Discarded)
	}
	conv := m.resetRewoundLocked(s)
	m.changedLocked(s, before)
	m.mu.Unlock()
	m.persistMu.Unlock()
	// The reread starts once the conversation has closed (rereadRewound).
	if conv != nil {
		m.closeConversation(conv)
	}
	m.mu.Lock()
	m.viewHistoryLocked(s)
	done, gen := s.history.done, s.history.gen
	m.mu.Unlock()
	if done != nil {
		select {
		case <-done:
		case <-ctx.Done():
			return RewindReceipt{}, newError(http.StatusGatewayTimeout, "rereading the conversation took too long; try again")
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.removed || s.history.gen != gen || s.history.state != HistoryLoaded || s.rewind == nil || s.rewind.RequestID != requestID {
		reason := "could not reread the conversation; try again"
		if s.history.state == HistoryUnavailable && s.history.reason != "" {
			reason = s.history.reason
		}
		return RewindReceipt{}, newError(http.StatusConflict, "%s", reason)
	}
	before = m.summaryLocked(s)
	m.finishRewindLocked(s)
	m.changedLocked(s, before)
	return receiptOf(s.rewind), nil
}

func (s *Server) handleRewindRelease(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RequestID string `json:"request_id"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	respond(w, http.StatusOK)(s.m.ReleaseRewind(r.PathValue("id"), req.RequestID))
}

func (s *Server) handleRewindPreview(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	respond(w, http.StatusOK)(s.m.PreviewRewind(r.PathValue("id"), r.URL.Query().Get("user_item_id")))
}

func (s *Server) handleRewind(w http.ResponseWriter, r *http.Request) {
	var req RewindRequest
	if !decodeBody(w, r, &req) {
		return
	}
	out, err := s.m.Rewind(r.PathValue("id"), req)
	if err != nil {
		writeFailure(w, err)
		return
	}
	s.m.count("rewinds")
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleRewindReconcile(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RequestID string `json:"request_id"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	respond(w, http.StatusOK)(s.m.ReconcileRewind(r.PathValue("id"), req.RequestID))
}
