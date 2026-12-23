package web

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Worktree setup (docs/guide/git-and-gitlab.md "Worktree setup"): a Thread's
// new or restored worktree gets the ignored files its Project's
// .worktreeinclude names and ten ports of its own as it is made, and the
// Project's setup command runs there once, while the first prompt waits in
// the queue. A failed setup does not hold the prompt: the agent and the owner
// are told.
const (
	worktreeIncludeFile = ".worktreeinclude"
	// maxPreparedFiles and maxPreparedBytes bound what is copied into a
	// worktree and what is recorded of a setup command's output.
	maxPreparedFiles = 500
	maxPreparedBytes = 100 << 20
	// Port ranges lie under Linux's ephemeral ports, which start at 32768.
	firstPort        = 20000
	endPort          = 30000
	portsPerWorktree = 10
	// maxNamedFiles bounds the files a note names.
	maxNamedFiles = 5
)

// errSettingUp refuses a prompt or a command until the setup it started, or
// found running, has ended; a prompt then waits in the queue.
var errSettingUp = newError(http.StatusConflict, "UAM is setting up this Thread's worktree. Try again once that has finished.")

// worktreeSetup is a Thread's running setup command; cancel ends it.
type worktreeSetup struct {
	cancel  context.CancelFunc
	started time.Time
	command string
	// shared is set once a Terminal command ran in the worktree meanwhile:
	// a new file there may then be the owner's.
	shared bool
}

