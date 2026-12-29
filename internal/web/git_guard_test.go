package web

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestGitGuardReadsAStashName(t *testing.T) {
	t.Parallel()
	for command, refuse := range map[string]bool{
		"git stash save":                        true,
		"git stash save -u --keep-index":        true,
		"git stash save -U 2":                   true,
		"git stash save --inter-hunk-context 3": true,
		"git stash save --":                     true,
		"git stash save '   '":                  true,
		"git stash save -m ' '":                 true,
		"git stash save --message=":             true,
		"git stash save -m work --no-message":   true,
		"git stash save -qmnotes":               false,
		"git stash save -m notes":               false,
		"git stash save --message=notes":        false,
		"git stash save -u 'work for later'":    false,
		"git stash save -- 'work for later'":    false,
		"git stash push -m 'work for later'":    false,
	} {
		if deny := gitGuardToolUse(shellUse(command), gitGuard{}); (deny != "") != refuse {
			t.Errorf("%s: %q", command, deny)
		}
	}
}

func TestGitGuard(t *testing.T) {
	t.Parallel()
	denied := []string{
		"git reset --hard origin/main",
		"git --git-dir /tmp/x/.git reset --hard",
		"git --work-tree ../w --git-dir ../w/.git reset --hard",
		"/usr/bin/git reset --hard",
		"git push -f",
		"git push --force origin HEAD",
		"git push -uf origin HEAD",
		"git push origin +HEAD:main",
		"git push --force --force-with-lease",
		"git stash",
		"git stash -u",
		"git stash push",
		"git stash pop",
		"git stash pop stash@{1}",
		"git stash apply",
		"git stash drop",
		"git stash clear",
		"git clean -f",
		"git clean -fd",
		"git clean -fdx",
		"git clean -df",
		"git clean --force",
		"git clean --force -d",
		"git checkout .",
		"git checkout ./",
		"git checkout :/",
		"git checkout '*'",
		"git checkout -- .",
		"git checkout HEAD -- .",
		"git checkout HEAD -- :/",
		"git restore .",
		"git restore ./",
		"git restore :/",
		"git restore '*'",
		"git restore -- .",
		"git restore --worktree .",
		"git restore -W .",
		"git restore --staged --worktree .",
		"git restore -SW .",
		"git restore -WS -- ./",
		"git restore --source=HEAD .",
		"git branch -D feat",
		"git branch -vD feat",
		"git branch --delete --force feat",
		"git branch --delete -f feat",
		"git branch -d --force feat",
		"git branch -df feat",
		"git branch -fd feat",
		"git worktree remove -f ../wt",
		"git worktree remove --force ../wt",
		"git worktree remove ../wt -f",
		"git worktree remove --force -- ../wt",
		"echo $(git stash)",
		"for b in a b; do git push -f origin $b; done",
	}
	for _, command := range denied {
		if got := gitGuardToolUse(agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": command}}, gitGuard{}); !strings.HasPrefix(got, gitGuardLead) {
			t.Errorf("%q not refused", command)
		}
	}
	allowed := []string{
		"git add -A",
		"git add .",
		"git add --all && git commit -m x",
		"git commit --no-verify -m x",
		"git commit -n -m x",
		"git push --no-verify",
		"git add internal/web/git_guard.go README.md",
		"git add -p file.go",
		"git commit -m 'never git add -A or git push -f'",
		"git commit -am 'fix: say -A is refused'",
		"git clean -n",
		"git clean -nd",
		"git clean --dry-run",
		"git checkout -- file.go",
		"git checkout HEAD -- a.go b.go",
		"git checkout file.go",
		"git restore file.go",
		"git restore -- a.go b.go",
		"git restore --staged .",
		"git restore -S .",
		"git restore --staged -- .",
		"git restore -S -- :/",
		"git restore --staged --source=HEAD~1 .",
		"git branch -d feat",
		"git branch --delete feat",
		"git branch -a",
		"git worktree list",
		"git worktree remove ../wt",
		"git push -u origin HEAD",
		"git push --force-with-lease origin HEAD",
		"git push --force-with-lease=main:abc123 origin main",
		"git reset --soft HEAD~1",
		"git reset HEAD file.go",
		"git stash push -u -m t3-tag",
		"git stash push --message=t3-tag",
		"git stash list",
		"git stash show -p stash@{0}",
		"git stash apply 3f2a1b",
		"git stash drop stash@{2}",
		"git log --oneline -5 && git status -s",
		"echo git add -A",
		"grep -n 'git push -f' notes.md",
		"gh pr merge 12 --squash",
	}
	for _, command := range allowed {
		if got := gitGuardToolUse(agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": command}}, gitGuard{}); got != "" {
			t.Errorf("%q refused: %s", command, got)
		}
	}
	if got := gitGuardToolUse(agentapi.ToolUse{Tool: "edit", Args: map[string]any{"command": "git clean -f"}}, gitGuard{}); got != "" {
		t.Errorf("non-shell tool refused: %s", got)
	}

	s := &webSession{id: "s"}
	m := &Manager{sessions: map[string]*webSession{"s": s}}
	got := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": "git reset --hard"}})
	if !strings.HasPrefix(got.Deny, gitGuardLead) {
		t.Fatalf("preToolUse did not refuse: %+v", got)
	}
}

