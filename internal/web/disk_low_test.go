package web

import (
	"cmp"
	"context"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	testMB = 1 << 20
	testGB = 1 << 30
)

// fakeDisks are the host's disks: disk 1 has the settings, and a folder is on
// it unless on says otherwise. Each is 500 GB with free bytes left; one that
// is down cannot be read.
type fakeDisks struct {
	mu   sync.Mutex
	on   func(dir string) uint64
	free map[uint64]uint64
	down map[uint64]bool
}

func (d *fakeDisks) read(dir string) (diskReading, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	disk := uint64(1)
	if d.on != nil {
		disk = d.on(dir)
	}
	free := d.free[disk]
	return diskReading{disk: disk, space: DiskInfo{FreeBytes: free, TotalBytes: 500 * testGB, Low: free < 50*testGB}}, !d.down[disk]
}

func (d *fakeDisks) set(disk, free uint64) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.free[disk] = free
}

func (d *fakeDisks) fail(disk uint64, down bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.down[disk] = down
}

// diskHost is a service on fake disks with one subscribed browser, started
// again on the same data by restart.
type diskHost struct {
	*Manager
	st    *store.Store
	disks *fakeDisks
	// first is diskWatch.first; 0 leaves every read to the test.
	first time.Duration

	browser *pushReceiver
	srv     *httptest.Server
	mu      sync.Mutex
	bodies  [][]byte
	// onPush, when set, runs while the push service has a notice.
	onPush func()
}

func newDiskHost(t *testing.T, free uint64) *diskHost {
	t.Helper()
	h := &diskHost{st: openTestStore(t), browser: newPushReceiver(t),
		disks: &fakeDisks{free: map[uint64]uint64{1: free, 2: 200 * testGB}, down: map[uint64]bool{}}}
	h.srv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		h.mu.Lock()
		h.bodies = append(h.bodies, body)
		onPush := h.onPush
		h.mu.Unlock()
		if onPush != nil {
			onPush()
		}
		w.WriteHeader(http.StatusCreated)
	}))
	t.Cleanup(h.srv.Close)
	h.start(t)
	_, err := h.push.publicKey()
	noErr(t, err)
	noErr(t, h.push.subscribe(t.Context(), pushSubscription{Subscription: h.browser.subscription(h.srv.URL + "/live")}))
	return h
}

func (h *diskHost) start(t *testing.T) {
	t.Helper()
	m := NewManager(h.st, []agentapi.Provider{agenttest.NewProvider("fake", allCaps)})
	m.disk.read, m.disk.first = h.disks.read, cmp.Or(h.first, time.Hour)
	m.push.client = h.srv.Client()
	noErr(t, m.Start(context.Background()))
	t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
	h.Manager = m
}

func (h *diskHost) restart(t *testing.T) {
	t.Helper()
	noErr(t, h.Shutdown(context.Background()))
	h.start(t)
}

// at is the line and the pushes so far, after a check with free bytes
// left on disk. The check has sent its notices when it returns.
func (h *diskHost) at(disk, free uint64) (*DiskLow, []string) {
	h.disks.set(disk, free)
	return h.check()
}

func (h *diskHost) check() (*DiskLow, []string) {
	h.checkDiskSpace()
	h.Manager.mu.Lock()
	low := h.diskLow
	h.Manager.mu.Unlock()
	h.mu.Lock()
	defer h.mu.Unlock()
	return low, make([]string, len(h.bodies))
}

func (h *diskHost) pushed(t *testing.T, i int) pushPayload {
	t.Helper()
	h.mu.Lock()
	defer h.mu.Unlock()
	var payload pushPayload
	noErr(t, json.Unmarshal(h.browser.decrypt(t, h.bodies[i]), &payload))
	return payload
}

func stateOf(low *DiskLow) string {
	if low == nil {
		return healthOK
	}
	return low.State
}

