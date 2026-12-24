package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/speckit"
)

// Title job bounds. A job waits for one of maxTitleJobs slots before its
// titleTimeout starts; every model it asks shares that budget. A model's
// title has at most maxTitleWords words.
const (
	titleTimeout       = 45 * time.Second
	maxTitleJobs       = 2
	maxTitleRunes      = 60
	maxTitleWords      = 7
	maxTitleInputRunes = 2000
)

// threadTitles is how a Thread gets its title. Nothing of it is persisted.
type threadTitles struct {
	// renames counts Rename calls, so a title job knows when a rename came
	// while it ran.
	renames uint64
	// wait is the title the first message waits for while its turn runs, to
	// be made from the agent's reply.
	wait *titlePlan
	// running is set while a title job is queued or running.
	running bool
	// jobs counts the title jobs started for the Thread, and kept is set when
	// the last one that ended kept the title.
	jobs int
	kept bool
	// fallback is set while title is the deterministic fallback, made from
	// the first message or reply, which a model's title replaces.
	fallback bool
	// replies counts the turns that ended with a new reply since the last
	// automatic title check, and lastReply is the last one counted
	// (retitle.go).
	replies   int
	lastReply string
}

// titlerLocked returns the provider's Titler when it is available, or signed
// out (custom models title then), and has the titles capability, else nil.
func (m *Manager) titlerLocked(name string) agentapi.Titler {
	if info := m.infos[name]; !info.Available && !info.SignedOut || !info.Capabilities.Titles {
		return nil
	}
	t, _ := m.providers[name].(agentapi.Titler)
	return t
}

// utilityModelLocked returns the provider's Utility model, the model UAM
// uses for its own small AI jobs: the one Settings name while it can be
// used, else the cheapest priced model; "" when Settings opt the provider
// out or none is usable or priced.
// A change of the reason it is not the owner's choice is logged once.
func (m *Manager) utilityModelLocked(provider string) string {
	model, why := m.utilityChoiceLocked(provider)
	if why != m.utilityWhy[provider] {
		if m.utilityWhy == nil {
			m.utilityWhy = map[string]string{}
		}
		m.utilityWhy[provider] = why
		if why != "" {
			log.Info("background AI model", "provider", provider, "model", model, "reason", why)
		}
	}
	return model
}

// utilityChoiceLocked is utilityModelLocked's model, and why it is not the
// model Settings name, or the cheapest one with no model hidden: "" when it
// is.
func (m *Manager) utilityChoiceLocked(provider string) (model, why string) {
	name := func(id string) string { return cmp.Or(m.modelLocked(provider, id).Name, id) }
	switch pinned := m.settings.TitleModel[provider]; {
	case pinned == store.WebTitleModelNone:
		return "", ""
	// Until the provider lists its models, the Settings choice is trusted: a
	// Thread's job must not fall to its own model while the list loads.
	case pinned != "" && (len(m.infos[provider].Models) == 0 || m.modelLocked(provider, pinned).ID != "") && m.configurationModelKeyPresentLocked(pinned):
		return pinned, ""
	case pinned != "":
		why = name(pinned) + " can no longer be used"
	default:
		if all := m.cheapestModelLocked(provider, true); all != m.cheapestModelLocked(provider, false) {
			why = name(all) + ", the cheapest model, is hidden in Settings"
		}
	}
	model = m.cheapestModelLocked(provider, false)
	switch {
	case why == "":
	case model == "":
		why += ", and no other priced model is shown, so Background AI runs a thread's jobs on that thread's own model and skips the others."
	default:
		why += ", so Background AI uses " + name(model) + "."
	}
	return model, why
}

// threadUtilityModelLocked returns the Utility model for a job of s: the
// provider's Utility model, else s's own model as the last option; "" when
// Settings opt the provider out.
func (m *Manager) threadUtilityModelLocked(s *webSession) string {
	if m.settings.TitleModel[s.provider] == store.WebTitleModelNone {
		return ""
	}
	return cmp.Or(m.utilityModelLocked(s.provider), s.model)
}

