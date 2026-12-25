package browser

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/dom"
	"github.com/chromedp/cdproto/input"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
	"github.com/chromedp/chromedp/kb"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	openTimeout = 20 * time.Second
	waitText    = 30 * time.Second
	// findWait is how long a control has to appear.
	findWait     = 3 * time.Second
	shotTimeout  = 10 * time.Second
	shotQuality  = 70
	maxTabsShown = 60
)

// run is one call: steps on the tab of a Thread.
type run struct {
	f    *Feature
	l    *link
	t    *thread
	ctx  context.Context
	call agentapi.HostToolCall
	tab  *tab
	// known are the pages that were open before the step that runs, so that only
	// a tab that the step opened is followed.
	known map[target.ID]bool

	// notes are what happened besides the page, and extra what a step answers.
	notes  []string
	extra  strings.Builder
	images []agentapi.HostToolImage
	// awake is the tab that draws at full speed.
	awake *tab
	// quietly is set when the last step gave its own answer about the page.
	quietly bool
}

func (r *run) note(format string, args ...any) {
	r.notes = append(r.notes, fmt.Sprintf(format, args...))
}

// steps runs all steps, up to the first that fails, and gives the answer.
func (r *run) steps(steps []step) agentapi.HostToolResult {
	var failed string
	err := r.ready(steps[0])
	if err != nil {
		failed = "The browser tab is not available: " + short(err) + "."
	}
	for i, s := range steps {
		if err != nil {
			break
		}
		r.quietly = false
		if len(steps) > 1 {
			r.call.ReportProgress(fmt.Sprintf("Step %d of %d: %s", i+1, len(steps), s))
		} else {
			r.call.ReportProgress(s.String())
		}
		if err = r.step(s); err != nil {
			failed = fmt.Sprintf("Step %d of %d failed (%s): %s.", i+1, len(steps), s, strings.TrimSuffix(short(err), "."))
			if i > 0 {
				failed += " The steps before it are done."
			}
		}
	}
	r.sleep()
	if cause := context.Cause(r.ctx); cause != nil {
		return agentapi.HostToolResult{Failed: true, Text: short(cause)}
	}
	if cause := context.Cause(r.l.root); cause != nil && !errors.Is(cause, context.Canceled) {
		failed = short(cause)
	}
	var b strings.Builder
	for _, text := range append([]string{failed}, r.notes...) {
		if text != "" {
			b.WriteString(text + "\n")
		}
	}
	b.WriteString(r.extra.String())
	if r.tab != nil {
		b.WriteString(r.answer(err != nil))
		r.show()
	}
	return agentapi.HostToolResult{Text: strings.TrimSpace(b.String()), Failed: err != nil, Images: r.images}
}

func short(err error) string { return feature.ShortError(err) }

// answer is what the model has not seen of the page.
func (r *run) answer(failed bool) string {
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
	head := fmt.Sprintf("%s (%s)\n", cmp.Or(clip(p.title, 120), "Untitled"), clip(p.url, 300))
	r.tab.mu.Lock()
	seen, told := r.tab.seen, r.tab.told
	if site(p.url) != r.tab.toldBy {
		told = nil
	}
	r.tab.mu.Unlock()
	defer r.saw(p)
	if seen == nil {
		// The next page of a site often repeats its menus and lists.
		lines := slices.DeleteFunc(slices.Clone(p.first()), func(line string) bool { return told[noRefs(line)] })
		text := head + p.cut(lines)
		if n := len(p.lines) - len(lines); n > 0 {
			text += fmt.Sprintf("%d lines are the same as on the page before, but their refs are new. Name a control, or use read.\n", n)
		}
		return text
	}
	fresh := slices.DeleteFunc(slices.Clone(p.lines), func(line string) bool { return seen[line] })
	if len(fresh) == 0 {
		return head + "Nothing new on the page.\n"
	}
	return head + "New or changed:\n" + p.cut(fresh)
}

// saw notes that the model knows the lines of p.
func (r *run) saw(p *pageText) {
	seen, told := make(map[string]bool, len(p.lines)), make(map[string]bool, len(p.lines))
	for _, line := range p.lines {
		seen[line], told[noRefs(line)] = true, true
	}
	r.tab.mu.Lock()
	r.tab.seen, r.tab.told, r.tab.toldBy = seen, told, site(p.url)
	r.tab.mu.Unlock()
}

