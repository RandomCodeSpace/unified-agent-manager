package web

import (
	"cmp"
	"context"
	"path"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/shell"
)

const gitGuardLead = "uam git guard: "

// elsewhere is how a git command names another checkout to the guard.
const elsewhere = "git -C <its full path> switch <branch>"

// shellText is the command of a shell call; "" for another tool.
func shellText(use agentapi.ToolUse) string {
	if permissionToolKind(use.Tool) != "shell" {
		return ""
	}
	text, _ := use.Args["command"].(string)
	return text
}

// gitGuard is what the rules need to know of a Thread: its own worktree, "" for
// none, the folder it works in, and whether the owner can approve what they
// refuse (approvable). shared reports a folder that another unfinished Thread
// works in, and otherCheckout one outside the Thread's own checkout.
type gitGuard struct {
	worktree, folder string
	approvable       bool
	shared           func(dir string) bool
	otherCheckout    func(dir string) bool
}

// gitGuardToolUse checks direct Git calls. It cannot interpret every shell command.
func gitGuardToolUse(use agentapi.ToolUse, g gitGuard) string {
	return shell.Walk(shellText(use), cmp.Or(use.Workdir, g.folder, g.worktree), cdTarget, func(call shell.Call) string {
		words := call.Words
		sub, args := gitSubcommand(words)
		// The branch and the edits here are safe from a command that acts on
		// another checkout.
		shared := gitSharedCall(sub, args)
		other := shared != "" && g.actsElsewhere(call)
		if g.worktree != "" && !other && gitChangesBranch(sub, args) {
			return gitGuardLead + "this thread's worktree stays on its own branch. In another checkout, use " + elsewhere + ". To bring a file back here, use git restore <file>."
		}
		if deny := gitGuardCall(words, call.Env); deny != "" {
			if g.approvable {
				switch sub {
				case "reset", "restore", "branch", "worktree":
					return deny + " Inspect what would be lost. If the owner's goal requires it, use uam_request_approval for a supported action. Respect a refusal."
				}
			}
			return deny
		}
		// Look up other Threads only for commands that could take their work.
		if deny := shared; deny != "" && g.shared != nil {
			folder := g.folder
			if call.Moved {
				folder = call.Dir
			}
			if !other && g.worktree == "" && g.shared(folder) {
				return deny
			}
			return gitTargets(call, func(_, value, target string) string {
				if target = gitTargetDir(value, target); target != "" && g.shared(target) {
					return deny
				}
				return ""
			})
		}
		return ""
	})
}

// cdTarget is the folder that cd target leads to from dir, its links resolved.
func cdTarget(dir, target string) string {
	if home := gitTargetDir(target, ""); home != "" {
		return home
	}
	return resolvedPath(rawJoin(dir, target))
}

// actsElsewhere reports a git command in a checkout other than the Thread's
// own: a cd before it or its -C goes there, and it names no other repository
// or working tree.
func (g gitGuard) actsElsewhere(call shell.Call) bool {
	if g.otherCheckout == nil {
		return false
	}
	named, folder := true, ""
	gitTargets(call, func(flag, value, target string) string {
		named, folder = named && (flag == gitMoved || flag == "-C"), gitTargetDir(value, target)
		return ""
	})
	return named && folder != "" && g.otherCheckout(folder)
}

// gitCheckout returns the canonical top of the checkout, or "" when unknown.
func gitCheckout(ctx context.Context, folder string) string {
	if git, err := execpath.Resolve("git"); err == nil {
		return repoTop(ctx, git, folder)
	}
	return ""
}

// An unfinished Thread holds its shared folder. Even an idle Thread's own
// worktree must stay on the branch UAM tracks for it.
func (m *Manager) sharesFolder(ctx context.Context, s *webSession, folder string) bool {
	top := cmp.Or(gitCheckout(ctx, folder), realPath(folder))
	return len(m.tasksIn(top, func(o *webSession) bool {
		return o != s && (o.holdsFolderLocked() || o.folder.place != nil && o.folder.place.Worktree == top)
	})) > 0
}

