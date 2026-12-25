package browser

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
)

// startDoubts gives a feature with a real browser, the address of a site, a
// function that runs steps for the Thread one and wants the texts, those after
// "-" absent, and one that runs a script in its tab.
func startDoubts(t *testing.T) (f *Feature, site string, check func(failed bool, steps string, texts ...string), js func(string)) {
	t.Helper()
	pages := map[string]string{
		"/": `<title>Kit</title><button id=a onclick="r.textContent+=' did '+this.textContent">Save</button><p id=r></p>`,
		"/cover": `<title>Cover</title><style>.x{position:absolute;left:20px;width:90px;height:30px}</style>
<button class=x style="top:20px" onclick="r.textContent='did save'">Save</button><div class=x style="top:20px;background:#fff" onclick="r.textContent='did cover'">Cookies</div>
<label style="position:absolute;top:80px;left:20px"><input type=checkbox style="position:absolute;left:0;width:40px;height:20px" onchange="r.textContent='did switch'"><span style="position:absolute;left:0;width:40px;height:20px;background:#ccc"></span>Switch</label>
<x-a style="position:absolute;top:140px;left:20px"></x-a><p id=r style="margin-top:220px"></p>
<iframe title=Under src="/inner" style="position:absolute;top:300px;left:20px"></iframe><iframe title=Free src="/inner" style="position:absolute;top:300px;left:400px;padding:7px;border:3px solid"></iframe>
<iframe title=Far src="FAR/inner" style="position:absolute;top:500px;left:20px"></iframe><iframe title=Seen src="FAR/inner" style="position:absolute;top:500px;left:400px"></iframe>
<div style="position:absolute;top:290px;left:0;width:350px;height:400px;background:#fff">Banner</div>
<script>customElements.define('x-a',class extends HTMLElement{constructor(){super();const s=this.attachShadow({mode:'closed'})
s.innerHTML='<button onclick="p.textContent=\'did inside\'">Inside</button><button style="position:relative;left:80px">Hidden</button><i style="position:absolute;left:100px;top:0;width:200px;height:40px;background:red">Veil</i><p id=p></p>'
s.querySelector('button').onclick=()=>r.textContent='did inside'}})</script>`,
		"/inner": `<title>Inner</title><button onclick="this.textContent='Pressed'">Press me</button>`,
		"/focus": `<title>Focus</title><label>To <input id=to value=Alice></label><label>Notes <input onfocus="to.focus()"></label><label>Jump <input onkeydown="to.focus()"></label>`,
		"/names": `<title>Names</title><button onclick="r.textContent='did all'">Delete all</button><button onclick="r.textContent='did draft'">Delete draft</button><p id=r></p>`,
		"/list":  `<title>List</title><table><tr><th>Name<th>Do<tr><td id=who>Ana<td><button onclick="r.textContent='did '+who.textContent">Remove</button></table><p id=r></p>`,
		"/items": `<title>Items</title><ul><li><p id=who>Ana, Invoice 4</p><div><button onclick="r.textContent='did '+who.textContent">Remove</button></div></ul><p id=r></p>`,
		"/link":  `<title>Mine</title><a href="/names">Leave</a><button onclick="window.close()">Finish</button>`,
		"/scaled": `<title>Scaled</title><iframe title=Small src="/two" style="border:0;transform-origin:0 0;transform:scale(.5);width:600px;height:350px"></iframe>
<iframe title=Turned src="/two" style="transform:rotate(180deg)"></iframe><iframe title=Zoomed src="/two" style="zoom:1.5"></iframe><iframe title=Straight src="/two"></iframe>`,
		"/two": `<style>button{position:absolute;top:0;left:0;height:80px;width:120px}</style><button onclick="this.innerText='did save'">Save</button><button style="left:120px;top:40px;width:180px" onclick="this.innerText='did delete'">Delete</button>`,
		"/plain": `<title>Plain</title><div style="position:relative">Save<button style="position:absolute;top:0;left:0;width:100px;height:30px" onclick="this.innerText='did delete'">Delete</button></div>
<div role=button onclick="r.textContent='did open'"><i>Open it</i> </div><div style="height:3000px;padding-top:2000px" onclick="r.textContent='did far'">Far text</div><p id=r></p>`,
		"/scrolls": `<title>Scrolls</title><div style="height:2500px">page</div><button id=a onclick="this.textContent='did '+this.textContent">Save</button><button onclick="this.textContent='did press'">Press</button><script>addEventListener('scroll',()=>a.textContent='Delete')</script>`,
		"/select":  `<title>Select</title><select aria-label=Account><option>Choose</option><option value=Alice>Bob</option><option value=123>Alice</option><option value=x>Same</option><option value=y>Same</option></select>`,
		"/many":    `<title>Many</title>` + strings.Repeat(`<iframe srcdoc="<p>Empty</p>"></iframe>`, 21) + `<iframe srcdoc="<button>Send</button>"></iframe>`,
		"/long":    `<title>Long</title><p>Before</p><textarea aria-label=Draft>` + strings.Repeat("A ", 1500) + `TARGET</textarea><p>After</p>`,
		"/alert":   `<title>Alert</title>` + strings.Repeat(`<p>`+strings.Repeat("A", 97)+`</p>`, 59) + `<button onclick="alert(String.fromCharCode(8203).repeat(500))">Alert</button>`,
		"/deep":    `<title>Deep</title><ul><li><span>` + strings.Repeat("a", 210) + `</span><p id=who>Ana</p><button onclick="this.textContent='did '+who.textContent">Remove</button></ul>`,
		"/opens":   `<title>Opens</title><a href="/link" target=_blank style="position:fixed;top:100px;left:0;width:300px;height:40px">Click as the owner</a><button onclick="this.textContent='did press'">Press</button><p id=t></p><script>setInterval(()=>t.textContent=Date.now(),60)</script>`,
		"/slow":    `<title>Start</title><a href="/never">Next</a><button onclick="this.textContent='did press'">Press</button>`,
	}
	mux := http.NewServeMux()
	s := httptest.NewServer(mux)
	t.Cleanup(s.Close)
	site = s.URL
	far := strings.Replace(s.URL, "127.0.0.1", "localhost", 1)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/never" {
			select {
			case <-r.Context().Done():
			case <-t.Context().Done():
			}
			return
		}
		w.Header().Set("Content-Type", "text/html")
		_, _ = fmt.Fprint(w, "<!doctype html>"+strings.ReplaceAll(pages[r.URL.Path], "FAR", far))
	})
	f = newFeature(t, newCore(startChrome(t)))
	f.grace = 5 * time.Second
	check = func(failed bool, steps string, texts ...string) {
		t.Helper()
		r := do(t, f, "one", strings.Split(strings.ReplaceAll(steps, "SITE", s.URL), "; ")...)
		var with []string
		for _, text := range texts {
			if no, ok := strings.CutPrefix(text, "-"); !ok {
				with = append(with, text)
			} else if strings.Contains(r.Text, no) {
				t.Errorf("%s: the answer has %q:\n%s", steps, no, r.Text)
			}
		}
		wants(t, r, failed, with...)
	}
	js = func(script string) {
		t.Helper()
		f.mu.Lock()
		tab := f.threads["one"].tab
		f.mu.Unlock()
		if err := chromedp.Do(tab.ctx, chromedp.Evaluate[chromedp.Void](script)); err != nil {
			t.Fatal(err)
		}
	}
	return f, site, check, js
}

