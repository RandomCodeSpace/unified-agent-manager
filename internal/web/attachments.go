package web

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Upload limits, checked before anything reaches a provider.
const (
	maxAttachments = 5
	maxImageBytes  = 3 << 20
	maxPDFBytes    = 10 << 20
	maxTextBytes   = maxUploadBytes
	// largeTextBytes is the text upload size above which the agent gets the
	// file's path to read in parts instead of the text inline: the same 8 KiB
	// as the tool output cap.
	largeTextBytes = 8 << 10
	// maxUploadBytes caps the upload route's body; the other routes keep
	// maxBodyBytes.
	maxUploadBytes = maxPDFBytes
	// uploadExpiry is how long an upload no prompt used is kept.
	uploadExpiry  = 24 * time.Hour
	sweepInterval = time.Hour
	uploadsDir    = agentapi.UploadsDir
	mimePDF       = "application/pdf"
	mimeText      = "text/plain"
	// mimeFile is any upload that is not an image, a PDF or text: the agent
	// gets its path, to read with whatever tools the host has.
	mimeFile = "application/octet-stream"
	// Limits for the images tools return, kept beside the uploads.
	maxToolImageBytes = 5 << 20
	// maxFileNameBytes is the longest file name the usual file systems take.
	maxFileNameBytes = 255
)

// maxToolImageTotal bounds the disk the tool images of one agent take, the
// Task's main agent or each subagent, however many there are; a variable so a
// test can lower it.
var maxToolImageTotal int64 = 500 << 20

var imageTypes = []string{"image/png", "image/jpeg", "image/gif", "image/webp"}

// upload is one stored attachment of a Task: <id> holds the bytes and
// <id>.json this record, in the Task's directory under uploadsDir.
type upload struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	MIME      string    `json:"mime"`
	Size      int64     `json:"size"`
	SHA256    string    `json:"sha256"`
	CreatedAt time.Time `json:"created_at"`
	// UsedAt is set once a prompt carrying it was accepted, or may have
	// been; a used upload lives as long as its Task.
	UsedAt time.Time `json:"used_at,omitzero"`
	// Tool marks an image a tool's result returned rather than an upload.
	// It lives as long as its Task and is never a prompt attachment.
	Tool bool `json:"tool,omitempty"`
	// Agent is the subagent whose tool returned it, "" for the main agent;
	// each has its own maxToolImageTotal.
	Agent string `json:"agent,omitempty"`
	// sending counts the sends in flight that carry it, and unsaved marks a
	// use its record does not show yet. Neither is stored; Manager.mu guards
	// both.
	sending int
	unsaved bool
}

// kept reports whether the upload stays without a queued prompt: a tool
// image, one a prompt used, or one a send carries right now.
func (u *upload) kept() bool { return u.Tool || !u.UsedAt.IsZero() || u.sending > 0 }

func (u *upload) info() agentapi.Attachment {
	return agentapi.Attachment{ID: u.ID, Name: u.Name, MIME: u.MIME, Size: u.Size}
}

func isImage(mime string) bool { return slices.Contains(imageTypes, mime) }

// uploadRoot is where uploads live: next to sessions.json, never in a
// project directory.
func (m *Manager) uploadRoot() string {
	return filepath.Join(filepath.Dir(m.store.Path()), uploadsDir)
}

// taskUploadDir is a Task's directory under uploadRoot. Task ids are UUIDs
// uam generates; cleaning the id as a rooted path first keeps any other value
// inside uploadRoot too.
func (m *Manager) taskUploadDir(taskID string) string {
	return filepath.Join(m.uploadRoot(), filepath.Clean("/"+taskID))
}

// oldCardsFile holds the cards that agents drew until 2026-12-24. uam does not
// read it, but an older uam does.
const oldCardsFile = "surfaces.json"

// threadFiles are the files and folders a Thread keeps in its upload
// directory beside its uploads; a branch gets a copy of each, so a new one
// belongs here. Delete and a failed import remove the whole directory.
var threadFiles = []string{oldCardsFile, charts.Dir, asidesFile, todosFile, turnTodosFile, turnChangesFile, planReviewsFile}