var aRef = regexp.MustCompile(`\[e\d+ `)

func noRefs(line string) string { return aRef.ReplaceAllString(line, "[") }

func site(address string) string {
	u, err := url.Parse(address)
	if err != nil {
		return ""
	}
	return u.Host
}

// show puts the browser and the title of the tab in the Thread's work column,
// while the tab is still the Thread's.
func (r *run) show() {
	if p := r.tab.page; p != nil {
		r.t.title = clip(cmp.Or(p.title, p.url), 120)
	}
	r.f.mu.Lock()
	defer r.f.mu.Unlock()
	if r.f.link == r.l && r.f.threads[r.t.id] == r.t {
		r.f.core.SetBrowser(r.t.id, r.l.name, cmp.Or(r.t.title, "New tab"))
	}
}

// pages are the open tabs with a web page, and all that UAM opened.
func (r *run) pages() ([]*target.Info, error) {
	ctx, cancel := context.WithTimeout(r.l.root, stepTimeout)
	defer cancel()
	all, err := chromedp.Targets(ctx)
	return slices.DeleteFunc(all, func(i *target.Info) bool { return i.Type != "page" }), err
}

// use makes id the tab of the Thread.
func (r *run) use(id target.ID, own bool) error {
	t, err := attach(r.ctx, r.l.root, id, nil)
	if err != nil {
		return err
	}
	r.f.mu.Lock()
	defer r.f.mu.Unlock()
	if r.f.link != r.l || r.f.threads[r.t.id] != r.t {
		t.cancel(errLost)
		return errLost
	}
	r.t.end(errNoTab)
	if id != r.t.current {
		r.t.title = ""
	}
	r.t.tab, r.t.current, r.tab = t, id, t
	if own && !slices.Contains(r.t.own, id) {
		r.t.own = append(r.t.own, id)
	}
	return nil
}

// ready finds the tab of the Thread again, or opens one in the background.
func (r *run) ready(first step) error {
	pages, err := r.pages()
	if err != nil {
		return err
	}
	open := func(id target.ID) bool {
		return slices.ContainsFunc(pages, func(i *target.Info) bool { return i.TargetID == id })
	}
	r.f.mu.Lock()
	had := r.t.current
	r.tab = r.t.tab
	r.t.own = slices.DeleteFunc(r.t.own, func(id target.ID) bool { return !open(id) })
	own := slices.Clone(r.t.own)
	r.f.mu.Unlock()
	if had != "" && open(had) {
		if r.tab != nil && r.tab.ctx.Err() == nil {
			return nil
		}
		return r.use(had, false)
	}
	r.tab = nil
	if had != "" {
		if len(own) > 0 {
			r.note("Your tab was closed. You are in your earlier tab again.")
			return r.use(own[len(own)-1], true)
		}
		r.note("Your tab was closed. This is a new, empty one.")
	}
	// The list of tabs needs no tab of its own.
	if first.Do == "tabs" || first.Do == "tab" {
		return nil
	}
	return r.newTab()
}

func (r *run) newTab() error {
	ctx, cancel := context.WithTimeout(r.l.root, stepTimeout)
	defer cancel()
	yes := true
	made, err := chromedp.CallBrowser(ctx, target.CreateTarget, target.CreateTargetParams{URL: "about:blank", Background: &yes})
	if err != nil { // a browser that runs without a window
		made, err = chromedp.CallBrowser(ctx, target.CreateTarget, target.CreateTargetParams{URL: "about:blank", NewWindow: &yes})
	}
	if err != nil {
		return err
	}
	id := made.TargetID
	if err := r.use(id, true); err != nil {
		// Nobody knows this tab, so nobody would close it.
		_, _ = chromedp.CallBrowser(ctx, target.CloseTarget, target.CloseTargetParams{TargetID: id})
		return err
	}
	return nil
}

// ownTab reports whether UAM opened the tab.
func (r *run) ownTab() bool {
	r.f.mu.Lock()
	defer r.f.mu.Unlock()
	return slices.Contains(r.t.own, r.t.current)
}