// cheapestModelLocked returns the provider's cheapest priced model, or ""
// when none is priced. A model is priced when it reports input and output
// prices; auto is skipped, and so are models hidden in Settings unless
// withHidden. The lowest input+output price per token wins, then the lower
// input price, then the lower ID.
func (m *Manager) cheapestModelLocked(provider string, withHidden bool) string {
	type candidate struct {
		id           string
		total, input float64
	}
	var best *candidate
	for _, mo := range m.infos[provider].Models {
		total, input, ok := tokenPrice(mo.Prices)
		if mo.ID == "auto" || !ok || !withHidden && slices.Contains(m.settings.HiddenModels[provider], mo.ID) {
			continue
		}
		c := candidate{id: mo.ID, total: total, input: input}
		if best == nil || c.total < best.total || c.total == best.total && (c.input < best.input || c.input == best.input && c.id < best.id) {
			best = &c
		}
	}
	if best == nil {
		return ""
	}
	return best.id
}

// defaultPriceBatch is the token count a price is for when the provider
// reports no batch size, as the browser assumes too.
const defaultPriceBatch = 1_000_000

// tokenPrice is what one token in and one out cost together, and the one in;
// ok is false when the provider reports no such prices.
func tokenPrice(p *agentapi.Prices) (total, input float64, ok bool) {
	if p == nil || p.Input == nil || p.Output == nil {
		return 0, 0, false
	}
	batch := float64(cmp.Or(p.BatchSize, defaultPriceBatch))
	return (*p.Input + *p.Output) / batch, *p.Input / batch, true
}

// titleCandidate is a model a title job may ask. images is set when the
// first message's images go with the request.
type titleCandidate struct {
	model  string
	images bool
}

// titlePlan is how a Task's first message gets its title: the models to
// ask, in order, each after the one before failed, and whether the job waits
// for the first turn's reply. renames is the Task's rename count when the
// message was sent.
type titlePlan struct {
	models     []titleCandidate
	afterReply bool
	text       string
	renames    uint64
}

// maxTitleImages bounds the images a title request carries.
const maxTitleImages = 3

// titlePlanLocked returns how s is titled from in, or nil when it is not.
// Only a Task's first message is titled: a prompt, not a command, with
// text, uploads or files, sent while the Task has no name, no title other
// than a fallback, no user item and no submission the provider may have
// taken, and while its provider titles Tasks.
//
// The Utility model set in Settings titles it while it can be used; else
// the cheapest priced model does; the Thread's own model titles it only
// when neither resolves. A message
// with no text goes with its images to a model that accepts them; otherwise
// the job waits for the first turn to end and titles from the agent's reply.
func (m *Manager) titlePlanLocked(s *webSession, in turnInput, uploads []*upload) *titlePlan {
	in.text = in.specKitTitle(s)
	text := strings.TrimSpace(in.text)
	// A launch's prompt is the Thread's first message, also after the launch
	// turned autopilot on with a command, whose submission is no message.
	first := s.untitledFirstLocked() || in.launch && s.name == ""
	if in.command != "" || text == "" && len(uploads) == 0 && len(in.files) == 0 || s.title != "" && !s.titles.fallback || !first || m.titlerLocked(s.provider) == nil {
		return nil
	}
	model := m.threadUtilityModelLocked(s)
	if model == "" || !m.runsLocked(s.provider, model) {
		return nil
	}
	models := []titleCandidate{{model: model}}
	plan := &titlePlan{text: in.text, renames: s.titles.renames}
	if text != "" {
		plan.models = models
		return plan
	}
	for i := range models {
		models[i].images = m.seesImagesLocked(s.provider, models[i].model, uploads)
	}
	if !models[0].images {
		plan.afterReply = true
		plan.models = models
		return plan
	}
	// Without text, only a model that sees the images titles at once.
	plan.models = slices.DeleteFunc(models, func(c titleCandidate) bool { return !c.images })
	return plan
}

