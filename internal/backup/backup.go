// Package backup writes and reads UAM backups: a .tar.gz whose first entry,
// manifest.json, lists every other entry with its size and SHA-256, and an
// optional secrets.enc sealed with a passphrase.
package backup

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Format is the archive format this package writes and reads.
const Format = 1

// Entry names outside the content trees.
const (
	ManifestName = "manifest.json"
	SecretsName  = "secrets.enc"
)

// Content trees: UAM's config folder and the Copilot CLI's home.
const (
	UAMTree     = "uam/"
	CopilotTree = "copilot/"
)

// Manifest secrets values.
const (
	SecretsNone      = "none"
	SecretsEncrypted = "encrypted"
)

// Caps on an archive read: the total of its entries' sizes and their count.
const (
	MaxTotalBytes int64 = 4 << 30
	MaxEntries          = 100_000
	// maxManifestBytes and maxSecretsBytes cap the two entries read whole.
	maxManifestBytes int64 = 64 << 20
	maxSecretsBytes  int64 = 16 << 20
)

// Manifest describes an archive. Entries list every entry but the manifest
// and secrets.enc, which the manifest's bytes authenticate.
type Manifest struct {
	Format            int       `json:"format"`
	MadeAt            time.Time `json:"made_at"`
	UAMVersion        string    `json:"uam_version"`
	CopilotCLIVersion string    `json:"copilot_cli_version"`
	// SchemaVersion is the schema of the archive's sessions.json; a newer
	// one than this UAM reads cannot be restored.
	SchemaVersion int       `json:"schema_version"`
	Machine       Machine   `json:"machine"`
	Counts        Counts    `json:"counts"`
	Projects      []Project `json:"projects"`
	Entries       []Entry   `json:"entries"`
	Secrets       string    `json:"secrets"`
	UsageDetail   bool      `json:"usage_detail"`
}

// Machine is where the backup was made.
type Machine struct {
	Home      string `json:"home"`
	ConfigDir string `json:"config_dir"`
}

// Counts are what a backup holds.
type Counts struct {
	Projects int `json:"projects"`
	Threads  int `json:"threads"`
	Routines int `json:"routines"`
}

// Project is a Project a restore can point at another folder.
type Project struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Dir       string `json:"dir"`
	GitRemote string `json:"git_remote,omitempty"`
}

// Entry is one file of the archive.
type Entry struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

// validName reports whether name can be an entry under one of the content
// trees: a clean, relative, slash-separated path without control
// characters, backslashes or dot segments.
func validName(name string) bool {
	if !strings.HasPrefix(name, UAMTree) && !strings.HasPrefix(name, CopilotTree) {
		return false
	}
	if !utf8.ValidString(name) || strings.ContainsRune(name, '\\') || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return false
	}
	if path.Clean(name) != name || path.IsAbs(name) {
		return false
	}
	for seg := range strings.SplitSeq(name, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return false
		}
	}
	return true
}

// The UAM data an archive carries: files by name, and trees by folder.
var (
	// The last two trees are in backups of UAM's earlier versions only; a
	// restore leaves them out.
	uamFiles = []string{"sessions.json", "web-token-usage.json", "web-token-usage.db"}
	uamTrees = []string{"web-attachments", "scratch", "charts", "sdd-org", "specs-repos"}
)

// LockFile reports whether name, a file or folder in a Copilot session
// folder, is one of the CLI's live locks or its session index, which a
// backup never carries.
func LockFile(name string) bool {
	return strings.HasSuffix(name, ".lock") || strings.HasPrefix(name, "inuse.") || name == ".session-operation-locks" || name == "session-store.db"
}

// allowedEntry reports whether name is an entry an archive may hold: one of
// uamFiles, a file under one of uamTrees, or a file in the session folder of
// a valid conversation ID that is not a lock. Never a key file, an MCP
// configuration or any other file of either folder.
func allowedEntry(name string) bool {
	if !validName(name) {
		return false
	}
	if rest, ok := strings.CutPrefix(name, UAMTree); ok {
		folder, _, nested := strings.Cut(rest, "/")
		return !nested && slices.Contains(uamFiles, rest) || nested && slices.Contains(uamTrees, folder)
	}
	rest, ok := strings.CutPrefix(name, CopilotTree+"session-state/")
	parts := strings.Split(rest, "/")
	if !ok || len(parts) < 2 || !store.ValidProviderSessionID(parts[0]) {
		return false
	}
	return !slices.ContainsFunc(parts[1:], LockFile)
}

