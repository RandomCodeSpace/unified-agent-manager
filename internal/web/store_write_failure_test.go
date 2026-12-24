package web

import (
	"bytes"
	"context"
	"encoding"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// freezeStore makes st refuse writes, as the store of a newer uam does.
func freezeStore(t *testing.T, st *store.Store) []byte {
	t.Helper()
	if err := st.Update(func(cfg *store.Config) error {
		cfg.SchemaVersion = store.CurrentSchemaVersion + 1
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	frozen, err := os.ReadFile(st.Path())
	if err != nil {
		t.Fatal(err)
	}
	return frozen
}

func wantUnchanged(t *testing.T, st *store.Store, frozen []byte) {
	t.Helper()
	if now, err := os.ReadFile(st.Path()); err != nil || !bytes.Equal(now, frozen) {
		t.Fatalf("a store that refuses writes changed: %v", err)
	}
}

// A change that must be saved before it counts is refused when the store
// refuses writes, and the service keeps its previous state.
func TestChangesThatMustBeSavedFailOnAStoreRefusingWrites(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	empty := addProject(t, m, t.TempDir())
	archived, _ := createSession(t, m, prov)
	if _, err := m.Archive(archived.ID); err != nil {
		t.Fatal(err)
	}
	frozen := freezeStore(t, st)
	queue := store.WebSendQueue
	for _, tc := range []struct {
		name   string
		change func() error
		prefix string
	}{
		{"settings", func() error { _, err := m.UpdateSettings(SettingsPatch{SendDefault: &queue}); return err }, "save web settings: "},
		{"delete task", func() error { return m.Delete(archived.ID) }, "delete web session: "},
		{"remove project", func() error { return m.RemoveProject(empty) }, "remove web project: "},
	} {
		if err := tc.change(); !errors.Is(err, store.ErrReadOnly) || !strings.HasPrefix(err.Error(), tc.prefix) {
			t.Fatalf("%s = %v, want %q wrapping %v", tc.name, err, tc.prefix, store.ErrReadOnly)
		}
	}
	if got := m.Settings().SendDefault; got != store.WebSendSteer {
		t.Fatalf("send default = %q", got)
	}
	if _, err := m.Summary(archived.ID); err != nil {
		t.Fatalf("task after a failed delete: %v", err)
	}
	projects := map[string]bool{}
	for _, p := range m.Projects() {
		projects[p.ID] = true
	}
	if !projects[empty] || !projects[archived.ProjectID] {
		t.Fatalf("projects after a failed removal = %v", projects)
	}
	wantUnchanged(t, st, frozen)
}

// Closing and settling go on when the store refuses writes; the failed writes
// are logged and retried with the next change. A prompt is not sent: its
// request could not be reserved, so a retry after a restart might send it again.
func TestTasksKeepWorkingOnAStoreRefusingWrites(t *testing.T) {
	var logs lockedBuffer
	previous := uamlog.SetLogger(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	m, prov, st := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	frozen := freezeStore(t, st)

	sub, err := m.Submit(sum.ID, PromptRequest{Text: "work", RequestID: mustUUID(t)})
	wantUnavailable(t, sub, err)
	if closed, err := m.Close(sum.ID); err != nil || closed.State != StateClosed || conv.Closes() != 1 {
		t.Fatalf("close = %+v, %v", closed, err)
	}
	if settled, err := m.Settle(sum.ID); err != nil || settled.Stage != StageSettled {
		t.Fatalf("settle = %+v, %v", settled, err)
	}
	if sends := conv.Sends(); len(sends) != 0 {
		t.Fatalf("sends = %v", sends)
	}
	waitUntil(t, "the background write to fail", func() bool { return strings.Contains(logs.String(), "persist web sessions failed") })
	for _, want := range []string{"persist closed web session failed", "persist web task stage failed"} {
		if !strings.Contains(logs.String(), want) {
			t.Fatalf("log lacks %q:\n%s", want, logs.String())
		}
	}
	wantUnchanged(t, st, frozen)
}

// The service starts on a store that refuses writes, reports running turns as
// interrupted for this run, and says on shutdown that it could not save them.
func TestStoreRefusingWritesAtStartAndShutdown(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	id := mustUUID(t)
	seedWebRecord(t, st, id, "conv_a", StateWorking)
	frozen := freezeStore(t, st)
	m := NewManager(st, []agentapi.Provider{agenttest.NewProvider("fake", allCaps)})
	if err := m.Start(context.Background()); err != nil {
		t.Fatalf("start = %v", err)
	}
	t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
	if s := mustSummary(t, m, id); s.State != StateInterrupted || s.StateDetail != interruptedDetail {
		t.Fatalf("summary = %+v", s)
	}
	err := m.Shutdown(context.Background())
	if !errors.Is(err, store.ErrReadOnly) || !strings.HasPrefix(err.Error(), "persist web sessions: ") {
		t.Fatalf("shutdown = %v", err)
	}
	wantUnchanged(t, st, frozen)
}

// A state file that becomes unreadable while the service runs is set aside;
// the next flush must report the failure instead of saving defaults that hold
// none of the Threads.
func TestFlushReportsAStateFileSetAsideWhileRunning(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	if err := m.flush(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(st.Path(), []byte(`{"sessions": []}`), 0o600); err != nil {
		t.Fatal(err)
	}
	for i := range 2 {
		m.mu.Lock()
		m.dirty[sum.ID] = struct{}{}
		m.mu.Unlock()
		if err := m.flush(); !errors.Is(err, store.ErrSetAside) {
			t.Fatalf("flush %d = %v, want %v", i, err, store.ErrSetAside)
		}
	}
	m.mu.Lock()
	saveError := m.saveError
	m.mu.Unlock()
	if saveError == "" {
		t.Fatal("the failed save was not reported")
	}
}

// A state file that cannot be read at start is set aside, and the very first
// snapshot says so with the backup's path, before any save is tried; a flush
// with nothing to write must not clear it.
func TestFirstSnapshotReportsAStateFileSetAsideAtStart(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	if err := os.WriteFile(st.Path(), []byte(`{"sessions": `), 0o600); err != nil {
		t.Fatal(err)
	}
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if err := m.flush(); err != nil {
		t.Fatalf("flush with nothing to write = %v", err)
	}
	sub, payload, err := m.captureSubscription("", "", true, false, false)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Unsubscribe(sub)
	snapshot, ok := payload.(snapshotEvent)
	backups, _ := filepath.Glob(st.Path() + ".bak.*")
	if !ok || len(backups) != 1 || !strings.Contains(snapshot.SaveError, backups[0]) || !strings.Contains(snapshot.SaveError, "restart uam") {
		t.Fatalf("snapshot save_error = %q, backups = %v", snapshot.SaveError, backups)
	}
	_, err = m.AddProject(t.TempDir(), "")
	if !errors.Is(err, store.ErrSetAside) {
		t.Fatalf("AddProject after the set-aside = %v, want %v", err, store.ErrSetAside)
	}
	// Add project names the reason, not "internal error".
	if status, msg := errorStatus(err); status != http.StatusServiceUnavailable || !strings.Contains(msg, "set aside") || !strings.Contains(msg, "restart") {
		t.Fatalf("AddProject after the set-aside answers %d %q", status, msg)
	}
	if _, err := os.Stat(st.Path()); !os.IsNotExist(err) {
		t.Fatalf("a new state file was written: %v", err)
	}
}

// flushParts, sends.ledgerLocked and a rewind drop the error of encoding these: no
// value of them can fail. A field that could is found here.
func TestSavedPartsAlwaysEncode(t *testing.T) {
	t.Parallel()
	custom := reflect.TypeFor[json.Marshaler]()
	text := reflect.TypeFor[encoding.TextMarshaler]()
	var check func(path string, typ reflect.Type)
	check = func(path string, typ reflect.Type) {
		switch kind := typ.Kind(); {
		case typ == reflect.TypeFor[time.Time](): // of the clock, or read from JSON
		case typ.Implements(custom) || typ.Implements(text) || reflect.PointerTo(typ).Implements(custom) || reflect.PointerTo(typ).Implements(text):
			t.Errorf("%s (%s) encodes itself, which can fail", path, typ)
		case kind == reflect.Pointer || kind == reflect.Slice || kind == reflect.Array:
			check(path, typ.Elem())
		case kind == reflect.Struct:
			for f := range typ.Fields() {
				if (f.IsExported() || f.Anonymous) && f.Tag.Get("json") != "-" {
					check(path+"."+f.Name, f.Type)
				}
			}
		case kind == reflect.Bool || kind == reflect.String || kind >= reflect.Int && kind <= reflect.Uintptr:
		default:
			t.Errorf("%s (%s) has values that do not encode", path, typ)
		}
	}
	for _, v := range []any{QueuedPrompt{}, sentPrompt{}, Submission{}, agentapi.CommandResult{}, agentapi.RewindResult{}} {
		check(reflect.TypeOf(v).Name(), reflect.TypeOf(v))
	}
}

// The log says why a waiting message is held or sent, which gate decided a
// permission request, and why a branch stays, by ids and without their text.
func TestLogSaysWhatWasDecided(t *testing.T) {
	var logs lockedBuffer
	previous := uamlog.SetLogger(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { uamlog.SetLogger(previous) })
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, worktreeRepo(t), "")
	conv := ts.prov.Last()
	said := func(parts ...string) {
		t.Helper()
		waitUntil(t, strings.Join(parts, " "), func() bool {
			return slices.ContainsFunc(strings.Split(logs.String(), "\n"), func(line string) bool {
				return !slices.ContainsFunc(append(parts, sum.ID), func(part string) bool { return !strings.Contains(line, part) })
			})
		})
	}
	mustSubmit(t, ts.m, sum.ID, "first secret words", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	waits := mustUUID(t)
	mustSubmit(t, ts.m, sum.ID, "second secret words", waits, ModeQueue, SubmissionQueued)
	ts.m.mu.Lock()
	ts.m.kickDrainLocked(ts.m.sessions[sum.ID])
	ts.m.mu.Unlock()
	said("message held", waits, "the thread is busy")

	ask := func(id string) {
		conv.EmitInteraction(agentapi.Interaction{
			ID: id, Kind: agentapi.InteractionPermission, Command: "cat secret-words", State: agentapi.InteractionPending,
			Options: []agentapi.Option{{ID: "once", AllowOnce: true}, {ID: "deny", Reject: true}},
		})
	}
	ask("held")
	said("permission asked", "request=held", "mode=safe", "the mode leaves it to the owner")
	if _, err := ts.m.SetMode(sum.ID, string(store.ModeYolo)); err != nil {
		t.Fatal(err)
	}
	said("permission answered", "request=held", `by="allow all"`, "allowed=true")

	conv.EmitTurn(agentapi.TurnCompleted, "")
	said("message sent", waits, "by=owner")
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitIdle(t, ts.m, sum.ID)
	if _, err := ts.m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	said("branch kept", sum.Worktree.Branch)
	if strings.Contains(logs.String(), "secret") {
		t.Errorf("the log has the text of a message or command:\n%s", logs.String())
	}
}
