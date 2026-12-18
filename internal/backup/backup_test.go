package backup

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func init() {
	// Tests derive keys with a cheap cost; production uses DefaultLogN.
	sealLogN = 10
}

func noErr(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// build makes an archive of files with m, sealing secrets with passphrase
// when secrets is not nil.
func build(t *testing.T, files map[string]string, secrets []byte, passphrase string) ([]byte, Manifest) {
	t.Helper()
	b, err := NewBuilder(t.TempDir())
	noErr(t, err)
	defer b.Close()
	for _, name := range slices.Sorted(func(yield func(string) bool) {
		for k := range files {
			if !yield(k) {
				return
			}
		}
	}) {
		noErr(t, b.Add(context.Background(), name, int64(len(files[name])), strings.NewReader(files[name])))
	}
	var out bytes.Buffer
	m := Manifest{MadeAt: time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC), UAMVersion: "v1", Counts: Counts{Projects: 1}}
	noErr(t, b.Finish(context.Background(), &out, &m, secrets, passphrase))
	return out.Bytes(), m
}

// rawArchive writes a .tar.gz of headers and bodies as given, for archives
// no Builder would make.
func rawArchive(t *testing.T, entries ...rawEntry) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(zw)
	for _, e := range entries {
		h := e.h
		if h.Typeflag == tar.TypeReg || h.Typeflag == 0 {
			h.Typeflag = tar.TypeReg
			h.Size = int64(len(e.body))
		}
		if h.Mode == 0 {
			h.Mode = 0o600
		}
		noErr(t, tw.WriteHeader(&h))
		if len(e.body) > 0 {
			_, err := tw.Write([]byte(e.body))
			noErr(t, err)
		}
	}
	noErr(t, tw.Close())
	noErr(t, zw.Close())
	return buf.Bytes()
}

type rawEntry struct {
	h    tar.Header
	body string
}

