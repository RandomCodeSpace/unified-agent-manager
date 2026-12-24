package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/ship"
)

var errNoShipRepo = errors.New("the thread's folder is in no repository")

// shipGit asks git about a Ship's branch in repo. Where it gives no answer, the read
// of the request is tried again (shipRead).
func (m *Manager) shipGit(ctx context.Context, repo *gitRepo) *ship.Git {
	return ship.NewGit(func(limit int, args ...string) ([]byte, int, string, error) {
		git := m.review.git
		if git == nil {
			git = readGit
		}
		out, code, stderr, err := git(ctx, repo, limit, args...)
		return out, code, gitMessage(stderr), err
	}, func(args ...string) (string, error) { return runGitWrite(ctx, repo.top, nil, args...) })
}

// shipFollow brings the branch here to the request's head when only the host
// has moved it: an update uam asked for, or commits of others the owner
// accepted. Commits of others it did not accept stop it there. It moves a
// clean checkout only, over no file git does not track and past no commit the
// head does not have. stale is what a round's message adds when files here
// kept it from moving. ok is false when nothing more is to be done now.
func (m *Manager) shipFollow(ctx context.Context, id string, was *store.WebShip, at shipPlace) (stale string, ok bool, err error) {
	repo, _, err := openRepo(ctx, at.dir)
	if err != nil || repo == nil {
		return "", false, cmp.Or(err, errNoShipRepo)
	}
	git := m.shipGit(ctx, repo)
	found, err := git.Follow(ship.Request{Branch: was.Branch, Base: was.Base, Head: was.Head, UpdateOf: was.UpdateOf, Updated: was.Updated, Accepted: was.Accepted})
	if err != nil {
		return "", false, err
	}
	switch n := found.Commits; found.Relation {
	case ship.Moved: // the next read has its new head
	case ship.Same:
		return "", true, nil
	case ship.Foreign:
		m.shipNeedsYou(id, was, fmt.Sprintf("%d new %s not from this thread", n, feature.Plural(n, "commit on the request is", "commits on the request are")))
		m.updateShip(id, was, func(w *store.WebShip) { w.TheirHead, w.Theirs = w.Head, n })
	case ship.Unpushed:
		// GitLab has a push on the branch some seconds before the request shows it.
		if found.OnOrigin && m.turnJustEnded(id) {
			break
		}
		m.shipRound(id, was, shipRound{
			key: "push:" + found.Here + ":" + was.Head, state: shipFixing, reason: shipCommits, why: "does not have every commit",
			stuck: "this branch and " + was.Ref + " do not have the same commits",
			text:  fmt.Sprintf("%s does not have the commits of this branch. If origin/%s has commits you do not, fetch and merge them.", upperFirst(was.Ref), was.Branch),
		})
	case ship.Dropped:
		m.shipNeedsYou(id, was, fmt.Sprintf("%d %s not in the request after its update", n, feature.Plural(n, "commit here is", "commits here are")))
	case ship.Behind:
		if found.Updated {
			m.shipUpdated(id, was) // also when the answer to it was lost
		}
		return m.shipMove(ctx, repo, git, found.Here, was)
	}
	return "", false, nil
}

// shipMove moves the checkout of repo, which is at the commit here and behind the
// request, to the request's head. Its results are those of shipFollow.
func (m *Manager) shipMove(ctx context.Context, repo *gitRepo, git *ship.Git, here string, was *store.WebShip) (stale string, ok bool, err error) {
	end, err := m.beginWrite(repo.top)
	if err != nil {
		return "", false, nil // another Thread works in this repository
	}
	defer end()
	entries, truncated, err := repo.status(ctx)
	if err != nil {
		return "", false, err
	}
	stays := truncated || len(entries) > 0 || git.Overwrites(repo.top, here, was.Head)
	if err := git.Err(); err != nil {
		return "", false, err
	}
	if stays {
		return fmt.Sprintf(" First bring this checkout to origin/%s, which is newer, without losing files that are not committed or that git ignores.", was.Branch), true, nil
	}
	if now := git.Head(); now != here {
		return "", false, git.Err()
	}
	// --keep refuses rather than lose a change to a tracked file.
	if _, err := runGitWrite(ctx, repo.top, nil, "reset", "--keep", was.Head); err != nil {
		return "", false, err
	}
	_, err = runGitWrite(ctx, repo.top, nil, "update-ref", "refs/remotes/origin/"+was.Branch, was.Head)
	return "", err == nil, err
}

// fetchBranch fetches origin's branch, and nothing else, into dir's
// repository.
func fetchBranch(ctx context.Context, dir, branch string) error {
	_, err := runGitWrite(ctx, dir, nil, "fetch", "--no-tags", "origin", "+refs/heads/"+branch+":refs/remotes/origin/"+branch)
	return err
}
