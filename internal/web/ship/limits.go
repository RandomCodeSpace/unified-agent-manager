package web

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"mvdan.cc/sh/v3/syntax"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/shell"
)

// shipAllowsLocked reports whether the owner's Ship click already allowed the
// request ix, whatever s's mode: only in a turn one of the Ship's own messages
// started, not in one of the owner's or of another Thread. To leave the
// provider's sandbox is more than the click gave: the repository's hooks would
// leave it too. So is a question about another path or an address, and a command
// in a folder that is not known. Nor does the click hold for a turn the owner
// stops. While ix.judged it is not known yet (judgeShipLocked). The caller holds
// mu.
func (m *Manager) shipAllowsLocked(s *webSession, ix *interaction) bool {
	if !s.shipping() || s.stopping() || s.turn.activeTiming < 0 || s.turn.origin != turnShip || ix.Kind != agentapi.InteractionPermission || ix.LeavesSandbox || ix.Cwd == "" || ix.PathAccess != "" || len(ix.URLs) > 0 {
		ix.ship = nil
		return false
	}
	l := shipLimits{repo: s.ship.current.Repo, branch: s.ship.current.Branch, base: s.ship.current.Base, folder: s.workdir, cwd: ix.Cwd}
	if v := ix.ship; v == nil || v.limits != l || v.command != ix.Command {
		m.judgeShipLocked(s, ix, l)
	}
	return ix.ship.allowed
}

// shipVerdict is whether limits allow command, false until known.
type shipVerdict struct {
	limits         shipLimits
	command        string
	known, allowed bool
}

// judged reports whether ix waits for its shipVerdict.
func (ix *interaction) judged() bool {
	return ix.ship != nil && !ix.ship.known
}

// judgeShipLocked finds out whether l allows ix's command without holding mu:
// that reads the disk, and a slow one would hold up every Thread. Then the whole
// decision runs again, on what holds by then: ix is answered, or waits for the
// owner, as it does after a stop and when the disk takes too long. The caller
// holds mu.
func (m *Manager) judgeShipLocked(s *webSession, ix *interaction, l shipLimits) {
	v := &shipVerdict{limits: l, command: ix.Command}
	ix.ship = v
	hook, stopSeq := m.shipRuleHook, s.stop.seq
	answer := func(allowed bool) {
		defer log.Recover("ship permission", &m.mu)
		m.mu.Lock()
		defer m.mu.Unlock()
		if ix.ship != v || v.known {
			return
		}
		before := m.summaryLocked(s)
		v.known, v.allowed = true, allowed && s.stop.seq == stopSeq
		if ix.State != agentapi.InteractionPending || s.removed || m.closed {
			return
		}
		m.decideAgainLocked(s, ix)
		if ix.ship == v && v.allowed {
			ix.ship = nil // held for another reason: a later look reads the disk again
		}
		m.changedLocked(s, before)
	}
	late := time.AfterFunc(m.shipRuleWait, func() { answer(false) })
	m.wg.Go(func() {
		if hook != nil {
			hook()
		}
		allowed := false
		func() {
			defer log.Recover("ship rules") // then the owner decides
			allowed = v.limits.allow(v.command)
		}()
		late.Stop()
		answer(allowed)
	})
}

// decideAgainLocked decides ix, which waited for its shipVerdict, on what holds
// now. The caller holds mu and publishes the Thread.
func (m *Manager) decideAgainLocked(s *webSession, ix *interaction) {
	if !m.autoAllowLocked(s, ix) && !ix.claimed() {
		m.childAskOnceLocked(s, ix)
	}
	m.publishInteractionLocked(s, ix)
}

// shipLimits is what a Ship's click allows: its repository on the host, its
// branch, its base, the Thread's folder, and the folder a command runs in,
// which has to be that or a folder of the same repository below it.
type shipLimits struct{ repo, branch, base, folder, cwd string }

// allow reports whether command does nothing but commit, push the branch to
// origin by name and without force, and open its request into the base. Text
// the shell computes, a redirect, a variable, another program or an option not
// listed here makes it false, and the owner is asked as usual.
func (l shipLimits) allow(command string) bool {
	if !l.inRepository() {
		return false
	}
	f, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(command), "")
	return err == nil && len(f.Stmts) > 0 && !slices.ContainsFunc(f.Stmts, func(st *syntax.Stmt) bool { return !l.statement(st) })
}

// inRepository reports whether cwd, its links resolved, is the Thread's folder
// or below it with no other repository on the way: there git add, commit and
// push are of that one, and its origin is another address.
func (l shipLimits) inRepository() bool {
	dir, err := filepath.EvalSymlinks(l.cwd)
	folder := realPath(l.folder)
	if err != nil || !filepath.IsAbs(dir) || !feature.InDir(folder, dir) {
		return false
	}
	for ; dir != folder; dir = filepath.Dir(dir) {
		// A bare one has no .git; git finds it by its HEAD.
		for _, mark := range []string{".git", "HEAD"} {
			if _, err := os.Lstat(filepath.Join(dir, mark)); !errors.Is(err, fs.ErrNotExist) {
				return false
			}
		}
	}
	return true
}