func sum(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

func manifestEntry(t *testing.T, entries ...Entry) rawEntry {
	t.Helper()
	data, err := json.Marshal(Manifest{Format: Format, Secrets: SecretsNone, Entries: entries})
	noErr(t, err)
	return rawEntry{h: tar.Header{Name: ManifestName}, body: string(data)}
}

func TestManifestIsFirstAndListsEveryChecksum(t *testing.T) {
	t.Parallel()
	files := map[string]string{"uam/sessions.json": `{"schema_version":4}`, "copilot/session-state/c1/events.jsonl": "{}\n"}
	data, _ := build(t, files, nil, "")
	m, err := ReadManifest(bytes.NewReader(data))
	noErr(t, err)
	if m.Format != Format || m.Secrets != SecretsNone || m.UAMVersion != "v1" || len(m.Entries) != 2 {
		t.Fatalf("manifest = %+v", m)
	}
	for _, e := range m.Entries {
		if e.Size != int64(len(files[e.Path])) || e.SHA256 != sum(files[e.Path]) {
			t.Fatalf("entry %+v does not match %q", e, files[e.Path])
		}
	}
	zr, err := gzip.NewReader(bytes.NewReader(data))
	noErr(t, err)
	h, err := tar.NewReader(zr).Next()
	noErr(t, err)
	if h.Name != ManifestName {
		t.Fatalf("first entry = %q", h.Name)
	}
	a, err := Read(context.Background(), bytes.NewReader(data), nil, nil)
	noErr(t, err)
	if a.Manifest.Counts.Projects != 1 || a.Secrets != nil {
		t.Fatalf("read = %+v", a)
	}
}

func TestReadExtractsUnderTheRoot(t *testing.T) {
	t.Parallel()
	data, _ := build(t, map[string]string{"uam/charts/a.json": "[]", "uam/web-attachments/t/f": "x"}, nil, "")
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	noErr(t, err)
	defer func() { _ = root.Close() }()
	_, err = Read(context.Background(), bytes.NewReader(data), root, nil)
	noErr(t, err)
	got, err := os.ReadFile(filepath.Join(dir, "uam", "web-attachments", "t", "f"))
	noErr(t, err)
	fi, err := os.Stat(filepath.Join(dir, "uam", "charts", "a.json"))
	noErr(t, err)
	if string(got) != "x" || fi.Mode().Perm() != 0o600 {
		t.Fatalf("extracted %q mode %v", got, fi.Mode())
	}
}

func TestReadRefusesUnsafeArchives(t *testing.T) {
	t.Parallel()
	body := "data"
	good := Entry{Path: "uam/charts/a.json", Size: 4, SHA256: sum(body)}
	cases := map[string][]rawEntry{
		"no manifest first": {{h: tar.Header{Name: good.Path}, body: body}},
		"absolute path":     {manifestEntry(t, Entry{Path: "/etc/x", Size: 4, SHA256: sum(body)}), {h: tar.Header{Name: "/etc/x"}, body: body}},
		"dot dot":           {manifestEntry(t, Entry{Path: "uam/../../x", Size: 4, SHA256: sum(body)}), {h: tar.Header{Name: "uam/../../x"}, body: body}},
		"outside the tree":  {manifestEntry(t, Entry{Path: "other/x", Size: 4, SHA256: sum(body)}), {h: tar.Header{Name: "other/x"}, body: body}},
		"symlink":           {manifestEntry(t, good), {h: tar.Header{Name: good.Path, Typeflag: tar.TypeSymlink, Linkname: "/etc/passwd"}}},
		"hard link":         {manifestEntry(t, good), {h: tar.Header{Name: good.Path, Typeflag: tar.TypeLink, Linkname: "uam/x"}}},
		"device":            {manifestEntry(t, good), {h: tar.Header{Name: good.Path, Typeflag: tar.TypeChar}}},
		"directory":         {manifestEntry(t, good), {h: tar.Header{Name: "uam/charts/", Typeflag: tar.TypeDir}}},
		"bad checksum":      {manifestEntry(t, Entry{Path: good.Path, Size: 4, SHA256: sum("else")}), {h: tar.Header{Name: good.Path}, body: body}},
		"wrong size":        {manifestEntry(t, Entry{Path: good.Path, Size: 5, SHA256: sum(body)}), {h: tar.Header{Name: good.Path}, body: body}},
		"not listed":        {manifestEntry(t), {h: tar.Header{Name: good.Path}, body: body}},
		"missing entry":     {manifestEntry(t, good)},
		"twice":             {manifestEntry(t, good), {h: tar.Header{Name: good.Path}, body: body}, {h: tar.Header{Name: good.Path}, body: body}},
	}
	for name, entries := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			root, err := os.OpenRoot(dir)
			noErr(t, err)
			defer func() { _ = root.Close() }()
			_, err = Read(context.Background(), bytes.NewReader(rawArchive(t, entries...)), root, nil)
			if err == nil {
				t.Fatal("unsafe archive was read")
			}
			if _, statErr := os.Lstat("/etc/x"); name == "absolute path" && statErr == nil {
				t.Fatal("wrote outside the root")
			}
		})
	}
}

func TestReadEnforcesSizeAndCountCaps(t *testing.T) {
	t.Parallel()
	a, b := Entry{Path: "uam/a", Size: 3, SHA256: sum("aaa")}, Entry{Path: "uam/b", Size: 3, SHA256: sum("bbb")}
	data := rawArchive(t, manifestEntry(t, a, b), rawEntry{h: tar.Header{Name: a.Path}, body: "aaa"}, rawEntry{h: tar.Header{Name: b.Path}, body: "bbb"})
	if _, err := read(context.Background(), bytes.NewReader(data), nil, nil, limits{total: 5, entries: 10}); err == nil || !strings.Contains(err.Error(), "GiB") && !strings.Contains(err.Error(), "bytes") {
		t.Fatalf("size cap: %v", err)
	}
	if _, err := read(context.Background(), bytes.NewReader(data), nil, nil, limits{total: 100, entries: 1}); err == nil || !strings.Contains(err.Error(), "entries") {
		t.Fatalf("count cap: %v", err)
	}
	if _, err := read(context.Background(), bytes.NewReader(data), nil, nil, limits{total: 100, entries: 10}); err != nil {
		t.Fatal(err)
	}
}

func TestBuilderRefusesUnsafeNames(t *testing.T) {
	t.Parallel()
	b, err := NewBuilder(t.TempDir())
	noErr(t, err)
	defer b.Close()
	for _, name := range []string{"/abs", "uam/../x", "uam/./x", "x", ManifestName, SecretsName, "uam/a\\b", "uam/"} {
		if err := b.Add(context.Background(), name, 1, strings.NewReader("x")); err == nil {
			t.Errorf("Add(%q) succeeded", name)
		}
	}
	if err := b.Add(context.Background(), "uam/short", 5, strings.NewReader("abc")); err == nil {
		t.Error("a file shorter than its size was added")
	}
}

