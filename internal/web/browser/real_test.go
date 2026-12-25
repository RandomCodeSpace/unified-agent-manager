package browser

import (
	"bytes"
	"context"
	"fmt"
	"image/jpeg"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
)

// kit has one of each thing that a step must work with; frame is of another site.
const kit = `<!doctype html><title>Kit</title><nav><a href="/">Home</a></nav><main><h1>Kit</h1>
<label>Colour <select id=c><option>Red<option>Green<option>Blue</select></label> <p id=co>Colour is Red</p>
<div contenteditable role=textbox aria-label="Letter" id=l style="border:1px solid;min-height:40px"></div>
<label>Chat <input id=ch></label><p id=log></p>
<label>Agree <input type=checkbox style="display:none" id=ag onchange="r.textContent='Agreed'"></label>
<button onclick="r.textContent='Answer '+confirm('Really delete?')">Delete</button>
<button onclick="r.textContent='Name '+prompt('Your name?','x')">Ask name</button><p id=r></p>
<a href="/second" target=_blank rel=noopener>Open second</a> <button onclick="window.open('/popup')">Sign in</button>
<button onclick="setTimeout(()=>late.textContent='Late text',400)">Later</button><p id=late></p>
<table><tr><th>Item<th>Price<tr><td>Beans<td>12 euros <button>Buy</button><tr><td>Milk<td>2 euros <button>Buy</button></table>
<h2>Parts</h2><p>One<br>two <img alt=Logo width=9 height=9 src="data:,"> three</p><ul><li>Point</ul><button disabled>Frozen</button>
<div role=checkbox aria-checked=mixed tabindex=0>Some</div><div role=combobox aria-expanded=false aria-label=Town tabindex=0>Rome</div>
<label><input type=checkbox style="width:0;height:0;margin:0" onchange="r.textContent='Small box'">Small</label><form aria-label=Search><h3></h3><a href="/"><img alt=Start src="data:,"></a></form>
<select aria-label=Number multiple>MANY</select><select aria-label=Many>MANY</select><h2>Shadow</h2><x-box></x-box><h2>Frame</h2><iframe title=Editor src="http://localhost:PORT/frame"></iframe>
<div style="height:3000px"></div><p id=pos>Top</p><button>Bottom</button></main>
<script>
c.onchange=()=>co.textContent='Colour is '+c.value
ch.onkeydown=e=>{if(e.key=='Enter'){log.textContent+=' said:'+ch.value+(e.ctrlKey?'+ctrl':'');ch.value=''}}
addEventListener('scroll',()=>pos.textContent=scrollY>0?'Scrolled':'Top')
customElements.define('x-box',class extends HTMLElement{constructor(){super();const s=this.attachShadow({mode:'closed'})
s.innerHTML='<button>Inside</button><p></p>';s.querySelector('button').onclick=()=>s.querySelector('p').textContent='Inside pressed'}})
</script>`

const second = `<!doctype html><title>Second</title><h1>Second page</h1><label>Text <input></label> <a href="/">Leave</a>
<script>addEventListener('beforeunload',e=>{if(document.querySelector('input').value)e.preventDefault()})</script>`

const inner = `<!doctype html><title>Inner</title><h1>Inner</h1><p id=n>Count 0</p><button onclick="n.textContent='Count '+(++k)">Count up</button>
<label>Note <input oninput="o.textContent='Note is '+value"></label><p id=o></p><script>k=0</script>`

func startSite(t *testing.T) string {
	t.Helper()
	mux := http.NewServeMux()
	s := httptest.NewServer(mux)
	t.Cleanup(s.Close)
	page := func(path, html string) {
		mux.HandleFunc("GET "+path, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(strings.NewReplacer("MANY", strings.Repeat("<option>Choice", 15)+"<option>Last", "PORT", strconv.Itoa(s.Listener.Addr().(*net.TCPAddr).Port)).Replace(html)))
		})
	}
	page("/{$}", kit)
	page("/second", second)
	page("/frame", inner)
	page("/popup", `<!doctype html><title>Sign in</title><h1>Sign in here</h1><button onclick="window.close()">Finish</button>`)
	var rows strings.Builder
	for i := range 200 {
		fmt.Fprintf(&rows, "<tr><td>Letter %d<td><button>Open letter %d</button>", i, i)
	}
	page("/long", `<!doctype html><title>Long</title><nav aria-label=Menu><a href="/">Home</a></nav><main><h1>Letters</h1><p>There are 200 letters to read.</p><table>`+rows.String()+`</table><h2>Last part</h2><p>The end of it.</p></main>`)
	return s.URL
}

