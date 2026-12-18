package spectools

import (
	"context"
	"crypto/x509"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
)

const (
	validCatalogs = "catalogs:\n  - name: corp\n    url: https://git.corp.example/speckit/catalog.json\n    priority: 1\n"
	validConfig   = "schema: spec-driven\ncontext: |\n  Corp services\n"
)

func TestCleanOrgSource(t *testing.T) {
	for _, tc := range []struct{ in, want, err string }{
		{"", "", ""},
		{"  ", "", ""},
		{"/etc/corp/constitution.md", "/etc/corp/constitution.md", ""},
		{" ~/corp/constitution.md ", "~/corp/constitution.md", ""},
		{"https://git.corp.example/c.md", "https://git.corp.example/c.md", ""},
		{"HTTPS://git.corp.example/c.md", "HTTPS://git.corp.example/c.md", ""},
		{"http://git.corp.example/c.md", "", "not http://"},
		{"ftp://git.corp.example/c.md", "", "absolute path"},
		{"corp/constitution.md", "", "absolute path"},
		{"~", "", "absolute path"},
		{"/etc/corp\n.md", "", "control characters"},
		{"/" + strings.Repeat("a", MaxOrgSource), "", "at most 2048 bytes"},
		{"https:///c.md", "", "must name a host"},
		{"https://user:secret@git.corp.example/c.md", "", "user name or password"},
		{"https://git.corp.example/%zz", "", "not a valid address"},
	} {
		got, err := CleanOrgSource(tc.in)
		if got != tc.want || (err == nil) != (tc.err == "") || err != nil && !strings.Contains(err.Error(), tc.err) {
			t.Errorf("CleanOrgSource(%q) = %q, %v; want %q, %q", tc.in, got, err, tc.want, tc.err)
		}
	}
}

func TestOrgSources(t *testing.T) {
	defaults := map[string]string{OrgConstitution: "/corp/c.md", OrgExtensionCatalogs: "https://git.corp.example/cat.yml", OrgOpenSpecConfig: "/corp/config.yaml"}
	got, err := OrgSources(SpecKit, defaults, nil)
	if err != nil || !reflect.DeepEqual(got, map[string]string{OrgConstitution: "/corp/c.md", OrgExtensionCatalogs: "https://git.corp.example/cat.yml"}) {
		t.Fatalf("defaults = %v, %v", got, err)
	}
	got, err = OrgSources(SpecKit, defaults, map[string]OrgOverride{OrgConstitution: {Source: " ~/mine.md "}, OrgExtensionCatalogs: {Source: "/x", Skip: true}})
	if err != nil || !reflect.DeepEqual(got, map[string]string{OrgConstitution: "~/mine.md", OrgExtensionCatalogs: ""}) {
		t.Fatalf("overrides = %v, %v", got, err)
	}
	for _, o := range []map[string]OrgOverride{
		{OrgOpenSpecConfig: {Source: "/x"}},
		{"readme": {Source: "/x"}},
		{OrgConstitution: {Source: "http://git.corp.example/c.md"}},
	} {
		if _, err := OrgSources(SpecKit, defaults, o); err == nil || !strings.HasPrefix(err.Error(), "org_files: ") {
			t.Errorf("OrgSources(%v) = %v", o, err)
		}
	}
	if OrgKindTool(OrgOpenSpecConfig) != OpenSpec || OrgKindTool("x") != "" || toolLabel("x") != "x" {
		t.Error("OrgKindTool or toolLabel")
	}
}

