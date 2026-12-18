package spectools

import (
	"cmp"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"
)

// Org file kinds: files an organisation publishes that a setup adds to the
// Project before the tool's init command runs. Each init keeps a file it
// finds, so the organisation's version is the one the Project starts with.
const (
	OrgConstitution      = "constitution"
	OrgExtensionCatalogs = "extension_catalogs"
	OrgOpenSpecConfig    = "openspec_config"
)

// Where an org file comes from: a file on this machine or an https address.
const (
	OriginFile    = "file"
	OriginAddress = "address"
)

// An org file's state in the Project's folder: added by the setup, or kept
// because the folder already has a file there.
const (
	OrgAdd  = "add"
	OrgKept = "kept"
)

// The stage an org file failed at.
const (
	StageFetch = "fetch"
	StageCheck = "check"
	StageWrite = "write"
)

// MaxOrgSource caps an org file source's length in bytes.
const MaxOrgSource = 2048

// OrgFetchTimeout bounds one download, body included.
const OrgFetchTimeout = 30 * time.Second

// maxRedirects caps the redirects one download follows.
const maxRedirects = 10

type orgKind struct {
	kind, tool, label, target string
	// check returns why the contents cannot be used, or "".
	check func([]byte) string
}

// orgKinds are the org files, in the order setup lists and fetches them.
var orgKinds = []orgKind{
	{OrgConstitution, SpecKit, "Constitution", ".specify/memory/constitution.md", checkConstitution},
	{OrgExtensionCatalogs, SpecKit, "Extension catalogs", ".specify/extension-catalogs.yml", checkCatalogs},
	{OrgOpenSpecConfig, OpenSpec, "Project config", "openspec/config.yaml", checkOpenSpecConfig},
}

// OrgFile is one org file an init setup adds, as the setup preview lists it.
type OrgFile struct {
	Kind   string `json:"kind"`
	Label  string `json:"label"`
	Source string `json:"source"`
	Origin string `json:"origin"`
	Target string `json:"target"`
	State  string `json:"state"`
}

// OrgError is why a setup wrote no org file and ran nothing. Message is
// short and never holds a response body or file contents.
type OrgError struct {
	Kind    string `json:"kind"`
	Stage   string `json:"stage"`
	Message string `json:"message"`
}

// OrgOverride changes one org file for one setup: another source, or skip.
type OrgOverride struct {
	Source string `json:"source"`
	Skip   bool   `json:"skip"`
}

// OrgKindTool is the tool org file kind belongs to, "" for an unknown kind.
func OrgKindTool(kind string) string {
	for _, k := range orgKinds {
		if k.kind == kind {
			return k.tool
		}
	}
	return ""
}

// CleanOrgSource trims source and checks it is "", an absolute path, a
// path starting with ~/ or an https address with a host and no user name.
func CleanOrgSource(source string) (string, error) {
	source = strings.TrimSpace(source)
	switch {
	case source == "":
		return "", nil
	case len(source) > MaxOrgSource:
		return "", fmt.Errorf("must be at most %d bytes", MaxOrgSource)
	case strings.IndexFunc(source, unicode.IsControl) >= 0:
		return "", errors.New("must not contain control characters")
	case strings.HasPrefix(source, "~/"), filepath.IsAbs(source):
		return source, nil
	case hasScheme(source, "http://"):
		return "", errors.New("must use https://, not http://")
	case !isAddress(source):
		return "", errors.New("must be an absolute path, a path starting with ~/ or an https:// address")
	}
	u, err := url.Parse(source)
	switch {
	case err != nil:
		return "", errors.New("is not a valid address")
	case u.Hostname() == "":
		return "", errors.New("must name a host")
	case u.User != nil:
		return "", errors.New("must not contain a user name or password")
	}
	return source, nil
}

func hasScheme(s, scheme string) bool {
	return len(s) >= len(scheme) && strings.EqualFold(s[:len(scheme)], scheme)
}

func isAddress(source string) bool { return hasScheme(source, "https://") }

func originOf(source string) string {
	if isAddress(source) {
		return OriginAddress
	}
	return OriginFile
}