// gitChangesBranch reports a switch, or a checkout that git reads as one:
// it makes a branch or detaches, or names one thing and no path after --.
func gitChangesBranch(sub string, args []string) bool {
	if sub != "checkout" {
		return sub == "switch"
	}
	opts := gitOptions(args)
	if len(args) > len(opts)+1 || optionSet(opts, 'p', "--patch", "bB") || longOption(opts, "--ours") || longOption(opts, "--theirs") {
		return false
	}
	if shortOption(opts, 'b') || shortOption(opts, 'B') || longOption(opts, "--detach") || longOption(opts, "--orphan") {
		return true
	}
	named := 0
	for _, a := range opts {
		if a == "-" || !strings.HasPrefix(a, "-") {
			named++
		}
	}
	return named == 1
}

// gitSharedCall refuses, in a folder another unfinished Thread works in, the
// git commands that stage, commit or stash its edits or move the branch under
// it.
func gitSharedCall(sub string, args []string) string {
	const lead = gitGuardLead + "another thread is working in this folder. "
	opts := gitCommandOptions(sub, args)
	// With paths, add -u stages only what they name.
	paths := len(args) > len(opts)+1 || slices.ContainsFunc(opts, func(a string) bool { return !strings.HasPrefix(a, "-") })
	switch {
	case sub == "commit" && (shortFlag(opts, 'a', commitValued) || longOption(opts, "--all")),
		sub == "add" && !paths && (shortOption(opts, 'u') || longOption(opts, "--update")),
		sub == "add" && (shortOption(opts, 'A') || longOption(opts, "--all") || slices.ContainsFunc(args, isBlanketPath)):
		return lead + "Commit only your own files: git add <file>..., then git commit without -a; -a, add -u, add -A and add . take in its edits too."
	case sub == "stash" && (len(args) == 0 || strings.HasPrefix(args[0], "-") || args[0] == "push" || args[0] == "save") && len(gitOptions(args))+1 >= len(args):
		return lead + "A stash without paths takes its edits too: use git stash push -m <unique tag> -- <file>..., or commit your own files."
	case gitChangesBranch(sub, args):
		return lead + "Changing the branch here moves it too: stay on this branch, or in a checkout no thread works in use " + elsewhere + ". To bring a file back, use git restore <file>."
	}
	return ""
}

func gitSubcommand(words []string) (string, []string) {
	if len(words) == 0 || path.Base(words[0]) != "git" {
		return "", nil
	}
	i := 1
	for i < len(words) && strings.HasPrefix(words[i], "-") {
		if gitGlobalTakesValue(words[i]) {
			i++
		}
		i++
	}
	if i >= len(words) {
		return "", nil
	}
	return words[i], words[i+1:]
}

// isBlanketPath reports a path that names a whole folder, however it is
// spelled: ., ././, * or one of those from the top of the checkout.
func isBlanketPath(a string) bool {
	rest, top := strings.CutPrefix(a, ":/")
	if !top {
		rest, top = strings.CutPrefix(a, ":(top)")
	}
	if rest == "" {
		return top
	}
	rest = path.Clean(rest)
	return rest == "." || rest == "*"
}

// gitOptions is the part of args before --, where git reads options.
func gitOptions(args []string) []string {
	if sep := slices.Index(args, "--"); sep >= 0 {
		return args[:sep]
	}
	return args
}

// shortOption reports flag in a short option group of opts (-f, -fd).
func shortOption(opts []string, flag byte) bool {
	return slices.ContainsFunc(opts, func(a string) bool {
		return len(a) > 1 && a[0] == '-' && a[1] != '-' && strings.IndexByte(a[1:], flag) >= 0
	})
}

// commitValued are the short options of git commit that take a value.
const commitValued = "mCcFtuS"

