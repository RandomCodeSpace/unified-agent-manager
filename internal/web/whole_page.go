package web

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed" // page_script.js
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/version"
	"golang.org/x/net/html"
)

// A page of a Thread runs in a sandbox with an opaque origin, so to the
// browser each request it makes comes from another site and carries no
// SameSite=Lax cookie. A sign-in proxy that keeps its session in such a cookie
// answers them with its login page: the page shows, without its style, scripts
// and pictures. wholePage therefore writes the files a page names into the
// page when it is served, so a page opens whole behind a sign-in proxy. The
// files on disk stay as they are, and a published version from before this
// opens whole as well.

const (
	// maxWholePage bounds a page and the files written into it, each counted
	// as often as it is written. Base64 makes that at most 22 MiB to send.
	maxWholePage = maxBundleInput
	// pageCodeRoom is the part of it pictures and fonts leave to the scripts
	// and style sheets that come after them.
	pageCodeRoom = 4 << 20
)

// wholePageTimeout bounds the time to build a page; tests shorten it.
var wholePageTimeout = 10 * time.Second

// pageSlots bounds how many pages are built at the same time, and so the
// memory they use: a Thread can show many cards at once.
var pageSlots = make(chan struct{}, 3)

// Marks for a file inside text that is not ready. They are random, so no page
// can hold one by chance or on purpose.
var (
	// fileMark stands before each reference a flat style sheet keeps.
	fileMark = "uam-file-" + rand.Text() + ":"
	// dataMark stands before the number of a file in pageWriter.data and a dot,
	// in place of the file's data: URL.
	dataMark = "uam-data-" + rand.Text() + "-"
)

// pageScript is UAM's own part of each page it shows: uamScript, which runs the
// scripts wholePage writes into the page, and what the page tells the app that
// frames it.
//
//go:embed page_script.js
var pageScriptText string

var pageScript = "<script data-uam-page>\n" + pageScriptText + "</script>"

// servePage answers with the page f, whole and with head before its own
// content. The answer is built for each request and held only for it. A page of
// a published version, which never changes, is fixed: the browser's copy of it
// stays good until UAM's own part changes, and needs no build to say so. The
// ETag of any other page is that of its bytes, so it changes with every file in
// it. A page above the limit is streamed with head alone.
func servePage(w http.ResponseWriter, r *http.Request, f *ServedFile, open fileOpener, head string, fixed bool) {
	h := w.Header()
	if size := f.Info.Size(); size > maxWholePage {
		h.Del("ETag")
		h.Set("Content-Length", strconv.FormatInt(size+int64(len(head)), 10))
		if r.Method != http.MethodHead {
			offset := pageHeadOffset(io.NewSectionReader(f.File, 0, maxWholePage), maxWholePage)
			_, _ = io.Copy(w, io.MultiReader(io.LimitReader(f.File, offset), strings.NewReader(head), io.LimitReader(f.File, size-offset)))
		}
		return
	}
	if fixed && notModified(w, r, fmt.Sprintf(`"%s-%s-%x"`, strings.Trim(h.Get("ETag"), `"`), version.String(), sha256.Sum256([]byte(head)))) {
		return
	}
	page, err := buildPage(r, f, open, head)
	switch {
	case r.Context().Err() != nil:
		return
	case err != nil:
		writeError(w, http.StatusNotFound, msgFileNotFound)
		return
	case page.cut:
		// Built again, it can have the files it had no time for.
		h.Del("ETag")
	case !fixed:
		sum := sha256.New()
		_ = page.writeTo(sum)
		if notModified(w, r, fmt.Sprintf(`"%x"`, sum.Sum(nil))) {
			return
		}
	}
	if r.Method != http.MethodHead {
		_ = page.writeTo(w)
	}
}

// notModified sets the answer's ETag, and answers a browser that has the page
// with it.
func notModified(w http.ResponseWriter, r *http.Request, etag string) bool {
	w.Header().Set("ETag", etag)
	if !strings.Contains(r.Header.Get("If-None-Match"), etag) {
		return false
	}
	w.Header().Del(headerContentType)
	w.WriteHeader(http.StatusNotModified)
	return true
}

