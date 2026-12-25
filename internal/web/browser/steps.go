package browser

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	openTimeout = 20 * time.Second
	waitText    = 30 * time.Second
	// findWait is how long a control has to appear.
	findWait     = 3 * time.Second
	maxShots     = 3
	shotTimeout  = 10 * time.Second
	shotQuality  = 70
	maxTabsShown = 60
)

// run is one call: steps on the tab of a Thread.
type run struct {
	f    *Feature
	l    *link
	t    *thread
	ctx  context.Context // ends with the turn, the Thread and gen
	gen  context.Context // the generation of the call (Feature.gen)
	call agentapi.HostToolCall
	tab  *tab
	// known are the pages that were open before the step that runs, so that only
	// a tab that the step opened is followed.
	known map[target.ID]bool

	// notes are what happened besides the page, and extra what a step answers.
	notes  []string
	extra  string
	images []agentapi.HostToolImage
	// awake is the tab that draws at full speed.
	awake *tab
	// quietly is set when the last step gave its own answer about the page.
	quietly bool
	// moved is set when the tab of the Thread was closed: the steps that follow
	// were meant for that one.
	moved bool
}

func (r *run) note(format string, args ...any) {
	if text := fmt.Sprintf(format, args...); !slices.Contains(r.notes, text) {
		r.notes = append(r.notes, text)
	}
}

// steps runs all steps, up to the first that fails, and gives the answer.
func (r *run) steps(steps []step) agentapi.HostToolResult {
	r.f.mu.Lock()
	r.tab = r.t.tab
	r.f.mu.Unlock()
	if r.tab != nil {
		r.tab.page = nil // of the call before
	}
	var err error
	done := 0
	for i, s := range steps {
		r.quietly = false
		if len(steps) > 1 {
			r.call.ReportProgress(fmt.Sprintf("Step %d of %d: %s", i+1, len(steps), s))
		} else {
			r.call.ReportProgress(s.String())
		}
		if err = r.step(s); err != nil {
			break
		}
		done++
	}
	r.sleep()
	failed := ""
	if err != nil {
		failed = fmt.Sprintf("Step %d of %d failed (%s): %s.\n", done+1, len(steps), steps[done], strings.TrimSuffix(clip(short(err), 1200), "."))
		if done > 0 {
			failed += "The steps before it are done.\n"
		}
	}
	// Nothing of the pages leaves a connection that ended.
	if cause := r.ended(); cause != nil {
		return agentapi.HostToolResult{Failed: true, Text: fmt.Sprintf("%s. %d of %d steps are done.", strings.TrimSuffix(short(cause), "."), done, len(steps))}
	}
	text := failed
	for _, n := range r.notes {
		text += clip(n, 400) + "\n"
	}
	text += r.extra
	if r.tab != nil {
		text += r.answer(err != nil, maxAnswer-len(text))
	}
	r.show()
	return agentapi.HostToolResult{Text: strings.TrimSpace(text), Failed: err != nil, Images: r.images}
}

// ended is why the call must do nothing more in the browser, or nil.
func (r *run) ended() error {
	if err := cmp.Or(context.Cause(r.gen), context.Cause(r.ctx)); err != nil {
		return err
	}
	if r.l.root.Err() != nil {
		return errLost
	}
	return nil
}

func short(err error) string { return feature.ShortError(err) }

// answer is what the model has not seen of the page, in at most room bytes.
func (r *run) answer(failed bool, room int) string {
	if d := r.tab.openDialog(); d != nil {
		if d.Type == page.DialogTypeBeforeunload {
			return "The browser asks if you want to leave the page: what was entered there can be lost. Use accept to leave or dismiss to stay.\n"
		}
		return fmt.Sprintf("The page shows a dialog (%s): %q. Nothing else works until you use accept or dismiss.\n", d.Type, clip(d.Message, 500))
	}
	p := r.tab.page
	if p == nil || r.quietly && !failed {
		return ""
	}
	if room < 1500 {
		return "The answer is full. To see the page now, use read in a call of its own.\n"
	}
	r.tab.mu.Lock()
	before, seen := r.tab.before, r.tab.seen
	r.tab.mu.Unlock()
	head := p.head()
	if before == nil {
		return head + r.tell(p, p.first(), room-len(head))
	}
	fresh := slices.DeleteFunc(p.pieces(0, len(p.lines)), func(l piece) bool { return before[l.text] || seen[l.text] })
	if len(fresh) == 0 {
		head += "Nothing new on the page.\n"
	} else {
		head += "New or changed:\n"
	}
	text := head + r.tell(p, fresh, room-len(head)-150)
	unseen := 0
	r.tab.mu.Lock()
	for _, line := range p.lines {
		if before[line] && !r.tab.seen[line] {
			unseen++
		}
	}
	r.tab.mu.Unlock()
	if unseen > 0 {
		text += fmt.Sprintf("%d other lines were not shown yet. To see them, use read with text or on.\n", unseen)
	}
	return text
}

