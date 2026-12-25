package browser

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// The Chrome on the server, with the program that is here: each Thread has its
// own tab, sign-in and popups, and nothing stays at the end.
func TestRealServerBrowser(t *testing.T) {
	t.Parallel()
	if findChrome() == "" {
		t.Skip("no Chrome or Chromium here")
	}
	site := startSite(t)
	core := newCore(0)
	dir := filepath.Join(t.TempDir(), "profile")
	f := NewServer(core, dir)
	check := func(id string, failed bool, steps string, texts ...string) string {
		t.Helper()
		res := do(t, f, id, strings.Split(strings.ReplaceAll(steps, "SITE", site), "; ")...)
		wants(t, res, failed, texts...)
		return res.Text
	}
	first := do(t, f, "one", "open||"+site+"/")
	if first.Failed && strings.Contains(first.Text, errNoSandbox.Error()) {
		t.Skip("Chrome has no sandbox here")
	}
	wants(t, first, false, "Kit ("+site+"/)", "Count 0")
	check("one", false, "fill|Chat|ho; press|Chat|Enter; click|Count up", "said:ho", "Count 1")
	check("two", false, "open||SITE/second; fill|Text|mine", "textbox Text = mine]")
	if text := check("two", false, "tabs", "1. Second ("); strings.Contains(text, "Kit") {
		t.Errorf("a tab of the other Thread: %s", text)
	}
	check("one", false, "click|Sign in", "You are in it now", "Sign in here")
	check("one", false, "tabs", "Kit (", "Sign in (")
	check("one", false, "tab|Kit; reload", "Count 0", "[s")
	check("one", false, "tab|Sign in; click|Finish", "You are in your earlier tab now: Kit (")
	if len(do(t, f, "one", "screenshot").Images) != 1 {
		t.Error("no screenshot")
	}
	if s := serverState(t, f); !s.Runs || s.Tabs != 2 || s.Program == "" || s.Version == "" {
		t.Errorf("the state is %+v", s)
	}
	f.ThreadEnded("two")
	eventually(t, "the tab ends", func() bool { return serverState(t, f).Tabs == 1 })

	f.Stop()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	f.Wait(ctx)
	if _, err := os.Stat(dir); err == nil {
		t.Error("the profile stays")
	}
	eventually(t, "no process stays", func() bool {
		return exec.CommandContext(ctx, "pgrep", "-f", "--", "--user-data-dir="+dir).Run() != nil
	})
}

// Two Threads use the real playwright-cli in one folder and in different ones:
// each has its own session, and Chrome is the one that is there.
func TestRealPlaywrightCLI(t *testing.T) {
	t.Parallel()
	if _, err := exec.LookPath("playwright-cli"); err != nil || findChrome() == "" {
		t.Skip("no playwright-cli or no Chrome here")
	}
	site := startSite(t)
	f := NewServer(newCore(0), filepath.Join(t.TempDir(), "profile"))
	defer func() { f.Stop(); f.Wait(t.Context()) }()
	same, other := t.TempDir(), t.TempDir()
	// The first part of an id is the name, so it must differ from run to run: the
	// sessions of other runs can still be there.
	now := fmt.Sprintf("%07x", time.Now().UnixNano()/1e6&0xfffffff)
	ids := []string{"a" + now, "b" + now, "c" + now}
	folders := []string{same, same, other}
	run := func(i int, command string) string {
		t.Helper()
		res := do(t, f, ids[i], "cli")
		if strings.Contains(res.Text, errNoSandbox.Error()) {
			t.Skip("Chrome has no sandbox here")
		}
		wants(t, res, false, "PLAYWRIGHT_CLI_SESSION=")
		cmd := exec.CommandContext(t.Context(), "bash", "-c", strings.Split(res.Text, "\n")[1]+" playwright-cli "+command) //nolint:gosec // the test's own
		cmd.Dir = folders[i]
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Logf("%s: %v", command, err)
		}
		return string(out)
	}
	for i, page := range []string{"/second", "/popup", "/frame"} {
		run(i, "open "+site+page)
		run(i, "cookie-set who thread"+ids[i])
	}
	titles := []string{"Second", "Sign in", "Inner"}
	see := func(i int) {
		t.Helper()
		if tabs := run(i, "tab-list"); strings.Count(tabs, site) != 1 || !strings.Contains(tabs, "["+titles[i]+"]") {
			t.Errorf("thread %d sees %s", i, tabs)
		}
		if who := run(i, "cookie-get who"); !strings.Contains(who, "thread"+ids[i]) {
			t.Errorf("thread %d has the cookie %s", i, who)
		}
	}
	for i := range ids {
		see(i)
	}
	if s := serverState(t, f); s.Tabs != 3 {
		t.Errorf("the state is %+v", s)
	}
	run(0, "close")
	see(1)
	see(2)
	run(1, "close")
	run(2, "close")
	eventually(t, "all sessions closed", func() bool { return serverState(t, f).Tabs == 0 })
}