// buildPage reads the page f and builds it whole, once one of pageSlots is
// free or until the browser no longer waits for it.
func buildPage(r *http.Request, f *ServedFile, open fileOpener, head string) (*pageWriter, error) {
	select {
	case pageSlots <- struct{}{}:
		defer func() { <-pageSlots }()
	case <-r.Context().Done():
		return nil, r.Context().Err()
	}
	doc, err := fileText(f)
	if err != nil {
		return nil, err
	}
	return wholePage(r.Context(), utf8Text(doc), r.PathValue("path"), open, head), nil
}

// utf8Text returns text that starts with the mark of UTF-16 as UTF-8, which
// each page and file is sent as, and any other text as it is.
func utf8Text(text string) string {
	var order binary.ByteOrder
	switch {
	case strings.HasPrefix(text, "\xff\xfe"):
		order = binary.LittleEndian
	case strings.HasPrefix(text, "\xfe\xff"):
		order = binary.BigEndian
	default:
		return text
	}
	units := make([]uint16, 0, len(text)/2)
	for rest := text[2:]; len(rest) > 1; rest = rest[2:] {
		units = append(units, order.Uint16([]byte(rest[:2])))
	}
	return string(utf16.Decode(units))
}

// pageFile is a picture or font for the page; one without a type stays a
// reference.
type pageFile struct{ mime, data string }

// pagePart is a piece of the page to send. A file in it is encoded as it is
// sent, so the page needs little more memory than its files.
type pagePart struct {
	text string
	as   partKind
}

type partKind int

const (
	asText   partKind = iota
	asBase64          // the data of a data: URL
	asString          // the inside of a JSON string
)

// partChunk is how much of a part is sent at a time; base64 needs a multiple
// of 3.
const partChunk = 24 << 10

func (p pagePart) writeTo(w io.Writer) error {
	var in, out []byte
	for rest := p.text; rest != ""; rest = rest[len(in):] {
		n := min(partChunk, len(rest))
		for p.as == asString && n < len(rest) && !utf8.RuneStart(rest[n]) {
			n--
		}
		in = append(in[:0], rest[:n]...)
		switch p.as {
		case asBase64:
			out = base64.StdEncoding.AppendEncode(out[:0], in)
		case asString:
			quoted, _ := json.Marshal(rest[:n])
			out = quoted[1 : len(quoted)-1]
		default:
			out = in
		}
		if _, err := w.Write(out); err != nil {
			return err
		}
	}
	return nil
}

// pageWriter writes the files of one page into it.
type pageWriter struct {
	*bundler
	doc string
	// at is how much of doc is in parts. UAM's head stands at headAt.
	at     int
	head   string
	headAt int
	parts  []pagePart
	// cut says that the time ended before every file was in.
	cut bool
	// base is the path the page's references resolve from.
	base string
	// data holds each picture and font once, and files its number by its path.
	data    []pageFile
	files   map[string]int
	sprites map[string]bool
	ids     map[string]bool
	tail    []string
	scripts int
}

