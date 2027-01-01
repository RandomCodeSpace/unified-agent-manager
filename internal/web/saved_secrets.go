package web

import (
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// Saved secrets: the owner can have uam remember a password or a token for a
// day, so that they do not type it for each command (owner, 2027-01-01).
//
// It is only in the memory of this process: no file, record, event, log or
// backup has it, and the browser gets only its name and its end. Each command
// still waits for the owner's press, with its exact text. The owner can set a
// time without that: then the same command, in the same Thread and folder,
// gets the value by itself. It ends when the command fails, when its output says
// that the value was refused, when it asks twice and when the owner declines, so
// that a wrong password does not go again and again and lock an account.
const (
	secretKept = 24 * time.Hour
	// secretAgain is how soon after a command got the value by itself a second
	// prompt of it goes to the owner: the first value was wrong.
	secretAgain = time.Minute
	savedGone   = "the saved value is gone; type it again"
)

// valueRefused finds the usual words of a program that does not take a
// password or a token: a command in a pipe ends well all the same.
var valueRefused = regexp.MustCompile(`(?i)authentication failed|(access|permission) (is )?denied|incorrect (username|password)|invalid (username|password|credentials|token|api key)|bad credentials|unauthori[sz]ed|forbidden|could not read (username|password)|sorry, try again|\b40[13]\b`)

// quietMinutes are the times the owner can set without a question.
var quietMinutes = []int{60, 4 * 60, 24 * 60}

// secretKey is what a saved value is for: one credential as the agent names it,
// or one prompt of one program, which has the server and the user, in one
// Project. It is not the variable: a program reads each of its credentials from
// the same one.
type secretKey struct{ project, credential, program, prompt string }

// secretUse is one command in one Thread and folder, with the variable that
// gets the value: in another one, the same command uses it in another way.
type secretUse struct{ thread, name, command, cwd string }

type savedSecret struct {
	id    string
	name  string
	value string
	until time.Time
	// quiet has when the time without a question of a command ends, and used
	// when a command last got the value.
	quiet, used map[secretUse]time.Time
}

// RememberedSecret is a saved value as the Settings list it.
type RememberedSecret struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	ProjectID string    `json:"project_id"`
	Until     time.Time `json:"until"`
	// QuietUntil is when the last command that runs without a question asks again.
	QuietUntil time.Time `json:"quiet_until,omitzero"`
}

// credentialKey makes two spellings of one credential equal.
func credentialKey(name string) string {
	return strings.ToLower(strings.Join(strings.Fields(name), " "))
}

// secretKeyOf is the key of the value that ix asks for, also of a user name,
// which comes before a password; false for a yes or no. A Thread without a Project shares its values with no other.
func (m *Manager) secretKeyOf(s *webSession, ix agentapi.Interaction) (secretKey, bool) {
	req := ix.Secret
	if req == nil || req.Input == agentapi.SecretInputConfirm {
		return secretKey{}, false
	}
	k := secretKey{project: s.projectID}
	if p := m.projects[s.projectID]; p == nil || p.Scratch {
		k.project += "\x00" + s.id
	}
	if req.Program == "" {
		k.credential = credentialKey(req.Credential)
	} else if len(ix.Questions) > 0 {
		k.program, k.prompt = req.Program, ix.Questions[0].Text
	}
	return k, k.credential != "" || k.prompt != ""
}

func useOf(s *webSession, ix *agentapi.Interaction) secretUse {
	return secretUse{s.id, ix.Secret.Name, ix.Secret.Command, ix.Secret.Cwd}
}

// savedNamesLocked are the names of the values that the agent of s can use
// with uam_run_with_secret. It never gets a value. The caller holds mu.
func (m *Manager) savedNamesLocked(s *webSession) []string {
	var names []string
	for k, v := range maps.Clone(m.savedSecrets) {
		own, _ := m.secretKeyOf(s, agentapi.Interaction{Secret: &agentapi.SecretRequest{Credential: k.credential}})
		if k.credential != "" && k == own && m.savedLocked(k) != nil {
			names = append(names, v.name)
		}
	}
	slices.Sort(names)
	return names
}

// savedLocked is the value saved for k, nil without one. The caller holds mu.
func (m *Manager) savedLocked(k secretKey) *savedSecret {
	v := m.savedSecrets[k]
	if v != nil && !m.now().Before(v.until) {
		m.forgetSecretLocked(k)
		return nil
	}
	return v
}

// showSavedLocked tells the card of ix about the saved value. The caller holds mu.
func (m *Manager) showSavedLocked(s *webSession, ix *agentapi.Interaction) {
	if ix.Secret == nil {
		return
	}
	ix.Secret.Saved = nil
	k, ok := m.secretKeyOf(s, *ix)
	if !ok || ix.State != agentapi.InteractionPending || ix.Secret.Another {
		return
	}
	if v := m.savedLocked(k); v != nil {
		ix.Secret.Saved = &agentapi.SavedSecret{ID: v.id, Until: v.until, UsedAt: v.used[useOf(s, ix)]}
	}
}

