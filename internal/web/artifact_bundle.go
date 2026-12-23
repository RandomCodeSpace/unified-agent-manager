package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/evanw/esbuild/pkg/api"
	xhtml "golang.org/x/net/html"
)

// A published page runs with an opaque origin, so the browser refuses its
// module scripts and their imports, and the fonts its style sheets name:
// those loads need CORS (docs/guide/agents-and-automation.md "Published pages"). After a publish
// copies its snapshot, bundlePages bundles each HTML file's module scripts
// into one classic script and inlines the fonts of its style sheets as
// data: URLs, with esbuild reading only the snapshot's own files. The
// original files stay in the snapshot; a page that cannot be bundled is
// published as it is, with a warning for the agent.

const (
	bundleNamespace = "snapshot"
	// bundleResolveDir is the folder esbuild is told the snapshot's files
	// sit in. It does not exist, so esbuild finds no file there by itself.
	bundleResolveDir = "/uam-snapshot-has-no-folder"
	bundleSuffix     = ".uam-bundle"
	// maxBundleInput bounds the bytes one publish's bundles read, and so the
	// memory esbuild uses for them.
	maxBundleInput = 16 << 20
	// maxInlineFont is the largest font a style sheet inlines.
	maxInlineFont = 2 << 20
	bundleTimeout = 20 * time.Second
)

var bundleLoaders = map[string]api.Loader{
	".js": api.LoaderJS, ".mjs": api.LoaderJS, ".cjs": api.LoaderJS, ".jsx": api.LoaderJSX,
	".ts": api.LoaderTS, ".mts": api.LoaderTS, ".cts": api.LoaderTS, ".tsx": api.LoaderTSX,
	".json": api.LoaderJSON, ".css": api.LoaderCSS,
	".woff": api.LoaderDataURL, ".woff2": api.LoaderDataURL, ".ttf": api.LoaderDataURL, ".otf": api.LoaderDataURL,
}

// moduleExts are the extensions an import without one is tried with.
var moduleExts = []string{".js", ".ts", ".tsx", ".jsx", ".mjs"}

// fileOpener opens a file by its path inside a snapshot or a Thread's folder.
type fileOpener func(p string) (*ServedFile, error)

// bundler reads through open alone. root and snap are a publish's snapshot,
// which a page's bundles are written into; wholePage has neither.
type bundler struct {
	ctx      context.Context
	open     fileOpener
	root     *os.Root
	snap     *snapshotter
	mu       sync.Mutex // esbuild loads files on several goroutines: guards read and the build counts
	read     int64
	bundled  []string
	warnings []string
}

// bundleBuild is one esbuild run for a page: entry is its entry module, and
// virtual holds the modules uam made up (the entry importing the page's
// module scripts, and its inline ones), by path. A flat build is one of
// wholePage: its entry is a style sheet's text, only the sheets it imports are
// merged into it, and every other file it names stays a reference behind
// fileMark, relative to dir.
type bundleBuild struct {
	dir     string
	entry   string
	virtual map[string]string
	flat    bool
	files   int
	fonts   int
}

// bundlePages bundles the HTML files of the snapshot in dir and returns
// what it bundled and why it left pages as they were. It never fails the
// publish.
func bundlePages(ctx context.Context, dir string, snap *snapshotter) (bundled, warnings []string) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, nil
	}
	defer func() { _ = root.Close() }()
	var pages []string
	_ = fs.WalkDir(root.FS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() && isHTMLName(p) {
			pages = append(pages, p)
		}
		return nil
	})
	ctx, cancel := context.WithTimeout(ctx, bundleTimeout)
	defer cancel()
	b := &bundler{ctx: ctx, root: root, snap: snap, open: func(p string) (*ServedFile, error) {
		f, err := root.Open(p)
		if err != nil {
			return nil, err
		}
		served, err := viewType(f, p)
		if err != nil {
			_ = f.Close()
		}
		return served, err
	}}
	for _, p := range pages {
		if ctx.Err() != nil {
			b.warnings = append(b.warnings, "bundling stopped after "+bundleTimeout.String()+"; the remaining pages are published as they are")
			break
		}
		b.page(p)
	}
	return b.bundled, b.warnings
}

func isHTMLName(p string) bool {
	ext := strings.ToLower(path.Ext(p))
	return ext == ".html" || ext == ".htm"
}