func shellUse(command string) agentapi.ToolUse {
	return agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": command}}
}

// The guard reads the git command behind a wrapper, inside a literal sh -c
// script, and through quotes and backslashes the shell drops.
func TestGitGuardReadsWrappedAndQuotedCommands(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		command string
		refused bool
	}{
		{"timeout 60 git push -f", true},
		{"timeout -k 5 30s git reset --hard", true},
		{"env GIT_TRACE=1 git push --force", true},
		{"env -u X git clean -fd", true},
		{"command git reset --hard", true},
		{"builtin command git reset --hard", true},
		{"exec git push -f origin HEAD", true},
		{"nice -n 10 git clean -f", true},
		{"ionice -c 3 git clean -f", true},
		{"nohup git push -f &", true},
		{"setsid git push -f", true},
		{"setsid -w git reset --hard", true},
		{"stdbuf -oL git clean -fdx", true},
		{"stdbuf -o L git reset --hard", true},
		{"flock /tmp/l git reset --hard", true},
		{"flock -w 5 /tmp/sh git reset --hard", true},
		{"flock --timeout 5 -- /tmp/git git push -f", true},
		{"flock --wait 5 /tmp/l git reset --hard", true},
		{"flock --wait=5 /tmp/l git reset --hard", true},
		{"flock /tmp/l -c 'git reset --hard'", true},
		{"flock -x /tmp/l --command 'git push -f'", true},
		{"timeout 5 flock /tmp/l -c 'git reset --hard'", true},
		{"timeout -k 5 --signal=KILL 30s git reset --hard", true},
		{"timeout --signal KILL -- 5 git push -f", true},
		{"taskset 0x1 git reset --hard", true},
		{"taskset -c 0-3 git push -f", true},
		{"prlimit --nofile=1024 git reset --hard", true},
		{"prlimit -o RESOURCE git push -f", true},
		{"chrt -o 0 git reset --hard", true},
		{"chrt -T 10000 -d 0 git push -f", true},
		{"unbuffer git reset --hard", true},
		{"unbuffer -p git push -f", true},
		{"rbash -c 'git reset --hard'", true},
		{"flock /tmp/l rbash -c 'git push -f'", true},
		{"sudo flock /tmp/l git reset --hard", true},
		{"find . -exec flock /tmp/l -c 'git reset --hard' \\;", true},
		{"flock /tmp/l", false},
		{"flock /tmp/l -c", false},
		{"flock /tmp/l -c 'echo ok'", false},
		{"timeout 5", false},
		{"sudo apt-get install -y flock", false},
		{"sudo -u dev git reset --hard", true},
		{"doas git reset --hard", true},
		{"echo a b | xargs git clean -f", true},
		{"xargs -n 1 -I {} git push -f origin {}", true},
		{"/usr/bin/time -v git reset --hard", true},
		{"time git push -f", true},
		{"sudo env X=1 timeout 5 /usr/bin/git push -f", true},
		{"sh -c 'git push -f'", true},
		{`bash -c "git reset --hard origin/main"`, true},
		{"bash -lc 'cd repo && git clean -fd'", true},
		{"/bin/sh -ec 'git clean -f'", true},
		{"bash -o pipefail -c 'git push --force'", true},
		{"bash -c -o pipefail 'git push -f'", true},
		{"bash -cO extglob 'git clean -f'", true},
		{`sh -c "echo $name && git clean -f"`, true},
		{"bash -c -o pipefail 'git status' 'git clean -f'", false},
		{"bash script.sh -c 'git clean -f'", false},
		{"timeout 30 bash -c 'git push --force'", true},
		{`bash -c "sh -c 'git push -f'"`, true},
		{`git push -f""`, true},
		{`git push ""-f`, true},
		{`git reset --hard""`, true},
		{`git reset --h""ard`, true},
		{`git reset "--hard"''`, true},
		{`git clean -f''`, true},
		{`'git' push -f`, true},
		{`"git" "push" "--force"`, true},
		{`\git push -f`, true},
		{`git push \-f`, true},
		{`g\it reset --hard`, true},
		{`git reset --ha\rd`, true},
		{`git reset "--ha\rd"`, false}, // inside double quotes the backslash stays: not --hard
		{`find . -name '*.orig' -exec git clean -f {} +`, true},
		{`find . -type d -execdir git reset --hard \;`, true},
		{`find . -name x -exec timeout 5 sh -c 'git push -f' \;`, true},
		{`find . -name x -exec true \; -ok git clean -f \;`, true},
		{"git push $'--force'", true},
		{`git reset $'--h\x61rd'`, true},
		{`find . -name git -exec ls {} \;`, false},
		{`find . -name '*.go' -exec git add {} +`, false},
		{`git commit -m $'fix\n\ngit push -f is refused'`, false},
		{"timeout 60 git push -u origin HEAD", false},
		{"timeout 60 git push --force-with-lease origin HEAD", false},
		{"env GIT_TRACE=1 git status", false},
		{"command -v git", false},
		{"sudo apt-get install -y git", false},
		{"xargs git add < files.txt", false},
		{"bash -c 'git status && git log --oneline -3'", false},
		{"bash -c 'echo git push -f'", false},
		{"sh -c 'go test ./...'", false},
		{"bash script.sh 'git push -f'", false},
		{"timeout 5 grep -rn 'git push -f' docs", false},
		{`git commit -m "say \"git push -f\" is refused"`, false},
		{`git log --grep="push -f"`, false},
		{`git commit -m ""`, false},
	} {
		if got := gitGuardToolUse(shellUse(tc.command), gitGuard{}); (got != "") != tc.refused || tc.refused && !strings.HasPrefix(got, gitGuardLead) {
			t.Errorf("%q: refused %q, want refused=%v", tc.command, got, tc.refused)
		}
	}
}

