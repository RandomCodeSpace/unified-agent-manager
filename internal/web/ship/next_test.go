package ship

import (
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// A Ship that merges, with a request that nothing holds: each row changes some of it.
// The rows stand in the order of the cases of Next. A row with "before" in its name has
// two cases that are true at the same time, and the first one has to decide.
func TestNext(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	const (
		conflictText = "It conflicts with main. Fetch origin and merge origin/main into this branch: a merge, not a rebase. Keep what both sides meant, run the checks it touches, then commit."
		behindText   = "It is behind main and the host could not update it. Fetch origin and merge origin/main into this branch: a merge, not a rebase. Keep what both sides meant, run the checks it touches, then commit."
	)
	var (
		waits       = Step{Do: Wait}
		checks      = Step{Do: WaitChecks}
		discussions = Step{Do: WaitHold, Hold: codehost.HoldDiscussions}
		noPipeline  = Step{Do: NeedsYou, Why: "no pipeline ran for the newest commit"}
		busyBase    = Step{Do: NeedsYou, Why: "main moved on 20 times before merge request !5 could merge; ship again to go on"}
		conflict    = Step{Do: MergeBase, Key: "conflict:h1", Why: "conflicts with main", Stuck: "the conflict with main is still there", Text: conflictText}
		behind      = Step{Do: MergeBase, Key: "behind:h1", Why: "is behind main", Stuck: "merge request !5 is still behind main", Text: behindText}
	)
	type change = func(l *Look)
	all := func(changes ...change) change {
		return func(l *Look) {
			for _, c := range changes {
				c(l)
			}
		}
	}
	hold := func(h codehost.Hold) change { return func(l *Look) { l.State.Hold = h } }
	checked := func(c string) change { return func(l *Look) { l.State.Checks = c } }
	age := func(d time.Duration) change { return func(l *Look) { l.Ship.HeadAt = now.Add(-d) } }
	updated := func(ago time.Duration) change {
		return func(l *Look) { l.Ship.UpdateOf, l.Ship.UpdatedAt = "h1", now.Add(-ago) }
	}
	updates := func(n int) change { return func(l *Look) { l.Ship.Updates = n } }
	late := all(checked(""), func(l *Look) { l.State.Late = true })
	gitHub := func(l *Look) { l.GitHub = true }
	openOnly := func(l *Look) { l.Ship.Merge = false }
	unresolved := func(l *Look) { l.Request.Unresolved = 1 }
	changes := func(l *Look) { l.Request.Changes = true }
	reviewing := func(l *Look) { l.Reviewing = true }
	isBehind, failed, running, none := hold(codehost.HoldBehind), checked(codehost.ChecksFailed), checked(codehost.ChecksRunning), checked("")
	draft, policy, checking := hold(codehost.HoldDraft), hold(codehost.HoldPolicy), hold(codehost.HoldChecking)

	for _, tc := range []struct {
		name string
		look change
		want Step
	}{
		{"a conflict", hold(codehost.HoldConflict), conflict},
		{"a conflict before a late pipeline", all(hold(codehost.HoldConflict), late), conflict},
		{"a conflict before a late pipeline of a new head", all(hold(codehost.HoldConflict), late, age(0)), conflict},
		{"a conflict before running checks", all(hold(codehost.HoldConflict), running), conflict},
		{"a conflict before failed checks", all(hold(codehost.HoldConflict), failed), conflict},
		{"a conflict before a new head", all(hold(codehost.HoldConflict), none, age(0)), conflict},
		{"a conflict before open comments", all(hold(codehost.HoldConflict), unresolved), conflict},
		{"a conflict before the review", all(hold(codehost.HoldConflict), reviewing), conflict},
		{"a conflict before ready", all(hold(codehost.HoldConflict), openOnly), conflict},

		{"behind", isBehind, Step{Do: Update}},
		{"behind, an older head was updated", all(isBehind, func(l *Look) { l.Ship.UpdateOf, l.Ship.UpdatedAt = "h0", now }), Step{Do: Update}},
		{"behind, the last update that is allowed", all(isBehind, updates(19)), Step{Do: Update}},
		{"behind, too many updates", all(isBehind, updates(20)), busyBase},
		{"behind, the host was asked just now", all(isBehind, updated(2*time.Minute-1)), waits},
		{"behind, the host did not update it", all(isBehind, updated(2*time.Minute)), behind},
		{"behind, the wait for the host before too many updates", all(isBehind, updated(0), updates(20)), waits},
		{"behind, the agent's round before too many updates", all(isBehind, updated(2*time.Minute), updates(20)), behind},
		{"behind before a late pipeline", all(isBehind, late), Step{Do: Update}},
		{"behind before a late pipeline of a new head", all(isBehind, late, age(0)), Step{Do: Update}},
		{"behind before running checks", all(isBehind, running), Step{Do: Update}},
		{"behind before failed checks", all(isBehind, failed), Step{Do: Update}},
		{"behind before a new head", all(isBehind, none, age(0)), Step{Do: Update}},
		{"behind before open comments", all(isBehind, unresolved), Step{Do: Update}},
		{"behind before the review", all(isBehind, reviewing), Step{Do: Update}},
		{"behind, and the owner merges", all(isBehind, openOnly), Step{Do: Ready}},

		{"a late pipeline", all(late, age(3*time.Minute-1)), checks},
		{"a late pipeline before failed checks", all(late, failed, age(3*time.Minute-1)), checks},
		{"a late pipeline before a hold", all(late, draft, age(3*time.Minute-1)), checks},
		{"a late pipeline before open comments", all(late, unresolved, age(3*time.Minute-1)), checks},
		{"a late pipeline before ready", all(late, openOnly, age(3*time.Minute-1)), checks},
		{"no pipeline", all(late, age(3*time.Minute)), noPipeline},
		{"no pipeline before a host that still looks", all(late, checking), noPipeline},
		{"no pipeline before failed checks", all(late, failed), noPipeline},
		{"no pipeline before a hold", all(late, draft), noPipeline},
		{"no pipeline before open comments", all(late, unresolved), noPipeline},
		{"no pipeline before the review", all(late, reviewing), noPipeline},
		{"no pipeline before ready", all(late, openOnly), noPipeline},

		{"running checks", running, checks},
		{"running checks before a hold", all(running, draft), checks},
		{"running checks before open comments", all(running, unresolved), checks},
		{"running checks before ready", all(running, openOnly), checks},
		{"the host still looks", checking, checks},
		{"the host still looks before open comments", all(checking, unresolved), checks},
		{"the host still looks before ready", all(checking, openOnly), checks},

		{"failed checks", failed, Step{Do: FixChecks}},
		{"failed checks before a host that still looks", all(failed, checking), Step{Do: FixChecks}},
		{"failed checks before a rule on a new head", all(failed, policy, age(0)), Step{Do: FixChecks}},
		{"failed checks before a new head", all(failed, gitHub, age(0)), Step{Do: FixChecks}},
		{"failed checks before a hold", all(failed, draft), Step{Do: FixChecks}},
		{"failed checks before open comments", all(failed, unresolved), Step{Do: FixChecks}},
		{"failed checks before the review", all(failed, reviewing), Step{Do: FixChecks}},
		{"failed checks before ready", all(failed, openOnly), Step{Do: FixChecks}},

		{"a new head without checks", all(none, age(2*time.Minute-1)), checks},
		{"a head that gets no checks", all(none, age(2*time.Minute)), Step{Do: Merge}},
		{"a new head without checks, and the owner merges", all(none, isBehind, openOnly, age(0)), checks},
		{"a new head on GitHub can get more checks", all(gitHub, age(2*time.Minute-1)), checks},
		{"a head on GitHub has all its checks", all(gitHub, age(2*time.Minute)), Step{Do: Merge}},
		{"a new head on GitLab has all its checks", age(0), Step{Do: Merge}},
		{"a new head on GitLab that is behind, and the owner merges", all(isBehind, openOnly, age(0)), Step{Do: Ready}},
		{"a new head before a rule of the host", all(policy, age(2*time.Minute-1)), checks},
		{"a new head before open comments", all(none, unresolved, age(0)), checks},
		{"a new head before ready", all(none, openOnly, age(0)), checks},
		{"a new head does not hide a draft", all(none, draft, age(0)), Step{Do: WaitHold, Hold: codehost.HoldDraft}},

		{"a rule of the host", policy, Step{Do: WaitHold, Hold: codehost.HoldPolicy}},
		{"no approval", hold(codehost.HoldApproval), Step{Do: WaitHold, Hold: codehost.HoldApproval}},
		{"a hold for comments", hold(codehost.HoldDiscussions), discussions},
		{"a hold before open comments", all(draft, unresolved), Step{Do: WaitHold, Hold: codehost.HoldDraft}},
		{"a hold before the review", all(draft, reviewing), Step{Do: WaitHold, Hold: codehost.HoldDraft}},
		{"a hold before ready", all(draft, openOnly), Step{Do: WaitHold, Hold: codehost.HoldDraft}},

		{"open comments", unresolved, discussions},
		{"a reviewer asks for changes", all(gitHub, changes), discussions},
		{"changes that a reviewer asks for before the review", all(gitHub, changes, reviewing), discussions},
		{"open comments before the review", all(unresolved, reviewing), discussions},
		{"open comments before ready", all(unresolved, openOnly), discussions},
		{"changes that a reviewer asks for before ready", all(gitHub, changes, openOnly), discussions},

		{"the review", reviewing, checks},
		{"the review before ready", all(reviewing, openOnly), checks},

		{"the owner merges", openOnly, Step{Do: Ready}},
		{"nothing holds it", all(), Step{Do: Merge}},
	} {
		l := Look{
			Now:     now,
			Ship:    store.WebShip{Merge: true, Base: "main", Ref: "merge request !5", Head: "h1", HeadAt: now.Add(-time.Hour)},
			Request: &codehost.Request{},
			State:   codehost.State{State: codehost.Open, Head: "h1", Base: "main", Checks: codehost.ChecksPassed},
		}
		tc.look(&l)
		if got := Next(l); got != tc.want {
			t.Errorf("%s:\n got %+v\nwant %+v", tc.name, got, tc.want)
		}
	}
}

// A merge that the host accepted gets half an hour, one that it refused is made again
// after two minutes, and there are two for each head.
func TestMergeNow(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name     string
		tries    int
		since    time.Duration
		accepted bool
		want     Do
	}{
		{"the first merge", 0, 1000 * time.Hour, false, Merge},
		{"a new head just after a merge of the one before", 0, 0, false, Merge},
		{"accepted", 1, 30*time.Minute - 1, true, Wait},
		{"a new head while the host has the merge of the one before", 0, 30*time.Minute - 1, true, Wait},
		{"accepted, and nothing came of it", 1, 30 * time.Minute, true, Merge},
		{"accepted before too many", 2, 30*time.Minute - 1, true, Wait},
		{"accepted twice, and nothing came of it", 2, 30 * time.Minute, true, NeedsYou},
		{"refused", 1, 2*time.Minute - 1, false, Wait},
		{"refused, and it is time", 1, 2 * time.Minute, false, Merge},
		{"too many before the wait after a refusal", 2, 0, false, NeedsYou},
	} {
		if got := MergeNow(tc.tries, tc.since, tc.accepted); got != tc.want {
			t.Errorf("%s: %s, want %s", tc.name, got, tc.want)
		}
	}
}