// The preview lists the sources set for each init, in setup order, and
// marks a target the folder has as kept; it reads no source.
func TestPreviewOrgFiles(t *testing.T) {
	dir := fixture(t, "")
	look := func(name string) (string, error) { return "/usr/bin/" + name, nil }
	sources := map[string]string{OrgConstitution: "/missing/c.md", OrgExtensionCatalogs: "https://git.corp.example/cat.yml", OrgOpenSpecConfig: "~/config.yaml"}
	st := Detect(dir, look)
	st.PreviewOrgFiles(dir, sources)
	want := []OrgFile{
		{Kind: OrgConstitution, Label: "Constitution", Source: "/missing/c.md", Origin: OriginFile, Target: ".specify/memory/constitution.md", State: OrgAdd},
		{Kind: OrgExtensionCatalogs, Label: "Extension catalogs", Source: "https://git.corp.example/cat.yml", Origin: OriginAddress, Target: ".specify/extension-catalogs.yml", State: OrgAdd},
	}
	if got := st.Find(SpecKit).Setup.OrgFiles; !reflect.DeepEqual(got, want) {
		t.Fatalf("speckit = %+v", got)
	}
	if got := st.Find(OpenSpec).Setup.OrgFiles; len(got) != 1 || got[0].Kind != OrgOpenSpecConfig || got[0].Origin != OriginFile {
		t.Fatalf("openspec = %+v", got)
	}

	// .specify as a link is not a Spec Kit set-up, but the file through it
	// is the Project's: kept.
	write(t, dir, "corp-specify/memory/constitution.md", "# Ours\n")
	if err := os.Symlink("corp-specify", filepath.Join(dir, ".specify")); err != nil {
		t.Fatal(err)
	}
	st = Detect(dir, look)
	st.PreviewOrgFiles(dir, map[string]string{OrgConstitution: "/missing/c.md"})
	if got := st.Find(SpecKit).Setup.OrgFiles; len(got) != 1 || got[0].State != OrgKept {
		t.Fatalf("kept = %+v", got)
	}

	// No source set, or no init offered: nothing listed.
	st = Detect(dir, nil)
	st.PreviewOrgFiles(dir, sources)
	for _, tool := range st.Tools {
		if tool.Setup != nil {
			t.Fatalf("no CLI = %+v", tool.Setup)
		}
	}
	st = Detect(dir, look)
	st.PreviewOrgFiles(dir, nil)
	if st.Find(SpecKit).Setup.OrgFiles != nil {
		t.Fatal("listed without sources")
	}
}

// AddOrgFiles reads local files, ~/ from the service user's home, and
// writes each one the folder lacks, 0644, without touching other tools'.
func TestAddOrgFilesFromFiles(t *testing.T) {
	dir := fixture(t, "")
	home := os.Getenv("HOME")
	write(t, home, "corp/constitution.md", "# Corp constitution\n")
	src := t.TempDir()
	write(t, src, "catalogs.yml", validCatalogs)
	sources := map[string]string{OrgConstitution: "~/corp/constitution.md", OrgExtensionCatalogs: filepath.Join(src, "catalogs.yml"), OrgOpenSpecConfig: "/missing/config.yaml"}
	if _, err := AddOrgFiles(t.Context(), dir, SpecKit, sources, nil, nil); err != nil {
		t.Fatalf("AddOrgFiles = %+v", err)
	}
	if got := readFile(t, dir, ".specify/memory/constitution.md"); got != "# Corp constitution\n" {
		t.Fatalf("constitution = %q", got)
	}
	if got := readFile(t, dir, ".specify/extension-catalogs.yml"); got != validCatalogs {
		t.Fatalf("catalogs = %q", got)
	}
	info, err := os.Stat(filepath.Join(dir, ".specify/memory/constitution.md"))
	if err != nil || info.Mode().Perm() != 0o644&^currentUmask() {
		t.Fatalf("mode = %v, %v", info.Mode(), err)
	}
	if _, err := os.Lstat(filepath.Join(dir, "openspec")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("openspec written for a Spec Kit setup: %v", err)
	}

	// A kept target is neither read nor replaced; nothing left to add is
	// no error.
	write(t, src, "catalogs.yml", "not: [valid")
	if _, err := AddOrgFiles(t.Context(), dir, SpecKit, sources, nil, nil); err != nil {
		t.Fatalf("kept = %+v", err)
	}
	if got := readFile(t, dir, ".specify/extension-catalogs.yml"); got != validCatalogs {
		t.Fatalf("kept catalogs replaced: %q", got)
	}
	if _, err := AddOrgFiles(t.Context(), dir, SpecKit, map[string]string{OrgConstitution: ""}, nil, nil); err != nil {
		t.Fatalf("no sources = %+v", err)
	}
}

