package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestSharedFolderBranchSwitchRefreshesPlaceNotes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	repo, project := switchProject(t, ts)

	// Thread A starts on its own uam/ branch inside the shared Project folder.
	a, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Feature A", Place: &PlaceRequest{Mode: placeBranch}})
	noErr(t, err)
	convA := ts.prov.Last()
	if !strings.HasPrefix(a.Branch, store.DefaultBranchPrefix) {
		t.Fatalf("thread A branch = %q, want %s*", a.Branch, store.DefaultBranchPrefix)
	}
	instrA := convA.Request().Instructions
	if !strings.Contains(instrA, "uam place:") || !strings.Contains(instrA, "`git push -u origin "+a.Branch+"`") || strings.Contains(instrA, "git push -u origin HEAD") {
		t.Fatalf("shared-folder branch instructions should push the named branch, got: %s", instrA)
	}

	// Thread W runs in its own worktree and must stay unaffected by switches in the Project folder.
	w, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Own worktree", Place: &PlaceRequest{Mode: placeWorktree}})
	noErr(t, err)
	convW := ts.prov.Last()

	// Thread B shares the Project folder with A.
	b, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Thread B"})
	noErr(t, err)
	convB := ts.prov.Last()

	// 1. B switches the shared folder to main via SwitchBranch.
	if _, err := ts.m.SwitchBranch(t.Context(), b.ID, PlaceRequest{Mode: placeSwitch, Branch: "main"}); err != nil {
		t.Fatal(err)
	}
	ts.m.mu.Lock()
	aPlace := ts.m.sessions[a.ID].folder.place
	aBranch := ts.m.sessions[a.ID].folder.branch
	ts.m.mu.Unlock()
	if aPlace != nil || aBranch != "main" {
		t.Fatalf("after B switched to main: A place=%+v branch=%q, want nil / main", aPlace, aBranch)
	}
	note := convA.Request().Hooks.Prompt(t.Context())
	if !strings.HasPrefix(note, "uam place:") || !strings.Contains(note, a.Branch) || !strings.Contains(note, "main") || !strings.Contains(note, "no longer on") {
		t.Fatalf("A prompt hook note = %q", note)
	}
	if again := convA.Request().Hooks.Prompt(t.Context()); again != "" {
		t.Fatalf("A prompt note was not consumed once: %q", again)
	}
	// A Thread without a branch of its own is only told where the folder is now, whoever switched it.
	if got, want := convB.Request().Hooks.Prompt(t.Context()), "uam place: the Project's folder is now on branch main (was "+a.Branch+"); check the branch before committing or pushing."; got != want {
		t.Fatalf("B prompt note = %q, want %q", got, want)
	}
	// Worktree Thread W is unaffected.
	if wNote := convW.Request().Hooks.Prompt(t.Context()); wNote != "" {
		t.Fatalf("worktree Thread got unexpected branch note: %q", wNote)
	}
	if wSum, _ := ts.m.Summary(w.ID); wSum.Branch != w.Worktree.Branch {
		t.Fatalf("worktree Thread branch changed: %+v", wSum)
	}

	// Closing and reopening A must not re-inject the old uam/ branch note.
	if _, err := ts.m.Close(a.ID); err != nil {
		t.Fatal(err)
	}
	opensBefore := len(ts.prov.Opens())
	if _, err := ts.m.Submit(a.ID, PromptRequest{Text: "check branch", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "A reopened", func() bool { return len(ts.prov.Opens()) > opensBefore })
	reopened := ts.prov.Opens()[len(ts.prov.Opens())-1]
	if strings.Contains(reopened.Instructions, a.Branch) {
		t.Fatalf("reopened A still has stale branch note: %s", reopened.Instructions)
	}
	convA = ts.prov.Last()
	finishTurn(convA, "check branch", "checked")

	// 2. A switches to a new branch, then Thread C is created with placeSwitch to feature.
	aSwitched, err := ts.m.SwitchBranch(t.Context(), a.ID, PlaceRequest{Mode: placeBranch})
	noErr(t, err)
	if got := convA.Request().Hooks.Prompt(t.Context()); !strings.Contains(got, "uam place:") || !strings.Contains(got, aSwitched.Branch) {
		t.Fatalf("A note after own SwitchBranch = %q", got)
	}
	if _, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Thread C", Place: &PlaceRequest{Mode: placeSwitch, Branch: "feature"}}); err != nil {
		t.Fatal(err)
	}
	note = convA.Request().Hooks.Prompt(t.Context())
	if !strings.HasPrefix(note, "uam place:") || !strings.Contains(note, aSwitched.Branch) || !strings.Contains(note, "feature") {
		t.Fatalf("A prompt note after C switched to feature = %q", note)
	}

	// 3. External/shell branch switch picked up by kickBranchLocked refreshes A's note.
	gitIn(t, repo, "switch", "-q", "main")
	ts.m.mu.Lock()
	ts.m.kickBranchLocked(project)
	ts.m.mu.Unlock()
	waitUntil(t, "kickBranchLocked updates A", func() bool {
		sum, _ := ts.m.Summary(a.ID)
		return sum.Branch == "main"
	})
	note = convA.Request().Hooks.Prompt(t.Context())
	if !strings.HasPrefix(note, "uam place:") || !strings.Contains(note, "feature") || !strings.Contains(note, "main") {
		t.Fatalf("A prompt note after kickBranchLocked = %q", note)
	}

	// 4. Live check in Hooks.Prompt catches a switch even before kickBranchLocked runs.
	gitIn(t, repo, "switch", "-q", "feature")
	note = convA.Request().Hooks.Prompt(t.Context())
	if !strings.HasPrefix(note, "uam place:") || !strings.Contains(note, "main") || !strings.Contains(note, "feature") {
		t.Fatalf("A prompt note from live Hooks.Prompt check = %q", note)
	}

	// 5. placeInstructionsLocked never emits a stale branch if s.folder.branch already differs.
	setSession(ts.m, a.ID, func(s *webSession) {
		s.folder.place = &store.WebPlace{Mode: placeBranch, Branch: "uam/stale", Base: "main"}
		s.folder.branch = "feature"
	})
	ts.m.mu.Lock()
	staleInstr := ts.m.placeInstructionsLocked(ts.m.sessions[a.ID])
	ts.m.mu.Unlock()
	if staleInstr != "" {
		t.Fatalf("placeInstructionsLocked emitted stale branch note: %q", staleInstr)
	}
}