// prepareWorktree readies the worktree just made at place.Worktree for a
// Thread of project working in workdir: it copies the ignored files the
// Project shares, gives it ports and marks the setup command due. Nothing
// here fails the Thread; place.CopyNote says what was left out.
func (m *Manager) prepareWorktree(ctx context.Context, project Project, workdir string, place *store.WebPlace) {
	files, note := copyIncluded(ctx, project.Dir, workdir, place.Worktree)
	place.Prepared, place.CopyNote, place.SetupNote = nil, note, ""
	if len(files) > 0 {
		place.Prepared = &files
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if place.PortBase == 0 {
		place.PortBase = m.freePortsLocked()
	}
	p := m.projects[project.ID]
	place.SetupDue = p != nil && p.SetupCommand != ""
}

// copyIncluded copies the files .worktreeinclude in dir names (gitignore
// syntax) and git ignores from dir to workdir, the same folder in the
// worktree at top. It returns the copies and a note for the owner on what was
// not copied.
func copyIncluded(ctx context.Context, dir, workdir, top string) ([]store.WebPreparedFile, string) {
	if info, err := os.Lstat(filepath.Join(dir, worktreeIncludeFile)); err != nil || !info.Mode().IsRegular() {
		return nil, ""
	}
	names, unignored, err := includedFiles(ctx, dir, workdir)
	var src, dst *os.Root
	if err == nil {
		src, err = os.OpenRoot(dir)
	}
	if err == nil {
		defer func() { _ = src.Close() }()
		dst, err = os.OpenRoot(workdir)
	}
	if err != nil {
		return nil, "UAM copied no `" + worktreeIncludeFile + "` files into this worktree: " + shortError(err)
	}
	defer func() { _ = dst.Close() }()
	var size int64
	for _, name := range names {
		if info, err := src.Stat(name); err == nil && info.Mode().IsRegular() {
			size += info.Size()
		}
	}
	over := ""
	if len(names) > maxPreparedFiles {
		over = fmt.Sprintf("%d files, more than the %d", len(names), maxPreparedFiles)
	} else if size > maxPreparedBytes {
		over = fmt.Sprintf("%d MB, more than the %d MB", size>>20, maxPreparedBytes>>20)
	}
	if over != "" {
		return nil, "UAM copied no files into this worktree: `" + worktreeIncludeFile + "` names " + over + " it copies. Name only what a build needs."
	}
	var files []store.WebPreparedFile
	var failed []string
	for _, name := range names {
		hash, err := copyIncludedFile(src, dst, name)
		if errors.Is(err, fs.ErrExist) {
			continue // the branch has a file of its own there
		}
		rel, relErr := filepath.Rel(top, filepath.Join(workdir, name))
		if err = errors.Join(err, relErr); err != nil {
			log.Warn("worktree file not copied", "error", err)
			failed = append(failed, name)
			continue
		}
		files = append(files, store.WebPreparedFile{Path: filepath.ToSlash(rel), Hash: hash})
	}
	var notes []string
	if len(failed) > 0 {
		notes = append(notes, "UAM could not copy these `"+worktreeIncludeFile+"` files into this worktree, as they are links out of the Project or could not be read or written: "+namedFiles(failed)+".")
	}
	if len(unignored) > 0 {
		notes = append(notes, "UAM did not copy these `"+worktreeIncludeFile+"` files into this worktree, as git does not ignore them on this branch: "+namedFiles(unignored)+".")
	}
	return files, strings.Join(notes, "\n\n")
}

// includedFiles lists the files under dir its .worktreeinclude names and git
// ignores, there and in the worktree's workdir, whose branch may have other
// rules: a copy git does not ignore could end in a commit, so unignored lists
// those apart. git leaves out nested repositories, other worktrees among them.
func includedFiles(ctx context.Context, dir, workdir string) (names, unignored []string, err error) {
	git, err := lookGit()
	if err != nil {
		return nil, nil, err
	}
	// ok is the exit code past 0 that is no failure.
	run := func(dir, in string, ok int, args ...string) (string, error) {
		out, code, stderr, err := runGitInput(ctx, git, dir, strings.NewReader(in), maxStatusBytes, args...)
		if err == nil && code != 0 && code != ok {
			err = fmt.Errorf("git: %s", gitMessage(stderr))
		}
		if err == nil && len(out) >= maxStatusBytes {
			err = errors.New("their list is too long")
		}
		return string(out), err
	}
	// Tracked files are not ignored, so the answer has none. It exits with 1
	// when it ignores nothing. The names start with ./, as git would read one
	// that starts with a colon as a pattern.
	ignored := func(dir, names string) (string, error) { return run(dir, names, 1, "check-ignore", "-z", "--stdin") }
	gitDir, err := run(dir, "", 0, "rev-parse", "--absolute-git-dir")
	if err != nil {
		return nil, nil, err
	}
	// git reads the patterns from the top of the work tree, so dir is named as
	// one: a Project may be a folder inside its repository.
	list, err := run(dir, "", 0, "--git-dir="+strings.TrimSpace(gitDir), "--work-tree="+dir, "ls-files", "-z", "--others", "--ignored", "--exclude-from="+filepath.Join(dir, worktreeIncludeFile))
	if err != nil {
		return nil, nil, err
	}
	var in strings.Builder
	for name := range strings.SplitSeq(list, "\x00") {
		if name != "" && !strings.HasSuffix(name, "/") { // a nested repository ends with a slash
			in.WriteString("./" + name + "\x00")
		}
	}
	here, err := ignored(dir, in.String())
	if err != nil {
		return nil, nil, err
	}
	there, err := ignored(workdir, here)
	if err != nil {
		return nil, nil, err
	}
	kept := map[string]bool{}
	for name := range strings.SplitSeq(there, "\x00") {
		kept[name] = true
	}
	for path := range strings.SplitSeq(here, "\x00") {
		name, ok := strings.CutPrefix(path, "./")
		switch {
		case !ok:
		case kept[path]:
			names = append(names, name)
		default:
			unignored = append(unignored, name)
		}
	}
	return names, unignored, nil
}

// copyIncludedFile copies the file name from src to dst and returns its hash.
// A link inside src is copied as the file it points to; one out of it fails.
func copyIncludedFile(src, dst *os.Root, name string) (string, error) {
	info, err := src.Stat(name)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("not a regular file")
	}
	if err := dst.MkdirAll(filepath.Dir(name), 0o750); err != nil {
		// Not wrapped: a file in the folder's place is no file of the branch's own.
		return "", errors.New(shortError(err))
	}
	hash := sha256.New()
	if err := copyRegular(src, dst, name, info.Mode().Perm(), hash); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

// namedFiles names the first of files for a note, and counts the rest.
func namedFiles(files []string) string {
	shown := make([]string, 0, maxNamedFiles)
	for _, name := range files[:min(len(files), maxNamedFiles)] {
		shown = append(shown, "`"+clipRunes(strings.ReplaceAll(displaytext.Sanitize(name), "`", "'"), maxNameRunes)+"`")
	}
	text := strings.Join(shown, ", ")
	if more := len(files) - len(shown); more > 0 {
		text += fmt.Sprintf(" and %d more", more)
	}
	return text
}

// freePortsLocked gives out the first port of a range no Thread that is not
// archived holds and nothing listens in now; 0 when there is none. The search
// starts anywhere, so services of several users on one host seldom meet. A
// range is given once per run of the service: its Thread may still be opening.
func (m *Manager) freePortsLocked() int {
	held := maps.Clone(m.worktrees.ports)
	if held == nil {
		held, m.worktrees.ports = map[int]bool{}, map[int]bool{}
	}
	for _, s := range m.sessions {
		if !s.removed && s.stage != StageArchived && s.place != nil {
			held[s.place.PortBase] = true
		}
	}
	const ranges = (endPort - firstPort) / portsPerWorktree
	start := m.pick(ranges)
	for i := range ranges {
		base := firstPort + (start+i)%ranges*portsPerWorktree
		if !held[base] && portsFree(base) {
			m.worktrees.ports[base] = true
			return base
		}
	}
	log.Warn("no free ports for a worktree")
	return 0
}

func portsFree(base int) bool {
	for port := base; port < base+portsPerWorktree; port++ {
		l, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
		if err != nil {
			return false
		}
		_ = l.Close()
	}
	return true
}

// startSetupLocked starts the setup command s's worktree still needs and
// reports whether one runs: the prompt or command at hand then waits. It also
// tells the owner, once, what was not copied into the worktree. The caller
// holds s.op and mu.
func (m *Manager) startSetupLocked(s *webSession) bool {
	if s.setup != nil {
		return true
	}
	place := s.place
	if place == nil || place.CopyNote == "" && !place.SetupDue {
		return false
	}
	before := m.summaryLocked(s)
	defer func() { m.changedLocked(s, before) }()
	if place.CopyNote != "" {
		m.worktreeNoticeLocked(s, place.CopyNote)
		place.CopyNote = ""
	}
	command := ""
	if p := m.projects[s.projectID]; p != nil {
		command = p.SetupCommand
	}
	if command == "" {
		place.SetupDue = false // cleared since the worktree was made
	}
	if !place.SetupDue {
		return false
	}
	ctx, cancel := context.WithTimeout(m.ctx, checkGateTimeout)
	run := &worktreeSetup{cancel: cancel, started: m.now(), command: command, shared: m.worktreeReservedLocked(place.Worktree)}
	s.setup = run
	m.count("worktree_setups")
	dir, top, prepared := s.workdir, place.Worktree, preparedSet(place)
	env := "UAM_PORT_BASE="
	if place.PortBase != 0 {
		env += strconv.Itoa(place.PortBase)
	}
	m.wg.Add(1)
	go func() {
		defer log.Recover("worktree setup", &m.mu)
		defer m.wg.Done()
		defer cancel()
		found := unpreparedFiles(ctx, top, prepared)
		res := runCheckCommand(ctx, dir, command, env)
		made := setupOutput(found, unpreparedFiles(m.ctx, top, prepared))
		m.mu.Lock()
		defer m.mu.Unlock()
		if s.setup == run { // else Stop took it
			m.setupEndedLocked(s, res, made)
		}
	}()
	return true
}

// setupEndedLocked records how s's setup command ended and lets the queue go
// on. A stop of the service leaves it due: it runs again on the next prompt.
func (m *Manager) setupEndedLocked(s *webSession, res checkResult, made []store.WebPreparedFile) {
	before := m.summaryLocked(s)
	run := s.setup
	s.setup = nil
	if m.ctx.Err() == nil {
		// Run again may have put another Thread in the worktree.
		for _, other := range m.worktreeThreadsLocked()[s.place.Worktree] {
			other.place.SetupDue = false
			m.persistLocked(other)
		}
		if len(made) > 0 && !run.shared {
			if s.place.Prepared != nil {
				made = append(made, *s.place.Prepared...)
			}
			s.place.Prepared = &made
		}
		if !res.passed() {
			var notice string
			notice, s.place.SetupNote = setupFailure(run.command, res)
			m.worktreeNoticeLocked(s, notice)
		}
	}
	m.changedLocked(s, before)
	m.kickDrainLocked(s)
}

// stopSetupLocked ends s's running setup for a Stop. It is not run again: the
// prompt that waited goes without it once the owner resumes the queue.
func (m *Manager) stopSetupLocked(s *webSession) {
	before := m.summaryLocked(s)
	run := s.setup
	run.cancel()
	s.setup = nil
	s.place.SetupDue = false
	s.place.SetupNote = "uam place: this worktree's setup command `" + run.command + "` was stopped before it finished."
	m.changedLocked(s, before)
}

// setupFailure words a failed setup for the owner, as the check gate's note
// (CHECK_GATE in the browser), and for the agent.
func setupFailure(command string, res checkResult) (owner, agent string) {
	how := fmt.Sprintf("exit %d", res.exit)
	if res.timedOut {
		how = checkGateFailure(res)
	}
	owner = "UAM ran `" + command + "` · " + how + " · the worktree setup failed, and the agent was told"
	agent = "uam place: this worktree's setup command `" + command + "` failed (" + how + ")."
	if tail := checkGateTail(res.output); tail != "" {
		f := fence(tail)
		block := f + "text\n" + tail + "\n" + f
		owner, agent = owner+"\n\n"+block, agent+"\n"+block
	}
	return owner, agent
}

// takeSetupNoteLocked is what s's agent has yet to hear of a setup that did
// not work, once.
func (m *Manager) takeSetupNoteLocked(s *webSession) string {
	if s.place == nil || s.place.SetupNote == "" {
		return ""
	}
	note := s.place.SetupNote
	s.place.SetupNote = ""
	m.persistLocked(s)
	return note
}

func (m *Manager) worktreeNoticeLocked(s *webSession, text string) {
	id, err := newUUID()
	if err != nil {
		log.Warn("worktree notice: generate id", "session", s.id, "error", err)
		return
	}
	m.upsertItemLocked(s, agentapi.Item{ID: "worktree-" + id, Kind: agentapi.ItemNotice, Text: text, Time: m.now()}, true)
}

// setupBeforeCommand holds a command that starts a turn until the worktree is
// set up; compact, which only shortens the conversation, needs none. The
// caller holds s.op.
func (m *Manager) setupBeforeCommand(s *webSession, offered *agentapi.Command) error {
	if offered.Name == "compact" || offered.Kind != agentapi.CommandSkill && !modelCommands[offered.Name] {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.startSetupLocked(s) {
		return errSettingUp
	}
	return nil
}

// sharedSetupLocked marks the setups running in the worktree a Terminal
// command starts in.
func (m *Manager) sharedSetupLocked(dir string) {
	for _, s := range m.sessions {
		if s.setup != nil && withinDir(s.place.Worktree, dir) {
			s.setup.shared = true
		}
	}
}

// preparedSet is what the preparation of the worktree places share left
// there. A file still in it can go with the worktree; a changed one cannot.
func preparedSet(places ...*store.WebPlace) map[store.WebPreparedFile]bool {
	set := map[store.WebPreparedFile]bool{}
	for _, p := range places {
		if p != nil && p.Prepared != nil {
			for _, f := range *p.Prepared {
				set[f] = true
			}
		}
	}
	return set
}

// preparedAtLocked is the preparedSet of the worktree at path: own, when its
// Thread may be gone already, and the Threads there.
func (m *Manager) preparedAtLocked(path string, own *store.WebPlace) map[store.WebPreparedFile]bool {
	places := []*store.WebPlace{own}
	for _, s := range m.worktreeThreadsLocked()[path] {
		places = append(places, s.place)
	}
	return preparedSet(places...)
}

// unpreparedFiles are the ignored files in the worktree at top that would keep
// it (ignoredPaths) and are not in prepared, each with its hash, by path. It
// is nil when they are too many or cannot be read.
func unpreparedFiles(ctx context.Context, top string, prepared map[store.WebPreparedFile]bool) map[string]string {
	git, err := lookGit()
	if err != nil {
		return nil
	}
	paths, cut, err := ignoredPaths(ctx, git, top)
	if err != nil || cut {
		return nil
	}
	root, err := os.OpenRoot(top)
	if err != nil {
		return nil
	}
	defer func() { _ = root.Close() }()
	files, left := map[string]string{}, int64(maxPreparedBytes)
	for _, path := range paths {
		if !eachFile(root, path, func(name string) bool {
			hash, size := fileHash(root, name)
			if prepared[store.WebPreparedFile{Path: name, Hash: hash}] {
				return true
			}
			files[name] = hash
			left -= size
			return left >= 0 && len(files) <= maxPreparedFiles
		}) {
			return nil
		}
	}
	return files
}

// setupOutput is what the setup command itself wrote: the files after it that
// were not there before. Both are unpreparedFiles; either being nil leaves
// the output unknown, and none is recorded.
func setupOutput(before, after map[string]string) []store.WebPreparedFile {
	if before == nil {
		return nil
	}
	var made []store.WebPreparedFile
	for name, hash := range after {
		if _, was := before[name]; !was && hash != "" {
			made = append(made, store.WebPreparedFile{Path: name, Hash: hash})
		}
	}
	return made
}

// eachFile calls each with every file at or under path, a folder when it ends
// with a slash, until it returns false; links are not followed. It reports
// whether each took them all.
func eachFile(root *os.Root, path string, each func(name string) bool) bool {
	name, folder := strings.CutSuffix(path, "/")
	if !folder {
		return each(name)
	}
	return fs.WalkDir(root.FS(), name, func(name string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && !each(name) {
			err = fs.ErrInvalid
		}
		return err
	}) == nil
}

// fileHash is the hash of the regular file name in root and its size; "" for
// a link, a file too large to be a prepared one, or one that cannot be read.
func fileHash(root *os.Root, name string) (string, int64) {
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxPreparedBytes {
		return "", 0
	}
	f, err := root.Open(name)
	if err != nil {
		return "", 0
	}
	defer func() { _ = f.Close() }()
	hash := sha256.New()
	size, err := io.Copy(hash, io.LimitReader(f, maxPreparedBytes+1))
	if err != nil {
		return "", 0
	}
	return hex.EncodeToString(hash.Sum(nil)), size
}
