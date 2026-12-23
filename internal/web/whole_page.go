package web

import (
	"context"
	"crypto/sha256"
	_ "embed" // page_script.js
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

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
	pageCodeRoom     = 4 << 20
	wholePageTimeout = 10 * time.Second
	// fileMark stands before each reference a flat style sheet keeps.
	fileMark = "uam-file:"
)

// pageScript is UAM's own part of each page it shows: uamScript, which runs the
// scripts wholePage writes into the page, and what the page tells the app that
// frames it.
//
//go:embed page_script.js
var pageScriptText string

var pageScript = "<script data-uam-page>\n" + pageScriptText + "</script>"

// servePage answers with the page f, whole and with head before its own
// content. The answer is built for each request and held only for it; its ETag
// is that of its bytes, so it changes with every file in it. A page above the
// limit is streamed with head alone.
func servePage(w http.ResponseWriter, r *http.Request, f *ServedFile, open fileOpener, head string) {
	if size := f.Info.Size(); size > maxWholePage {
		w.Header().Del("ETag")
		w.Header().Set("Content-Length", strconv.FormatInt(size+int64(len(head)), 10))
		if r.Method != http.MethodHead {
			offset := pageHeadOffset(f.File)
			_, _ = io.Copy(w, io.MultiReader(io.LimitReader(f.File, offset), strings.NewReader(head), io.LimitReader(f.File, size-offset)))
		}
		return
	}
	data, err := io.ReadAll(io.LimitReader(f.File, f.Info.Size()))
	if err != nil {
		writeError(w, http.StatusNotFound, msgFileNotFound)
		return
	}
	page := wholePage(r.Context(), string(data), r.PathValue("path"), open)
	offset := pageHeadOffset(strings.NewReader(page))
	page = page[:offset] + head + page[offset:]
	sum := sha256.New()
	_, _ = io.Copy(sum, struct{ io.Reader }{strings.NewReader(page)}) // Hidden behind io.Reader, it is read in pieces and not copied whole.
	w.Header().Set("ETag", fmt.Sprintf(`"%x"`, sum.Sum(nil)))
	http.ServeContent(w, r, "", time.Time{}, strings.NewReader(page))
}

// pageWriter writes the files of one page into it.
type pageWriter struct {
	*bundler
	// base is the path the page's references resolve from.
	base  string
	edits []pageEdit
	// urls holds the data: URL of each picture and font read so far, "" for a
	// file that stays a reference.
	urls    map[string]string
	sprites map[string]bool
	tail    strings.Builder
	scripts int
}

// wholePage returns the page doc at the path p with its style sheets, classic
// scripts, pictures and fonts in it, read through open. A reference to a file
// that is missing, of another kind, outside the folder or past the limit stays
// as it was written. So does a page with a policy of its own, which may refuse
// what is written into it.
func wholePage(ctx context.Context, doc, p string, open fileOpener) string {
	ctx, cancel := context.WithTimeout(ctx, wholePageTimeout)
	defer cancel()
	w := &pageWriter{base: p, urls: map[string]string{}, sprites: map[string]bool{}, bundler: &bundler{ctx: ctx, read: int64(len(doc)), open: func(p string) (*ServedFile, error) {
		if slices.ContainsFunc(strings.Split(p, "/"), skippedName) {
			return nil, errors.New("not a file of a page")
		}
		return open(p)
	}}}
	keep, based := false, false
	eachTag(doc, func(t pageTag) {
		switch href, ok := tagAttr(t.attrs, "href"); {
		case t.name == "meta" && ownPolicy(t.attrs):
			keep = true
		case t.name == "base" && ok && !based:
			based = true
			if w.base, ok = snapshotRef(p, href); !ok {
				keep = true
			} else if strings.HasSuffix(href, "/") {
				w.base += "/"
			}
		}
	})
	if keep {
		return doc
	}
	eachTag(doc, func(t pageTag) {
		if ctx.Err() != nil {
			return
		}
		text := ""
		switch t.name {
		case "script":
			text = w.script(t)
		case "link":
			text = w.sheet(t)
		case "style":
			text = w.styleElement(t)
		default:
			text = w.element(t)
		}
		if text != "" {
			w.edits = append(w.edits, pageEdit{start: t.start, end: t.end, text: text})
		}
	})
	return applyEdits(doc, w.edits) + w.tail.String()
}

// ownPolicy reports whether a meta tag sets a Content-Security-Policy.
func ownPolicy(attrs []html.Attribute) bool {
	name, _ := tagAttr(attrs, "http-equiv")
	return strings.EqualFold(strings.TrimSpace(name), headerContentSecurity)
}

// readFile returns the file at p with its type, when the type starts with one
// of kinds and the file fits below limit.
func (w *pageWriter) readFile(p string, limit int64, kinds ...string) (data []byte, mime string, ok bool) {
	f, err := w.open(p)
	if err != nil {
		return nil, "", false
	}
	defer func() { _ = f.File.Close() }()
	mime, _, _ = strings.Cut(f.MIME, ";")
	if !slices.ContainsFunc(kinds, func(k string) bool { return strings.HasPrefix(mime, k) }) || !w.take(f.Info.Size(), limit) {
		return nil, "", false
	}
	data, err = io.ReadAll(io.LimitReader(f.File, f.Info.Size()))
	return data, mime, err == nil
}

