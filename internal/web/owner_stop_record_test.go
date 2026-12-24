package web

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The saved Stop is read as written; a record from before the field existed
// counts as stopped only when it shows a turn the owner stopped; and a
// field a newer version saved beside it is kept.
func TestOwnerStopRecord(t *testing.T) {
	t.Parallel()
	seq := func(n uint64) *uint64 { return &n }
	for _, tc := range []struct {
		name string
		web  store.WebState
		want uint64
	}{
		{"saved", store.WebState{Turn: StateCompleted, OwnerStop: seq(7)}, 7},
		{"lifted", store.WebState{Turn: StateCancelled, StopReason: stopOwner, OwnerStop: seq(0)}, 0},
		{"older record, stopped by the owner", store.WebState{Turn: StateCancelled, StopReason: stopOwner}, 1},
		{"older record, stopped by a limit", store.WebState{Turn: StateCancelled, StopReason: stopTimeLimit}, 0},
		{"older record, completed", store.WebState{Turn: StateCompleted}, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := sessionFromRecord(store.SessionRecord{ID: "t", Web: &tc.web})
			if s.stop.ownerSeq != tc.want || s.stop.seq != tc.want {
				t.Fatalf("owner stop = %d, stop sequence = %d, want %d", s.stop.ownerSeq, s.stop.seq, tc.want)
			}
		})
	}

	m, prov, st := newTestManager(t)
	sum, _ := stoppedThread(t, m, prov)
	if err := m.flush(); err != nil {
		t.Fatal(err)
	}
	if err := st.Update(func(cfg *store.Config) error {
		key := store.Key(prov.Name(), sum.ID)
		rec := cfg.Sessions[key]
		var web store.WebState
		if err := json.Unmarshal([]byte(`{"turn":"cancelled","stop_reason":"owner","owner_stop":3,"from_a_newer_uam":true}`), &web); err != nil {
			return err
		}
		rec.Web = &web
		cfg.Sessions[key] = rec
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	mustSubmit(t, m, sum.ID, "carry on", mustUUID(t), ModeSend, SubmissionAccepted)
	if err := m.flush(); err != nil {
		t.Fatal(err)
	}
	rec, _ := loadRecord(t, st, prov.Name(), sum.ID)
	saved, err := json.Marshal(rec.Web)
	if err != nil {
		t.Fatal(err)
	}
	if rec.Web.OwnerStop == nil || *rec.Web.OwnerStop != 0 || !strings.Contains(string(saved), `"from_a_newer_uam":true`) {
		t.Fatalf("saved = %s", saved)
	}
}