// pageTag is a start tag of a page and its byte span; the span of a script or
// style element also holds its text and its end tag.
type pageTag struct {
	name       string
	start, end int
	attrs      []xhtml.Attribute
	closed     bool // written as <name …/>
	text       string
	foreign    bool // in an <svg> or a <math>
	inert      bool // in a <template>
}

func tagAttr(attrs []xhtml.Attribute, key string) (string, bool) {
	for _, a := range attrs {
		if a.Key == key {
			return a.Val, true
		}
	}
	return "", false
}

// tagText writes a start tag.
func tagText(name string, attrs []xhtml.Attribute, closed bool) string {
	var tag strings.Builder
	tag.WriteString("<" + name)
	for _, a := range attrs {
		tag.WriteString(" " + a.Key + `="` + html.EscapeString(a.Val) + `"`)
	}
	if closed {
		tag.WriteString("/")
	}
	tag.WriteString(">")
	return tag.String()
}

// eachTag calls visit for every start tag of doc, in order, until it returns
// false.
func eachTag(doc string, visit func(pageTag) bool) {
	z := xhtml.NewTokenizer(strings.NewReader(doc))
	var open *pageTag
	// parts are the open elements whose content the browser reads in its own
	// way, and in counts them by name.
	var parts []string
	in := map[string]int{}
	for offset := 0; ; {
		around := ""
		if len(parts) > 0 {
			around = parts[len(parts)-1]
		}
		foreign := around == "svg" || around == "math"
		z.AllowCDATA(foreign || around == "desc" || around == "title")
		tt := z.Next()
		if tt == xhtml.ErrorToken {
			return
		}
		start := offset
		offset += len(z.Raw())
		name, hasAttr := z.TagName()
		tag := string(name)
		switch {
		case open != nil:
			if tt != xhtml.EndTagToken || tag != open.name {
				continue
			}
			open.text, open.end = doc[open.end:start], offset
			if !visit(*open) {
				return
			}
			open = nil
		case tt == xhtml.EndTagToken && in[tag] > 0:
			for closed := ""; closed != tag; {
				closed = parts[len(parts)-1]
				parts = parts[:len(parts)-1]
				in[closed]--
			}
		case tt == xhtml.StartTagToken || tt == xhtml.SelfClosingTagToken:
			t := pageTag{name: tag, start: start, end: offset, closed: tt == xhtml.SelfClosingTagToken, foreign: foreign, inert: in["template"] > 0}
			for hasAttr {
				var k, v []byte
				k, v, hasAttr = z.TagAttr()
				t.attrs = append(t.attrs, xhtml.Attribute{Key: string(k), Val: string(v)})
			}
			starts := tag == "svg" || tag == "math"
			if foreign || starts {
				z.NextIsNotRawText()
			}
			// Only a drawing has elements that end with their own tag: <script/> starts a script in HTML.
			empty := t.closed && (foreign || starts)
			if !empty && (tag == "script" || tag == "style") {
				open = &t
				continue
			}
			if !visit(t) {
				return
			}
			// These parts of a drawing hold HTML again.
			if !empty && (starts || tag == "template" || foreign && slices.Contains([]string{"foreignobject", "desc", "title"}, tag)) {
				parts = append(parts, tag)
				in[tag]++
			}
		}
	}
}

// scanPage finds a page's module scripts and style sheet links. What a template
// holds is no part of the page yet.
func scanPage(ctx context.Context, doc string) (modules, styles []pageTag) {
	eachTag(doc, func(t pageTag) bool {
		kind, _ := tagAttr(t.attrs, "type")
		switch {
		case t.inert:
		case t.name == "script" && strings.EqualFold(strings.TrimSpace(kind), "module"):
			modules = append(modules, t)
		case t.name == "link" && linkRel(t, "stylesheet"):
			styles = append(styles, t)
		}
		return ctx.Err() == nil
	})
	return modules, styles
}

// linkRel reports whether a link with an address has the relation rel.
func linkRel(t pageTag, rel string) bool {
	_, ok := tagAttr(t.attrs, "href")
	rels, _ := tagAttr(t.attrs, "rel")
	return ok && slices.ContainsFunc(strings.Fields(rels), func(r string) bool { return strings.EqualFold(r, rel) })
}

