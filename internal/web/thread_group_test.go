package web

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestTheOwnerEditsAGroup(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	m := ts.m
	root, conv := createSession(t, m, ts.prov)
	_, err := m.Rename(root.ID, "Messaging: implement the launch")
	noErr(t, err)
	other := namedProject(t, m, "Other")
	single, _ := createSession(t, m, ts.prov)
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	defer m.Unsubscribe(sub)
	child, _ := spawnOK(t, m, ts.prov, conv, "one", fmt.Sprintf(`{"project":%q,"prompt":"check it"}`, other))
	groupOf := func(id string) ThreadGroup { t.Helper(); return mustSummary(t, m, id).ThreadGroup }
	want := ThreadGroup{ID: root.ID, Name: "Messaging"}
	if groupOf(child.ID) != want || groupOf(root.ID) != want {
		t.Fatalf("cross-project group = %+v, want %+v", groupOf(child.ID), want)
	}
	before, err := m.Rename(root.ID, "Coordination")
	noErr(t, err)
	if before.ThreadGroup != want || groupOf(child.ID) != want {
		t.Fatal("renaming the Thread changed the group")
	}

	const path = "/api/thread-groups"
	edit := func(code int, body string) (group ThreadGroup) {
		t.Helper()
		w := ts.do(http.MethodPost, path, body, withCookie(ts))
		if w.Code != code {
			t.Fatalf("%s = %d %s, want %d", body, w.Code, w.Body, code)
		}
		if code == http.StatusOK {
			noErr(t, json.Unmarshal(w.Body.Bytes(), &group))
		}
		return group
	}
	ts.want(t, http.StatusUnauthorized, http.MethodPost, path, `{"add":["x"]}`)
	edit(http.StatusNotFound, `{"id":"missing","name":"x"}`)
	edit(http.StatusNotFound, `{"add":["missing"]}`)
	edit(http.StatusBadRequest, `{"name":"Empty"}`)
	edit(http.StatusBadRequest, fmt.Sprintf(`{"id":%q,"name":%q}`, root.ID, strings.Repeat("n", maxNameRunes+1)))
	// One wrong Thread changes nothing.
	edit(http.StatusNotFound, fmt.Sprintf(`{"id":%q,"name":"Half","add":[%q,"missing"],"remove":[%q]}`, root.ID, single.ID, child.ID))
	if groupOf(root.ID) != want || groupOf(child.ID) != want || groupOf(single.ID).ID != "" {
		t.Fatal("a refused edit changed the group")
	}

	want.Name = "Release"
	if got := edit(http.StatusOK, fmt.Sprintf(`{"id":%q,"name":"  Release  ","add":[%q],"remove":[%q]}`, root.ID, single.ID, child.ID)); got != want {
		t.Fatalf("edit = %+v", got)
	}
	seen := map[string]bool{}
	for !seen[root.ID] || !seen[single.ID] {
		var updated SessionSummary
		decodeField(t, frameOf(t, sub, "session"), "session", &updated)
		seen[updated.ID] = seen[updated.ID] || updated.ThreadGroup == want
	}
	if groupOf(child.ID).ID != "" || groupOf(single.ID) != want {
		t.Fatalf("members = %+v, %+v", groupOf(child.ID), groupOf(single.ID))
	}
	if after := mustSummary(t, m, root.ID); before.Name != after.Name || before.OwnerAt != after.OwnerAt || before.UpdatedAt != after.UpdatedAt {
		t.Fatalf("the edit changed the thread name or activity: %+v", after)
	}
	if got := edit(http.StatusOK, fmt.Sprintf(`{"id":%q,"name":""}`, root.ID)); got.Name != "Coordination" {
		t.Fatalf("automatic name = %+v", got)
	}
	// A new group, and a move from one group to another.
	made := edit(http.StatusOK, fmt.Sprintf(`{"name":"Later","add":[%q]}`, child.ID))
	if made.ID == "" || made.ID == child.ID || made.Name != "Later" {
		t.Fatalf("new group = %+v", made)
	}
	edit(http.StatusOK, fmt.Sprintf(`{"id":%q,"add":[%q]}`, made.ID, single.ID))
	if groupOf(single.ID) != made || groupOf(child.ID) != made {
		t.Fatalf("moved = %+v", groupOf(single.ID))
	}
	ts.want(t, http.StatusNoContent, http.MethodDelete, path+"/"+made.ID, "", withCookie(ts))
	ts.want(t, http.StatusNotFound, http.MethodDelete, path+"/"+made.ID, "", withCookie(ts))
	if groupOf(single.ID).ID != "" || groupOf(child.ID).ID != "" {
		t.Fatal("the group did not end")
	}
}

