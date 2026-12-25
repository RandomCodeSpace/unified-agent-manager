package browser

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/chromedp/cdproto/accessibility"
	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/dom"
	"github.com/chromedp/cdproto/emulation"
	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const (
	attachTimeout = 15 * time.Second
	stepTimeout   = 10 * time.Second
	readTimeout   = 15 * time.Second
	// quietTime is how long a page has to come to rest after an action, and
	// loadTime how long when the action loads a new page.
	quietTime = 2 * time.Second
	loadTime  = 10 * time.Second
	quietStep = 120 * time.Millisecond
	maxFrames = 20
)

var (
	errDialog = errors.New("a dialog of the page is open")
	errNoTab  = errors.New("the tab does not answer. A dialog of the browser can be open in it, or it was closed")
)

// tab is a tab, or a frame of another site in it, which the browser gives a
// connection of its own. Its context only lets go of the tab: chromedp closes a
// tab when its context ends, but for WithDetachOnCancel.
type tab struct {
	id     target.ID
	ctx    context.Context
	cancel context.CancelCauseFunc
	top    *tab // the tab a frame is in; the tab itself for a tab

	// The rest is for the tab as a whole; mu guards it, as the events of the
	// browser arrive on goroutines of chromedp.
	mu     sync.Mutex
	frames map[cdp.FrameID]*tab
	// dialog is the open dialog, in the frame dialogIn; interrupt ends the
	// action that it holds up.
	dialog    *page.EventJavascriptDialogOpening
	dialogIn  *tab
	interrupt context.CancelCauseFunc
	loading   bool
	requests  map[network.RequestID]bool
	refs      map[element]int
	// focus is the frame that has the keyboard.
	focus *tab

	// Only the call that has the Thread's turn uses these.
	page *pageText
	seen map[string]bool // the lines the model has; nil after a new document
	// told are those lines without their refs, on the page of the site toldBy.
	told   map[string]bool
	toldBy string
}

// element is an element of a page, the same as long as its document lives.
type element struct {
	frame cdp.FrameID
	node  cdp.BackendNodeID
}

// attach connects to the tab id. parent is the tab for a frame, else nil.
func attach(ctx, root context.Context, id target.ID, parent *tab) (*tab, error) {
	base, cancel := context.WithCancelCause(root)
	t := &tab{id: id, frames: map[cdp.FrameID]*tab{}, requests: map[network.RequestID]bool{}, refs: map[element]int{}}
	if t.top = parent; parent == nil {
		t.top = t
	}
	c, end := chromedp.NewContext(base, chromedp.WithTargetID(id), chromedp.WithDetachOnCancel(), chromedp.WithRuntimeDisabled(), chromedp.WithListener(t.event))
	t.ctx = c
	t.cancel = func(why error) {
		cancel(why)
		go end() // it waits for the answer of the browser
	}
	// The first use binds the tab to its context, so that one has no limit.
	attached := make(chan error, 1)
	go func() {
		err := errNoTab
		defer func() { attached <- err }()
		// chromedp trusts the answers of the browser; UAM does not.
		defer log.Recover("browser tab")
		if err = chromedp.Do(c); err == nil {
			// A tab in the background would hold back its animations.
			_, _ = chromedp.Call(c, emulation.SetFocusEmulationEnabled, emulation.SetFocusEmulationEnabledParams{Enabled: true})
		}
	}()
	limit := time.NewTimer(attachTimeout)
	defer limit.Stop()
	var err error
	select {
	case err = <-attached:
	case <-limit.C:
		err = errNoTab
	case <-ctx.Done():
		err = context.Cause(ctx)
	}
	if err != nil {
		t.cancel(err)
		return nil, err
	}
	return t, nil
}