func TestSharedFolderBranchPlaceSurvivesDetachedHead(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	repo, project := switchProject(t, ts)
	a, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Feature A", Place: &PlaceRequest{Mode: placeBranch}})
	noErr(t, err)
	convA := ts.prov.Last()
	check := func(when, branch string, noted func(string) bool) {
		t.Helper()
		ts.m.refreshBranches(t.Context(), true, project)
		note := convA.Request().Hooks.Prompt(t.Context())
		ts.m.mu.Lock()
		place, got := ts.m.sessions[a.ID].folder.place, ts.m.sessions[a.ID].folder.branch
		ts.m.mu.Unlock()
		if place == nil || place.Branch != a.Branch || got != branch || !noted(note) {
			t.Fatalf("%s: place=%+v branch=%q note=%q, want the place on %s and branch %q", when, place, got, note, a.Branch, branch)
		}
		if again := convA.Request().Hooks.Prompt(t.Context()); again != "" {
			t.Fatalf("%s: the note repeats: %q", when, again)
		}
	}
	// No branch name (a detached HEAD here; a git error or timeout reads the
	// same) is not a switch, but the open conversation was told a branch.
	gitIn(t, repo, "checkout", "-q", "--detach")
	check("detached", "", func(note string) bool { return note == noBranchNote })
	gitIn(t, repo, "switch", "-q", a.Branch)
	check("back on the branch", a.Branch, func(note string) bool {
		return strings.HasPrefix(note, "uam place: you work in") && strings.Contains(note, a.Branch)
	})
}

// A refresh that saw a detached HEAD between a queued note and the live read
// leaves a note naming a branch the folder left; the live read replaces it.
func TestPromptNoteFollowsLiveBranchRead(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	repo, project := switchProject(t, ts)
	b, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Thread B"})
	noErr(t, err)
	convB := ts.prov.Last()
	for _, branch := range []string{"feature", "main"} {
		if _, err := ts.m.SwitchBranch(t.Context(), b.ID, PlaceRequest{Mode: placeSwitch, Branch: branch}); err != nil {
			t.Fatal(err)
		}
		if note := convB.Request().Hooks.Prompt(t.Context()); !strings.Contains(note, "now on branch "+branch) {
			t.Fatalf("B note after switching to %s = %q", branch, note)
		}
	}
	refresh := func() {
		t.Helper()
		ts.m.refreshBranches(t.Context(), true, project)
	}
	// main -> feature queues "now on branch feature"; a detached refresh keeps it.
	gitIn(t, repo, "switch", "-q", "feature")
	refresh()
	gitIn(t, repo, "checkout", "-q", "--detach")
	refresh()
	// Back on main, which B was told: nothing new.
	gitIn(t, repo, "switch", "-q", "main")
	if note := convB.Request().Hooks.Prompt(t.Context()); note != "" {
		t.Fatalf("B note back on the branch it was told = %q", note)
	}
	// The same, landing on a third branch: the note names it.
	gitIn(t, repo, "switch", "-q", "feature")
	refresh()
	gitIn(t, repo, "checkout", "-q", "--detach")
	refresh()
	gitIn(t, repo, "switch", "-q", "-c", "other")
	if note, want := convB.Request().Hooks.Prompt(t.Context()), "uam place: the Project's folder is now on branch other (was main); check the branch before committing or pushing."; note != want {
		t.Fatalf("B note on a third branch = %q, want %q", note, want)
	}
}