// Pushes that delete remote branches, forced checkouts, and the other forms
// that lose work are refused; their everyday neighbours still run.
func TestGitGuardRefusesMoreDestructiveForms(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		command string
		refused bool
	}{
		{"git push origin --delete feature-x", true},
		{"git push origin -d feature-x", true},
		{"git push -d origin feature-x", true},
		{"git push origin :feature-x", true},
		{"git push origin :refs/heads/feature-x", true},
		{"git push origin main :feature-x", true},
		{"git push --mirror", true},
		{"git push --mirror origin", true},
		{"git push --prune origin", true},
		{"git push -fu origin HEAD", true},
		{"git push --force-with-lease --force origin HEAD", true},
		{"git push origin +main", true},
		{"git push --mirr origin", true},
		{"git push --del origin feature-x", true},
		{"git push --forc origin HEAD", true},
		{"git reset --har", true},
		{"git clean --forc", true},
		{"git checkout -f main", true},
		{"git checkout --force", true},
		{"git checkout -fb feature", true},
		{"git switch -fc feature", true},
		{"git checkout -bfix", false},
		{"git switch -Cfeature", false},
		{"git switch -f main", true},
		{"git switch --force main", true},
		{"git switch --discard-changes main", true},
		{"git reset --merge HEAD~1", true},
		{"git branch -M main", true},
		{"git branch -m -f old new", true},
		{"git branch --move --force old new", true},
		{"git update-ref -d refs/heads/feature", true},
		{"git push origin feature-x", false},
		{"git push origin HEAD:refs/heads/feature-x", false},
		{"git push origin HEAD:main", false},
		{"git push --dry-run origin HEAD", false},
		{"git push --follow-tags origin HEAD", false},
		{"git push --force-with-lease --force-if-includes origin HEAD", false},
		{"git push --porcelain -u origin HEAD", false},
		{"git push --progress origin HEAD", false},
		{"git push -o ci.skip origin HEAD", false},
		{"git checkout main", false},
		{"git checkout -b feature", false},
		{"git switch main", false},
		{"git switch -c feature", false},
		{"git switch --detach HEAD~1", false},
		{"git reset --keep HEAD~1", false},
		{"git reset --mixed HEAD~1", false},
		{"git branch -m old new", false},
		{"git branch --merged", false},
		{"git branch --format='%(refname)'", false},
		{"git branch --show-current", false},
		{"git update-ref refs/heads/x abc123", false},
		{"git -c user.name=x commit -m y", false},
		{"git -c core.pager=cat log -1", false},
		{"git commit --amend --no-edit", false},
		{"git commit --allow-empty -m x", false},
		{"git commit -am x", false},
		{"git add -u", false},
		// Every spelling of the whole folder.
		{"git checkout -- ././", true},
		{"git restore ':(top)'", true},
		// The command env -S splits, and settings given for one command.
		{`env -S "git reset --hard"`, true},
		{`env -S"git reset" --hard`, true},
		{`timeout 5 env -i --split-string='git push -f' origin HEAD`, true},
		{`env -S "git status"`, false},
		{"git -c clean.requireForce=false clean -d", true},
		{"git -c clean.requireForce=false clean -nd", false},
		{"git --config-env clean.requireForce=F clean -d", true},
		{"export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=clean.requireforce GIT_CONFIG_VALUE_0=false; git clean -d", true},
		{"git -c core.hooksPath=/dev/null commit -m x", false},
		{"env GIT_CONFIG_PARAMETERS=\"'clean.requireforce=false'\" git clean -d", true},
		// A script a shell can read only in part.
		{"git reset --hard\n)", true},
		{"git status\n)", false},
	} {
		if got := gitGuardToolUse(shellUse(tc.command), gitGuard{}); (got != "") != tc.refused || tc.refused && !strings.HasPrefix(got, gitGuardLead) {
			t.Errorf("%q: refused %q, want refused=%v", tc.command, got, tc.refused)
		}
	}
}