// OrgSources is the org file source of each kind a setup of tool uses:
// defaults, by kind, changed by overrides. A skipped kind has no source. An
// override of an unknown kind, of another tool's kind or with an invalid
// source is an error.
func OrgSources(tool string, defaults map[string]string, overrides map[string]OrgOverride) (map[string]string, error) {
	out := make(map[string]string)
	for kind, o := range overrides {
		if owner := OrgKindTool(kind); owner != tool {
			return nil, fmt.Errorf("org_files: %s is not a %s file", kind, toolLabel(tool))
		}
		if o.Skip {
			out[kind] = ""
			continue
		}
		src, err := CleanOrgSource(o.Source)
		if err != nil {
			return nil, fmt.Errorf("org_files: %s source %w", kind, err)
		}
		out[kind] = src
	}
	for _, k := range orgKinds {
		if _, changed := out[k.kind]; !changed && k.tool == tool {
			out[k.kind] = defaults[k.kind]
		}
	}
	return out, nil
}

func toolLabel(tool string) string {
	switch tool {
	case SpecKit:
		return "Spec Kit"
	case OpenSpec:
		return "OpenSpec"
	}
	return tool
}

// PreviewOrgFiles lists in each init preview the org files sources names
// for its tool, in setup order; a file whose target dir already has is
// kept. It reads no source. Spec Kit's go to the Project's specs repo
// folder when it has one (OrgDir); an OpenSpec store gets none.
func (s *Status) PreviewOrgFiles(dir string, sources map[string]string) {
	for i := range s.Tools {
		tool := &s.Tools[i]
		if tool.Setup == nil || tool.Setup.Mode != ModeInit || tool.Setup.Store != "" {
			continue
		}
		var t *tree
		for _, k := range orgKinds {
			src := sources[k.kind]
			if k.tool != tool.Tool || src == "" {
				continue
			}
			if t == nil {
				t = openTree(s.ToolDir(tool.Tool, dir))
			}
			state := OrgAdd
			if t.lstat(k.target) != nil {
				state = OrgKept
			}
			tool.Setup.OrgFiles = append(tool.Setup.OrgFiles, OrgFile{Kind: k.kind, Label: k.label, Source: src, Origin: originOf(src), Target: k.target, State: state})
		}
		t.close()
	}
}

// ToolDir is the folder tool's set-up and its org files go in: the
// Project's specs repo folder for Spec Kit when it has one, else dir.
func (s *Status) ToolDir(tool, dir string) string {
	if s.specs != nil && tool == SpecKit {
		return s.specs.Dir
	}
	return dir
}

type orgData struct {
	kind, target string
	data         []byte
}

// OrgWritten is what one AddOrgFiles call made in the folder, in order:
// folders and files.
type OrgWritten struct{ made []string }

// Remove takes back the files and folders w made in dir, latest first. A
// folder that is not empty now, such as one an init command put files in,
// stays.
func (w OrgWritten) Remove(dir string) {
	if len(w.made) == 0 {
		return
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return
	}
	defer func() { _ = root.Close() }()
	removeMade(root, w.made)
}

func removeMade(root *os.Root, made []string) {
	for i := len(made) - 1; i >= 0; i-- {
		_ = root.Remove(made[i])
	}
}

// AddOrgFiles fetches and checks each org file sources names for tool
// whose target dir lacks, then writes them all into dir, never replacing a
// file, and returns what it made. Nothing is written until every file is
// fetched and checked; a failed write removes what this call wrote. rt nil
// downloads with the service's proxy settings. ready, when set, runs just
// before the first write; its error stops the setup at the write stage. The
// first failure is returned.
func AddOrgFiles(ctx context.Context, dir, tool string, sources map[string]string, rt http.RoundTripper, ready func() error) (OrgWritten, *OrgError) {
	t := openTree(dir)
	var files []orgData
	for _, k := range orgKinds {
		src := sources[k.kind]
		if k.tool != tool || src == "" || t.lstat(k.target) != nil {
			continue
		}
		data, msg := fetchOrg(ctx, src, rt)
		if msg != "" {
			t.close()
			return OrgWritten{}, &OrgError{Kind: k.kind, Stage: StageFetch, Message: msg}
		}
		if msg := k.check(data); msg != "" {
			t.close()
			return OrgWritten{}, &OrgError{Kind: k.kind, Stage: StageCheck, Message: msg}
		}
		files = append(files, orgData{kind: k.kind, target: k.target, data: data})
	}
	t.close()
	if len(files) == 0 {
		return OrgWritten{}, nil
	}
	if ready != nil {
		if err := ready(); err != nil {
			return OrgWritten{}, &OrgError{Kind: files[0].kind, Stage: StageWrite, Message: err.Error()}
		}
	}
	return writeOrgFiles(dir, files)
}