func TestOwnBranchNoteNotRepeatedAfterReopen(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	_, project := switchProject(t, ts)
	a, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Thread A"})
	noErr(t, err)
	switched, err := ts.m.SwitchBranch(t.Context(), a.ID, PlaceRequest{Mode: placeBranch})
	noErr(t, err)
	// The conversation reopens before the next turn: its instructions carry the place.
	if _, err := ts.m.Close(a.ID); err != nil {
		t.Fatal(err)
	}
	opens := len(ts.prov.Opens())
	if _, err := ts.m.Submit(a.ID, PromptRequest{Text: "go", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "A reopened", func() bool { return len(ts.prov.Opens()) > opens })
	reopened := ts.prov.Opens()[len(ts.prov.Opens())-1]
	if !strings.Contains(reopened.Instructions, "uam place:") || !strings.Contains(reopened.Instructions, switched.Branch) {
		t.Fatalf("reopened instructions = %q", reopened.Instructions)
	}
	if note := reopened.Hooks.Prompt(t.Context()); note != "" {
		t.Fatalf("prompt hook repeats the place the instructions carry: %q", note)
	}
}

func TestRewindWithFilesRefusedInSharedFolderAndAllowedInWorktree(t *testing.T) {
	t.Parallel()
	caps := allCaps
	caps.Fork, caps.Rewind = true, true
	p := &taskForkProvider{Pager: agenttest.NewPager("fake", caps)}
	st := openTestStore(t)
	m := startManager(t, st, p)
	useWorktreeRoot(t, m)
	repo := worktreeRepo(t)
	project := addProject(t, m, repo)

	makeRewindable := func(req CreateRequest) (SessionSummary, *rewindConversation) {
		t.Helper()
		sum, err := m.Create(req)
		noErr(t, err)
		c := p.Last()
		for _, turn := range []string{"first", "second"} {
			finishTurn(c, turn, "reply "+turn)
		}
		rc := &rewindConversation{Conversation: c, preview: secondTurnPreview}
		p.SetHistory(sum.ConversationID, agentapi.History{Items: []agentapi.Item{
			{ID: "u-first", Kind: agentapi.ItemUser, Text: "first"},
			{ID: "a-first", Kind: agentapi.ItemAssistant, Text: "reply first"},
		}})
		m.mu.Lock()
		m.sessions[sum.ID].conv = rc
		m.mu.Unlock()
		return sum, rc
	}

	a, rcA := makeRewindable(CreateRequest{ProjectID: project, Provider: "fake", Name: "Thread A"})
	b, _ := makeRewindable(CreateRequest{ProjectID: project, Provider: "fake", Name: "Other active"})
	rcA.rewind = func(string, string) (agentapi.RewindResult, error) {
		return rewindResult("success"), nil
	}

	// Another active Thread shares the folder: PreviewRewind disables files with a reason.
	prev, err := m.PreviewRewind(a.ID, "u-second")
	noErr(t, err)
	if prev.FilesAvailable || prev.FilesReason != rewindReasonSharedFolder {
		t.Fatalf("preview in shared folder = %+v, want files_available=false reason=%q", prev, rewindReasonSharedFolder)
	}

	// Rewind with files is refused with 409 naming the other active Thread.
	var refusal *Error
	_, err = m.Rewind(a.ID, RewindRequest{
		UserItemID: "u-second",
		Mode:       agentapi.RewindConversationAndFiles,
		Token:      prev.Token,
		RequestID:  mustUUID(t),
	})
	if !errors.As(err, &refusal) || refusal.Status != http.StatusConflict || refusal.Code != codeSharedFolder || !strings.Contains(refusal.Message, "Other active") {
		t.Fatalf("rewind with files in shared folder = %v, want 409 %s naming Other active", err, codeSharedFolder)
	}
	if rcA.rewinds() != 0 {
		t.Fatalf("refused rewind reached provider: %d calls", rcA.rewinds())
	}

	// Conversation-only rewind still works in a shared folder, and its
	// preview stays current when the sibling settles before the confirm.
	setSession(m, b.ID, func(s *webSession) { s.stage = StageSettled })
	convOnly, err := m.Rewind(a.ID, RewindRequest{
		UserItemID: "u-second",
		Mode:       agentapi.RewindConversation,
		Token:      prev.Token,
		RequestID:  mustUUID(t),
	})
	if err != nil || convOnly.Result == nil || convOnly.Result.Outcome != "success" {
		t.Fatalf("conversation-only rewind = %+v, %v", convOnly, err)
	}
	setSession(m, b.ID, func(s *webSession) { s.stage = StageActive })

	// A Thread in its own worktree still allows Rewind with files while A and B are active in the Project folder.
	w, rcW := makeRewindable(CreateRequest{ProjectID: project, Provider: "fake", Name: "Worktree thread", Place: &PlaceRequest{Mode: placeWorktree}})
	rcW.rewind = func(string, string) (agentapi.RewindResult, error) {
		return rewindResult("success"), nil
	}
	prevW, err := m.PreviewRewind(w.ID, "u-second")
	noErr(t, err)
	if !prevW.FilesAvailable {
		t.Fatalf("worktree preview = %+v, want files_available=true", prevW)
	}
	if got, err := m.Rewind(w.ID, RewindRequest{
		UserItemID: "u-second",
		Mode:       agentapi.RewindConversationAndFiles,
		Token:      prevW.Token,
		RequestID:  mustUUID(t),
	}); err != nil || got.Result == nil || got.Result.Outcome != "success" {
		t.Fatalf("worktree rewind with files = %+v, %v", got, err)
	}

	// Fail closed when the folder cannot be determined.
	c, rcC := makeRewindable(CreateRequest{ProjectID: project, Provider: "fake", Name: "Unverifiable"})
	setSession(m, c.ID, func(s *webSession) { s.workdir = "" })
	prevC, err := m.PreviewRewind(c.ID, "u-second")
	noErr(t, err)
	if prevC.FilesAvailable || prevC.FilesReason != rewindReasonSharedCheckFailed {
		t.Fatalf("fail-closed preview = %+v", prevC)
	}
	if _, err := m.Rewind(c.ID, RewindRequest{
		UserItemID: "u-second",
		Mode:       agentapi.RewindConversationAndFiles,
		Token:      prevC.Token,
		RequestID:  mustUUID(t),
	}); !errors.As(err, &refusal) || refusal.Status != http.StatusConflict || refusal.Code != codeSharedFolder || rcC.rewinds() != 0 {
		t.Fatalf("fail-closed rewind = %v, rewinds=%d", err, rcC.rewinds())
	}

	// Settling A and C leaves B as the sole active Thread in repo: Rewind with files holds beginWrite(repo).
	setSession(m, a.ID, func(s *webSession) { s.stage = StageSettled })
	setSession(m, c.ID, func(s *webSession) { s.stage = StageSettled })
	prevB, err := m.PreviewRewind(b.ID, "u-second")
	if err != nil || !prevB.FilesAvailable {
		t.Fatalf("preview once sole active = %+v, %v", prevB, err)
	}
	// An active git write blocks RewindConversationAndFiles before recording any receipt.
	endWrite, err := m.beginWrite(repo)
	noErr(t, err)
	_, err = m.Rewind(b.ID, RewindRequest{
		UserItemID: "u-second",
		Mode:       agentapi.RewindConversationAndFiles,
		Token:      prevB.Token,
		RequestID:  mustUUID(t),
	})
	endWrite()
	if !errors.As(err, &refusal) || refusal.Status != http.StatusConflict || refusal.Code != codeGitBusy || storedRewind(t, st, b.ID) != nil {
		t.Fatalf("rewind while write held = %v, stored=%+v", err, storedRewind(t, st, b.ID))
	}

	// While rewinder.Rewind is in flight, beginWrite(repo) is held.
	started := make(chan struct{})
	release := make(chan struct{})
	m.mu.Lock()
	rcB := m.sessions[b.ID].conv.(*rewindConversation)
	m.mu.Unlock()
	rcB.rewind = func(string, string) (agentapi.RewindResult, error) {
		close(started)
		<-release
		return rewindResult("success"), nil
	}
	done := make(chan error, 1)
	go func() {
		_, err := m.Rewind(b.ID, RewindRequest{
			UserItemID: "u-second",
			Mode:       agentapi.RewindConversationAndFiles,
			Token:      prevB.Token,
			RequestID:  mustUUID(t),
		})
		done <- err
	}()
	<-started
	if _, err := m.beginWrite(repo); !errors.As(err, &refusal) || refusal.Code != codeGitBusy {
		t.Fatalf("beginWrite during file rewind = %v, want %s", err, codeGitBusy)
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatalf("file rewind after release = %v", err)
	}
	// Write gate is released once Rewind finishes.
	endAfter, err := m.beginWrite(repo)
	if err != nil {
		t.Fatalf("write gate leaked after rewind: %v", err)
	}
	endAfter()
}

func TestRevertFileRefusedWhenAnotherThreadEditedItAndAllowedInWorktree(t *testing.T) {
	t.Parallel()
	const hunk = "@@ -1,2 +1,3 @@\n one\n-two\n+three\n+four\n"
	dir := gitRepoFixture(t)
	prov := agenttest.NewProvider("native", agentapi.Capabilities{History: true, SessionDiff: true, SessionDiffNeedsTracking: true})
	m := startManager(t, openTestStore(t), prov)
	useWorktreeRoot(t, m)
	project := addProject(t, m, dir)

	a, err := m.Create(CreateRequest{Provider: "native", ProjectID: project, Name: "Thread A"})
	noErr(t, err)
	convA := prov.Last()
	convA.EmitItem(toolEdit("e1", "edit", "tracked.txt", agentapi.ToolCompleted, time.Now()))

	b, err := m.Create(CreateRequest{Provider: "native", ProjectID: project, Name: "Sibling active"})
	noErr(t, err)
	convB := prov.Last()

	modify := func() {
		t.Helper()
		noErr(t, os.WriteFile(filepath.Join(dir, "tracked.txt"), []byte("one\nthree\nfour\n"), 0o644))
	}

	// An active Thread sharing the folder that never touched the file does not block whole-file revert.
	if err := m.RevertChange(t.Context(), a.ID, "tracked.txt", "", "", ""); err != nil {
		t.Fatalf("whole-file revert beside a Thread that did not edit the file = %v", err)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "tracked.txt")); string(data) != "one\ntwo\n" {
		t.Fatalf("after whole-file revert = %q", data)
	}

	// Once the other Thread also edited the file, whole-file revert is refused.
	modify()
	convB.EmitItem(toolEdit("e2", "edit", "tracked.txt", agentapi.ToolCompleted, time.Now()))
	var refusal *Error
	err = m.RevertChange(t.Context(), a.ID, "tracked.txt", "", "", "")
	if !errors.As(err, &refusal) || refusal.Status != http.StatusConflict || refusal.Code != codeSharedFolder || !strings.Contains(refusal.Message, "also edited") {
		t.Fatalf("whole-file revert of a file another Thread edited = %v, want 409 %s", err, codeSharedFolder)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "tracked.txt")); string(data) != "one\nthree\nfour\n" {
		t.Fatalf("tracked.txt modified despite refusal: %q", data)
	}

	// Hunk revert still works then.
	if err := m.RevertChange(t.Context(), a.ID, "tracked.txt", hunk, "", ""); err != nil {
		t.Fatalf("hunk revert of a file another Thread edited = %v", err)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "tracked.txt")); string(data) != "one\ntwo\n" {
		t.Fatalf("after hunk revert = %q", data)
	}

	// A settled Thread that edited the file still counts.
	modify()
	setSession(m, b.ID, func(s *webSession) { s.stage = StageSettled })
	err = m.RevertChange(t.Context(), a.ID, "tracked.txt", "", "", "")
	if !errors.As(err, &refusal) || refusal.Status != http.StatusConflict || refusal.Code != codeSharedFolder || !strings.Contains(refusal.Message, "also edited") {
		t.Fatalf("whole-file revert with settled overlapping editor = %v", err)
	}

	// A Thread in its own worktree can still whole-file revert even while A is active and edited the same relative path in the main folder.
	w, err := m.Create(CreateRequest{Provider: "native", ProjectID: project, Name: "Worktree thread", Place: &PlaceRequest{Mode: placeWorktree}})
	noErr(t, err)
	convW := prov.Last()
	wtFile := filepath.Join(w.Workdir, "tracked.txt")
	noErr(t, os.WriteFile(wtFile, []byte("one\nworktree\n"), 0o644))
	convW.EmitItem(toolEdit("e3", "edit", "tracked.txt", agentapi.ToolCompleted, time.Now()))
	if err := m.RevertChange(t.Context(), w.ID, "tracked.txt", "", "", ""); err != nil {
		t.Fatalf("whole-file revert in own worktree = %v", err)
	}
	if data, _ := os.ReadFile(wtFile); string(data) != "one\ntwo\n" {
		t.Fatalf("worktree tracked.txt = %q, want one\\ntwo\\n", data)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "tracked.txt")); string(data) != "one\nthree\nfour\n" {
		t.Fatalf("main folder tracked.txt changed by worktree revert: %q", data)
	}

	// Once B is archived (no other active Thread or non-archived co-editor), A's whole-file revert works.
	setSession(m, b.ID, func(s *webSession) { s.stage = StageArchived })
	if err := m.RevertChange(t.Context(), a.ID, "tracked.txt", "", "", ""); err != nil {
		t.Fatalf("whole-file revert when sole non-archived editor = %v", err)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "tracked.txt")); string(data) != "one\ntwo\n" {
		t.Fatalf("tracked.txt after sole revert = %q", data)
	}
}

