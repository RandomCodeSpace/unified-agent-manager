package web

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// loadUploads reads every Task's uploads when the service starts, and moves
// the directories of Tasks that no longer exist out of the way. keep leaves
// those where they are.
func (m *Manager) loadUploads(keep bool) {
	if m.store.SetAside() != nil {
		return
	}
	if !keep {
		m.returnOrphanUploads()
	}
	entries, err := os.ReadDir(m.uploadRoot())
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			log.Warn("read web attachments failed", "error", err)
		}
		return
	}
	for _, e := range entries {
		if !e.IsDir() || !validRequestID(e.Name()) {
			continue
		}
		dir := m.taskUploadDir(e.Name())
		m.mu.Lock()
		s := m.sessions[e.Name()]
		m.mu.Unlock()
		if s == nil {
			if keep {
				continue
			}
			if m.store.Records() != nil {
				// Missing metadata can mean a recovered or unreadable thread. Keep
				// its files private, outside the live tree and subsequent exports.
				root, err := m.orphanUploadRoot(true)
				if err == nil {
					err = privateDirs(filepath.Dir(root), root)
				}
				if err == nil {
					err = os.Rename(dir, filepath.Join(root, e.Name()))
				}
				if err != nil {
					log.Warn("could not isolate orphan uploads", "dir", dir, "error", err)
				}
				continue
			}
			m.removeUploads(dir)
			continue
		}
		uploads := m.readUploads(dir)
		s.artifactMu.Lock()
		readArtifacts := m.reconcileArtifacts
		if keep {
			readArtifacts = m.readArtifacts
		}
		artifacts := len(readArtifacts(filepath.Join(dir, artifactsDir)))
		s.artifactMu.Unlock()
		m.mu.Lock()
		s.uploads, s.artifacts = uploads, artifacts
		m.mu.Unlock()
	}
}

// orphanUploadRoot holds the upload folders of Threads that are not in this
// database. Their records are apart too (store.Records.IsolateOrphans). It is
// empty when there are none, unless create is set.
func (m *Manager) orphanUploadRoot(create bool) (string, error) {
	r := m.store.Records()
	if r == nil {
		return "", nil
	}
	id, err := r.OrphanID(create)
	if err != nil || id == "" {
		return "", err
	}
	return filepath.Join(m.configDir(), "orphan-uploads", id), nil
}

// returnOrphanUploads brings back the folders of Threads that are in the store
// again.
func (m *Manager) returnOrphanUploads() {
	root, err := m.orphanUploadRoot(false)
	if err != nil {
		log.Warn("could not look for the uploads of returned threads", "error", err)
	}
	if err != nil || root == "" {
		return
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, e := range entries {
		m.mu.Lock()
		s := m.sessions[e.Name()]
		m.mu.Unlock()
		if s == nil {
			continue
		}
		err := privateDirs(m.uploadRoot())
		if err == nil {
			err = os.Rename(filepath.Join(root, e.Name()), m.taskUploadDir(s.id))
		}
		if err != nil {
			log.Warn("could not bring back the uploads of a thread", "thread", s.id, "error", err)
		}
	}
}

func (m *Manager) readUploads(dir string) map[string]*upload {
	out := map[string]*upload{}
	files, err := os.ReadDir(dir)
	if err != nil {
		log.Warn("read web attachments failed", "dir", dir, "error", err)
		return out
	}
	for _, f := range files {
		id, ok := strings.CutSuffix(f.Name(), ".json")
		if m.store.Records() != nil {
			id, ok = f.Name(), true
		}
		if !ok || !validRequestID(id) {
			continue
		}
		data, err := m.store.Records().Read(filepath.Join(dir, id+".json")) // #nosec G304 -- UAM's own directory; the name matched a UUID.
		var u upload
		if err != nil || json.Unmarshal(data, &u) != nil || u.ID != id {
			continue
		}
		if info, err := os.Lstat(filepath.Join(dir, id)); err != nil || !info.Mode().IsRegular() {
			continue
		}
		out[id] = &u
	}
	return out
}