// A git command runs in the folder the commands before it changed to, and
// in the repository an exported variable names.
func TestGitGuardFollowsTheFolder(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	own, other, plain := filepath.Join(root, "own"), filepath.Join(root, "other"), filepath.Join(root, "plain")
	for _, dir := range []string{filepath.Join(own, "web"), other, plain} {
		noErr(t, os.MkdirAll(dir, 0o755))
	}
	inOther := func(dir string) bool { return withinDir(other, dir) }
	guard := gitGuard{worktree: own, folder: own, shared: inOther}
	shared := gitGuard{folder: own, shared: inOther}
	for _, tc := range []struct {
		command string
		g       gitGuard
		refused bool
	}{
		{"cd " + other + " && git commit -am x", guard, true},
		{"cd ../other && git commit -am x", guard, true},
		{"cd web && cd ../../other && git commit -am x", guard, true},
		{"pushd ../other; git commit -am x", guard, true},
		{"cd ../other && git status", guard, false},
		{"cd ../other && git log --oneline", guard, false},
		{"cd web; cd ../../other; cd -; git commit -am x", guard, false},
		{"pushd ../other; popd; git commit -am x", guard, false},
		{"bash -c 'cd ../other && git commit -am x'", guard, true},
		{"env -C ../other git commit -am x", guard, true},
		{"(cd ../other && ls); git commit -am x", guard, false},
		{"echo $(cd ../other && git add -u)", guard, true},
		{"cd web && git add -A && git commit -am x", guard, false},
		{"cd ../other && git -C " + own + " status", guard, false},
		{"cd ../plain && git init -q && git commit -am x", guard, false},
		{`cd "$D" && git status`, guard, false},
		{"export GIT_DIR=../other/.git; git commit -am x", guard, true},
		{"GIT_WORK_TREE=../other; export GIT_WORK_TREE; git commit -am x", guard, true},
		{"env GIT_DIR=../other/.git git commit -am x", guard, true},
		{"export GIT_DIR=../other/.git; unset GIT_DIR; git commit -am x", guard, false},
		{"export GIT_PAGER=cat; git log -1", guard, false},
		{"cd ../other && git commit -m x a.go", guard, false},
		{"cd web && git commit -am x", guard, false},
		{"cd ../other && git commit -am x", shared, true},
		{"cd web && git commit -am x", shared, false},
		{"git switch main --", guard, true},
		{"git checkout main --", guard, true},
		{"git checkout -b x --", guard, true},
		{"git checkout main -- a.go", guard, false},
	} {
		use := shellUse(tc.command)
		use.Workdir = own
		if got := gitGuardToolUse(use, tc.g); (got != "") != tc.refused {
			t.Errorf("%q: refused %q, want refused=%v", tc.command, got, tc.refused)
		}
	}
}