// takesNext reports an option that takes the next word as its value.
// A long option can be shortened, and a short one can end a group.
func takesNext(a, short string, long ...string) bool {
	if strings.HasPrefix(a, "--") {
		return len(a) > 2 && slices.ContainsFunc(long, func(name string) bool { return strings.HasPrefix(name, a) })
	}
	return len(a) > 1 && a[0] == '-' && strings.IndexAny(a, short) == len(a)-1
}

// gitCommandOptions skips separate option values before looking for
// flags or the end of options. A pattern for clean can itself be "-n".
func gitCommandOptions(sub string, args []string) []string {
	var short string
	var long []string
	switch sub {
	case "commit":
		short, long = commitValued, []string{"--message", "--reuse-message", "--reedit-message", "--file", "--template"}
	case "clean":
		short, long = "e", []string{"--exclude"}
	case "restore":
		short, long = "sU", []string{"--source", "--conflict", "--pathspec-from-file", "--unified", "--inter-hunk-context"}
	case "stash":
		short, long = "m", []string{"--message", "--pathspec-from-file"}
	default:
		return gitOptions(args)
	}
	var opts []string
	for i := 0; i < len(args) && args[i] != "--"; i++ {
		a := args[i]
		opts = append(opts, a)
		// commit's -u and -S only take attached values.
		attached := sub == "commit" && (strings.HasSuffix(a, "u") || strings.HasSuffix(a, "S"))
		if !attached && takesNext(a, short, long...) {
			i++
		}
	}
	return opts
}

// pushWords are the options of a git push, and its remote and refspecs, without
// the values of the options: a push option for GitLab can be any text.
func pushWords(args []string) (opts, refs []string) {
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--":
			return opts, append(refs, args[i+1:]...)
		case !strings.HasPrefix(a, "-"):
			refs = append(refs, a)
			continue
		case takesNext(a, "o", "--push-option", "--repo", "--receive-pack", "--exec", "--recurse-submodules"):
			i++
		}
		opts = append(opts, a)
	}
	return opts, refs
}

// shortFlag is shortOption for a command whose short options in valued take
// a value: the text after one is that value (-m"fix a" has no -a, -bfix no
// -f).
func shortFlag(opts []string, flag byte, valued string) bool {
	return slices.ContainsFunc(opts, func(a string) bool {
		if i := strings.IndexAny(a, valued); i > 0 {
			a = a[:i]
		}
		return shortOption([]string{a}, flag)
	})
}

// longOption reports the long option name in opts, with or without a
// value, or shortened: git takes any prefix that names one option.
func longOption(opts []string, name string) bool {
	return slices.ContainsFunc(opts, func(a string) bool {
		a, _, _ = strings.Cut(a, "=")
		return len(a) > 2 && strings.HasPrefix(name, a)
	})
}

// optionSet is for an option that makes a command safe. Only its last
// setting counts: git accepts --no-<name>, also shortened, to undo it.
func optionSet(opts []string, flag byte, name, valued string) bool {
	off := "--no-" + strings.TrimPrefix(name, "--")
	for i := len(opts) - 1; i >= 0; i-- {
		word := opts[i : i+1]
		if longOption(word, off) {
			return false
		}
		if shortFlag(word, flag, valued) || longOption(word, name) {
			return true
		}
	}
	return false
}

