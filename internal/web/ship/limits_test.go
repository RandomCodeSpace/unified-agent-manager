package ship

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The click allows the commit, the push of this branch and the request into the
// base, and nothing else.
func TestAllow(t *testing.T) {
	t.Parallel()
	here := t.TempDir()
	for command, want := range map[string]bool{
		"git add work.txt && git commit -m 'feat: work' && git push -u origin b": true,
		"git commit -am \"fix: a\"\ngit push origin HEAD:b":                      true,
		// As uam marks the agent's commit in a repository on GitLab.
		"git add a && GIT_REFLOG_ACTION=uam-commit:1:62:ab git commit -m 'feat: a' && git push -u origin b": true,
		"GIT_REFLOG_ACTION=other git commit -m x":                                                           false,
		"GIT_REFLOG_ACTION=uam-commit:$(id) git commit -m x":                                                false,
		"GIT_REFLOG_ACTION=uam-commit:1 GIT_DIR=x git commit -m x":                                          false,
		"GIT_REFLOG_ACTION=uam-commit:1 git push origin main":                                               false,
		"GIT_REFLOG_ACTION=uam-commit:1 git push origin b":                                                  false,
		"git push --set-upstream origin HEAD:refs/heads/b":                                                  true,
		"gh pr create --repo o/r --base main --head b --title 'T' --body 'It is.'":                          true,
		"gh pr create -R o/r -B main -H b -t T -b 'It is.'":                                                 true,
		"glab mr create --repo https://gitlab.example.com/o/r --target-branch=main -s b -t T -d D --yes":    true,
		"gh pr create --base main --head b --title 'T' --body 'It is.'":                                     false,
		"gh pr create --repo parent/r --base main --head b --title 'T' --body B":                            false,
		"glab mr create --target-branch=main -s b -t T -d D --yes":                                          false,
		"glab mr create --repo o/r --target-branch=main -s b -t T -d D --yes":                               false,
		"glab mr create --repo https://gitlab.example.com/parent/r --target-branch=main -s b -t T --yes":    false,
		"git push":                                                          false,
		"git push -u origin HEAD":                                           false,
		"git push origin main":                                              false,
		"git push origin b:main":                                            false,
		"git push --force origin b":                                         false,
		"git push --force-with-lease origin b":                              false,
		"git push origin +b":                                                false,
		"git push --receive-pack=./x origin b":                              false,
		"git -c core.hooksPath=x push origin b":                             false,
		"git commit -F notes.md":                                            false,
		"git commit --amend -m x":                                           false,
		"git commit -m":                                                     false,
		"gh pr create --repo o/r --head b --base release":                   false,
		"gh pr create --repo o/r --head b --base main --repo other/r":       false,
		"gh pr create --repo o/r --head b --base main --body-file notes.md": false,
		"gh pr create --repo o/r --head b --base main -F notes.md":          false,
		"gh pr merge 12":                                                    false,
		"gh pr create --repo o/r --head b --base main extra":                false,
		"glab mr merge 5":                                                   false,
		"git push origin b; rm -rf x":                                       false,
		"git push origin b || true":                                         false,
		"git push origin b &":                                               false,
		"git push origin b > out":                                           false,
		"GIT_SSH_COMMAND=x git push origin b":                               false,
		"git commit -m \"$(cat notes.md)\"":                                 false,
		"(git push origin b)":                                               false,
		"git":                                                               false,
		"":                                                                  false,
		"git push origin 'b":                                                false,
		"go test ./...":                                                     false,
	} {
		repo := "o/r"
		if strings.HasPrefix(command, "glab") {
			repo = "https://gitlab.example.com/o/r"
		}
		if got := (Limits{Repo: repo, Branch: "b", Base: "main", Folder: here, Cwd: here}).Allow(command); got != want {
			t.Errorf("Allow(%q) = %v", command, got)
		}
	}
}

// A command runs in the Thread's folder or below it, but not in another repository
// there, in a worktree that uam made there, or where a link leads away.
func TestAllowOnlyInTheFolder(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	folder := filepath.Join(root, "work")
	for _, name := range []string{"docs/a.md", "nested/.git/HEAD", "nested/docs/a.md", "module/.git", "bare/HEAD", ".worktrees/a.md"} {
		write(t, folder, name, "a\n")
	}
	write(t, root, "outside/a.md", "a\n")
	noErr(t, os.Symlink(filepath.Join(root, "outside"), filepath.Join(folder, "away")))
	noErr(t, os.Symlink(folder, filepath.Join(root, "link")))
	for cwd, want := range map[string]bool{
		"work": true, "work/docs": true, "link": true, "link/docs": true,
		"": false, "outside": false, "work/away": false, "work/none": false, "work/.worktrees": false,
		"work/nested": false, "work/nested/docs": false, "work/module": false, "work/bare": false,
	} {
		for _, folder := range []string{folder, filepath.Join(root, "link")} {
			if got := (Limits{Branch: "b", Folder: folder, Cwd: filepath.Join(root, cwd)}).Allow("git push origin b"); got != want {
				t.Errorf("in %q of %q: allowed %v", cwd, folder, got)
			}
		}
	}
	if (Limits{Branch: "b", Folder: filepath.Join(root, "none"), Cwd: folder}).Allow("git push origin b") {
		t.Error("allowed without a folder")
	}
}