// event notes what the page does. It runs in chromedp's loop: it sends nothing.
func (t *tab) event(ev any) {
	top := t.top
	top.mu.Lock()
	defer top.mu.Unlock()
	switch ev := ev.(type) {
	case *page.EventJavascriptDialogOpening:
		top.dialog, top.dialogIn = ev, t
		if top.interrupt != nil {
			top.interrupt(errDialog)
		}
	case *page.EventJavascriptDialogClosed:
		top.dialog, top.dialogIn = nil, nil
	case *page.EventFrameStartedLoading:
		top.loading = top.loading || string(ev.FrameID) == string(top.id)
	case *page.EventFrameStoppedLoading:
		top.loading = top.loading && string(ev.FrameID) != string(top.id)
	case *page.EventFrameNavigated:
		if string(ev.Frame.ID) == string(top.id) {
			clear(top.refs)
			clear(top.requests)
			for id, f := range top.frames {
				f.cancel(errNoTab)
				delete(top.frames, id)
			}
			top.focus, top.seen = nil, nil
			return
		}
		for e := range top.refs {
			if e.frame == ev.Frame.ID {
				delete(top.refs, e)
			}
		}
	case *network.EventRequestWillBeSent:
		// What stays open says nothing about the page being ready. A document has
		// events of its own, and that of a frame ends in another connection.
		if !slices.Contains([]network.ResourceType{network.ResourceTypeDocument, network.ResourceTypeEventSource, network.ResourceTypeWebSocket, network.ResourceTypePing, network.ResourceTypeMedia}, ev.Type) {
			top.requests[ev.RequestID] = true
		}
	case *network.EventLoadingFinished:
		delete(top.requests, ev.RequestID)
	case *network.EventLoadingFailed:
		delete(top.requests, ev.RequestID)
	}
}

// openDialog is the dialog that holds up the page, or nil.
func (t *tab) openDialog() *page.EventJavascriptDialogOpening {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.dialog
}

// do runs act in the tab or the frame in, for at most limit. A dialog that
// opens ends it with errDialog: until its answer the page answers nothing.
func (t *tab) do(ctx context.Context, in *tab, limit time.Duration, act func(context.Context) error) error {
	c, cancel := context.WithCancelCause(in.ctx)
	defer cancel(nil)
	stop := context.AfterFunc(ctx, func() { cancel(context.Cause(ctx)) })
	defer stop()
	c, end := context.WithTimeout(c, limit)
	defer end()
	t.mu.Lock()
	if t.dialog != nil {
		t.mu.Unlock()
		return errDialog
	}
	t.interrupt = cancel
	t.mu.Unlock()
	err := act(c)
	t.mu.Lock()
	t.interrupt = nil
	open := t.dialog != nil
	t.mu.Unlock()
	switch cause := context.Cause(c); {
	case open:
		return errDialog
	case err == nil:
		return nil
	case errors.Is(err, chromedp.ErrTargetDetached):
		return errNoTab
	case cause != nil && !errors.Is(cause, context.DeadlineExceeded):
		return cause
	case errors.Is(err, context.DeadlineExceeded):
		return fmt.Errorf("the page did not answer within %d seconds", int(limit.Seconds()))
	}
	return err
}

// answer accepts or dismisses the open dialog.
func (t *tab) answer(ctx context.Context, accept bool, text string) error {
	t.mu.Lock()
	in, open := t.dialogIn, t.dialog != nil
	t.dialog, t.dialogIn = nil, nil
	t.mu.Unlock()
	if !open {
		return errors.New("no dialog is open")
	}
	return t.do(ctx, in, stepTimeout, func(c context.Context) error {
		_, err := chromedp.Call(c, page.HandleJavaScriptDialog, page.HandleJavaScriptDialogParams{Accept: accept, PromptText: text})
		return err
	})
}

// node is e as chromedp's actions take it.
func (t *tab) node(c context.Context, e item) (*chromedp.Node, error) {
	push := func() (cdp.NodeID, error) {
		r, err := chromedp.Call(c, dom.PushNodesByBackendIDsToFrontend, dom.PushNodesByBackendIDsToFrontendParams{BackendNodeIDs: []cdp.BackendNodeID{e.el.node}})
		if err != nil || len(r.NodeIDs) == 0 {
			return 0, err
		}
		return r.NodeIDs[0], nil
	}
	id, err := push()
	if err != nil && c.Err() == nil {
		// A new document has to be asked for once.
		if _, err = chromedp.Call(c, dom.GetDocument, dom.GetDocumentParams{}); err == nil {
			id, err = push()
		}
	}
	if err != nil {
		return nil, err
	}
	if id == 0 {
		return nil, errors.New("this control is not on the page any more")
	}
	return &chromedp.Node{Node: &cdp.Node{NodeID: id}}, nil
}

