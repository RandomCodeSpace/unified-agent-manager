package web

import (
	"context"
	"errors"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/speckit"
)

// Spec Kit (docs/guide/spec-tools.md): a prompt sent with it waits in the
// queue while uam puts Spec Kit in the Thread's folder, as a prompt waits for
// its worktree's setup. It then goes as one message that names the steps,
// behind a turn that writes the constitution when the project has none. uam
// keeps nothing of the steps; the queue has the messages over a restart.

// specKitTimeout bounds one preparation.
const specKitTimeout = 2 * time.Minute

// SpecKitStatus is whether the server has Spec Kit's program, and whether the
// Project's folder has Spec Kit for Copilot.
type SpecKitStatus struct {
	Specify bool `json:"specify"`
	Ready   bool `json:"ready"`
}

// SpecFeatureRead is the feature a Thread builds with Spec Kit, if any.
type SpecFeatureRead struct {
	Feature *speckit.Feature `json:"feature,omitempty"`
}

func (s *Server) handleSpecKit(w http.ResponseWriter, r *http.Request) {
	dir := ""
	s.m.mu.Lock()
	if p := s.m.projects[r.URL.Query().Get("project")]; p != nil {
		dir = p.Dir
	}
	s.m.mu.Unlock()
	writeJSON(w, http.StatusOK, SpecKitStatus{Specify: speckit.Find() != "", Ready: dir != "" && speckit.Ready(dir)})
}

func (s *Server) handleSpecFeature(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.SpecFeature(r.PathValue("id")))
}

// SpecFeature reads from Thread id's folder the feature it wrote last. Its own
// edits name it: another Thread in the folder can build another one.
func (m *Manager) SpecFeature(id string) (SpecFeatureRead, error) {
	m.mu.Lock()
	s, on := m.sessions[id], m.settings.SpecKit
	if s == nil {
		m.mu.Unlock()
		return SpecFeatureRead{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	dir, edits := s.workdir, maps.Clone(s.files.edits)
	if edits == nil {
		edits = map[string]time.Time{}
	}
	for _, path := range s.files.nativePaths { // also what a shell command wrote
		if _, ok := edits[path]; !ok {
			edits[path] = s.files.nativePathsAt
		}
	}
	folder, tasks := speckit.Edited(dir, s.realWorkdir, edits)
	m.mu.Unlock()
	if !on || folder == "" {
		return SpecFeatureRead{}, nil
	}
	f := speckit.Read(dir, folder)
	if f != nil {
		f.Build = tasks && f.Tasks != nil && f.Tasks.Done < f.Tasks.Total
	}
	return SpecFeatureRead{f}, nil
}

// checkSpecKit refuses a choice that is none, or Spec Kit while it is off.
func (m *Manager) checkSpecKit(choice string) error {
	m.mu.Lock()
	on := m.settings.SpecKit
	m.mu.Unlock()
	switch {
	case choice != "" && choice != speckit.All && choice != speckit.Plan:
		return newError(http.StatusBadRequest, "spec_kit must be all or plan")
	case choice != "" && !on:
		return newError(http.StatusConflict, "Spec Kit is off in Settings → Features")
	}
	return nil
}

// specKitTooLong reports whether text is over the limit once Spec Kit's part
// is in it.
func specKitTooLong(text, choice string) bool {
	if choice != "" {
		text = speckit.Message(text, choice)
	}
	return len(text) > maxPromptBytes
}

// prepareSpecKit is replaced by tests.
var prepareSpecKit = speckit.Prepare

// prepareSpecKitIn prepares dir. Two Threads can start in one folder: the
// second waits, and finds it ready.
func (m *Manager) prepareSpecKitIn(ctx context.Context, dir string, company speckit.Company) (unwritten bool, err error) {
	err = errors.New("the preparation of Spec Kit ended with a fault of UAM; its log has it") // unless it returns
	defer log.Recover("spec kit preparation")
	turn, _ := m.specKitDirs.LoadOrStore(dir, make(chan struct{}, 1))
	select {
	case turn.(chan struct{}) <- struct{}{}:
		defer func() { <-turn.(chan struct{}) }()
	case <-ctx.Done():
		return false, &speckit.Failure{Step: "specify init", Output: "another thread prepares Spec Kit in this folder, and did not end in time"}
	}
	return prepareSpecKit(ctx, dir, company)
}

// startSpecKitLocked prepares s's folder for the prompt at the head of its
// queue, after the setup its worktree still needs. The end of either drains
// the queue. The caller holds s.op and mu.
func (m *Manager) startSpecKitLocked(s *webSession) {
	if m.startSetupLocked(s) {
		return
	}
	before := m.summaryLocked(s)
	ctx, cancel := context.WithTimeout(m.ctx, specKitTimeout)
	run := &worktreeSetup{cancel: cancel, started: m.now(), by: s, specKit: true}
	s.folder.setup = run
	m.changedLocked(s, before)
	id, dir := s.queue.prompts[0].RequestID, s.workdir
	company := speckit.Company{Constitution: m.settings.SpecKitConstitution, Extensions: m.settings.SpecKitExtensions}
	m.wg.Add(1)
	go func() {
		defer log.Recover("spec kit", &m.mu)
		defer m.wg.Done()
		defer cancel()
		unwritten, err := m.prepareSpecKitIn(ctx, dir, company)
		skills := speckit.Skills(dir)
		s.op.Lock()
		defer s.op.Unlock()
		m.mu.Lock()
		defer m.mu.Unlock()
		if s.folder.setup != run { // Stop took it, and holds the queue
			return
		}
		if conv := m.specKitEndedLocked(s, id, unwritten, skills, err); conv != nil {
			m.mu.Unlock()
			m.closeConversation(conv)
			m.mu.Lock()
		}
		if s.folder.setup == run {
			m.releaseSetupLocked(run, "")
		}
	}()
}

// specKitEndedLocked turns the prompt id into its messages, or on a failure
// tells the owner and holds the queue: a Resume tries again. It returns the
// conversation to close: one that is open can be from before the skills were
// there, and opens again with them. The caller holds s.op and mu.
func (m *Manager) specKitEndedLocked(s *webSession, id string, unwritten bool, skills []string, err error) agentapi.Conversation {
	before := m.summaryLocked(s)
	defer func() { m.changedLocked(s, before) }()
	i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == id })
	if i < 0 || m.ctx.Err() != nil {
		return nil // removed meanwhile, or the next start does it
	}
	if err != nil {
		log.Warn("spec kit not prepared", "thread", s.id, "error", err)
		note := "UAM could not prepare Spec Kit, so your message waits in the queue. Resume the queue to try again."
		if f := (*speckit.Failure)(nil); errors.As(err, &f) {
			if strings.HasPrefix(f.Step, speckit.ExtensionStep) {
				note = "UAM could not install an extension of Spec Kit, so your message waits in the queue. Resume the queue to go on without it."
			}
			end := checkGateTail(f.Output)
			block := fence(end)
			note += "\n\n`" + f.Step + "`\n\n" + block + "text\n" + end + "\n" + block
		}
		m.worktreeNoticeLocked(s, note)
		m.pauseQueueLocked(s)
		return nil
	}
	q := s.queue.prompts[i]
	q.Text, q.SpecKit = speckit.Message(q.Text, q.SpecKit), ""
	if q.autopilot = s.conv != nil && s.execution.autopilotGen == s.gen; s.execution.state != nil && s.execution.state.Known {
		q.autopilot = s.conv != nil && s.execution.state.Mode == "autopilot" // changed since
	}
	next := []QueuedPrompt{q}
	if first, err := newUUID(); unwritten && !m.constitutionWaitsLocked(s.workdir) && err == nil {
		next = []QueuedPrompt{{RequestID: first, Text: speckit.Constitution, QueuedAt: m.now(), Settings: q.Settings, stopMark: q.stopMark, autopilot: q.autopilot}, q}
	}
	s.queue.prompts, s.queue.changed = slices.Replace(s.queue.prompts, i, i+1, next...), true
	if s.skills.choice != nil {
		all := append(slices.Clone(*s.skills.choice), skills...)
		slices.Sort(all)
		all = slices.Compact(all)
		s.skills.choice = &all
	}
	if s.conv == nil {
		return nil
	}
	first := s.untitledFirstLocked()
	conv := m.disconnectLocked(s, "Spec Kit is prepared")
	if s.queue.paused = false; first {
		s.items.truncated = false // the closed one had no message, so the next is the first
	}
	return conv
}