// After a restart a Thread's edits are known only once its record is read. A
// whole-file revert reads the record of every other Thread in the folder
// first, and refuses when one cannot be read.
func TestRevertFileReadsSiblingEditsNotLoadedYet(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	prov := agenttest.NewProvider("native", agentapi.Capabilities{History: true})
	m := startManager(t, openTestStore(t), prov)
	project := addProject(t, m, dir)
	a, err := m.Create(CreateRequest{Provider: "native", ProjectID: project, Name: "Thread A"})
	noErr(t, err)
	prov.Last().EmitItem(toolEdit("e1", "edit", "tracked.txt", agentapi.ToolCompleted, time.Now()))
	b, err := m.Create(CreateRequest{Provider: "native", ProjectID: project, Name: "Thread B"})
	noErr(t, err)
	// B's edit is only in its record, as after a restart before B is opened.
	prov.SetHistory(prov.Last().ID(), agentapi.History{Items: []agentapi.Item{toolEdit("e2", "edit", "tracked.txt", agentapi.ToolCompleted, time.Now())}})
	forget := func() { setSession(m, b.ID, func(s *webSession) { s.files.edits, s.files.editsKnown = nil, false }) }
	file := filepath.Join(dir, "tracked.txt")
	edited := "one\nthree\nfour\n"
	noErr(t, os.WriteFile(file, []byte(edited), 0o644))
	refused := func(when, want string) {
		t.Helper()
		var refusal *Error
		err := m.RevertChange(t.Context(), a.ID, "tracked.txt", "", "", "")
		if !errors.As(err, &refusal) || refusal.Status != http.StatusConflict || refusal.Code != codeSharedFolder || !strings.Contains(refusal.Message, want) {
			t.Fatalf("%s: whole-file revert = %v, want 409 %s %q", when, err, codeSharedFolder, want)
		}
		if data, _ := os.ReadFile(file); string(data) != edited {
			t.Fatalf("%s: tracked.txt = %q despite the refusal", when, data)
		}
	}
	forget()
	refused("B's edits in its record", "also edited")
	forget()
	prov.SetReadHook(func(context.Context, agentapi.ReadRequest) (agentapi.History, error) {
		return agentapi.History{}, errors.New("record unreadable")
	})
	refused("B's record unreadable", "could not")
}