func currentUmask() fs.FileMode {
	old := syscall.Umask(0)
	syscall.Umask(old)
	return fs.FileMode(old)
}

func TestAddOrgFilesFileErrors(t *testing.T) {
	src := t.TempDir()
	big := filepath.Join(src, "big.md")
	if err := os.WriteFile(big, make([]byte, maxFileBytes+1), 0o600); err != nil {
		t.Fatal(err)
	}
	fifo := filepath.Join(src, "pipe")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Fatal(err)
	}
	locked := filepath.Join(src, "locked.md")
	if err := os.WriteFile(locked, []byte("x"), 0o000); err != nil {
		t.Fatal(err)
	}
	cases := map[string]string{
		big:                         "larger than 1 MiB",
		src:                         "not a regular file",
		fifo:                        "not a regular file",
		filepath.Join(src, "gone"):  "no such file",
		"relative/constitution.md":  "the source is not valid",
		"http://git.corp.example/c": "the source is not valid",
	}
	if os.Geteuid() != 0 {
		cases[locked] = "permission denied"
	}
	for source, want := range cases {
		dir := fixture(t, "")
		_, err := AddOrgFiles(t.Context(), dir, SpecKit, map[string]string{OrgConstitution: source}, nil, nil)
		if err == nil || *err != (OrgError{Kind: OrgConstitution, Stage: StageFetch, Message: want}) {
			t.Errorf("%s = %+v, want %q", source, err, want)
		}
		if entries, _ := os.ReadDir(dir); len(entries) != 0 {
			t.Errorf("%s wrote %v", source, entries)
		}
	}
	if b, msg := readSource("~/x"); b != nil || msg != "no such file" {
		t.Errorf("~/x = %q", msg)
	}
	t.Setenv("HOME", "")
	if _, msg := readSource("~/x"); msg != "no home folder for ~/" {
		t.Errorf("no HOME = %q", msg)
	}
	if fileMessage(errors.New("odd")) != "cannot be read" {
		t.Error("fileMessage default")
	}
}

// orgServer serves paths from routes; an unknown path is 404.
func orgServer(t *testing.T, routes map[string]http.HandlerFunc) *httptest.Server {
	t.Helper()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if h, ok := routes[r.URL.Path]; ok {
			h(w, r)
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func body(text string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(text)) }
}

func TestAddOrgFilesFromAddresses(t *testing.T) {
	var cookies, auth []string
	srv := orgServer(t, map[string]http.HandlerFunc{
		"/constitution.md": func(w http.ResponseWriter, r *http.Request) {
			cookies, auth = append(cookies, r.Header.Get("Cookie")), append(auth, r.Header.Get("Authorization"))
			_, _ = w.Write([]byte("# Corp\n"))
		},
		"/moved": func(w http.ResponseWriter, r *http.Request) {
			http.SetCookie(w, &http.Cookie{Name: "session", Value: "x"})
			http.Redirect(w, r, "/constitution.md", http.StatusFound)
		},
		"/catalogs.yml": body(validCatalogs),
		"/config.yaml":  body(validConfig),
	})
	rt := srv.Client().Transport
	dir := fixture(t, "")
	sources := map[string]string{OrgConstitution: srv.URL + "/moved", OrgExtensionCatalogs: srv.URL + "/catalogs.yml"}
	if _, err := AddOrgFiles(t.Context(), dir, SpecKit, sources, rt, nil); err != nil {
		t.Fatalf("speckit = %+v", err)
	}
	if readFile(t, dir, ".specify/memory/constitution.md") != "# Corp\n" || readFile(t, dir, ".specify/extension-catalogs.yml") != validCatalogs {
		t.Fatal("speckit files")
	}
	if strings.Join(cookies, "") != "" || strings.Join(auth, "") != "" {
		t.Fatalf("sent cookies %q, auth %q", cookies, auth)
	}
	if _, err := AddOrgFiles(t.Context(), dir, OpenSpec, map[string]string{OrgOpenSpecConfig: srv.URL + "/config.yaml"}, rt, nil); err != nil {
		t.Fatalf("openspec = %+v", err)
	}
	if readFile(t, dir, "openspec/config.yaml") != validConfig {
		t.Fatal("openspec file")
	}
}

