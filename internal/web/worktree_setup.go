package web

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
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
//
// All of this belongs to the checkout, not to a Thread: Run again puts several
// in one worktree. They have the same ports, prepared files and due setup
// (shareWorktreeLocked) until the worktree is removed (forgetWorktreeLocked).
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
var errSettingUp = newError(http.StatusConflict, "UAM is setting up this thread's worktree. Try again once that has finished.")

// worktreeSetup is a worktree's running setup command; cancel ends it. The
// Threads there that have a prompt to send wait for the same one.
type worktreeSetup struct {
	cancel  context.CancelFunc
	started time.Time
	command string
	// by is the Thread that started it.
	by *webSession
	// turns is what worktreeWorkLocked counted at the start, and shared is set
	// when something else ran in the worktree then, or a Terminal command
	// since: a new file there may be the owner's or an agent's.
	turns  uint64
	shared bool
	// specKit marks Spec Kit's preparation (spec_kit.go), which is no setup
	// command and can run in the Project's folder too.
	specKit bool
}

// prepareWorktree readies the worktree just made at place.Worktree for a
// Thread of project working in workdir: it copies the ignored files the
// Project shares, gives it ports and marks the setup command due. Nothing
// here fails the Thread; place.CopyNote says what was left out. Threads that
// had an earlier worktree at that path have this one now.
func (m *Manager) prepareWorktree(ctx context.Context, project Project, workdir string, place *store.WebPlace) {
	files, note := copyIncluded(ctx, project.Dir, workdir, place.Worktree)
	// Its earlier range, unless another worktree got that when a removal under
	// way freed it.
	m.mu.Lock()
	ports := place.PortBase
	if m.worktrees.ports[ports] && !slices.ContainsFunc(m.worktreeThreadsLocked()[place.Worktree], func(s *webSession) bool { return s.folder.place.PortBase == ports }) {
		ports = 0
	}
	m.holdPortsLocked(ports)
	m.mu.Unlock()
	if ports == 0 {
		ports = m.freePorts()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.forgetWorktreeLocked(place.Worktree, 0)
	place.PortBase, place.Prepared, place.CopyNote, place.SetupNote = ports, nil, note, ""
	if len(files) > 0 {
		place.Prepared = &files
	}
	p := m.projects[project.ID]
	place.SetupDue = p != nil && p.SetupCommand != ""
	m.shareWorktreeLocked(place)
}

// shareWorktreeLocked gives every Thread in place's worktree what is the
// worktree's: its ports, its prepared files and whether its setup is due.
func (m *Manager) shareWorktreeLocked(place *store.WebPlace) {
	m.holdPortsLocked(place.PortBase)
	for _, s := range m.worktreeThreadsLocked()[place.Worktree] {
		s.folder.place.PortBase, s.folder.place.Prepared, s.folder.place.SetupDue = place.PortBase, place.Prepared, place.SetupDue
		m.persistLocked(s)
	}
}

// joinWorktreeLocked gives s, a Thread just listed, what the Threads already in
// its worktree have: their setup may have run since s was made from one of them.
func (m *Manager) joinWorktreeLocked(s *webSession) {
	if s.folder.place == nil || s.folder.place.Worktree == "" {
		return
	}
	for _, other := range m.worktreeThreadsLocked()[s.folder.place.Worktree] {
		if other != s {
			m.shareWorktreeLocked(other.folder.place)
			return
		}
	}
}

// forgetWorktreeLocked takes back what the worktree at path had, now that it
// is gone: a later one there is another checkout, and what this one was given
// says nothing of the files in it. base is the first port of a place no Thread
// has any more.
func (m *Manager) forgetWorktreeLocked(path string, base int) {
	delete(m.worktrees.sizes, path)
	delete(m.worktrees.ports, base)
	for _, s := range m.worktreeThreadsLocked()[path] {
		before := m.summaryLocked(s)
		delete(m.worktrees.ports, s.folder.place.PortBase)
		s.folder.place.PortBase, s.folder.place.Prepared, s.folder.place.SetupDue, s.folder.place.SetupNote, s.folder.place.CopyNote = 0, nil, false, "", ""
		m.changedLocked(s, before)
	}
}

// copyIncluded copies the files .worktreeinclude in dir names (gitignore
// syntax) and git ignores from dir to workdir, the same folder in the
// worktree at top. It returns the copies and a note for the owner on what was
// not copied.
func copyIncluded(ctx context.Context, dir, workdir, top string) ([]store.WebPreparedFile, string) {
	if info, err := os.Lstat(filepath.Join(dir, worktreeIncludeFile)); err != nil || !info.Mode().IsRegular() {
		return nil, ""
	}
	// Names in the worktree start at its top, as git status gives them.
	sub, err := filepath.Rel(top, workdir)
	var src, dst *os.Root
	if err == nil {
		src, err = os.OpenRoot(dir)
	}
	if err == nil {
		defer func() { _ = src.Close() }()
		dst, err = os.OpenRoot(top)
	}
	var names, failed, unignored []string
	if err == nil {
		defer func() { _ = dst.Close() }()
		names, failed, unignored, err = includedFiles(ctx, dir, workdir, func(name string) bool { return behindLink(dst, filepath.Join(sub, name)) })
	}
	if err != nil {
		return nil, "UAM copied no `" + worktreeIncludeFile + "` files into this worktree: " + shortError(err)
	}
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
	for _, name := range names {
		target := filepath.Join(sub, name)
		hash, err := copyIncludedFile(src, dst, name, target)
		if errors.Is(err, fs.ErrExist) {
			continue // the branch has a file of its own there
		}
		if err != nil {
			log.Warn("worktree file not copied", "error", err)
			failed = append(failed, name)
			continue
		}
		files = append(files, store.WebPreparedFile{Path: filepath.ToSlash(target), Hash: hash})
	}
	var notes []string
	if len(failed) > 0 {
		notes = append(notes, "UAM could not copy these `"+worktreeIncludeFile+"` files into this worktree, as a link leads out of the Project or is in their path there, or they could not be read or written: "+namedFiles(failed)+".")
	}
	if len(unignored) > 0 {
		notes = append(notes, "UAM did not copy these `"+worktreeIncludeFile+"` files into this worktree, as git does not ignore them on this branch: "+namedFiles(unignored)+".")
	}
	return files, strings.Join(notes, "\n\n")
}

// includedFiles lists the files under dir its .worktreeinclude names and git
// ignores, there and in the worktree's workdir, whose branch may have other
// rules: a copy git does not ignore could end in a commit, so unignored lists
// those apart. linked lists those behind says would go through a link in the
// worktree. git leaves out nested repositories, other worktrees among them.
func includedFiles(ctx context.Context, dir, workdir string, behind func(name string) bool) (names, linked, unignored []string, err error) {
	git, err := lookGit()
	if err != nil {
		return nil, nil, nil, err
	}
	var env []string
	// ok is the exit code past 0 that is no failure.
	run := func(dir, in string, ok int, args ...string) (string, error) {
		out, code, stderr, err := runGitEnv(ctx, git, dir, env, strings.NewReader(in), maxStatusBytes, args...)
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
		return nil, nil, nil, err
	}
	gitDir = strings.TrimSpace(gitDir)
	// git reads the patterns from the top of the work tree, so dir is named as
	// one: a Project may be a folder inside its repository. The index names its
	// files from the repository's top, so this reads none: with a file that is
	// not there every file is untracked, and the tracked ones go below.
	env = []string{"GIT_INDEX_FILE=" + filepath.Join(gitDir, "uam-no-index")}
	list, err := run(dir, "", 0, "--git-dir="+gitDir, "--work-tree="+dir, "ls-files", "-z", "--others", "--ignored", "--exclude-from="+filepath.Join(dir, worktreeIncludeFile))
	if err != nil {
		return nil, nil, nil, err
	}
	env = nil
	var in strings.Builder
	for name := range strings.SplitSeq(list, "\x00") {
		if name != "" && !strings.HasSuffix(name, "/") { // a nested repository ends with a slash
			in.WriteString("./" + name + "\x00")
		}
	}
	here, err := ignored(dir, in.String())
	if err != nil {
		return nil, nil, nil, err
	}
	// git refuses the whole list for one name behind a link, so they go first.
	in.Reset()
	for path := range strings.SplitSeq(here, "\x00") {
		if name, ok := strings.CutPrefix(path, "./"); ok && behind(name) {
			linked = append(linked, name)
		} else if ok {
			in.WriteString(path + "\x00")
		}
	}
	if in.Len() == 0 { // workdir may be a link itself
		return nil, linked, nil, nil
	}
	there, err := ignored(workdir, in.String())
	if err != nil {
		return nil, nil, nil, err
	}
	kept := map[string]bool{}
	for path := range strings.SplitSeq(there, "\x00") {
		kept[path] = true
	}
	for path := range strings.SplitSeq(in.String(), "\x00") {
		name, ok := strings.CutPrefix(path, "./")
		switch {
		case !ok:
		case kept[path]:
			names = append(names, name)
		default:
			unignored = append(unignored, name)
		}
	}
	return names, linked, unignored, nil
}

// behindLink reports whether a folder in the path of the file name in root is a
// link. root follows one that stays inside it, to a folder with other rules.
func behindLink(root *os.Root, name string) bool {
	for dir := filepath.Dir(name); dir != "."; dir = filepath.Dir(dir) {
		if info, err := root.Lstat(dir); err == nil && info.Mode()&fs.ModeSymlink != 0 {
			return true
		}
	}
	return false
}

// copyIncludedFile copies the file name in src to target in dst and returns its
// hash. A link inside src is copied as the file it points to; one out of it
// fails.
func copyIncludedFile(src, dst *os.Root, name, target string) (string, error) {
	info, err := src.Stat(name)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("not a regular file")
	}
	if err := dst.MkdirAll(filepath.Dir(target), 0o750); err != nil {
		// Not wrapped: a file in the folder's place is no file of the branch's own.
		return "", errors.New(shortError(err))
	}
	hash := sha256.New()
	if err := copyRegular(src, dst, name, target, info.Mode().Perm(), hash); err != nil {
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

// freePorts gives out the first port of a range no worktree holds and nothing
// listens in now; 0 when there is none. The search starts anywhere, so services
// of several users on one host seldom meet. It holds a range while it tries it,
// so no other search takes the same one.
func (m *Manager) freePorts() int {
	const ranges = (endPort - firstPort) / portsPerWorktree
	start := m.pick(ranges)
	for i := range ranges {
		base := firstPort + (start+i)%ranges*portsPerWorktree
		m.mu.Lock()
		held := m.worktrees.ports[base]
		m.holdPortsLocked(base)
		m.mu.Unlock()
		if held {
			continue
		}
		if portsFree(base) {
			return base
		}
		m.mu.Lock()
		delete(m.worktrees.ports, base)
		m.mu.Unlock()
	}
	log.Warn("no free ports for a worktree")
	return 0
}

// givePorts gives s's worktree ports when it has none: a removal of the
// worktree that was under way took them back.
func (m *Manager) givePorts(s *webSession) {
	lacks := func() bool {
		p := s.folder.place
		return p != nil && p.Worktree != "" && p.PortBase == 0
	}
	m.mu.Lock()
	needed := lacks()
	m.mu.Unlock()
	if !needed {
		return
	}
	base := m.freePorts()
	m.mu.Lock()
	defer m.mu.Unlock()
	if !lacks() { // another Thread there got them meanwhile
		delete(m.worktrees.ports, base)
		return
	}
	s.folder.place.PortBase = base
	m.shareWorktreeLocked(s.folder.place)
}

// holdPortsLocked keeps the range that starts at base from being given out
// until its worktree is removed (forgetWorktreeLocked).
func (m *Manager) holdPortsLocked(base int) {
	if base == 0 {
		return
	}
	if m.worktrees.ports == nil {
		m.worktrees.ports = map[int]bool{}
	}
	m.worktrees.ports[base] = true
}

func portsFree(base int) bool {
	for port := base; port < base+portsPerWorktree; port++ {
		for _, host := range []string{"127.0.0.1", "::1"} {
			l, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(port)))
			if err == nil {
				_ = l.Close()
			} else if host == "127.0.0.1" || errors.Is(err, syscall.EADDRINUSE) { // else there is no IPv6
				return false
			}
		}
	}
	return true
}