// untitledFirstLocked reports whether the next message s takes is its
// first and s has no name: a full history, no user item and no submission
// the provider may have taken, other than a launch's autopilot command. The
// caller holds mu.
func (s *webSession) untitledFirstLocked() bool {
	return s.name == "" && !s.items.truncated &&
		!slices.ContainsFunc(s.items.all, func(it agentapi.Item) bool { return it.Kind == agentapi.ItemUser && it.AgentID == "" }) &&
		!slices.ContainsFunc(s.sends.submissions, func(sub Submission) bool {
			return (sub.Status == SubmissionAccepted || sub.Status == SubmissionUncertain) && !strings.HasPrefix(sub.RequestID, launchRequestPrefix)
		})
}

// sendFallbackLocked titles s from in as it is sent, when s has neither a
// name nor a title, or only the fallback of a first message the provider
// did not take: in's text (a command with its name), else its first
// upload's or file's name. A model's title replaces it when one comes. It
// reports whether it set one. The caller holds mu.
func (s *webSession) sendFallbackLocked(in turnInput, uploads []*upload) bool {
	if s.name != "" || s.title != "" && (!s.titles.fallback || !s.untitledFirstLocked()) {
		return false
	}
	text := in.specKitTitle(s)
	if in.command != "" {
		text = "/" + strings.TrimPrefix(in.command, "/") + " " + text
	}
	names := []string{text}
	for _, u := range uploads {
		names = append(names, u.Name)
	}
	for _, f := range in.files {
		names = append(names, filepath.Base(f))
	}
	for _, name := range names {
		if title := fallbackTitle(name); title != "" {
			s.title, s.titles.fallback = title, true
			return true
		}
	}
	return false
}

// replyFallbackLocked titles s once a turn ended when it still has neither
// a name nor a title: from its first message, else from the first line of
// the agent's last reply. The caller holds mu.
func (m *Manager) replyFallbackLocked(s *webSession) {
	if s.name != "" || s.title != "" {
		return
	}
	title := ""
	for _, it := range s.items.all {
		if ownerMessage(it) {
			own, _ := speckit.Split(it.Text)
			title = fallbackTitle(own)
			break
		}
	}
	for i := len(s.items.all) - 1; title == "" && i >= 0; i-- {
		if it := s.items.all[i]; it.AgentID == "" && it.Kind == agentapi.ItemAssistant && strings.TrimSpace(it.Text) != "" {
			for line := range strings.Lines(it.Text) {
				if title = fallbackTitle(strings.TrimLeft(line, "#>*-` \t")); title != "" {
					break
				}
			}
			break
		}
	}
	if title == "" {
		return
	}
	s.title, s.titles.fallback = title, true
}

// fallbackTitle is text as a title until a model gives one: its words on
// one line, sanitized, and when longer than maxTitleRunes cut at a word
// boundary with an ellipsis, which counts toward the limit.
func fallbackTitle(text string) string {
	title := strings.TrimSpace(spacesRE.ReplaceAllString(displaytext.Sanitize(spacesRE.ReplaceAllString(text, " ")), " "))
	runes := []rune(title)
	if len(runes) <= maxTitleRunes {
		return title
	}
	cut := maxTitleRunes - 1
	for i := cut; i > 0; i-- {
		if runes[i] == ' ' {
			cut = i
			break
		}
	}
	return strings.TrimRight(string(runes[:cut]), " .,:;-") + "…"
}

// seesImagesLocked reports whether model accepts one of the uploads'
// images. A model that reports no media gate is not assumed to.
func (m *Manager) seesImagesLocked(provider, model string, uploads []*upload) bool {
	media := m.modelLocked(provider, model).Media
	return media != nil && media.Images && slices.ContainsFunc(uploads, func(u *upload) bool {
		return isImage(u.MIME) && mediaAllowed(model, media, u.MIME) == nil
	})
}