// A branch of a Thread that ran no turn of its own holds only its source's
// edits: they do not block the source's whole-file revert. Its own turn does.
func TestRevertFileIgnoresEditsAForkOnlyInherited(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	prov := agenttest.NewProvider("native", agentapi.Capabilities{History: true})
	m := startManager(t, openTestStore(t), prov)
	project := addProject(t, m, dir)
	a, err := m.Create(CreateRequest{Provider: "native", ProjectID: project, Name: "Thread A"})
	noErr(t, err)
	edit := toolEdit("e1", "edit", "tracked.txt", agentapi.ToolCompleted, time.Now())
	prov.Last().EmitItem(edit)
	fork, err := m.Create(CreateRequest{Provider: "native", ProjectID: project, Name: "Branch of A"})
	noErr(t, err)
	// An unopened branch: its record is A's, copied.
	prov.SetHistory(prov.Last().ID(), agentapi.History{Items: []agentapi.Item{edit}})
	setSession(m, fork.ID, func(s *webSession) {
		s.origin.fork, s.files.edits, s.files.editsKnown, s.turn.timings = &store.ForkLineage{SourceTaskID: a.ID, UserItemID: "u1"}, nil, false, nil
	})
	file := filepath.Join(dir, "tracked.txt")
	noErr(t, os.WriteFile(file, []byte("one\nthree\n"), 0o644))
	if err := m.RevertChange(t.Context(), a.ID, "tracked.txt", "", "", ""); err != nil {
		t.Fatalf("whole-file revert beside an unopened branch = %v", err)
	}
	// Viewing the branch reads its record too; still only A's edits.
	setSession(m, fork.ID, func(s *webSession) { s.note(noteOf(edit)) })
	noErr(t, os.WriteFile(file, []byte("one\nthree\n"), 0o644))
	if err := m.RevertChange(t.Context(), a.ID, "tracked.txt", "", "", ""); err != nil {
		t.Fatalf("whole-file revert beside a branch with only inherited edits = %v", err)
	}
	setSession(m, fork.ID, func(s *webSession) { s.turn.timings = []TurnTiming{{ID: "t1", StartedAt: time.Now()}} })
	noErr(t, os.WriteFile(file, []byte("one\nthree\n"), 0o644))
	var refusal *Error
	if err := m.RevertChange(t.Context(), a.ID, "tracked.txt", "", "", ""); !errors.As(err, &refusal) || refusal.Code != codeSharedFolder {
		t.Fatalf("whole-file revert beside a branch that ran a turn = %v, want %s", err, codeSharedFolder)
	}
}