// startSetupLocked starts the setup command s's worktree still needs, or joins
// the one that runs there, and reports whether one runs: the prompt or command
// at hand then waits. It also tells the owner, once, what was not copied into
// the worktree. The caller holds s.op and mu.
func (m *Manager) startSetupLocked(s *webSession) bool {
	place := s.folder.place
	if s.folder.setup != nil || place == nil || place.Worktree == "" {
		return s.folder.setup != nil
	}
	before := m.summaryLocked(s)
	defer func() { m.changedLocked(s, before) }()
	if place.CopyNote != "" {
		m.worktreeNoticeLocked(s, place.CopyNote)
		place.CopyNote = ""
	}
	if m.joinSetupLocked(s) || !place.SetupDue {
		return s.folder.setup != nil
	}
	command := ""
	if p := m.projects[s.projectID]; p != nil {
		command = p.SetupCommand
	}
	if command == "" { // cleared since the worktree was made
		place.SetupDue = false
		m.shareWorktreeLocked(place)
		return false
	}
	ctx, cancel := context.WithTimeout(m.ctx, checkGateTimeout)
	turns, working := m.worktreeWorkLocked(place.Worktree)
	run := &worktreeSetup{cancel: cancel, started: m.now(), command: command, by: s, turns: turns, shared: working || m.worktreeReservedLocked(place.Worktree, s.realWorktree())}
	s.folder.setup = run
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
		if s.folder.setup == run { // else Stop took it
			m.setupEndedLocked(run, res, made)
		}
	}()
	return true
}