// titleImages returns the blobs a title request to model carries: the
// images it accepts, at most maxTitleImages or its own limit.
func (m *Manager) titleImages(provider, model string, blobs []agentapi.Blob) []agentapi.Blob {
	m.mu.Lock()
	media := m.modelLocked(provider, model).Media
	m.mu.Unlock()
	if media == nil || !media.Images {
		return nil
	}
	limit := maxTitleImages
	if media.MaxImages > 0 {
		limit = min(limit, media.MaxImages)
	}
	var out []agentapi.Blob
	for _, b := range blobs {
		if len(out) < limit && isImage(b.MIME) && len(b.Data) > 0 && mediaAllowed(model, media, b.MIME) == nil {
			out = append(out, agentapi.Blob{Name: b.Name, MIME: b.MIME, Data: b.Data})
		}
	}
	return out
}

// startTitleLocked titles s by plan in the background, from the first
// message's text, its images and the agent's reply. It never delays the
// turn. The caller holds mu.
func (m *Manager) startTitleLocked(s *webSession, plan *titlePlan, blobs []agentapi.Blob, reply string) {
	titler := m.titlerLocked(s.provider)
	if m.closed || titler == nil {
		return
	}
	clip := func(text string) string {
		text = strings.TrimSpace(displaytext.Sanitize(text))
		if runes := []rune(text); len(runes) > maxTitleInputRunes {
			text = string(runes[:maxTitleInputRunes])
		}
		return text
	}
	req := agentapi.TitleRequest{Workdir: m.titleWorkdirLocked(s), Text: clip(plan.text), Reply: clip(reply)}
	if req.Text == "" && req.Reply == "" && !slices.ContainsFunc(plan.models, func(c titleCandidate) bool { return c.images }) {
		log.Info("task title not generated; the first message and reply had no text", "thread", s.id)
		return
	}
	call := UtilityCall{Purpose: purposeTitle, Provider: s.provider, TaskID: s.id, ProjectID: s.projectID}
	s.titles.running = true
	s.titles.jobs++
	m.titles.Add(1)
	go m.title(s, titler, plan.models, blobs, req, call, plan.renames, nil)
}

// titleAfterReplyLocked starts the title s waits for once a turn ended
// with a reply, from the agent's last reply. A turn that ends without one,
// such as a stale end the open conversation reports, leaves it waiting. A
// name given meanwhile ends the wait. The caller holds mu.
func (m *Manager) titleAfterReplyLocked(s *webSession) {
	plan := s.titles.wait
	if s.name != "" || s.titles.renames != plan.renames {
		s.titles.wait = nil
		return
	}
	for i := len(s.items.all) - 1; i >= 0; i-- {
		if it := s.items.all[i]; it.AgentID == "" && it.Kind == agentapi.ItemAssistant && strings.TrimSpace(it.Text) != "" {
			s.titles.wait = nil
			m.startTitleLocked(s, plan, nil, it.Text)
			return
		}
	}
}

// RegenerateTitle runs a title check of the Thread in the background
// (retitle.go): the Decision model says whether its title still describes
// it, from a summary of the Thread, and on change, or when no Decision
// model answers, the Utility model writes a new title from the summary.
// The title it makes replaces the one s has and its typed name; a rename
// made meanwhile wins. It refuses while a title is made or waited for. A
// Thread whose transcript is not in memory, such as one not viewed since
// uam started, is summarized from its provider record, read without
// opening it.
func (m *Manager) RegenerateTitle(id string) (SessionSummary, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, model, err := m.titleableLocked(id)
	if err != nil {
		return SessionSummary{}, err
	}
	// The job would stop at once without a title, so the owner hears why.
	limit, unlimited := m.utilityLimitLocked()
	if reason := m.utility.blocked(m.now(), purposeTitle, limit, unlimited); reason != "" {
		return SessionSummary{}, pausedError(reason, limit)
	}
	// A rename made while the record is read ends the request.
	renames := s.titles.renames
	items := s.items.all
	text, reply := titleTexts(items)
	if reader, _ := m.providers[s.provider].(agentapi.HistoryReader); text == "" && reply == "" && reader != nil && s.convID != "" {
		convID, workdir := s.convID, s.workdir
		m.mu.Unlock()
		h, rerr := m.readHistory(m.ctx, reader, convID, workdir)
		m.mu.Lock()
		if werr := (*Error)(nil); errors.As(rerr, &werr) {
			return SessionSummary{}, werr
		} else if rerr != nil {
			return SessionSummary{}, newError(http.StatusUnprocessableEntity, "%s", historyFailure(rerr, convID))
		}
		if s, model, err = m.titleableLocked(id); err != nil {
			return SessionSummary{}, err
		}
		if s.titles.renames != renames {
			return SessionSummary{}, newError(http.StatusConflict, "the thread was renamed while its record was read")
		}
		items = h.Items
	}
	before := m.summaryLocked(s)
	m.startRetitleLocked(s, model, threadSummary(m.threadPartsLocked(s, items)), renames, true)
	if !s.titles.running {
		return SessionSummary{}, newError(http.StatusUnprocessableEntity, "the thread has no text to title it from")
	}
	s.titles.replies = 0
	m.changedLocked(s, before)
	return m.summaryLocked(s), nil
}