func TestSecretsRoundTripAndAWrongPassphrase(t *testing.T) {
	t.Parallel()
	plain := []byte(`{"custom_model_keys":{"m":"synthetic-key"}}`)
	data, _ := build(t, map[string]string{"uam/sessions.json": "{}"}, plain, "correct horse")
	a, err := Read(context.Background(), bytes.NewReader(data), nil, nil)
	noErr(t, err)
	if a.Manifest.Secrets != SecretsEncrypted || a.Secrets == nil {
		t.Fatalf("manifest secrets = %q, blob %d bytes", a.Manifest.Secrets, len(a.Secrets))
	}
	if bytes.Contains(data, []byte("synthetic-key")) {
		t.Fatal("the secret is in the archive in clear")
	}
	got, err := a.OpenSecrets("correct horse")
	noErr(t, err)
	if !bytes.Equal(got, plain) {
		t.Fatalf("secrets = %s", got)
	}
	if _, err := a.OpenSecrets("wrong"); !errors.Is(err, ErrWrongPassphrase) {
		t.Fatalf("wrong passphrase: %v", err)
	}
	// The manifest is the associated data: another manifest does not open it.
	other := *a
	other.Raw = append(slices.Clone(a.Raw), ' ')
	if _, err := other.OpenSecrets("correct horse"); !errors.Is(err, ErrWrongPassphrase) {
		t.Fatalf("changed manifest: %v", err)
	}
}

func TestSecretsRefuseAnExpensiveCost(t *testing.T) {
	t.Parallel()
	blob, err := seal("p", nil, []byte("x"), 10)
	noErr(t, err)
	blob[1] = 30
	if _, err := Open("p", nil, blob); err == nil || errors.Is(err, ErrWrongPassphrase) {
		t.Fatalf("cost 2^30: %v", err)
	}
	if _, err := Open("p", nil, []byte{1}); err == nil {
		t.Fatal("short blob opened")
	}
}

func TestRewriteCwdChangesOnlyTheCwdLine(t *testing.T) {
	t.Parallel()
	in := "id: c1\ncwd: /old/home/repo\nsummary_count: 2\nname: cwd: kept\n"
	got, ok := RewriteCwd([]byte(in), "/new/home/repo")
	if !ok || string(got) != "id: c1\ncwd: /new/home/repo\nsummary_count: 2\nname: cwd: kept\n" {
		t.Fatalf("rewrite = %v %q", ok, got)
	}
	got, _ = RewriteCwd([]byte("cwd: /a\r\n"), "/new dir/it's: here")
	if string(got) != "cwd: \"/new dir/it's: here\"\r\n" {
		t.Fatalf("quoted = %q", got)
	}
	if _, ok := RewriteCwd([]byte("id: c1\n"), "/x"); ok {
		t.Fatal("rewrote a file without cwd")
	}
}

func TestIDsListAndPruneKeepFiveOfEachKind(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	data, _ := build(t, map[string]string{"uam/sessions.json": "{}"}, nil, "")
	base := time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)
	var ids []string
	for i := range 7 {
		for _, kind := range []string{KindExport, KindAutomatic} {
			id := NewID(kind, base.Add(time.Duration(i)*time.Minute))
			ids = append(ids, id)
			noErr(t, os.WriteFile(filepath.Join(dir, id+Ext), data, 0o600))
		}
	}
	noErr(t, os.WriteFile(filepath.Join(dir, "notes.txt"), nil, 0o600))
	if kind, ok := KindOf(ids[0]); !ok || kind != KindExport {
		t.Fatalf("KindOf = %q %v", kind, ok)
	}
	for _, bad := range []string{"export-x", "../export-20261218T100000Z-abcdef", "other-20261218T100000Z-abcdef"} {
		if _, ok := KindOf(bad); ok {
			t.Errorf("KindOf(%q) accepted", bad)
		}
	}
	for _, kind := range []string{KindExport, KindAutomatic} {
		noErr(t, Prune(dir, kind, Keep))
	}
	items, err := List(dir)
	noErr(t, err)
	if len(items) != 2*Keep {
		t.Fatalf("items = %d", len(items))
	}
	for _, it := range items {
		if it.MadeAt.IsZero() || it.Size == 0 || it.Secrets != SecretsNone {
			t.Fatalf("item = %+v", it)
		}
	}
	// The two oldest of each kind are gone; newest first.
	for _, id := range ids[:4] {
		if _, err := os.Stat(filepath.Join(dir, id+Ext)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s was kept", id)
		}
	}
	if items[0].ID != ids[len(ids)-1] && items[0].ID != ids[len(ids)-2] {
		t.Fatalf("first item = %s", items[0].ID)
	}
}

