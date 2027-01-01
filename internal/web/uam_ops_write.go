package web

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// uamCheckCaller refuses a caller that can no longer use the uam tools.
func (m *Manager) uamCheckCaller(ctx context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, err := m.uamCallerLocked(ctx, id)
	return err
}

// uamThreadRow is the Thread id's row after a change.
func (m *Manager) uamThreadRow(id string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil || s.removed {
		return "", errors.New(msgSessionNotFound)
	}
	return uamJSON(m.uamTaskRowLocked(s))
}

// uamWrite runs a uam op that changes state. Each calls the Manager method
// the owner's route calls, on the caller's own Thread, a Thread it started,
// or a routine of its Project; uam_ops_routes_test.go maps the routes.
func (m *Manager) uamWrite(ctx context.Context, id string, in uamRequest) (string, error) {
	if err := m.uamCheckCaller(ctx, id); err != nil {
		return "", err
	}
	switch in.Op {
	case "rename":
		var args struct {
			Name *string `json:"name"`
		}
		if err := uamDecode(in.Args, &args); err != nil {
			return "", err
		}
		if args.Name == nil {
			return "", errors.New("name is required; an empty name shows the title again")
		}
		if _, err := m.rename(id, *args.Name, time.Time{}); err != nil {
			return "", err
		}
		return m.uamThreadRow(id)
	case "set_budget":
		var args struct {
			Credits      float64 `json:"credits"`
			QuotaPercent float64 `json:"quota_percent"`
		}
		if err := uamDecode(in.Args, &args); err != nil {
			return "", err
		}
		if _, err := m.setBudget(id, args.Credits, args.QuotaPercent, func(s *webSession) error {
			err := budgetTightens(s.budget.limit, s.budgetSpent(), args.Credits, args.QuotaPercent)
			if err != nil && s.allowAllAgent("") && !s.budget.limit.Reached {
				return fmt.Errorf("%w. If the owner's goal requires more, use uam_request_approval for a specific increase before the limit", err)
			}
			return err
		}); err != nil {
			return "", err
		}
		return m.uamThreadRow(id)
	case "settle", "archive", "stop":
		var args struct {
			ID string `json:"id"`
		}
		if err := uamDecode(in.Args, &args); err != nil {
			return "", err
		}
		if in.Op == "stop" {
			return m.uamStop(id, args.ID)
		}
		return m.uamPutAway(ctx, id, in.Op, args.ID)
	}
	return "", errors.New("unknown operation")
}

// budgetTightens refuses an agent's budget unless it is at least as strict
// as the one its owner set, b, of which spent credits are used: an agent may
// add or lower a limit, never raise or remove one.
func budgetTightens(b store.Budget, spent, credits, quotaPercent float64) error {
	if b.Reached {
		return errors.New("the budget is reached; only the owner can change it now")
	}
	// Only the limits that are set are named: "up to the 0.00 left" for a limit that does not exist reads as no way through.
	var limits []string
	if b.Credits > 0 {
		limits = append(limits, fmt.Sprintf("credits above 0 and up to the %.2f left", max(0, b.Credits-spent)))
	}
	if b.QuotaPercent > 0 {
		limits = append(limits, fmt.Sprintf("quota_percent above 0 and up to %g", b.QuotaPercent))
	}
	if b.Credits > 0 && !(credits > 0 && credits <= b.Credits-spent) || b.QuotaPercent > 0 && !(quotaPercent > 0 && quotaPercent <= b.QuotaPercent) {
		return fmt.Errorf("you can only tighten the budget the owner set: give %s", strings.Join(limits, ", and "))
	}
	return nil
}

// uamStarted refuses op for a target that the Thread id did not start, and
// returns the name of id.
func (m *Manager) uamStarted(id, op, target string) (string, error) {
	if target == "" {
		return "", errors.New("id is required")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	caller, s := m.sessions[id], m.sessions[target]
	if caller == nil || s == nil || s.removed || s.origin.spawnedBy != id {
		return "", fmt.Errorf("you can %s only threads you started", op)
	}
	return peerName(caller), nil
}

// uamStop stops the work of a Thread the caller started, and of the Threads
// below it. Unlike the owner's Stop it holds nothing: the caller's next message
// starts the Thread again.
func (m *Manager) uamStop(id, target string) (string, error) {
	name, err := m.uamStarted(id, "stop", target)
	if err != nil {
		return "", err
	}
	if _, err := m.cancelBecause(target, stopThread, fmt.Sprintf("Stopped by the thread %q", name)); err != nil {
		return "", err
	}
	return m.uamThreadRow(target)
}

// uamPutAway settles or archives a Thread the caller started, refused with
// unsaved work of its own as the owner's route does. Only the owner can force
// past that check.
func (m *Manager) uamPutAway(ctx context.Context, id, op, target string) (string, error) {
	if _, err := m.uamStarted(id, op, target); err != nil {
		return "", err
	}
	if err := m.checkUnsaved(ctx, target); err != nil {
		var refused *Error
		if errors.As(err, &refused) && refused.Code == codeUnsavedWork {
			files := ""
			if len(refused.Refs) > 0 {
				files = " Files: " + strings.Join(refused.Refs, ", ") + "."
			}
			return "", fmt.Errorf("%s%s Preserve the changes. Only the owner can put it away with unsaved work", refused.Message, files)
		}
		return "", err
	}
	move := (*Manager).Settle
	if op == "archive" {
		move = (*Manager).Archive
	}
	if _, err := move(m, target); err != nil {
		return "", err
	}
	return m.uamThreadRow(target)
}