// text returns the text file at p, as the browser reads it: UTF-8, unless it
// starts with the mark of UTF-16.
func (w *pageWriter) text(p, mime string) (string, bool) {
	data, _, ok := w.readFile(p, maxWholePage, mime)
	text := string(data)
	if !ok || strings.HasPrefix(text, "\xff\xfe") || strings.HasPrefix(text, "\xfe\xff") {
		return "", false
	}
	return strings.ToValidUTF8(strings.TrimPrefix(text, "\ufeff"), "\ufffd"), true
}

// dataURL returns the picture or font that ref names as a data: URL with ref's
// fragment, when its type starts with one of kinds; otherwise "".
func (w *pageWriter) dataURL(ref string, kinds ...string) string {
	p, inside := snapshotRef(w.base, ref)
	if !inside {
		return ""
	}
	out, seen := w.urls[p]
	if !seen {
		if data, mime, ok := w.readFile(p, maxWholePage-pageCodeRoom, "image/", "font/"); ok {
			out = "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)
		}
		w.urls[p] = out
	} else if !w.take(int64(len(out))*3/4, maxWholePage-pageCodeRoom) {
		return ""
	}
	if !slices.ContainsFunc(kinds, func(k string) bool { return strings.HasPrefix(out, "data:"+k) }) {
		return ""
	}
	return out + fragmentOf(ref)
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
func (w *pageWriter) script(t pageTag) string {
	src, _ := tagAttr(t.attrs, "src")
	kind, _ := tagAttr(t.attrs, "type")
	kind = strings.ToLower(strings.TrimSpace(kind))
	_, legacy := tagAttr(t.attrs, "nomodule")
	p, inside := snapshotRef(w.base, src)
	if !inside || legacy || kind != "" && !strings.HasSuffix(kind, "javascript") && !strings.HasSuffix(kind, "ecmascript") {
		return ""
	}
	code, ok := w.text(p, "text/javascript")
	if !ok {
		return ""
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
	args, _ := json.Marshal([]any{w.scripts, src, attrs, code})
	return fmt.Sprintf(`<script data-uam-script="%d"%s>uamScript(%s)</script>`, w.scripts, when, args[1:len(args)-1])
}

// sheet turns the link of a style sheet into a style element with its text.
// One that is off, or an alternate one, stays a link.
func (w *pageWriter) sheet(t pageTag) string {
	href, _ := tagAttr(t.attrs, "href")
	_, off := tagAttr(t.attrs, "disabled")
	p, inside := snapshotRef(w.base, href)
	if !inside || off || !linkRel(t, "stylesheet") || linkRel(t, "alternate") || !cssType(t.attrs) {
		return ""
	}
	text, ok := w.text(p, "text/css")
	if ok {
		text, ok = w.css(text, p)
	}
	if !ok {
		return ""
	}
	attrs := slices.DeleteFunc(slices.Clone(t.attrs), func(a html.Attribute) bool {
		return slices.Contains([]string{"rel", "href", "type", "integrity", "crossorigin", "referrerpolicy", "fetchpriority"}, a.Key)
	})
	return tagText("style", attrs, false) + text + "</style>"
}

func (w *pageWriter) styleElement(t pageTag) string {
	if !cssType(t.attrs) {
		return ""
	}
	text, ok := w.css(t.text, w.base)
	if !ok || text == t.text {
		return ""
	}
	return tagText("style", t.attrs, false) + text + "</style>"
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
	if lower := strings.ToLower(text); strings.Contains(lower, "url(") || strings.Contains(lower, "@import") {
		res, err := w.build(&bundleBuild{dir: path.Dir(w.base), entry: from, virtual: map[string]string{from: text}, flat: true})
		if err != nil || len(res.OutputFiles) != 1 {
			return "", false
		}
		text = w.fileURLs(string(res.OutputFiles[0].Contents))
	}
	return styleEnd.ReplaceAllString(text, `<\/$1`), true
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
func (w *pageWriter) element(t pageTag) string {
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
	if !changed {
		return ""
	}
	return tagText(t.name, t.attrs, t.closed)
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

var (
	svgDrawing = regexp.MustCompile(`(?is)<svg\b.*</svg\s*>`)
	svgActive  = regexp.MustCompile(`(?i)<(?:script|style)\b`)
)

// sprite writes the SVG file that a use element names at the end of the page,
// once, and returns the reference to its part there: browsers take no data:
// URL in a use element. A file with scripts or styles, which would then count
// for the whole page, stays a reference.
func (w *pageWriter) sprite(ref string) string {
	p, inside := snapshotRef(w.base, ref)
	part := fragmentOf(ref)
	if !inside || part == "" {
		return ""
	}
	written, seen := w.sprites[p]
	if !seen {
		text, _ := w.text(p, "image/svg+xml")
		drawing := svgDrawing.FindString(text)
		if written = drawing != "" && !svgActive.MatchString(drawing); written {
			w.tail.WriteString(`<svg aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">` + drawing + "</svg>")
		}
		w.sprites[p] = written
	}
	if !written {
		return ""
	}
	return part
}