func TestApplyStagedReplacesUAMDataAndAddsSessions(t *testing.T) {
	t.Parallel()
	config, copilotHome := t.TempDir(), t.TempDir()
	write := func(path, body string) {
		t.Helper()
		noErr(t, os.MkdirAll(filepath.Dir(path), 0o700))
		noErr(t, os.WriteFile(path, []byte(body), 0o600))
	}
	write(filepath.Join(config, "sessions.json"), "old")
	write(filepath.Join(config, "scratch", "old"), "old")
	write(filepath.Join(config, "charts", "old.json"), "old")
	write(filepath.Join(config, "web-token-usage.db"), "kept")
	write(filepath.Join(config, "utility-log.jsonl"), "kept")
	write(filepath.Join(copilotHome, "session-state", "c2", "events.jsonl"), "theirs")
	staging := filepath.Join(config, DirName, StagingName)
	write(filepath.Join(staging, "uam", "sessions.json"), "new")
	write(filepath.Join(staging, "uam", "scratch", "thread-1", "f"), "new")
	write(filepath.Join(staging, "copilot", "session-state", "c1", "events.jsonl"), "new")
	write(filepath.Join(staging, "copilot", "session-state", "c2", "events.jsonl"), "ours")
	write(filepath.Join(staging, "copilot", "mcp-config.json"), "{}")
	plan := Plan{Replace: []string{"sessions.json", "scratch", "charts"}, Included: []string{"sessions.json", "scratch"}, Counts: Counts{Projects: 2, Threads: 3, Routines: 1}}
	noErr(t, WritePlan(staging, plan))

	applied, err := ApplyStaged(config, copilotHome)
	noErr(t, err)
	if !applied {
		t.Fatal("nothing applied")
	}
	read := func(path string) string {
		data, err := os.ReadFile(path)
		if err != nil {
			return "<" + err.Error() + ">"
		}
		return string(data)
	}
	for path, want := range map[string]string{
		filepath.Join(config, "sessions.json"):                            "new",
		filepath.Join(config, "scratch", "thread-1", "f"):                 "new",
		filepath.Join(config, "web-token-usage.db"):                       "kept",
		filepath.Join(config, "utility-log.jsonl"):                        "kept",
		filepath.Join(copilotHome, "session-state", "c1", "events.jsonl"): "new",
		filepath.Join(copilotHome, "session-state", "c2", "events.jsonl"): "theirs",
		filepath.Join(copilotHome, "mcp-config.json"):                     "{}",
	} {
		if got := read(path); got != want {
			t.Errorf("%s = %q, want %q", path, got, want)
		}
	}
	for _, gone := range []string{filepath.Join(config, "charts"), filepath.Join(config, "scratch", "old"), staging} {
		if _, err := os.Stat(gone); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s is still there", gone)
		}
	}
	last, err := LastImport(config)
	noErr(t, err)
	if last == nil || last.Counts != plan.Counts || last.At.IsZero() {
		t.Fatalf("last import = %+v", last)
	}
	if applied, err := ApplyStaged(config, copilotHome); applied || err != nil {
		t.Fatalf("second apply = %v %v", applied, err)
	}
}

// Staging that never finished is removed and nothing is replaced.
func TestApplyStagedDropsUnfinishedStaging(t *testing.T) {
	t.Parallel()
	config := t.TempDir()
	staging := filepath.Join(config, DirName, StagingName)
	noErr(t, os.MkdirAll(filepath.Join(staging, "uam"), 0o700))
	noErr(t, os.WriteFile(filepath.Join(staging, "uam", "sessions.json"), []byte("new"), 0o600))
	noErr(t, os.WriteFile(filepath.Join(config, "sessions.json"), []byte("old"), 0o600))
	applied, err := ApplyStaged(config, t.TempDir())
	if applied || err != nil {
		t.Fatalf("apply = %v %v", applied, err)
	}
	if data, _ := os.ReadFile(filepath.Join(config, "sessions.json")); string(data) != "old" {
		t.Fatalf("sessions.json = %q", data)
	}
	if _, err := os.Stat(staging); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("unfinished staging kept")
	}
}