// Builder collects entries in a payload file, hashing each, so the final
// archive can start with a manifest that lists them all.
type Builder struct {
	dir     string
	payload *os.File
	tw      *tar.Writer
	entries []Entry
	seen    map[string]bool
	// Progress, when set, is called with the bytes added or written so far.
	Progress func(done int64)
	done     int64
}

// NewBuilder starts a builder whose payload file lives in dir.
func NewBuilder(dir string) (*Builder, error) {
	f, err := os.CreateTemp(dir, ".payload-*.tar")
	if err != nil {
		return nil, err
	}
	return &Builder{dir: dir, payload: f, tw: tar.NewWriter(f), seen: map[string]bool{}}, nil
}

// Close removes the payload file.
func (b *Builder) Close() {
	_ = b.payload.Close()
	_ = os.Remove(b.payload.Name())
}

// ctxReader stops a copy once its context ends.
type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}

// progressWriter reports each write to a Builder's Progress.
type progressWriter struct{ b *Builder }

func (p progressWriter) Write(data []byte) (int, error) {
	p.b.done += int64(len(data))
	if p.b.Progress != nil {
		p.b.Progress(p.b.done)
	}
	return len(data), nil
}

// Add adds name with size bytes read from r. A reader that ends early or
// holds more fails the add, as for a file that changed while read.
func (b *Builder) Add(ctx context.Context, name string, size int64, r io.Reader) error {
	if !allowedEntry(name) {
		return fmt.Errorf("backup entry %q is not one a backup holds", name)
	}
	if b.seen[name] {
		return fmt.Errorf("backup entry %q is added twice", name)
	}
	if err := b.tw.WriteHeader(&tar.Header{Name: name, Typeflag: tar.TypeReg, Size: size, Mode: 0o600, ModTime: time.Unix(0, 0), Format: tar.FormatPAX}); err != nil {
		return err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(b.tw, h, progressWriter{b}), io.LimitReader(ctxReader{ctx, r}, size))
	if err != nil {
		return fmt.Errorf("back up %s: %w", name, err)
	}
	if n != size {
		return fmt.Errorf("back up %s: it changed while it was read", name)
	}
	if extra, _ := r.Read(make([]byte, 1)); extra > 0 {
		return fmt.Errorf("back up %s: it changed while it was read", name)
	}
	b.seen[name] = true
	b.entries = append(b.entries, Entry{Path: name, Size: size, SHA256: hex.EncodeToString(h.Sum(nil))})
	return nil
}

// Has reports whether name was added.
func (b *Builder) Has(name string) bool { return b.seen[name] }

// AddFile adds the regular file rel of root as name.
func (b *Builder) AddFile(ctx context.Context, name string, root *os.Root, rel string) error {
	f, err := root.Open(rel)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	fi, err := f.Stat()
	if err != nil {
		return err
	}
	if !fi.Mode().IsRegular() {
		return fmt.Errorf("back up %s: not a regular file", name)
	}
	return b.Add(ctx, name, fi.Size(), f)
}

// AddTree adds every regular file under root as prefix/<path>, in walk
// order. Links, devices and other special files are left out, and so is
// any file or folder skip reports.
func (b *Builder) AddTree(ctx context.Context, prefix string, root *os.Root, skip func(rel string, d fs.DirEntry) bool) error {
	return fs.WalkDir(root.FS(), ".", func(rel string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if rel == "." {
			return nil
		}
		if skip != nil && skip(rel, d) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		return b.AddFile(ctx, prefix+rel, root, rel)
	})
}

// Finish writes the archive to w: the manifest (m, with its entries and
// secrets set), every entry added, then, when secrets is not nil, secrets
// sealed with passphrase and the manifest's bytes as associated data.
func (b *Builder) Finish(ctx context.Context, w io.Writer, m *Manifest, secrets []byte, passphrase string) error {
	if secrets != nil && passphrase == "" {
		return errors.New("a passphrase is required to include keys and tokens")
	}
	m.Format, m.Entries, m.Secrets = Format, b.entries, SecretsNone
	if m.Entries == nil {
		m.Entries = []Entry{}
	}
	if m.Projects == nil {
		m.Projects = []Project{}
	}
	if secrets != nil {
		m.Secrets = SecretsEncrypted
	}
	raw, err := json.Marshal(m)
	var sealed []byte
	if err == nil && secrets != nil {
		sealed, err = Seal(passphrase, raw, secrets)
	}
	if err = errors.Join(err, b.tw.Close()); err != nil {
		return err
	}
	zw := gzip.NewWriter(w)
	tw := tar.NewWriter(zw)
	put := func(name string, data []byte) error {
		err := tw.WriteHeader(&tar.Header{Name: name, Typeflag: tar.TypeReg, Size: int64(len(data)), Mode: 0o600, ModTime: m.MadeAt, Format: tar.FormatPAX})
		if err == nil {
			_, err = tw.Write(data)
		}
		return err
	}
	err = put(ManifestName, raw)
	if err == nil {
		err = b.copyPayload(ctx, tw, m.MadeAt)
	}
	if err == nil && sealed != nil {
		err = put(SecretsName, sealed)
	}
	if err != nil {
		return err
	}
	return errors.Join(tw.Close(), zw.Close())
}