// wholePage returns the page doc at the path p with head, and with its style
// sheets, classic scripts, pictures and fonts in it, read through open. A
// reference to a file that is missing, of another kind, outside the folder or
// past the limit stays as it was written. So does a page with a policy of its
// own, which may refuse what is written into it.
func wholePage(ctx context.Context, doc, p string, open fileOpener, head string) *pageWriter {
	ctx, cancel := context.WithTimeout(ctx, wholePageTimeout)
	defer cancel()
	w := &pageWriter{
		doc: doc, head: head, headAt: int(pageHeadOffset(strings.NewReader(doc), int64(len(doc)))),
		base: p, files: map[string]int{}, sprites: map[string]bool{},
	}
	w.bundler = &bundler{ctx: ctx, read: int64(len(doc)), open: func(p string) (*ServedFile, error) {
		if skippedPath(p) || ctx.Err() != nil {
			return nil, errNoPageFile
		}
		f, err := open(p)
		if err == nil && skippedPath(f.Path) {
			_ = f.File.Close()
			return nil, errNoPageFile
		}
		return f, err
	}}
	keep, based := false, false
	eachTag(doc, func(t pageTag) bool {
		href, ok := tagAttr(t.attrs, "href")
		switch {
		case t.inert && slices.Contains([]string{"meta", "base", "script"}, t.name):
			// It is no part of the page until a script puts it there.
		case t.name == "meta":
			keep = ownPolicy(t.attrs)
		case t.name == "base" && ok && !based:
			based = true
			w.base, ok = baseRef(p, href)
			keep = !ok
		case t.name == "script":
			// A script of a drawing names its file in another way.
			if !t.foreign {
				w.script(t)
			}
		case t.name == "link":
			w.sheet(t)
		case t.name == "style":
			w.styleElement(t)
		default:
			w.element(t)
		}
		return !keep && ctx.Err() == nil
	})
	w.cut = ctx.Err() != nil
	if keep {
		w.at, w.head, w.parts, w.tail = 0, head, nil, nil
	}
	w.through(len(doc))
	for _, text := range w.tail {
		w.put(text)
	}
	return w
}

var errNoPageFile = errors.New("not a file of a page")

func (w *pageWriter) writeTo(to io.Writer) error {
	for _, part := range w.parts {
		if err := part.writeTo(to); err != nil {
			return err
		}
	}
	return nil
}

// through adds the page's own text up to the byte end, with UAM's head at its
// place.
func (w *pageWriter) through(end int) {
	if w.head != "" && end >= w.headAt {
		w.parts = append(w.parts, pagePart{text: w.doc[w.at:w.headAt]}, pagePart{text: w.head})
		w.at, w.head = w.headAt, ""
	}
	w.parts = append(w.parts, pagePart{text: w.doc[w.at:end]})
	w.at = end
}

// replace puts texts in the place of the tag t.
func (w *pageWriter) replace(t pageTag, texts ...string) {
	w.through(t.start)
	w.at = t.end
	for _, text := range texts {
		w.put(text)
	}
}

// put adds text, with the file behind each dataMark in it.
func (w *pageWriter) put(text string) {
	for {
		before, rest, found := strings.Cut(text, dataMark)
		w.parts = append(w.parts, pagePart{text: before})
		if !found {
			return
		}
		number, after, _ := strings.Cut(rest, ".")
		n, _ := strconv.Atoi(number)
		w.parts = append(w.parts, pagePart{text: "data:" + w.data[n].mime + ";base64,"}, pagePart{text: w.data[n].data, as: asBase64})
		text = after
	}
}

// baseRef returns the path that the references of the page p resolve from when
// its base element names href: a file, or a folder with a slash at its end.
func baseRef(p, href string) (string, bool) {
	u, err := url.Parse(strings.TrimSpace(href))
	if err != nil || u.Scheme != "" || u.Host != "" || strings.HasPrefix(u.Path, "/") {
		return "", false
	}
	if u.Path == "" {
		return p, true
	}
	base := path.Join(path.Dir(p), u.Path)
	switch u.Path[strings.LastIndex(u.Path, "/")+1:] {
	case "", ".", "..":
		base += "/"
	}
	return base, filepath.IsLocal(base)
}

// ownPolicy reports whether a meta tag sets a Content-Security-Policy.
func ownPolicy(attrs []html.Attribute) bool {
	name, _ := tagAttr(attrs, "http-equiv")
	return strings.EqualFold(strings.TrimSpace(name), headerContentSecurity)
}

// readFile returns the file at p with its type, when the type starts with one
// of kinds and the file fits below limit.
func (w *pageWriter) readFile(p string, limit int64, kinds ...string) (data, mime string, ok bool) {
	f, err := w.open(p)
	if err != nil {
		return "", "", false
	}
	defer func() { _ = f.File.Close() }()
	mime, _, _ = strings.Cut(f.MIME, ";")
	if !slices.ContainsFunc(kinds, func(k string) bool { return strings.HasPrefix(mime, k) }) || !w.take(f.Info.Size(), limit) {
		return "", "", false
	}
	data, err = fileText(f)
	return data, mime, err == nil
}