// refreshSavedLocked shows each waiting card what holds now. The caller holds mu.
func (m *Manager) refreshSavedLocked() {
	for _, s := range m.sessions {
		for _, ix := range s.asks.all {
			if ix.Secret == nil || ix.State != agentapi.InteractionPending {
				continue
			}
			was := ix.Secret.Saved
			secret := *ix.Secret
			ix.Secret = &secret
			m.showSavedLocked(s, &ix.Interaction)
			if is := ix.Secret.Saved; (was == nil) != (is == nil) || was != nil && *was != *is {
				m.publishInteractionLocked(s, ix)
			}
		}
	}
}

// quietSecretLocked is the saved value for a command that the owner let run
// without a question, and notes the use. The caller holds mu.
func (m *Manager) quietSecretLocked(s *webSession, ix agentapi.Interaction) (string, bool) {
	k, ok := m.secretKeyOf(s, ix)
	// After the owner's Stop nothing gets a value without them.
	if !ok || ix.Secret.Inexact || ix.Secret.Another || s.stop.ownerSeq != 0 {
		return "", false
	}
	v := m.savedLocked(k)
	if v == nil {
		return "", false
	}
	use, now := useOf(s, &ix), m.now()
	if !now.Before(v.quiet[use]) {
		return "", false
	}
	if ix.Secret.Program != "" && now.Sub(v.used[use]) < secretAgain {
		delete(v.quiet, use)
		return "", false
	}
	v.used[use] = now
	return v.value, true
}

// answerSecretLocked gives answer the saved value it names, and returns what
// remembers the owner's choice once the command has the value. The caller holds mu.
func (m *Manager) answerSecretLocked(s *webSession, ix agentapi.Interaction, answer *agentapi.Answer) (func(), error) {
	nothing := func() {}
	if answer.Reject && !answer.Saved && answer.Keep == nil {
		return func() { m.endQuietLocked(s, ix) }, nil
	}
	if !answer.Saved && answer.Keep == nil {
		if k, ok := m.secretKeyOf(s, ix); ok && len(answer.Answers) > 0 {
			// Another value, for this command only: the saved one was not right.
			return func() { m.forgetSecretLocked(k); m.refreshSavedLocked() }, nil
		}
		return nothing, nil
	}
	k, ok := m.secretKeyOf(s, ix)
	switch {
	case !ok || answer.Reject || answer.Cancel:
		return nil, newError(http.StatusBadRequest, "only a password or a token can be saved")
	case answer.Saved && len(answer.Answers) > 0:
		return nil, newError(http.StatusBadRequest, "answer with the saved value or with another one")
	case answer.Keep != nil && answer.Keep.QuietMinutes != 0 && !slices.Contains(quietMinutes, answer.Keep.QuietMinutes):
		return nil, newError(http.StatusBadRequest, "the time without a question is 60, 240 or 1440 minutes")
	}
	if answer.Saved {
		v := m.savedLocked(k)
		if v == nil {
			return nil, newError(http.StatusBadRequest, savedGone)
		}
		answer.Answers = [][]string{{v.value}}
	}
	keep, typed := answer.Keep, !answer.Saved
	value, use := "", useOf(s, &ix)
	if len(answer.Answers) == 1 && len(answer.Answers[0]) == 1 {
		value = answer.Answers[0][0] // validateAnswer refuses any other
	}
	inexact, name := ix.Secret.Inexact, ix.Secret.Credential
	if ix.Secret.Program != "" {
		name = clipRunes(displaytext.Sanitize(k.program+": "+strings.TrimRight(k.prompt, ": ")), maxPeerName)
	}
	return func() {
		v := m.savedLocked(k)
		if typed {
			v = m.saveSecretLocked(k, name, value)
		}
		if v == nil {
			return
		}
		v.used[use] = m.now()
		delete(v.quiet, use)
		if keep != nil && keep.QuietMinutes > 0 && !inexact {
			until := m.now().Add(time.Duration(keep.QuietMinutes) * time.Minute).Round(0)
			if until.After(v.until) {
				until = v.until
			}
			v.quiet[use] = until
		}
		m.refreshSavedLocked()
	}, nil
}

// saveSecretLocked remembers value for k for a day from now, also when it is
// used. The caller holds mu.
func (m *Manager) saveSecretLocked(k secretKey, name, value string) *savedSecret {
	m.forgetSecretLocked(k)
	id, err := newUUID()
	if err != nil {
		return nil
	}
	// Without the monotonic clock, which stands still while a computer sleeps.
	v := &savedSecret{id: id, name: name, value: value, until: m.now().Add(secretKept).Round(0), quiet: map[secretUse]time.Time{}, used: map[secretUse]time.Time{}}
	if m.savedSecrets == nil {
		m.savedSecrets = map[secretKey]*savedSecret{}
	}
	m.savedSecrets[k] = v
	m.count("secret_saved")
	// The value leaves the memory at its end, also when nothing asks for it.
	time.AfterFunc(secretKept, func() {
		defer log.Recover("end of a saved secret", &m.mu)
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.savedSecrets[k] == v {
			m.forgetSecretLocked(k)
			m.refreshSavedLocked()
		}
	})
	return v
}

