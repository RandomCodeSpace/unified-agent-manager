package sourcebundle

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

const testModule = "github.com/Owner/repo"

func testArchive(t *testing.T, files map[string]string, modes map[string]int64) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(zw)
	if err := tw.WriteHeader(&tar.Header{Typeflag: tar.TypeXGlobalHeader, Name: "pax_global_header", PAXRecords: map[string]string{"comment": "x"}}); err != nil {
		t.Fatal(err)
	}
	if err := tw.WriteHeader(&tar.Header{Typeflag: tar.TypeDir, Name: "cmd/", Mode: 0o755}); err != nil {
		t.Fatal(err)
	}
	for name, body := range files {
		mode := defaultMode(modes[name])
		if err := tw.WriteHeader(&tar.Header{Typeflag: tar.TypeReg, Name: name, Mode: mode, Size: int64(len(body))}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func defaultMode(m int64) int64 {
	if m == 0 {
		return 0o644
	}
	return m
}

func TestExtractRewritesModulePathEverywhere(t *testing.T) {
	archive := testArchive(t, map[string]string{
		"go.mod":            "module " + testModule + "\n\ngo 1.26\n",
		"cmd/main.go":       "package main\n\nimport \"" + testModule + "/internal/cli\"\n",
		"README.md":         "https://" + testModule + ".git and https://" + testModule + "-docs, badge/Owner/repo, Owner/repository, see " + testModule + ".\n",
		"scripts/proxy":     "#!/bin/sh\necho proxy/github.com/!owner/repo/@v\n",
		"web/src/app.ts":    "export const url = '" + testModule + "/tree/main'\n",
		"assets/binary.bin": "\x00" + testModule,
	}, map[string]int64{"scripts/proxy": 0o755})
	dir := filepath.Join(t.TempDir(), "fork")
	res, err := extract(archive, dir, "gitlab.com/group/uam")
	if err != nil {
		t.Fatal(err)
	}
	if res.Files != 6 || res.From != testModule || res.To != "gitlab.com/group/uam" {
		t.Fatalf("result = %+v", res)
	}
	want := map[string]string{
		"go.mod":            "module gitlab.com/group/uam\n\ngo 1.26\n",
		"cmd/main.go":       "package main\n\nimport \"gitlab.com/group/uam/internal/cli\"\n",
		"README.md":         "https://gitlab.com/group/uam.git and https://" + testModule + "-docs, badge/group/uam, Owner/repository, see gitlab.com/group/uam.\n",
		"scripts/proxy":     "#!/bin/sh\necho proxy/gitlab.com/group/uam/@v\n",
		"web/src/app.ts":    "export const url = 'gitlab.com/group/uam/tree/main'\n",
		"assets/binary.bin": "\x00" + testModule,
	}
	for name, body := range want {
		got, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != body {
			t.Errorf("%s = %q, want %q", name, got, body)
		}
	}
	info, err := os.Stat(filepath.Join(dir, "scripts/proxy"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o755 {
		t.Errorf("scripts/proxy mode = %v, want 0755", info.Mode().Perm())
	}
}

func TestExtractWithoutModuleCopiesVerbatim(t *testing.T) {
	body := "module " + testModule + "\n"
	archive := testArchive(t, map[string]string{"go.mod": body}, nil)
	dir := t.TempDir()
	res, err := extract(archive, dir, "")
	if err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(filepath.Join(dir, "go.mod"))
	if string(got) != body || res.To != testModule {
		t.Fatalf("go.mod = %q, result %+v", got, res)
	}
}

func TestExtractRefusesNonEmptyDirAndBadModule(t *testing.T) {
	archive := testArchive(t, map[string]string{"go.mod": "module " + testModule + "\n"}, nil)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "keep"), []byte("mine"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := extract(archive, dir, ""); err == nil || !strings.Contains(err.Error(), "not empty") {
		t.Fatalf("non-empty dir: err = %v", err)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, "keep")); string(got) != "mine" {
		t.Fatalf("existing file changed: %q", got)
	}
	if _, err := extract(archive, filepath.Join(t.TempDir(), "x"), "nodot/uam"); err == nil {
		t.Fatal("accepted a module path without a host")
	}
}

func TestExtractRefusesEscapingEntries(t *testing.T) {
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(zw)
	for name, body := range map[string]string{"go.mod": "module " + testModule + "\n", "../escape": "x"} {
		_ = tw.WriteHeader(&tar.Header{Typeflag: tar.TypeReg, Name: name, Mode: 0o644, Size: int64(len(body))})
		_, _ = tw.Write([]byte(body))
	}
	_ = tw.Close()
	_ = zw.Close()
	parent := t.TempDir()
	if _, err := extract(buf.Bytes(), filepath.Join(parent, "fork"), ""); err == nil {
		t.Fatal("extracted an entry outside the target directory")
	}
	if _, err := os.Stat(filepath.Join(parent, "escape")); !os.IsNotExist(err) {
		t.Fatalf("escape written: %v", err)
	}
}

func useBundle(t *testing.T, fsys fstest.MapFS) {
	t.Helper()
	saved := bundle
	bundle = fsys
	t.Cleanup(func() { bundle = saved })
}

func TestWriteReadsTheEmbeddedArchive(t *testing.T) {
	archive := testArchive(t, map[string]string{"go.mod": "module " + testModule + "\n"}, nil)
	useBundle(t, fstest.MapFS{"bundle.tar.gz": {Data: archive}})
	dir := filepath.Join(t.TempDir(), "copy")
	res, err := Write(dir, "example.com/fork/uam")
	if err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(filepath.Join(dir, "go.mod"))
	if res.Files != 1 || string(got) != "module example.com/fork/uam\n" {
		t.Fatalf("result %+v, go.mod %q", res, got)
	}
}

func TestWriteWithoutArchiveExplainsHowToBuildOne(t *testing.T) {
	useBundle(t, fstest.MapFS{"bundle.placeholder": {Data: []byte("x")}})
	dir := filepath.Join(t.TempDir(), "copy")
	if _, err := Write(dir, ""); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v, want ErrUnavailable", err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("Write created %s without an archive: %v", dir, err)
	}
}

func TestWriteRejectsBrokenArchives(t *testing.T) {
	var symlink bytes.Buffer
	zw := gzip.NewWriter(&symlink)
	tw := tar.NewWriter(zw)
	body := "module " + testModule + "\n"
	_ = tw.WriteHeader(&tar.Header{Typeflag: tar.TypeReg, Name: "go.mod", Mode: 0o644, Size: int64(len(body))})
	_, _ = tw.Write([]byte(body))
	_ = tw.WriteHeader(&tar.Header{Typeflag: tar.TypeSymlink, Name: "link", Linkname: "/etc/passwd"})
	_ = tw.Close()
	_ = zw.Close()
	for name, archive := range map[string][]byte{
		"not gzip":  []byte("plain text"),
		"no go.mod": testArchive(t, map[string]string{"README.md": "x"}, nil),
		"symlink":   symlink.Bytes(),
		"cut short": testArchive(t, map[string]string{"go.mod": body}, nil)[:40],
	} {
		t.Run(name, func(t *testing.T) {
			useBundle(t, fstest.MapFS{"bundle.tar.gz": {Data: archive}})
			if _, err := Write(filepath.Join(t.TempDir(), "copy"), ""); err == nil {
				t.Fatal("accepted a broken archive")
			}
		})
	}
}

func TestRewriteLeavesHostlessPathsAlone(t *testing.T) {
	if got := withoutHost("uam"); got != "" {
		t.Fatalf("withoutHost(uam) = %q", got)
	}
	r := newRewriter("example.com/a/b", "example.com/a/b")
	if len(r) != 0 {
		t.Fatalf("same path made %d replacements", len(r))
	}
	in := []byte("example.com/a/b")
	if got := r.rewrite(in); string(got) != string(in) {
		t.Fatalf("rewrite = %q", got)
	}
}