// copyPayload copies every entry added into tw, stamped with t.
func (b *Builder) copyPayload(ctx context.Context, tw *tar.Writer, t time.Time) error {
	_, err := b.payload.Seek(0, io.SeekStart)
	b.done = 0
	tr := tar.NewReader(b.payload)
	for err == nil {
		var h *tar.Header
		if h, err = tr.Next(); errors.Is(err, io.EOF) {
			return nil
		}
		if err == nil {
			h.ModTime = t
			err = tw.WriteHeader(h)
		}
		if err == nil {
			_, err = io.Copy(io.MultiWriter(tw, progressWriter{b}), ctxReader{ctx, tr})
		}
	}
	return err
}

// Archive is what Read found: the manifest, its bytes, and the sealed
// secrets, nil when the archive holds none.
type Archive struct {
	Manifest Manifest
	Raw      []byte
	Secrets  []byte
}

// OpenSecrets unseals the archive's secrets with passphrase.
func (a *Archive) OpenSecrets(passphrase string) ([]byte, error) {
	if a.Secrets == nil {
		return nil, errors.New("the backup holds no keys or tokens")
	}
	return Open(passphrase, a.Raw, a.Secrets)
}

// ReadManifest reads the manifest, the archive's first entry, alone.
func ReadManifest(ctx context.Context, r io.Reader) (Manifest, error) {
	tr, err := openTar(ctx, r, maxManifestBytes+maxHeaderBytes)
	if err != nil {
		return Manifest{}, err
	}
	m, _, err := readManifest(tr)
	return m, err
}

// ReadManifestFile is ReadManifest of the file at path.
func ReadManifestFile(ctx context.Context, path string) (Manifest, error) {
	f, err := os.Open(path) // #nosec G304 -- a backup file under the service's own backups folder.
	if err != nil {
		return Manifest{}, err
	}
	defer func() { _ = f.Close() }()
	return ReadManifest(ctx, f)
}

// maxHeaderBytes is what an entry's headers may take beside its data: its
// tar header, a PAX header with its records, and the padding.
const maxHeaderBytes = 64 << 10

// errTooLarge is an archive that unpacks to more than its cap.
var errTooLarge = errors.New("the backup unpacks to more than its size cap")

// capReader ends a read past n bytes with errTooLarge. tar.Reader.Next
// reads any run of PAX headers in one call, so the cap is on what the
// gzip stream unpacks to, not on the entries.
type capReader struct {
	r io.Reader
	n int64
}

func (c *capReader) Read(p []byte) (int, error) {
	if c.n <= 0 {
		return 0, errTooLarge
	}
	if int64(len(p)) > c.n {
		p = p[:c.n]
	}
	n, err := c.r.Read(p)
	c.n -= int64(n)
	return n, err
}

// openTar reads r as a .tar.gz unpacking to at most limit bytes, stopping
// once ctx ends.
func openTar(ctx context.Context, r io.Reader, limit int64) (*tar.Reader, error) {
	zr, err := gzip.NewReader(ctxReader{ctx, r})
	if err != nil {
		return nil, fmt.Errorf("not a UAM backup: %w", err)
	}
	return tar.NewReader(&capReader{ctxReader{ctx, zr}, limit}), nil
}

func readManifest(tr *tar.Reader) (Manifest, []byte, error) {
	h, err := tr.Next()
	if err != nil {
		return Manifest{}, nil, fmt.Errorf("not a UAM backup: %w", err)
	}
	if h.Name != ManifestName || h.Typeflag != tar.TypeReg || h.Size > maxManifestBytes {
		return Manifest{}, nil, errors.New("not a UAM backup: manifest.json is not its first entry")
	}
	raw, err := io.ReadAll(io.LimitReader(tr, maxManifestBytes))
	if err != nil {
		return Manifest{}, nil, err
	}
	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return Manifest{}, nil, fmt.Errorf("not a UAM backup: manifest.json: %w", err)
	}
	if m.Format != Format {
		return Manifest{}, nil, fmt.Errorf("backup format %d is not one this UAM reads (%d)", m.Format, Format)
	}
	if m.Secrets != SecretsNone && m.Secrets != SecretsEncrypted {
		return Manifest{}, nil, errors.New("not a UAM backup: unknown secrets value")
	}
	return m, raw, nil
}

