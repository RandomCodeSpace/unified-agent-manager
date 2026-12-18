package spectools

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// SourceBuiltin is the source of an extension that ships inside the
// specify CLI. An org catalog's entries have the catalog's name as source.
const SourceBuiltin = "builtin"

// CatalogTTL is how long the org catalogs are kept before they are read
// again.
const CatalogTTL = 10 * time.Minute

// maxBuiltins caps the built-in extension folders read, maxManifestBytes
// one extension.yml, and maxCatalogBytes one catalog download.
// maxCatalogDownloads caps the catalogs downloaded at once.
const (
	maxBuiltins         = 64
	maxManifestBytes    = 256 << 10
	maxCatalogBytes     = 4 << 20
	maxCatalogDownloads = 4
	maxProvidesBytes    = 1024
)

// builtinTimeout bounds the interpreter run that finds the built-ins;
// tests shorten it.
var builtinTimeout = 10 * time.Second

// builtinsScript prints the folder of the extensions bundled with the
// specify_cli package of the interpreter that runs it.
const builtinsScript = `import importlib.util,os;s=importlib.util.find_spec("specify_cli");print(os.path.join(os.path.dirname(s.origin),"core_pack","extensions"))`

// extensionID is Spec Kit's extension id format, starting with a letter
// or digit so it never reads as an option; extensionVersion a
// version UAM passes to --version.
var (
	extensionID      = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,127}$`)
	extensionVersion = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$`)
)

// Extension is a Spec Kit extension a Project can install: one of the
// specify CLI's built-ins or an org catalog entry.
type Extension struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	Description string `json:"description"`
	Author      string `json:"author"`
	Category    string `json:"category"`
	Effect      string `json:"effect"`
	Source      string `json:"source"`
	Builtin     bool   `json:"builtin"`
	// Installable: a built-in, or an entry with a version from a catalog
	// that allows installs.
	Installable bool   `json:"installable"`
	Commands    int    `json:"commands"`
	Hooks       int    `json:"hooks"`
	License     string `json:"license"`
	Repository  string `json:"repository"`
	// CatalogURL is the catalog an org entry installs from.
	CatalogURL string `json:"-"`
	// Provides is the names of its commands and hooks, space separated, for
	// suggestions to match.
	Provides string `json:"-"`
}

// Catalog is one catalog the org catalogs file lists. Error is why it
// could not be read; its entries are then missing.
type Catalog struct {
	Name           string `json:"name"`
	URL            string `json:"url"`
	InstallAllowed bool   `json:"install_allowed"`
	Error          string `json:"error"`

	priority int
}

// ExtensionList is what a Project can install: built-ins first, then org
// entries by catalog priority and name. Note says why built-ins or the
// catalogs file could not be read.
type ExtensionList struct {
	Catalogs   []Catalog
	Extensions []Extension
	Note       string
	// BuiltinsFailed and CatalogsFailed say the built-ins or the catalogs
	// file could not be read, so their entries are missing, not gone.
	BuiltinsFailed, CatalogsFailed bool
}

// ExtensionCache finds Spec Kit extensions and keeps them: the built-ins
// until specify changes, the org catalogs for CatalogTTL. The zero value
// is ready.
type ExtensionCache struct {
	mu sync.Mutex
	// builtinKey is the specify path and modification time the built-ins
	// were read for.
	builtinKey  string
	builtins    []Extension
	builtinNote string
	// orgSource is the catalogs file source the org list was read from, at
	// orgAt.
	orgSource string
	orgAt     time.Time
	org       orgList
	// builtinGen and orgGen count the reads started, so a read that ends
	// after a later one started keeps nothing.
	builtinGen, orgGen uint64

	now func() time.Time
}

type orgList struct {
	catalogs []Catalog
	entries  []Extension
	note     string
}

