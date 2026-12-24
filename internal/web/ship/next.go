package ship

import (
	"fmt"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

const (
	// Grace is how long a new head may have no checks, only the first ones
	// on GitHub, or a rule that blocks it, before that counts; how long the host
	// has to update a branch it was asked to; and how long until a refused merge
	// is tried again.
	Grace = 2 * time.Minute
	// OpenWait is how long after its turn the host may take to list the
	// request the agent opened, and how long a busy GitLab may take to start a
	// pipeline for a new head. To be told too early costs the owner more than
	// the wait.
	OpenWait = 3 * time.Minute
	// MergeTries bounds the merges of one head, and mergeWait is how
	// long the host may take over one it accepted.
	MergeTries = 2
	mergeWait  = 30 * time.Minute
	// maxUpdates bounds how often one click has the host bring the branch up
	// to date with its base: each update runs every check again.
	maxUpdates = 20
)

// Look is what a Ship knows when it takes its next step: its request is open and goes
// into the right base, the branch here has nothing that the request lacks, and no round
// of comments or of the review goes first.
type Look struct {
	Now     time.Time
	Ship    store.WebShip     // the saved record, with State.Head as its Head
	Request *codehost.Request // with its reviews
	State   codehost.State
	GitHub  bool
	// Reviewing is set while the second model reads the head.
	Reviewing bool
}

// Do is what a Ship does next.
type Do string

const (
	Wait       Do = "wait"        // the host has what it was asked for: the Ship stays as it is
	WaitChecks Do = "wait checks" // for the checks, the host or the review
	WaitHold   Do = "wait hold"   // for what Step.Hold says
	NeedsYou   Do = "needs you"   // the owner decides: Step.Why
	MergeBase  Do = "merge base"  // the agent merges the base: a round of Step's texts
	Update     Do = "update"      // the host brings the branch up to date with the base
	FixChecks  Do = "fix checks"  // the agent gets the failed checks
	Ready      Do = "ready"       // the owner merges
	Merge      Do = "merge"       // nothing that Next sees holds it: shipStep asks the last questions
)

// Step is the next step of a Ship, with what it needs.
type Step struct {
	Do   Do
	Hold codehost.Hold
	// Why tells the owner why the Ship needs them, or is the caption of the round.
	Why string
	// Key is what the round is remembered by, Text asks for the solution, and Stuck is
	// what the owner is told when no round may go.
	Key, Text, Stuck string
}

// Next is the next step of a Ship. The first case that is true decides, so their
// order is the behaviour. It changes nothing: shipStep in internal/web does the step.
func Next(l Look) Step {
	w, v := l.Ship, l.State
	age := l.Now.Sub(w.HeadAt)
	switch {
	case v.Hold == codehost.HoldConflict:
		return Step{
			Do: MergeBase, Key: "conflict:" + v.Head, Why: "conflicts with " + w.Base, Stuck: "the conflict with " + w.Base + " is still there",
			Text: mergeBasePrompt(w.Base, "It conflicts with "+w.Base+"."),
		}
	case v.Hold == codehost.HoldBehind && w.Merge:
		return l.behind()
	case v.Late && age < OpenWait:
		return Step{Do: WaitChecks}
	case v.Late:
		return Step{Do: NeedsYou, Why: "no pipeline ran for the newest commit"}
	case v.Checks == codehost.ChecksRunning || v.Hold == codehost.HoldChecking && v.Checks != codehost.ChecksFailed:
		return Step{Do: WaitChecks}
	case v.Checks == codehost.ChecksFailed:
		return Step{Do: FixChecks}
	case age < Grace && (v.Hold == codehost.HoldPolicy || (v.Checks == "" || l.GitHub) && (v.Hold == "" || v.Hold == codehost.HoldBehind)):
		return Step{Do: WaitChecks} // the host can still list a check, or let go
	case v.Hold != "" && v.Hold != codehost.HoldBehind:
		return Step{Do: WaitHold, Hold: v.Hold}
	case l.Request.Unresolved > 0 || l.Request.Changes:
		return Step{Do: WaitHold, Hold: codehost.HoldDiscussions}
	case l.Reviewing:
		return Step{Do: WaitChecks}
	case !w.Merge:
		return Step{Do: Ready}
	}
	return Step{Do: Merge}
}

// behind is the step for a branch that is behind its base. A host that did not
// update it leaves it to the agent, and a base that moves on again and again
// (maxUpdates) to the owner.
func (l Look) behind() Step {
	w := l.Ship
	switch {
	case w.UpdateOf == w.Head && l.Now.Sub(w.UpdatedAt) < Grace:
		return Step{Do: Wait}
	case w.UpdateOf == w.Head:
		return Step{
			Do: MergeBase, Key: "behind:" + w.Head, Why: "is behind " + w.Base, Stuck: w.Ref + " is still behind " + w.Base,
			Text: mergeBasePrompt(w.Base, "It is behind "+w.Base+" and the host could not update it."),
		}
	case w.Updates >= maxUpdates:
		return Step{Do: NeedsYou, Why: fmt.Sprintf("%s moved on %d times before %s could merge; ship again to go on", w.Base, w.Updates, w.Ref)}
	}
	return Step{Do: Update}
}

// MergeNow is the step of a Ship whose merge is due, after tries merges of this head,
// the last one since ago: Merge, Wait or NeedsYou. accepted is set while the host has
// that one and did not refuse it.
func MergeNow(tries int, since time.Duration, accepted bool) Do {
	switch {
	case accepted && since < mergeWait:
		return Wait // in a merge train perhaps
	case tries >= MergeTries:
		return NeedsYou
	case !accepted && tries > 0 && since < Grace:
		return Wait // refused, and tried again soon
	}
	return Merge
}
