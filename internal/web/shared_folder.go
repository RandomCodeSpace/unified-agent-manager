package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const codeSharedFolder = "shared_folder"

// sharedFolderThreads returns the sorted names of other active Threads that
// share the folder or git checkout root top with s. An empty top fails closed.
func (m *Manager) sharedFolderThreads(ctx context.Context, top string, isRepo bool, s *webSession) ([]string, error) {
	if top == "" {
		return nil, newError(http.StatusConflict, "could not determine the thread's folder")
	}
	type candidate struct {
		s        *webSession
		workdir  string
		root     string
		worktree string
	}
	m.mu.Lock()
	own := s.workdir
	cands := make([]candidate, 0, len(m.sessions))
	for _, o := range m.sessions {
		if o == s || o.removed || o.stage != StageActive {
			continue
		}
		wt := ""
		if o.folder.place != nil {
			wt = o.folder.place.Worktree
		}
		cands = append(cands, candidate{s: o, workdir: o.workdir, root: o.folder.checkout.Root, worktree: wt})
	}
	m.mu.Unlock()
	topReal, ownReal := realPath(top), realPath(own)
	var shared []*webSession
	for _, c := range cands {
		dirReal := ""
		if c.workdir != "" {
			dirReal = realPath(c.workdir)
		}
		var same bool
		switch {
		case dirReal != "" && dirReal == ownReal:
			same = true
		case isRepo && c.root == topReal:
			same = true
		case isRepo && c.root != "":
			// A cached root inside top's tree may predate a subfolder
			// becoming its own repository: read it again, failing closed.
			if dirReal == "" || !feature.InDir(topReal, dirReal) {
				break
			}
			repo, reason, err := openRepo(ctx, c.workdir)
			switch {
			case err != nil:
				return nil, err
			case repo != nil:
				same = realPath(repo.top) == topReal
			case reason != noWorkTree:
				return nil, errors.New(reason)
			}
		case isRepo && c.worktree != "":
			same = realPath(c.worktree) == topReal
		case dirReal != "":
			same = feature.InDir(topReal, dirReal) || feature.InDir(dirReal, topReal)
		}
		if same {
			shared = append(shared, c.s)
		}
	}
	if len(shared) == 0 {
		return nil, nil
	}
	names := make([]string, 0, len(shared))
	m.mu.Lock()
	for _, o := range shared {
		names = append(names, clipRunes(displaytext.Sanitize(firstNonEmpty(o.name, o.title, "A thread")), maxNameRunes))
	}
	m.mu.Unlock()
	slices.Sort(names)
	return names, nil
}

func formatSharedThreads(names []string) string {
	switch len(names) {
	case 0:
		return "another active thread shares this folder"
	case 1:
		return fmt.Sprintf("“%s” shares this folder", names[0])
	case 2:
		return fmt.Sprintf("“%s” and 1 other active thread share this folder", names[0])
	default:
		return fmt.Sprintf("“%s” and %d other active threads share this folder", names[0], len(names)-1)
	}
}