type limits struct {
	total   int64
	entries int
}

// raw is what an archive within the limits can unpack to: its entries,
// their headers, the manifest, secrets.enc and the end blocks.
func (l limits) raw() int64 {
	return l.total + int64(l.entries+3)*maxHeaderBytes + maxManifestBytes + maxSecretsBytes
}

// Read checks every entry of the archive r against its manifest and the
// caps: each is a regular file with a valid name, listed once with its size
// and SHA-256, and none is missing. With root not nil it writes each entry
// under root, owner-only; a failure can leave some written. progress, when
// set, gets the entry bytes read so far.
func Read(ctx context.Context, r io.Reader, root *os.Root, progress func(int64)) (*Archive, error) {
	return read(ctx, r, root, progress, limits{MaxTotalBytes, MaxEntries})
}

func read(ctx context.Context, r io.Reader, root *os.Root, progress func(int64), lim limits) (*Archive, error) {
	tr, err := openTar(ctx, r, lim.raw())
	if err != nil {
		return nil, err
	}
	m, raw, err := readManifest(tr)
	if err != nil {
		return nil, err
	}
	if len(m.Entries) > lim.entries {
		return nil, fmt.Errorf("the backup lists more than %d entries", lim.entries)
	}
	want := make(map[string]Entry, len(m.Entries))
	var listed int64
	for _, e := range m.Entries {
		if !allowedEntry(e.Path) || e.Size < 0 {
			return nil, fmt.Errorf("the backup lists an unsafe entry %q", e.Path)
		}
		if _, dup := want[e.Path]; dup {
			return nil, fmt.Errorf("the backup lists %q twice", e.Path)
		}
		if listed += e.Size; listed > lim.total {
			return nil, fmt.Errorf("the backup holds more than %d bytes", lim.total)
		}
		want[e.Path] = e
	}
	a := &Archive{Manifest: m, Raw: raw}
	var done int64
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("read the backup: %w", err)
		}
		if h.Typeflag != tar.TypeReg {
			return nil, fmt.Errorf("the backup entry %q is not a regular file", h.Name)
		}
		if h.Name == SecretsName {
			if a.Secrets != nil || m.Secrets != SecretsEncrypted || h.Size > maxSecretsBytes {
				return nil, errors.New("the backup's secrets.enc does not match its manifest")
			}
			if a.Secrets, err = io.ReadAll(io.LimitReader(tr, maxSecretsBytes)); err != nil {
				return nil, err
			}
			continue
		}
		e, ok := want[h.Name]
		if !ok {
			return nil, fmt.Errorf("the backup entry %q is not in its manifest or comes twice", h.Name)
		}
		delete(want, h.Name)
		if h.Size != e.Size {
			return nil, fmt.Errorf("the backup entry %q has another size than its manifest lists", h.Name)
		}
		if err := readEntry(ctx, tr, root, e, func(n int64) {
			if progress != nil {
				progress(done + n)
			}
		}); err != nil {
			return nil, err
		}
		done += e.Size
	}
	if len(want) > 0 {
		return nil, fmt.Errorf("the backup is missing %d entries its manifest lists", len(want))
	}
	if m.Secrets == SecretsEncrypted && a.Secrets == nil {
		return nil, errors.New("the backup is missing secrets.enc")
	}
	return a, nil
}

// counter reports the bytes written through it.
type counter struct {
	n    int64
	tell func(int64)
}

func (c *counter) Write(p []byte) (int, error) {
	c.n += int64(len(p))
	c.tell(c.n)
	return len(p), nil
}

func readEntry(ctx context.Context, tr io.Reader, root *os.Root, e Entry, tell func(int64)) error {
	h := sha256.New()
	dst := io.Discard
	var f *os.File
	if root != nil {
		name := filepath.FromSlash(e.Path)
		if err := root.MkdirAll(filepath.Dir(name), 0o700); err != nil {
			return err
		}
		var err error
		if f, err = root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600); err != nil {
			return err
		}
		dst = f
	}
	_, err := io.Copy(io.MultiWriter(dst, h, &counter{tell: tell}), io.LimitReader(ctxReader{ctx, tr}, e.Size))
	if f != nil {
		err = errors.Join(err, f.Close())
	}
	if err != nil {
		return fmt.Errorf("read the backup entry %q: %w", e.Path, err)
	}
	if hex.EncodeToString(h.Sum(nil)) != e.SHA256 {
		return fmt.Errorf("the backup entry %q does not match its checksum", e.Path)
	}
	return nil
}
