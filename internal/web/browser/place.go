package browser

// Which tab of the browser a Thread is in, and that it is still the same one.

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// show puts the browser and the title of the tab in the Thread's work column,
// while the Thread has a tab.
func (r *run) show() {
	if r.tab != nil && r.tab.page != nil && r.tab.openDialog() == nil {
		r.t.title = clip(cmp.Or(r.tab.page.title, r.tab.page.url), 120)
	}
	r.f.mu.Lock()
	defer r.f.mu.Unlock()
	switch {
	case r.f.link != r.l || r.f.threads[r.t.id] != r.t:
	case r.t.current == "":
		r.f.show(r.t.id, "", "")
	default:
		r.f.show(r.t.id, r.l.name, cmp.Or(r.t.title, "New tab"))
	}
}

// browser is a context for a question to the browser itself. It ends with the
// call, and after a time limit.
func (r *run) browser() (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithTimeout(r.l.root, stepTimeout)
	stop := context.AfterFunc(r.ctx, cancel)
	return ctx, func() { stop(); cancel() }
}

// pages are the open tabs. In the browser on the server they are those of the
// Thread, which UAM can close: other Threads have a browser context of their own.
func (r *run) pages() ([]*target.Info, error) {
	ctx, cancel := r.browser()
	defer cancel()
	all, err := chromedp.Targets(ctx)
	if err != nil {
		return nil, cmp.Or(r.ended(), err)
	}
	all = slices.DeleteFunc(all, func(i *target.Info) bool { return i == nil || i.Type != "page" })
	if r.f.server == nil {
		return all, nil
	}
	r.f.mu.Lock()
	defer r.f.mu.Unlock()
	all = slices.DeleteFunc(all, func(i *target.Info) bool {
		// A tab that no page opened and that is not known is one that a call which
		// was stopped left behind: it closes just now.
		return r.t.context == "" || i.BrowserContextID != r.t.context || i.OpenerID == "" && !slices.Contains(r.t.own, i.TargetID)
	})
	for _, p := range all {
		if !slices.Contains(r.t.own, p.TargetID) {
			r.t.own = append(r.t.own, p.TargetID)
		}
	}
	return all, nil
}

func pageOf(pages []*target.Info, id target.ID) *target.Info {
	for _, p := range pages {
		if p.TargetID == id {
			return p
		}
	}
	return nil
}

// errChanged stops a call in a tab of the owner. The answer then has nothing of
// the page: the agent must not see it.
var errChanged = errors.New("the owner's tab shows a different page than after your last step, so nothing more was done. If you still need the tab, use tab again")

// read reads the page. In a tab of the owner it must be the one that the last
// step left there.
func (r *run) read(ctx context.Context) (*pageText, error) {
	p, err := r.tab.read(ctx, &r.t.refs)
	if err != nil {
		return nil, err
	}
	if p.url != r.t.shown && !r.ownTab() {
		return nil, errChanged
	}
	r.tab.page = p
	return p, nil
}

// use makes id the tab of the Thread. address is what a tab of the owner shows.
func (r *run) use(id target.ID, own bool, address string) error {
	t, err := attach(r.ctx, r.l.root, id, nil)
	if err != nil {
		return cmp.Or(r.ended(), err)
	}
	r.f.mu.Lock()
	defer r.f.mu.Unlock()
	switch {
	case r.f.link != r.l || r.f.threads[r.t.id] != r.t:
		err = errLost
	case r.f.othersLocked(r.t)[id]:
		err = errors.New("another thread uses this tab now")
	}
	if err != nil {
		t.cancel(err)
		return err
	}
	r.t.end(errNoTab)
	if id != r.t.current {
		r.t.title, r.t.shown = "", ""
	}
	r.t.tab, r.t.current, r.t.address, r.tab = t, id, address, t
	if own && !slices.Contains(r.t.own, id) {
		r.t.own = append(r.t.own, id)
	}
	return nil
}

// othersLocked are the tabs that are none of t's business: those UAM opened, and
// those of the owner that a different Thread uses now. So are the tabs that came
// from one of these (offered). The caller holds mu.
func (f *Feature) othersLocked(t *thread) map[target.ID]bool {
	others := map[target.ID]bool{}
	for _, o := range f.threads {
		if o != t {
			if o.current != "" {
				others[o.current] = true
			}
			for _, id := range o.own {
				others[id] = true
			}
		}
	}
	return others
}