func TestReadRefusesBrokenArchives(t *testing.T) {
	t.Parallel()
	manifest := func(m Manifest) rawEntry {
		data, err := json.Marshal(m)
		noErr(t, err)
		return rawEntry{h: tar.Header{Name: ManifestName}, body: string(data)}
	}
	cases := map[string][]byte{
		"not gzip":        []byte("plain text"),
		"empty":           rawArchive(t),
		"manifest json":   rawArchive(t, rawEntry{h: tar.Header{Name: ManifestName}, body: "{"}),
		"format":          rawArchive(t, manifest(Manifest{Format: 2, Secrets: SecretsNone})),
		"secrets value":   rawArchive(t, manifest(Manifest{Format: Format, Secrets: "maybe"})),
		"unexpected keys": rawArchive(t, manifest(Manifest{Format: Format, Secrets: SecretsNone}), rawEntry{h: tar.Header{Name: SecretsName}, body: "x"}),
		"missing keys":    rawArchive(t, manifest(Manifest{Format: Format, Secrets: SecretsEncrypted})),
		"unsafe listed":   rawArchive(t, manifest(Manifest{Format: Format, Secrets: SecretsNone, Entries: []Entry{{Path: "../x"}}})),
		"listed twice":    rawArchive(t, manifest(Manifest{Format: Format, Secrets: SecretsNone, Entries: []Entry{{Path: "uam/x"}, {Path: "uam/x"}}})),
		"truncated":       rawArchive(t, manifest(Manifest{Format: Format, Secrets: SecretsNone}))[:30],
	}
	for name, data := range cases {
		if _, err := Read(context.Background(), bytes.NewReader(data), nil, nil); err == nil {
			t.Errorf("%s: read", name)
		}
	}
	if _, err := ReadManifest(bytes.NewReader([]byte("x"))); err == nil {
		t.Error("ReadManifest of text")
	}
	if _, err := ReadManifestFile(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Error("ReadManifestFile of nothing")
	}
	many := rawArchive(t, manifest(Manifest{Format: Format, Secrets: SecretsNone, Entries: []Entry{{Path: "uam/a"}, {Path: "uam/b"}}}))
	if _, err := read(context.Background(), bytes.NewReader(many), nil, nil, limits{total: 10, entries: 1}); err == nil {
		t.Error("read past the entry cap")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	data, _ := build(t, map[string]string{"uam/a": "a"}, nil, "")
	if _, err := Read(ctx, bytes.NewReader(data), nil, nil); !errors.Is(err, context.Canceled) {
		t.Errorf("cancelled read: %v", err)
	}
	// An entry the root already has is not overwritten.
	dir := t.TempDir()
	noErr(t, os.MkdirAll(filepath.Join(dir, "uam"), 0o700))
	noErr(t, os.WriteFile(filepath.Join(dir, "uam", "a"), []byte("kept"), 0o600))
	root, err := os.OpenRoot(dir)
	noErr(t, err)
	defer func() { _ = root.Close() }()
	if _, err := Read(context.Background(), bytes.NewReader(data), root, nil); err == nil {
		t.Error("read over an existing file")
	}
}

func TestBuilderTreesAndFailures(t *testing.T) {
	t.Parallel()
	src := t.TempDir()
	for _, p := range []string{"keep/a", "skip/b", "c.lock", "d"} {
		noErr(t, os.MkdirAll(filepath.Dir(filepath.Join(src, p)), 0o700))
		noErr(t, os.WriteFile(filepath.Join(src, p), []byte(p), 0o600))
	}
	noErr(t, os.Symlink("/etc/hostname", filepath.Join(src, "link")))
	root, err := os.OpenRoot(src)
	noErr(t, err)
	defer func() { _ = root.Close() }()
	b, err := NewBuilder(t.TempDir())
	noErr(t, err)
	defer b.Close()
	var progress int64
	b.Progress = func(n int64) { progress = n }
	noErr(t, b.AddTree(context.Background(), "uam/t/", root, func(rel string, d fs.DirEntry) bool {
		return d.Name() == "skip" || strings.HasSuffix(rel, ".lock")
	}))
	if err := b.AddFile(context.Background(), "uam/dir", root, "keep"); err == nil {
		t.Error("a folder was added as a file")
	}
	if err := b.AddFile(context.Background(), "uam/none", root, "none"); err == nil {
		t.Error("a missing file was added")
	}
	if err := b.Add(context.Background(), "uam/t/d", 1, strings.NewReader("d")); err == nil {
		t.Error("an entry was added twice")
	}
	if progress == 0 {
		t.Error("no progress")
	}
	var out bytes.Buffer
	m := Manifest{}
	if err := b.Finish(context.Background(), &out, &m, []byte("{}"), ""); err == nil {
		t.Error("secrets sealed without a passphrase")
	}
	b2, err := NewBuilder(t.TempDir())
	noErr(t, err)
	defer b2.Close()
	noErr(t, b2.AddTree(context.Background(), "uam/t/", root, nil))
	noErr(t, b2.Finish(context.Background(), &out, &m, nil, ""))
	got := map[string]bool{}
	for _, e := range m.Entries {
		got[e.Path] = true
	}
	if !got["uam/t/keep/a"] || !got["uam/t/c.lock"] || got["uam/t/link"] {
		t.Fatalf("entries = %v", got)
	}
	if err := b.Add(context.Background(), "uam/long", 1, strings.NewReader("too long")); err == nil {
		t.Error("a file longer than its size was added")
	}
	if _, err := NewBuilder(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Error("builder in a missing folder")
	}
}

func TestSecretsFormatChecks(t *testing.T) {
	t.Parallel()
	if _, err := seal("p", nil, nil, 30); err == nil {
		t.Error("sealed at cost 2^30")
	}
	blob, err := seal("p", nil, []byte("x"), 10)
	noErr(t, err)
	blob[0] = 9
	if _, err := Open("p", nil, blob); err == nil {
		t.Error("opened an unknown version")
	}
	a := &Archive{}
	if _, err := a.OpenSecrets("p"); err == nil {
		t.Error("opened secrets an archive does not have")
	}
}

func TestListPruneAndLastImportEdges(t *testing.T) {
	t.Parallel()
	missing := filepath.Join(t.TempDir(), "missing")
	if items, err := List(missing); err != nil || len(items) != 0 {
		t.Fatalf("List(missing) = %v %v", items, err)
	}
	if err := Prune(missing, KindExport, Keep); err == nil {
		t.Error("pruned a missing folder")
	}
	dir := t.TempDir()
	broken := NewID(KindExport, time.Now())
	noErr(t, os.WriteFile(filepath.Join(dir, broken+Ext), []byte("broken"), 0o600))
	noErr(t, os.Mkdir(filepath.Join(dir, NewID(KindExport, time.Now())+Ext), 0o700))
	if items, err := List(dir); err != nil || len(items) != 0 {
		t.Fatalf("List = %v %v", items, err)
	}
	if got := FileName(KindAutomatic, time.Date(2026, 12, 18, 1, 2, 3, 0, time.UTC)); got != "uam-automatic-backup-2026-12-18-010203.tar.gz" {
		t.Fatalf("FileName = %q", got)
	}
	config := t.TempDir()
	noErr(t, os.MkdirAll(filepath.Join(config, DirName), 0o700))
	noErr(t, os.WriteFile(filepath.Join(config, DirName, importedName), []byte("{"), 0o600))
	if _, err := LastImport(config); err == nil {
		t.Error("read a broken import record")
	}
	if last, err := LastImport(t.TempDir()); last != nil || err != nil {
		t.Errorf("LastImport of nothing = %v %v", last, err)
	}
}

func TestApplyStagedRefusesABadPlanAndResumes(t *testing.T) {
	t.Parallel()
	config := t.TempDir()
	staging := filepath.Join(config, DirName, StagingName)
	noErr(t, os.MkdirAll(staging, 0o700))
	noErr(t, os.WriteFile(filepath.Join(staging, readyName), nil, 0o600))
	if _, err := ApplyStaged(config, ""); err == nil {
		t.Error("applied without a plan")
	}
	noErr(t, os.WriteFile(filepath.Join(staging, planName), []byte("{"), 0o600))
	if _, err := ApplyStaged(config, ""); err == nil {
		t.Error("applied a broken plan")
	}
	noErr(t, WritePlan(staging, Plan{Replace: []string{"../escape"}}))
	if _, err := ApplyStaged(config, ""); err == nil {
		t.Error("applied an unsafe plan")
	}
	// A plan an interrupted apply already moved in, with a usage database.
	noErr(t, os.WriteFile(filepath.Join(config, "sessions.json"), []byte("moved"), 0o600))
	for _, f := range []string{"web-token-usage.db", "web-token-usage.db-wal"} {
		noErr(t, os.WriteFile(filepath.Join(config, f), []byte("old"), 0o600))
	}
	noErr(t, os.MkdirAll(filepath.Join(staging, "uam"), 0o700))
	noErr(t, os.WriteFile(filepath.Join(staging, "uam", "web-token-usage.db"), []byte("new"), 0o600))
	noErr(t, WritePlan(staging, Plan{Replace: []string{"sessions.json", "web-token-usage.db"}, Included: []string{"sessions.json", "web-token-usage.db"}}))
	applied, err := ApplyStaged(config, "")
	if !applied || err != nil {
		t.Fatalf("apply = %v %v", applied, err)
	}
	for f, want := range map[string]string{"sessions.json": "moved", "web-token-usage.db": "new"} {
		if got, _ := os.ReadFile(filepath.Join(config, f)); string(got) != want {
			t.Errorf("%s = %q", f, got)
		}
	}
	if _, err := os.Stat(filepath.Join(config, "web-token-usage.db-wal")); !errors.Is(err, os.ErrNotExist) {
		t.Error("the old database's journal is still there")
	}
}

// A move across file systems copies the folder or file.
func TestMoveNewAcrossFileSystems(t *testing.T) {
	t.Parallel()
	shm, err := os.MkdirTemp("/dev/shm", "uam-backup-test-")
	if err != nil {
		t.Skip("no /dev/shm here")
	}
	t.Cleanup(func() { _ = os.RemoveAll(shm) })
	src := t.TempDir()
	noErr(t, os.MkdirAll(filepath.Join(src, "dir", "sub"), 0o700))
	noErr(t, os.WriteFile(filepath.Join(src, "dir", "sub", "f"), []byte("f"), 0o600))
	noErr(t, os.WriteFile(filepath.Join(src, "file"), []byte("g"), 0o600))
	noErr(t, moveNew(filepath.Join(src, "dir"), filepath.Join(shm, "dir")))
	noErr(t, moveNew(filepath.Join(src, "file"), filepath.Join(shm, "file")))
	for path, want := range map[string]string{filepath.Join(shm, "dir", "sub", "f"): "f", filepath.Join(shm, "file"): "g"} {
		if got, err := os.ReadFile(path); err != nil || string(got) != want {
			t.Errorf("%s = %q %v", path, got, err)
		}
	}
	if err := moveNew(filepath.Join(src, "missing"), filepath.Join(shm, "missing")); err == nil {
		t.Error("moved nothing")
	}
}

type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) { return 0, errors.New("disk full") }

