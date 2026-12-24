package web

import (
	"fmt"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// placeInstructionsLocked tells the agent of a Thread on a branch uam made
// where it works and how its work leaves: push its own branch and open the
// pull or merge request into the base, as the Copilot CLI's own worktree
// flow does, so it never has to ask which branch to push. In a worktree it
// also names the ports that are its own. "" elsewhere, or when a shared
// folder is on another branch; noBranchNote while it reads as on none.
func (m *Manager) placeInstructionsLocked(s *webSession) string {
	note := m.branchInstructionsLocked(s)
	if note != "" && s.folder.place.PortBase != 0 {
		note += fmt.Sprintf(" Use ports %d-%d for servers you start.", s.folder.place.PortBase, s.folder.place.PortBase+portsPerWorktree-1)
	}
	return note
}

func (m *Manager) branchInstructionsLocked(s *webSession) string {
	p := s.folder.place
	if p == nil || p.Branch == "" || (p.Mode != placeWorktree && p.Mode != placeBranch) {
		return ""
	}
	// A shared folder names the branch only while it is read to be on it.
	if p.Mode == placeBranch && s.folder.branch != p.Branch {
		if s.folder.branch == "" {
			return noBranchNote
		}
		return ""
	}
	where := "the Project's folder"
	if p.Mode == placeWorktree {
		where = "a git worktree of the Project's repository"
		if project := m.projects[s.projectID]; project != nil {
			where += " (main checkout " + project.Dir + ")"
		}
	}
	if branch, base := m.mergesIntoCreatorLocked(s); branch != "" {
		return fmt.Sprintf("uam place: you work in %s on the branch %s, started from %s, the branch of the Thread that started you, made for this Thread. Commit there. Do not push, open a pull or merge request, merge or switch branches, even when your first message asks: that Thread merges %s into %s and pushes it. Say in your reply what you committed.",
			where, branch, base, branch, base)
	}
	if p.Existing {
		return fmt.Sprintf("uam place: you work in %s on the existing branch %s the owner chose. Commit there. When the owner asks you to push, run `git push -u origin HEAD`: that pushes %s. When the owner asks for a pull or merge request, open it from %s into the repository's default branch, following the git rules above. Do not switch branches unless the owner asks for exactly that, and do not ask which branch to push.",
			where, p.Branch, p.Branch, p.Branch)
	}
	base, into := "", "the repository's default branch"
	if p.Base != "" {
		base, into = ", started from "+p.Base, p.Base
	}
	push := "git push -u origin HEAD"
	if p.Mode == placeBranch {
		push = "git push -u origin " + p.Branch
	}
	return fmt.Sprintf("uam place: you work in %s on the branch %s%s, made for this Thread. Commit there. When the owner asks you to push, run `%s`: that pushes %s, never the base branch. When the owner asks for a pull or merge request, open it from %s into %s, following the git rules above. Do not push to %s, merge into it or switch branches unless the owner asks for exactly that, and do not ask which branch to push.",
		where, p.Branch, base, push, p.Branch, p.Branch, into, into)
}

// noBranchNote replaces branch place instructions and notes while a shared
// folder's branch reads as none: a detached HEAD, or git could not tell.
const noBranchNote = "uam place: the Project's folder is not on a branch right now. Check the current branch with git before committing or pushing."

// branchSwitchNote builds a uam place: note for a Thread whose shared Project
// folder moved to newBranch from its recorded placeBranch, or else from
// oldBranch. "" when the folder did not leave a known branch.
func branchSwitchNote(oldBranch, newBranch string, oldPlace *store.WebPlace) string {
	if oldPlace != nil && oldPlace.Mode == placeBranch && oldPlace.Branch != "" && oldPlace.Branch != newBranch {
		return fmt.Sprintf("uam place: the Project's folder was switched from %s to branch %s. You are no longer on %s; check the current branch before committing or pushing, and do not push %s unless the owner asks for exactly that.",
			oldPlace.Branch, newBranch, oldPlace.Branch, newBranch)
	}
	if oldBranch != "" && oldBranch != newBranch {
		// True whoever switched, this Thread's own agent included.
		return fmt.Sprintf("uam place: the Project's folder is now on branch %s (was %s); check the branch before committing or pushing.", newBranch, oldBranch)
	}
	return ""
}

// applyBranchLocked updates s's observed branch. When s shares its Project
// folder and that folder moved off s's branch, any stale placeBranch is
// cleared and a uam place: note is queued for s's next turn.
func (m *Manager) applyBranchLocked(s *webSession, branch string) {
	if s.removed {
		return
	}
	// No branch name is a detached HEAD, a git error or a timeout, not a
	// switch: the place and its note stay for when the folder is back.
	if branch == "" || s.folder.place != nil && s.folder.place.Worktree != "" {
		if s.folder.branch == branch {
			return
		}
		before := m.summaryLocked(s)
		s.folder.branch = branch
		m.changedLocked(s, before)
		return
	}
	before := m.summaryLocked(s)
	oldBranch, oldPlace := s.folder.branch, s.folder.place
	placeCleared := false
	if s.folder.place != nil && s.folder.place.Mode == placeBranch && s.folder.place.Branch != branch {
		s.folder.place = nil
		placeCleared = true
	}
	if s.stage != StageArchived {
		if note := branchSwitchNote(oldBranch, branch, oldPlace); note != "" {
			s.folder.note, s.folder.noteFor = note, branch
		}
	}
	branchChanged := s.folder.branch != branch
	s.folder.branch = branch
	if branchChanged || placeCleared {
		m.changedLocked(s, before)
	}
}

// holdsNotes reports whether the notes for the agent of s wait: a turn in a
// Thread the owner stopped is ending or being stopped, and would lose them.
func (m *Manager) holdsNotes(s *webSession) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.closed || s.removed || s.stop.ownerSeq != 0
}