// gitGuardCall checks one parsed command; quoted text such as a commit
// message is a single word, so it never matches.
func gitGuardCall(words, env []string) string {
	sub, args := gitSubcommand(words)
	if sub == "" {
		return ""
	}
	sets := func(prefix string) bool {
		return slices.ContainsFunc(gitSettings(words[1:len(words)-len(args)-1], env), func(s string) bool { return strings.HasPrefix(s, prefix) })
	}
	opts := gitCommandOptions(sub, args)
	short := func(flag byte) bool { return shortOption(opts, flag) }
	long := func(name string) bool { return longOption(opts, name) }
	switch sub {
	case "reset":
		if long("--hard") || long("--merge") {
			return gitGuardLead + "git reset --hard or --merge discards uncommitted work, including other Threads' in a shared folder; use git restore <file> for your own files, or commit first."
		}
	case "clean":
		if !optionSet(opts, 'n', "--dry-run", "e") && (shortFlag(opts, 'f', "e") || long("--force") || sets("clean.requireforce")) {
			return gitGuardLead + "git clean with force deletes untracked files with no undo; run git clean -n to preview, then remove named files."
		}
	case "checkout", "switch":
		if shortFlag(opts, 'f', "bBcC") || long("--force") || sub == "switch" && long("--discard-changes") {
			return gitGuardLead + "git " + sub + " with force discards uncommitted work; commit it first, or bring named files back with git restore <file>."
		}
		if sub == "checkout" && slices.ContainsFunc(args, isBlanketPath) {
			return gitGuardLead + "git checkout with ., ./, :/ or * discards all uncommitted work; pass explicit paths (git restore <file>...) instead."
		}
	case "restore":
		staged := optionSet(opts, 'S', "--staged", "sU")
		worktree := short('W') || long("--worktree")
		if (!staged || worktree) && slices.ContainsFunc(args, isBlanketPath) {
			return gitGuardLead + "git restore with ., ./, :/ or * discards all uncommitted work; pass explicit paths (git restore <file>...) instead."
		}
	case "branch":
		force := short('f') || long("--force")
		if short('D') || (short('d') || long("--delete")) && force {
			return gitGuardLead + "force-deleting a branch loses unmerged commits; use git branch -d <branch>, which refuses unmerged branches."
		}
		if short('M') || (short('m') || long("--move")) && force {
			return gitGuardLead + "force-renaming a branch overwrites the branch that has the new name; use git branch -m, which refuses when it exists."
		}
	case "update-ref":
		if short('d') {
			return gitGuardLead + "git update-ref -d deletes a ref with no check; use git branch -d <branch>, which refuses unmerged branches."
		}
	case "worktree":
		if len(opts) > 0 && opts[0] == "remove" && (short('f') || longOption(opts[1:], "--force")) {
			return gitGuardLead + "worktrees are uam's to remove; settle the thread or let the owner remove it in Settings instead of git worktree remove --force."
		}
	case "push":
		var refs []string
		opts, refs = pushWords(args)
		if optionSet(opts, 'n', "--dry-run", "o") {
			return "" // it changes nothing
		}
		if shortFlag(opts, 'f', "o") || long("--force") || slices.ContainsFunc(refs, func(a string) bool { return strings.HasPrefix(a, "+") }) {
			return gitGuardLead + "use git push --force-with-lease, which refuses to overwrite commits you have not seen, not --force, -f or a +refspec."
		}
		if long("--mirror") || long("--prune") {
			return gitGuardLead + "git push --mirror and --prune delete every branch on the remote that is not here; push your own branch by name."
		}
		if shortFlag(opts, 'd', "o") || long("--delete") || slices.ContainsFunc(refs, func(a string) bool { return len(a) > 1 && a[0] == ':' }) {
			return pushDeletes
		}
	case "stash":
		if gitGuardStash(args) {
			return gitGuardLead + "the stash stack is shared by every worktree of the repository: use git stash push -m <unique tag>, then git stash apply and drop by its ref, or make a WIP commit."
		}
	}
	return ""
}

// gitGlobalTakesValue reports a git option before the command whose value
// is the next word.
func gitGlobalTakesValue(word string) bool {
	switch word {
	case "-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--exec-path", "--super-prefix":
		return true
	}
	return false
}

// gitSettings are the settings a git command is given for itself, by its
// options before the command or by env, in lower case.
func gitSettings(global, env []string) (settings []string) {
	for i, w := range global {
		if value, ok := strings.CutPrefix(w, "--config-env="); ok {
			settings = append(settings, strings.ToLower(value))
		} else if i > 0 && (global[i-1] == "-c" || global[i-1] == "--config-env") {
			settings = append(settings, strings.ToLower(w))
		}
	}
	for _, e := range env {
		if name, value, _ := strings.Cut(e, "="); shell.IsGitEnv(name) && !slices.Contains(shell.GitScopeEnv, name) {
			for _, setting := range strings.Fields(value) {
				settings = append(settings, strings.ToLower(strings.Trim(setting, "'")))
			}
		}
	}
	return settings
}