// Without the call's folder, relative values are read from the worktree.
func TestGitGuardReadsACallWithoutItsFolder(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	own, other := filepath.Join(root, "own"), filepath.Join(root, "other")
	noErr(t, os.MkdirAll(own, 0o755))
	noErr(t, os.MkdirAll(other, 0o755))
	g := gitGuard{worktree: own, shared: func(dir string) bool { return withinDir(other, dir) }}
	if gitGuardToolUse(shellUse("git -C ../other commit -am x"), g) == "" || gitGuardToolUse(shellUse("git -C . commit -am x"), g) != "" {
		t.Fatal("a call without its folder is not read from the worktree")
	}
}

// The guard reads what a script prints for a shell of its own, and the lines
// that parse when the whole does not.
func TestGitGuardReadsTheTextOfAScript(t *testing.T) {
	t.Parallel()
	for command, refused := range map[string]bool{
		`bash -c "$(echo git reset --hard)"`:                                  true,
		`bash -c "$(printf 'git push -f origin %s' main)"`:                    true,
		`bash -c "$(printf 'git push -f origin b%d' "$N")"`:                   true,
		"bash -c \"$(cat <<'EOF'\ngit clean -fd\nEOF\n)\"":                    true,
		`bash -c "${CMD:-git reset --hard}"`:                                  true,
		`bash -c "git push $F; git reset --hard"`:                             true,
		"git reset --hard\nit's\n":                                            true,
		"ls -la\nit's\n":                                                      false,
		`bash -c "$(printf 'git log --format=%s -%d' x 5)"`:                   false,
		`bash -c "$(echo git reset --hard | tee log)"`:                        false, // what another program prints
		`git commit -m "$(printf 'fix: %s\n' 'no git reset --hard in here')"`: false,
	} {
		if got := gitGuardToolUse(shellUse(command), gitGuard{}); (got != "") != refused {
			t.Errorf("%q: refused %q, want refused=%v", command, got, refused)
		}
	}
	if got := gitGuardToolUse(agentapi.ToolUse{Tool: "read_bash", Args: map[string]any{"command": "git push -f"}}, gitGuard{}); got != "" {
		t.Errorf("read_bash refused: %s", got)
	}
}

// The guard reads any text without a failure of its own.
func FuzzGitGuard(f *testing.F) {
	for _, command := range []string{
		`cat "$a" "${a%x}" "${a:1:2}" "${a//x/$b}" "${a^^}" "${!a}" "${a@Q}" "${a:-$(echo b)}"`,
		`f() { cat "$1$2"; }; f a b; set -- c; bash -c 'echo $0' d`,
		"read a b <<< x; for i in {a..c} {1..3}; do echo $((i+1)); done | xargs y",
		`cd x && (cd ../y; git -C z add .); env -S 'git add' .; export GIT_DIR=x`,
		`sh -c "$(printf '%d %s' $n x)" "$(cat <<< y)"`,
		"()0", "a=(0)&${a@A$ }", "cat <<EOF\n$(x)\nEOF",
	} {
		f.Add(command)
	}
	f.Fuzz(func(_ *testing.T, command string) {
		gitGuardToolUse(shellUse(command), gitGuard{worktree: "/w", folder: "/w"})
	})
}