// joinSetupLocked has s wait for the setup that runs in its worktree, and
// reports whether one does.
func (m *Manager) joinSetupLocked(s *webSession) bool {
	if s.folder.setup != nil || s.folder.place == nil || s.folder.place.Worktree == "" {
		return s.folder.setup != nil
	}
	for _, other := range m.worktreeThreadsLocked()[s.folder.place.Worktree] {
		if other.folder.setup != nil && !other.folder.setup.specKit { // its own only
			before := m.summaryLocked(s)
			s.folder.setup = other.folder.setup
			m.changedLocked(s, before)
			return true
		}
	}
	return false
}

// worktreeWorkLocked counts the turns the Threads in the worktree at path have
// started so far, and says whether one works there now.
func (m *Manager) worktreeWorkLocked(path string) (turns uint64, working bool) {
	for _, s := range m.worktreeThreadsLocked()[path] {
		turns += s.turn.provCount
		working = working || turnRunning(s.base) || s.turn.provRunning || s.subagents.running() > 0 || s.runningBackgroundTasks() > 0
	}
	return turns, working
}

// setupEndedLocked records how the setup command ended and lets the Threads
// that waited for it go on. A stop of the service leaves it due: it runs again
// on the next prompt.
func (m *Manager) setupEndedLocked(run *worktreeSetup, res checkResult, made []store.WebPreparedFile) {
	note, place := "", run.by.folder.place
	if m.ctx.Err() == nil {
		place.SetupDue = false
		// Only what nobody else can have written is the command's own.
		if turns, working := m.worktreeWorkLocked(place.Worktree); !run.shared && !working && turns == run.turns {
			place.Prepared = mergePrepared(place.Prepared, made)
		}
		m.shareWorktreeLocked(place)
		if !res.passed() {
			var notice string
			notice, note = setupFailure(run.command, res)
			m.worktreeNoticeLocked(run.by, notice)
		}
	}
	m.releaseSetupLocked(run, note)
}