func (p *pageText) head() string {
	return fmt.Sprintf("%s (%s)\n", cmp.Or(clip(p.title, 120), "Untitled"), clip(p.url, 300))
}

// tell gives the lines that fit in room bytes, and notes that the model knows
// them and the refs in them.
func (r *run) tell(p *pageText, lines []piece, room int) string {
	text, n := p.cut(lines, room)
	r.told(p, lines[:n], true)
	return text
}

// told notes that the model knows the lines shown of p, the page as it is now.
// With all, the answer also says that there are more.
func (r *run) told(p *pageText, shown []piece, all bool) {
	given := make(map[int]string, len(shown))
	for _, l := range shown {
		given[l.line] = l.text
	}
	t := r.tab
	t.mu.Lock()
	defer t.mu.Unlock()
	before, seen := make(map[string]bool, len(p.lines)), make(map[string]bool, len(p.lines))
	for i, line := range p.lines {
		before[line] = true
		if _, ok := given[i]; ok || t.seen[line] {
			seen[line] = true
		}
	}
	if t.seen = seen; all {
		t.before = before
	}
	for _, x := range p.items {
		// In a long line that was cut, a ref can be missing.
		if x.ref > 0 && strings.Contains(given[x.line], fmt.Sprintf("[e%d ", x.ref)) {
			t.told[x.ref] = p.identity(x)
		}
	}
}

func (r *run) step(s step) error {
	if err := r.ended(); err != nil {
		return err
	}
	if err := r.place(s); err != nil {
		return err
	}
	switch s.Do {
	case "tabs":
		return r.listTabs()
	case "tab":
		return r.takeTab(s.On)
	case "open":
		if err := r.ownPlace(); err != nil {
			return err
		}
		r.tab.stopLoading(r.ctx)
	}
	if err := r.wake(); err != nil {
		return err
	}
	switch s.Do {
	case "accept", "dismiss":
		if err := r.tab.answer(r.ctx, s.Do == "accept", s.Text); err != nil && !errors.Is(err, errDialog) {
			return err
		}
		return r.settled()
	}
	if r.tab.openDialog() != nil {
		return errors.New("a dialog is open: use accept or dismiss first")
	}
	switch s.Do {
	case "open":
		return r.load(func(c context.Context) error { return chromedp.Do(c, chromedp.Navigate(s.Text)) })
	case "back", "reload":
		if !r.ownTab() {
			return errors.New("this is the owner's own tab, and UAM does not leave or reload its page. Use open, which goes to a tab of your own")
		}
		if s.Do == "back" {
			return r.load(back)
		}
		return r.load(func(c context.Context) error { return chromedp.Do(c, chromedp.Reload()) })
	case "read", "wait", "screenshot":
		text, images := r.extra, len(r.images)
		err := r.watch(s)
		if !r.ownTab() {
			// The owner can have gone to a page that the agent must not see.
			t := r.tab
			if gone := r.place(s); gone != nil {
				r.extra, r.images, t.page, err = text, r.images[:images], nil, gone
			}
		}
		return err
	}
	return r.act(s)
}

// watch does a step that only looks at the page.
func (r *run) watch(s step) error {
	switch s.Do {
	case "read":
		return r.read(s)
	case "wait":
		return r.wait(s.Text)
	}
	return r.screenshot()
}

// wake makes the tab draw as if it was in front. A tab in the background soon
// draws once a second or not at all: its scroll events and what it loads on
// scrolling come late, and a screenshot waits for a picture without end. A
// screencast ends that. Its own pictures are not used, so they are tiny.
func (r *run) wake() error {
	if r.awake == r.tab || r.tab.openDialog() != nil {
		return nil
	}
	r.awake = r.tab
	err := r.tab.do(r.ctx, r.tab, stepTimeout, func(c context.Context) error {
		_, err := chromedp.Call(c, page.StartScreencast, page.StartScreencastParams{MaxWidth: 16, MaxHeight: 16})
		return err
	})
	if errors.Is(err, errDialog) {
		return nil
	}
	return err
}