// constitutionWaitsLocked reports whether a Thread in dir writes the
// constitution now or is about to: two would write one file.
func (m *Manager) constitutionWaitsLocked(dir string) bool {
	is := func(q QueuedPrompt) bool { return q.Text == speckit.Constitution }
	for _, s := range m.sessions {
		if s.workdir == dir && !s.removed && (slices.ContainsFunc(s.queue.prompts, is) || s.queue.sending != nil && is(*s.queue.sending) ||
			s.nextTurn.prompt == "constitution" || s.turn.activeTiming >= 0 && s.turn.timings[s.turn.activeTiming].UAMPrompt == "constitution") {
			return true
		}
	}
	return false
}

// specKitTitle is what titles a Thread whose turn in starts: the owner's own
// words, also while the constitution goes before them.
func (in turnInput) specKitTitle(s *webSession) string {
	if in.text == speckit.Constitution && len(s.queue.prompts) > 0 {
		in.text = s.queue.prompts[0].Text
	}
	own, _ := speckit.Split(in.text)
	return own
}

func cleanSpecKitConstitution(_ *Manager, _, source string) (string, error) {
	source, err := speckit.CleanSource(source)
	if err != nil {
		return "", newError(http.StatusBadRequest, "spec_kit_constitution %s", err)
	}
	return source, nil
}

func cleanSpecKitExtensions(_ *Manager, _ string, names []string) ([]string, error) {
	names, err := speckit.CleanExtensions(names)
	if err != nil {
		return nil, newError(http.StatusBadRequest, "spec_kit_extensions %s", err)
	}
	return names, nil
}