// The line is an alarm: a disk has to be short in its share and in bytes. One
// that warned, and one that was full, has to leave the limit behind it.
func TestLowDiskLimits(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		free, total uint64
		was, want   string
	}{
		{9 * testGB, 500 * testGB, "", healthLook},
		{40 * testGB, 500 * testGB, "", healthOK}, // 8%, which Health asks to look at
		{10 * testGB, 500 * testGB, "", healthOK},
		{9 * testGB, 60 * testGB, "", healthOK}, // 15%
		{100*testMB - 1, 500 * testGB, "", healthBroken},
		{100 * testMB, 500 * testGB, "", healthLook},
		// Around the limits.
		{11 * testGB, 500 * testGB, healthLook, healthLook},
		{12 * testGB, 500 * testGB, healthLook, healthOK},
		{11 * testGB, 100 * testGB, healthLook, healthLook},
		{6 * testGB, 50 * testGB, healthLook, healthOK}, // 12%
		{150 * testMB, 500 * testGB, healthBroken, healthBroken},
		{200 * testMB, 500 * testGB, healthBroken, healthLook},
		{11 * testGB, 500 * testGB, healthBroken, healthLook},
	} {
		space := DiskInfo{FreeBytes: tc.free, TotalBytes: tc.total, Low: tc.free*10 < tc.total}
		if got := lowState(space, tc.was); got != tc.want {
			t.Errorf("%s of %s after %q = %s, want %s", sizeText(int64(tc.free)), sizeText(int64(tc.total)), tc.was, got, tc.want)
		}
	}
	// Health keeps its own rule.
	if c := diskCheck("settings", diskState{space: &DiskInfo{FreeBytes: 40 * testGB, TotalBytes: 500 * testGB, Low: true}}); c.State != healthLook {
		t.Errorf("Health at 8%% = %+v", c)
	}
}

// Every page is told while a disk is nearly full, with the space left, and
// told again when there is space; a page that opens later learns it with its
// snapshot. Nothing is sent while nothing the line shows changed, nor for a
// value that moves around the limit.
func TestDiskLowIsToldUntilThereIsSpace(t *testing.T) {
	t.Parallel()
	h := newDiskHost(t, 200*testGB)
	h.check()
	sub, snapshot, err := h.Subscribe("")
	noErr(t, err)
	defer h.Unsubscribe(sub)
	if strings.Contains(string(snapshot), "disk_low") {
		t.Fatalf("a snapshot with space = %s", snapshot)
	}
	next := func() *DiskLow {
		t.Helper()
		var low *DiskLow
		if f := frameOf(t, sub, "disk_status"); f.data["disk_low"] != nil {
			decodeField(t, f, "disk_low", &low)
		}
		return low
	}
	h.at(1, 1900*testMB)
	if low := next(); low == nil || *low != (DiskLow{Of: "settings and worktrees", State: healthLook, FreeBytes: 1900 * testMB}) {
		t.Fatalf("low = %+v", low)
	}
	later, snapshot, err := h.Subscribe("")
	noErr(t, err)
	h.Unsubscribe(later)
	var got DiskLow
	decodeField(t, parseFrame(t, snapshot), "disk_low", &got)
	if got.State != healthLook || got.FreeBytes != 1900*testMB {
		t.Fatalf("snapshot = %+v", got)
	}
	// A few bytes less read the same: the next frame is the next value's.
	h.at(1, 1900*testMB-4096)
	for _, free := range []uint64{9 * testGB, 11 * testGB, 9*testGB + 512*testMB} {
		h.at(1, free)
		if low := next(); low == nil || low.State != healthLook || low.FreeBytes != free {
			t.Fatalf("around the limit = %+v", low)
		}
	}
	h.at(1, 200*testGB)
	if low := next(); low != nil {
		t.Fatalf("with space again = %+v", low)
	}
}

