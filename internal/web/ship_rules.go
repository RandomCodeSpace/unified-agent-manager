package web

import (
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/ship"
)

// shipAllowsLocked reports whether the owner's Ship click already allowed the
// request ix, whatever s's mode: only in a turn one of the Ship's own messages
// started, not in one of the owner's or of another Thread. To leave the
// provider's sandbox is more than the click gave: the repository's hooks would
// leave it too. So is a question about another path or an address, and a command
// in a folder that is not known. Nor does the click hold for a turn the owner
// stops. While ix.judged it is not known yet (judgeShipLocked). The caller holds
// mu.
func (m *Manager) shipAllowsLocked(s *webSession, ix *interaction) bool {
	if !s.shipping() || s.stopping() || s.turn.activeTiming < 0 || s.turn.origin != turnShip || ix.Kind != agentapi.InteractionPermission || ix.LeavesSandbox || ix.Cwd == "" || ix.PathAccess != "" || len(ix.URLs) > 0 {
		ix.ship = nil
		return false
	}
	l := shipLimits(s.ship.current)
	l.Folder, l.Cwd = s.workdir, ix.Cwd
	if v := ix.ship; v == nil || v.limits != l || v.command != ix.Command {
		m.judgeShipLocked(s, ix, l)
	}
	return ix.ship.allowed
}

// shipLimits is what the click on Ship allows, without the folders.
func shipLimits(w *store.WebShip) ship.Limits {
	return ship.Limits{Repo: w.Repo, Branch: w.Branch, Base: w.Base}
}

// shipVerdict is whether limits allow command, false until known.
type shipVerdict struct {
	limits         ship.Limits
	command        string
	known, allowed bool
}

// judged reports whether ix waits for its shipVerdict.
func (ix *interaction) judged() bool {
	return ix.ship != nil && !ix.ship.known
}

// judgeShipLocked finds out whether l allows ix's command without holding mu:
// that reads the disk, and a slow one would hold up every Thread. Then the whole
// decision runs again, on what holds by then: ix is answered, or waits for the
// owner, as it does after a stop and when the disk takes too long. The caller
// holds mu.
func (m *Manager) judgeShipLocked(s *webSession, ix *interaction, l ship.Limits) {
	v := &shipVerdict{limits: l, command: ix.Command}
	ix.ship = v
	hook, stopSeq := m.shipRuleHook, s.stop.seq
	answer := func(allowed bool) {
		defer log.Recover("ship permission", &m.mu)
		m.mu.Lock()
		defer m.mu.Unlock()
		if ix.ship != v || v.known {
			return
		}
		before := m.summaryLocked(s)
		v.known, v.allowed = true, allowed && s.stop.seq == stopSeq
		if ix.State != agentapi.InteractionPending || s.removed || m.closed {
			return
		}
		m.decideAgainLocked(s, ix)
		if ix.ship == v && v.allowed {
			ix.ship = nil // held for another reason: a later look reads the disk again
		}
		m.changedLocked(s, before)
	}
	late := time.AfterFunc(m.shipRuleWait, func() { answer(false) })
	m.wg.Go(func() {
		if hook != nil {
			hook()
		}
		allowed := false
		func() {
			defer log.Recover("ship rules") // then the owner decides
			allowed = v.limits.Allow(v.command)
		}()
		late.Stop()
		answer(allowed)
	})
}

// decideAgainLocked decides ix, which waited for its shipVerdict, on what holds
// now. The caller holds mu and publishes the Thread.
func (m *Manager) decideAgainLocked(s *webSession, ix *interaction) {
	if !m.autoAllowLocked(s, ix) && !ix.claimed() {
		m.childAskOnceLocked(s, ix)
	}
	m.publishInteractionLocked(s, ix)
}