// read reads the page. refs gives the next number of a control.
func (t *tab) read(ctx context.Context, refs *int) (*pageText, error) {
	r := &reader{tab: t, ctx: ctx, refs: refs}
	if err := r.frame(t, "", 0); err != nil {
		return nil, err
	}
	return r.finish(), nil
}

// tree is the accessibility tree of the frame id in the connection in; "" is
// its own document.
func (t *tab) tree(ctx context.Context, in *tab, id cdp.FrameID) (nodes []*accessibility.Node, err error) {
	err = t.do(ctx, in, readTimeout, func(c context.Context) error {
		r, err := chromedp.Call(c, accessibility.GetFullAXTree, accessibility.GetFullAXTreeParams{FrameID: id})
		nodes = r.Nodes
		return err
	})
	return nodes, err
}

// frameOf gives the frame that the element iframe shows and its tree. A frame
// of another site has a connection of its own.
func (t *tab) frameOf(ctx context.Context, in *tab, iframe cdp.BackendNodeID) (*tab, []*accessibility.Node, error) {
	var id cdp.FrameID
	if err := t.do(ctx, in, stepTimeout, func(c context.Context) error {
		r, err := chromedp.Call(c, dom.DescribeNode, dom.DescribeNodeParams{BackendNodeID: iframe})
		if err == nil && r.Node != nil {
			id = r.Node.FrameID
		}
		return err
	}); err != nil {
		return nil, nil, err
	}
	if id == "" {
		return nil, nil, errors.New("no frame")
	}
	t.mu.Lock()
	f := t.frames[id]
	t.mu.Unlock()
	if f != nil {
		if nodes, err := t.tree(ctx, f, ""); err == nil {
			return f, nodes, nil
		}
		t.mu.Lock()
		delete(t.frames, id)
		t.mu.Unlock()
		f.cancel(errNoTab)
	}
	if nodes, err := t.tree(ctx, in, id); err == nil && len(nodes) > 0 {
		return in, nodes, nil
	}
	f, err := attach(ctx, t.ctx, target.ID(id), t)
	if err != nil {
		return nil, nil, err
	}
	t.mu.Lock()
	t.frames[id] = f
	t.mu.Unlock()
	nodes, err := t.tree(ctx, f, "")
	return f, nodes, err
}

// quiet waits until the page has loaded and its text does not change any more,
// and keeps that text.
func (t *tab) quiet(ctx context.Context, refs *int) error {
	started := time.Now()
	var last *pageText
	for {
		select {
		case <-ctx.Done():
			return context.Cause(ctx)
		case <-t.ctx.Done():
			return context.Cause(t.ctx)
		case <-time.After(quietStep):
		}
		t.mu.Lock()
		dialog, loading, busy := t.dialog != nil, t.loading, len(t.requests) > 0
		t.mu.Unlock()
		spent := time.Since(started)
		switch {
		case dialog:
			return errDialog
		case loading && spent < loadTime, busy && spent < quietTime:
			continue
		}
		p, err := t.read(ctx, refs)
		switch {
		case errors.Is(err, errDialog), errors.Is(err, errNoTab), ctx.Err() != nil, t.ctx.Err() != nil:
			return err
		case err != nil && spent < loadTime:
			continue // the document changes under the read
		case err != nil:
			return err
		}
		t.page = p
		if spent >= quietTime || last != nil && p.url == last.url && slices.Equal(p.lines, last.lines) {
			return nil
		}
		last = p
	}
}

// pageAddress is the address a step opens. Only web pages open: a file or a page
// of the browser itself is none of the agent's business.
func pageAddress(text string) (string, error) {
	text = strings.TrimSpace(text)
	if !strings.Contains(text, "://") {
		text = "https://" + text
	}
	if !webPage(text) {
		return "", errors.New("open takes an address that starts with http:// or https://")
	}
	return text, nil
}

func webPage(address string) bool {
	return strings.HasPrefix(address, "http://") || strings.HasPrefix(address, "https://")
}