// A full disk sends one notice. It does not come again at the next reads,
// around the limit, while the disk is only nearly full, or after a restart:
// only once there was space.
func TestFullDiskIsPushedOnceUntilThereIsSpace(t *testing.T) {
	t.Parallel()
	h := newDiskHost(t, 200*testGB)
	sub, _, err := h.Subscribe("")
	noErr(t, err)
	defer h.Unsubscribe(sub)
	h.at(1, 2*testGB)
	h.at(1, 90*testMB)
	var key, kind string
	f := frameOf(t, sub, "notify")
	decodeField(t, f, "key", &key)
	decodeField(t, f, "kind", &kind)
	p := h.pushed(t, 0)
	if kind != noticeDisk || p.Kind != noticeDisk || p.Key != key || p.Title != "Disk nearly full: 90 MB left" || strings.Contains(p.Title+p.Body, "/") {
		t.Fatalf("push = %+v, page kind %q key %q", p, kind, key)
	}
	for _, free := range []uint64{80 * testMB, 150 * testMB, 95 * testMB, 2 * testGB, 11 * testGB, 70 * testMB} {
		if _, sent := h.at(1, free); len(sent) != 1 {
			t.Fatalf("pushes at %s = %d, want 1", sizeText(int64(free)), len(sent))
		}
	}
	// Restarts at each side of the limit: every check after one has sent what it would.
	for _, free := range []uint64{60 * testMB, 150 * testMB, 60 * testMB} {
		h.disks.set(1, free)
		h.restart(t)
		if low, sent := h.check(); len(sent) != 1 || stateOf(low) != healthBroken {
			t.Fatalf("after a restart at %s = %+v, %d pushes, want the full state and 1", sizeText(int64(free)), low, len(sent))
		}
	}
	if low, sent := h.at(1, 200*testGB); low != nil || len(sent) != 1 {
		t.Fatalf("with space = %+v, %d pushes", low, len(sent))
	}
	if _, sent := h.at(1, 50*testMB); len(sent) != 2 {
		t.Fatalf("pushes after there was space = %d, want 2", len(sent))
	}
}

// A folder that cannot be read says nothing: the line and the record stay,
// also after a restart, when nothing is known of it.
func TestDiskThatCannotBeReadKeepsItsState(t *testing.T) {
	t.Parallel()
	h := newDiskHost(t, 200*testGB)
	h.at(1, 90*testMB)
	h.disks.fail(1, true)
	h.disks.set(1, 200*testGB) // what a read of its parent could say
	if low, _ := h.check(); stateOf(low) != healthBroken || low.FreeBytes != 90*testMB {
		t.Fatalf("unreadable = %+v", low)
	}
	h.restart(t)
	if low, _ := h.check(); low != nil {
		t.Fatalf("a disk never read warns: %+v", low)
	}
	h.disks.fail(1, false)
	if low, sent := h.at(1, 80*testMB); stateOf(low) != healthBroken || len(sent) != 1 {
		t.Fatalf("read again = %+v, %d pushes, want 1", low, len(sent))
	}

	// On the host: a folder to come is on its nearest parent's disk; one that
	// is there and does not answer, or whose disk went away, is not.
	dir := t.TempDir()
	if r, ok := readFolderDisk(filepath.Join(dir, "a", "b")); !ok || !r.missing || r.space.TotalBytes == 0 {
		t.Fatalf("a folder to come = %+v, %v", r, ok)
	}
	if r, ok := readFolderDisk(dir); !ok || r.missing {
		t.Fatalf("a folder = %+v, %v", r, ok)
	}
	if _, ok := readFolderDisk(filepath.Join(dir, "x\x00y")); ok {
		t.Fatal("a path that cannot be read took its parent's disk")
	}
	gone := false
	w := diskWatch{read: func(dir string) (diskReading, bool) {
		switch {
		case dir == "/settings", gone:
			return diskReading{disk: 1, missing: gone && dir != "/settings", space: DiskInfo{FreeBytes: 200 * testGB, TotalBytes: 500 * testGB}}, true
		}
		return diskReading{disk: 2, space: DiskInfo{FreeBytes: 3 * testGB, TotalBytes: 500 * testGB}}, true
	}}
	w.look("/settings", []string{"/mnt/worktrees"}, nil)
	gone = true
	if found := w.look("/settings", []string{"/mnt/worktrees"}, nil); stateOf(found.line) != healthLook || slices.Contains(found.space, diskWorktrees) {
		t.Fatalf("a disk that went away = %+v", found)
	}
}