// releaseSetupLocked lets the Threads that waited for run go on, their agents
// told note unless it is empty.
func (m *Manager) releaseSetupLocked(run *worktreeSetup, note string) {
	threads := []*webSession{run.by}
	if p := run.by.folder.place; p != nil && p.Worktree != "" {
		threads = m.worktreeThreadsLocked()[p.Worktree]
	}
	for _, s := range threads {
		if s.folder.setup != run {
			continue
		}
		before := m.summaryLocked(s)
		s.folder.setup = nil
		s.limit.placed = len(s.queue.prompts) > 0 || s.queue.sending != nil || s.limit.starting
		if note != "" {
			s.folder.place.SetupNote = note
		}
		m.changedLocked(s, before)
		m.kickDrainLocked(s)
	}
}

// stopSetupLocked ends for a Stop the setup s waits for. When s started it the
// command ends and is not run again: the prompts that waited go without it,
// those of s once the owner resumes its queue. Another Thread's goes on, and
// only s no longer waits.
func (m *Manager) stopSetupLocked(s *webSession) {
	run := s.folder.setup
	if run.by != s {
		before := m.summaryLocked(s)
		s.folder.setup = nil
		m.changedLocked(s, before)
		return
	}
	run.cancel()
	if run.specKit {
		m.releaseSetupLocked(run, "")
		return
	}
	s.folder.place.SetupDue = false
	m.shareWorktreeLocked(s.folder.place)
	m.releaseSetupLocked(run, "uam place: this worktree's setup command `"+run.command+"` was stopped before it finished.")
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
	if s.folder.place == nil || s.folder.place.SetupNote == "" {
		return ""
	}
	note := s.folder.place.SetupNote
	s.folder.place.SetupNote = ""
	m.persistLocked(s)
	return note
}