// A Chromium that cannot make its sandbox here starts only with the owner's setting.
func TestRealChromiumWithoutItsSandbox(t *testing.T) {
	t.Parallel()
	cache, _ := os.UserCacheDir()
	found, _ := filepath.Glob(filepath.Join(cache, "ms-playwright", "chromium-*", "chrome-*", "chrome"))
	if len(found) == 0 {
		t.Skip("Playwright has downloaded no Chromium here")
	}
	site, core := startSite(t), newCore(0)
	f := NewServer(core, filepath.Join(t.TempDir(), "profile"))
	defer func() { f.Stop(); f.Wait(t.Context()) }()
	f.server.find = func() string { return found[0] }
	res := do(t, f, "one", "open||"+site+"/second")
	if !res.Failed {
		t.Skip("it can make its sandbox here")
	}
	wants(t, res, true, errNoSandbox.Error())
	if s := serverState(t, f); s.Problem != problemSandbox {
		t.Fatalf("the state is %+v", s)
	}
	core.mu.Lock()
	core.noBox = true
	core.mu.Unlock()
	f.SettingsChanged(true, false)
	wants(t, do(t, f, "one", "open||"+site+"/second", "fill|Text|mine"), false, "textbox Text = mine]")
	core.mu.Lock()
	core.noBox = false
	core.mu.Unlock()
	f.SettingsChanged(true, false)
	if serverState(t, f).Runs {
		t.Error("it runs on without its sandbox")
	}
	wants(t, do(t, f, "one", "open||"+site+"/second"), true, errNoSandbox.Error())
}

// The browsers of one Thread, with the owner's one real too: the click for the
// one that was turned off does nothing in the other one. A call that is stopped
// at any moment of its start leaves no tab.
func TestRealRefsAndStops(t *testing.T) {
	t.Parallel()
	if findChrome() == "" {
		t.Skip("no Chrome or Chromium here")
	}
	site := startSite(t)
	owner := newFeature(t, newCore(startChrome(t)))
	owner.grace = 5 * time.Second
	server := NewServer(newCore(0), filepath.Join(t.TempDir(), "profile"))
	defer func() { server.Stop(); server.Wait(t.Context()) }()
	both := Offer{Owner: true, Server: true}
	call := func(o Offer, browser string, steps ...string) agentapi.HostToolResult {
		c := toolCall("one", steps...)
		c.Arguments = append([]byte(`{"browser":"`+browser+`",`), c.Arguments[1:]...)
		return o.Call(t.Context(), owner, server, "one", c)
	}
	res := call(both, "", "open||"+site+"/frame")
	if strings.Contains(res.Text, errNoSandbox.Error()) {
		t.Skip("Chrome has no sandbox here")
	}
	wants(t, res, false, "[s1 button Count up]", "Count 0")
	wants(t, call(both, "owner", "open||"+site+"/frame"), false, "[e1 button Count up]", "Count 0")
	server.SettingsChanged(false, true)
	wants(t, call(Offer{Owner: true}, "", "click|s1"), true, "s1 is a control in the browser on the server")
	wants(t, call(both, "owner", "read"), false, "Count 0")
	wants(t, call(both, "", "open||"+site+"/frame"), false, "You are in a different tab now", "Count 0")
	wants(t, call(both, "", "click|e1"), true, "e1 is a control in the owner's browser")

	for i := range 12 {
		ctx, cancel := context.WithTimeout(t.Context(), time.Duration(i)*4*time.Millisecond)
		server.Call(ctx, "two", toolCall("two", "read"))
		cancel()
		wants(t, server.Call(t.Context(), "two", toolCall("two", "open||"+site+"/second")), false, "Second page")
		time.Sleep(20 * time.Millisecond)
		wants(t, do(t, server, "two", "read"), false, "Second page")
		server.ThreadEnded("two")
	}
	eventually(t, "only the tab of the first Thread", func() bool { return serverState(t, server).Tabs == 1 })
}