// A Thread that left its group stays out of it after a restart, though an
// agent started it. What it starts then has a group of its own.
func TestAThreadOutOfItsGroupStaysOut(t *testing.T) {
	t.Parallel()
	m, _, st, root := taskForkManager(t)
	child, err := m.Create(CreateRequest{Provider: "fake", Model: "a", ProjectID: root.ProjectID, spawnedBy: root.ID})
	noErr(t, err)
	other, err := m.Create(CreateRequest{Provider: "fake", Model: "a", ProjectID: root.ProjectID, spawnedBy: root.ID})
	noErr(t, err)
	_, err = m.EditGroup(GroupEdit{ID: root.ID, Remove: []string{root.ID, other.ID}})
	noErr(t, err)
	noErr(t, m.Shutdown(t.Context()))
	again := agenttest.NewProvider("fake", allCaps)
	again.SetModels(selectionModels(), nil)
	m = startManager(t, st, again)
	for _, id := range []string{root.ID, other.ID} {
		if got := mustSummary(t, m, id).ThreadGroup; got != (ThreadGroup{}) {
			t.Fatalf("%s is back in %+v", id, got)
		}
	}
	if got := mustSummary(t, m, child.ID).ThreadGroup; got.ID != root.ID {
		t.Fatalf("the member left too: %+v", got)
	}
	next, err := m.Create(CreateRequest{Provider: "fake", Model: "a", ProjectID: root.ProjectID, spawnedBy: root.ID})
	noErr(t, err)
	if got := next.ThreadGroup; got.ID == "" || got.ID == root.ID || mustSummary(t, m, root.ID).ThreadGroup != got {
		t.Fatalf("new child = %+v", got)
	}
}

func TestLastReplies(t *testing.T) {
	t.Parallel()
	m, p, _ := newTestManager(t)
	a, conv := createSession(t, m, p)
	b, _ := createSession(t, m, p)
	finishTurn(conv, "check", "All **good**.\n\nMore.")
	got := m.LastReplies(t.Context(), []string{a.ID, b.ID, "missing"})
	if len(got) != 1 || got[a.ID] != "All **good**.\n\nMore." {
		t.Fatalf("replies = %q", got)
	}
}

func TestThreadGroupSurvivesAForkOfAChildAndDeletion(t *testing.T) {
	t.Parallel()
	m, p, st, root := taskForkManager(t)
	other := namedProject(t, m, "Other")
	child, err := m.Create(CreateRequest{Provider: "fake", Model: "a", ProjectID: other, spawnedBy: root.ID})
	noErr(t, err)
	finishTurn(p.Last(), "check", "done")
	_, err = m.Settle(root.ID)
	noErr(t, err)
	_, err = m.EditGroup(GroupEdit{ID: root.ID, Name: new("Shared work")})
	noErr(t, err)
	branch, err := m.Fork(child.ID, ForkRequest{UserItemID: "u-check", Model: "a", RequestID: mustUUID(t)})
	noErr(t, err)
	want := ThreadGroup{ID: root.ID, Name: "Shared work"}
	if branch.ThreadGroup != want || branch.SpawnedBy != "" || branch.ForkOf != child.ID || mustSummary(t, m, root.ID).ThreadGroup != want {
		t.Fatalf("fork = %+v", branch)
	}
	another, err := m.Create(CreateRequest{Provider: "fake", Model: "a", ProjectID: root.ProjectID, spawnedBy: branch.ID})
	noErr(t, err)
	if another.ThreadGroup != want || another.SpawnedBy != branch.ID {
		t.Fatalf("child of fork = %+v", another)
	}
	for _, id := range []string{root.ID, child.ID} {
		_, err = m.Archive(id)
		noErr(t, err)
		if _, err := m.EditGroup(GroupEdit{Add: []string{id}}); statusOf(err) != http.StatusConflict {
			t.Fatalf("an archived thread joined = %v", err)
		}
		noErr(t, m.Delete(id))
	}
	noErr(t, m.Shutdown(t.Context()))
	next := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	for _, id := range []string{branch.ID, another.ID} {
		if got := mustSummary(t, next, id).ThreadGroup; got != want {
			t.Fatalf("after restart %s has %+v, want %+v", id, got, want)
		}
	}
}

func TestThreadGroupsFromOldRecords(t *testing.T) {
	t.Parallel()
	for _, project := range []bool{false, true} {
		t.Run(fmt.Sprintf("remove project %t", project), func(t *testing.T) {
			m, p, st := newTestManager(t)
			root, _ := createSession(t, m, p)
			middle, _ := createSession(t, m, p)
			leaf, _ := createSession(t, m, p)
			other, _ := createSession(t, m, p)
			_, err := m.Rename(root.ID, "Billing — invoices")
			noErr(t, err)
			_, err = m.Archive(middle.ID)
			noErr(t, err)
			noErr(t, m.Shutdown(t.Context()))
			noErr(t, st.Update(func(cfg *store.Config) error {
				cfg.Sessions[store.Key("fake", middle.ID)].Web.SpawnedBy = root.ID
				cfg.Sessions[store.Key("fake", leaf.ID)].Web.Fork = &store.ForkLineage{SourceTaskID: middle.ID}
				cfg.Sessions[store.Key("fake", other.ID)].Web.RerunOf = root.ID
				return nil
			}))
			m = startManager(t, st, agenttest.NewProvider("fake", allCaps))
			for _, id := range []string{root.ID, middle.ID, leaf.ID} {
				if got := mustSummary(t, m, id).ThreadGroup; got.ID != root.ID || got.Name != "Billing" {
					t.Fatalf("legacy group of %s = %+v", id, got)
				}
			}
			if got := mustSummary(t, m, other.ID).ThreadGroup; got.ID != "" {
				t.Fatalf("a rerun joined the group: %+v", got)
			}
			if project {
				noErr(t, m.RemoveProject(middle.ProjectID))
			} else {
				noErr(t, m.Delete(middle.ID))
			}
			noErr(t, m.Shutdown(t.Context()))
			next := startManager(t, st, agenttest.NewProvider("fake", allCaps))
			for _, id := range []string{root.ID, leaf.ID} {
				if got := mustSummary(t, next, id).ThreadGroup; got.ID != root.ID {
					t.Fatalf("legacy group lost after deletion: %+v", got)
				}
			}
		})
	}
}