// fetchOrg reads source, at most maxFileBytes, and returns its contents or
// why it could not.
func fetchOrg(ctx context.Context, source string, rt http.RoundTripper) ([]byte, string) {
	source, err := CleanOrgSource(source)
	if err != nil || source == "" {
		return nil, "the source is not valid"
	}
	if isAddress(source) {
		return download(ctx, source, rt, maxFileBytes)
	}
	return readSource(source)
}

// readSource reads a regular file at most maxFileBytes long. A leading ~/
// is the service user's home folder. The file opens without blocking, so a
// named pipe is refused rather than waited on.
func readSource(name string) ([]byte, string) {
	if rest, ok := strings.CutPrefix(name, "~/"); ok {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, "no home folder for ~/"
		}
		name = filepath.Join(home, rest)
	}
	f, err := os.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0) // #nosec G304 -- the owner's own org file path from Settings or the setup dialog.
	if err != nil {
		return nil, fileMessage(err)
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	switch {
	case err != nil:
		return nil, fileMessage(err)
	case !info.Mode().IsRegular():
		return nil, "not a regular file"
	case info.Size() > maxFileBytes:
		return nil, "larger than 1 MiB"
	}
	b, err := io.ReadAll(io.LimitReader(f, maxFileBytes+1))
	switch {
	case err != nil:
		return nil, fileMessage(err)
	case len(b) > maxFileBytes:
		return nil, "larger than 1 MiB"
	}
	return b, ""
}

func fileMessage(err error) string {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "no such file"
	case errors.Is(err, fs.ErrPermission):
		return "permission denied"
	}
	return "cannot be read"
}

var (
	errRedirectNotHTTPS = errors.New("redirect to a non-https address refused")
	errRedirectUser     = errors.New("redirect to an address with a user name or password refused")
	errRedirectNoHost   = errors.New("redirect to an address with no host refused")
	errTooManyRedirects = errors.New("too many redirects")
)

// sharedOrgTransport is the one transport every download uses, so idle
// connections are reused and capped rather than left per call.
var sharedOrgTransport = sync.OnceValue(orgTransport)

// orgTransport is the service's transport: its proxy settings, no
// credentials.
func orgTransport() http.RoundTripper {
	if t, ok := http.DefaultTransport.(*http.Transport); ok {
		t = t.Clone()
		t.Proxy = http.ProxyFromEnvironment
		return t
	}
	return http.DefaultTransport
}

// download GETs source over rt within OrgFetchTimeout, with no cookies or
// credentials, following redirects to https only, and accepts status 200
// with a body of at most limit bytes, a whole number of MiB.
func download(ctx context.Context, source string, rt http.RoundTripper, limit int64) ([]byte, string) {
	if rt == nil {
		rt = sharedOrgTransport()
	}
	client := &http.Client{Transport: rt, Timeout: OrgFetchTimeout, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		switch {
		case req.URL.Scheme != "https":
			return errRedirectNotHTTPS
		case req.URL.User != nil:
			return errRedirectUser
		case req.URL.Hostname() == "":
			return errRedirectNoHost
		case len(via) >= maxRedirects:
			return errTooManyRedirects
		}
		return nil
	}}
	// Redirects are checked the same way (CheckRedirect).
	if p := catalogURLProblem(source); p != "" {
		return nil, "the address " + p
	}
	u, _ := url.Parse(source)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, "the source is not valid"
	}
	resp, err := client.Do(req) // #nosec G107 G704 -- the owner's own https address from Settings or the setup dialog.
	if err != nil {
		return nil, netMessage(err, u)
	}
	defer func() { _ = resp.Body.Close() }()
	switch {
	case resp.StatusCode != http.StatusOK:
		return nil, fmt.Sprintf("HTTP %d", resp.StatusCode)
	case resp.ContentLength > limit:
		return nil, fmt.Sprintf("larger than %d MiB", limit>>20)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	switch {
	case err != nil:
		return nil, netMessage(err, u)
	case int64(len(b)) > limit:
		return nil, fmt.Sprintf("larger than %d MiB", limit>>20)
	}
	return b, ""
}