// Reading the records of Threads in the folder holds the repository's write
// gate, so all of it has one deadline; past it the revert is refused.
func TestRevertFileSiblingReadsShareOneDeadline(t *testing.T) {
	old := sharedEditsTimeout
	sharedEditsTimeout = 300 * time.Millisecond
	t.Cleanup(func() { sharedEditsTimeout = old })
	dir := gitRepoFixture(t)
	prov := agenttest.NewProvider("native", agentapi.Capabilities{History: true})
	m := startManager(t, openTestStore(t), prov)
	project := addProject(t, m, dir)
	a, err := m.Create(CreateRequest{Provider: "native", ProjectID: project, Name: "Thread A"})
	noErr(t, err)
	prov.Last().EmitItem(toolEdit("e1", "edit", "tracked.txt", agentapi.ToolCompleted, time.Now()))
	for i := range 4 {
		b, err := m.Create(CreateRequest{Provider: "native", ProjectID: project, Name: fmt.Sprintf("Sibling %d", i)})
		noErr(t, err)
		setSession(m, b.ID, func(s *webSession) { s.files.editsKnown = false })
	}
	// Each read is quick enough alone; together they pass the deadline.
	prov.SetReadHook(func(ctx context.Context, _ agentapi.ReadRequest) (agentapi.History, error) {
		select {
		case <-time.After(150 * time.Millisecond):
			return agentapi.History{}, nil
		case <-ctx.Done():
			return agentapi.History{}, ctx.Err()
		}
	})
	noErr(t, os.WriteFile(filepath.Join(dir, "tracked.txt"), []byte("one\nthree\n"), 0o644))
	var refusal *Error
	err = m.RevertChange(t.Context(), a.ID, "tracked.txt", "", "", "")
	if !errors.As(err, &refusal) || refusal.Code != codeSharedFolder || !strings.Contains(refusal.Message, "could not") {
		t.Fatalf("whole-file revert past the read deadline = %v, want %s", err, codeSharedFolder)
	}
}

