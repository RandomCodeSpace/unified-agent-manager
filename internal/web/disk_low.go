package web

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"syscall"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// A full disk stops every save and every Thread, and nobody opens Health
// before that. So the service reads the free space of the folders uam writes
// to, and every page shows one line while there is a real shortage. It holds
// and stops nothing.

const (
	// diskEvery is how often the free space is read, and diskFirst how long
	// after the start the first time.
	diskEvery = 5 * time.Minute
	diskFirst = time.Minute
	// The line is an alarm: it shows below lowDiskShare and below
	// lowDiskBytes, where Health asks for a look by the share alone.
	lowDiskBytes = 10 << 30
	// A disk that warned has space again only from one of these, and a full
	// one only from twice fullDisk: a value that moves around a limit brings
	// back no closed line and sends no second notice.
	enoughShare = 0.12
	enoughBytes = 12 << 30
	// noticeDisk is the kind of the notice of a disk with less than fullDisk
	// left.
	noticeDisk = "disk"
	// The disks a notice is recorded for: the one saves go to, and any other
	// one that has worktrees.
	diskSettings  = "settings"
	diskWorktrees = "worktrees"
)

// DiskLow is the disk that is nearly full, for the line over every page.
type DiskLow struct {
	// Of is what uam keeps on it: settings, worktrees or both.
	Of string `json:"of"`
	// State is healthLook, or healthBroken below fullDisk.
	State     string `json:"state"`
	FreeBytes uint64 `json:"free_bytes"`
}

// diskReading is what a folder's disk had left, and the state that left it in.
type diskReading struct {
	// disk is the filesystem's identity.
	disk  uint64
	space DiskInfo
	// missing: the folder is not there, so this is its nearest parent's disk.
	missing bool
	state   string
}

// diskWatch is what the check remembers of each folder. mu runs one check at
// a time.
type diskWatch struct {
	mu sync.Mutex
	// read reads a folder's disk, false when it cannot, and first is
	// diskFirst (tests set both before Start).
	read  func(dir string) (diskReading, bool)
	first time.Duration
	last  map[string]diskReading
}

// readFolderDisk is diskWatch.read. A folder that is there but does not
// answer cannot be read: its parent may be on another disk.
func readFolderDisk(dir string) (diskReading, bool) {
	at := dir
	for {
		fi, err := os.Stat(at)
		if err == nil {
			st, ok := fi.Sys().(*syscall.Stat_t)
			space, err := statDisk(at)
			if !ok || err != nil || space == nil {
				return diskReading{}, false
			}
			return diskReading{disk: uint64(st.Dev), space: *space, missing: at != dir}, true // #nosec G115 -- an identity, int32 on macOS.
		}
		parent := filepath.Dir(at)
		if !errors.Is(err, fs.ErrNotExist) || parent == at {
			return diskReading{}, false
		}
		at = parent
	}
}

// lowState is the state of a disk with space left that was in state was.
func lowState(space DiskInfo, was string) string {
	full, share, bytes := uint64(fullDisk), lowDiskShare, uint64(lowDiskBytes)
	if was == healthLook || was == healthBroken {
		share, bytes = enoughShare, enoughBytes
	}
	if was == healthBroken {
		full *= 2
	}
	switch {
	case space.FreeBytes < full:
		return healthBroken
	case space.FreeBytes < bytes && float64(space.FreeBytes) < share*float64(space.TotalBytes):
		return healthLook
	}
	return healthOK
}

// diskStates is what one look at the disks found.
type diskStates struct {
	// line is the disk to warn about, nil while each has space: the one in
	// the worse state, and of two in the same the one saves go to.
	line *DiskLow
	// full are the full disks, and space those known to have space, by
	// diskSettings and diskWorktrees. A disk that cannot be read is in
	// neither, unless what it had before says so.
	full  map[string]*DiskLow
	space []string
}

// look reads the disks of data and of trees. A folder that cannot be read
// says nothing: what it had before stands. told are the disks whose full
// notice went, so how they were before a restart.
func (w *diskWatch) look(data string, trees, told []string) diskStates {
	worst := map[string]*DiskLow{}
	unknown := map[string]bool{}
	next := map[string]diskReading{}
	both := len(trees) == 0
	for i, dir := range slices.Insert(slices.Clone(trees), 0, data) {
		was, known := w.last[dir]
		got, ok := w.read(dir)
		if !ok || known && got.missing && got.disk != was.disk {
			// It does not answer, or its disk went away and this is another.
			got, ok = was, false
		}
		name := diskSettings
		if i > 0 && (!ok && !known || got.disk != next[data].disk) {
			name = diskWorktrees
		}
		if !ok && !known {
			unknown[name] = true
			continue
		}
		both = both || i > 0 && name == diskSettings
		if ok {
			before := was.state
			if !known && slices.Contains(told, name) {
				before = healthBroken
			}
			got.state = lowState(got.space, before)
		}
		next[dir] = got
		if low := (&DiskLow{Of: name, State: got.state, FreeBytes: got.space.FreeBytes}); low.worse(worst[name]) {
			worst[name] = low
		}
	}
	w.last = next
	if low := worst[diskSettings]; low != nil && both {
		low.Of = "settings and worktrees"
	}
	out := diskStates{full: map[string]*DiskLow{}}
	for _, name := range []string{diskSettings, diskWorktrees} {
		low := worst[name]
		switch {
		case low == nil:
			if !unknown[name] {
				out.space = append(out.space, name)
			}
			continue
		case low.State == healthBroken:
			out.full[name] = low
		}
		if out.line == nil || low.State == healthBroken && out.line.State != healthBroken {
			out.line = low
		}
	}
	return out
}