// netMessage is a short reason a download from u failed, naming its host
// and port but no path, query or error text from the server.
func netMessage(err error, u *url.URL) string {
	port := u.Port()
	if port == "" {
		port = "443"
	}
	host := net.JoinHostPort(u.Hostname(), port)
	var dns *net.DNSError
	var unknownCA x509.UnknownAuthorityError
	var hostname x509.HostnameError
	var invalid x509.CertificateInvalidError
	var verify *tls.CertificateVerificationError
	var netErr net.Error
	switch {
	case errors.Is(err, errRedirectNotHTTPS):
		return errRedirectNotHTTPS.Error()
	case errors.Is(err, errRedirectUser):
		return errRedirectUser.Error()
	case errors.Is(err, errRedirectNoHost):
		return errRedirectNoHost.Error()
	case errors.Is(err, errTooManyRedirects):
		return errTooManyRedirects.Error()
	case errors.Is(err, syscall.ECONNREFUSED):
		return "connection refused (" + host + ")"
	case errors.As(err, &dns) && !dns.IsTimeout:
		return "host not found (" + u.Hostname() + ")"
	case errors.As(err, &unknownCA), errors.As(err, &hostname), errors.As(err, &invalid), errors.As(err, &verify):
		return "certificate not trusted (" + host + ")"
	case errors.Is(err, context.Canceled):
		return "download canceled"
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &netErr) && netErr.Timeout():
		return fmt.Sprintf("no answer within %s (%s)", OrgFetchTimeout, host)
	}
	return "download failed (" + host + ")"
}

func checkConstitution(b []byte) string {
	switch {
	case !utf8.Valid(b):
		return "not valid UTF-8"
	case strings.TrimSpace(strings.TrimPrefix(string(b), "\ufeff")) == "":
		return "empty"
	}
	return ""
}

// yamlMapping decodes b's first document as a mapping with text keys.
func yamlMapping(b []byte) (map[string]any, string) {
	var doc any
	if err := decodeYAML(b, &doc); err != nil {
		return nil, "not valid YAML"
	}
	m, ok := doc.(map[string]any)
	if !ok {
		return nil, "not a YAML mapping"
	}
	return m, ""
}

// checkCatalogs checks an extension-catalogs.yml (parseCatalogs).
func checkCatalogs(b []byte) string {
	_, msg := parseCatalogs(b)
	return msg
}

// maxCatalogs caps the entries of a catalogs file.
const maxCatalogs = 16