// startChrome starts a real browser without a window and gives its port.
func startChrome(t *testing.T) int {
	t.Helper()
	var program string
	for _, name := range []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"} {
		if p, err := exec.LookPath(name); err == nil {
			program = p
			break
		}
	}
	if program == "" {
		t.Skip("no Chrome, Chromium or Edge here")
	}
	profile, err := os.MkdirTemp("", "uam-browser-")
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(context.Background())
	// The pages are those of this test, so the sandbox, which not every container
	// allows, guards nothing.
	cmd := exec.CommandContext(ctx, program, "--headless", "--no-sandbox", "--no-first-run", "--disable-gpu", "--disable-dev-shm-usage", //nolint:gosec // the names are above
		"--remote-debugging-port=0", "--user-data-dir="+profile, "--window-size=1200,800", "about:blank")
	// Killed, it leaves processes that still write in the profile.
	cmd.Cancel, cmd.WaitDelay = func() error { return cmd.Process.Signal(syscall.SIGTERM) }, 5*time.Second
	if err := cmd.Start(); err != nil {
		stop()
		t.Skipf("the browser does not start: %v", err)
	}
	t.Cleanup(func() {
		stop()
		_ = cmd.Wait()
		// Its last processes can still write for a moment.
		for range 50 {
			if os.RemoveAll(profile) == nil {
				return
			}
			time.Sleep(20 * time.Millisecond)
		}
	})
	for range 300 {
		data, err := os.ReadFile(filepath.Join(profile, "DevToolsActivePort")) //nolint:gosec // the folder of this test
		if line, _, ok := strings.Cut(string(data), "\n"); err == nil && ok {
			// It answers a moment later, on a busy computer much later.
			if res, err := http.Get("http://127.0.0.1:" + line + "/json/version"); err == nil { //nolint:gosec,noctx // the browser of this test
				_ = res.Body.Close()
				port, _ := strconv.Atoi(line)
				return port
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Skip("the browser did not open its port")
	return 0
}

func TestRealBrowser(t *testing.T) {
	t.Parallel()
	site, port := startSite(t), startChrome(t)
	core := newCore(port)
	f := newFeature(t, core)
	f.grace = 5 * time.Second
	check := func(failed bool, steps string, texts ...string) {
		t.Helper()
		wants(t, do(t, f, "one", strings.Split(strings.ReplaceAll(steps, "SITE", site), "; ")...), failed, texts...)
	}

	check(false, "open||SITE/", "Kit ("+site+"/)", "# Kit", "combobox Colour = Red (choices: Red, Green, Blue)]", "Item | Price", "Beans | 12 euros [", "frame Editor]", "# Inner", "Count 0", "button Inside]")
	if len(core.cards) != 0 {
		t.Errorf("a browser that does not ask gave the cards %q", core.cards)
	}
	check(false, "read|Parts", "(image Logo) three", "Point", "button Frozen (disabled)]", "checkbox Some (partly checked)]", ", 4 more)", "form Search]")
	check(true, "select|Town|Rome", "this list is made by the page")
	check(false, "click|checkbox Small", "Small box")
	check(true, "select|Number|choice", "more than one choice with this name")
	check(false, "select|Number|last", "Last")
	check(false, "select|Colour|blue", "New or changed:", "= Blue", "Colour is Blue")
	check(true, "select|Colour|pink", "Step 1 of 1 failed (select Colour)", "no such choice")
	check(false, "fill|Letter|Dear Ana,\nthank you.", "textbox Letter = Dear Ana, thank you.]")
	check(false, "fill|Letter|Bye", "textbox Letter = Bye]")
	check(false, "fill|Letter|", "textbox Letter]")
	check(false, "fill|Chat|hi; press||Control+Enter", "said:hi+ctrl")
	check(false, "fill|Chat|ho; press|Chat|Enter", "said:ho")
	check(true, "press||Hyper+x", `no key "Hyper"`)
	check(true, "press||hello", "this is no key")
	check(false, "click|Later; wait||late text", "Late text")
	check(false, "click|Inside", "Inside pressed")
	check(false, "click|Agree", "Agreed")
	check(false, "click|Count up; fill|Note|héllo", "Count 1", "Note is héllo")
	check(false, "press||End; press||!", "Note is héllo!")
	check(true, "click|Buy", "2 places have this name. Use a ref: Beans | 12 euros [e")
	check(true, "click|e999", "e999 is not on the page any more")
	check(true, "fill|Delete|x", "no control on the page has this name")
	check(false, "read|Shadow", "## Shadow", "Inside pressed")
	check(false, "read||euros", `2 lines with "euros"`, "Beans | 12 euros")

	// Dialogs.
	check(false, "click|Delete", "The page shows a dialog (confirm)", "Really delete?")
	check(true, "click|Later", "a dialog is open: use accept or dismiss first")
	check(false, "accept", "Answer true")
	check(false, "click|Delete; dismiss", "Answer false")
	check(false, "click|Ask name; accept||Bo", "Name Bo")
	check(true, "accept", "no dialog is open")

	// The page notices that it is scrolled, though its tab is in the background.
	check(false, "scroll||down", "Scrolled")
	check(false, "scroll||up", "Top")
	check(false, "scroll|Bottom", "Scrolled")
	check(true, "scroll||left", "scroll takes up or down")
	for range 3 {
		r := do(t, f, "one", "screenshot")
		wants(t, r, false, "visible part")
		if img, err := jpeg.Decode(bytes.NewReader(r.Images[0].Data)); err != nil || img.Bounds().Dx() < 800 {
			t.Fatalf("the screenshot is no picture of the page: %v", err)
		}
	}

	// New tabs, the question before a page is left, and the way back.
	check(false, "click|Open second; fill|Text|draft", "The page opened a new tab. You are in it now.", "Second page", "textbox Text = draft]")
	check(false, "click|Leave", "asks if you want to leave the page")
	check(false, "dismiss", "Second (")
	check(false, "click|Leave; accept", "Kit (")
	check(false, "back", "Second page")
	check(false, "fill|Text|; reload", "Second (")
	check(true, "back", "there is no page before this one")
	check(false, "open||SITE/; click|Sign in", "Sign in here")
	check(false, "click|Finish", "Your tab was closed. You are in your earlier tab now: Kit (")
	check(true, "open||SITE/; click|Sign in; click|Finish; click|Delete", "Step 4 of 4 failed", "your tab was closed, so this step did not run")
	// The earlier tab can hold work, so no new page goes in it unseen.
	check(true, "open||SITE/; click|Sign in; click|Finish; open||SITE/second", "Step 4 of 4 failed", "You are in your earlier tab now: Kit (")
	check(true, "open||http://127.0.0.1:"+strconv.Itoa(freePort(t))+"/", "page load error")
	check(true, "click|Colour", "no control on the page has this name")

	// A long page starts with its content and says how to see the rest. The next
	// page of the same site gives what is new.
	check(false, "open||SITE/long", "# Letters\nThere are 200 letters", "more lines. To see them, use read with text", "Last part")
	check(false, "read|Last part", "The end of it.")
	check(false, "reload", "There are 200 letters")

	// The owner's own tab: used, never left, never closed.
	owner := ownersTab(t, f, site+"/second")
	check(false, "tabs", "1. Second ("+site+"/second)")
	check(false, "tab|1; fill|Text|mine", "textbox Text = mine]")
	check(true, "reload", "the owner's own tab")
	check(false, "tabs", "(you are here)")
	check(false, "open||SITE/", "Kit (")
	check(false, "tab|second", "textbox Text = mine]")
	f.disconnect(errLost)
	check(false, "read", "textbox Text = mine]")
	f.mu.Lock()
	l := f.link
	f.mu.Unlock()
	f.ThreadEnded("one")
	eventually(t, "only the owner's tabs", func() bool {
		all, err := chromedp.Targets(l.root)
		if err != nil {
			t.Fatal(err)
		}
		var own []target.ID
		for _, i := range all {
			if i.Type == "page" && i.URL != "about:blank" {
				own = append(own, i.TargetID)
			}
		}
		return len(own) == 1 && own[0] == owner
	})
}

// ownersTab opens a tab as the owner does, without the feature.
func ownersTab(t *testing.T, f *Feature, address string) target.ID {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	made, err := chromedp.CallBrowser(f.link.root, target.CreateTarget, target.CreateTargetParams{URL: address})
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond) // its title comes with the page
	return made.TargetID
}
