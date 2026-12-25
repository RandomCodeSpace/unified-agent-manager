package browser

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/chromedp/cdproto/browser"
	"github.com/chromedp/chromedp"
)

func TestTheOwnersTabsAreTidiedUp(t *testing.T) {
	b := startFake(t)
	b.tabs = []string{"mail", "jira", "mail2", "bank"}
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "two", "tab|bank"), false, "Page of bank")
	wants(t, do(t, f, "one", "tabs"), false, "1. Tab of mail (", "2. Tab of jira", "3. Tab of mail2")
	// The numbers stay those of the list while tabs close.
	wants(t, do(t, f, "one", "close|1", "close|3", "show|2"), false, "Closed: Tab of mail\nClosed: Tab of mail2\nIn front now: Tab of jira")
	if got := b.open(); !slices.Equal(got, []string{"jira", "bank"}) {
		t.Errorf("open are %q", got)
	}
	wants(t, do(t, f, "one", "close|3"), true, "this tab was closed")
	wants(t, do(t, f, "one", "close|bank"), true, "no open tab has this title") // a different thread uses it
	wants(t, do(t, f, "one", "show|bank"), true, "no open tab has this title")

	// The tab that the thread is in: the next steps do not land in a different one.
	wants(t, do(t, f, "one", "tab|jira", "close|jira", "tabs"), false, "Closed: Tab of jira", "Open tabs of the owner:\nnone")
	wants(t, do(t, f, "one", "read"), false, "Page of tab1")
	wants(t, do(t, f, "one", "tabs"), false, "none")

	// A tab that does not go away.
	b.set(func() { b.tabs = append(b.tabs, "slow") })
	b.set(func() { b.broken = "Page.close" })
	wants(t, do(t, f, "one", "close|slow", "tabs"), true, "Step 1 of 2 failed (close slow)")
	b.set(func() { b.tabs, b.broken = append(b.tabs, "slow"), "Target.activateTarget" })
	wants(t, do(t, f, "one", "show|slow"), true, "broken")
}

func TestAWindowTakesWebPagesOnly(t *testing.T) {
	b := startFake(t)
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "one", "window||https://a.example\nfile:///etc/passwd"), true, "step 1: open takes an address that starts with http")
	wants(t, do(t, f, "one", "window||"+strings.Repeat("a.example\n", 31)), true, "at most 30 pages")
	if b.dials != 0 {
		t.Error("a wrong step connected")
	}
	wants(t, do(t, f, "one", "window||a.example\n\n b.example \n"), false, "Open in a new window: 2 pages")
	f.ThreadEnded("one")
	if got := b.open(); len(got) != 3 {
		t.Errorf("the owner's pages did not stay open: %q", got)
	}
	b.set(func() { b.broken = "Target.createTarget" })
	wants(t, do(t, f, "one", "window||a.example"), true, "0 of 1 pages are open: broken")
}

func TestRealTabsAreTidiedUp(t *testing.T) {
	t.Parallel()
	site := startSite(t)
	f := newFeature(t, newCore(startChrome(t)))
	f.grace = 5 * time.Second
	wants(t, do(t, f, "one", "open||"+site+"/"), false, "# Kit")
	twice, once := ownersTab(t, f, site+"/popup"), ownersTab(t, f, site+"/popup")
	ownersTab(t, f, site+"/second")
	wants(t, do(t, f, "one", "tab|Second", "fill|Text|not saved", "open||"+site+"/"), false, "# Kit")

	list := do(t, f, "one", "tabs").Text
	number := strings.TrimSpace(strings.Split(list[strings.LastIndex(list[:strings.LastIndex(list, "Sign in (")], "\n"):], ".")[0])
	r := do(t, f, "one", "close|"+number)
	wants(t, r, false, "Closed: Sign in")
	pages := func() string {
		t.Helper()
		return do(t, f, "one", "tabs").Text
	}
	if text := pages(); strings.Count(text, "Sign in (") != 1 {
		t.Errorf("not one of the two (%s, %s) is left: %s", twice, once, text)
	}

	// The page objects, so the tab and its text stay.
	wants(t, do(t, f, "one", "close|Second"), true, `the tab "Second" stays open`, "not saved")
	wants(t, do(t, f, "one", "tab|Second"), false, "textbox Text = not saved]")

	// All pages of the step are in one window, and not in that of the others.
	wants(t, do(t, f, "one", "window||"+site+"/long\n"+site+"/frame\n"+site+"/popup"), false, "Open in a new window: 3 pages")
	time.Sleep(300 * time.Millisecond)
	all, err := chromedp.Targets(f.link.root)
	if err != nil {
		t.Fatal(err)
	}
	windows := map[string][]browser.WindowID{}
	for _, i := range all {
		if i.Type != "page" {
			continue
		}
		w, err := chromedp.CallBrowser(f.link.root, browser.GetWindowForTarget, browser.GetWindowForTargetParams{TargetID: i.TargetID})
		if err != nil {
			t.Fatal(err)
		}
		at := strings.TrimPrefix(i.URL, site)
		windows[at] = append(windows[at], w.WindowID)
	}
	t.Log(windows)
	if w := windows["/long"][0]; w == windows["/second"][0] || w != windows["/frame"][0] || !slices.Contains(windows["/popup"], w) {
		t.Errorf("the windows of the pages: %v", windows)
	}
	wants(t, do(t, f, "one", "show|Second"), false, "In front now: Second")
}