func (l shipLimits) statement(st *syntax.Stmt) bool {
	if st == nil || st.Background || st.Coprocess || st.Negated || len(st.Redirs) > 0 {
		return false
	}
	switch c := st.Cmd.(type) {
	case *syntax.BinaryCmd:
		return c.Op == syntax.AndStmt && l.statement(c.X) && l.statement(c.Y)
	case *syntax.CallExpr:
		words := make([]string, len(c.Args))
		for i, w := range c.Args {
			word, ok := shell.Plain(w)
			if !ok {
				return false
			}
			words[i] = word
		}
		return len(words) >= 2 && (len(c.Assigns) == 0 || markedCommit(c.Assigns, words)) && l.call(words)
	}
	return false
}

// markedCommit reports whether assigns before the call words is what uam itself
// puts before a git commit of a GitLab branch (markGitLabCommits). It names the
// commit in the branch's reflog, and changes nothing that git does.
func markedCommit(assigns []*syntax.Assign, words []string) bool {
	a := assigns[0]
	if len(assigns) != 1 || words[0] != "git" || words[1] != "commit" || a.Name == nil || a.Name.Value != "GIT_REFLOG_ACTION" || a.Append || a.Index != nil || a.Value == nil {
		return false
	}
	mark, ok := shell.Plain(a.Value)
	return ok && strings.HasPrefix(mark, feature.CommitMark)
}

func (l shipLimits) call(words []string) bool {
	text := func(string) bool { return true }
	is := func(want string) func(string) bool { return func(v string) bool { return v == want } }
	args := words[2:]
	switch words[0] + " " + words[1] {
	case "git add":
		_, _, ok := onlyFlags(args, nil, "-A", "--all", "-u", "--update", "-v")
		return ok
	case "git commit":
		// Its message, and nothing that reads another file or commit.
		_, _, ok := onlyFlags(args, map[string]func(string) bool{"-m": text, "--message": text, "-am": text}, "-a", "--all", "-s", "--signoff", "-S", "--gpg-sign", "-q", "--quiet")
		return ok
	case "git push":
		rest, _, ok := onlyFlags(args, nil, "-u", "--set-upstream", "-q", "--quiet")
		return ok && len(rest) == 2 && rest[0] == "origin" && slices.Contains([]string{l.branch, "HEAD:" + l.branch, "HEAD:refs/heads/" + l.branch, l.branch + ":" + l.branch}, rest[1])
	}
	if len(args) == 0 || args[0] != "create" {
		return false
	}
	var flags map[string]func(string) bool
	var bare, into, from []string
	switch words[0] + " " + words[1] {
	case "gh pr":
		into, from = []string{"--base", "-B"}, []string{"--head", "-H"}
		// No --body-file: the file can be one that git leaves out of the
		// repository, and the text of a request is read by others.
		flags = map[string]func(string) bool{"--title": text, "-t": text, "--body": text, "-b": text}
		bare = []string{"--fill", "-f", "--fill-first", "--fill-verbose"}
	case "glab mr":
		into, from = []string{"--target-branch", "-b"}, []string{"--source-branch", "-s"}
		flags = map[string]func(string) bool{"--title": text, "-t": text, "--description": text, "-d": text}
		bare = []string{"--fill", "-f", "--yes", "-y", "--no-editor", "--squash-before-merge", "--remove-source-branch"}
	default:
		return false
	}
	for _, name := range into {
		flags[name] = is(l.base)
	}
	for _, name := range from {
		flags[name] = is(l.branch)
	}
	origin := []string{"--repo", "-R"}
	for _, name := range origin {
		flags[name] = is(l.repo)
	}
	rest, given, ok := onlyFlags(args[1:], flags, bare...)
	// The repository and both branches by name: what the program would pick
	// instead can be the one a fork came from, another folder's branch or another
	// base.
	has := func(names []string) bool {
		return slices.ContainsFunc(names, func(n string) bool { return slices.Contains(given, n) })
	}
	return ok && len(rest) == 0 && l.repo != "" && has(origin) && has(into) && has(from)
}

// onlyFlags splits args into the options given and the rest, and reports
// whether every option is a listed one: values' take a value it accepts, as
// the next word or after "=", bare ones none. After "--" all is the rest.
func onlyFlags(args []string, values map[string]func(string) bool, bare ...string) (rest, given []string, ok bool) {
	for i := 0; i < len(args); i++ {
		if args[i] == "--" {
			return append(rest, args[i+1:]...), given, true
		}
		name, value, inline := strings.Cut(args[i], "=")
		accept := values[name]
		switch {
		case !strings.HasPrefix(args[i], "-"):
			rest = append(rest, args[i])
			continue
		case slices.Contains(bare, args[i]):
		case accept == nil:
			return nil, nil, false
		case !inline:
			if i++; i >= len(args) || !accept(args[i]) {
				return nil, nil, false
			}
		case !accept(value):
			return nil, nil, false
		}
		given = append(given, name)
	}
	return rest, given, true
}