// gitMoved is the flag gitTargets gives for the folder a cd changed to.
const gitMoved = "in"

// gitTargets calls check with each folder a git command's -C, --git-dir,
// --work-tree, -c core.worktree or GIT_DIR-like variable names, and with the
// one a cd before it changed to when no -C follows; it returns the first
// refusal. target is the value read from the call's folder, after any
// earlier -C, with its links resolved; it is "" for a value starting with
// ~, which the shell expands. Empty values are skipped.
func gitTargets(call shell.Call, check func(flag, value, target string) string) string {
	words, dir := call.Words, call.Dir
	if len(words) == 0 || path.Base(words[0]) != "git" {
		return ""
	}
	_, args := gitSubcommand(words)
	if call.Moved && !slices.Contains(words[:len(words)-len(args)], "-C") {
		if deny := check(gitMoved, dir, dir); deny != "" {
			return deny
		}
	}
	outside := func(flag, value string) string {
		if value == "" {
			return ""
		}
		target := ""
		if !strings.HasPrefix(value, "~") {
			target = resolvedPath(rawJoin(dir, value))
		}
		return check(flag, value, target)
	}
	for _, e := range call.Env {
		if name, value, _ := strings.Cut(e, "="); slices.Contains(shell.GitScopeEnv, name) {
			if deny := outside(name+"=", value); deny != "" {
				return deny
			}
		}
	}
	for i := 1; i < len(words) && strings.HasPrefix(words[i], "-"); i++ {
		flag, value, inline := strings.Cut(words[i], "=")
		if flag == "-c" && i+1 < len(words) {
			i++
			if key, v, ok := strings.Cut(words[i], "="); ok && strings.EqualFold(key, "core.worktree") {
				if deny := outside("-c core.worktree=", v); deny != "" {
					return deny
				}
			}
			continue
		}
		if flag != "-C" && flag != "--git-dir" && flag != "--work-tree" {
			if gitGlobalTakesValue(words[i]) {
				i++
			}
			continue
		}
		if !inline {
			if i+1 >= len(words) {
				return ""
			}
			i++
			value = words[i]
		}
		if deny := outside(flag, value); deny != "" {
			return deny
		}
		if flag == "-C" && value != "" {
			dir = resolvedPath(rawJoin(dir, value))
		}
	}
	return ""
}

// gitGuardStash reports a stash call that adds an unnamed entry or acts on
// the top entry, which may belong to another worktree.
func gitGuardStash(args []string) bool {
	named := optionSet(gitCommandOptions("stash", args), 'm', "--message", "")
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		return !named
	}
	refs := slices.ContainsFunc(args[1:], func(a string) bool { return !strings.HasPrefix(a, "-") })
	switch args[0] {
	case "push":
		return !named
	case "save":
		// The older spelling takes a message option or words after
		// the options. A context count is not a message.
		var message string
		for i := 1; i < len(args); i++ {
			a, word := args[i], args[i:i+1]
			switch {
			case a == "--":
				return strings.TrimSpace(message+strings.Join(args[i+1:], " ")) == ""
			case takesNext(a, "U", "--unified", "--inter-hunk-context"):
				i++
			case longOption(word, "--no-message"):
				message = ""
			case takesNext(a, "m", "--message") && i+1 < len(args):
				i++
				message = args[i]
			case longOption(word, "--message"):
				_, message, _ = strings.Cut(a, "=")
			case shortOption(word, 'm'):
				_, message, _ = strings.Cut(a, "m")
			case !strings.HasPrefix(a, "-") && strings.TrimSpace(a) != "":
				return false
			}
		}
		return strings.TrimSpace(message) == ""
	case "pop", "clear":
		return true
	case "apply", "drop":
		return !refs
	}
	return false
}