// sniff returns the MIME type UAM stores and sends for data, from the bytes
// alone: png, jpeg, gif, webp, PDF, or UTF-8 text without a NUL byte, sent
// as text/plain. Everything else, SVG included, is mimeFile.
func sniff(data []byte) (string, error) {
	if len(data) == 0 {
		return "", newError(http.StatusBadRequest, "the file is empty")
	}
	detected := http.DetectContentType(data)
	switch {
	case isImage(detected):
		if len(data) > maxImageBytes {
			return "", newError(http.StatusRequestEntityTooLarge, "images can be at most 3 MiB")
		}
		return detected, nil
	case detected == mimePDF && bytes.HasPrefix(data, []byte("%PDF-")):
		if len(data) > maxPDFBytes {
			return "", newError(http.StatusRequestEntityTooLarge, "PDF files can be at most 10 MiB")
		}
		return mimePDF, nil
	// Any other UTF-8 without a NUL is text, whatever DetectContentType makes
	// of its first bytes (a note starting "BM" or "ID3", or one with an escape).
	case bytes.IndexByte(data, 0) < 0 && utf8.Valid(data) && !svgRoot(data):
		if len(data) > maxTextBytes {
			return "", newError(http.StatusRequestEntityTooLarge, "text files can be at most 10 MiB")
		}
		return mimeText, nil
	}
	if len(data) > maxUploadBytes {
		return "", newError(http.StatusRequestEntityTooLarge, "attachments can be at most 10 MiB")
	}
	return mimeFile, nil
}

// svgRoot reports whether the document's first element is <svg>, after an
// optional byte order mark, XML declaration, doctype and comments.
func svgRoot(data []byte) bool {
	rest := bytes.TrimPrefix(data[:min(len(data), 64<<10)], []byte("\xef\xbb\xbf"))
	for {
		rest = bytes.TrimLeft(rest, " \t\r\n")
		var end []byte
		switch {
		case bytes.HasPrefix(rest, []byte("<?")):
			end = []byte("?>")
		case bytes.HasPrefix(rest, []byte("<!--")):
			end = []byte("-->")
		case bytes.HasPrefix(rest, []byte("<!")):
			end = []byte(">")
		default:
			return len(rest) >= 4 && bytes.EqualFold(rest[:4], []byte("<svg"))
		}
		i := bytes.Index(rest, end)
		if i < 0 {
			return false
		}
		rest = rest[i+len(end):]
	}
}