// place makes sure that the step s runs in the tab that the Thread was in, and
// on the page that it left there. Any doubt is an error: the steps were made for
// that page. Only the steps that are not for a page do not depend on it, as
// the first step.
func (r *run) place(s step) error {
	pages, err := r.look()
	if err != nil {
		return err
	}
	r.f.mu.Lock()
	had := r.t.current
	r.t.own = slices.DeleteFunc(r.t.own, func(id target.ID) bool { return pageOf(pages, id) == nil })
	if had != "" && pageOf(pages, had) == nil {
		r.leaveLocked(pages)
	}
	current, address, own := r.t.current, r.t.address, slices.Contains(r.t.own, r.t.current)
	r.f.mu.Unlock()
	free := slices.Contains([]string{"open", "tab", "tabs", "close", "show", "window"}, s.Do)
	switch {
	case r.moved && (!free || !r.first):
		return errors.New("your tab was closed, so this step did not run")
	case free:
		return nil
	case current == "":
		return r.newTab()
	}
	switch now := pageOf(pages, current).URL; {
	case !own && now != address:
		return errChanged
	case !webPage(now) && (!own || now != "" && now != "about:blank"):
		return errors.New("the tab does not show a web page now. Use open")
	}
	if r.tab == nil || r.tab.ctx.Err() != nil {
		return r.use(current, own, address)
	}
	return nil
}

const leftNone = "Your tab was closed. You have no tab now: use open or tab."

// leaveLocked goes from a tab that was closed to the newest one that UAM opened
// for the Thread. An answer must say so. The caller holds mu.
func (r *run) leaveLocked(pages []*target.Info) {
	r.t.end(errNoTab)
	r.tab, r.t.current, r.t.address, r.t.title, r.moved = nil, "", "", "", true
	if len(r.t.own) == 0 {
		r.t.left = leftNone
		return
	}
	r.t.current = r.t.own[len(r.t.own)-1]
	p := pageOf(pages, r.t.current)
	r.t.title = clip(squash(p.Title), 120)
	r.t.left = fmt.Sprintf("Your tab was closed. You are in your earlier tab now: %s (%s).", clip(squash(p.Title), 100), clip(p.URL, 200))
}

func (r *run) newTab() error {
	type made struct {
		id  target.ID
		err error
	}
	done := make(chan made, 1)
	r.f.work.Go(func() {
		m := made{err: errNoTab}
		defer func() { done <- m }()
		defer log.Recover("browser tab")
		// It does not end with the call: nobody would close a tab that nobody knows.
		ctx, cancel := context.WithTimeout(r.l.root, stepTimeout)
		defer cancel()
		where, err := r.ownContext(ctx)
		if err != nil {
			m.err = err
			return
		}
		res, err := chromedp.CallBrowser(ctx, target.CreateTarget, target.CreateTargetParams{URL: "about:blank", BrowserContextID: where, Background: new(true)})
		if err != nil && r.ended() == nil { // a browser that runs without a window
			res, err = chromedp.CallBrowser(ctx, target.CreateTarget, target.CreateTargetParams{URL: "about:blank", BrowserContextID: where, NewWindow: new(true)})
		}
		m = made{res.TargetID, err}
	})
	select {
	case <-r.ctx.Done():
		r.f.work.Go(func() {
			if m := <-done; m.err == nil {
				r.close(m.id)
			}
		})
		return context.Cause(r.ctx)
	case m := <-done:
		if m.err != nil {
			return cmp.Or(r.ended(), m.err)
		}
		err := r.use(m.id, true, "")
		if err != nil {
			r.close(m.id)
		}
		return err
	}
}

// close closes a tab that UAM opened just now.
func (r *run) close(id target.ID) {
	ctx, cancel := context.WithTimeout(r.l.root, stepTimeout)
	defer cancel()
	_, _ = chromedp.CallBrowser(ctx, target.CloseTarget, target.CloseTargetParams{TargetID: id})
}

// ownTab reports whether UAM opened the tab.
func (r *run) ownTab() bool {
	r.f.mu.Lock()
	defer r.f.mu.Unlock()
	return slices.Contains(r.t.own, r.t.current)
}

// look gives the pages that are open now and notes them, and forgets the
// requests of the page: only those of the step count.
func (r *run) look() ([]*target.Info, error) {
	if r.tab != nil {
		r.tab.mu.Lock()
		clear(r.tab.requests)
		r.tab.mu.Unlock()
	}
	pages, err := r.pages()
	r.known = make(map[target.ID]bool, len(pages))
	for _, p := range pages {
		r.known[p.TargetID] = true
	}
	return pages, err
}

// settled waits until the page is quiet, and follows a tab that a click or a key
// opened: any other can be the owner's. An open dialog is no failure: the answer
// shows it.
func (r *run) settled() error {
	err := r.tab.quiet(r.ctx, &r.t.refs)
	if errors.Is(err, errDialog) {
		return nil
	}
	if r.tab.ctx.Err() != nil && r.ctx.Err() == nil {
		time.Sleep(quietStep) // the browser says a moment later which tab went away
	}
	pages, perr := r.pages()
	if perr != nil {
		return cmp.Or(err, perr)
	}
	for _, p := range slices.Backward(pages) {
		if (r.do == "click" || r.do == "press") && p.OpenerID == r.tab.id && !r.known[p.TargetID] {
			// One that came from a page of the owner stays open at the end.
			if err := r.use(p.TargetID, r.ownTab(), p.URL); err != nil {
				return err
			}
			r.note("The page opened a new tab. You are in it now.")
			if _, err := r.look(); err != nil {
				return err
			}
			return r.settled()
		}
	}
	r.f.mu.Lock()
	defer r.f.mu.Unlock()
	if p := pageOf(pages, r.tab.id); p != nil {
		if r.do == "tab" && r.f.server == nil && p.URL != r.t.address {
			r.tab.page = nil
			return errChanged
		}
		if r.t.address = p.URL; err == nil {
			r.t.shown = r.tab.page.url
		}
		return err
	}
	r.t.own = slices.DeleteFunc(r.t.own, func(id target.ID) bool { return pageOf(pages, id) == nil })
	r.leaveLocked(pages)
	return nil
}

