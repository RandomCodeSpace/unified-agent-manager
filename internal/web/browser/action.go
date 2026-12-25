package browser

// What a step does to a control of the page, and the checks before it.

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"math"
	"strings"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/dom"
	"github.com/chromedp/cdproto/input"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/chromedp"
	"github.com/chromedp/chromedp/kb"
)

// act does a step on a control, or presses a key or scrolls without one.
func (r *run) act(s step) error {
	if s.Do == "press" { // before anything gets the focus
		if _, _, err := parseKey(s.Text); err != nil {
			return err
		}
	}
	t := r.tab
	t.mu.Lock()
	in := cmp.Or(t.focus, t)
	t.mu.Unlock()
	var err error
	if s.On == "" {
		err = t.do(r.ctx, in, stepTimeout, func(c context.Context) error {
			if s.Do == "press" {
				return press(c, s.Text)
			}
			return scroll(c, s.Text)
		})
	} else {
		x, ferr := r.find(s)
		if ferr != nil {
			return ferr
		}
		if in = x.in; s.Do == "click" {
			err = r.click(s, x)
		} else {
			err = t.do(r.ctx, in, stepTimeout, func(c context.Context) error {
				n, err := t.node(c, x.el.node)
				if err != nil {
					return err
				}
				switch s.Do {
				case "fill":
					return fill(c, n, s.Text)
				case "press":
					if err := focus(c, n); err != nil {
						return err
					}
					return press(c, s.Text)
				case "select":
					return choose(c, n, s.Text)
				}
				return show(c, n)
			})
		}
	}
	// A click can close the tab, as the last one of a sign-in window does.
	if err != nil && !errors.Is(err, errDialog) && !errors.Is(err, errNoTab) {
		return err
	}
	if s.Do != "scroll" {
		t.mu.Lock()
		t.focus = in
		t.mu.Unlock()
	}
	return r.settled()
}

// spot is a point in the document of a frame, and what the page has there.
type spot struct {
	X, Y float64
	// OK is set when the point belongs to the element that was asked for.
	OK bool
	// By names what is there instead; Box is false for an element without a size.
	By  string
	Box bool
	// Moved is set when the page had to scroll for it.
	Moved bool
}

// spotOf gives the middle of an element, or the point x, y of the frame that the
// element shows, in the document of the element, and what is there. It
// brings an element into view. The text of a page can lie under a control
// that is not around it; then the point belongs to that control. It waits
// until the page has drawn itself twice, or cannot: right after scrolling, a
// click still goes to what was drawn at that place before.
const spotOf = `async function(frame, x, y) {
	const el = this.nodeType === Node.ELEMENT_NODE ? this : this.parentElement;
	const was = el.getBoundingClientRect();
	if (!frame && this === el) el.scrollIntoViewIfNeeded();
	const is = el.getBoundingClientRect(), moved = was.top !== is.top || was.left !== is.left;
	await new Promise((done) => { setTimeout(done, 1000); requestAnimationFrame(() => requestAnimationFrame(done)); });
	if (frame) {
		const b = el.getBoundingClientRect(), s = getComputedStyle(el);
		x += b.left + el.clientLeft + parseFloat(s.paddingLeft);
		y += b.top + el.clientTop + parseFloat(s.paddingTop);
	} else {
		const all = document.createRange();
		all.selectNodeContents(this);
		const b = [...(this === el ? el : all).getClientRects()].find((b) => b.width > 0 && b.height > 0);
		if (!b) return {X: 0, Y: 0, OK: false, By: '', Box: false, Moved: false};
		x = (Math.max(b.left, 0) + Math.min(b.right, innerWidth)) / 2;
		y = (Math.max(b.top, 0) + Math.min(b.bottom, innerHeight)) / 2;
	}
	const hit = el.getRootNode().elementFromPoint(x, y);
	const over = this !== el && hit && hit.closest('a, button, input, select, textarea, summary, [role], [tabindex]');
	const label = [...(el.labels || [])].some((l) => l.contains(hit) && !hit.closest('a, button'));
	const by = hit && (hit.getAttribute('aria-label') || hit.innerText || hit.title || hit.id || hit.localName);
	return {X: x, Y: y, OK: !!hit && (el.contains(hit) || label) && (!over || over.contains(this)), By: String(by || ''), Box: true, Moved: moved};
}`

// click clicks the middle of x, if x is what the page has there, in its own
// frame and in all frames around it. s is the step that named x.
func (r *run) click(s step, x item) error {
	t := r.tab
	var at spot
	look := func(in *tab, el cdp.BackendNodeID, frame bool) error {
		return t.do(r.ctx, in, stepTimeout, func(c context.Context) error {
			n, err := t.node(c, el)
			if err != nil {
				return err
			}
			if frame {
				m, err := chromedp.Call(c, dom.GetBoxModel, dom.GetBoxModelParams{NodeID: n.NodeID})
				if err != nil {
					return err
				}
				if !straight(m.Model) {
					return errors.New("the page scales or turns the frame that this is in, so the place for the click is not sure. Nothing was clicked")
				}
			} else if x.kind == plain {
				_ = show(c, n) // the text itself: the box around it can be long
			}
			at, err = pageValue[spot](c, n, spotOf, frame, at.X, at.Y)
			if err == nil && !at.Box && !frame {
				// Some pages draw their own box and keep the real one without a size.
				return inPage(c, n, `function() { (this.click ? this : this.parentElement).click(); }`)
			}
			if err == nil && !at.OK {
				return fmt.Errorf("%s is covered by %q, so nothing was clicked", x.label(), cmp.Or(clip(squash(at.By), 80), "the edge of the page"))
			}
			return err
		})
	}
	if err := look(x.in, x.el.node, false); err != nil || !at.Box {
		return err
	}
	if at.Moved || x.at != nil || x.kind == plain { // for the last two nobody knows
		// The page can make something else of a control when it scrolls.
		if _, err := r.read(r.ctx); err != nil {
			return err
		}
		if now, err := r.pick(s); err != nil {
			return err
		} else if now.el != x.el {
			return errors.New("the page changed when it scrolled, so nothing was clicked")
		}
		if err := look(x.in, x.el.node, false); err != nil {
			return err
		}
	}
	point := at // in the connection x.in
	for p := x.at; p != nil; p = p.up {
		if err := look(p.in, p.iframe, true); err != nil {
			return err
		}
		if p.in == x.in {
			point = at
		}
	}
	return t.do(r.ctx, x.in, stepTimeout, func(c context.Context) error {
		return chromedp.Do(c, chromedp.MouseClickXY(point.X, point.Y))
	})
}