func (m *Manager) forgetSecretLocked(k secretKey) {
	if v := m.savedSecrets[k]; v != nil {
		v.value = ""
		delete(m.savedSecrets, k)
	}
}

// endQuietLocked ends the time without a question of a command that failed
// with the saved value, and reports if there is one. The caller holds mu.
func (m *Manager) endQuietLocked(s *webSession, ix agentapi.Interaction) bool {
	k, ok := m.secretKeyOf(s, ix)
	if !ok || m.savedSecrets[k] == nil {
		return false
	}
	delete(m.savedSecrets[k].quiet, useOf(s, &ix))
	return true
}

// refusedValueLocked ends the time without a question of the commands of s that
// used a saved value, as a program of the provider's shell prompts for it: when
// its call tool, from start, failed, or says that the value was refused. The
// caller holds mu.
func (m *Manager) refusedValueLocked(s *webSession, tool *agentapi.ToolCall, start time.Time) {
	if len(m.savedSecrets) == 0 || tool == nil || tool.Status != agentapi.ToolCompleted && tool.Status != agentapi.ToolFailed {
		return
	}
	failed := tool.Status == agentapi.ToolFailed || tool.ExitCode != nil && *tool.ExitCode != 0
	refused := valueRefused.MatchString(tool.Output)
	if !failed && !refused {
		return
	}
	for k, v := range m.savedSecrets {
		for use := range v.quiet {
			if k.program != "" && use.thread == s.id && (refused || !v.used[use].Before(start)) {
				delete(v.quiet, use)
			}
		}
	}
}

// forgetThreadSecretsLocked forgets the values of a Thread without a Project
// that goes. The caller holds mu.
func (m *Manager) forgetThreadSecretsLocked(s *webSession) {
	for k := range m.savedSecrets {
		if _, thread, _ := strings.Cut(k.project, "\x00"); thread == s.id {
			m.forgetSecretLocked(k)
		}
	}
}

// forgetProjectSecretsLocked forgets the values of a Project that goes. The
// caller holds mu.
func (m *Manager) forgetProjectSecretsLocked(project string) {
	for k := range m.savedSecrets {
		if id, _, _ := strings.Cut(k.project, "\x00"); id == project {
			m.forgetSecretLocked(k)
		}
	}
}

// giveSavedLocked answers the password prompt ix of a provider with the saved
// value, when the owner let its command run without a question. The caller holds mu.
func (m *Manager) giveSavedLocked(s *webSession, ix *interaction) {
	if ix.Secret == nil || ix.reply != nil || ix.answering || ix.State != agentapi.InteractionPending || s.conv == nil || m.closed || s.removed || s.stopping() {
		return
	}
	value, ok := m.quietSecretLocked(s, ix.Interaction)
	if !ok {
		return
	}
	conv, id := s.conv, ix.ID
	ix.answering, ix.yolo, ix.gate = true, true, "saved value"
	m.wg.Go(func() {
		defer log.Recover("answer with a saved secret", &m.mu)
		if _, err := m.respond(s, ix, conv, id, agentapi.Answer{Answers: [][]string{{value}}}); err != nil {
			m.warnThread(s.id, "answer with a saved value failed", "request", id, "error", err)
		}
	})
}

// SavedSecrets lists what uam remembers, without the values.
func (m *Manager) SavedSecrets() []RememberedSecret {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []RememberedSecret{}
	for _, k := range slices.Collect(maps.Keys(m.savedSecrets)) {
		v := m.savedLocked(k)
		if v == nil {
			continue
		}
		project, _, _ := strings.Cut(k.project, "\x00")
		row := RememberedSecret{ID: v.id, Name: v.name, ProjectID: project, Until: v.until}
		for _, until := range v.quiet {
			if until.After(row.QuietUntil) && m.now().Before(until) {
				row.QuietUntil = until
			}
		}
		out = append(out, row)
	}
	slices.SortFunc(out, func(a, b RememberedSecret) int { return a.Until.Compare(b.Until) })
	return out
}

// ForgetSecret forgets one saved value.
func (m *Manager) ForgetSecret(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k, v := range m.savedSecrets {
		if v.id == id {
			m.forgetSecretLocked(k)
			m.refreshSavedLocked()
			return nil
		}
	}
	return newError(http.StatusNotFound, "this saved value is already gone")
}

func (s *Server) handleSavedSecrets(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"secrets": s.m.SavedSecrets()})
}

func (s *Server) handleForgetSecret(w http.ResponseWriter, r *http.Request) {
	if err := s.m.ForgetSecret(r.PathValue("id")); err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