// text returns the text file at p, as the browser reads it.
func (w *pageWriter) text(p string, limit int64, mime string) (string, bool) {
	text, _, ok := w.readFile(p, limit, mime)
	return strings.ToValidUTF8(strings.TrimPrefix(utf8Text(text), "\ufeff"), "\ufffd"), ok
}

// dataURL returns the picture or font that ref names as a data: URL, still
// behind its dataMark, with ref's fragment, when its type starts with one of
// kinds; otherwise "".
func (w *pageWriter) dataURL(ref string, kinds ...string) string {
	p, inside := snapshotRef(w.base, ref)
	if !inside {
		return ""
	}
	n, seen := w.files[p]
	if !seen {
		data, mime, ok := w.readFile(p, maxWholePage-pageCodeRoom, "image/", "font/")
		if !ok {
			mime = ""
		}
		n = len(w.data)
		w.data, w.files[p] = append(w.data, pageFile{mime: mime, data: data}), n
	}
	file := w.data[n]
	if !slices.ContainsFunc(kinds, func(k string) bool { return strings.HasPrefix(file.mime, k) }) ||
		seen && !w.take(int64(len(file.data)), maxWholePage-pageCodeRoom) {
		return ""
	}
	return dataMark + strconv.Itoa(n) + "." + fragmentOf(ref)
}

// fragmentOf returns ref's fragment with its #, escaped, or "".
func fragmentOf(ref string) string {
	if u, err := url.Parse(strings.TrimSpace(ref)); err == nil && u.Fragment != "" {
		return "#" + u.EscapedFragment()
	}
	return ""
}

// script writes a classic script file into its tag as a string, which needs no
// escaping of the script itself, for uamScript (pageScript) to run. A module
// script runs where a script with defer does, after the page is read and in
// order with the others; one with async, which may run at any time, does too.
func (w *pageWriter) script(t pageTag) {
	src, _ := tagAttr(t.attrs, "src")
	kind, _ := tagAttr(t.attrs, "type")
	kind = strings.ToLower(strings.TrimSpace(kind))
	_, legacy := tagAttr(t.attrs, "nomodule")
	p, inside := snapshotRef(w.base, src)
	if !inside || legacy || kind != "" && !strings.HasSuffix(kind, "javascript") && !strings.HasSuffix(kind, "ecmascript") {
		return
	}
	code, ok := w.text(p, maxWholePage, "text/javascript")
	if !ok {
		return
	}
	when, attrs := "", map[string]string{}
	for _, a := range t.attrs {
		switch a.Key {
		case "defer", "async":
			when = ` type="module"`
		case "src", "type", "charset", "integrity", "crossorigin", "referrerpolicy", "fetchpriority":
			// They are about the request that is no longer made.
		default:
			attrs[a.Key] = a.Val
		}
	}
	w.scripts++
	args, _ := json.Marshal([]any{w.scripts, src, attrs})
	w.replace(t, fmt.Sprintf(`<script data-uam-script="%d"%s>uamScript(%s,"`, w.scripts, when, args[1:len(args)-1]))
	w.parts = append(w.parts, pagePart{text: code, as: asString}, pagePart{text: `")</script>`})
}

// sheet turns the link of a style sheet into a style element with its text.
// One that is off, or an alternate one, stays a link.
func (w *pageWriter) sheet(t pageTag) {
	href, _ := tagAttr(t.attrs, "href")
	_, off := tagAttr(t.attrs, "disabled")
	p, inside := snapshotRef(w.base, href)
	if !inside || off || !linkRel(t, "stylesheet") || linkRel(t, "alternate") || !cssType(t.attrs) {
		return
	}
	text, ok := w.text(p, maxWholePage, "text/css")
	if ok {
		text, ok = w.css(text, p)
	}
	if !ok {
		return
	}
	attrs := slices.DeleteFunc(slices.Clone(t.attrs), func(a html.Attribute) bool {
		return slices.Contains([]string{"rel", "href", "type", "integrity", "crossorigin", "referrerpolicy", "fetchpriority"}, a.Key)
	})
	w.replace(t, tagText("style", attrs, false), text, "</style>")
}

