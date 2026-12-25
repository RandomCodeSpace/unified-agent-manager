package browser

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/chromedp/cdproto/accessibility"
	"github.com/chromedp/cdproto/cdp"
)

// The text of a page is made from the accessibility tree of the browser, what a
// screen reader gets: short lines in the order of the page, a control as
// [e12 button Send], a heading as "# Inbox", a row of a table as one line, a
// part of the page as [e3 main], and a frame in its place.

const (
	// maxAnswer bounds the text of one answer. It stays below the size at which
	// the provider puts a tool's output in a file (toolOutputCap).
	maxAnswer = 7 << 10
	maxName   = 160
	maxValue  = 400
	// maxChoices is how many choices of a list the text names.
	maxChoices = 12
)

// item is something on the page that a step can name: a control, a heading, a
// part of the page, or a plain piece of text, which has no ref.
type item struct {
	ref        int
	kind       itemKind
	role, name string
	el         element
	in         *tab // the connection of its frame
	// The lines from line to end, which is not in it, belong to it.
	line, end int
	level     int // of a heading
}

type itemKind int

const (
	control itemKind = iota
	part
	heading
	plain
)

type pageText struct {
	title, url string
	lines      []string
	items      []item
}

var (
	controls = []string{"button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "option", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "switch", "slider", "spinbutton", "treeitem", "DisclosureTriangle", "Date", "DateTime", "InputTime", "ColorWell", "PopUpButton", "togglebutton"}
	parts    = []string{"main", "navigation", "banner", "contentinfo", "complementary", "search", "region", "dialog", "alertdialog", "article", "form"}
	// fields take text.
	fields = []string{"textbox", "searchbox", "combobox", "spinbutton", "Date", "DateTime", "InputTime", "slider"}
	// flows are controls that stand in the text; all others get a line.
	flows = []string{"link"}
)

type reader struct {
	tab  *tab
	ctx  context.Context
	refs *int

	page   pageText
	line   strings.Builder
	inline int // above 0 in a row, a paragraph or a heading: all goes on one line
	frames int
}

// treeWalk reads one document.
type treeWalk struct {
	*reader
	in    *tab
	frame cdp.FrameID
	nodes map[accessibility.NodeID]*accessibility.Node
	names map[string]bool // of the controls, to leave out their labels
}

// frame reads the document of the connection in.
func (r *reader) frame(in *tab, id cdp.FrameID, depth int) error {
	nodes, err := r.tab.tree(r.ctx, in, id)
	if err != nil {
		return err
	}
	if len(nodes) == 0 {
		return errors.New("the page is empty")
	}
	r.page.title = squash(valueText(nodes[0].Name))
	r.page.url = property(nodes[0], "url")
	r.document(in, cdp.FrameID(in.id), nodes, depth)
	return nil
}

func (r *reader) document(in *tab, frame cdp.FrameID, nodes []*accessibility.Node, depth int) {
	w := &treeWalk{reader: r, in: in, frame: frame, nodes: make(map[accessibility.NodeID]*accessibility.Node, len(nodes)), names: map[string]bool{}}
	for _, n := range nodes {
		w.nodes[n.NodeID] = n
		if slices.Contains(controls, valueText(n.Role)) {
			w.names[squash(valueText(n.Name))] = true
		}
	}
	w.walk(nodes[0], "", depth)
	r.flush()
}

// children visits the elements below n.
func (w *treeWalk) children(n *accessibility.Node, inName string, depth int) {
	for _, id := range n.ChildIDs {
		if c := w.nodes[id]; c != nil {
			w.walk(c, inName, depth)
		}
	}
}

// walk writes n. inName is the name of the control around it, which its text
// repeats.
func (w *treeWalk) walk(n *accessibility.Node, inName string, depth int) {
	if n.Ignored {
		w.children(n, inName, depth)
		return
	}
	role, name := valueText(n.Role), squash(valueText(n.Name))
	if role != "RootWebArea" && editor(n) && !slices.Contains(controls, role) {
		role = "textbox"
	}
	switch {
	case role == "StaticText":
		w.text(n, inName)
	case role == "InlineTextBox", role == "ListMarker":
	case role == "LineBreak":
		w.brk()
	case role == "Iframe":
		w.iframe(n, name, depth)
	case role == "heading":
		w.heading(n, name, inName, depth)
	case role == "row" && w.inline == 0:
		w.row(n, depth)
	case role == "paragraph":
		w.block(func() { w.children(n, inName, depth) }, true)
	case role == "LabelText" && w.names[squash(w.plainText(n))]:
		w.children(n, squash(w.plainText(n)), depth)
	case role == "image" && name != "" && !strings.Contains(inName, name):
		w.write(" (image " + clip(name, 80) + ") ")
	case slices.Contains(controls, role):
		w.control(n, role, name, inName, depth)
	case slices.Contains(parts, role) && w.inline == 0 && (role != "form" && role != "region" || name != ""):
		w.part(n, role, name, inName, depth)
	default:
		w.block(func() { w.children(n, inName, depth) }, false)
	}
}

// text writes a piece of text as it is: its spaces join it to its neighbours.
func (w *treeWalk) text(n *accessibility.Node, inName string) {
	text := valueText(n.Name)
	name := squash(text)
	if name == "" {
		w.write(" ")
		return
	}
	if inName != "" && strings.Contains(inName, name) {
		return
	}
	w.page.items = append(w.page.items, item{kind: plain, role: "text", name: name, el: w.element(n), in: w.in, line: len(w.page.lines), end: len(w.page.lines) + 1})
	w.write(text)
}

// block writes what is in a box of its own. joined keeps all of it on one line.
func (w *treeWalk) block(inside func(), joined bool) {
	w.brk()
	if joined {
		w.inline++
	}
	inside()
	if joined {
		w.inline--
	}
	w.brk()
}

func (w *treeWalk) row(n *accessibility.Node, depth int) {
	w.flush()
	w.inline++
	first := true
	var cells func(n *accessibility.Node)
	cells = func(n *accessibility.Node) {
		for _, id := range n.ChildIDs {
			c := w.nodes[id]
			switch {
			case c == nil:
			case c.Ignored:
				cells(c)
			default:
				if !first && strings.TrimSpace(w.line.String()) != "" {
					w.write(" | ")
				}
				first = false
				w.walk(c, "", depth)
			}
		}
	}
	cells(n)
	w.inline--
	w.flush()
}

func (w *treeWalk) heading(n *accessibility.Node, name, inName string, depth int) {
	level := 2
	_, _ = fmt.Sscan(property(n, "level"), &level)
	if w.inline > 0 || name == "" {
		w.children(n, inName, depth)
		return
	}
	w.flush()
	w.page.items = append(w.page.items, item{kind: heading, role: "heading", name: name, el: w.element(n), in: w.in, line: len(w.page.lines), level: level})
	w.write(strings.Repeat("#", max(1, min(level, 6))) + " ")
	w.inline++
	w.children(n, "", depth)
	w.inline--
	w.flush()
}

func (w *treeWalk) part(n *accessibility.Node, role, name, inName string, depth int) {
	w.flush()
	i := w.item(n, part, role, name)
	w.write(label(w.page.items[i].ref, role, name, ""))
	w.flush()
	w.children(n, inName, depth)
	w.flush()
	w.page.items[i].end = len(w.page.lines)
}

func (w *treeWalk) iframe(n *accessibility.Node, name string, depth int) {
	if w.frames >= maxFrames || depth >= 4 || n.BackendDOMNodeID == 0 {
		return
	}
	w.frames++
	in, nodes, err := w.tab.frameOf(w.ctx, w.in, n.BackendDOMNodeID)
	if err != nil || len(nodes) < 2 {
		return // often an advertisement or a frame that is not shown
	}
	w.flush()
	i, before := w.item(n, part, "frame", name), len(w.page.lines)
	inline := w.inline
	w.inline = 0
	w.write(label(w.page.items[i].ref, "frame", name, ""))
	w.flush()
	frame := cdp.FrameID(in.id)
	if in == w.in {
		frame = nodes[0].FrameID
	}
	w.document(in, frame, nodes, depth+1)
	w.inline = inline
	if len(w.page.lines) == before+1 { // nothing in it
		w.page.lines, w.page.items = w.page.lines[:before], w.page.items[:i]
		return
	}
	w.page.items[i].end = len(w.page.lines)
}

func (w *treeWalk) control(n *accessibility.Node, role, name, inName string, depth int) {
	// Around a control with the same name, only the inner one counts: it is
	// smaller, so a click on it goes to the right place.
	if name != "" && w.repeats(n, name) {
		w.children(n, inName, depth)
		return
	}
	flow := slices.Contains(flows, role)
	if !flow {
		w.brk()
	}
	i := w.item(n, control, role, name)
	state := states(n)
	choices := role == "combobox" && w.menu(n) != nil
	if v := squash(valueText(n.Value)); v != "" && v != name && role != "link" {
		state = " = " + clip(v, maxValue) + state
	}
	if choices {
		state += w.choices(w.menu(n))
	}
	w.write(label(w.page.items[i].ref, role, name, state))
	if flow {
		w.write(" ")
	}
	if !choices && !slices.Contains(fields, role) {
		w.inline++
		w.children(n, strings.TrimSpace(name+" "+inName), depth)
		w.inline--
	}
	if !flow {
		w.brk()
	}
}

// repeats reports whether a control below n has the same name.
func (w *treeWalk) repeats(n *accessibility.Node, name string) bool {
	for _, id := range n.ChildIDs {
		if c := w.nodes[id]; c != nil {
			if !c.Ignored && slices.Contains(controls, valueText(c.Role)) && squash(valueText(c.Name)) == name || w.repeats(c, name) {
				return true
			}
		}
	}
	return false
}

// menu is the list of choices of a select element.
func (w *treeWalk) menu(n *accessibility.Node) *accessibility.Node {
	for _, id := range n.ChildIDs {
		if c := w.nodes[id]; c != nil && valueText(c.Role) == "MenuListPopup" {
			return c
		}
	}
	return nil
}

func (w *treeWalk) choices(menu *accessibility.Node) string {
	var names []string
	var find func(n *accessibility.Node)
	find = func(n *accessibility.Node) {
		if valueText(n.Role) == "option" {
			names = append(names, clip(squash(valueText(n.Name)), 40))
		}
		for _, id := range n.ChildIDs {
			if c := w.nodes[id]; c != nil {
				find(c)
			}
		}
	}
	find(menu)
	more := ""
	if n := len(names) - maxChoices; n > 0 {
		names, more = names[:maxChoices], fmt.Sprintf(", %d more", n)
	}
	return " (choices: " + strings.Join(names, ", ") + more + ")"
}

// plainText is the text below n, without that of a control.
func (w *treeWalk) plainText(n *accessibility.Node) string {
	switch role := valueText(n.Role); {
	case role == "StaticText":
		return valueText(n.Name)
	case slices.Contains(controls, role):
		return ""
	}
	var b strings.Builder
	for _, id := range n.ChildIDs {
		if c := w.nodes[id]; c != nil {
			b.WriteString(w.plainText(c))
		}
	}
	return b.String()
}

func (w *treeWalk) element(n *accessibility.Node) element {
	return element{w.frame, n.BackendDOMNodeID}
}

// item lists n with its ref, which stays the same as long as the document lives.
func (w *treeWalk) item(n *accessibility.Node, kind itemKind, role, name string) int {
	el := w.element(n)
	w.tab.mu.Lock()
	ref := w.tab.refs[el]
	if ref == 0 {
		*w.refs++
		ref = *w.refs
		w.tab.refs[el] = ref
	}
	w.tab.mu.Unlock()
	w.page.items = append(w.page.items, item{ref: ref, kind: kind, role: role, name: name, el: el, in: w.in, line: len(w.page.lines), end: len(w.page.lines) + 1})
	return len(w.page.items) - 1
}

func (r *reader) write(text string) { r.line.WriteString(text) }

// brk ends the line, or on a joined line only the word.
func (r *reader) brk() {
	if r.inline > 0 {
		r.write(" ")
		return
	}
	r.flush()
}

func (r *reader) flush() {
	if text := squash(r.line.String()); text != "" && strings.Trim(text, "#| ") != "" {
		r.page.lines = append(r.page.lines, text)
	}
	r.line.Reset()
}

// finish gives the page. A heading has the lines up to the next one of its
// level, or up to the end of its part.
func (r *reader) finish() *pageText {
	p := &r.page
	for i := range p.items {
		h := &p.items[i]
		if h.kind != heading {
			continue
		}
		h.end = len(p.lines)
		for _, x := range p.items[:i] {
			if x.kind == part && x.end > h.line {
				h.end = min(h.end, x.end)
			}
		}
		for _, x := range p.items[i+1:] {
			if x.kind == heading && x.level <= h.level {
				h.end = min(h.end, x.line)
				break
			}
		}
	}
	return p
}

// editor reports a box that takes rich text and says nothing about its role.
func editor(n *accessibility.Node) bool {
	return property(n, "editable") == "richtext" && property(n, "focusable") == "true"
}

func label(ref int, role, name, state string) string {
	text := fmt.Sprintf("[e%d %s", ref, role)
	if name != "" {
		text += " " + clip(name, maxName)
	}
	return text + state + "]"
}

func states(n *accessibility.Node) string {
	var on []string
	for _, p := range n.Properties {
		v := valueText(p.Value)
		switch name := string(p.Name); {
		case v == "" || v == "false":
		case name == "checked" && v == "mixed":
			on = append(on, "partly checked")
		case name == "checked", name == "selected", name == "disabled", name == "expanded", name == "pressed", name == "invalid":
			on = append(on, name)
		}
	}
	if len(on) == 0 {
		return ""
	}
	return " (" + strings.Join(on, ", ") + ")"
}

func property(n *accessibility.Node, name string) string {
	for _, p := range n.Properties {
		if string(p.Name) == name {
			return valueText(p.Value)
		}
	}
	return ""
}

// valueText is a value of the tree as text: a string, a number or a yes or no.
func valueText(v *accessibility.Value) string {
	if v == nil || len(v.Value) == 0 {
		return ""
	}
	var s string
	if json.Unmarshal(v.Value, &s) == nil {
		return s
	}
	return string(v.Value)
}

func squash(s string) string { return strings.Join(strings.Fields(s), " ") }

func clip(s string, limit int) string {
	if r := []rune(s); len(r) > limit {
		return string(r[:limit]) + "…"
	}
	return s
}

// find gives the item that on names: its ref, its name, or its role and name.
// Among fits, those that the step can use, it must be the only one.
func (p *pageText) find(on string, fits func(item) bool) (item, error) {
	var ref int
	if n, err := fmt.Sscanf(strings.Trim(on, "[]"), "e%d", &ref); n == 1 && err == nil && strings.Trim(on, "[]") == fmt.Sprintf("e%d", ref) {
		for _, x := range p.items {
			if x.ref == ref {
				return x, nil
			}
		}
		return item{}, fmt.Errorf("%s is not on the page any more", on)
	}
	want := strings.ToLower(squash(on))
	// The best match counts: the name, role and name, then a part of the name.
	for _, match := range []func(item) bool{
		func(x item) bool { return x.kind != plain && strings.ToLower(x.name) == want },
		func(x item) bool { return x.kind != plain && strings.ToLower(x.role+" "+x.name) == want },
		func(x item) bool { return x.kind != plain && strings.Contains(strings.ToLower(x.name), want) },
		func(x item) bool { return strings.Contains(strings.ToLower(x.name), want) },
	} {
		var found []item
		for _, x := range p.items {
			if fits(x) && match(x) {
				found = append(found, x)
			}
		}
		switch len(found) {
		case 0:
			continue
		case 1:
			return found[0], nil
		}
		var refs []string
		for _, x := range found[:min(len(found), 12)] {
			if x.ref > 0 {
				refs = append(refs, label(x.ref, x.role, x.name, ""))
			}
		}
		if len(refs) == 0 {
			return item{}, fmt.Errorf("%d pieces of text have this name. Read the page and use a ref", len(found))
		}
		return item{}, fmt.Errorf("%d controls have this name. Use a ref: %s", len(found), strings.Join(refs, " "))
	}
	return item{}, errNoControl
}

var errNoControl = errors.New("no control on the page has this name")

// about gives the lines with words, each with its neighbours.
func (p *pageText) about(words string) (lines []string, hits int) {
	words = strings.ToLower(squash(words))
	last := -1
	for i, line := range p.lines {
		if !strings.Contains(strings.ToLower(line), words) {
			continue
		}
		hits++
		from, to := max(last+1, i-2), min(len(p.lines), i+3)
		if from > last+1 && last >= 0 {
			lines = append(lines, "…")
		}
		if from < to {
			lines = append(lines, p.lines[from:to]...)
			last = to - 1
		}
	}
	return lines, hits
}

// first gives the lines of the page from its most important part on, so that a
// long menu does not hide the content when not all of them fit.
func (p *pageText) first() []string {
	size := 0
	for _, line := range p.lines {
		size += len(line) + 1
	}
	if size <= maxAnswer {
		return p.lines
	}
	for _, role := range []string{"dialog", "alertdialog", "main"} {
		for _, x := range p.items {
			if x.kind == part && x.role == role && x.line > 0 {
				return slices.Concat(p.lines[x.line:x.end], p.lines[:x.line], p.lines[x.end:])
			}
		}
	}
	return p.lines
}

// cut gives as many lines as fit, and says what is left.
func (p *pageText) cut(lines []string) string {
	var b strings.Builder
	for i, line := range lines {
		if len(line) > maxAnswer/2 {
			line = clip(line, maxAnswer/4)
		}
		if b.Len()+len(line) > maxAnswer {
			fmt.Fprintf(&b, "… %d more lines. To see them, use read with text (words to find) or on (a part or a heading)", len(lines)-i)
			if names := p.parts(lines[i:]); names != "" {
				b.WriteString(": " + names)
			}
			b.WriteString(".\n")
			break
		}
		b.WriteString(line + "\n")
	}
	return b.String()
}

// parts names what is in the lines that did not fit.
func (p *pageText) parts(rest []string) string {
	var names []string
	for _, x := range p.items {
		if x.kind != part && x.kind != heading || x.line >= len(p.lines) || len(names) == 10 || !slices.Contains(rest, p.lines[x.line]) {
			continue
		}
		if x.kind == part {
			names = append(names, fmt.Sprintf("e%d %s", x.ref, clip(strings.TrimSpace(x.role+" "+x.name), 40)))
		} else {
			names = append(names, clip(x.name, 40))
		}
	}
	return strings.Join(names, "; ")
}
