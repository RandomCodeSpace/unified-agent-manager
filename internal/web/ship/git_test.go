package ship

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
)

func noErr(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func write(t *testing.T, dir, name, text string) {
	t.Helper()
	path := filepath.Join(dir, name)
	noErr(t, os.MkdirAll(filepath.Dir(path), 0o755))
	noErr(t, os.WriteFile(path, []byte(text), 0o644))
}

// gitCommand is git in dir without the user's configuration.
func gitCommand(t *testing.T, dir string, args ...string) *exec.Cmd {
	t.Helper()
	git, err := execpath.Resolve("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	cmd := exec.Command(git, append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "gc.auto=0"}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1", "LC_ALL=C")
	return cmd
}

// run runs git in dir and returns its trimmed output.
func run(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := gitCommand(t, dir, args...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func commit(t *testing.T, dir, name, text string) string {
	t.Helper()
	write(t, dir, name, text)
	run(t, dir, "add", "-f", name)
	run(t, dir, "commit", "-q", "-m", "change "+name)
	return run(t, dir, "rev-parse", "HEAD")
}

// repository is a checkout of the branch work, which has a commit of its own, of a
// repository on origin. host is another checkout, for what others push.
type repository struct {
	t          *testing.T
	here, host string
	// broken is the start of the command that ends without an answer, after skip
	// others that start so. asked are the commands that ran.
	broken string
	skip   int
	asked  []string
}

func newRepository(t *testing.T) *repository {
	t.Helper()
	root := t.TempDir()
	r := &repository{t: t, here: filepath.Join(root, "here"), host: filepath.Join(root, "host")}
	origin := filepath.Join(root, "origin.git")
	run(t, root, "init", "-q", "--bare", "-b", "main", origin)
	run(t, root, "clone", "-q", origin, r.host)
	run(t, r.host, "switch", "-q", "-c", "main")
	commit(t, r.host, "README.md", "one\n")
	run(t, r.host, "push", "-q", "origin", "main")
	run(t, root, "clone", "-q", origin, r.here)
	run(t, r.here, "switch", "-q", "-c", "work", "--no-track")
	commit(t, r.here, "work.txt", "work\n")
	run(t, r.here, "push", "-q", "origin", "work")
	return r
}

// onHost runs change in a checkout of origin's branch, pushes it, and names its
// commit.
func (r *repository) onHost(branch string, change func(dir string)) string {
	r.t.Helper()
	run(r.t, r.host, "fetch", "-q", "origin")
	run(r.t, r.host, "switch", "-q", "-C", branch, "origin/"+branch)
	change(r.host)
	run(r.t, r.host, "push", "-q", "--force", "origin", "HEAD:"+branch)
	return run(r.t, r.host, "rev-parse", "HEAD")
}

func (r *repository) git() *Git { return r.gitIn(r.here) }

func (r *repository) gitIn(dir string) *Git {
	return NewGit(func(limit int, args ...string) ([]byte, int, string, error) {
		line := strings.Join(args, " ")
		r.asked = append(r.asked, line)
		if r.broken != "" && strings.HasPrefix(line, r.broken) {
			if r.skip--; r.skip < 0 {
				return nil, -1, "killed", nil
			}
		}
		cmd := gitCommand(r.t, dir, args...)
		var stderr strings.Builder
		cmd.Stderr = &stderr
		out, err := cmd.Output()
		var ended *exec.ExitError
		if errors.As(err, &ended) {
			return out, ended.ExitCode(), stderr.String(), nil
		}
		return out[:min(len(out), limit)], 0, "", err
	}, func(args ...string) (string, error) {
		out, err := gitCommand(r.t, dir, args...).CombinedOutput()
		return string(out), err
	})
}

func TestGitQuestions(t *testing.T) {
	t.Parallel()
	r := newRepository(t)
	git, head := r.git(), run(t, r.here, "rev-parse", "HEAD")
	if git.Branch() != "work" || git.Head() != head || !git.HasBase("main") || git.HasBase("other") || !git.HasWork("main") {
		t.Errorf("branch %q, head %q", git.Branch(), git.Head())
	}
	base := run(t, r.here, "rev-parse", "origin/main")
	if !git.InCommit(head) || git.InCommit(base) || git.InCommit(strings.Repeat("a", 40)) {
		t.Error("the wrong commit has the work")
	}
	run(t, r.here, "switch", "-q", "--detach", "origin/main")
	if git.Branch() != "" || git.HasWork("main") {
		t.Error("a checkout of the base has a branch or work")
	}
	noErr(t, git.Err())
}

// The first command without an answer is kept, and no other runs.
func TestGitWithoutAnAnswer(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		out  []byte
		code int
		err  error
		want string
	}{
		"did not run":  {err: errors.New("git did not finish in time"), want: "git did not finish in time"},
		"failed":       {code: 128, want: "git rev-parse ended with 128: fatal: broken"},
		"a no":         {code: 1, want: "git rev-parse failed"},
		"is too long":  {out: make([]byte, maxGitOutput), want: "git rev-parse said too much"},
		"was signaled": {code: -1, want: "git rev-parse ended with -1: fatal: broken"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			calls := 0
			git := NewGit(func(limit int, _ ...string) ([]byte, int, string, error) {
				calls++
				return tc.out, tc.code, "fatal: broken", tc.err
			}, nil)
			if head := git.Head(); head != "" || git.Err() == nil || git.Err().Error() != tc.want {
				t.Errorf("Head = %q, %v", head, git.Err())
			}
			// What is not known never stops or moves anything by itself.
			if git.Branch() != "" || git.HasBase("main") || !git.HasWork("main") || git.InCommit("HEAD") || !git.Overwrites("", "a", "b") || calls != 1 {
				t.Errorf("%d commands ran", calls)
			}
		})
	}
}

func TestFetchCommit(t *testing.T) {
	t.Parallel()
	r := newRepository(t)
	tip := r.onHost("main", func(dir string) { commit(t, dir, "theirs.go", "package theirs\n") })
	other := filepath.Join(t.TempDir(), "other")
	run(t, r.here, "worktree", "add", "-q", "--detach", other)
	refs := run(t, r.here, "for-each-ref")
	// Two worktrees that ship into the same base share its ref here. While one
	// holds it, the other gets the commit all the same, and moves nothing.
	write(t, r.here, ".git/refs/remotes/origin/main.lock", "")
	got := make(chan string)
	for _, dir := range []string{r.here, other, r.here, other} {
		git := r.gitIn(dir)
		go func() {
			commit, err := git.FetchCommit("main")
			if err != nil {
				commit = err.Error()
			}
			got <- commit
		}()
	}
	for range 4 {
		if commit := <-got; commit != tip {
			t.Errorf("FetchCommit = %q, want %q", commit, tip)
		}
	}
	run(t, r.here, "cat-file", "-e", tip)
	if now := run(t, r.here, "for-each-ref"); now != refs {
		t.Errorf("refs = %s, before %s", now, refs)
	}
	if _, err := r.git().FetchCommit("gone"); err == nil {
		t.Error("a branch that origin does not have has a commit")
	}
	for _, tc := range []struct {
		said, want string
		fail       string
	}{
		{said: "c0ffee\trefs/heads/other\n", want: "origin named no commit of main"},
		{said: "c0ffee\trefs/heads/main\n", fail: "fetch", want: "no network"},
	} {
		git := NewGit(nil, func(args ...string) (string, error) {
			if args[0] == tc.fail {
				return "", errors.New("no network")
			}
			return tc.said, nil
		})
		if commit, err := git.FetchCommit("main"); commit != "" || err == nil || err.Error() != tc.want {
			t.Errorf("FetchCommit = %q, %v", commit, err)
		}
	}
}

func (r *repository) ran(prefix string) bool {
	return slices.ContainsFunc(r.asked, func(line string) bool { return strings.HasPrefix(line, prefix) })
}