func (w *pageWriter) styleElement(t pageTag) {
	// In a drawing the text has the escapes and the CDATA marks of XML.
	if !cssType(t.attrs) || t.foreign && strings.ContainsAny(t.text, "<&") {
		return
	}
	if text, ok := w.css(t.text, w.base); ok && text != t.text {
		w.replace(t, tagText("style", t.attrs, false), text, "</style>")
	}
}

func cssType(attrs []html.Attribute) bool {
	kind, _ := tagAttr(attrs, "type")
	return kind == "" || strings.EqualFold(strings.TrimSpace(kind), "text/css")
}

var styleEnd = regexp.MustCompile(`(?i)</(style)`)

// css returns the text of a style sheet at the path from for a style element
// of the page: with the sheets it imports, the pictures and fonts it names as
// data: URLs, and its other references relative to the page. Text without a
// reference keeps its bytes. </style, which only a string or a comment holds,
// becomes <\/style, the same text in both.
func (w *pageWriter) css(text, from string) (string, bool) {
	if namesFiles(text) {
		res, err := w.build(&bundleBuild{dir: path.Dir(w.base), entry: from, virtual: map[string]string{from: text}, flat: true})
		if err != nil || len(res.OutputFiles) != 1 {
			return "", false
		}
		text = w.fileURLs(string(res.OutputFiles[0].Contents))
	}
	if strings.Contains(text, "</") {
		text = styleEnd.ReplaceAllString(text, `<\/$1`)
	}
	return text, true
}

// namesFiles reports whether a style sheet has an address that is no data: URL.
func namesFiles(sheet string) bool {
	for rest := sheet; ; {
		at := strings.IndexAny(rest, "(@")
		if at < 0 {
			return false
		}
		before, after := rest[:at], rest[at:]
		if hasFold(after, "@import") ||
			len(before) >= 3 && strings.EqualFold(before[at-3:], "url") && !hasFold(strings.TrimLeft(after[1:], htmlSpace+`"'`), "data:") {
			return true
		}
		rest = after[1:]
	}
}

// hasFold reports whether text starts with prefix in any case.
func hasFold(text, prefix string) bool {
	return len(text) >= len(prefix) && strings.EqualFold(text[:len(prefix)], prefix)
}

// fileURLs writes the files behind each fileMark of a flat sheet into it. An
// import that is left names no picture, so it only loses the mark.
func (w *pageWriter) fileURLs(sheet string) string {
	var out strings.Builder
	for {
		before, rest, found := strings.Cut(sheet, "url("+fileMark)
		out.WriteString(strings.ReplaceAll(before, fileMark, ""))
		if !found {
			return out.String()
		}
		ref, after, _ := strings.Cut(rest, ")")
		if data := w.dataURL(ref, "image/", "font/"); data != "" {
			ref = data
		}
		out.WriteString(`url("` + ref + `")`)
		sheet = after
	}
}

// pictureAttrs are the attributes that name one picture, by tag.
var pictureAttrs = map[string][]string{
	"img": {"src"}, "input": {"src"}, "video": {"poster"}, "image": {"href", "xlink:href"},
}

// element writes the pictures of any other tag into its attributes.
func (w *pageWriter) element(t pageTag) {
	changed := false
	for i, a := range t.attrs {
		text := ""
		switch {
		case a.Key == "style":
			text = w.styleAttr(a.Val)
		case a.Key == "srcset" && (t.name == "img" || t.name == "source"):
			text = w.srcset(a.Val)
		case slices.Contains(pictureAttrs[t.name], a.Key):
			text = w.dataURL(a.Val, "image/")
		case t.name == "use" && (a.Key == "href" || a.Key == "xlink:href"):
			text = w.sprite(a.Val)
		}
		if text != "" {
			t.attrs[i].Val, changed = text, true
		}
	}
	if changed {
		w.replace(t, tagText(t.name, t.attrs, t.closed))
	}
}