// After a stop nothing is read or recorded, and a notice the stop cut is not
// recorded as sent: the next start sends it.
func TestStopKeepsTheFullDiskNotice(t *testing.T) {
	t.Parallel()
	h := newDiskHost(t, 200*testGB)
	h.check()
	m := h.Manager
	h.mu.Lock()
	h.onPush = func() { m.cancel() }
	h.mu.Unlock()
	h.at(1, 90*testMB)
	if told := h.push.fullDisks(); len(told) != 0 {
		t.Fatalf("a notice that a stop cut is recorded: %q", told)
	}
	h.mu.Lock()
	h.onPush = nil
	h.mu.Unlock()
	h.restart(t)
	if _, sent := h.check(); len(sent) != 2 {
		t.Fatalf("pushes after the restart = %d, want the cut one's again", len(sent))
	}
	if told := h.push.fullDisks(); !slices.Equal(told, []string{diskSettings}) {
		t.Fatalf("recorded = %q", told)
	}
	noErr(t, h.Shutdown(context.Background()))
	if _, sent := h.at(1, 200*testGB); len(sent) != 2 || !slices.Equal(h.push.fullDisks(), []string{diskSettings}) {
		t.Fatalf("a check after the stop changed the record: %q", h.push.fullDisks())
	}
}

// Each full disk has its own notice and its own record.
func TestSecondFullDiskHasItsOwnNotice(t *testing.T) {
	t.Parallel()
	h := newDiskHost(t, 200*testGB)
	h.disks.mu.Lock()
	h.disks.on = func(dir string) uint64 {
		if filepath.Base(dir) == feature.WorktreesFolder {
			return 2
		}
		return 1
	}
	h.disks.mu.Unlock()
	addProject(t, h.Manager, t.TempDir())
	if low, sent := h.at(1, 90*testMB); low == nil || low.Of != diskSettings || len(sent) != 1 {
		t.Fatalf("the first = %+v, %d pushes", low, len(sent))
	}
	h.restart(t)
	if _, sent := h.at(2, 80*testMB); len(sent) != 2 {
		t.Fatalf("pushes with both full = %d, want 2", len(sent))
	}
	first, second := h.pushed(t, 0), h.pushed(t, 1)
	if first.Task == second.Task || !strings.Contains(second.Title, "80 MB") || !strings.Contains(second.Body, "It holds the worktrees.") {
		t.Fatalf("pushes = %+v and %+v", first, second)
	}
	// One has space again: the other one's record stays.
	h.at(2, 200*testGB)
	if told := h.push.fullDisks(); !slices.Equal(told, []string{diskSettings}) {
		t.Fatalf("recorded = %q", told)
	}
	if _, sent := h.at(2, 80*testMB); len(sent) != 3 {
		t.Fatalf("pushes = %d, want 3", len(sent))
	}
}

// A record from before the disks had names stands for both, and is written
// with names once one of them has space.
func TestOldFullDiskRecordLoads(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), pushFileName)
	noErr(t, os.WriteFile(path, []byte(`{"public_key":"a","private_key":"b","disk_full":true}`), 0o600))
	if told := (&pushStore{path: path}).fullDisks(); !slices.Equal(told, []string{diskSettings, diskWorktrees}) {
		t.Fatalf("loaded = %q", told)
	}
	(&pushStore{path: path}).setFullDisks([]string{diskSettings})
	p := &pushStore{path: path}
	if told := p.fullDisks(); !slices.Equal(told, []string{diskSettings}) || p.file.PublicKey != "a" {
		t.Fatalf("written = %q, key %q", told, p.file.PublicKey)
	}
	// A file that cannot be written: the record stands until the next start.
	blocked := filepath.Join(t.TempDir(), "file")
	noErr(t, os.WriteFile(blocked, nil, 0o600))
	p = &pushStore{path: filepath.Join(blocked, pushFileName), loaded: true}
	p.setFullDisks([]string{diskWorktrees})
	if told := p.fullDisks(); !slices.Equal(told, []string{diskWorktrees}) {
		t.Fatalf("not written = %q", told)
	}
}