// parseCatalogs checks an extension-catalogs.yml as Spec Kit's loader
// reads it, and returns its entries with a url in file order, or why the
// file cannot be used: a non-empty catalogs list of at most maxCatalogs
// mappings, at least one with a url, every url an https address with a
// host and no user name, password or control character, and every
// priority an integer, and names unique and not SourceBuiltin, so each
// names one catalog for installs. An entry without a name is named by its
// url's host; one without a priority takes its position.
func parseCatalogs(b []byte) ([]Catalog, string) {
	m, msg := yamlMapping(b)
	if msg != "" {
		return nil, msg
	}
	list, ok := m["catalogs"].([]any)
	switch {
	case !ok || len(list) == 0:
		return nil, "catalogs must be a non-empty list"
	case len(list) > maxCatalogs:
		return nil, fmt.Sprintf("catalogs: at most %d entries", maxCatalogs)
	}
	var out []Catalog
	// taken maps each name used to the entry that uses it.
	taken := map[string]int{}
	for i, e := range list {
		n := i + 1
		entry, ok := e.(map[string]any)
		if !ok {
			return nil, fmt.Sprintf("catalogs: entry %d is not a mapping", n)
		}
		priority := n
		switch p := entry["priority"].(type) {
		case nil:
		case int:
			priority = p
		case int64, uint64:
			priority = math.MaxInt
		default:
			return nil, fmt.Sprintf("catalogs: entry %d priority must be an integer", n)
		}
		s, ok := entry["url"].(string)
		if !ok && entry["url"] != nil {
			return nil, fmt.Sprintf("catalogs: entry %d url must be a string", n)
		}
		if s == "" {
			continue
		}
		if p := catalogURLProblem(s); p != "" {
			return nil, fmt.Sprintf("catalogs: entry %d url %s", n, p)
		}
		u, _ := url.Parse(s)
		label, _ := entry["name"].(string)
		label = strings.TrimSpace(label)
		name := cmp.Or(label, u.Host)
		switch first, used := taken[name]; {
		case name == SourceBuiltin:
			return nil, fmt.Sprintf("catalogs: entry %d cannot be named %q", n, SourceBuiltin)
		case used && label == "":
			return nil, fmt.Sprintf("catalogs: entry %d has no name and the same host as entry %d (%s); give each catalog a name", n, first, name)
		case used:
			return nil, fmt.Sprintf("catalogs: entry %d name %q is also the name of entry %d", n, name, first)
		}
		taken[name] = n
		allowed, _ := entry["install_allowed"].(bool)
		out = append(out, Catalog{Name: name, URL: s, InstallAllowed: allowed, priority: priority})
	}
	if len(out) == 0 {
		return nil, "catalogs: no entry has a url"
	}
	return out, ""
}

// catalogURLProblem says why s cannot be a catalog address, or "".
func catalogURLProblem(s string) string {
	if strings.IndexFunc(s, unicode.IsControl) >= 0 {
		return "must not contain control characters"
	}
	u, err := url.Parse(s)
	switch {
	case err != nil || u.Scheme != "https":
		return "must use https"
	case u.Hostname() == "":
		return "has no host"
	case u.User != nil:
		return "must not contain a user name or password"
	}
	return ""
}

// checkOpenSpecConfig checks an openspec/config.yaml: a mapping whose
// schema, when set, is a string.
func checkOpenSpecConfig(b []byte) string {
	m, msg := yamlMapping(b)
	if msg != "" {
		return msg
	}
	switch m["schema"].(type) {
	case nil, string:
		return ""
	}
	return "schema must be a string"
}

// writeOrgFiles creates each file in dir, with its parent folders, never
// replacing one, and returns what it made. On a failure it removes the
// files and folders it made.
func writeOrgFiles(dir string, files []orgData) (OrgWritten, *OrgError) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return OrgWritten{}, &OrgError{Kind: files[0].kind, Stage: StageWrite, Message: "the Project folder cannot be opened"}
	}
	defer func() { _ = root.Close() }()
	var made []string
	undo := func(f orgData, msg string) (OrgWritten, *OrgError) {
		removeMade(root, made)
		return OrgWritten{}, &OrgError{Kind: f.kind, Stage: StageWrite, Message: msg}
	}
	for _, f := range files {
		parents, err := makeParents(root, path.Dir(f.target))
		made = append(made, parents...)
		if err != nil {
			return undo(f, "cannot create "+path.Dir(f.target))
		}
		out, err := root.OpenFile(f.target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644) // #nosec G302 -- a Project file the tool's own init would create readable.
		if errors.Is(err, fs.ErrExist) {
			return undo(f, f.target+" already exists")
		}
		if err != nil {
			return undo(f, "cannot create "+f.target)
		}
		made = append(made, f.target)
		_, err = out.Write(f.data)
		if cerr := out.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return undo(f, "cannot write "+f.target)
		}
	}
	return OrgWritten{made: made}, nil
}

// makeParents makes dir and each missing folder above it in root, and
// returns the ones it made, outermost first.
func makeParents(root *os.Root, dir string) ([]string, error) {
	var made []string
	parts := strings.Split(dir, "/")
	for i := range parts {
		p := strings.Join(parts[:i+1], "/")
		err := root.Mkdir(p, 0o755) // #nosec G301 -- a Project folder the tool's own init would create.
		switch {
		case err == nil:
			made = append(made, p)
		case !errors.Is(err, fs.ErrExist):
			return made, err
		}
	}
	return made, nil
}