// titleableLocked returns the Thread id names and the model that can title
// it, or why it cannot be titled now. The caller holds mu.
func (m *Manager) titleableLocked(id string) (*webSession, string, error) {
	s := m.sessions[id]
	if s == nil {
		return nil, "", newError(http.StatusNotFound, msgSessionNotFound)
	}
	if s.stage == StageArchived {
		return nil, "", s.readOnlyLocked()
	}
	if s.titles.running || s.titles.wait != nil {
		return nil, "", newError(http.StatusConflict, "a title is already being made for this thread")
	}
	model := m.threadUtilityModelLocked(s)
	if m.titlerLocked(s.provider) == nil || model == "" || !m.runsLocked(s.provider, model) {
		return nil, "", newError(http.StatusUnprocessableEntity, "no model can title this thread")
	}
	return s, model, nil
}

// titleTexts returns the owner's first message and the agent's last reply
// in items.
func titleTexts(items []agentapi.Item) (text, reply string) {
	for _, it := range items {
		if text == "" && ownerMessage(it) {
			text, _ = speckit.Split(it.Text)
		}
		if it.AgentID == "" && it.Kind == agentapi.ItemAssistant && strings.TrimSpace(it.Text) != "" {
			reply = it.Text
		}
	}
	return text, reply
}

// title runs one title job and gives s the title it makes, over the one s
// has. A rename made meanwhile wins, as does a stillOK that is set and
// reports false under mu; without a title the one s has stays.
func (m *Manager) title(s *webSession, titler agentapi.Titler, models []titleCandidate, blobs []agentapi.Blob, req agentapi.TitleRequest, call UtilityCall, renames uint64, stillOK func() bool) {
	defer log.Recover("title", &m.mu)
	defer m.titles.Done()
	if req.Summary == "" { // First title. Regeneration already checked in retitle.
		m.refreshProjectImage(call.ProjectID)
	}
	title, model := m.generateTitle(s.id, s.provider, titler, models, blobs, req, call)
	req.Model = model
	m.mu.Lock()
	if s.removed {
		m.mu.Unlock()
		return
	}
	before := m.summaryLocked(s)
	s.titles.running = false
	switch {
	case title == "":
		log.Info("the thread keeps its title", "thread", s.id)
	case s.titles.renames != renames:
		log.Info("task renamed while its title was generated; the name stays", "thread", s.id)
		title = ""
	case stillOK != nil && !stillOK():
		log.Info("the thread changed while its title was generated; the title stays", "thread", s.id)
		title = ""
	default:
		// A first message is titled only without a name, and Rename counts
		// in renames, so this clears only the name a regeneration replaces.
		s.name, s.title, s.titles.fallback = "", title, false
	}
	s.titles.kept = title == ""
	conv := s.conv
	m.changedLocked(s, before)
	m.mu.Unlock()
	if title == "" {
		return
	}
	if conv == nil {
		log.Info("task titled; its conversation closed before the provider could take the title", "thread", s.id, "model", req.Model)
		return
	}
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	err := conv.SetTitle(ctx, title)
	cancel()
	if err != nil {
		log.Info("task titled; the provider kept its own title", "thread", s.id, "model", req.Model, "error", err)
		return
	}
	log.Info("task titled", "thread", s.id, "model", req.Model)
}

