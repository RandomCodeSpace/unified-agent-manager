package web

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// backupTries is how many wrong passphrases a backup takes.
const backupTries = 5

type triesError struct{ left int }

func (e *triesError) Error() string {
	if e.left == 0 {
		return "no tries are left for this backup's passphrase; import without keys and tokens"
	}
	return "the passphrase does not open the keys and tokens"
}

// triesFileName is the file in the backups folder that keeps the tries
// left, so a restart does not reset them.
const triesFileName = "tries.json"

// triesKey names the keys and tokens an archive seals, whatever upload of
// it holds them: the SHA-256 of its secrets.enc.
func triesKey(a *backup.Archive) string {
	h := sha256.Sum256(a.Secrets)
	return hex.EncodeToString(h[:])
}

// triesLocked is the tries left by key, read from the backups folder the
// first time. A file it cannot read is an error, never a reset. The
// caller holds triesMu.
func (m *Manager) triesLocked() (map[string]int, error) {
	if m.backups.tries != nil {
		return m.backups.tries, nil
	}
	var tries map[string]int
	data, err := os.ReadFile(filepath.Join(m.configDir(), backup.DirName, triesFileName)) // #nosec G304 -- the service's own backups folder.
	if err == nil {
		err = json.Unmarshal(data, &tries)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("read the passphrase tries: %w", err)
	}
	if tries == nil {
		tries = map[string]int{}
	}
	m.backups.tries = tries
	return tries, nil
}

// saveTriesLocked keeps the tries left in the backups folder. The caller
// holds triesMu.
func (m *Manager) saveTriesLocked() error {
	dir, err := m.backupsDir()
	if err != nil {
		return err
	}
	data, err := json.Marshal(m.backups.tries)
	if err != nil {
		return err
	}
	return atomicfile.Write(filepath.Join(dir, triesFileName), "."+triesFileName+".tmp-*", data)
}

// triesLeftLocked is how many wrong passphrases the keys of key still
// take. The caller holds triesMu.
func (m *Manager) triesLeftLocked(key string) (int, error) {
	tries, err := m.triesLocked()
	if err != nil {
		return 0, err
	}
	if left, ok := tries[key]; ok {
		return left, nil
	}
	return backupTries, nil
}

// takeTry takes one try at key's passphrase, refused when none is left or
// the try cannot be kept.
func (m *Manager) takeTry(key string) error {
	m.backups.triesMu.Lock()
	defer m.backups.triesMu.Unlock()
	left, err := m.triesLeftLocked(key)
	switch {
	case err != nil:
		return err
	case left == 0:
		return &triesError{0}
	}
	m.backups.tries[key] = left - 1
	if err := m.saveTriesLocked(); err != nil {
		m.setTriesLocked(key, left)
		return err
	}
	return nil
}

// setTriesLocked sets the tries left for key; a full count needs no entry.
// The caller holds triesMu.
func (m *Manager) setTriesLocked(key string, left int) {
	if left >= backupTries {
		delete(m.backups.tries, key)
	} else {
		m.backups.tries[key] = left
	}
}

// giveTry gives back a try that did not meet a wrong passphrase.
func (m *Manager) giveTry(key string) {
	m.backups.triesMu.Lock()
	defer m.backups.triesMu.Unlock()
	// takeTry read the tries, so this read cannot fail.
	left, _ := m.triesLeftLocked(key)
	m.setTriesLocked(key, left+1)
	if err := m.saveTriesLocked(); err != nil {
		log.Warn("save the passphrase tries failed", "error", err)
	}
}

// unlockSecrets opens a's secrets with passphrase. A try is taken before
// the key is derived, so attempts at once cannot pass the limit, and given
// back unless the passphrase was wrong.
func (m *Manager) unlockSecrets(a *backup.Archive, passphrase string) ([]byte, error) {
	key := triesKey(a)
	if err := m.takeTry(key); err != nil {
		return nil, err
	}
	plain, err := a.OpenSecrets(passphrase)
	if errors.Is(err, backup.ErrWrongPassphrase) {
		m.backups.triesMu.Lock()
		defer m.backups.triesMu.Unlock()
		left, _ := m.triesLeftLocked(key)
		return nil, &triesError{left}
	}
	m.giveTry(key)
	return plain, err
}
