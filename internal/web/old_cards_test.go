package web

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// oldCards is a cards file as uam wrote it until the cards were removed.
const oldCards = `{"version":1,"surfaces":[{"surface_id":"a","call_id":"c1","catalog_id":"urn:uam:catalog:v1","version":1,"deleted":false,` +
	`"components":[{"component":"Video","id":"root","url":"/work/out/clip.mp4"}],"data_model":{}}]}`

// An old Thread's cards stay as they are for an older uam: a branch gets a
// copy, in a worktree of its own too, and a delete removes them with the
// Thread. No step reads them, so a damaged file stops nothing.
func TestOldCardsFileFollowsItsThread(t *testing.T) {
	t.Parallel()
	shared := func(t *testing.T) (*Manager, SessionSummary) {
		m, _, _, source := taskForkManager(t)
		return m, source
	}
	ownWorktree := func(t *testing.T) (*Manager, SessionSummary) {
		m, _, _, source, _ := worktreeForkManager(t)
		return m, source
	}
	for name, tc := range map[string]struct {
		start func(*testing.T) (*Manager, SessionSummary)
		saved string
	}{
		"same folder":  {shared, oldCards},
		"own worktree": {ownWorktree, oldCards},
		"damaged":      {ownWorktree, `{"surfaces":[`},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, source := tc.start(t)
			noErr(t, m.store.Records().Write(filepath.Join(m.taskUploadDir(source.ID), "surfaces.json"), "", []byte(tc.saved)))
			branch, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)})
			noErr(t, err)
			for _, id := range []string{source.ID, branch.ID} {
				if got := savedRecord(t, m, filepath.Join(m.taskUploadDir(id), "surfaces.json")); got != tc.saved {
					t.Fatalf("cards = %q", got)
				}
			}
			if _, err := m.Archive(branch.ID); err != nil {
				t.Fatal(err)
			}
			noErr(t, m.Delete(branch.ID))
			if _, err := m.store.Records().Read(filepath.Join(m.taskUploadDir(branch.ID), "surfaces.json")); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("the deleted Thread's cards: %v", err)
			}
		})
	}
}

// A backup carries an old Thread's cards for an older uam.
func TestBackupCarriesTheOldCardsFile(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	e.addThreads(t)
	name := filepath.Join("web-attachments", e.threadA, "surfaces.json")
	writeBackupFile(t, filepath.Join(e.config, name), oldCards)
	_, data := e.export(t, `{}`)
	if got := readArchiveFile(t, data, filepath.Join("uam", name)); got != oldCards {
		t.Fatalf("the backup's cards file = %q", got)
	}
}