// A detached HEAD is not the Thread's branch: reopening says so neutrally,
// and a queued "now on branch X" note is not delivered while it lasts.
func TestDetachedHeadKeepsBranchInstructionsNeutral(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	repo, project := switchProject(t, ts)
	a, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Feature A", Place: &PlaceRequest{Mode: placeBranch}})
	noErr(t, err)
	if _, err := ts.m.Close(a.ID); err != nil {
		t.Fatal(err)
	}
	gitIn(t, repo, "checkout", "-q", "--detach")
	opens := len(ts.prov.Opens())
	if _, err := ts.m.Submit(a.ID, PromptRequest{Text: "push it", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "A reopened", func() bool { return len(ts.prov.Opens()) > opens })
	instr := ts.prov.Opens()[len(ts.prov.Opens())-1].Instructions
	if strings.Contains(instr, "git push -u origin "+a.Branch) || !strings.Contains(instr, "not on a branch") {
		t.Fatalf("instructions on a detached HEAD = %q", instr)
	}
	finishTurn(ts.prov.Last(), "push it", "checked")

	gitIn(t, repo, "switch", "-q", a.Branch)
	ts.m.refreshBranches(t.Context(), true, project)
	b, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Thread B"})
	noErr(t, err)
	convB := ts.prov.Last()
	if _, err := ts.m.SwitchBranch(t.Context(), b.ID, PlaceRequest{Mode: placeSwitch, Branch: "main"}); err != nil {
		t.Fatal(err)
	}
	gitIn(t, repo, "checkout", "-q", "--detach")
	if note := convB.Request().Hooks.Prompt(t.Context()); strings.Contains(note, "now on branch") || !strings.Contains(note, "not on a branch") {
		t.Fatalf("B note on a detached HEAD = %q", note)
	}
}

// A Thread made in the shared folder while another Thread's new branch is
// still being read in the background starts on the branch the folder is on,
// not the Project's older one.
func TestCreateReadsTheSharedFolderBranch(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	_, project := switchProject(t, ts)
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	ts.m.mu.Lock()
	ts.m.branchReadHook = func() { <-release }
	ts.m.mu.Unlock()
	a, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Feature A", Place: &PlaceRequest{Mode: placeBranch}})
	noErr(t, err)
	b, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Thread B"})
	noErr(t, err)
	ts.m.mu.Lock()
	cached := ts.m.projects[project].Branch
	ts.m.mu.Unlock()
	if cached == a.Branch {
		t.Fatalf("the Project's branch %q was read before B was made", cached)
	}
	if b.Branch != a.Branch {
		t.Fatalf("B branch = %q, want the folder's %q", b.Branch, a.Branch)
	}
}

// A branch read that started before the Thread switched branch does not
// undo the switch when it lands afterwards.
func TestOlderBranchReadKeepsNewerPlace(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	_, project := switchProject(t, ts)
	a, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Thread A"})
	noErr(t, err)
	var fired atomic.Bool
	done := make(chan error, 1)
	ts.m.mu.Lock()
	ts.m.branchReadHook = func() {
		if !fired.CompareAndSwap(false, true) {
			return
		}
		// The switch lands while this read waits; its own refresh waits for this one.
		go func() {
			_, err := ts.m.SwitchBranch(context.Background(), a.ID, PlaceRequest{Mode: placeBranch})
			done <- err
		}()
		for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
			ts.m.mu.Lock()
			placed := ts.m.sessions[a.ID].folder.place != nil
			ts.m.mu.Unlock()
			if placed {
				return
			}
		}
	}
	ts.m.mu.Unlock()
	ts.m.refreshBranches(t.Context(), true, project)
	noErr(t, <-done)
	ts.m.mu.Lock()
	place, branch := ts.m.sessions[a.ID].folder.place, ts.m.sessions[a.ID].folder.branch
	ts.m.mu.Unlock()
	if place == nil || place.Branch != branch || !strings.HasPrefix(branch, store.DefaultBranchPrefix) {
		t.Fatalf("after an older read landed: place=%+v branch=%q, want the new branch place", place, branch)
	}
}