// snapshotRef returns the snapshot path that ref, a URL relative to the
// file from, names, and whether it is one inside the snapshot.
func snapshotRef(from, ref string) (string, bool) {
	u, err := url.Parse(strings.TrimSpace(ref))
	if err != nil || u.Scheme != "" || u.Host != "" || u.Path == "" || strings.HasPrefix(u.Path, "/") {
		return "", false
	}
	p := path.Join(path.Dir(from), u.Path)
	return p, filepath.IsLocal(p)
}

// relativeRef is the reference from the folder dir to the file p, both paths
// in one snapshot, with the query and fragment of ref, which named p. It needs
// no quotes in a style sheet.
func relativeRef(dir, p, ref string) string {
	rel, _ := filepath.Rel(filepath.FromSlash(dir), filepath.FromSlash(p))
	out := (&url.URL{Path: filepath.ToSlash(rel)}).String()
	if i := strings.IndexAny(ref, "?#"); i >= 0 {
		out += cssUnquoted.Replace(ref[i:])
	}
	return out
}

var cssUnquoted = strings.NewReplacer("(", "%28", ")", "%29", `"`, "%22", "'", "%27", `\`, "%5C", " ", "%20", "\t", "%09", "\n", "%0A")

type pageEdit struct {
	start, end int
	text       string
}

// applyEdits returns doc with its edits, which do not overlap, made.
func applyEdits(doc string, edits []pageEdit) string {
	slices.SortFunc(edits, func(a, b pageEdit) int { return a.start - b.start })
	size := len(doc)
	for _, e := range edits {
		size += len(e.text)
	}
	var page strings.Builder
	page.Grow(size)
	at := 0
	for _, e := range edits {
		page.WriteString(doc[at:e.start])
		page.WriteString(e.text)
		at = e.end
	}
	page.WriteString(doc[at:])
	return page.String()
}

type bundleFile struct {
	name string
	data []byte
}

func (b *bundler) warn(page, text string) {
	b.warnings = append(b.warnings, page+": "+text)
}

// page bundles the HTML file p: its module scripts into one deferred classic
// script, and each linked style sheet that names fonts into a copy with them
// inlined.
func (b *bundler) page(p string) {
	data, err := b.root.ReadFile(p)
	if err != nil {
		return
	}
	doc := string(data)
	modules, styles := scanPage(b.ctx, doc)
	dir, stem := path.Dir(p), strings.TrimSuffix(path.Base(p), path.Ext(p))
	var edits []pageEdit
	var outs []bundleFile
	if len(modules) > 0 {
		e, o, err := b.modules(p, dir, stem, modules)
		if err != nil {
			b.warn(p, "its module scripts are not bundled: "+err.Error())
			return
		}
		edits, outs = append(edits, e...), append(outs, o...)
	}
	for i, s := range styles {
		e, o := b.style(p, dir, fmt.Sprintf("%s%s-%d.css", stem, bundleSuffix, i+1), s)
		if o != nil {
			edits, outs = append(edits, e), append(outs, *o)
		}
	}
	if len(outs) == 0 {
		return
	}
	outs = append(outs, bundleFile{name: path.Join(dir, stem+".uam-original"+path.Ext(p)), data: data})
	if err := b.commit(p, []byte(applyEdits(doc, edits)), outs); err != nil {
		b.warn(p, "it is not bundled: "+err.Error())
		return
	}
	names := make([]string, 0, len(outs))
	for _, o := range outs[:len(outs)-1] {
		names = append(names, o.name)
	}
	b.bundled = append(b.bundled, p+" ("+strings.Join(names, ", ")+")")
}

// modules bundles the page's module scripts, in their order, into one
// script. A page whose only module scripts are inline ones importing
// nothing already runs, and is left alone.
func (b *bundler) modules(p, dir, stem string, modules []pageTag) ([]pageEdit, []bundleFile, error) {
	build := &bundleBuild{dir: dir, entry: p + " (module scripts)", virtual: map[string]string{}}
	var entry strings.Builder
	async := false
	for i, m := range modules {
		spec := fmt.Sprintf("%s (inline module %d)", p, i+1)
		if src, ok := tagAttr(m.attrs, "src"); ok {
			var inside bool
			if spec, inside = snapshotRef(p, src); !inside {
				return nil, nil, fmt.Errorf("%q is not a relative path to a file in the published folder", src)
			}
		} else {
			build.virtual[spec] = m.text
		}
		_, a := tagAttr(m.attrs, "async")
		async = async || a
		quoted, _ := json.Marshal(spec)
		fmt.Fprintf(&entry, "import %s;\n", quoted)
	}
	build.virtual[build.entry] = entry.String()
	res, err := b.build(build)
	if err != nil {
		return nil, nil, err
	}
	if build.files == 0 {
		return nil, nil, nil
	}
	var outs []bundleFile
	tags := ""
	for _, f := range res.OutputFiles {
		ext := path.Ext(f.Path)
		name := path.Join(dir, stem+bundleSuffix+ext)
		ref := html.EscapeString((&url.URL{Path: path.Base(name)}).String())
		switch ext {
		case ".css":
			tags = `<link rel="stylesheet" href="` + ref + `">` + tags
		case ".js":
			mode := "defer"
			if async {
				mode = "async"
			}
			tags += `<script ` + mode + ` src="` + ref + `"></script>`
		default:
			continue
		}
		outs = append(outs, bundleFile{name: name, data: f.Contents})
	}
	edits := []pageEdit{{start: modules[0].start, end: modules[0].end, text: tags}}
	for _, m := range modules[1:] {
		edits = append(edits, pageEdit{start: m.start, end: m.end})
	}
	return edits, outs, nil
}

// style inlines the fonts of the page's linked style sheet s into a copy
// named name; it returns no file when the sheet names no fonts.
func (b *bundler) style(p, dir, name string, s pageTag) (pageEdit, *bundleFile) {
	href, _ := tagAttr(s.attrs, "href")
	sheet, inside := snapshotRef(p, href)
	if !inside || strings.ToLower(path.Ext(sheet)) != ".css" {
		return pageEdit{}, nil
	}
	build := &bundleBuild{dir: dir, entry: sheet, virtual: map[string]string{}}
	res, err := b.build(build)
	if err != nil {
		b.warn(p, fmt.Sprintf("the fonts of %s are not inlined: %v", href, err))
		return pageEdit{}, nil
	}
	if build.fonts == 0 || len(res.OutputFiles) != 1 {
		return pageEdit{}, nil
	}
	attrs := slices.Clone(s.attrs)
	for i, a := range attrs {
		if a.Key == "href" {
			attrs[i].Val = (&url.URL{Path: path.Base(name)}).String()
		}
	}
	return pageEdit{start: s.start, end: s.end, text: tagText("link", attrs, false)}, &bundleFile{name: path.Join(dir, name), data: res.OutputFiles[0].Contents}
}

// build runs esbuild for one entry. Its plugin resolves and loads every
// path, so a bundle holds only the snapshot's files, read through root.
// An import with a computed path is never bundled, whatever it would match.
// Only the plugin's own errors are passed on.
func (b *bundler) build(build *bundleBuild) (api.BuildResult, error) {
	res := api.Build(api.BuildOptions{
		EntryPoints: []string{build.entry},
		Bundle:      true,
		Write:       false,
		Format:      api.FormatIIFE,
		Platform:    api.PlatformBrowser,
		Outfile:     "/" + bundleSuffix + ".js",
		// Without its spaces a flat sheet has no comment naming its files.
		MinifyWhitespace: build.flat,
		LogLevel:         api.LogLevelSilent,
		LogOverride:      map[string]api.LogLevel{"empty-glob": api.LogLevelError},
		Plugins: []api.Plugin{{Name: "uam-snapshot", Setup: func(pb api.PluginBuild) {
			pb.OnResolve(api.OnResolveOptions{Filter: ".*"}, func(args api.OnResolveArgs) (api.OnResolveResult, error) {
				return b.resolve(build, args)
			})
			pb.OnLoad(api.OnLoadOptions{Filter: ".*", Namespace: bundleNamespace}, func(args api.OnLoadArgs) (api.OnLoadResult, error) {
				return b.load(build, args)
			})
			pb.OnLoad(api.OnLoadOptions{Filter: ".*"}, func(api.OnLoadArgs) (api.OnLoadResult, error) {
				return api.OnLoadResult{}, errComputedImport
			})
		}}},
	})
	if len(res.Errors) > 0 {
		e := res.Errors[0]
		switch {
		case e.ID == "empty-glob":
			return res, errComputedImport
		case e.PluginName != "uam-snapshot":
			// Only the plugin's own words are passed on: they name snapshot
			// files alone, and a syntax error was already caught by its check.
			return res, errors.New("esbuild could not bundle it")
		case e.Location != nil:
			return res, fmt.Errorf("%s: %s", strings.TrimPrefix(e.Location.File, bundleNamespace+":"), e.Text)
		}
		return res, errors.New(e.Text)
	}
	return res, nil
}

var errComputedImport = errors.New("an import with a computed path is not bundled; import each file by its own relative path")

func (b *bundler) resolve(build *bundleBuild, args api.OnResolveArgs) (api.OnResolveResult, error) {
	if b.ctx.Err() != nil {
		return api.OnResolveResult{}, errors.New("bundling took too long")
	}
	// Only the generated module entry has already resolved its imports.
	_, virtualEntry := build.virtual[build.entry]
	if args.Kind == api.ResolveEntryPoint || (args.Importer == build.entry && virtualEntry && !build.flat) {
		return api.OnResolveResult{Path: args.Path, Namespace: bundleNamespace}, nil
	}
	ref := args.Path
	css := args.Kind == api.ResolveCSSImportRule || args.Kind == api.ResolveCSSURLToken
	if !css && !strings.HasPrefix(ref, "./") && !strings.HasPrefix(ref, "../") {
		return api.OnResolveResult{}, fmt.Errorf("%q is not a relative import; packages are not bundled, so copy the library into the published folder and import it by a relative path", ref)
	}
	p, inside := snapshotRef(args.Importer, ref)
	switch {
	case !inside && css:
		// Other hosts, data: URLs, fragments and root paths stay as written.
		return api.OnResolveResult{Path: ref, External: true}, nil
	case !inside:
		return api.OnResolveResult{}, fmt.Errorf("%q is outside the published folder", ref)
	case !css:
		p = b.probe(p)
	}
	if build.flat && (args.Kind == api.ResolveCSSURLToken || !b.isSheet(p)) {
		return api.OnResolveResult{Path: fileMark + relativeRef(build.dir, p, ref), External: true}, nil
	}
	if args.Kind == api.ResolveCSSURLToken && bundleLoaders[strings.ToLower(path.Ext(p))] != api.LoaderDataURL {
		// The output sits beside the page, so keep the file it names.
		return api.OnResolveResult{Path: relativeRef(build.dir, p, ref), External: true}, nil
	}
	return api.OnResolveResult{Path: p, Namespace: bundleNamespace}, nil
}

// probe returns the file an import without an extension names, as a
// bundler resolves it: p, p with a module extension, or p's index module.
func (b *bundler) probe(p string) string {
	for _, c := range append([]string{""}, moduleExts...) {
		if info, err := b.root.Stat(p + c); err == nil && info.Mode().IsRegular() {
			return p + c
		}
	}
	for _, c := range moduleExts {
		if info, err := b.root.Stat(p + "/index" + c); err == nil && info.Mode().IsRegular() {
			return p + "/index" + c
		}
	}
	return p
}

// importCall and plainPath read esbuild's own printing of a module: an
// import() or require() whose argument is not one plain string computes its
// path, and esbuild would look for files on disk to match it.
var (
	importCall = regexp.MustCompile(`\b(?:import(?:\.[A-Za-z_$][\w$]*)?|require)\(`)
	plainPath  = regexp.MustCompile(`^\s*"(?:[^"\\\n]|\\.)*"\s*[,)]`)
)