// generateTitle asks each model in turn, as Utility calls within one
// titleTimeout, until one gives a title, and returns it with that model: a
// failure, a timeout or a reply that is no title moves on to the next,
// today's Utility limit or the spent budget ends the job. Each model gets
// an equal share of the time left, so one that does not answer leaves time
// for the next. It returns "" when no model gives one.
func (m *Manager) generateTitle(id, provider string, titler agentapi.Titler, models []titleCandidate, blobs []agentapi.Blob, req agentapi.TitleRequest, call UtilityCall) (string, string) {
	select {
	case m.titleSlots <- struct{}{}:
		defer func() { <-m.titleSlots }()
	case <-m.ctx.Done():
		return "", ""
	}
	ctx, cancel := context.WithTimeout(m.ctx, titleTimeout)
	defer cancel()
	deadline, _ := ctx.Deadline()
	for i, c := range models {
		req.Model, req.Images, req.Rejected = c.model, nil, ""
		if c.images {
			req.Images = m.titleImages(provider, c.model, blobs)
		}
		call.Model, call.Retry = c.model, false
		attempt, stop := context.WithTimeout(ctx, time.Until(deadline)/time.Duration(len(models)-i))
		last := i == len(models)-1
		title, err := m.askTitle(attempt, titler, call, req, last)
		if rejected := (*rejectedTitle)(nil); errors.As(err, &rejected) && attempt.Err() == nil {
			// Asked for 2 to 6 words, a model often gives 8; told why, it
			// usually keeps to the rules.
			log.Info("task title rejected; asking again", "thread", id, "model", req.Model, "error", err)
			call.Retry, req.Rejected = true, rejected.feedback()
			title, err = m.askTitle(attempt, titler, call, req, last)
		}
		stop()
		if err == nil {
			return title, c.model
		}
		log.Info("task title not generated", "thread", id, "model", req.Model, "error", err)
		var e *Error
		if errors.As(err, &e) && e.Code == codeUtilityPaused || ctx.Err() != nil {
			break
		}
	}
	return "", ""
}

// askTitle makes one title call to req.Model and returns the title in its
// reply, or a *rejectedTitle when the reply holds none. last is set for the
// job's last model: its rejected retry ends the job without a title, which
// counts toward the purpose's pause.
func (m *Manager) askTitle(ctx context.Context, titler agentapi.Titler, call UtilityCall, req agentapi.TitleRequest, last bool) (string, error) {
	var title string
	var invalid error
	_, err := m.runUtilityChecked(ctx, call, req.Text+req.Reply+req.Current+req.Summary+req.Rejected, func(ctx context.Context, onUsage func(agentapi.UtilityUsage)) (string, error) {
		req.OnUsage = onUsage
		return titler.Title(ctx, req)
	}, func(call *UtilityCall, reply string, err error) {
		if err != nil {
			return
		}
		var why error
		title, why = generatedTitle(reply, call.Retry)
		call.Valid = new(why == nil)
		if why != nil {
			call.Reason, call.Fallback = "invalid_answer", last && call.Retry
			invalid = &rejectedTitle{reply: reply, why: why}
		}
	})
	if err != nil {
		return "", err
	}
	return title, invalid
}

// rejectedTitle is a model's reply that holds no title, and why.
type rejectedTitle struct {
	reply string
	why   error
}

func (r *rejectedTitle) Error() string { return r.why.Error() }

// feedback tells the model which reply was not used and why.
func (r *rejectedTitle) feedback() string {
	shown := clipRunes(cmp.Or(titleLine(r.reply), strings.TrimSpace(r.reply)), 2*maxTitleRunes)
	return fmt.Sprintf("%q was not used: it %s (%d words, %d characters).", shown,
		strings.TrimPrefix(r.why.Error(), "the reply "), len(strings.Fields(shown)), utf8.RuneCountInString(shown))
}