// A damaged web-push.json stops no notice to the web address of the alerts:
// it gets each full disk once, and the file stays as it is.
func TestFullDiskGoesToTheWebAddressWithADamagedPushFile(t *testing.T) {
	t.Parallel()
	arrived := make(chan string, 10)
	target := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		arrived <- string(body)
	}))
	defer target.Close()
	h := newDiskHost(t, 200*testGB)
	noErr(t, core{h.Manager}.ChangeAlerts(func(a *store.WebAlerts) error {
		*a = store.WebAlerts{On: true, URL: target.URL}
		return nil
	}))
	noErr(t, os.WriteFile(h.push.path, []byte("{"), 0o600))
	h.restart(t)
	h.at(1, 90*testMB)
	h.at(1, 80*testMB)
	h.at(1, 200*testGB)
	h.at(1, 70*testMB)
	for _, want := range []string{"90 MB left", "70 MB left"} {
		select {
		case got := <-arrived:
			if !strings.Contains(got, want) {
				t.Fatalf("alert = %s, want %q", got, want)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("no alert with %q", want)
		}
	}
	if data, err := os.ReadFile(h.push.path); err != nil || string(data) != "{" {
		t.Fatalf("the damaged file is now %q, %v", data, err)
	}
}

// The line names the disk that needs the owner: the worse one, and at the
// same state the one that saves go to. The disk of the settings is also that
// of the worktrees when one worktree folder is on it.
func TestDiskLowNamesTheWorseDisk(t *testing.T) {
	t.Parallel()
	const settings, here, there, more = "/settings", "/here/worktrees", "/there/worktrees", "/more/worktrees"
	disk := map[string]uint64{settings: 1, here: 1, there: 2, more: 3}
	for name, tc := range map[string]struct {
		free  map[uint64]uint64
		trees []string
		want  *DiskLow
	}{
		"space on each":          {map[uint64]uint64{1: 200 * testGB, 2: 200 * testGB}, []string{there}, nil},
		"one disk":               {map[uint64]uint64{1: 3 * testGB}, []string{here}, &DiskLow{"settings and worktrees", healthLook, 3 * testGB}},
		"no worktrees":           {map[uint64]uint64{1: 3 * testGB}, nil, &DiskLow{"settings and worktrees", healthLook, 3 * testGB}},
		"worktrees on each":      {map[uint64]uint64{1: 3 * testGB, 2: 200 * testGB}, []string{there, here}, &DiskLow{"settings and worktrees", healthLook, 3 * testGB}},
		"the worktrees":          {map[uint64]uint64{1: 200 * testGB, 2: 3 * testGB}, []string{there}, &DiskLow{"worktrees", healthLook, 3 * testGB}},
		"the settings":           {map[uint64]uint64{1: 3 * testGB, 2: 200 * testGB}, []string{there}, &DiskLow{"settings", healthLook, 3 * testGB}},
		"both look":              {map[uint64]uint64{1: 3 * testGB, 2: 2 * testGB}, []string{there}, &DiskLow{"settings", healthLook, 3 * testGB}},
		"the worktrees are full": {map[uint64]uint64{1: 3 * testGB, 2: 20 * testMB}, []string{there}, &DiskLow{"worktrees", healthBroken, 20 * testMB}},
		"two worktree disks":     {map[uint64]uint64{1: 200 * testGB, 2: 3 * testGB, 3: 2 * testGB}, []string{there, more}, &DiskLow{"worktrees", healthLook, 2 * testGB}},
	} {
		disks := &fakeDisks{on: func(dir string) uint64 { return disk[dir] }, free: tc.free, down: map[uint64]bool{}}
		w := diskWatch{read: disks.read}
		got := w.look(settings, tc.trees, nil).line
		if (got == nil) != (tc.want == nil) || got != nil && *got != *tc.want {
			t.Errorf("%s = %+v, want %+v", name, got, tc.want)
		}
	}
}