// computedImport refuses a module, read by loader, that imports a path it
// computes. Comments, parentheses and quoting cannot hide one, because the
// check reads the code as esbuild prints it; code esbuild cannot read is
// refused with its first error, so nothing unchecked reaches the build.
func computedImport(name, text string, loader api.Loader) error {
	switch loader {
	case api.LoaderJS, api.LoaderJSX, api.LoaderTS, api.LoaderTSX:
	default:
		return nil
	}
	res := api.Transform(text, api.TransformOptions{Loader: loader, LogLevel: api.LogLevelSilent})
	if len(res.Errors) > 0 {
		return fmt.Errorf("%s: %s", name, res.Errors[0].Text)
	}
	code := string(res.Code)
	for _, at := range importCall.FindAllStringIndex(code, -1) {
		if !plainPath.MatchString(code[at[1]:]) {
			return errComputedImport
		}
	}
	return nil
}

// take counts n more bytes read, unless they pass limit.
func (b *bundler) take(n, limit int64) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.read+n > limit {
		return false
	}
	b.read += n
	return true
}

// fileText reads f, whose size is known, into memory once.
func fileText(f *ServedFile) (string, error) {
	var text strings.Builder
	text.Grow(int(f.Info.Size()))
	_, err := io.Copy(&text, io.LimitReader(f.File, f.Info.Size()))
	return text.String(), err
}