// sleep ends wake. A tab that the run left needs none: its connection ended.
func (r *run) sleep() {
	if t := r.awake; t != nil && t == r.tab {
		_ = t.do(t.ctx, t, time.Second, func(c context.Context) error {
			_, err := chromedp.Call(c, page.StopScreencast, cdp.Empty{})
			return err
		})
	}
}

// back goes to the page before. chromedp's own action waits for the page to load,
// and one that the browser kept in memory does not load again.
func back(c context.Context) error {
	h, err := chromedp.Call(c, page.GetNavigationHistory, cdp.Empty{})
	if err != nil {
		return err
	}
	if h.CurrentIndex < 1 || int(h.CurrentIndex) > len(h.Entries) || !webPage(h.Entries[h.CurrentIndex-1].URL) {
		return errors.New("there is no page before this one")
	}
	_, err = chromedp.Call(c, page.NavigateToHistoryEntry, page.NavigateToHistoryEntryParams{EntryID: h.Entries[h.CurrentIndex-1].ID})
	return err
}

// load runs what asks for a new page, and waits for that page: no step runs on
// the page before. One that never ends loading is used as it is.
func (r *run) load(act func(context.Context) error) error {
	t := r.tab
	came := func() int {
		t.mu.Lock()
		defer t.mu.Unlock()
		return t.came
	}
	before := came()
	err := t.do(r.ctx, t, r.f.load, func(c context.Context) error {
		if err := act(c); err != nil {
			return err
		}
		for came() == before { // it is there, or the action did not wait for it
			select {
			case <-c.Done():
				return c.Err()
			case <-time.After(quietStep / 4):
			}
		}
		return nil
	})
	switch {
	case (errors.Is(err, errNoAnswer) || errors.Is(err, errSlow)) && came() != before:
		r.note("The page still loads. This is what is there now.")
	case errors.Is(err, errNoAnswer), errors.Is(err, errSlow):
		err = errSlow
		t.stopLoading(r.ctx)
		fallthrough
	case err != nil && !errors.Is(err, errDialog):
		t.page = nil // what was there can be gone
		return err
	}
	return r.settled()
}

// add writes the answer of a step itself: head, and as many of the lines as fit.
func (r *run) add(p *pageText, head string, lines []piece, all bool) {
	room := maxStepsText - len(r.extra) - len(head)
	if room < 1000 {
		r.full()
		return
	}
	text, n := p.cut(lines, room)
	r.told(p, lines[:n], all)
	r.extra += head + text
}

func (r *run) full() {
	r.note("The answer is full, so the text of some steps is not in it. Use a call of its own for them.")
}

func (r *run) read(s step) error {
	p, err := r.tab.read(r.ctx, &r.t.refs)
	if err != nil {
		return err
	}
	r.tab.page = p
	head, lines, from, to := p.head(), p.first(), 0, len(p.lines)
	if s.On != "" {
		x, err := r.pick(s)
		if err != nil {
			return err
		}
		from, to = x.line, x.end
		lines = p.pieces(from, to)
	}
	if strings.TrimSpace(s.Text) != "" {
		found, hits := p.about(s.Text, from, to)
		lines, head = found, head+fmt.Sprintf("%d lines with %q:\n", hits, clip(s.Text, 80))
	}
	r.add(p, head, lines, true)
	r.quietly = true
	return nil
}

func (r *run) wait(text string) error {
	ctx, cancel := context.WithTimeout(r.ctx, r.f.text)
	defer cancel()
	for {
		p, err := r.tab.read(ctx, &r.t.refs)
		switch {
		case err == nil:
			r.tab.page = p
			found, hits := p.about(text, 0, len(p.lines))
			if hits > 0 {
				r.add(p, "", found, false)
				return nil
			}
			if strings.Contains(strings.ToLower(p.title), strings.ToLower(squash(text))) {
				return nil
			}
		case errors.Is(err, errDialog), r.ctx.Err() != nil, r.tab.ctx.Err() != nil:
			return err
		}
		select {
		case <-r.ctx.Done():
			return context.Cause(r.ctx)
		case <-ctx.Done():
			return errors.New("the text did not appear in time")
		case <-time.After(2 * quietStep):
		}
	}
}