func (r *run) step(s step) error {
	switch s.Do {
	case "tabs":
		return r.listTabs()
	case "tab":
		return r.takeTab(s.On)
	}
	if r.tab == nil {
		if err := r.newTab(); err != nil {
			return err
		}
	}
	if err := r.wake(); err != nil {
		return err
	}
	if s.Do != "read" && s.Do != "wait" && s.Do != "screenshot" {
		if err := r.look(); err != nil {
			return err
		}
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
		return r.open(s.Text)
	case "back", "reload":
		if !r.ownTab() {
			return errors.New("this is the owner's own tab, and UAM does not leave or reload its page. Use open, which goes to a tab of your own")
		}
		if s.Do == "back" {
			return r.load(back)
		}
		return r.load(func(c context.Context) error { return chromedp.Do(c, chromedp.Reload()) })
	case "read":
		return r.read(s)
	case "wait":
		return r.wait(s.Text)
	case "screenshot":
		return r.screenshot()
	}
	return r.act(s)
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

// look notes the pages that are open now, and forgets the requests of the page:
// only those of the step count.
func (r *run) look() error {
	r.tab.mu.Lock()
	clear(r.tab.requests)
	r.tab.mu.Unlock()
	pages, err := r.pages()
	r.known = make(map[target.ID]bool, len(pages))
	for _, p := range pages {
		r.known[p.TargetID] = true
	}
	return err
}

// settled waits until the page is quiet, and follows a tab that the action
// opened. An open dialog is no failure: the answer shows it.
func (r *run) settled() error {
	err := r.tab.quiet(r.ctx, &r.t.refs)
	if errors.Is(err, errDialog) {
		return nil
	}
	if r.tab.ctx.Err() != nil {
		time.Sleep(quietStep) // the browser says a moment later which tab went away
	}
	pages, perr := r.pages()
	if perr != nil {
		return cmp.Or(err, perr)
	}
	for _, p := range slices.Backward(pages) {
		if p.OpenerID == r.tab.id && !r.known[p.TargetID] {
			r.note("The page opened a new tab. You are in it now.")
			// One that came from a page of the owner stays open at the end.
			if err := r.use(p.TargetID, r.ownTab()); err != nil {
				return err
			}
			if err := r.look(); err != nil {
				return err
			}
			return r.settled()
		}
	}
	if slices.ContainsFunc(pages, func(p *target.Info) bool { return p.TargetID == r.tab.id }) {
		return err
	}
	if err := r.ready(step{Do: "read"}); err != nil {
		return err
	}
	if err := r.tab.quiet(r.ctx, &r.t.refs); !errors.Is(err, errDialog) {
		return err
	}
	return nil
}

func (r *run) open(address string) error {
	if !r.ownTab() {
		// The owner's page can hold work, so it stays where it is.
		r.f.mu.Lock()
		own := slices.Clone(r.t.own)
		r.f.mu.Unlock()
		if len(own) > 0 {
			if err := r.use(own[len(own)-1], true); err != nil {
				return err
			}
		} else if err := r.newTab(); err != nil {
			return err
		}
	}
	return r.load(func(c context.Context) error { return chromedp.Do(c, chromedp.Navigate(address)) })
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

// load runs what loads a page. One that never ends loading is used as it is.
func (r *run) load(act func(context.Context) error) error {
	var slow bool
	err := r.tab.do(r.ctx, r.tab, openTimeout, func(c context.Context) error {
		err := act(c)
		slow = errors.Is(err, context.DeadlineExceeded)
		return err
	})
	switch {
	case slow && r.ctx.Err() == nil && r.tab.openDialog() == nil:
		r.note("The page still loads. This is what is there now.")
	case err != nil && !errors.Is(err, errDialog):
		r.tab.page = nil // what was there can be gone
		return err
	}
	return r.settled()
}

// fresh makes sure that the page was read.
func (r *run) fresh() error {
	if r.tab.page != nil {
		return nil
	}
	p, err := r.tab.read(r.ctx, &r.t.refs)
	if err == nil {
		r.tab.page = p
	}
	return err
}

func (r *run) read(s step) error {
	p, err := r.tab.read(r.ctx, &r.t.refs)
	if err != nil {
		return err
	}
	r.tab.page = p
	lines := p.first()
	head := fmt.Sprintf("%s (%s)\n", cmp.Or(clip(p.title, 120), "Untitled"), clip(p.url, 300))
	if s.On != "" {
		x, err := p.find(s.On, func(item) bool { return true })
		if err != nil {
			return err
		}
		lines = p.lines[min(x.line, len(p.lines)):min(x.end, len(p.lines))]
		p = &pageText{title: p.title, url: p.url, lines: lines, items: within(p.items, x)}
	}
	if strings.TrimSpace(s.Text) != "" {
		found, hits := p.about(s.Text)
		lines, head = found, head+fmt.Sprintf("%d lines with %q:\n", hits, clip(s.Text, 80))
	}
	r.extra.WriteString(head + p.cut(lines))
	r.saw(r.tab.page)
	r.quietly = true
	return nil
}

// within are the items on the lines of x, with their lines counted from there.
func within(items []item, x item) []item {
	var out []item
	for _, i := range items {
		if i.line >= x.line && i.line < x.end {
			i.line -= x.line
			out = append(out, i)
		}
	}
	return out
}

func (r *run) wait(text string) error {
	until := time.Now().Add(waitText)
	for {
		p, err := r.tab.read(r.ctx, &r.t.refs)
		if err != nil && (errors.Is(err, errDialog) || r.ctx.Err() != nil || r.tab.ctx.Err() != nil) {
			return err
		}
		if err == nil {
			r.tab.page = p
			if _, hits := p.about(text); hits > 0 || strings.Contains(strings.ToLower(p.title), strings.ToLower(squash(text))) {
				return nil
			}
		}
		if time.Now().After(until) {
			return fmt.Errorf("the text did not appear within %d seconds", int(waitText.Seconds()))
		}
		select {
		case <-r.ctx.Done():
			return context.Cause(r.ctx)
		case <-time.After(2 * quietStep):
		}
	}
}

func (r *run) screenshot() error {
	if !r.f.core.SeesImages(r.t.id) {
		return errors.New("your model cannot look at images. Use read")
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

func (r *run) listTabs() error {
	pages, err := r.pages()
	if err != nil {
		return err
	}
	r.quietly = true
	r.t.listed = nil
	r.f.mu.Lock()
	current := r.t.current
	mine := map[target.ID]bool{}
	for _, t := range r.f.threads {
		for _, id := range t.own {
			mine[id] = true
		}
	}
	r.f.mu.Unlock()
	r.extra.WriteString("Open tabs of the owner:\n")
	for _, p := range pages {
		if !webPage(p.URL) || mine[p.TargetID] || len(r.t.listed) == maxTabsShown {
			continue
		}
		r.t.listed = append(r.t.listed, p.TargetID)
		here := ""
		if p.TargetID == current {
			here = " (you are here)"
		}
		fmt.Fprintf(&r.extra, "%d. %s (%s)%s\n", len(r.t.listed), clip(squash(p.Title), 100), clip(p.URL, 200), here)
	}
	if len(r.t.listed) == 0 {
		r.extra.WriteString("none\n")
	}
	return nil
}

func (r *run) takeTab(on string) error {
	pages, err := r.pages()
	if err != nil {
		return err
	}
	want := strings.ToLower(squash(on))
	number, _ := strconv.Atoi(strings.TrimSuffix(want, "."))
	var found []*target.Info
	for _, p := range pages {
		if !webPage(p.URL) {
			continue
		}
		if number > 0 && number <= len(r.t.listed) {
			if p.TargetID == r.t.listed[number-1] {
				found = append(found, p)
			}
		} else if strings.Contains(strings.ToLower(squash(p.Title)+" "+p.URL), want) {
			found = append(found, p)
		}
	}
	switch {
	case len(found) == 0:
		return errors.New("no open tab has this title or number. The step tabs lists them")
	case len(found) > 1:
		return fmt.Errorf("%d open tabs match. Use the step tabs, then the number", len(found))
	}
	if r.tab == nil || r.tab.id != found[0].TargetID {
		if err := r.use(found[0].TargetID, false); err != nil {
			return err
		}
	}
	if err := r.look(); err != nil {
		return err
	}
	return r.settled()
}

// find waits a short time for the control that s names.
func (r *run) find(s step) (item, error) {
	if err := r.fresh(); err != nil {
		return item{}, err
	}
	fits := func(x item) bool {
		switch s.Do {
		case "fill":
			return x.kind == control && slices.Contains(fields, x.role)
		case "select":
			return x.kind == control && (x.role == "combobox" || x.role == "listbox")
		case "scroll":
			return true
		}
		return x.kind == control || x.kind == plain
	}
	for until := time.Now().Add(findWait); ; {
		x, err := r.tab.page.find(s.On, fits)
		if !errors.Is(err, errNoControl) || time.Now().After(until) {
			return x, err
		}
		select {
		case <-r.ctx.Done():
			return x, context.Cause(r.ctx)
		case <-time.After(2 * quietStep):
		}
		if p, err := r.tab.read(r.ctx, &r.t.refs); err == nil {
			r.tab.page = p
		} else if errors.Is(err, errDialog) {
			return x, err
		}
	}
}

// act does a step on a control, or presses a key or scrolls without one.
func (r *run) act(s step) error {
	var in *tab
	node := func(context.Context) (*chromedp.Node, error) { return nil, nil }
	if s.On != "" {
		x, err := r.find(s)
		if err != nil {
			return err
		}
		in, node = x.in, func(c context.Context) (*chromedp.Node, error) { return r.tab.node(c, x) }
	} else {
		r.tab.mu.Lock()
		in = cmp.Or(r.tab.focus, r.tab)
		r.tab.mu.Unlock()
	}
	err := r.tab.do(r.ctx, in, stepTimeout, func(c context.Context) error {
		n, err := node(c)
		if err != nil {
			return err
		}
		switch s.Do {
		case "click":
			return click(c, n)
		case "fill":
			return fill(c, n, s.Text)
		case "press":
			return press(c, n, s.Text)
		case "select":
			return choose(c, n, s.Text)
		}
		return scroll(c, n, s.Text)
	})
	// A click can close the tab, as the last one of a sign-in window does.
	if err != nil && !errors.Is(err, errDialog) && !errors.Is(err, errNoTab) {
		return err
	}
	if s.Do != "scroll" {
		r.tab.mu.Lock()
		r.tab.focus = in
		r.tab.mu.Unlock()
	}
	return r.settled()
}

// drawn ends once the page has drawn itself twice, or cannot.
const drawn = `function() {
	return new Promise((done) => {
		setTimeout(done, 1000);
		requestAnimationFrame(() => requestAnimationFrame(done));
	});
}`

func click(c context.Context, n *chromedp.Node) error {
	// The browser gives a click to what it drew last at that place. Right after
	// scrolling that is still something else.
	if err := scroll(c, n, ""); err == nil {
		if err := inPage[chromedp.Void](c, n, drawn); err != nil {
			return err
		}
	}
	err := chromedp.Do(c, chromedp.MouseClickNode(n))
	if err == nil || c.Err() != nil {
		return err
	}
	// Some pages draw their own box and keep the real one without a size.
	return inPage[chromedp.Void](c, n, `function() { this.click() }`)
}

// inPage calls the function fn on n. fn is always one of this file.
func inPage[T any](c context.Context, n *chromedp.Node, fn string, args ...any) error {
	_, err := pageValue[T](c, n, fn, args...)
	return err
}

func pageValue[T any](c context.Context, n *chromedp.Node, fn string, args ...any) (T, error) {
	var none T
	r, err := chromedp.Call(c, dom.ResolveNode, dom.ResolveNodeParams{NodeID: n.NodeID})
	if err != nil {
		return none, err
	}
	return chromedp.Run(c, chromedp.CallFunctionOn[T](fn, func(p *runtime.CallFunctionOnParams) {
		p.ObjectID, p.AwaitPromise = r.Object.ObjectID, new(true)
	}, args...))
}

// fill replaces the text of a field or an editor. The text goes in as one
// insertion, as from an input method: a key press for each character would take
// three messages through the forwarding, and Enter would send a chat message.
func fill(c context.Context, n *chromedp.Node, text string) error {
	all := func(p *input.DispatchKeyEventParams) { p.Commands = []string{"selectAll"} }
	if err := chromedp.Do(c, chromedp.KeyEventNode(n, "a", chromedp.KeyModifiers(chromedp.ModifierCtrl), all)); err != nil {
		return err
	}
	if text == "" {
		return chromedp.Do(c, chromedp.KeyEvent(kb.Backspace))
	}
	_, err := chromedp.Call(c, input.InsertText, input.InsertTextParams{Text: text})
	return err
}

var keys = map[string]string{
	"enter": kb.Enter, "return": kb.Enter, "escape": kb.Escape, "esc": kb.Escape, "tab": kb.Tab, "space": " ",
	"backspace": kb.Backspace, "delete": kb.Delete, "home": kb.Home, "end": kb.End, "pageup": kb.PageUp, "pagedown": kb.PageDown,
	"arrowup": kb.ArrowUp, "arrowdown": kb.ArrowDown, "arrowleft": kb.ArrowLeft, "arrowright": kb.ArrowRight,
	"up": kb.ArrowUp, "down": kb.ArrowDown, "left": kb.ArrowLeft, "right": kb.ArrowRight,
	"f1": kb.F1, "f2": kb.F2, "f3": kb.F3, "f4": kb.F4, "f5": kb.F5, "f6": kb.F6, "f7": kb.F7, "f8": kb.F8, "f9": kb.F9, "f10": kb.F10, "f11": kb.F11, "f12": kb.F12,
}

var modifiers = map[string]chromedp.Modifier{
	"control": chromedp.ModifierCtrl, "ctrl": chromedp.ModifierCtrl, "shift": chromedp.ModifierShift, "alt": chromedp.ModifierAlt, "option": chromedp.ModifierAlt,
	"meta": chromedp.ModifierMeta, "command": chromedp.ModifierMeta, "cmd": chromedp.ModifierMeta,
}

// parseKey reads "Control+Enter".
func parseKey(text string) (key string, mods []chromedp.Modifier, err error) {
	names := strings.Split(strings.TrimSpace(text), "+")
	if len(names) > 1 && names[len(names)-1] == "" { // "+" itself
		names = append(names[:max(0, len(names)-2)], "+")
	}
	for i, name := range names {
		if i < len(names)-1 {
			m, ok := modifiers[strings.ToLower(name)]
			if !ok {
				return "", nil, fmt.Errorf("there is no key %q to hold: use Control, Shift, Alt or Meta", clip(name, 20))
			}
			mods = append(mods, m)
			continue
		}
		key = keys[strings.ToLower(name)]
		if key == "" && len([]rune(name)) == 1 {
			key = name
		}
	}
	if key == "" {
		return "", nil, errors.New("this is no key: use a name such as Enter, Escape, Tab or ArrowDown, or one character. To type text, use fill")
	}
	return key, mods, nil
}

func press(c context.Context, n *chromedp.Node, text string) error {
	key, mods, err := parseKey(text)
	if err != nil {
		return err
	}
	if n != nil {
		return chromedp.Do(c, chromedp.KeyEventNode(n, key, chromedp.KeyModifiers(mods...)))
	}
	return chromedp.Do(c, chromedp.KeyEvent(key, chromedp.KeyModifiers(mods...)))
}

// choose picks the choice of a select element that has the name text.
func choose(c context.Context, n *chromedp.Node, text string) error {
	got, err := pageValue[string](c, n, `function(want) {
		if (!(this instanceof HTMLSelectElement)) return 'list';
		const same = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase() === want;
		const o = [...this.options].find((o) => !o.disabled && (same(o.label) || same(o.text) || same(o.value)));
		if (!o) return 'none';
		if (this.multiple) o.selected = true; else this.value = o.value, o.selected = true;
		this.dispatchEvent(new Event('input', {bubbles: true}));
		this.dispatchEvent(new Event('change', {bubbles: true}));
		return '';
	}`, strings.ToLower(squash(text)))
	switch {
	case err != nil:
		return err
	case got == "list":
		return errors.New("this list is made by the page: click it, then click the choice")
	case got == "none":
		return errors.New("the list has no such choice")
	}
	return nil
}

// scroll brings n into view, or turns the wheel over the middle of the page.
func scroll(c context.Context, n *chromedp.Node, text string) error {
	if n != nil {
		_, err := chromedp.Call(c, dom.ScrollIntoViewIfNeeded, dom.ScrollIntoViewIfNeededParams{NodeID: n.NodeID})
		return err
	}
	view, err := chromedp.Call(c, page.GetLayoutMetrics, cdp.Empty{})
	if err != nil || view.CSSVisualViewport == nil {
		return cmp.Or(err, errors.New("the page has no size"))
	}
	wide, high := view.CSSVisualViewport.ClientWidth, view.CSSVisualViewport.ClientHeight
	by := high * 0.85
	switch strings.ToLower(strings.TrimSpace(text)) {
	case "", "down":
	case "up":
		by = -by
	default:
		return errors.New("scroll takes up or down as text, or a control as on")
	}
	return chromedp.Do(c, chromedp.MouseEvent(chromedp.MouseWheel, wide/2, high/2, func(p *input.DispatchMouseEventParams) {
		// The browser wants both numbers, and the library leaves out a zero.
		p.DeltaX, p.DeltaY = 0.001, by
	}))
}