// isSheet reports whether p is a style sheet the page can read.
func (b *bundler) isSheet(p string) bool {
	f, err := b.open(p)
	if err != nil {
		return false
	}
	_ = f.File.Close()
	return strings.HasPrefix(f.MIME, "text/css")
}

func (b *bundler) load(build *bundleBuild, args api.OnLoadArgs) (api.OnLoadResult, error) {
	if text, ok := build.virtual[args.Path]; ok {
		if build.flat {
			return api.OnLoadResult{Contents: &text, Loader: api.LoaderCSS, ResolveDir: bundleResolveDir}, nil
		}
		if err := computedImport(args.Path, text, api.LoaderJS); err != nil {
			return api.OnLoadResult{}, err
		}
		return api.OnLoadResult{Contents: &text, Loader: api.LoaderJS, ResolveDir: bundleResolveDir}, nil
	}
	loader, ok := bundleLoaders[strings.ToLower(path.Ext(args.Path))]
	if !ok {
		return api.OnLoadResult{}, fmt.Errorf("%s is not bundled: uam bundles JavaScript, TypeScript, JSX, JSON, CSS and fonts", args.Path)
	}
	f, err := b.open(args.Path)
	if err != nil {
		return api.OnLoadResult{}, fmt.Errorf("%s is not in the published folder", args.Path)
	}
	defer func() { _ = f.File.Close() }()
	if loader == api.LoaderDataURL && f.Info.Size() > maxInlineFont {
		return api.OnLoadResult{}, fmt.Errorf("%s is larger than %d MiB, too large to inline", args.Path, maxInlineFont>>20)
	}
	if !b.take(f.Info.Size(), maxBundleInput) {
		return api.OnLoadResult{}, fmt.Errorf("the page's files pass %d MiB, too much to bundle", maxBundleInput>>20)
	}
	text, err := fileText(f)
	if err != nil {
		return api.OnLoadResult{}, fmt.Errorf("%s cannot be read", args.Path)
	}
	b.mu.Lock()
	if loader == api.LoaderDataURL {
		build.fonts++
	} else {
		build.files++
		text = strings.TrimPrefix(utf8Text(text), "\ufeff")
	}
	b.mu.Unlock()
	if err := computedImport(args.Path, text, loader); err != nil {
		return api.OnLoadResult{}, err
	}
	return api.OnLoadResult{Contents: &text, Loader: loader, ResolveDir: bundleResolveDir}, nil
}