// TestRealBrowserDoubts holds with a real browser that no step acts on a
// different control, page or tab than the one it was made for.
func TestRealBrowserDoubts(t *testing.T) {
	t.Parallel()
	f, site, check, js := startDoubts(t)

	// A control that got a different name, and one that is now for a different row.
	check(false, "open||SITE/", "[e1 button Save]")
	js("void (a.textContent='Delete')")
	check(true, "click|e1", "e1 stands for something else now", "[e1 button Delete]", "-did")
	check(true, "click|Save", "no control on the page has this name", "-did")
	check(false, "click|e1", "did Delete")
	check(false, "open||SITE/list", "Ana | [e2 button Remove]")
	js("void (who.textContent='Bob')")
	check(true, "click|e2", "stands for something else now", "Bob | [e2 button Remove]", "-did")

	check(false, "open||SITE/items", "[e3 button Remove]")
	js("void (who.textContent='Bob, Invoice 5')")
	check(true, "click|e3", "stands for something else now", `[e3 button Remove], in the entry "Bob, Invoice 5 Remove"`, "-did")
	check(false, "click|e3", "did Bob")

	// A part of a name is not enough to act.
	check(true, "open||SITE/names; click|Delete", "click needs the whole name, or a ref. Near names: [e", "button Delete draft]", "-did")
	check(false, "read|Delete all", "Delete all")
	check(false, "click|button delete ALL", "did all")

	// What lies over a control gets no click; its own label and its inside do.
	check(true, "open||SITE/cover; click|Save", `[e`, `button Save] is covered by "Cookies", so nothing was clicked`, "-did")
	check(false, "click|Switch", "did switch")
	check(false, "click|Inside", "did inside")
	check(true, "click|Hidden", `is covered by "Veil"`)
	for _, c := range []struct{ frame, from string }{{"Under", "frame Under]"}, {"Far", "frame Far]"}} {
		r := do(t, f, "one", "read|"+c.frame)
		ref := between(r.Text, "[", " button Press me]")
		check(true, "click|"+ref, `is covered by "Banner"`, "-Pressed")
	}
	for _, frame := range []string{"Free", "Seen"} {
		r := do(t, f, "one", "read|"+frame)
		check(false, "click|"+between(r.Text, "[", " button Press me]"), "Pressed")
	}

	// A page that gives the keyboard to a different field.
	check(true, "open||SITE/focus; fill|Notes|hello", "moved the focus", "textbox To = Alice]", "-hello")
	check(true, "press|Notes|x", "moved the focus", "-Alicex")
	check(true, "fill|Jump|hello", "moved the focus", "-hello")

	// A new page that does not come.
	f.load = 500 * time.Millisecond
	check(true, "open||SITE/slow; open||SITE/never; click|Press", "Step 2 of 3 failed", "did not come in time", "-did press")

	// The tab was closed between two calls. The earlier one has a button of the
	// same name, and it is not pressed.
	check(false, "open||SITE/names", "Delete draft")
	closeTab := func(id target.ID) {
		t.Helper()
		f.mu.Lock()
		root := f.link.root
		f.mu.Unlock()
		if _, err := chromedp.CallBrowser(root, target.CloseTarget, target.CloseTargetParams{TargetID: id}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(200 * time.Millisecond)
	}
	id := ownersTab(t, f, site+"/names?2")
	check(false, "tab|names?2", "Delete draft")
	closeTab(id)
	check(true, "click|Delete draft; click|Delete draft", "Step 1 of 2 failed", "did not run", "You are in your earlier tab now: Names", "-did draft")
	check(false, "read", "-did draft")

	// The owner went to a different page in the tab: no step runs there, and no
	// word of it is in the answer.
	id = ownersTab(t, f, site+"/link")
	check(false, "tab|Mine", "link Leave]")
	ctx, end := chromedp.NewContext(f.link.root, chromedp.WithTargetID(id), chromedp.WithDetachOnCancel())
	defer end()
	if err := chromedp.Do(ctx, chromedp.Navigate("data:text/html,<title>Private</title><p>Secret")); err != nil {
		t.Fatal(err)
	}
	check(true, "read", "shows a different page than after your last step", "-Secret", "-Private")
	// The Thread's own tab is not read when it shows no web page.
	check(false, "open||SITE/", "Kit")
	js("void 0")
	f.mu.Lock()
	own := f.threads["one"].tab.ctx
	f.mu.Unlock()
	if err := chromedp.Do(own, chromedp.Navigate("data:text/html,<p>Other")); err != nil {
		t.Fatal(err)
	}
	check(true, "read", "does not show a web page now", "-Other")
	check(false, "open||SITE/", "Kit")
}

func TestRealPagesThatMove(t *testing.T) {
	t.Parallel()
	f, site, check, js := startDoubts(t)

	// A frame that is not drawn as it is laid out, and text under a control.
	check(false, "open||SITE/scaled", "frame Turned]")
	for _, frame := range []string{"Small", "Turned", "Zoomed"} {
		r := do(t, f, "one", "read|"+frame)
		check(true, "click|"+between(r.Text, "[", " button Save]"), "scales or turns the frame", "-did")
	}
	r := do(t, f, "one", "read|Straight")
	check(false, "click|"+between(r.Text, "[", " button Save]"), "did save")
	check(true, "open||SITE/plain; click|Save", `is covered by "Delete"`, "-did")
	check(false, "click|Open it", "did open")
	check(false, "click|Far text", "did far")

	// A control that a step of the same call saw changed, and one that changes
	// when it comes into view.
	check(false, "open||SITE/", "button Save]")
	ref := between(do(t, f, "one", "read").Text, "[", " button Save]")
	js("void (a.textContent='Delete')")
	check(true, "read; click|"+ref, "Step 2 of 2 failed", "stands for something else now", "-did")
	check(false, "click|"+ref, "did Delete")
	check(true, "open||SITE/scrolls; click|Save", "no control on the page has this name", "button Delete]", "-did")
	check(false, "open||SITE/scrolls; click|Press", "did press")

	check(false, "open||SITE/select; select|Account|Alice", "= Alice")
	check(false, "select|Account|bob", "= Bob")
	check(false, "select|Account|123", "= Alice")
	check(true, "select|Account|same", "more than one choice")
	check(false, "open||SITE/many", "2 frames of the page were not read.")
	check(false, "open||SITE/long; read|Draft", "TARGET]")
	check(false, "read||TARGET", "1 lines with", "TARGET")
	ref = between(do(t, f, "one", "open||"+site+"/deep").Text, "[", " button Remove]")
	js("void (who.textContent='Bob')")
	check(true, "click|"+ref, "stands for something else now", "-did")
	if r := do(t, f, "one", "open||"+site+"/alert", "read", "click|Alert"); len(r.Text) > maxAnswer || !strings.Contains(r.Text, "The page shows a dialog") {
		t.Errorf("the answer has %d bytes", len(r.Text))
	}
	check(false, "dismiss", "Alert")

	// A tab that opens on its own during a step can be the owner's.
	check(false, "open||SITE/opens", "Opens")
	f.mu.Lock()
	tb := f.threads["one"].tab
	f.mu.Unlock()
	hand, away := chromedp.NewContext(f.link.root, chromedp.WithTargetID(tb.id), chromedp.WithDetachOnCancel())
	defer away()
	if err := chromedp.Do(hand); err != nil {
		t.Fatal(err)
	}
	done := start(f, "one", "scroll||down", "click|Press") // its text never rests, so it takes 2 s a step
	time.Sleep(400 * time.Millisecond)
	if err := chromedp.Do(hand, chromedp.MouseClickXY(60, 119)); err != nil {
		t.Fatal(err)
	}
	time.Sleep(time.Second)
	if r := do(t, f, "two", "tabs"); strings.Contains(r.Text, "Mine") {
		t.Errorf("a different thread sees the tab: %s", r.Text)
	}
	if r := <-done; r.Failed || !strings.Contains(r.Text, "did press") || strings.Contains(r.Text, "opened a new tab") {
		t.Errorf("the answer: %s", r.Text)
	}
	check(false, "tabs", "Mine (")
}

func between(text, from, to string) string {
	i := strings.Index(text, to)
	if i < 0 {
		return ""
	}
	return text[strings.LastIndex(text[:i], from)+len(from) : i]
}

// TestRealFramesAreLetGo replaces a frame of a different site again and again.
func TestRealFramesAreLetGo(t *testing.T) {
	t.Parallel()
	site := startSite(t)
	f := newFeature(t, newCore(startChrome(t)))
	f.grace = 5 * time.Second
	wants(t, do(t, f, "one", "open||"+site+"/", "click|Count up"), false, "Count 1")
	f.mu.Lock()
	tb := f.threads["one"].tab
	f.mu.Unlock()
	var old []context.Context
	for i := range 3 {
		tb.mu.Lock()
		for _, fr := range tb.frames {
			old = append(old, fr.ctx)
		}
		tb.mu.Unlock()
		if err := chromedp.Do(tb.ctx, chromedp.Evaluate[chromedp.Void](fmt.Sprintf(
			`void (document.querySelector('iframe').outerHTML='<iframe title=Editor src="%s/frame?%d"></iframe>')`, strings.Replace(site, "127.0.0.1", "localhost", 1), i))); err != nil {
			t.Fatal(err)
		}
		wants(t, do(t, f, "one", "wait||Count 0"), false, "Count 0")
	}
	tb.mu.Lock()
	defer tb.mu.Unlock()
	if len(tb.frames) != 1 || tb.focus != nil {
		t.Errorf("%d frames are held, focus %v", len(tb.frames), tb.focus)
	}
	for i, ctx := range old {
		if ctx.Err() == nil {
			t.Errorf("the frame %d of before is still connected", i)
		}
	}
	if len(old) != 3 {
		t.Errorf("there were %d frames", len(old))
	}
}