// worse reports whether d, a folder's disk, needs the owner more than other.
func (d *DiskLow) worse(other *DiskLow) bool {
	switch {
	case d.State == healthOK:
		return false
	case other == nil || d.State != other.State:
		return other == nil || d.State == healthBroken
	}
	return d.FreeBytes < other.FreeBytes
}

func (m *Manager) diskLoop() {
	t := time.NewTimer(m.disk.first)
	defer t.Stop()
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-t.C:
			m.checkDiskSpace()
			t.Reset(diskEvery)
		}
	}
}

// checkDiskSpace reads the free space, tells the pages when what their line
// shows changed, and announces each full disk once until it has space again,
// also across a restart. A visible page shows the line, so then no browser
// gets it; the web address does, as it gets a Thread's notices. The record follows the notice: one that a stop cut goes at the next
// start.
func (m *Manager) checkDiskSpace() {
	m.disk.mu.Lock()
	defer m.disk.mu.Unlock()
	if m.ctx.Err() != nil {
		return
	}
	told := m.push.fullDisks()
	found := m.disk.look(m.configDir(), m.worktreeFolders(), told)
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	if !found.line.reads(m.diskLow) {
		m.diskLow = found.line
		m.broadcastLocked("disk_status", "", func(seq uint64) any { return diskStatusEvent{Seq: seq, DiskLow: found.line} })
	}
	var pushes []pushPayload
	for _, name := range []string{diskSettings, diskWorktrees} {
		low := found.full[name]
		if low == nil || slices.Contains(told, name) {
			continue
		}
		told = append(told, name)
		// It passes the browser's push service and goes to the web address of
		// the alerts: no path.
		id, holds := "disk-"+name, "It holds the "+low.Of+". When it is full, nothing is saved and threads stop."
		key := noticeKey(id, noticeDisk, m.seq)
		if !m.pageVisibleLocked() {
			push := m.tellPagesLocked(id, noticeDisk, "Disk nearly full: "+low.left(), holds, "")
			pushes, key = append(pushes, push), push.Key
		}
		m.alert(feature.Notice{Key: key, Kind: noticeDisk, Title: "Disk nearly full", State: low.left() + ". " + holds, URL: m.address.Address()})
	}
	m.mu.Unlock()
	for _, payload := range pushes {
		m.pushNotice(payload)
	}
	if m.ctx.Err() != nil {
		return
	}
	m.push.setFullDisks(slices.DeleteFunc(told, func(name string) bool { return slices.Contains(found.space, name) }))
}

// left is the space left, as the pages write it.
func (d *DiskLow) left() string {
	return sizeText(int64(d.FreeBytes)) + " left" // #nosec G115 -- a disk's size fits an int64.
}

// reads reports whether d and other show the same line.
func (d *DiskLow) reads(other *DiskLow) bool {
	if d == nil || other == nil {
		return d == other
	}
	return d.Of == other.Of && d.State == other.State && d.left() == other.left()
}

// fullDisks are the disks whose full notice went and that had no space since:
// both when the record is from before they had names. When the record cannot be
// read, they are those of this start: no push goes, and the web address of the
// alerts still gets the notice.
func (p *pushStore) fullDisks() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := p.loadLocked(); err != nil {
		return slices.Clone(p.unsaved)
	}
	if p.file.DiskFull {
		return []string{diskSettings, diskWorktrees}
	}
	return slices.Clone(p.file.FullDisks)
}

// setFullDisks records disks as fullDisks. A disk too full for the record is
// announced once for each start.
func (p *pushStore) setFullDisks(disks []string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := p.loadLocked(); err != nil {
		p.unsaved = disks
		return
	}
	if !p.dirty && !p.file.DiskFull && slices.Equal(p.file.FullDisks, disks) {
		return
	}
	p.file.DiskFull, p.file.FullDisks = false, disks
	if err := p.saveLocked(); err != nil {
		log.Warn("record the full disk notice failed", "error", err)
	}
}