// commit writes a page's new files and then the rewritten page, within the
// snapshot's caps. It writes nothing over an existing file.
func (b *bundler) commit(p string, page []byte, outs []bundleFile) error {
	size := b.snap.size + int64(len(page))
	for _, o := range outs {
		size += int64(len(o.data))
	}
	if info, err := b.root.Stat(p); err == nil {
		size -= info.Size()
	}
	if b.snap.entries+len(outs) > maxArtifactFiles || size > maxArtifactBytes {
		return errors.New("its bundle would pass the snapshot's limits")
	}
	var written []string
	undo := func() {
		for _, w := range written {
			_ = b.root.Remove(w)
		}
	}
	for _, o := range outs {
		f, err := b.root.OpenFile(o.name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err != nil {
			undo()
			return fmt.Errorf("%s already exists", o.name)
		}
		written = append(written, o.name)
		_, err = f.Write(o.data)
		if cerr := f.Close(); err != nil || cerr != nil {
			undo()
			return errors.New("uam could not write its bundle")
		}
	}
	if err := b.root.WriteFile(p, page, 0o600); err != nil {
		undo()
		return errors.New("uam could not write its bundle")
	}
	b.snap.entries += len(outs)
	b.snap.files += len(outs)
	b.snap.size = size
	return nil
}
