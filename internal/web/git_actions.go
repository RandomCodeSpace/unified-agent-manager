package web

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Git actions: the owner sets up a repository or reverts a Thread's change
// from the web; commits, pushes and pulls happen in the conversation. Every
// call is the git CLI with structured arguments, literal pathspecs after --,
// no terminal prompts and a time limit. Write actions are refused while a
// Task in the same repository is mid-turn, starting, or has subagents or
// background jobs running, and no turn starts there while one runs.
const (
	// gitWriteTimeout bounds one git write action (hooks run).
	gitWriteTimeout = 2 * time.Minute
	// maxGitOutput is the tail of a write action's output kept to show.
	maxGitOutput = 8 << 10

	codeGitBusy = "git_busy"
)

// gitTarget is a Task's directory and Project for a git action.
type gitTarget struct {
	session    *webSession
	workdir    string
	projectID  string
	projectDir string
	scratch    bool
}

func (m *Manager) gitTarget(id string) (gitTarget, error) {
	s, err := m.lookup(id)
	if err != nil {
		return gitTarget{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	t := gitTarget{session: s, workdir: s.workdir, projectID: s.projectID, projectDir: s.workdir}
	if p := m.projects[s.projectID]; p != nil {
		t.projectDir = p.Dir
		t.scratch = p.Scratch
	}
	return t, nil
}

// taskFiles returns the repository paths the Task s's edit tools touched and
// those other Tasks' touched. They come from the Tasks' edit records, which
// outlive trimmed and evicted transcripts; archived Tasks and branches that ran no turn of their own
// (inheritedOnly) do not count as others.
func (m *Manager) taskFiles(s *webSession, top string) (mine, others map[string]bool) {
	type work struct {
		dir   string
		paths []string
	}
	var own work
	var rest []work
	m.mu.Lock()
	for _, o := range m.sessions {
		if o.removed || len(o.edits) == 0 || o != s && (o.stage == StageArchived || o.inheritedOnly()) {
			continue
		}
		w := work{o.workdir, slices.Collect(maps.Keys(o.edits))}
		if o == s {
			own = w
		} else {
			rest = append(rest, w)
		}
	}
	m.mu.Unlock()
	resolve := func(dir string, paths []string, into map[string]bool) {
		names := newRepoPaths(top, dir)
		for _, p := range paths {
			for _, rel := range names.written(p) {
				into[rel] = true
			}
		}
	}
	mine, others = map[string]bool{}, map[string]bool{}
	resolve(own.dir, own.paths, mine)
	for _, w := range rest {
		resolve(w.dir, w.paths, others)
	}
	return mine, others
}

// tasksIn returns the Tasks, not removed, for which pick holds and whose
// directory is in the repository or folder top. pick runs under mu; paths are
// resolved outside it.
func (m *Manager) tasksIn(top string, pick func(*webSession) bool) []*webSession {
	type task struct {
		s   *webSession
		dir string
	}
	var picked []task
	m.mu.Lock()
	for _, s := range m.sessions {
		if !s.removed && pick(s) {
			picked = append(picked, task{s, s.workdir})
		}
	}
	m.mu.Unlock()
	top = realPath(top)
	var in []*webSession
	for _, t := range picked {
		if inDir(top, realPath(t.dir)) {
			in = append(in, t.s)
		}
	}
	return in
}

// repoBusy says why write actions in the repository or folder top must
// wait: a Task whose directory is in it could still be writing there, by the
// rules that keep a Task from being settled (settleableLocked): mid-turn,
// starting, prompts queued, subagents or background jobs running. It returns
// "" when none is.
func (m *Manager) repoBusy(top string) string {
	busy := m.tasksIn(top, func(s *webSession) bool { return s.settleableLocked() != nil })
	names := make([]string, 0, len(busy))
	m.mu.Lock()
	for _, s := range busy {
		names = append(names, clipRunes(displaytext.Sanitize(firstNonEmpty(s.name, s.title, "A thread")), maxNameRunes))
	}
	m.mu.Unlock()
	slices.Sort(names)
	switch len(names) {
	case 0:
		return ""
	case 1:
		return fmt.Sprintf("“%s” is still working in this repository. Wait for it to finish.", names[0])
	case 2:
		return fmt.Sprintf("“%s” and 1 other thread are still working in this repository. Wait for them to finish.", names[0])
	default:
		return fmt.Sprintf("“%s” and %d other threads are still working in this repository. Wait for them to finish.", names[0], len(names)-1)
	}
}

// realPath is path with its symbolic links resolved, or path itself when
// they cannot be.
func realPath(path string) string {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		return real
	}
	return path
}

// inDir reports whether dir is top or inside it, top's worktrees folder
// left out.
func inDir(top, dir string) bool {
	rel, err := filepath.Rel(top, dir)
	return err == nil && filepath.IsLocal(rel) && !inWorktreesFolder(rel)
}

// inWorktreesFolder reports whether rel, a path relative to a folder, is in
// that folder's worktrees folder: the worktrees uam makes inside a
// repository are other Threads' folders, not part of the repository's own.
func inWorktreesFolder(rel string) bool {
	first, _, _ := strings.Cut(rel, string(filepath.Separator))
	return first == worktreesFolder
}

// gitWriteLocked is the end of the git write action running in the
// repository that holds the real path dir, nil when none runs there.
func (m *Manager) gitWriteLocked(dir string) chan struct{} {
	for top, done := range m.gitWrites {
		if inDir(top, dir) {
			return done
		}
	}
	return nil
}

// beginWrite refuses a write action in top while a Task there could still
// be writing (repoBusy) or another write action runs there; otherwise it
// returns the function that ends the action. From the start until then, a
// turn starting in top waits (Manager.send), so none starts mid-write.
func (m *Manager) beginWrite(top string) (func(), error) {
	top = realPath(top)
	m.mu.Lock()
	for other := range m.gitWrites {
		if inDir(other, top) || inDir(top, other) {
			m.mu.Unlock()
			return nil, &Error{Status: http.StatusConflict, Code: codeGitBusy, Message: "Another git action is running in this repository. Try again when it finishes."}
		}
	}
	if m.gitWrites == nil {
		m.gitWrites = map[string]chan struct{}{}
	}
	done := make(chan struct{})
	m.gitWrites[top] = done
	m.mu.Unlock()
	end := func() {
		m.mu.Lock()
		delete(m.gitWrites, top)
		m.mu.Unlock()
		close(done)
	}
	// Checked once the action holds the repository: a turn that started
	// before shows here, and one starting from now on waits for end.
	if busy := m.repoBusy(top); busy != "" {
		end()
		return nil, &Error{Status: http.StatusConflict, Code: codeGitBusy, Message: busy}
	}
	return end, nil
}

// openWriteRepo opens the Task's repository for a write action.
func (m *Manager) openWriteRepo(ctx context.Context, id string) (gitTarget, *gitRepo, func(), error) {
	t, err := m.gitTarget(id)
	if err != nil {
		return t, nil, nil, err
	}
	repo, reason, err := openRepo(ctx, t.workdir)
	if err != nil {
		return t, nil, nil, err
	}
	if repo == nil {
		return t, nil, nil, newError(http.StatusConflict, "%s", reason)
	}
	unlock, err := m.beginWrite(repo.top)
	if err != nil {
		return t, nil, nil, err
	}
	return t, repo, unlock, nil
}

// GitInit sets up a repository in the Task's Project directory, only when
// git says that directory is in none, and re-reads the Project's branch.
func (m *Manager) GitInit(ctx context.Context, id string) error {
	t, err := m.gitTarget(id)
	if err != nil {
		return err
	}
	if t.scratch {
		return newError(http.StatusConflict, "git cannot be set up in No Project")
	}
	switch _, noGit := readBranch(ctx, t.projectDir); noGit {
	case noGitRepository:
	case noGitInstalled:
		return newError(http.StatusConflict, gitNotInstalled)
	default:
		return newError(http.StatusConflict, "this folder is already in a Git repository")
	}
	unlock, err := m.beginWrite(t.projectDir)
	if err != nil {
		return err
	}
	defer unlock()
	if _, err := runGitWrite(ctx, t.projectDir, nil, "init"); err != nil {
		return gitFailed("git init failed", err)
	}
	log.Info("git repository initialised from the web", "session", id, "project", t.projectID)
	m.refreshBranches(ctx, true, t.projectID)
	return nil
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

// gitError is a write action git refused: its exit code and the tail of its
// output.
type gitError struct {
	code   int
	output string
}

func (e *gitError) Error() string { return fmt.Sprintf("git exited %d", e.code) }

// gitFailed is a refusal saying what, then git's output when there is any.
func gitFailed(what string, err error) *Error {
	var gerr *gitError
	if errors.As(err, &gerr) {
		if out := strings.TrimSpace(gerr.output); out != "" {
			return newError(http.StatusConflict, "%s:\n%s", what, out)
		}
		return newError(http.StatusConflict, "%s (git exited %d).", what, gerr.code)
	}
	var werr *Error
	if errors.As(err, &werr) {
		return werr
	}
	return newError(http.StatusBadGateway, "%s: %s", what, shortError(err))
}

// runGitWrite runs one git write action in dir with structured arguments
// and gitWriteTimeout. Unlike runGit it runs the repository's hooks, so a
// commit hook can refuse a commit. Pathspecs are literal and git never asks
// on a terminal. It returns the tail of git's combined output, made safe to
// show; a non-zero exit is a *gitError.
func runGitWrite(ctx context.Context, dir string, stdin io.Reader, args ...string) (string, error) {
	return runGitWriteEnv(ctx, dir, stdin, nil, args...)
}

// runGitWriteEnv is runGitWrite with env added to git's environment.
func runGitWriteEnv(ctx context.Context, dir string, stdin io.Reader, env []string, args ...string) (string, error) {
	git, err := lookGit()
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(ctx, gitWriteTimeout)
	defer cancel()
	argv := append([]string{"-C", dir, "-c", "core.fsmonitor=false", literalPathspecs}, args...)
	cmd := exec.CommandContext(ctx, git, argv...) // #nosec G204 G702 -- resolved git binary, fixed commands, user paths after --, no shell.
	cmd.Stdin = stdin
	cmd.Env = slices.Concat(os.Environ(), []string{"GIT_EDITOR=true", "GIT_SEQUENCE_EDITOR=true",
		"LC_ALL=C", "GIT_PAGER=cat", "GIT_LITERAL_PATHSPECS=1"}, networkEnv(ctx, git, dir), gitCeiling(dir), env)
	tail := &tailBuffer{limit: maxGitOutput}
	cmd.Stdout, cmd.Stderr = tail, tail
	cmd.WaitDelay = time.Second
	err = ended(cmd.Run())
	out := strings.TrimSpace(displaytext.SanitizeText(tail.String()))
	if ctx.Err() != nil {
		return out, newError(http.StatusGatewayTimeout, "git did not finish within %s", gitWriteTimeout)
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		return out, &gitError{code: exitErr.ExitCode(), output: out}
	}
	if err != nil {
		return out, newError(http.StatusBadGateway, "git failed: %s", shortError(err))
	}
	return out, nil
}

// networkEnv keeps a git command from asking a person for a password, a
// passphrase or a host key when it reaches a remote, as also a checkout can:
// nobody is there, and it would wait until its time is over. Credential
// helpers and the ssh agent answer as always. The ssh command is only set
// where the owner chose none.
func networkEnv(ctx context.Context, git, dir string) []string {
	env := slices.Concat(gitCredentialEnv, []string{"SSH_ASKPASS_REQUIRE=never"})
	if os.Getenv("GIT_SSH_COMMAND") != "" || os.Getenv("GIT_SSH") != "" {
		return env
	}
	if own, code := gitAnswer(ctx, &gitRepo{git: git, top: dir})("config", "--get", "core.sshCommand"); code != 1 || own != "" {
		return env // git has one, or could not tell
	}
	return append(env, "GIT_SSH_COMMAND=ssh -o BatchMode=yes")
}

// ended is the outcome of a command with a WaitDelay. A command that did its
// work is no failure because something it started in the background, such as
// a helper of a commit hook, still holds its output open. That output can miss
// its end, so git's answers that decide what is kept go by runGit, which does
// not use this.
func ended(err error) error {
	if errors.Is(err, exec.ErrWaitDelay) {
		return nil // only after a successful exit
	}
	return err
}

// gitNotInstalled says what a host without git needs.
const gitNotInstalled = "git is not installed in a standard location on the server. Install it there, for example with sudo apt install git or sudo dnf install git"

// lookGit is the resolved git binary.
func lookGit() (string, error) {
	git, err := execpath.Resolve("git")
	if err != nil {
		return "", newError(http.StatusConflict, gitNotInstalled)
	}
	return git, nil
}

// The handlers.

func (s *Server) handleGitInit(w http.ResponseWriter, r *http.Request) {
	if !decodeOptionalBody(w, r, &struct{}{}) {
		return
	}
	writeNoContent(w, s.m.GitInit(r.Context(), r.PathValue("id")))
}

// tailBuffer keeps the last limit bytes written to it.
type tailBuffer struct {
	buf   []byte
	limit int
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.buf = feature.KeepTail(t.buf, p, t.limit)
	return len(p), nil
}

// String is the tail as valid UTF-8: a character cut at the front, and any
// other invalid byte, is dropped.
func (t *tailBuffer) String() string { return strings.ToValidUTF8(string(t.buf), "") }