var (
	thinkRE       = regexp.MustCompile(`(?is)<think>.*?</think>`)
	titleTagRE    = regexp.MustCompile(`(?is)<(title|session-title)>(.*?)</(?:title|session-title)>`)
	titlePrefixRE = regexp.MustCompile(`(?i)^title\s*:\s*`)
	spacesRE      = regexp.MustCompile(`\s+`)
	// Inline Markdown: a link keeps its text; strong emphasis, code marks
	// and a leading heading mark go.
	mdLinkRE = regexp.MustCompile(`\[([^\]]*)\]\([^)\s]*\)`)
	mdMarkRE = regexp.MustCompile("\\*\\*|`|^#{1,6}\\s+")
)

// titleWrappers are the pairs stripped from both ends of a title.
var titleWrappers = [][2]string{{`"`, `"`}, {`'`, `'`}, {"`", "`"}, {"*", "*"}, {"_", "_"}, {"“", "”"}, {"‘", "’"}, {"«", "»"}}

// cleanGeneratedTitle turns a model's reply into a title: without reasoning
// blocks, the content of a title element when there is one, its first line,
// sanitized, without inline Markdown, a "Title:" label, wrapping quotes or
// emphasis, or trailing punctuation, and cut to maxTitleRunes at a word
// boundary. It returns "" when nothing is left.
func cleanGeneratedTitle(reply string) string {
	title := titleLine(reply)
	if utf8.RuneCountInString(title) > maxTitleRunes {
		// The rune after the limit is kept to see whether the cut ends a word.
		runes := []rune(title)[:maxTitleRunes+1]
		cut := maxTitleRunes
		for i := maxTitleRunes; i > 0; i-- {
			if runes[i] == ' ' {
				cut = i
				break
			}
		}
		title = strings.TrimRight(string(runes[:cut]), ".,:; ")
	}
	return title
}

// answerRE matches a reply that answers or carries out the message rather
// than naming it: one that opens like an answer, gives a reason, or holds
// more than one sentence.
var answerRE = regexp.MustCompile(`(?i)^(?:sure|yes|here(?:'s|’s| is| are)|i(?:'m|’m| am| will|'ll|’ll)?\s|it(?:'s|’s| is)\s)|\bbecause\b|[.!?;]\s+\S`)

// generatedTitle returns the title in a model's reply, as
// cleanGeneratedTitle cleans it, or why the reply holds none: nothing is
// left, it is longer than a title (cutting it would leave half a phrase),
// or it answers the message instead of naming it. A retry's reply is held
// to the character limit, not the word count: a model told why its first
// reply was not used that still gives a few words more names the request
// at a length a title can show.
func generatedTitle(reply string, retry bool) (string, error) {
	title := titleLine(reply)
	switch {
	case title == "":
		return "", errors.New("the reply held no title")
	case utf8.RuneCountInString(title) > maxTitleRunes || !retry && len(strings.Fields(title)) > maxTitleWords:
		return "", errors.New("the reply was longer than a title")
	case answerRE.MatchString(title):
		return "", errors.New("the reply answered the message instead of naming it")
	}
	return title, nil
}

// titleLine is a model's reply as a title, uncut: see cleanGeneratedTitle.
func titleLine(reply string) string {
	reply = thinkRE.ReplaceAllString(reply, "")
	if m := titleTagRE.FindStringSubmatch(reply); m != nil {
		reply = m[2]
	}
	line := ""
	for l := range strings.Lines(reply) {
		if line = strings.TrimSpace(l); line != "" {
			break
		}
	}
	title := spacesRE.ReplaceAllString(displaytext.Sanitize(line), " ")
	title = strings.TrimSpace(mdMarkRE.ReplaceAllString(mdLinkRE.ReplaceAllString(title, "$1"), ""))
	for {
		before := title
		title = strings.TrimSpace(titlePrefixRE.ReplaceAllString(title, ""))
		for _, w := range titleWrappers {
			if len(title) >= len(w[0])+len(w[1]) && strings.HasPrefix(title, w[0]) && strings.HasSuffix(title, w[1]) {
				title = strings.TrimSpace(title[len(w[0]) : len(title)-len(w[1])])
			}
		}
		title = strings.TrimRight(title, ".,:; ")
		if title == before {
			break
		}
	}
	return title
}