// List returns the built-ins of specify (its path, "" when not found) and
// the entries of the catalogs the catalogs file at source lists ("" for
// none). refresh reads both again. rt nil downloads with the service's
// proxy settings.
func (c *ExtensionCache) List(ctx context.Context, specify, source string, refresh bool, rt http.RoundTripper) ExtensionList {
	builtins, builtinNote := c.builtinList(ctx, specify, refresh)
	org := c.orgCatalogs(ctx, source, refresh, rt)
	out := ExtensionList{Catalogs: slices.Clone(org.catalogs), Extensions: append(slices.Clone(builtins), org.entries...), BuiltinsFailed: builtinNote != "", CatalogsFailed: org.note != ""}
	var notes []string
	for _, n := range []string{builtinNote, org.note} {
		if n != "" {
			notes = append(notes, n)
		}
	}
	out.Note = strings.Join(notes, "; ")
	return out
}

func (c *ExtensionCache) clock() time.Time {
	if c.now != nil {
		return c.now()
	}
	return time.Now()
}

func (c *ExtensionCache) builtinList(ctx context.Context, specify string, refresh bool) ([]Extension, string) {
	if specify == "" {
		return nil, ""
	}
	key := specify
	if info, err := os.Stat(specify); err == nil {
		key = fmt.Sprintf("%s\x00%d\x00%d", specify, info.ModTime().UnixNano(), info.Size())
	}
	c.mu.Lock()
	if !refresh && c.builtinKey == key {
		list, note := c.builtins, c.builtinNote
		c.mu.Unlock()
		return list, note
	}
	c.builtinGen++
	gen := c.builtinGen
	c.mu.Unlock()
	list, note := builtinExtensions(ctx, specify)
	if note != "" {
		note = "Built-in extensions: " + note
	}
	// A list the caller canceled, or older than a read started since, is
	// not kept.
	c.mu.Lock()
	if ctx.Err() == nil && gen == c.builtinGen {
		c.builtinKey, c.builtins, c.builtinNote = key, list, note
	}
	c.mu.Unlock()
	return list, note
}

// builtinExtensions runs the interpreter specify's first line names to
// find the folder of its bundled extensions and reads each one's manifest.
// The note says why none could be read.
func builtinExtensions(ctx context.Context, specify string) ([]Extension, string) {
	interp, note := interpreter(specify)
	if note != "" {
		return nil, note
	}
	rctx, cancel := context.WithTimeout(ctx, builtinTimeout)
	defer cancel()
	var stdout tailBuffer
	code, err := runGroup(rctx, "/", toolEnv(), []string{interp, "-I", "-c", builtinsScript}, &stdout, io.Discard)
	switch {
	case err != nil && rctx.Err() != nil && ctx.Err() == nil:
		return nil, fmt.Sprintf("specify's interpreter did not answer within %s", builtinTimeout)
	case err != nil:
		return nil, "specify's interpreter cannot run"
	case code != 0:
		return nil, fmt.Sprintf("specify's interpreter failed (exit %d)", code)
	}
	dir := strings.TrimSpace(stdout.String())
	if dir == "" || !filepath.IsAbs(dir) || strings.ContainsAny(dir, "\n\x00") {
		return nil, "specify's interpreter named no folder"
	}
	root, err := os.OpenRoot(dir) // #nosec G304 -- the folder specify's own interpreter reports for its bundled extensions.
	if err != nil {
		return nil, "the folder of built-in extensions cannot be read"
	}
	defer func() { _ = root.Close() }()
	entries, err := fsReadDir(root)
	if err != nil {
		return nil, "the folder of built-in extensions cannot be read"
	}
	var out []Extension
	for _, name := range entries {
		m, ok := readManifest(root, path.Join(name, "extension.yml"), maxManifestBytes)
		if !ok || !extensionID.MatchString(m.Extension.ID) {
			continue
		}
		e := m.extension()
		e.Source, e.Builtin, e.Installable = SourceBuiltin, true, true
		out = append(out, e)
	}
	slices.SortStableFunc(out, byName)
	return out, ""
}

