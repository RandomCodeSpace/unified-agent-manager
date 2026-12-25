package browser

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/chromedp/cdproto/accessibility"
	"github.com/chromedp/cdproto/cdp"
)

// The text of a page is made from the accessibility tree of the browser, what a
// screen reader gets: short lines in the order of the page, a control as
// [e12 button Send], a heading as "# Inbox", a row of a table as one line, a
// part of the page as [e3 main], and a frame in its place.

const (
	// maxAnswer bounds the text of one answer, all steps together. It stays below
	// the size at which the provider puts a tool's output in a file
	// (toolOutputCap). maxStepsText bounds what the steps themselves say, and leaves
	// room for the reason of a failure.
	maxAnswer    = 8000
	maxStepsText = 6000
	// maxLine is the part of a long line that an answer gives.
	maxLine = 1500
	maxName = 160
	// maxChoices is how many choices of a list the text names.
	maxChoices = 12
)

// item is something on the page that a step can name: a control, a heading, a
// part of the page, or a plain piece of text, which has no ref.
type item struct {
	ref        string
	kind       itemKind
	role, name string
	el         element
	in         *tab   // the connection of its frame
	at         *place // the frame it is in; nil in the document of the tab
	entry      string // the start of the text of the entry of a list it is in
	// The lines from line to end, which is not in it, belong to it.
	line, end int
	level     int // of a heading
}

// place is a frame in the page: the element that shows it, in the connection
// and the frame around it.
type place struct {
	in     *tab
	iframe cdp.BackendNodeID
	up     *place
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
	unread     int // frames that could not be read, or were too many
}