func TestFinishReportsAFailedWrite(t *testing.T) {
	t.Parallel()
	b, err := NewBuilder(t.TempDir())
	noErr(t, err)
	defer b.Close()
	noErr(t, b.Add(context.Background(), "uam/a", 1, strings.NewReader("a")))
	if err := b.Finish(context.Background(), failingWriter{}, &Manifest{}, nil, ""); err == nil {
		t.Fatal("Finish to a failing writer succeeded")
	}
}

// A restore that cannot replace or write is reported and can run again.
func TestApplyStagedReportsFailures(t *testing.T) {
	t.Parallel()
	config := t.TempDir()
	staging := filepath.Join(config, DirName, StagingName)
	noErr(t, os.MkdirAll(filepath.Join(staging, "copilot", "session-state", "c"), 0o700))
	noErr(t, WritePlan(staging, Plan{}))
	// The Copilot home is a file: its session folder cannot be made.
	home := filepath.Join(t.TempDir(), "file")
	noErr(t, os.WriteFile(home, nil, 0o600))
	if _, err := ApplyStaged(config, home); err == nil {
		t.Error("applied into a file")
	}
	// A config folder that cannot change refuses the replace.
	noErr(t, WritePlan(staging, Plan{Replace: []string{"charts"}}))
	noErr(t, os.MkdirAll(filepath.Join(config, "charts", "x"), 0o700))
	noErr(t, os.Chmod(filepath.Join(config, "charts"), 0o500))
	t.Cleanup(func() { _ = os.Chmod(filepath.Join(config, "charts"), 0o700) })
	if _, err := ApplyStaged(config, ""); err == nil {
		t.Error("replaced in a read-only folder")
	}
}