// fsReadDir lists the first maxBuiltins subfolders of root, by name.
func fsReadDir(root *os.Root) ([]string, error) {
	f, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	// An empty folder answers io.EOF.
	entries, err := f.ReadDir(maxEntries)
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	var names []string
	for _, e := range entries {
		if e.IsDir() {
			names = append(names, e.Name())
		}
	}
	slices.Sort(names)
	return names[:min(len(names), maxBuiltins)], nil
}

// interpreter is the absolute interpreter specify's #! line names, with no
// arguments, or why there is none.
func interpreter(specify string) (string, string) {
	f, err := os.Open(specify) // #nosec G304 -- the specify CLI found on UAM's PATH.
	if err != nil {
		return "", "specify cannot be read"
	}
	defer func() { _ = f.Close() }()
	head := make([]byte, 512)
	n, _ := io.ReadFull(f, head)
	line, _, _ := strings.Cut(string(head[:n]), "\n")
	rest, ok := strings.CutPrefix(line, "#!")
	fields := strings.Fields(rest)
	if !ok || len(fields) != 1 || !filepath.IsAbs(fields[0]) {
		return "", "specify's first line names no interpreter"
	}
	return fields[0], ""
}

// manifest is the part of an extension.yml UAM reads.
type manifest struct {
	Extension struct {
		ID          string `yaml:"id"`
		Name        string `yaml:"name"`
		Version     string `yaml:"version"`
		Description string `yaml:"description"`
		Author      string `yaml:"author"`
		Category    string `yaml:"category"`
		Effect      string `yaml:"effect"`
		License     string `yaml:"license"`
		Repository  string `yaml:"repository"`
	} `yaml:"extension"`
	Provides struct {
		Commands []any `yaml:"commands"`
	} `yaml:"provides"`
	Hooks map[string]any `yaml:"hooks"`
	Tags  []string       `yaml:"tags"`
}

func (m manifest) extension() Extension {
	x := m.Extension
	var names []string
	for _, c := range m.Provides.Commands {
		if c, ok := c.(map[string]any); ok {
			if name, ok := c["name"].(string); ok {
				names = append(names, name)
			}
		}
	}
	names = append(names, slices.Sorted(maps.Keys(m.Hooks))...)
	return Extension{ID: x.ID, Name: cmp.Or(x.Name, x.ID), Version: x.Version, Description: x.Description, Author: x.Author, Category: x.Category, Effect: x.Effect, License: x.License, Repository: x.Repository, Commands: len(m.Provides.Commands), Hooks: len(m.Hooks), Provides: providesText(names)}
}

// providesText joins command and hook names, at most maxProvidesBytes.
func providesText(names []string) string {
	text := strings.Join(names, " ")
	if len(text) > maxProvidesBytes {
		text = strings.ToValidUTF8(text[:maxProvidesBytes], "")
	}
	return text
}

// readManifest reads the regular file name in root, at most limit bytes,
// as an extension.yml.
func readManifest(root *os.Root, name string, limit int64) (manifest, bool) {
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit {
		return manifest{}, false
	}
	f, err := root.Open(name)
	if err != nil {
		return manifest{}, false
	}
	defer func() { _ = f.Close() }()
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(b)) > limit {
		return manifest{}, false
	}
	var m manifest
	if decodeYAML(b, &m) != nil {
		return manifest{}, false
	}
	return m, true
}

func byName(a, b Extension) int {
	return cmp.Or(cmp.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)), cmp.Compare(a.ID, b.ID))
}

func (c *ExtensionCache) orgCatalogs(ctx context.Context, source string, refresh bool, rt http.RoundTripper) orgList {
	if source == "" {
		return orgList{}
	}
	c.mu.Lock()
	if !refresh && c.orgSource == source && c.clock().Sub(c.orgAt) < CatalogTTL {
		org := c.org
		c.mu.Unlock()
		return org
	}
	c.orgGen++
	gen := c.orgGen
	c.mu.Unlock()
	org := readOrgCatalogs(ctx, source, rt)
	c.mu.Lock()
	if ctx.Err() == nil && gen == c.orgGen {
		c.orgSource, c.orgAt, c.org = source, c.clock(), org
	}
	c.mu.Unlock()
	return org
}