var (
	controls = []string{"button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "option", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "switch", "slider", "spinbutton", "treeitem", "DisclosureTriangle", "Date", "DateTime", "InputTime", "ColorWell", "PopUpButton", "togglebutton"}
	parts    = []string{"main", "navigation", "banner", "contentinfo", "complementary", "search", "region", "dialog", "alertdialog", "article", "form"}
	// fields take text.
	fields = []string{"textbox", "searchbox", "combobox", "spinbutton", "Date", "DateTime", "InputTime", "slider"}
	// entries are what a list repeats. A page can show another entry in the same
	// elements, as long lists do on scrolling.
	entries = []string{"row", "listitem", "option", "treeitem", "article"}
)

type reader struct {
	tab  *tab
	ctx  context.Context
	refs *counter

	page   pageText
	line   strings.Builder
	inline int // above 0 in a row, a paragraph or a heading: all goes on one line
	frames int
	at     *place
	// shown are the frames with a connection of their own that the page has now.
	shown map[cdp.FrameID]bool
}

// treeWalk reads one document.
type treeWalk struct {
	*reader
	in    *tab
	frame cdp.FrameID
	nodes map[accessibility.NodeID]*accessibility.Node
	names map[string]bool // of the controls, to leave out their labels
	entry string          // of the entry that the walk is in
}

func (r *reader) document(in *tab, frame cdp.FrameID, nodes []*accessibility.Node, depth int) {
	w := &treeWalk{reader: r, in: in, frame: frame, nodes: make(map[accessibility.NodeID]*accessibility.Node, len(nodes)), names: map[string]bool{}}
	for _, n := range nodes {
		if n == nil {
			continue
		}
		w.nodes[n.NodeID] = n
		if slices.Contains(controls, valueText(n.Role)) {
			w.names[squash(valueText(n.Name))] = true
		}
	}
	w.prune(nodes[0])
	w.walk(nodes[0], "", depth)
	r.flush()
}

// prune leaves each node below root one parent, so that no walk goes round.
func (w *treeWalk) prune(root *accessibility.Node) {
	saw := map[accessibility.NodeID]bool{root.NodeID: true}
	for todo := []*accessibility.Node{root}; len(todo) > 0; {
		n := todo[len(todo)-1]
		todo = todo[:len(todo)-1]
		n.ChildIDs = slices.DeleteFunc(n.ChildIDs, func(id accessibility.NodeID) bool {
			c := w.nodes[id]
			if c == nil || saw[id] {
				return true
			}
			saw[id] = true
			todo = append(todo, c)
			return false
		})
	}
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
	if slices.Contains(entries, role) {
		defer func(outer string) { w.entry = outer }(w.entry)
		w.entry = w.start(n)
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
	w.page.items = append(w.page.items, item{kind: plain, role: "text", name: name, el: w.element(n), in: w.in, at: w.at, line: len(w.page.lines), end: len(w.page.lines) + 1})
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
	w.page.items = append(w.page.items, item{kind: heading, role: "heading", name: name, el: w.element(n), in: w.in, at: w.at, line: len(w.page.lines), level: level})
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
	if n.BackendDOMNodeID == 0 {
		return
	}
	if w.frames >= maxFrames || depth >= 4 {
		w.page.unread++
		return
	}
	w.frames++
	in, nodes, err := w.tab.frameOf(w.ctx, w.in, n.BackendDOMNodeID)
	if err != nil {
		w.page.unread++
	}
	if err != nil || len(nodes) < 2 {
		return // often an advertisement or a frame that is not shown
	}
	if in != w.in {
		w.shown[cdp.FrameID(in.id)] = true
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
	w.at = &place{in: w.in, iframe: n.BackendDOMNodeID, up: w.at}
	w.document(in, frame, nodes, depth+1)
	w.at = w.at.up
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
	flow := role == "link" // it stands in the text; all others get a line
	if !flow {
		w.brk()
	}
	i := w.item(n, control, role, name)
	state := states(n)
	choices := role == "combobox" && w.menu(n) != nil
	if v := squash(valueText(n.Value)); v != "" && v != name && role != "link" {
		state = " = " + v + state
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

// start is the start of the text of n and all in it.
func (w *treeWalk) start(n *accessibility.Node) string {
	const enough = 500
	var b strings.Builder
	var add func(n *accessibility.Node)
	add = func(n *accessibility.Node) {
		if valueText(n.Role) == "StaticText" {
			b.WriteString(valueText(n.Name) + " ")
			return
		}
		for _, id := range n.ChildIDs {
			if c := w.nodes[id]; c != nil && b.Len() < enough {
				add(c)
			}
		}
	}
	b.WriteString(valueText(n.Name) + " ")
	add(n)
	return clip(squash(b.String()), enough)
}

func (w *treeWalk) element(n *accessibility.Node) element {
	return element{w.frame, n.BackendDOMNodeID}
}

// item lists n with its ref, which stays the same as long as the document lives.
func (w *treeWalk) item(n *accessibility.Node, kind itemKind, role, name string) int {
	el := w.element(n)
	w.tab.mu.Lock()
	ref := w.tab.refs[el]
	if ref == "" {
		ref = w.refs.next()
		w.tab.refs[el] = ref
	}
	w.tab.mu.Unlock()
	w.page.items = append(w.page.items, item{ref: ref, kind: kind, role: role, name: name, el: el, in: w.in, at: w.at, entry: w.entry, line: len(w.page.lines), end: len(w.page.lines) + 1})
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
// level, or up to the end of its part. The items are in the order of the page.
func (r *reader) finish() *pageText {
	p := &r.page
	var parts, open []*item // around the item that is looked at
	for i := range p.items {
		x := &p.items[i]
		for len(parts) > 0 && parts[len(parts)-1].end <= x.line {
			parts = parts[:len(parts)-1]
		}
		switch x.kind {
		case part:
			parts = append(parts, x)
		case heading:
			for len(open) > 0 && open[len(open)-1].level >= x.level {
				last := open[len(open)-1]
				last.end = min(last.end, x.line)
				open = open[:len(open)-1]
			}
			if x.end = len(p.lines); len(parts) > 0 {
				x.end = parts[len(parts)-1].end
			}
			open = append(open, x)
		}
	}
	return p
}

// editor reports a box that takes rich text and says nothing about its role.
func editor(n *accessibility.Node) bool {
	return property(n, "editable") == "richtext" && property(n, "focusable") == "true"
}

func label(ref, role, name, state string) string {
	text := "[" + ref + " " + role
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
	if json.Unmarshal(v.Value, &s) != nil {
		return string(v.Value)
	}
	return aRef.ReplaceAllString(s, "($1 ") // only UAM writes refs
}

var (
	aRef    = regexp.MustCompile(`\[([es]\d+)\s`)
	wantRef = regexp.MustCompile(`^\[?([es])(0|[1-9]\d*)\]?$`)
)

func squash(s string) string { return strings.Join(strings.Fields(s), " ") }

func clip(s string, limit int) string {
	if r := []rune(s); len(r) > limit {
		return string(r[:limit]) + "…"
	}
	return s
}

// clipBytes is clip for a limit in bytes.
func clipBytes(s string, limit int) string {
	if len(s) > limit {
		return strings.ToValidUTF8(s[:max(0, limit-len("…"))], "") + "…"
	}
	return s
}

// label is x as the lines show it, without its state.
func (x item) label() string {
	if x.ref == "" {
		return strings.TrimSpace(x.role + " " + clip(x.name, maxName))
	}
	return label(x.ref, x.role, x.name, "")
}

// counter gives the refs of a Thread in one browser. Those of the two browsers
// have different letters, so that a ref never fits a control of the other one.
type counter struct {
	letter string
	n      int
}

const (
	refOwner  = "e"
	refServer = "s"
)

func (c *counter) next() string {
	c.n++
	return c.letter + strconv.Itoa(c.n)
}

// refOf reads a ref as a step gives it: e12, or [e12]. letter is its first one.
func refOf(on string) (ref, letter string) {
	if m := wantRef.FindStringSubmatch(on); m != nil {
		return m[1] + m[2], m[1]
	}
	return "", ""
}

// named gives the items with the name on, among fits. The whole name counts, or
// the role and the name. near has those with on as a part of their name.
func (p *pageText) named(on string, fits func(item) bool) (found, near []item) {
	want := strings.ToLower(squash(on))
	whole := func(name string) bool {
		return strings.ToLower(name) == want || strings.ToLower(clip(name, maxName)) == want
	}
	for _, match := range []func(item) bool{
		func(x item) bool { return x.kind != plain && whole(x.name) },
		func(x item) bool {
			return x.kind != plain && strings.ToLower(strings.TrimSpace(x.role+" "+x.name)) == want
		},
		func(x item) bool { return x.kind == plain && whole(x.name) },
	} {
		for _, x := range p.items {
			if fits(x) && match(x) {
				found = append(found, x)
			}
		}
		if len(found) > 0 {
			return found, nil
		}
	}
	for _, x := range p.items {
		if fits(x) && want != "" && strings.Contains(strings.ToLower(x.name), want) {
			near = append(near, x)
		}
	}
	return nil, near
}

// identity is what the model was told about x: its role, its name, the names of
// all on its line, and the entry of a list that it is in.
func (p *pageText) identity(x item) string {
	i, _ := slices.BinarySearchFunc(p.items, x.line, func(i item, line int) int { return i.line - line })
	var b strings.Builder
	b.WriteString(x.role + "\n" + x.name + "\n" + x.entry)
	for ; i < len(p.items) && p.items[i].line == x.line; i++ {
		b.WriteString("\n" + p.items[i].name)
	}
	return b.String()
}

// piece is a line of an answer. line is its number on the page, -1 for a mark
// that something is left out.
type piece struct {
	line int
	text string
}

func (p *pageText) pieces(from, to int) []piece {
	out := make([]piece, 0, max(0, to-from))
	for i := max(from, 0); i < min(to, len(p.lines)); i++ {
		out = append(out, piece{i, p.lines[i]})
	}
	return out
}

// about gives the lines from from to to with words, each with its neighbours. Of
// a long line it gives the text around the words.
func (p *pageText) about(words string, from, to int) (out []piece, hits int) {
	words = strings.ToLower(squash(words))
	last := from - 1
	for i := from; i < min(to, len(p.lines)); i++ {
		if !strings.Contains(strings.ToLower(p.lines[i]), words) {
			continue
		}
		hits++
		start, end := max(last+1, i-2), min(to, len(p.lines), i+3)
		if start > last+1 && len(out) > 0 {
			out = append(out, piece{-1, "…"})
		}
		if start < end {
			out = append(out, p.pieces(start, end)...)
			last = end - 1
		}
	}
	for i := range out {
		if len(out[i].text) > maxLine {
			out[i].text = around(out[i].text, words)
		}
	}
	return out, hits
}

// around gives the first words in the long line text and what stands next to them.
func around(text, words string) string {
	const beside = maxLine / 8 // runes
	low, r := []rune(strings.ToLower(text)), []rune(text)
	at := strings.Index(string(low), words)
	if at < 0 || len(low) != len(r) {
		return clip(text, 2*beside)
	}
	at = len([]rune(string(low)[:at]))
	from, to := max(0, at-beside), min(len(r), at+len([]rune(words))+beside)
	out := string(r[from:to])
	if from > 0 {
		out = "…" + out
	}
	if to < len(r) {
		out += "…"
	}
	return out
}

// first gives the lines of the page from its most important part on, so that a
// long menu does not hide the content when not all of them fit.
func (p *pageText) first() []piece {
	size := 0
	for _, line := range p.lines {
		size += len(line) + 1
	}
	if size > maxStepsText {
		for _, role := range []string{"dialog", "alertdialog", "main"} {
			for _, x := range p.items {
				if x.kind == part && x.role == role && x.line > 0 {
					return slices.Concat(p.pieces(x.line, x.end), p.pieces(0, x.line), p.pieces(x.end, len(p.lines)))
				}
			}
		}
	}
	return p.pieces(0, len(p.lines))
}

// cut gives as many lines as fit in room bytes, and says what is left. shown is
// how many there are. Of a long line it gives the start, but all that fits of one
// that was asked for alone, such as a field with a long text.
func (p *pageText) cut(lines []piece, room int) (text string, shown int) {
	const rest = 700 // for the words about what is left
	size := 0
	for i := range lines {
		if len(lines) == 1 {
			lines[i].text = clipBytes(lines[i].text, room-rest)
		} else if len(lines[i].text) > maxLine {
			lines[i].text = clip(lines[i].text, maxLine/4)
		}
		size += len(lines[i].text) + 1
	}
	if size > room {
		room -= rest
	}
	var b strings.Builder
	for i, line := range lines {
		if b.Len()+len(line.text)+1 > room {
			fmt.Fprintf(&b, "… %d more lines. To see them, use read with text (words to find) or on (a part or a heading)", len(lines)-i)
			if names := p.parts(lines[i:]); names != "" {
				b.WriteString(": " + names)
			}
			b.WriteString(".\n")
			return b.String(), i
		}
		b.WriteString(line.text + "\n")
	}
	return b.String(), len(lines)
}

// parts names what is in the lines that did not fit.
func (p *pageText) parts(rest []piece) string {
	in := make(map[int]bool, len(rest))
	for _, l := range rest {
		in[l.line] = true
	}
	var names []string
	for _, x := range p.items {
		if (x.kind == part || x.kind == heading) && in[x.line] && len(names) < 10 {
			names = append(names, strings.TrimSpace(clip(strings.TrimPrefix(x.role+" ", "heading ")+x.name, 40)))
		}
	}
	return strings.Join(names, "; ")
}