// Threads in the same folder share it even when a subfolder became its own
// repository after their checkout was located; a sibling whose checkout git
// cannot read fails closed.
func TestSharedFolderThreadsAfterSubfolderBecameRepository(t *testing.T) {
	t.Parallel()
	repo := gitRepoFixture(t)
	sub, deeper := filepath.Join(repo, "sub"), filepath.Join(repo, "sub", "deeper")
	noErr(t, os.MkdirAll(deeper, 0o755))
	prov := agenttest.NewProvider("fake", agentapi.Capabilities{})
	m := startManager(t, openTestStore(t), prov)
	create := func(project, name string) string {
		t.Helper()
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: name})
		noErr(t, err)
		return sum.ID
	}
	subProject := addProject(t, m, sub)
	a := create(subProject, "A")
	create(subProject, "B")
	create(addProject(t, m, deeper), "C")
	gitIn(t, sub, "init", "-q")
	m.mu.Lock()
	s := m.sessions[a]
	m.mu.Unlock()
	top, isRepo, err := rewindFolder(t.Context(), sub)
	if err != nil || !isRepo || realPath(top) != realPath(sub) {
		t.Fatalf("rewindFolder = %q %v %v", top, isRepo, err)
	}
	shared, err := m.sharedFolderThreads(t.Context(), top, isRepo, s)
	if err != nil || !slices.Equal(shared, []string{"B", "C"}) {
		t.Fatalf("shared = %v %v, want B and C", shared, err)
	}
	noErr(t, os.RemoveAll(deeper))
	if shared, err := m.sharedFolderThreads(t.Context(), top, isRepo, s); err == nil {
		t.Fatalf("a sibling git cannot read = %v, want an error", shared)
	}
}

// A turn that the owner stops can still ask for the notes: they wait for the
// owner's next turn, all of them.
func TestNotesWaitWhileTheOwnersStopHolds(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	hooks := conv.Request().Hooks
	setSession(m, sum.ID, func(s *webSession) {
		s.resume.note, s.decideTold, s.stop.ownerSeq = "uam place: a restart cut the turn.", true, 1
	})
	if got := hooks.Prompt(t.Context()) + hooks.PromptQuiet(t.Context()); got != "" {
		t.Fatalf("a stopped turn took %q", got)
	}
	setSession(m, sum.ID, func(s *webSession) { s.stop.ownerSeq = 0 })
	if got := hooks.Prompt(t.Context()); got != "uam place: a restart cut the turn." {
		t.Errorf("the owner's next turn = %q", got)
	}
	if got := hooks.PromptQuiet(t.Context()); got != allowAllDecideOff {
		t.Errorf("its quiet note = %q", got)
	}
}