// A visible page shows the line, whatever it is on: no notice goes, then or
// later. A hidden one gets it.
func TestNoFullDiskNoticeWhileAPageIsVisible(t *testing.T) {
	t.Parallel()
	h := newDiskHost(t, 200*testGB)
	srv, err := NewServer(ServerConfig{Manager: h.Manager, Token: testToken, Version: "v1"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: h.Manager}
	auth := withCookie(ts)
	sub, _, err := h.Subscribe("")
	noErr(t, err)
	defer h.Unsubscribe(sub)
	h.notePage(sub, "page-1")
	show := func(body string) {
		t.Helper()
		ts.want(t, http.StatusNoContent, http.MethodPost, "/api/viewing", body, auth)
	}
	show(`{"page":"page-1","task":"","visible":true}`)
	if low, sent := h.at(1, 90*testMB); stateOf(low) != healthBroken || len(sent) != 0 || len(notices(t, sub)) != 0 {
		t.Fatalf("with a visible page = %+v, %d pushes", low, len(sent))
	}
	show(`{"page":"page-1","task":"","visible":false}`)
	if _, sent := h.check(); len(sent) != 0 {
		t.Fatalf("pushes once it was hidden = %d, want 0", len(sent))
	}
	h.at(1, 200*testGB)
	if _, sent := h.at(1, 90*testMB); len(sent) != 1 || len(notices(t, sub)) != 1 {
		t.Fatalf("pushes with a hidden page = %d, want 1", len(sent))
	}
	// An older page names only the Task it shows.
	h.at(1, 200*testGB)
	show(`{"page":"page-1","task":"t1"}`)
	if _, sent := h.at(1, 90*testMB); len(sent) != 1 {
		t.Fatalf("pushes with an older visible page = %d, want 1", len(sent))
	}
}

// The service reads the space soon after its start and then about every 5
// minutes.
func TestDiskSpaceIsReadAfterTheStart(t *testing.T) {
	t.Parallel()
	if diskFirst > 2*time.Minute || diskEvery < time.Minute || diskEvery > 10*time.Minute {
		t.Fatalf("diskFirst = %v, diskEvery = %v", diskFirst, diskEvery)
	}
	h := newDiskHost(t, 3*testGB)
	h.first = time.Millisecond
	h.restart(t)
	waitUntil(t, "the first read", func() bool {
		h.Manager.mu.Lock()
		defer h.Manager.mu.Unlock()
		return stateOf(h.diskLow) == healthLook
	})
}

// The web address of the alerts gets a full disk once, also while a visible
// page shows the line. It has no path, and settings from before this kind send
// it.
func TestFullDiskGoesToTheWebAddress(t *testing.T) {
	t.Parallel()
	arrived := make(chan string, 10)
	target := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		arrived <- string(body)
	}))
	defer target.Close()
	h := newDiskHost(t, 200*testGB)
	h.setOwnAPI("127.0.0.1:8260", []string{"https://uam.example.com"})
	noErr(t, core{h.Manager}.ChangeAlerts(func(a *store.WebAlerts) error {
		*a = store.WebAlerts{On: true, URL: target.URL, Skip: []string{noticeFinished}}
		return nil
	}))
	noErr(t, h.features.start())
	sub, _, err := h.Subscribe("")
	noErr(t, err)
	defer h.Unsubscribe(sub)
	h.notePage(sub, "page-1")
	h.setVisible("page-1")

	for _, free := range []uint64{2 * testGB, 90 * testMB, 80 * testMB} {
		if _, sent := h.at(1, free); len(sent) != 0 {
			t.Fatalf("%d pushes with a visible page", len(sent))
		}
	}
	var got map[string]string
	noErr(t, json.Unmarshal([]byte(<-arrived), &got))
	want := map[string]string{"kind": "disk", "title": "Disk nearly full", "url": "https://uam.example.com/",
		"state": "90 MB left. It holds the settings and worktrees. When it is full, nothing is saved and threads stop."}
	if !strings.HasPrefix(got["key"], "disk-settings:disk:") {
		t.Fatalf("alert = %v", got)
	}
	delete(got, "key")
	if !maps.Equal(got, want) {
		t.Fatalf("alert = %v, want %v", got, want)
	}
	h.at(1, 200*testGB)
	h.at(1, 70*testMB)
	if body := <-arrived; !strings.Contains(body, "70 MB left") {
		t.Fatalf("the alert after there was space = %s", body)
	}
	if n := len(arrived); n != 0 {
		t.Fatalf("%d more alerts", n)
	}
}