// straight reports whether the page draws m at its own size and does not turn it:
// only then is a point in a frame at the same distance from its corner outside.
func straight(m *dom.BoxModel) bool {
	if m == nil || len(m.Border) != 8 {
		return false
	}
	w, h := float64(m.Width), float64(m.Height)
	for i, want := range []float64{0, 0, w, 0, w, h, 0, h} {
		if math.Abs(m.Border[i]-m.Border[i%2]-want) > 1 {
			return false
		}
	}
	return true
}

// send does something in the page. A call that ended does nothing more: the
// library can still send a command then.
func send(c context.Context, act chromedp.Action[chromedp.Void]) error {
	if c.Err() != nil {
		return c.Err()
	}
	return chromedp.Do(c, act)
}

// inPage calls the function fn on n. fn is always one of this file.
func inPage(c context.Context, n *chromedp.Node, fn string, args ...any) error {
	_, err := pageValue[chromedp.Void](c, n, fn, args...)
	return err
}

func pageValue[T any](c context.Context, n *chromedp.Node, fn string, args ...any) (T, error) {
	var none T
	r, err := chromedp.Call(c, dom.ResolveNode, dom.ResolveNodeParams{NodeID: n.NodeID})
	if err != nil {
		return none, err
	}
	defer func() {
		_, _ = chromedp.Call(c, runtime.ReleaseObject, runtime.ReleaseObjectParams{ObjectID: r.Object.ObjectID})
	}()
	if c.Err() != nil {
		return none, c.Err()
	}
	return chromedp.Run(c, chromedp.CallFunctionOn[T](fn, func(p *runtime.CallFunctionOnParams) {
		p.ObjectID, p.AwaitPromise = r.Object.ObjectID, new(true)
	}, args...))
}

// focus gives n the keyboard.
func focus(c context.Context, n *chromedp.Node) error {
	if c.Err() != nil {
		return c.Err()
	}
	if _, err := chromedp.Call(c, dom.Focus, dom.FocusParams{NodeID: n.NodeID}); err != nil {
		return err
	}
	return focused(c, n)
}

// focused checks that n has the keyboard: a page can give it to another field.
func focused(c context.Context, n *chromedp.Node) error {
	ok, err := pageValue[bool](c, n, `function() {
		const a = this.getRootNode().activeElement;
		return document.hasFocus() && !!a && this.contains(a);
	}`)
	if err == nil && !ok {
		return errors.New("the page moved the focus to a different place, so nothing was typed")
	}
	return err
}

// fill replaces the text of a field or an editor. The text goes in as one
// insertion, as from an input method: a key press for each character would take
// three messages through the forwarding, and Enter would send a chat message.
func fill(c context.Context, n *chromedp.Node, text string) error {
	if err := focus(c, n); err != nil {
		return err
	}
	all := func(p *input.DispatchKeyEventParams) { p.Commands = []string{"selectAll"} }
	if err := send(c, chromedp.KeyEvent("a", chromedp.KeyModifiers(chromedp.ModifierCtrl), all)); err != nil {
		return err
	}
	if err := focused(c, n); err != nil {
		return err
	}
	if text == "" {
		return send(c, chromedp.KeyEvent(kb.Backspace))
	}
	if c.Err() != nil {
		return c.Err()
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

func press(c context.Context, text string) error {
	key, mods, err := parseKey(text)
	if err != nil {
		return err
	}
	return send(c, chromedp.KeyEvent(key, chromedp.KeyModifiers(mods...)))
}

// choose picks the choice of a select element that has the name text.
func choose(c context.Context, n *chromedp.Node, text string) error {
	got, err := pageValue[string](c, n, `function(want) {
		if (!(this instanceof HTMLSelectElement)) return 'list';
		const same = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase() === want;
		const all = [...this.options].filter((o) => !o.disabled);
		let fit = all.filter((o) => same(o.label) || same(o.text));
		if (!fit.length) fit = all.filter((o) => same(o.value));
		if (fit.length !== 1) return fit.length ? 'many' : 'none';
		const o = fit[0];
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
	case got == "many":
		return errors.New("the list has more than one choice with this name, so none was picked")
	}
	return nil
}

// show brings n into view.
func show(c context.Context, n *chromedp.Node) error {
	_, err := chromedp.Call(c, dom.ScrollIntoViewIfNeeded, dom.ScrollIntoViewIfNeededParams{NodeID: n.NodeID})
	return err
}

// scroll turns the wheel over the middle of the page.
func scroll(c context.Context, text string) error {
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
	return send(c, chromedp.MouseEvent(chromedp.MouseWheel, wide/2, high/2, func(p *input.DispatchMouseEventParams) {
		// The browser wants both numbers, and the library leaves out a zero.
		p.DeltaX, p.DeltaY = 0.001, by
	}))
}