// cleanUploadName keeps a file's base name, made safe to show.
func cleanUploadName(name string) string {
	if i := strings.LastIndexAny(name, `/\`); i >= 0 {
		name = name[i+1:]
	}
	name = clipRunes(strings.TrimSpace(displaytext.Sanitize(name)), maxNameRunes)
	if name == "" || name == "." || name == ".." {
		return "attachment"
	}
	return name
}

// mediaAllowed applies the model's gate to one upload. A model without a
// reported gate accepts every type UAM accepts. Text and other files are
// never gated: the model does not receive the latter, the agent reads them.
func mediaAllowed(model string, media *agentapi.Media, mime string) error {
	if media == nil || mime == mimeText || mime == mimeFile {
		return nil
	}
	label := cmpName(model)
	switch {
	case mime == mimePDF && !media.PDF:
		return newError(http.StatusBadRequest, "%s does not accept PDF files", label)
	case isImage(mime) && !media.Images:
		return newError(http.StatusBadRequest, "%s does not accept images", label)
	case len(media.Types) > 0 && !slices.Contains(media.Types, mime):
		return newError(http.StatusBadRequest, "%s does not accept %s files", label, mime)
	}
	return nil
}

func cmpName(model string) string {
	if model == "" {
		return "the default model"
	}
	return "model " + model
}

// Upload stores one file for the Task and returns its record. The type is
// sniffed from the bytes, and images and PDFs must pass the Task's model
// gate.
func (m *Manager) Upload(id, name string, data []byte) (agentapi.Attachment, error) {
	return m.upload(id, name, data, nil)
}

// A draft may target a queued model without changing the running turn.
func (m *Manager) upload(id, name string, data []byte, selectedModel *string) (agentapi.Attachment, error) {
	s, err := m.lookup(id)
	if err != nil {
		return agentapi.Attachment{}, err
	}
	mime, err := sniff(data)
	if err != nil {
		return agentapi.Attachment{}, err
	}
	m.mu.Lock()
	model := s.model
	if selectedModel != nil {
		model = *selectedModel
	}
	switch {
	case s.removed:
		err = newError(http.StatusNotFound, msgSessionNotFound)
	case m.closed:
		err = errShuttingDown
	case selectedModel != nil && (model == "" || m.modelLocked(s.provider, model).ID == ""):
		err = newError(http.StatusBadRequest, "model must be an offered model ID")
	default:
		// A settled Thread takes a draft's files: its next prompt can reopen it.
		if err = s.readOnlyLocked(); err == nil || s.stage == StageSettled {
			err = mediaAllowed(model, m.modelLocked(s.provider, model).Media, mime)
		}
	}
	m.mu.Unlock()
	if err != nil {
		return agentapi.Attachment{}, err
	}
	uid, err := newUUID()
	if err != nil {
		return agentapi.Attachment{}, fmt.Errorf("generate attachment id: %w", err)
	}
	sum := sha256.Sum256(data)
	u := &upload{ID: uid, Name: cleanUploadName(name), MIME: mime, Size: int64(len(data)), SHA256: hex.EncodeToString(sum[:]), CreatedAt: m.now()}
	if err := m.storeUpload(s, u, data); err != nil {
		if errors.Is(err, errTaskRemoved) {
			return agentapi.Attachment{}, newError(http.StatusNotFound, msgSessionNotFound)
		}
		return agentapi.Attachment{}, fmt.Errorf("store attachment: %w", err)
	}
	m.sweepUploads()
	return u.info(), nil
}

// errTaskRemoved reports a Task deleted while one of its files was stored.
var errTaskRemoved = errors.New("thread removed")

// storeUpload writes an upload or tool image and records it on the Task. A
// Task deleted meanwhile keeps nothing: the file goes with it, and the error
// is errTaskRemoved.
func (m *Manager) storeUpload(s *webSession, u *upload, data []byte) error {
	dir := m.taskUploadDir(s.id)
	if err := m.writeUpload(m.uploadRoot(), dir, u, data); err != nil {
		return err
	}
	m.mu.Lock()
	removed := s.removed
	if !removed {
		if s.uploads == nil {
			s.uploads = map[string]*upload{}
		}
		s.uploads[u.ID] = u
	}
	m.mu.Unlock()
	if removed {
		m.removeUploads(dir)
		return errTaskRemoved
	}
	return nil
}

// writeUpload stores data and its record owner-only: 0700 directories and
// 0600 files.
func (m *Manager) writeUpload(root, dir string, u *upload, data []byte) error {
	if err := privateDirs(root, dir); err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(dir, u.ID), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) // #nosec G304 -- dir is UAM's; the ID is a generated UUID.
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if err = errors.Join(err, f.Close()); err == nil {
		if m.store.Records() != nil {
			err = atomicfile.SyncDir(dir)
		}
		if err == nil {
			err = m.writeUploadRecord(dir, u)
		}
	}
	if err != nil {
		// Nothing lists a file without a whole record, so nothing would
		// reclaim what is left of this one.
		for _, name := range []string{u.ID, u.ID + ".json"} {
			_ = os.Remove(filepath.Join(dir, name))
		}
	}
	return err
}

// privateDirs makes each of dirs, in order, an owner-only (0700) directory.
func privateDirs(dirs ...string) error {
	for _, d := range dirs {
		if err := os.Mkdir(d, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
			return err
		}
		if info, err := os.Lstat(d); err != nil || !info.IsDir() {
			return fmt.Errorf("%s is not a directory", d)
		}
		if err := os.Chmod(d, 0o700); err != nil { // #nosec G302 -- owner-only directory; needs the execute bit.
			return err
		}
	}
	return nil
}

// writeUploadRecord replaces <id>.json atomically. Its directory sync also
// keeps the name of the upload written beside it.
func (m *Manager) writeUploadRecord(dir string, u *upload) error {
	data, err := json.Marshal(u)
	if err != nil {
		return err
	}
	return m.store.Records().Write(filepath.Join(dir, u.ID+".json"), ".record-*", data)
}

func (m *Manager) writePrivateJSON(root, path string, v any) error {
	return feature.WriteRecord(m.store.Records(), root, path, v)
}

func (m *Manager) removeUploads(dir string) {
	if err := m.store.Records().Delete(dir); err != nil {
		log.Warn("remove attachment records failed", "dir", dir, "error", err)
		return
	}
	if err := os.RemoveAll(dir); err != nil {
		log.Warn("remove web attachments failed", "dir", dir, "error", err)
	}
}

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

// sweepUploads deletes uploads that no prompt used within uploadExpiry. An
// upload a queued prompt carries, or a send in flight, is in use. It also
// writes again the records markUsed could not. During a backup or restore it
// leaves all to the next sweep.
func (m *Manager) sweepUploads() {
	done, err := m.beginChange()
	if err != nil {
		return
	}
	defer done()
	cutoff := m.now().Add(-uploadExpiry)
	type expired struct{ dir, id string }
	var gone []expired
	unsaved := map[*webSession][]upload{}
	m.mu.Lock()
	for _, s := range m.sessions {
		for id, u := range s.uploads {
			if u.unsaved {
				unsaved[s] = append(unsaved[s], *u)
			}
			if u.kept() || !u.CreatedAt.Before(cutoff) || s.queuedUpload(id) {
				continue
			}
			delete(s.uploads, id)
			gone = append(gone, expired{m.taskUploadDir(s.id), id})
		}
	}
	m.mu.Unlock()
	for s, used := range unsaved {
		m.recordUsed(s, used)
	}
	for _, e := range gone {
		if err := m.store.Records().Delete(filepath.Join(e.dir, e.id+".json")); err != nil {
			log.Warn("delete upload metadata failed; its file stays", "error", err)
			continue
		}
		for _, name := range []string{e.id, e.id + ".json", e.id + ".d"} {
			if err := os.RemoveAll(filepath.Join(e.dir, name)); err != nil {
				log.Warn("remove expired web attachment failed", "error", err)
			}
		}
	}
}

// queuedUpload reports whether a queued prompt carries the upload: one that
// waits, the head a drain took and has not sent yet, or one a stop left
// undecided. While a removal is saved each upload can be of the one that is
// then back (removeQueued).
func (s *webSession) queuedUpload(id string) bool {
	carries := func(q QueuedPrompt) bool {
		return slices.ContainsFunc(q.Attachments, func(a agentapi.Attachment) bool { return a.ID == id })
	}
	return s.queue.saves > 0 || s.queue.sending != nil && carries(*s.queue.sending) || s.sends.unconfirmed != nil && carries(s.sends.unconfirmed.QueuedPrompt) || slices.ContainsFunc(s.queue.prompts, carries)
}

// holdUploadsLocked keeps uploads from the sweep while a send carries them:
// from its check until markUsed, or until it fails. The returned func ends
// the hold, and takes Manager.mu to do it.
func (m *Manager) holdUploadsLocked(uploads []*upload) func() {
	for _, u := range uploads {
		u.sending++
	}
	return func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		for _, u := range uploads {
			u.sending--
		}
	}
}

// sweepLoop expires unused uploads, settles merged and quiet Tasks, drops idle
// read-only transcripts, closes idle conversations, runs the settle check and
// copies UAM's state daily while the service runs.
func (m *Manager) sweepLoop() {
	t := time.NewTicker(sweepInterval)
	defer t.Stop()
	h := time.NewTicker(historySweep)
	defer h.Stop()
	// Soon after a start too: a service that restarts often would never reach
	// the hourly one.
	first := time.After(historySweep)
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-first:
			m.copyStateDaily()
		case <-t.C:
			m.copyStateDaily()
			m.sweepUploads()
			m.kickFinishedWork()
		case <-h.C:
			m.sweepMinute()
		}
	}
}

// kickFinishedWork settles merged and quiet Threads and removes the branches
// and worktrees of merged work, here and on origin, beside sweepLoop: a Git host
// that does not answer holds nothing else up. One at a time.
func (m *Manager) kickFinishedWork() {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	m.wg.Go(func() {
		defer log.Recover("finished work", &m.mu)
		if !m.worktrees.sweeping.TryLock() {
			return
		}
		defer m.worktrees.sweeping.Unlock()
		// Merged work first: its branch goes too, which the quiet-week
		// settle would keep.
		m.settleMerged()
		m.autoSettle()
		m.removeLandedBranches()
		m.findRemotes()
		m.deleteRemoteBranches()
	})
}

// sweepMinute is what sweepLoop does every minute.
func (m *Manager) sweepMinute() {
	m.evictHistories()
	m.closeIdleConversations()
	m.settleCheckTick()
	// The line starts at each event; a place forgotten there costs a minute.
	m.mu.Lock()
	m.lineUsed = true
	m.startWaitingLocked()
	m.mu.Unlock()
	// Only stats each No Project Thread's folder, so it runs every minute.
	m.sweepScratch()
}

// checkUploadsLocked resolves a prompt's upload IDs for the Task: at most
// maxAttachments, each stored for this Task, of a type the model takes. The
// catalog also has a number of images for a prompt (max_prompt_images), often 1.
// It is no limit: models take more, and the runtime leaves images out and says
// so when a provider refuses them.
func (m *Manager) checkUploadsLocked(s *webSession, ids []string) ([]*upload, error) {
	return m.checkUploadsForModelLocked(s, ids, s.model)
}

func (m *Manager) checkUploadsForModelLocked(s *webSession, ids []string, model string) ([]*upload, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	var out []*upload
	for _, id := range ids {
		if slices.ContainsFunc(out, func(u *upload) bool { return u.ID == id }) {
			continue
		}
		u := s.uploads[id]
		if u == nil || u.Tool {
			return nil, newError(http.StatusBadRequest, "attachment %q is not an upload of this thread", clipRunes(displaytext.Sanitize(id), maxDetailRunes))
		}
		out = append(out, u)
	}
	if len(out) > maxAttachments {
		return nil, newError(http.StatusBadRequest, "a prompt can carry at most %d attachments", maxAttachments)
	}
	media := m.modelLocked(s.provider, model).Media
	for _, u := range out {
		if err := mediaAllowed(model, media, u.MIME); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func uploadInfos(uploads []*upload) []agentapi.Attachment {
	if len(uploads) == 0 {
		return nil
	}
	out := make([]agentapi.Attachment, 0, len(uploads))
	for _, u := range uploads {
		out = append(out, u.info())
	}
	return out
}

// readBlobs reads the uploads' bytes for sending.
func (m *Manager) readBlobs(taskID string, uploads []*upload) ([]agentapi.Blob, error) {
	var out []agentapi.Blob
	for _, u := range uploads {
		data, err := os.ReadFile(filepath.Join(m.taskUploadDir(taskID), u.ID)) // #nosec G304 -- UAM's own directory; the ID is a stored UUID.
		if err != nil || int64(len(data)) != u.Size {
			return nil, newError(http.StatusConflict, "attachment %s is no longer stored", u.Name)
		}
		b := agentapi.Blob{Name: u.Name, MIME: u.MIME, Data: data}
		if u.MIME == mimePDF || u.MIME == mimeFile || (u.MIME == mimeText && u.Size > largeTextBytes) {
			if b.Path, err = namedCopy(m.taskUploadDir(taskID), u, data); err != nil {
				log.Warn("name web attachment failed", "thread", taskID, "error", err)
				// Without its path the agent has nothing to read, and the bytes are no use to a model inline.
				if u.MIME == mimeFile {
					return nil, newError(http.StatusConflict, "attachment %s could not be prepared for the agent", u.Name)
				}
			}
		}
		out = append(out, b)
	}
	return out, nil
}

// countLargeText counts what a prompt does with text over largeTextBytes: a
// text attachment handed over as a path, or the prompt's own text sent
// inline, as a paste kept as text is.
func (m *Manager) countLargeText(text string, uploads []*upload) {
	for _, u := range uploads {
		if u.MIME == mimeText && u.Size > largeTextBytes {
			m.count("large_text_files")
		}
	}
	if len(text) > largeTextBytes {
		m.count("large_prompt_text")
	}
}

// namedCopy links an upload to <id>.d/<name> beside it and returns that
// absolute path. A PDF's name ends in .pdf and a text file's does not:
// Copilot passes a PDF to the model only as a file it reads, recognised by
// its name, or failing that gives the agent the path, which inline bytes do
// not have. A text file it lists by path and line count, for the agent to
// read in parts. Any other file keeps its name, for the agent's tools.
func namedCopy(dir string, u *upload, data []byte) (string, error) {
	dir, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "", err
	}
	defer func() { _ = root.Close() }()
	name := u.Name
	switch isPDF := strings.EqualFold(filepath.Ext(name), ".pdf"); {
	case u.MIME == mimePDF && !isPDF:
		name += ".pdf"
	case u.MIME != mimePDF && isPDF:
		name += ".txt"
	}
	name = clipFileName(name)
	sub := u.ID + ".d"
	if err := root.MkdirAll(sub, 0o700); err != nil {
		return "", err
	}
	rel := filepath.Join(sub, name)
	if info, err := root.Lstat(rel); err == nil && info.Mode().IsRegular() && info.Size() == u.Size {
		return filepath.Join(dir, rel), nil
	}
	// Another reader may have linked the upload since Lstat. Never open
	// that name for writing, even when hard links are unavailable.
	tmp := filepath.Join(sub, ".copy-"+rand.Text())
	if err := root.Link(u.ID, tmp); err != nil {
		f, err := root.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			return "", err
		}
		_, err = f.Write(data)
		if err = errors.Join(err, f.Close()); err != nil {
			_ = root.Remove(tmp)
			return "", err
		}
	}
	// Renaming two links to the same inode can succeed without moving tmp.
	defer func() { _ = root.Remove(tmp) }()
	if err := root.Rename(tmp, rel); err != nil {
		return "", err
	}
	return filepath.Join(dir, rel), nil
}

// clipFileName cuts name to maxFileNameBytes on a rune boundary and keeps its
// extension: an upload's name is clipped in characters, which can be 4 bytes
// each.
func clipFileName(name string) string {
	if len(name) <= maxFileNameBytes {
		return name
	}
	ext := filepath.Ext(name)
	if len(ext) > maxFileNameBytes/2 {
		ext = ""
	}
	cut := maxFileNameBytes - len(ext)
	for cut > 0 && !utf8.RuneStart(name[cut]) {
		cut--
	}
	return name[:cut] + ext
}

// markUsed keeps uploads a prompt carried for as long as the Task exists.
func (m *Manager) markUsed(s *webSession, uploads []*upload) {
	now := m.now()
	var changed []upload
	m.mu.Lock()
	for _, u := range uploads {
		if cur := s.uploads[u.ID]; cur != nil && cur.UsedAt.IsZero() {
			cur.UsedAt = now
			changed = append(changed, *cur)
		}
	}
	m.mu.Unlock()
	m.recordUsed(s, changed)
}

// recordUsed writes the records of uploads marked used, trying each twice.
// One that still fails stays unsaved: used here but not on disk, where a
// restart would expire it under the transcript that shows it, so each sweep
// writes it again.
func (m *Manager) recordUsed(s *webSession, used []upload) {
	dir := m.taskUploadDir(s.id)
	for i := range used {
		u := &used[i]
		err := m.writeUploadRecord(dir, u)
		if err != nil {
			err = m.writeUploadRecord(dir, u)
		}
		if err == nil && !u.unsaved {
			continue
		}
		if err != nil {
			log.Warn("record web attachment use failed", "thread", s.id, "error", err)
		}
		m.mu.Lock()
		if cur := s.uploads[u.ID]; cur != nil {
			cur.unsaved = err != nil
		}
		m.mu.Unlock()
	}
}

// linkUploadsLocked gives a user item's attachments the ID and type of the
// stored copy with the same content, so browsers can show it after a reload.
// The type is the sniffed one: a provider reports a named copy by its name.
// A copy that is kept comes before an unused duplicate, which expires.
func (s *webSession) linkUploadsLocked(it *agentapi.Item) {
	for i := range it.Attachments {
		a := &it.Attachments[i]
		if a.ID != "" || a.SHA256 == "" {
			continue
		}
		var match *upload
		for _, u := range s.uploads {
			if u.SHA256 == a.SHA256 && (match == nil || !match.kept() && u.kept()) {
				match = u
			}
		}
		if match != nil {
			a.ID, a.Size, a.MIME = match.ID, match.Size, match.MIME
		}
	}
}

// keepImages stores a tool item's images with its Task and replaces each
// with its stored copy: ID, sniffed type, size and name, without the bytes.
// An image this Task already keeps, by SHA-256, is not stored again, and an
// image without bytes is found that way only. The rest are dropped, and
// ImagesNote says why. It writes files, so it runs without Manager.mu.
func (m *Manager) keepImages(s *webSession, it *agentapi.Item) {
	if len(it.Images) == 0 {
		return
	}
	s.imageMu.Lock()
	defer s.imageMu.Unlock()
	var kept []agentapi.Image
	var reasons []string
	dropped := 0
	for _, img := range it.Images {
		u, reason := m.keepImage(s, img, it.AgentID)
		if u == nil {
			dropped++
			if !slices.Contains(reasons, reason) {
				reasons = append(reasons, reason)
			}
			continue
		}
		if !slices.ContainsFunc(kept, func(k agentapi.Image) bool { return k.ID == u.ID }) {
			kept = append(kept, agentapi.Image{ID: u.ID, MIME: u.MIME, Size: u.Size, Name: u.Name, SHA256: u.SHA256})
		}
	}
	it.Images, it.ImagesNote = kept, ""
	if dropped > 0 {
		it.ImagesNote = imagesNote(dropped, strings.Join(reasons, "; "))
	}
}

// imagesNote says how many of a tool item's images were left out, and why.
func imagesNote(dropped int, why string) string {
	noun := "images"
	if dropped == 1 {
		noun = "image"
	}
	return fmt.Sprintf("%d %s not kept: %s", dropped, noun, why)
}

// keepImage returns the stored copy of one tool image, storing it when the
// Task has none, or the reason it is not kept.
func (m *Manager) keepImage(s *webSession, img agentapi.Image, agent string) (*upload, string) {
	digest, mime := strings.ToLower(img.SHA256), ""
	if len(img.Data) > 0 {
		if len(img.Data) > maxToolImageBytes {
			return nil, "over 5 MiB"
		}
		if mime = http.DetectContentType(img.Data); !isImage(mime) {
			return nil, "not a png, jpeg, gif or webp image"
		}
		sum := sha256.Sum256(img.Data)
		digest = hex.EncodeToString(sum[:])
	}
	m.mu.Lock()
	stored, used := s.toolImageLocked(digest, agent)
	removed := s.removed
	m.mu.Unlock()
	switch {
	case removed:
		return nil, "the thread was deleted"
	case stored != nil:
		return stored, ""
	case len(img.Data) == 0:
		return nil, "the provider did not record its bytes"
	case used+int64(len(img.Data)) > maxToolImageTotal:
		who := "a thread"
		if agent != "" {
			who = "a subagent"
		}
		return nil, fmt.Sprintf("%s keeps at most %d MiB of images", who, maxToolImageTotal>>20)
	}
	id, err := newUUID()
	if err != nil {
		return nil, "could not be stored"
	}
	u := &upload{ID: id, MIME: mime, Size: int64(len(img.Data)), SHA256: digest, CreatedAt: m.now(), Tool: true, Agent: agent}
	if img.Name != "" {
		u.Name = cleanUploadName(img.Name)
	}
	if err := m.storeUpload(s, u, img.Data); err != nil {
		if errors.Is(err, errTaskRemoved) {
			return nil, "the thread was deleted"
		}
		log.Warn("store tool image failed", "thread", s.id, "error", err)
		return nil, "could not be stored"
	}
	return u, ""
}

// toolImageLocked returns the Task's stored tool image with this digest, if
// any, and how many bytes of tool images the agent (main or a subagent) keeps.
func (s *webSession) toolImageLocked(digest, agent string) (*upload, int64) {
	var match *upload
	var used int64
	for _, u := range s.uploads {
		if !u.Tool {
			continue
		}
		if u.Agent == agent {
			used += u.Size
		}
		if digest != "" && u.SHA256 == digest {
			match = u
		}
	}
	return match, used
}

// Attachment returns one stored upload of a Task and its bytes.
func (m *Manager) Attachment(id, attachmentID string) (agentapi.Attachment, []byte, time.Time, error) {
	s, err := m.lookup(id)
	if err != nil {
		return agentapi.Attachment{}, nil, time.Time{}, err
	}
	m.mu.Lock()
	var u upload
	cur := s.uploads[attachmentID]
	if cur != nil {
		u = *cur
	}
	m.mu.Unlock()
	if cur == nil {
		return agentapi.Attachment{}, nil, time.Time{}, newError(http.StatusNotFound, "attachment not found")
	}
	blobs, err := m.readBlobs(s.id, []*upload{&u})
	if err != nil {
		return agentapi.Attachment{}, nil, time.Time{}, newError(http.StatusNotFound, "attachment not found")
	}
	return u.info(), blobs[0].Data, u.CreatedAt, nil
}

// handleUpload stores the request body as one attachment named by the name
// query parameter.
func (s *Server) handleUpload(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(r.Body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "attachments can be at most 10 MiB")
			return
		}
		if errors.Is(err, errUploadStopped) || errors.Is(err, errUploadSignIn) {
			writeFailure(w, err)
			return
		}
		writeError(w, http.StatusBadRequest, "could not read the upload")
		return
	}
	var model *string
	if r.URL.Query().Has("model") {
		value := r.URL.Query().Get("model")
		model = &value
	}
	respond(w, http.StatusCreated)(s.m.upload(r.PathValue("id"), r.URL.Query().Get("name"), data, model))
}

// handleAttachment serves a stored upload with the type UAM sniffed, never
// as HTML. Images are shown inline; other files download.
func (s *Server) handleAttachment(w http.ResponseWriter, r *http.Request) {
	att, data, modified, err := s.m.Attachment(r.PathValue("id"), r.PathValue("attachment_id"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	h := w.Header()
	contentType, disposition := att.MIME, "attachment"
	if att.MIME == mimeText {
		contentType = "text/plain; charset=utf-8"
	}
	if isImage(att.MIME) && r.URL.Query().Get("download") != "1" {
		disposition = "inline"
	}
	h.Set(headerContentType, contentType)
	h.Set(headerContentTypeOptions, "nosniff")
	// A tool image may have no name.
	if value := mime.FormatMediaType(disposition, map[string]string{"filename": att.Name}); value != "" && att.Name != "" {
		h.Set(headerContentDisposition, value)
	} else {
		h.Set(headerContentDisposition, disposition)
	}
	http.ServeContent(w, r, "", modified, bytes.NewReader(data))
}
