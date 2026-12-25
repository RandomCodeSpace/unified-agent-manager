package browser

// The steps that tidy up the owner's tabs. The protocol of the browser cannot
// move a tab or make a group: only an extension can.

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
)

// maxWindow is how many tabs one step opens.
const maxWindow = 30

// closeTab closes a tab of the owner as its own button does: a page with text
// that was not saved can object, and then the tab stays.
func (r *run) closeTab(on string) error {
	found, err := r.listedTab(on)
	if err != nil {
		return err
	}
	name := clip(squash(cmp.Or(found.Title, found.URL)), 100)
	t, err := attach(r.ctx, r.l.root, found.TargetID, nil)
	if err != nil {
		return cmp.Or(r.ended(), err)
	}
	defer t.cancel(errNoTab)
	err = t.do(r.ctx, t, stepTimeout, func(c context.Context) error {
		_, err := chromedp.Call(c, page.Close, cdp.Empty{})
		return err
	})
	if err != nil && !errors.Is(err, errDialog) && !errors.Is(err, errNoTab) {
		return err
	}
	for until := time.Now().Add(quietTime); ; {
		if d := t.openDialog(); d != nil {
			if d.Type == page.DialogTypeBeforeunload {
				_ = t.answer(r.ctx, false, "")
			}
			return fmt.Errorf("the tab %q stays open: its page asks the owner something first, for example because a text was not saved. Tell the owner", name)
		}
		pages, err := r.pages()
		switch {
		case err != nil:
			return err
		case pageOf(pages, found.TargetID) == nil:
			r.forget(found.TargetID)
			r.quietly = true
			r.f.count("browser_tidied")
			r.extra += fmt.Sprintf("Closed: %s\n", name)
			return nil
		case time.Now().After(until):
			return fmt.Errorf("the tab %q did not close", name)
		}
		select {
		case <-r.ctx.Done():
			return context.Cause(r.ctx)
		case <-time.After(quietStep / 2):
		}
	}
}

// forget takes the Thread out of the tab id, if it was in it. It closed the tab
// itself, so no answer has to tell it.
func (r *run) forget(id target.ID) {
	r.f.mu.Lock()
	defer r.f.mu.Unlock()
	if r.t.current == id {
		r.t.end(errNoTab)
		r.tab, r.t.current, r.t.address, r.t.title = nil, "", "", ""
	}
}

// showTab brings a tab of the owner to the front of its window.
func (r *run) showTab(on string) error {
	found, err := r.listedTab(on)
	if err != nil {
		return err
	}
	ctx, cancel := r.browser()
	defer cancel()
	if _, err := chromedp.CallBrowser(ctx, target.ActivateTarget, target.ActivateTargetParams{TargetID: found.TargetID}); err != nil {
		return cmp.Or(r.ended(), err)
	}
	r.quietly = true
	r.f.count("browser_tidied")
	r.extra += fmt.Sprintf("In front now: %s\n", clip(squash(cmp.Or(found.Title, found.URL)), 100))
	return nil
}

// openWindow opens the addresses, one on each line, in a new window. Its tabs are
// the owner's: they stay when the Thread is put away.
func (r *run) openWindow(text string) error {
	addresses, err := windowAddresses(text)
	if err != nil {
		return err
	}
	for i, address := range addresses {
		in := target.CreateTargetParams{URL: address}
		if i == 0 {
			in.NewWindow = new(true)
		} else {
			in.Background = new(true)
		}
		ctx, cancel := r.browser()
		_, err := chromedp.CallBrowser(ctx, target.CreateTarget, in)
		cancel()
		if err != nil {
			return cmp.Or(r.ended(), fmt.Errorf("%d of %d pages are open: %w", i, len(addresses), err))
		}
	}
	r.quietly = true
	r.f.count("browser_tidied")
	r.extra += fmt.Sprintf("Open in a new window: %d pages\n", len(addresses))
	return nil
}

func windowAddresses(text string) ([]string, error) {
	lines := slices.DeleteFunc(strings.Split(text, "\n"), func(l string) bool { return strings.TrimSpace(l) == "" })
	if len(lines) > maxWindow {
		return nil, fmt.Errorf("one window takes at most %d pages", maxWindow)
	}
	for i := range lines {
		var err error
		if lines[i], err = pageAddress(lines[i]); err != nil {
			return nil, err
		}
	}
	return lines, nil
}