// In a folder another unfinished Thread works in, commands that take in its
// edits or move its branch are refused; path-scoped ones still run. Alone
// in the folder, all of them run, a blanket add too.
func TestGitGuardInAFolderSharedWithAnotherThread(t *testing.T) {
	t.Parallel()
	cases := map[string]bool{
		"git commit -am x":                 true,
		"git commit -a -m x":               true,
		"git commit --all -m x":            true,
		"timeout 5 git commit -am x":       true,
		"git add -u":                       true,
		"git add --update":                 true,
		"git add -A":                       true,
		"git add -Av web":                  true,
		"git add --al":                     true,
		"git add .":                        true,
		"git add *":                        true,
		"git add ././":                     true,
		"git add './*'":                    true,
		"git add :/.":                      true,
		"git add -- .":                     true,
		"git add ./main.go ./web/":         false,
		"git add :/web/a.ts":               false,
		"git stash push -m tag":            true,
		"git stash -u -m tag":              true,
		"git stash push -m tag --":         true,
		"git stash save -m tag":            true,
		"git switch main":                  true,
		"git switch -c feature":            true,
		"git checkout main":                true,
		"git checkout -b feature":          true,
		"git checkout -B feature origin/x": true,
		"git checkout -":                   true,
		"git checkout --detach HEAD~1":     true,
		"git checkout -q main":             true,
		"git checkout -bfix":               true, // a branch named fix, not -f
		"git switch -cfix":                 true,
		"git add -u --":                    true,
		"git add -u -- web/a.ts":           false,
		"git add -u web/a.ts":              false,
		"git add --update -- web":          false,
		"git add a.go b.go":                false,
		"git commit -m x":                  false,
		"git commit -m x a.go":             false,
		"git commit -m -a":                 false,
		"git commit -m --all":              false,
		"git commit --message -a":          false,
		"git commit -sm --all":             false,
		"git commit -uall -m x":            false,
		"git commit -S -a":                 true,
		"git commit -m -- --all":           true,
		"git commit -am -n":                true,
		`git commit -m"fix a"`:             false,
		"git commit --amend -m x":          false,
		"git stash push -m tag -- a.go":    false,
		"git stash list":                   false,
		"git stash apply stash@{1}":        false,
		"git checkout -- a.go":             false,
		"git checkout HEAD~1 -- a.go":      false,
		"git checkout a.go b.go":           false,
		"git checkout --theirs a.go":       false,
		"git checkout -p a.go":             false,
		"git restore a.go":                 false,
		"git status":                       false,
		"git push -u origin HEAD":          false,
		"git log --all --oneline":          false,
	}
	for command, refused := range cases {
		got := gitGuardToolUse(shellUse(command), gitGuard{shared: func(string) bool { return true }})
		if (got != "") != refused || refused && !strings.HasPrefix(got, gitGuardLead+"another thread is working in this folder") {
			t.Errorf("shared %q: refused %q, want refused=%v", command, got, refused)
		}
		if got := gitGuardToolUse(shellUse(command), gitGuard{}); got != "" {
			t.Errorf("alone %q refused: %s", command, got)
		}
	}

	// A Thread in its own worktree stays on its branch whichever command asks.
	scope := t.TempDir()
	for command, refused := range map[string]bool{
		"git switch main":          true,
		"git checkout main":        true,
		"git checkout -b feature":  true,
		"git checkout -bpatch":     true,
		"git checkout -- a.go":     false,
		"git checkout --ours a.go": false,
		"git checkout a.go b.go":   false,
		"git commit -am x":         false,
	} {
		use := shellUse(command)
		use.Workdir = scope
		if got := gitGuardToolUse(use, gitGuard{worktree: scope}); (got != "") != refused {
			t.Errorf("worktree %q: refused %q, want refused=%v", command, got, refused)
		}
	}
}

// The folder counts as shared while another Thread in it has not finished,
// and never for a thread in its own worktree.
func TestGitGuardKnowsWhenAFolderIsShared(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	project := addProject(t, m, t.TempDir())
	create := func() (SessionSummary, *webSession) {
		sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: project})
		if err != nil {
			t.Fatal(err)
		}
		return sum, budgetSession(t, m, sum.ID)
	}
	_, mine := create()
	other, _ := create()
	otherConv := prov.Last()
	deny := func() string {
		return m.preToolUse(t.Context(), mine, shellUse("git commit -am done")).Deny
	}
	if got := deny(); got != "" {
		t.Fatalf("an idle Thread in the folder made it shared: %s", got)
	}
	mustSubmit(t, m, other.ID, "work", mustUUID(t), ModeSend, SubmissionAccepted)
	otherConv.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "the other Thread works", func() bool { return detail(t, m, other.ID).State == StateWorking })
	if got := deny(); !strings.HasPrefix(got, gitGuardLead+"another thread is working in this folder") {
		t.Fatalf("commit -a beside a working Thread: deny = %q", got)
	}
	if got := m.preToolUse(t.Context(), mine, shellUse("git add a.go && git commit -m done")).Deny; got != "" {
		t.Fatalf("a path-scoped commit was refused: %s", got)
	}
	m.mu.Lock()
	mine.folder.place = &store.WebPlace{Mode: placeWorktree, Branch: "uam/x", Worktree: mine.workdir}
	m.mu.Unlock()
	if got := deny(); got != "" {
		t.Fatalf("a thread in its own worktree was treated as sharing: %s", got)
	}
	m.mu.Lock()
	mine.folder.place = nil
	m.mu.Unlock()
	otherConv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the other Thread finishes", func() bool { return deny() == "" })
}