// readOrgCatalogs fetches and checks the catalogs file at source as setup
// does, then downloads each catalog it lists at the same time.
func readOrgCatalogs(ctx context.Context, source string, rt http.RoundTripper) orgList {
	data, msg := fetchOrg(ctx, source, rt)
	var catalogs []Catalog
	if msg == "" {
		catalogs, msg = parseCatalogs(data)
	}
	if msg != "" {
		return orgList{note: "Extension catalogs file: " + msg}
	}
	entries := make([][]Extension, len(catalogs))
	var wg sync.WaitGroup
	slots := make(chan struct{}, maxCatalogDownloads)
	for i := range catalogs {
		wg.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			entries[i], catalogs[i].Error = readCatalog(ctx, catalogs[i], rt)
		})
	}
	wg.Wait()
	// Catalogs by priority, then file order; each one's entries by name.
	order := make([]int, len(catalogs))
	for i := range order {
		order[i] = i
	}
	slices.SortStableFunc(order, func(a, b int) int { return cmp.Compare(catalogs[a].priority, catalogs[b].priority) })
	var out []Extension
	for _, i := range order {
		slices.SortStableFunc(entries[i], byName)
		out = append(out, entries[i]...)
	}
	return orgList{catalogs: catalogs, entries: out}
}

// catalogEntry is the part of a catalog entry UAM reads.
type catalogEntry struct {
	Name        string `json:"name"`
	Version     string `json:"version"`
	Description string `json:"description"`
	Author      string `json:"author"`
	Category    string `json:"category"`
	Effect      string `json:"effect"`
	License     string `json:"license"`
	Repository  string `json:"repository"`
	Provides    struct {
		Commands json.RawMessage `json:"commands"`
		Hooks    json.RawMessage `json:"hooks"`
	} `json:"provides"`
}

// readCatalog downloads cat and returns its entries, or why it could not.
// An entry whose key is not a valid id is left out; one whose version
// cannot be passed to --version keeps no version and cannot be installed.
func readCatalog(ctx context.Context, cat Catalog, rt http.RoundTripper) ([]Extension, string) {
	data, msg := download(ctx, cat.URL, rt, maxCatalogBytes)
	if msg != "" {
		return nil, msg
	}
	var doc struct {
		Extensions map[string]json.RawMessage `json:"extensions"`
	}
	if json.Unmarshal(data, &doc) != nil || doc.Extensions == nil {
		return nil, "not a valid catalog"
	}
	var out []Extension
	for id, raw := range doc.Extensions {
		var e catalogEntry
		if !extensionID.MatchString(id) || json.Unmarshal(raw, &e) != nil {
			continue
		}
		version := e.Version
		if !extensionVersion.MatchString(version) {
			version = ""
		}
		out = append(out, Extension{ID: id, Name: cmp.Or(e.Name, id), Version: version, Description: e.Description, Author: e.Author, Category: e.Category, Effect: e.Effect, License: e.License, Repository: e.Repository,
			Source: cat.Name, Installable: cat.InstallAllowed && version != "", Commands: count(e.Provides.Commands), Hooks: count(e.Provides.Hooks), CatalogURL: cat.URL,
			Provides: providesText(append(listNames(e.Provides.Commands), listNames(e.Provides.Hooks)...))})
	}
	return out, ""
}

// ValidExtensionID reports whether id is an extension id UAM passes to
// specify.
func ValidExtensionID(id string) bool { return extensionID.MatchString(id) }

// count reads a provides count: a number, or a list's length.
func count(raw json.RawMessage) int {
	var n int
	if json.Unmarshal(raw, &n) == nil {
		return max(n, 0)
	}
	var list []json.RawMessage
	if json.Unmarshal(raw, &list) == nil {
		return len(list)
	}
	return 0
}