func TestAddOrgFilesDownloadErrors(t *testing.T) {
	var sentAuth atomic.Bool
	defer func() {
		if sentAuth.Load() {
			t.Error("a redirect sent credentials")
		}
	}()
	plain := httptest.NewServer(body("# Corp\n"))
	t.Cleanup(plain.Close)
	srv := orgServer(t, map[string]http.HandlerFunc{
		"/to-http": func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, plain.URL+"/c.md", http.StatusFound)
		},
		"/loop": func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/loop", http.StatusFound) },
		"/to-user": func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://user:secret@"+r.Host+"/c.md", http.StatusFound)
		},
		"/c.md": func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "" {
				sentAuth.Store(true)
			}
			_, _ = w.Write([]byte("# Corp\n"))
		},
		"/big": func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write(make([]byte, maxFileBytes+1))
		},
		"/big-chunked": func(w http.ResponseWriter, _ *http.Request) {
			for range 2 {
				_, _ = w.Write(make([]byte, maxFileBytes/2+1))
				w.(http.Flusher).Flush()
			}
		},
		"/error": func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "internal detail", http.StatusInternalServerError)
		},
	})
	closed := httptest.NewTLSServer(body("x"))
	closedURL := closed.URL
	closed.Close()
	u, _ := url.Parse(closedURL)
	for source, want := range map[string]string{
		srv.URL + "/to-http":     "redirect to a non-https address refused",
		srv.URL + "/loop":        "too many redirects",
		srv.URL + "/to-user":     "redirect to an address with a user name or password refused",
		srv.URL + "/big":         "larger than 1 MiB",
		srv.URL + "/big-chunked": "larger than 1 MiB",
		srv.URL + "/missing":     "HTTP 404",
		srv.URL + "/error":       "HTTP 500",
		closedURL + "/c.md":      "connection refused (" + u.Host + ")",
	} {
		dir := fixture(t, "")
		_, err := AddOrgFiles(t.Context(), dir, SpecKit, map[string]string{OrgConstitution: source}, srv.Client().Transport, nil)
		if err == nil || *err != (OrgError{Kind: OrgConstitution, Stage: StageFetch, Message: want}) {
			t.Errorf("%s = %+v, want %q", source, err, want)
		}
		if entries, _ := os.ReadDir(dir); len(entries) != 0 {
			t.Errorf("%s wrote %v", source, entries)
		}
	}

	// The service's own transport does not trust the test certificate.
	host := strings.TrimPrefix(srv.URL, "https://")
	if _, err := AddOrgFiles(t.Context(), fixture(t, ""), SpecKit, map[string]string{OrgConstitution: srv.URL + "/c.md"}, nil, nil); err == nil || err.Message != "certificate not trusted ("+host+")" {
		t.Errorf("untrusted = %+v", err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := AddOrgFiles(ctx, fixture(t, ""), SpecKit, map[string]string{OrgConstitution: srv.URL + "/c.md"}, srv.Client().Transport, nil); err == nil || err.Message != "download canceled" {
		t.Errorf("canceled = %+v", err)
	}
}

func TestNetMessage(t *testing.T) {
	u, _ := url.Parse("https://git.corp.example/path?token=secret")
	for err, want := range map[error]string{
		&net.DNSError{Name: "git.corp.example", IsTimeout: true}: "no answer within 30s (git.corp.example:443)",
		&net.DNSError{Name: "git.corp.example"}:                  "host not found (git.corp.example)",
		x509.UnknownAuthorityError{}:                             "certificate not trusted (git.corp.example:443)",
		context.DeadlineExceeded:                                 "no answer within 30s (git.corp.example:443)",
		&net.OpError{Err: timeoutErr{}}:                          "no answer within 30s (git.corp.example:443)",
		errors.New("tls: secret detail"):                         "download failed (git.corp.example:443)",
		fmt.Errorf("x: %w", syscall.ECONNREFUSED):                "connection refused (git.corp.example:443)",
		&url.Error{Err: errTooManyRedirects}:                     "too many redirects",
		&url.Error{Op: "Get", Err: context.Canceled}:             "download canceled",
	} {
		if got := netMessage(err, u); got != want {
			t.Errorf("netMessage(%v) = %q, want %q", err, got, want)
		}
	}
}

type timeoutErr struct{}

func (timeoutErr) Error() string   { return "timeout" }
func (timeoutErr) Timeout() bool   { return true }
func (timeoutErr) Temporary() bool { return true }

func TestOrgChecks(t *testing.T) {
	for _, tc := range []struct {
		check func([]byte) string
		in    string
		want  string
	}{
		{checkConstitution, "# Corp\n", ""},
		{checkConstitution, "\ufeff \n\t", "empty"},
		{checkConstitution, "\xff\xfe", "not valid UTF-8"},
		{checkCatalogs, validCatalogs, ""},
		{checkCatalogs, "catalogs: [valid", "not valid YAML"},
		{checkCatalogs, "- a\n- b\n", "not a YAML mapping"},
		{checkCatalogs, "", "not a YAML mapping"},
		{checkCatalogs, "catalogs: []\n", "catalogs must be a non-empty list"},
		{checkCatalogs, "catalogs: corp\n", "catalogs must be a non-empty list"},
		{checkCatalogs, "catalogs:\n  - corp\n", "catalogs: entry 1 is not a mapping"},
		{checkCatalogs, "catalogs:\n  - url: https://git.corp.example/a.json\n  - url: http://git.corp.example/b.json\n", "catalogs: entry 2 url must use https"},
		{checkCatalogs, "catalogs:\n  - url: https:///b.json\n", "catalogs: entry 1 url has no host"},
		{checkCatalogs, "catalogs:\n  - url: 5\n", "catalogs: entry 1 url must be a string"},
		{checkCatalogs, "catalogs:\n  - name: corp\n  - url: ''\n", "catalogs: no entry has a url"},
		{checkCatalogs, "catalogs:\n  - url: https://git.corp.example/a.json\n    priority: true\n", "catalogs: entry 1 priority must be an integer"},
		{checkCatalogs, "catalogs:\n  - url: https://git.corp.example/a.json\n    priority: '1'\n", "catalogs: entry 1 priority must be an integer"},
		{checkCatalogs, "catalogs:\n  - name: off\n  - url: https://git.corp.example/a.json\n    priority: 9223372036854775807\n", ""},
		{checkOpenSpecConfig, validConfig, ""},
		{checkOpenSpecConfig, "rules: {}\n", ""},
		{checkOpenSpecConfig, "context: [valid", "not valid YAML"},
		{checkOpenSpecConfig, "just text\n", "not a YAML mapping"},
		{checkOpenSpecConfig, "schema: [a]\n", "schema must be a string"},
	} {
		if got := tc.check([]byte(tc.in)); got != tc.want {
			t.Errorf("check(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// A file that fails its check stops the setup before any write; so does an
// invalid YAML of each kind.
func TestAddOrgFilesCheckFailsBeforeWriting(t *testing.T) {
	src := t.TempDir()
	write(t, src, "c.md", "# Corp\n")
	write(t, src, "bad.yml", "catalogs: [valid")
	write(t, src, "bad-config.yaml", "schema: [valid")
	write(t, src, "blank.md", "  \n")
	for _, tc := range []struct {
		tool    string
		sources map[string]string
		kind    string
		want    string
	}{
		{SpecKit, map[string]string{OrgConstitution: filepath.Join(src, "c.md"), OrgExtensionCatalogs: filepath.Join(src, "bad.yml")}, OrgExtensionCatalogs, "not valid YAML"},
		{SpecKit, map[string]string{OrgConstitution: filepath.Join(src, "blank.md")}, OrgConstitution, "empty"},
		{OpenSpec, map[string]string{OrgOpenSpecConfig: filepath.Join(src, "bad-config.yaml")}, OrgOpenSpecConfig, "not valid YAML"},
	} {
		dir := fixture(t, "")
		_, err := AddOrgFiles(t.Context(), dir, tc.tool, tc.sources, nil, nil)
		if err == nil || *err != (OrgError{Kind: tc.kind, Stage: StageCheck, Message: tc.want}) {
			t.Errorf("%v = %+v", tc.sources, err)
		}
		if entries, _ := os.ReadDir(dir); len(entries) != 0 {
			t.Errorf("%v wrote %v", tc.sources, entries)
		}
	}
}

// A file that appears after the check is never replaced: the write fails
// and the files and folders this attempt made are removed.
func TestAddOrgFilesNeverOverwrites(t *testing.T) {
	dir := fixture(t, "")
	src := t.TempDir()
	write(t, src, "c.md", "# Corp\n")
	srv := orgServer(t, map[string]http.HandlerFunc{
		"/catalogs.yml": func(w http.ResponseWriter, _ *http.Request) {
			// Someone else writes the target while UAM downloads it.
			write(t, dir, ".specify/extension-catalogs.yml", "theirs")
			_, _ = w.Write([]byte(validCatalogs))
		},
	})
	sources := map[string]string{OrgConstitution: filepath.Join(src, "c.md"), OrgExtensionCatalogs: srv.URL + "/catalogs.yml"}
	_, err := AddOrgFiles(t.Context(), dir, SpecKit, sources, srv.Client().Transport, nil)
	if err == nil || *err != (OrgError{Kind: OrgExtensionCatalogs, Stage: StageWrite, Message: ".specify/extension-catalogs.yml already exists"}) {
		t.Fatalf("race = %+v", err)
	}
	if got := readFile(t, dir, ".specify/extension-catalogs.yml"); got != "theirs" {
		t.Fatalf("replaced: %q", got)
	}
	if _, err := os.Lstat(filepath.Join(dir, ".specify/memory")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("constitution or its folder left behind: %v", err)
	}
}

func TestAddOrgFilesWriteErrors(t *testing.T) {
	src := t.TempDir()
	write(t, src, "config.yaml", validConfig)
	sources := map[string]string{OrgOpenSpecConfig: filepath.Join(src, "config.yaml")}

	// openspec is a file, so its config cannot be created.
	dir := fixture(t, "")
	write(t, dir, "openspec", "a file")
	if _, err := AddOrgFiles(t.Context(), dir, OpenSpec, sources, nil, nil); err == nil || err.Message != "cannot create openspec/config.yaml" || err.Stage != StageWrite {
		t.Fatalf("file in the way = %+v", err)
	}

	// A folder that cannot be created.
	if os.Geteuid() != 0 {
		dir = fixture(t, "")
		if err := os.Chmod(dir, 0o500); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
		if _, err := AddOrgFiles(t.Context(), dir, OpenSpec, sources, nil, nil); err == nil || err.Message != "cannot create openspec" {
			t.Fatalf("read-only = %+v", err)
		}
	}

	// A folder that is gone.
	if _, err := writeOrgFiles(filepath.Join(src, "gone"), []orgData{{kind: OrgOpenSpecConfig, target: "openspec/config.yaml"}}); err == nil || err.Message != "the Project folder cannot be opened" {
		t.Fatalf("gone = %+v", err)
	}
}

// Remove takes back what AddOrgFiles made, and keeps a folder someone else
// put files in.
func TestOrgWrittenRemove(t *testing.T) {
	dir := fixture(t, "")
	src := t.TempDir()
	write(t, src, "c.md", "# Corp\n")
	written, err := AddOrgFiles(t.Context(), dir, SpecKit, map[string]string{OrgConstitution: filepath.Join(src, "c.md")}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	write(t, dir, ".specify/scripts/x", "init's")
	written.Remove(dir)
	if readFile(t, dir, ".specify/scripts/x") != "init's" {
		t.Fatal("init's file removed")
	}
	if _, err := os.Lstat(filepath.Join(dir, ".specify/memory")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("constitution folder kept: %v", err)
	}
	// Nothing made, or a folder that is gone, is a no-op.
	OrgWritten{}.Remove(dir)
	written.Remove(filepath.Join(dir, "gone"))
}