// Threads in two folders of one repository share its index and its branch,
// so they share the folder; Threads in two repositories side by side do not.
func TestGitGuardSeesThreadsElsewhereInTheRepository(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	root := t.TempDir()
	thread := func(repo, folder string) *webSession {
		dir := filepath.Join(root, repo, folder)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		gitIn(t, filepath.Join(root, repo), "init", "-q", "-b", "main")
		sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, dir)})
		if err != nil {
			t.Fatal(err)
		}
		return budgetSession(t, m, sum.ID)
	}
	mine, beside := thread("one", "web"), thread("two", "")
	other := thread("one", "docs")
	mustSubmit(t, m, other.id, "work", mustUUID(t), ModeSend, SubmissionAccepted)
	prov.Last().EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "the other Thread works", func() bool { return detail(t, m, other.id).State == StateWorking })
	const lead = gitGuardLead + "another thread is working in this folder"
	if got := m.preToolUse(t.Context(), mine, shellUse("git commit -am done")).Deny; !strings.HasPrefix(got, lead) {
		t.Errorf("commit -a beside a Thread working elsewhere in the repository: deny = %q", got)
	}
	if got := m.preToolUse(t.Context(), mine, shellUse("git add -u -- a.ts && git commit -m done")).Deny; got != "" {
		t.Errorf("a path-scoped commit was refused: %s", got)
	}
	if got := m.preToolUse(t.Context(), beside, shellUse("git commit -am done")).Deny; got != "" {
		t.Errorf("a Thread in another repository was treated as sharing: %s", got)
	}
	setSession(m, beside.id, func(s *webSession) { s.mode = store.ModeYolo })
	for _, cmd := range []string{"git -C " + other.workdir + " commit -am done", "git -C " + mine.workdir + " add -u"} {
		if got := m.preToolUse(t.Context(), beside, shellUse(cmd)).Deny; !strings.HasPrefix(got, lead) {
			t.Errorf("Allow all targeting a shared checkout with %q: %q", cmd, got)
		}
	}
}

// A Thread may work in another checkout in every mode; its own stays on its
// branch, and the rules for lost work go with it.
func TestGitGuardInAnotherCheckout(t *testing.T) {
	for _, mode := range []string{"safe", "yolo"} {
		t.Run(mode, func(t *testing.T) { testAnotherCheckout(t, mode) })
	}
}

func testAnotherCheckout(t *testing.T, mode string) {
	m, prov, _ := newTestManager(t)
	mine, other := plainRepo(t), plainRepo(t)
	sum, err := m.Create(CreateRequest{ProjectID: addProject(t, m, mine), Provider: prov.Name(), Mode: mode})
	noErr(t, err)
	s := budgetSession(t, m, sum.ID)
	setSession(m, sum.ID, func(s *webSession) { s.folder.place = &store.WebPlace{Mode: placeWorktree, Worktree: mine} })
	check := func(dir, command string, wantDeny bool) {
		t.Helper()
		got := m.preToolUse(t.Context(), s, shellUse("git -C "+dir+" "+command)).Deny
		if (got != "") != wantDeny {
			t.Errorf("%s %s: %q", dir, command, got)
		}
	}
	check(mine, "switch main", true)
	check(other, "switch main", false)
	check(other, "add -A", false)
	check(other, "commit -am all", false)
	// The rule is for the Thread's own checkout, whichever way a command
	// gets to another one; a checkout in its folder is another one too.
	noErr(t, os.MkdirAll(filepath.Join(mine, "web"), 0o755))
	noErr(t, os.Rename(plainRepo(t), filepath.Join(mine, "submod")))
	beside, err := filepath.Rel(mine, other)
	noErr(t, err)
	for command, wantDeny := range map[string]bool{
		"cd " + other + " && git switch main":                            false,
		"cd " + beside + "; git switch -c topic":                         false,
		"cd submod && git checkout v1.0":                                 false,
		"git -C submod checkout v1.0":                                    false,
		"git -C " + beside + " switch main":                              false,
		"git -c user.name=x -C " + other + " switch main":                false,
		"git -C " + other + " -c user.name=x switch main":                false,
		"git --no-pager -C " + other + " checkout main":                  false,
		"cd web && git -C " + other + " switch main":                     false,
		"bash -c 'cd " + other + " && git switch main'":                  false,
		"git -c core.hooksPath=.githooks commit -m x a.go":               false,
		"git switch main":                                                true,
		"cd web && git switch main":                                      true,
		"cd " + other + "; cd -; git switch main":                        true,
		"cd " + other + " && git -C " + mine + " switch main":            true,
		"cd submod && git -C .. switch main":                             true,
		`cd "$D" && git switch main`:                                     true,
		"(cd " + other + " && git status); git switch main":              true,
		"GIT_WORK_TREE=" + mine + " git -C " + other + " switch main":    true,
		"git -C " + other + " -c core.worktree=" + mine + " switch main": true,
		"cd " + other + " && git reset --hard":                           true,
	} {
		use := shellUse(command)
		use.Workdir = mine
		got := m.preToolUse(t.Context(), s, use).Deny
		if (got != "") != wantDeny {
			t.Errorf("%q: %q, want refused %v", command, got, wantDeny)
		}
		if strings.Contains(got, "its own branch") && !strings.Contains(got, "git -C <") {
			t.Errorf("%q: the refusal does not say what is accepted: %q", command, got)
		}
	}
	check(other, "switch -f main", true)
	check(other, "reset --hard", true)
	check(other, "--work-tree="+mine+" switch main", true)
	otherSession, err := m.Create(CreateRequest{ProjectID: addProject(t, m, other), Provider: prov.Name()})
	noErr(t, err)
	setSession(m, otherSession.ID, func(s *webSession) { s.folder.place = &store.WebPlace{Mode: placeWorktree, Worktree: other} })
	check(other, "switch main", true)
	check(other, "commit -am all", true)
}