func (r *run) screenshot() error {
	if !r.f.core.SeesImages(r.t.id) {
		return errors.New("your model cannot look at images. Use read")
	}
	if len(r.images) == maxShots {
		return fmt.Errorf("one call gives at most %d screenshots", maxShots)
	}
	var shot []byte
	err := r.tab.do(r.ctx, r.tab, shotTimeout, func(c context.Context) error {
		quality := int64(shotQuality)
		// chromedp's own screenshot of the visible part is always a PNG, which is
		// many times larger on the way through the forwarding.
		res, err := chromedp.Call(c, page.CaptureScreenshot, page.CaptureScreenshotParams{Format: page.CaptureScreenshotFormatJpeg, Quality: &quality})
		shot = res.Data
		return err
	})
	if err != nil {
		return err
	}
	r.images = append(r.images, agentapi.HostToolImage{MIMEType: "image/jpeg", Data: shot})
	r.note("The screenshot shows the visible part of the page.")
	r.quietly = true
	return nil
}

// fits reports whether the step do works on x.
func fits(do string, x item) bool {
	switch do {
	case "fill":
		return x.kind == control && slices.Contains(fields, x.role)
	case "select":
		return x.kind == control && (x.role == "combobox" || x.role == "listbox")
	case "read", "scroll":
		return true
	}
	return x.kind == control || x.kind == plain
}

// pick gives the item of the page, as it was just read, that s names. A ref
// counts only while it stands for what the model was told; a name must be the
// whole one for a step that changes something, and must be the only one.
func (r *run) pick(s step) (item, error) {
	p := r.tab.page
	if ref, ok := refOf(s.On); ok {
		i := slices.IndexFunc(p.items, func(x item) bool { return ref > 0 && x.ref == ref })
		r.tab.mu.Lock()
		told := r.tab.told[ref]
		r.tab.mu.Unlock()
		switch {
		case i < 0:
			return item{}, fmt.Errorf("e%d is not on the page any more", ref)
		case told == "":
			return item{}, fmt.Errorf("e%d is no ref that you got for this page. Read the page and use a ref from it", ref)
		case told != p.identity(p.items[i]):
			text := r.lines(p.items[i : i+1])
			if entry := p.items[i].entry; entry != "" {
				text += fmt.Sprintf(", in the entry %q", entry)
			}
			return item{}, fmt.Errorf("e%d stands for something else now. Look at it before you use it: %s", ref, text)
		case !fits(s.Do, p.items[i]):
			return item{}, fmt.Errorf("%s does not work on %s", s.Do, p.items[i].label())
		}
		return p.items[i], nil
	}
	found, near := p.named(s.On, func(x item) bool { return fits(s.Do, x) })
	if len(found) == 0 && (s.Do == "read" || s.Do == "scroll") {
		found = near
	}
	switch {
	case len(found) == 1:
		return found[0], nil
	case len(found) > 1:
		return item{}, fmt.Errorf("%d places have this name. Use a ref: %s", len(found), r.lines(found))
	case len(near) > 0:
		return item{}, fmt.Errorf("%w. %s needs the whole name, or a ref. Near names: %s", errNoControl, s.Do, r.lines(near))
	}
	return item{}, errNoControl
}

var errNoControl = errors.New("no control on the page has this name")

// lines gives the lines of the items, and notes that the model knows them.
func (r *run) lines(items []item) string {
	const most = 8
	p := r.tab.page
	var out []piece
	for _, x := range items {
		if len(out) < most && x.line < len(p.lines) && !slices.ContainsFunc(out, func(l piece) bool { return l.line == x.line }) {
			text := clip(p.lines[x.line], 120)
			if x.ref > 0 && !strings.Contains(text, fmt.Sprintf("[e%d ", x.ref)) {
				text += " " + x.label()
			}
			out = append(out, piece{x.line, text})
		}
	}
	r.told(p, out, false)
	texts := make([]string, len(out))
	for i, l := range out {
		texts[i] = l.text
	}
	return strings.Join(texts, "; ")
}

// find reads the page and gives the control that s names. It waits a short time
// for one that is not there yet.
func (r *run) find(s step) (item, error) {
	for until := time.Now().Add(findWait); ; {
		p, err := r.tab.read(r.ctx, &r.t.refs)
		if err != nil {
			return item{}, err
		}
		r.tab.page = p
		x, err := r.pick(s)
		if !errors.Is(err, errNoControl) || time.Now().After(until) {
			return x, err
		}
		select {
		case <-r.ctx.Done():
			return x, context.Cause(r.ctx)
		case <-time.After(2 * quietStep):
		}
	}
}