// listNames reads the names in a provides list: strings, or objects with a
// name; nil for a count.
func listNames(raw json.RawMessage) []string {
	var list []json.RawMessage
	if json.Unmarshal(raw, &list) != nil {
		return nil
	}
	var names []string
	for _, item := range list {
		var name string
		var obj struct {
			Name string `json:"name"`
		}
		if json.Unmarshal(item, &name) != nil && json.Unmarshal(item, &obj) == nil {
			name = obj.Name
		}
		if name != "" {
			names = append(names, name)
		}
	}
	return names
}

// InstalledExtension is an extension installed in a Project.
type InstalledExtension struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Version is the installed manifest's version, "" when unknown.
	Version string `json:"-"`
}

// maxInstalled caps the installed extensions read.
const maxInstalled = 256

// InstalledExtensions reports whether dir has Spec Kit (.specify is a
// folder) and lists the extensions its .specify/extensions.yml installs,
// with the name and version from each one's manifest. The list is empty,
// not nil, when there are none.
func InstalledExtensions(dir string) (bool, []InstalledExtension) {
	t := openTree(dir)
	defer t.close()
	out := []InstalledExtension{}
	if !t.isDir(".specify") {
		return false, out
	}
	text, ok := t.read(".specify/extensions.yml")
	if !ok {
		return true, out
	}
	var doc struct {
		Installed []any `yaml:"installed"`
	}
	if decodeYAML([]byte(text), &doc) != nil {
		return true, out
	}
	for _, raw := range doc.Installed {
		id, _ := raw.(string)
		if !extensionID.MatchString(id) || slices.ContainsFunc(out, func(e InstalledExtension) bool { return e.ID == id }) {
			continue
		}
		e := InstalledExtension{ID: id, Name: id}
		if m, ok := readManifest(t.root, path.Join(".specify/extensions", id, "extension.yml"), maxFileBytes); ok {
			e.Name, e.Version = cmp.Or(m.Extension.Name, id), m.Extension.Version
		}
		if out = append(out, e); len(out) == maxInstalled {
			break
		}
	}
	return true, out
}

// extensionEnv is toolEnv with SPECKIT_CATALOG_URL set to catalog, or
// unset when catalog is "", so Spec Kit uses that one catalog or none.
func extensionEnv(catalog string) []string {
	env := slices.DeleteFunc(toolEnv(), func(kv string) bool {
		name, _, _ := strings.Cut(kv, "=")
		return name == "SPECKIT_CATALOG_URL"
	})
	if catalog != "" {
		env = append(env, "SPECKIT_CATALOG_URL="+catalog)
	}
	return env
}

// InstallExtension installs e in dir with the specify CLI, with no shell
// and SPECIFY_INIT_DIR=dir,
// within SetupTimeout: a built-in from the CLI itself, offline; an org
// entry at its version from its own catalog only. run nil runs the
// process. An id, version or catalog UAM would not list is an error.
func InstallExtension(ctx context.Context, dir string, e Extension, run ExecFunc) (SetupResult, error) {
	if !extensionID.MatchString(e.ID) {
		return SetupResult{}, errors.New("not a valid extension id")
	}
	argv := []string{"specify", "extension", "add", e.ID}
	catalog := ""
	if !e.Builtin {
		if !extensionVersion.MatchString(e.Version) || catalogURLProblem(e.CatalogURL) != "" {
			return SetupResult{}, errors.New("an org extension needs a version and its catalog")
		}
		argv, catalog = append(argv, "--version", e.Version), e.CatalogURL
	}
	return runTool(ctx, dir, SpecKitEnv(extensionEnv(catalog), dir), argv, run), nil
}

// RemoveExtension removes extension id from dir with the specify CLI,
// keeping its config files. run nil runs the process.
func RemoveExtension(ctx context.Context, dir, id string, run ExecFunc) (SetupResult, error) {
	if !extensionID.MatchString(id) {
		return SetupResult{}, errors.New("not a valid extension id")
	}
	return runTool(ctx, dir, SpecKitEnv(extensionEnv(""), dir), []string{"specify", "extension", "remove", id, "--force", "--keep-config"}, run), nil
}