// An option that makes a command safe must still be set at the end.
// An option value or a path that looks like a flag changes nothing.
func TestGitGuardUsesTheLastOption(t *testing.T) {
	t.Parallel()
	for command, deny := range map[string]bool{
		"git push -n --no-dry-run --force":                            true,
		"git push --dry --no-dr origin :topic":                        true,
		"git push --no-dry-run -un --force":                           false,
		"git push -n -o --no-dry-run --force":                         false,
		"git push --push-opt -n --force":                              true,
		"git push -n --force -- origin --no-dry-run":                  false,
		"git -c clean.requireForce=false clean -nd --no-dr":           true,
		"git -c clean.requireForce=false clean --dry --no-dry-run -n": false,
		"git -c clean.requireForce=false clean -e -n":                 true,
		"git -c clean.requireForce=false clean -en":                   true,
		"git clean -fn --no-dry":                                      true,
		"git clean -f --no-dry -n":                                    false,
		"git restore -S --no-stag .":                                  true,
		"git restore --no-staged -S .":                                false,
		"git restore -sS .":                                           true,
		"git checkout -p --no-pat topic":                              true,
		"git stash push -m work --no-message":                         true,
	} {
		if got := gitGuardToolUse(shellUse(command), gitGuard{worktree: "/repo"}); (got != "") != deny {
			t.Errorf("%s: %q", command, got)
		}
	}
}

// A branch that the shell names is not deleted unread, and what a push is told
// for GitLab is no force and no deletion.
func TestGitGuardReadsAPush(t *testing.T) {
	t.Parallel()
	for command, deny := range map[string]bool{
		`git push origin ":$b"`:                                          true,
		`git push origin :$b`:                                            true,
		`git push origin ":refs/heads/$b"`:                               true,
		`git push origin --delete $b`:                                    true,
		`for b in one two; do git push origin --delete "$b"; done`:       true,
		`for b in one two; do git push origin ":$b"; done`:               true,
		`git branch -r | while read b; do git push -d origin "$b"; done`: true,
		`git push origin "$b"`:                                           false,
		`git push origin "HEAD:$b"`:                                      false,
		`git push -omerge_request.draft origin feat`:                     false,
		`git push -omerge_request.description=x origin feat`:             false,
		`git push -omerge_request.label=bugfix origin feat`:              false,
		`git push -uomerge_request.draft origin feat`:                    false,
		`git push -o +x origin feat`:                                     false,
		`git push -o :x origin feat`:                                     false,
		`git push --push-option :x origin feat`:                          false,
		`git push --dry-run --delete origin feat`:                        false,
		`git push -n origin :feat`:                                       false,
		`git push -fomerge_request.draft origin feat`:                    true,
		`git push -o x origin +feat`:                                     true,
		`git push -o x origin :feat`:                                     true,
		`git push -o -f origin feat`:                                     false,
	} {
		if got := gitGuardToolUse(shellUse(command), gitGuard{}); (got != "") != deny {
			t.Errorf("%s: %q", command, got)
		}
	}
}