// ownPlace goes to the newest tab that UAM opened for the Thread, or opens one:
// a page of the owner can hold work, so it stays where it is.
func (r *run) ownPlace() error {
	r.moved = false
	r.f.mu.Lock()
	id := r.t.current
	if n := len(r.t.own); !slices.Contains(r.t.own, id) {
		if id = ""; n > 0 {
			id = r.t.own[n-1]
		}
	}
	r.f.mu.Unlock()
	switch {
	case id == "":
		return r.newTab()
	case r.tab == nil || r.tab.id != id || r.tab.ctx.Err() != nil:
		return r.use(id, true, "")
	}
	return nil
}

// offered are the open tabs that the Thread can use: the owner's web pages that
// no other Thread uses, or on the server its own tabs.
func (r *run) offered() ([]*target.Info, error) {
	pages, err := r.pages()
	if r.f.server != nil {
		return pages, err
	}
	r.f.mu.Lock()
	defer r.f.mu.Unlock()
	others := r.f.othersLocked(r.t)
	return slices.DeleteFunc(pages, func(p *target.Info) bool {
		return !webPage(p.URL) || others[p.TargetID] || others[p.OpenerID] || slices.Contains(r.t.own, p.TargetID)
	}), err
}

func (r *run) listTabs() error {
	pages, err := r.offered()
	if err != nil {
		return err
	}
	r.f.mu.Lock()
	current := r.t.current
	r.f.mu.Unlock()
	r.quietly = true
	r.listed = []target.Info{}
	text := "Open tabs of the owner:\n"
	if r.f.server != nil {
		text = "Your open tabs:\n"
	}
	for i, p := range pages {
		here := ""
		if p.TargetID == current {
			here = " (you are here)"
		}
		line := fmt.Sprintf("%d. %s (%s)%s\n", i+1, clip(squash(p.Title), 100), clip(p.URL, 200), here)
		if i == maxTabsShown || len(r.extra)+len(text)+len(line) > maxStepsText {
			text += fmt.Sprintf("… %d more. For one of them, use tab with a part of its title.\n", len(pages)-i)
			break
		}
		text += line
		r.listed = append(r.listed, *p)
	}
	if len(pages) == 0 {
		text += "none\n"
	}
	if len(r.extra)+len(text) > maxStepsText+100 {
		r.full()
		return nil
	}
	r.extra += text
	return nil
}

// listedTab is one of the tabs that listTabs lists: on is its number in the list
// of an earlier answer, or a part of its title or address that no other tab has.
func (r *run) listedTab(on string) (*target.Info, error) {
	pages, err := r.offered()
	if err != nil {
		return nil, err
	}
	r.f.mu.Lock()
	listed := r.t.listed
	r.f.mu.Unlock()
	if number, err := strconv.Atoi(strings.TrimSuffix(on, ".")); err == nil {
		if number < 1 || number > len(listed) {
			return nil, errors.New("the last list that you got has no tab with this number. Use tabs, then a number of its list in the next call")
		}
		was := listed[number-1]
		found := pageOf(pages, was.TargetID)
		if found == nil || found.URL != was.URL {
			return nil, errors.New("this tab was closed, or it shows a different page than in the list. Use tabs again")
		}
		return found, nil
	}
	want := strings.ToLower(squash(on))
	pages = slices.DeleteFunc(pages, func(p *target.Info) bool {
		return !strings.Contains(strings.ToLower(squash(p.Title)+" "+p.URL), want)
	})
	switch len(pages) {
	case 0:
		return nil, errors.New("no open tab has this title or address. The step tabs lists them")
	case 1:
		return pages[0], nil
	}
	return nil, fmt.Errorf("%d open tabs match. Use tabs, then the number", len(pages))
}

// takeTab goes to one of the tabs that listTabs lists.
func (r *run) takeTab(on string) error {
	found, err := r.listedTab(on)
	if err != nil {
		return err
	}
	r.moved = false
	if r.tab == nil || r.tab.id != found.TargetID || r.tab.ctx.Err() != nil {
		if err := r.use(found.TargetID, r.f.server != nil, found.URL); err != nil {
			return err
		}
	}
	r.f.mu.Lock()
	r.t.address = found.URL
	r.f.mu.Unlock()
	if err := r.wake(); err != nil {
		return err
	}
	return r.settled()
}