// takePromptNotes returns the uam notes waiting for s's next turn: a live
// branch check for shared-folder Threads (catching switches before the
// background refresh lands), a worktree setup that did not work, what a
// restart cut and any waiting child notes.
func (m *Manager) takePromptNotes(s *webSession) string {
	m.mu.Lock()
	checkLive := !s.removed && (s.folder.place == nil || s.folder.place.Worktree == "") && (s.folder.branch != "" || s.folder.checkout.Root != "" || s.folder.note != "" || s.folder.toldBranch != "" || s.folder.place != nil && s.folder.place.Mode == placeBranch)
	workdir, seq := s.workdir, s.folder.branchSeq
	m.mu.Unlock()
	live, branch := false, ""
	if checkLive && workdir != "" {
		read, noGit := readBranch(m.ctx, workdir)
		m.mu.Lock()
		// A switch while git ran is newer than this read, and its note stands.
		if live = s.folder.branchSeq == seq; live {
			branch = read
			if noGit == "" {
				m.applyBranchLocked(s, branch)
			}
		}
	} else {
		m.mu.Lock()
	}
	// A refresh can land between the live read and here: the note says
	// where the live read found the folder, or is dropped when the agent was told that.
	note, about := s.folder.note, s.folder.noteFor
	switch {
	case !live || note != "" && about == branch:
	case branch == "":
		if note != "" || s.folder.toldBranch != "" {
			note, about = noBranchNote, ""
		}
	case s.folder.toldBranch == branch:
		note = ""
	case s.folder.place != nil && s.folder.place.Mode == placeBranch && s.folder.place.Branch == branch:
		note, about = m.placeInstructionsLocked(s), branch
	default:
		note, about = branchSwitchNote(s.folder.toldBranch, branch, nil), branch
	}
	s.folder.note, s.folder.noteFor = "", ""
	if note != "" {
		s.folder.toldBranch = about
	}
	setup, restart := m.takeSetupNoteLocked(s), s.resume.note
	s.resume.note = ""
	m.mu.Unlock()
	child := m.takeChildNotes(s)
	return strings.Join(slices.DeleteFunc([]string{restart, note, setup, child}, func(n string) bool { return n == "" }), "\n\n")
}