func (m *Manager) worktreeNoticeLocked(s *webSession, text string) {
	id, err := newUUID()
	if err != nil {
		m.warnThread(s.id, "worktree notice: generate id", "error", err)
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

// realWorktree is the path of s's worktree without links. It takes it from
// what is known of the Thread's folder and reads no disk: mu is held.
func (s *webSession) realWorktree() string {
	top := s.folder.place.Worktree
	rel, err := filepath.Rel(top, s.workdir)
	if s.realWorkdir == "" || err != nil || !filepath.IsLocal(rel) {
		return top
	}
	if rel == "." {
		return s.realWorkdir
	}
	if real, ok := strings.CutSuffix(s.realWorkdir, string(filepath.Separator)+rel); ok {
		return real
	}
	return top
}

// sharedSetupLocked marks the setup running in the worktree a Terminal command
// starts in: dir, a path without links.
func (m *Manager) sharedSetupLocked(dir string) {
	for _, s := range m.sessions {
		if s.folder.setup != nil && s.folder.place != nil && withinDir(s.realWorktree(), dir) {
			s.folder.setup.shared = true
		}
	}
}

// preparedSet is what the preparation of place's worktree left there. A file
// still in it can go with the worktree; a changed one cannot.
func preparedSet(place *store.WebPlace) map[store.WebPreparedFile]bool {
	set := map[store.WebPreparedFile]bool{}
	if place != nil && place.Prepared != nil {
		for _, f := range *place.Prepared {
			set[f] = true
		}
	}
	return set
}

// preparedAtLocked is the preparedSet of the worktree at path: that of any
// Thread there, as all have the same, or own once the last one is deleted.
func (m *Manager) preparedAtLocked(path string, own *store.WebPlace) map[store.WebPreparedFile]bool {
	if users := m.worktreeThreadsLocked()[path]; len(users) > 0 {
		own = users[0].folder.place
	}
	return preparedSet(own)
}

// mergePrepared is old with made, which replaces the entries of the same path.
func mergePrepared(old *[]store.WebPreparedFile, made []store.WebPreparedFile) *[]store.WebPreparedFile {
	if len(made) == 0 {
		return old
	}
	files := slices.Clone(made)
	if old != nil {
		for _, f := range *old {
			if !slices.ContainsFunc(made, func(m store.WebPreparedFile) bool { return m.Path == f.Path }) {
				files = append(files, f)
			}
		}
	}
	return &files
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