// styleAttr is css for the declarations of a style attribute.
func (w *pageWriter) styleAttr(text string) string {
	if !strings.Contains(strings.ToLower(text), "url(") || strings.ContainsAny(text, "{}") {
		return ""
	}
	sheet, _ := w.css("a{"+text+"}", w.base)
	sheet, open := strings.CutPrefix(strings.TrimSpace(sheet), "a{")
	sheet, closed := strings.CutSuffix(sheet, "}")
	if !open || !closed {
		return ""
	}
	return sheet
}

const htmlSpace = " \t\n\f\r"

// srcset writes the pictures of a srcset into it. A candidate's URL runs to
// the next white space; a comma at its end ends the candidate.
func (w *pageWriter) srcset(text string) string {
	var out []string
	changed := false
	for rest := strings.TrimLeft(text, htmlSpace+","); rest != ""; rest = strings.TrimLeft(rest, htmlSpace+",") {
		at := strings.IndexAny(rest, htmlSpace)
		if at < 0 {
			at = len(rest)
		}
		ref, size := rest[:at], ""
		if rest = rest[at:]; strings.HasSuffix(ref, ",") {
			ref = strings.TrimRight(ref, ",")
		} else {
			size, rest, _ = strings.Cut(rest, ",")
		}
		if data := w.dataURL(ref, "image/"); data != "" {
			ref, changed = data, true
		}
		out = append(out, strings.TrimSpace(ref+" "+strings.Trim(size, htmlSpace)))
	}
	if !changed {
		return ""
	}
	return strings.Join(out, ", ")
}

var svgDrawing = regexp.MustCompile(`(?is)<svg\b.*</svg\s*>`)

// sprite writes the SVG file that a use element names at the end of the page,
// once, and returns the reference to its part there: browsers take no data:
// URL in a use element. A file that would change the rest of the page stays a
// reference.
func (w *pageWriter) sprite(ref string) string {
	p, inside := snapshotRef(w.base, ref)
	part := fragmentOf(ref)
	if !inside || part == "" {
		return ""
	}
	written, seen := w.sprites[p]
	if !seen {
		text, _ := w.text(p, maxWholePage-pageCodeRoom, "image/svg+xml")
		drawing := svgDrawing.FindString(text)
		if written = drawing != "" && w.fits(drawing); written {
			w.tail = append(w.tail, `<svg aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">`, drawing, "</svg>")
		}
		w.sprites[p] = written
	}
	if !written {
		return ""
	}
	return part
}

// fits reports whether a drawing can be a part of the page: it brings no script,
// style or HTML, which would count for the whole page, and no id that the page
// has.
func (w *pageWriter) fits(drawing string) bool {
	if w.ids == nil {
		w.ids = map[string]bool{}
		eachTag(w.doc, func(t pageTag) bool {
			if id, ok := tagAttr(t.attrs, "id"); ok {
				w.ids[id] = true
			}
			return w.ctx.Err() == nil
		})
	}
	fits, ids := true, []string{}
	eachTag(drawing, func(t pageTag) bool {
		id, named := tagAttr(t.attrs, "id")
		if named {
			ids = append(ids, id)
		}
		fits = !slices.Contains([]string{"script", "style", "foreignobject"}, t.name) && (!named || !w.ids[id]) &&
			!slices.ContainsFunc(t.attrs, func(a html.Attribute) bool { return strings.HasPrefix(a.Key, "on") })
		return fits && w.ctx.Err() == nil
	})
	if fits = fits && w.ctx.Err() == nil; fits {
		for _, id := range ids {
			w.ids[id] = true
		}
	}
	return fits
}
