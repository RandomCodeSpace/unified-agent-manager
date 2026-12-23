package web

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/version"
)

// folderOf writes files into a folder of its own and opens them as the view
// route does.
func folderOf(t *testing.T, files map[string]string) (string, fileOpener) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "thread")
	noErr(t, os.MkdirAll(dir, 0o700))
	writeTree(t, dir, files)
	return dir, func(p string) (*ServedFile, error) { return openView(dir, p) }
}

func wholeText(ctx context.Context, doc, p string, open fileOpener) string {
	var page strings.Builder
	_ = wholePage(ctx, doc, p, open, "").writeTo(&page)
	return page.String()
}

// wide is plain ASCII text in UTF-16, little endian and without its mark.
func wide(text string) string {
	var out strings.Builder
	for _, c := range text {
		out.WriteString(string(c) + "\x00")
	}
	return out.String()
}

func dataOf(mime, text string) string {
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString([]byte(text))
}

var writtenScript = regexp.MustCompile(`<script data-uam-script="\d+"( type="module")?>uamScript\((.*?)\)</script>`)

type runScript struct {
	later bool
	src   string
	attrs map[string]any
	code  string
}

// scriptsOf reads the scripts written into a page, in their order.
func scriptsOf(t *testing.T, page string) []runScript {
	t.Helper()
	var out []runScript
	for _, m := range writtenScript.FindAllStringSubmatch(page, -1) {
		var args []any
		noErr(t, json.Unmarshal([]byte("["+m[2]+"]"), &args))
		out = append(out, runScript{later: m[1] != "", src: args[1].(string), attrs: args[2].(map[string]any), code: args[3].(string)})
	}
	return out
}

func TestWholePageWritesPicturesIntoTheirTags(t *testing.T) {
	t.Parallel()
	const icons = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><symbol id="ok"/><symbol id="no"/></svg>`
	_, open := folderOf(t, map[string]string{
		"site/a.png": "A", "site/my b.png": "B", "shared/c.svg": "<svg/>", "site/icons.svg": icons,
		"site/live.svg": `<svg><script>1</script><symbol id="x"/></svg>`, "site/clip.mp4": "V", "site/notes.txt": "N",
	})
	a, b, c := dataOf("image/png", "A"), dataOf("image/png", "B"), dataOf("image/svg+xml", "<svg/>")
	for in, want := range map[string]string{
		`<img alt="x &amp; y" SRC=a.png>`:          `<img alt="x &amp; y" src="` + a + `">`,
		`<img src="my%20b.png?v=2">`:               `<img src="` + b + `">`,
		`<img src="../shared/c.svg#part">`:         `<img src="` + c + `#part">`,
		`<img srcset="a.png 1x, my%20b.png 2x">`:   `<img srcset="` + a + ` 1x, ` + b + ` 2x">`,
		`<img srcset="a.png, gone.png 640w">`:      `<img srcset="` + a + `, gone.png 640w">`,
		`<source srcset="a.png" media="print">`:    `<source srcset="` + a + `" media="print">`,
		`<video poster="a.png" src="clip.mp4">`:    `<video poster="` + a + `" src="clip.mp4">`,
		`<image xlink:href="a.png" width="4"/>`:    `<image xlink:href="` + a + `" width="4"/>`,
		`<p style="background: url('a.png') red">`: `<p style="background:url(&#34;` + a + `&#34;) red">`,
		`<p style="background: url(gone.png)">`:    `<p style="background:url(&#34;gone.png&#34;)">`,
		`<svg><use href="icons.svg#ok"/><use xlink:href="icons.svg#no"/></svg>`: `<svg><use href="#ok"/><use xlink:href="#no"/></svg>` +
			`<svg aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">` + icons[len(`<?xml version="1.0"?>`):] + `</svg>`,
		// These stay as they were written.
		`<img src="gone.png"><img src="notes.txt"><img src=""><img src="#a"><img>`:     "",
		`<img src="/site/a.png"><img src="../../a.png"><img src="//host/a.png">`:       "",
		`<img src="https://host.example/a.png"><img src="data:image/png;base64,QQ==">`: "",
		`<video src="clip.mp4"></video><source src="a.png"><a href="a.png">a</a>`:      "",
		`<svg><use href="live.svg#x"/><use href="icons.svg"/></svg>`:                   "",
		`<!-- <img src="a.png"> --><textarea><img src="a.png"></textarea>`:             "",
		`<p style="color: red"><p style="a{url(a.png)}">`:                              "",
		`text <img src="a.png"`: "",
	} {
		if want == "" {
			want = in
		}
		if got := wholeText(context.Background(), in, "site/index.html", open); got != want {
			t.Errorf("wholeText(%s)\n got %s\nwant %s", in, got, want)
		}
	}
}

func TestWholePageWritesStyleSheets(t *testing.T) {
	t.Parallel()
	_, open := folderOf(t, map[string]string{
		"site/plain.css":         "\ufeffh1 { color: red } /* </STYLE> */",
		"site/css/main.css":      "@import 'more/part.css' screen;\n@import url(\"gone.css\");\n@import url(https://host.example/x.css);\n.a { background: url( \"../img/b (1).png\" ) } .c { mask: url(#m) }\n/* url(../img/b.png) */ .t::before { content: \"url(../img/b.png) </style>\" }",
		"site/css/more/part.css": "@import '../main.css';\n.p { background: URL(../../img/b.png?v=1); cursor: url(gone.cur?a=1#b), auto }",
		"site/font.css":          "@font-face { font-family: F; src: url('f.eot?#iefix') format('embedded-opentype'), url(f.woff2) format('woff2') }",
		"site/wide.css":          "\xff\xfe" + wide(".w { color: red }"), "site/mark.css": "\ufeff.m { color: red }",
		"site/img/b.png": "B", "site/img/b (1).png": "C", "site/f.woff2": "F", "site/f.eot": "\x00E", "site/bad.txt": "h1{}",
	})
	whole := func(in string) string { return wholeText(context.Background(), in, "site/index.html", open) }

	got := whole(`<link rel="stylesheet" href="plain.css" id="s" media="print" onload="this.media='all'" integrity="sha256-x" crossorigin>`)
	if want := `<style id="s" media="print" onload="this.media=&#39;all&#39;">h1 { color: red } /* <\/STYLE> */</style>`; got != want {
		t.Errorf("plain sheet\n got %s\nwant %s", got, want)
	}
	got = whole(`<link rel=stylesheet href="css/main.css">`)
	for _, want := range []string{
		`@import"css/gone.css";`, `@import"https://host.example/x.css";`, `@media screen{`,
		`.p{background:url("` + dataOf("image/png", "B") + `");cursor:url("css/more/gone.cur?a=1#b"),auto}`,
		`.a{background:url("` + dataOf("image/png", "C") + `")}`, `.c{mask:url(#m)}`,
		`content:"url(../img/b.png) <\/style>"`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("imported sheet lacks %s in\n%s", want, got)
		}
	}
	if strings.Contains(got, fileMark) || strings.Count(got, "</style") != 1 {
		t.Errorf("imported sheet = %s", got)
	}
	got = whole(`<link rel="stylesheet" href="font.css">`)
	if !strings.Contains(got, `src:url("f.eot?#iefix") format("embedded-opentype"),url("`+dataOf("font/woff2", "F")+`") format("woff2")`) {
		t.Errorf("font sheet = %s", got)
	}
	if got, want := whole(`<style>@import "wide.css"; @import "mark.css";</style>`), `<style>.w{color:red}.m{color:red}</style>`; strings.ReplaceAll(got, "\n", "") != want {
		t.Errorf("imported sheets with a byte mark\n got %s\nwant %s", got, want)
	}
	got = whole(`<style media="screen">@import "plain.css"; p { background: url(img/b.png) }</style>`)
	if want := `<style media="screen">h1{color:red}p{background:url("` + dataOf("image/png", "B") + `")}</style>`; strings.TrimSpace(strings.ReplaceAll(got, "\n", "")) != want {
		t.Errorf("style element\n got %s\nwant %s", got, want)
	}
	for _, same := range []string{
		`<link rel="stylesheet" href="gone.css"><link rel="stylesheet" href="bad.txt"><link rel="stylesheet">`,
		`<link rel="stylesheet" href="plain.css" disabled><link rel="alternate stylesheet" title="b" href="plain.css">`,
		`<link rel="stylesheet" type="text/less" href="plain.css"><link rel="icon" href="img/b.png"><link rel="stylesheet" href="../../plain.css">`,
		`<style>p { color: red }</style><style type="text/less">p { background: url(img/b.png) }</style>`,
	} {
		if got := whole(same); got != same {
			t.Errorf("wholeText(%s) = %s", same, got)
		}
	}
}

func TestWholePageWritesScriptsThatRunInOrder(t *testing.T) {
	t.Parallel()
	const tricky = "document.title = '</script><!-- <script>\u2028' // é"
	_, open := folderOf(t, map[string]string{
		"app.js": tricky, "lib/late.js": "\ufefflate()", "latin.js": "// caf\xe9", "wide.js": "\xff\xfea\x00\xe9\x00", "main.mjs": "export {}", "style.css": "",
	})
	page := `<head><script defer id="l" data-x="1" onload="go()" integrity="sha256-x" crossorigin src="lib/late.js?v=3"></script>` +
		`<script SRC='app.js'></script></head><script type="text/JavaScript" async src="latin.js">ignored</script><script>inline()</script><script src="wide.js"></script>`
	got := wholeText(context.Background(), page, "index.html", open)
	scripts := scriptsOf(t, got)
	if len(scripts) != 4 {
		t.Fatalf("scripts = %+v in %s", scripts, got)
	}
	if s := scripts[0]; !s.later || s.src != "lib/late.js?v=3" || s.code != "late()" || len(s.attrs) != 3 || s.attrs["id"] != "l" || s.attrs["data-x"] != "1" || s.attrs["onload"] != "go()" {
		t.Errorf("deferred script = %+v", s)
	}
	if s := scripts[1]; s.later || s.src != "app.js" || s.code != tricky || len(s.attrs) != 0 {
		t.Errorf("script = %+v", s)
	}
	if s := scripts[2]; !s.later || s.code != "// caf\ufffd" {
		t.Errorf("async script = %+v", s)
	}
	if s := scripts[3]; s.code != "a\u00e9" {
		t.Errorf("UTF-16 script = %+v", s)
	}
	// Nothing of a script's own text can end its tag or start a comment.
	if rest := writtenScript.ReplaceAllString(got, ""); rest != "<head></head><script>inline()</script>" {
		t.Errorf("page around the scripts = %s", rest)
	}
	const same = `<script type="module" src="main.mjs"></script><script nomodule src="app.js"></script><script src="gone.js"></script>` +
		`<script type="text/babel" src="app.js"></script><script src="style.css"></script><script src="https://host.example/a.js"></script>`
	if got := wholeText(context.Background(), same, "index.html", open); got != same {
		t.Errorf("wholeText(%s) = %s", same, got)
	}
}

// The files a page may name are those of its folder, without links that lead
// out and without the names a snapshot leaves out.
func TestWholePageReadsOnlyFilesOfTheFolder(t *testing.T) {
	t.Parallel()
	dir, open := folderOf(t, map[string]string{".env.js": "secret", "node_modules/a.js": "secret", ".git/b.css": "secret", "ok.js": "fine"})
	noErr(t, os.WriteFile(filepath.Join(filepath.Dir(dir), "out.js"), []byte("secret"), 0o600))
	noErr(t, os.Symlink(filepath.Join(filepath.Dir(dir), "out.js"), filepath.Join(dir, "link.js")))
	const page = `<script src=".env.js"></script><script src="node_modules/a.js"></script><link rel="stylesheet" href=".git/b.css">` +
		`<script src="link.js"></script><script src="../out.js"></script><script src="%2e%2e/out.js"></script><style>@import ".git/b.css"; @import "../out.css";</style>`
	got := wholeText(context.Background(), page+`<script src="ok.js"></script>`, "index.html", open)
	if strings.Contains(got, "secret") || !strings.HasPrefix(got, page[:strings.Index(page, "<style>")]) || !strings.Contains(got, "fine") {
		t.Fatalf("page = %s", got)
	}
}

func TestWholePageFollowsTheBaseAndKeepsAPageWithItsOwnPolicy(t *testing.T) {
	t.Parallel()
	_, open := folderOf(t, map[string]string{"site/assets/a.png": "A", "site/assets/s.css": "p { background: url(a.png) url(gone.png) }", "site/a.png": "wrong"})
	whole := func(in string) string { return wholeText(context.Background(), in, "site/index.html", open) }
	a := dataOf("image/png", "A")
	if got, want := whole(`<base target="_blank"><base href="assets/"><base href="../"><img src="a.png"><link rel="stylesheet" href="s.css">`),
		`<base target="_blank"><base href="assets/"><base href="../"><img src="`+a+`"><style>p{background:url("`+a+`") url("gone.png")}`+"\n</style>"; got != want {
		t.Errorf("base\n got %s\nwant %s", got, want)
	}
	for _, same := range []string{
		`<base href="https://host.example/"><img src="a.png">`, `<base href="/"><img src="a.png">`,
		`<meta http-equiv="content-security-policy" content="script-src 'none'"><img src="a.png">`,
	} {
		if got := whole(same); got != same {
			t.Errorf("wholeText(%s) = %s", same, got)
		}
	}
}

// Each use of a file counts, pictures leave room for the code after them, and
// what no longer fits stays a reference. A page that is no longer wanted costs
// nothing.
func TestWholePageStaysBelowItsLimit(t *testing.T) {
	t.Parallel()
	dir, open := folderOf(t, map[string]string{"small.png": "S", "app.js": "run()"})
	for name, size := range map[string]int64{"big.png": 5 << 20, "huge.css": 17 << 20} {
		f, err := os.Create(filepath.Join(dir, name))
		noErr(t, err)
		noErr(t, f.Truncate(size))
		noErr(t, f.Close())
	}
	const page = `<link rel="stylesheet" href="huge.css"><img src="big.png"><img src="big.png"><img src="big.png"><img src="small.png"><script src="app.js"></script>`
	got := wholeText(context.Background(), page, "index.html", open)
	if strings.Count(got, `<img src="big.png">`) != 1 || strings.Count(got, "data:image/png") != 3 || len(scriptsOf(t, got[len(got)-200:])) != 1 ||
		!strings.HasPrefix(got, `<link rel="stylesheet" href="huge.css">`) || len(got) > 22<<20 {
		t.Fatalf("page of %d bytes, %d pictures written", len(got), strings.Count(got, "data:image/png"))
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if got := wholeText(ctx, page, "index.html", open); got != page {
		t.Fatalf("page after its request ended = %d bytes", len(got))
	}
}

// A framed page and one in a tab of its own come whole, from the Thread's
// folder and from a published version; every other request gets the file. The
// ETag follows each file in the page.
func TestShownPagesAreServedWhole(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, conv, dir := chartTask(t, ts.m, ts.prov, "")
	const page = `<!doctype html><link rel="stylesheet" href="style.css"><script src="app.js"></script><a href="details.html">more</a>`
	writeTree(t, dir, map[string]string{"site/index.html": page, "site/style.css": "h1{color:red}", "site/app.js": "run()"})
	match := artifactIDText.FindStringSubmatch(publishCall(t, conv, "c1", `{"path":"site","title":"Site"}`).Text)
	if match == nil {
		t.Fatal("not published")
	}
	auth := ts.login(t, "127.0.0.1:8260")
	for name, c := range map[string]struct{ url, framed string }{
		"folder":    {viewURL(sum.ID, "site/"), "<!doctype html>" + pageScript},
		"published": {"/api/sessions/" + sum.ID + "/artifacts/" + match[1] + "/v/1/", "<!doctype html><style data-uam-theme>" + artifactTheme + "</style>" + pageScript},
	} {
		redirect := ts.do(http.MethodGet, c.url+"?id=3&specs=0", "", auth)
		target := redirect.Header().Get("Location")
		if !strings.HasSuffix(target, "?id=3&specs=0") {
			t.Fatalf("%s: a page's own parameters are lost in %q", name, target)
		}
		get := func(method, dest string, opts ...reqOpt) (int, string, http.Header) {
			w := ts.do(method, target, "", append(opts, withHeader("Sec-Fetch-Dest", dest))...)
			return w.Code, w.Body.String(), w.Header()
		}
		whole := `<style>h1{color:red}</style><script data-uam-script="1">uamScript(1,"app.js",{},"run()")</script><a href="details.html">more</a>`
		code, body, h := get(http.MethodGet, "iframe")
		if code != http.StatusOK || body != c.framed+whole {
			t.Errorf("%s: framed page = %d %s", name, code, body)
		}
		if _, tab, _ := get(http.MethodGet, "document"); tab != "<!doctype html>"+pageScript+whole {
			t.Errorf("%s: page in a tab = %s", name, tab)
		}
		for _, dest := range []string{"empty", ""} {
			if _, raw, _ := get(http.MethodGet, dest); raw != page {
				t.Errorf("%s: file for %q = %s", name, dest, raw)
			}
		}
		etag := h.Get("ETag")
		if code, body, _ := get(http.MethodGet, "iframe", withHeader("If-None-Match", etag)); etag == "" || code != http.StatusNotModified || body != "" {
			t.Errorf("%s: revalidation with %q = %d %q", name, etag, code, body)
		}
		if name == "folder" {
			writeTree(t, dir, map[string]string{"site/style.css": "h1{color:blue}"})
			if code, body, _ := get(http.MethodGet, "iframe", withHeader("If-None-Match", etag)); code != http.StatusOK || !strings.Contains(body, "blue") {
				t.Errorf("revalidation after an edit = %d %s", code, body)
			}
			writeTree(t, dir, map[string]string{"site/style.css": "h1{color:red}"})
		}
	}
}

// A page above the limit is not read into memory: it comes with UAM's part and
// its files stay references.
func TestAVeryLargePageIsStreamed(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, dir := viewTask(t, ts)
	page := `<!doctype html><img src="../shot.png">` + strings.Repeat(" ", maxWholePage)
	noErr(t, os.WriteFile(filepath.Join(dir, "out", "large.html"), []byte(page), 0o600))
	view := authenticatedFileView(t, ts)
	w := view(http.MethodGet, viewURL(sum.ID, "out/large.html"), withHeader("Sec-Fetch-Dest", "iframe"))
	if w.Code != http.StatusOK || w.Header().Get("ETag") != "" || w.Body.String() != page[:15]+pageScript+page[15:] {
		t.Fatalf("large page = %d, %d bytes, headers %v", w.Code, w.Body.Len(), w.Header())
	}
	if w := view(http.MethodHead, viewURL(sum.ID, "out/large.html"), withHeader("Sec-Fetch-Dest", "iframe")); w.Code != http.StatusOK || w.Body.Len() != 0 {
		t.Fatalf("HEAD = %d, %d bytes", w.Code, w.Body.Len())
	}
}

func headOffset(page string) int64 {
	return pageHeadOffset(strings.NewReader(page), int64(len(page)))
}

// UAM's part stands before a policy of the page's own, which would refuse it.
func TestPageHeadStandsBeforeThePagesPolicy(t *testing.T) {
	t.Parallel()
	const start = `<!doctype html><html lang="en"><head><meta charset="utf-8"/>`
	for _, rest := range []string{`<meta http-equiv="Content-Security-Policy" content="script-src 'self'">`, "<title>x</title>", "text"} {
		if got := headOffset(start + rest); got != int64(len(start)) {
			t.Errorf("offset before %s = %d, want %d", rest, got, len(start))
		}
	}
}

// The names a snapshot leaves out are left out wherever a path leads: behind a
// link, behind the separator of Windows and in any case.
func TestWholePageLeavesOutPrivateNamesBehindEveryPath(t *testing.T) {
	t.Parallel()
	dir, open := folderOf(t, map[string]string{
		".env.js": "secret", "node_modules/a.css": "secret", ".ENV.local.js": "secret", "Node_Modules/b.js": "secret", `up\.env.js`: "secret", "deep/ok.js": "fine",
	})
	for link, target := range map[string]string{"data.js": ".env.js", "vendor": "node_modules", "late.js": "data.js", "app.js": "deep/ok.js"} {
		noErr(t, os.Symlink(target, filepath.Join(dir, link)))
	}
	const page = `<script src="data.js"></script><script src="late.js"></script><link rel="stylesheet" href="vendor/a.css"><script src=".ENV.local.js"></script>` +
		`<script src="Node_Modules/b.js"></script><script src="up%5C.env.js"></script>`
	got := wholeText(context.Background(), page+`<style>@import "vendor/a.css";</style><script src="app.js"></script>`, "index.html", open)
	if strings.Contains(got, "secret") || !strings.HasPrefix(got, page) || !strings.Contains(got, "fine") {
		t.Fatalf("page = %s", got)
	}
}

// A tag of a drawing can end itself; what follows it is read as in a browser.
func TestWholePageReadsDrawingsAndTemplates(t *testing.T) {
	t.Parallel()
	_, open := folderOf(t, map[string]string{"a.png": "A", "app.js": "run()"})
	whole := func(in string) string { return wholeText(context.Background(), in, "index.html", open) }
	a := dataOf("image/png", "A")
	const app = `<script data-uam-script="1">uamScript(1,"app.js",{},"run()")</script>`
	for in, want := range map[string]string{
		`<svg><script/><style/><title/><image href="a.png"/></svg><img src="a.png">`:                                             `<svg><script/><style/><title/><image href="` + a + `"/></svg><img src="` + a + `">`,
		`<svg><svg></svg><style/><image href="a.png"/></svg><script src="app.js"></script>`:                                      `<svg><svg></svg><style/><image href="` + a + `"/></svg>` + app,
		`<svg/><script src="app.js"/></script>`:                                                                                  `<svg/>` + app,
		`<svg><foreignObject><style>p { background: url(a.png) }</style></foreignObject></svg>`:                                  `<svg><foreignObject><style>p{background:url("` + a + `")}` + "\n" + `</style></foreignObject></svg>`,
		`<svg><style>a { fill: url(a.png) }</style></svg>`:                                                                       `<svg><style>a{fill:url("` + a + `")}` + "\n" + `</style></svg>`,
		`<svg><style><![CDATA[ a { fill: url(a.png) } ]]></style></svg>`:                                                         "",
		`<svg><title>x <b>y</title><image href="a.png"/><desc><![CDATA[ > </svg><script src="app.js"></script> ]]></desc></svg>`: `<svg><title>x <b>y</title><image href="` + a + `"/><desc><![CDATA[ > </svg><script src="app.js"></script> ]]></desc></svg>`,
		`<svg><title><img src="a.png"></title></svg>`:                                                                            `<svg><title><img src="` + a + `"></title></svg>`,
		`<svg><script src="app.js"></script></svg><script src="app.js"></script>`:                                                `<svg><script src="app.js"></script></svg>` + app,
		// What a template holds is no part of the page yet.
		`<template><meta http-equiv="Content-Security-Policy" content="script-src 'none'"><base href="https://host.example/"><script src="app.js"></script></template><script src="app.js"></script>`: `<template><meta http-equiv="Content-Security-Policy" content="script-src 'none'"><base href="https://host.example/"><script src="app.js"></script></template>` + app,
		`<template><template></template><script src="app.js"></script><img src="a.png"></template>`:                                                                                                   `<template><template></template><script src="app.js"></script><img src="` + a + `"></template>`,
	} {
		if want == "" {
			want = in
		}
		if got := whole(in); got != want {
			t.Errorf("wholePage(%s)\n got %s\nwant %s", in, got, want)
		}
	}
}

func TestWholePageFollowsEachFormOfABase(t *testing.T) {
	t.Parallel()
	_, open := folderOf(t, map[string]string{"a.png": "top", "site/a.png": "site", "site/sub/a.png": "sub"})
	for base, want := range map[string]string{
		"": "site", "?v=1": "site", "#top": "site", ".": "site", "./": "site", "..": "top", "../": "top", "sub/": "sub", "sub/?v=1": "sub", "sub/#top": "sub", "sub/.": "sub",
		"sub/page.html": "sub", "sub": "site", "sub/..": "site",
		"../..": "", "../../": "", "//host.example/": "",
	} {
		image := dataOf("image/png", want)
		if want == "" {
			image = "a.png"
		}
		head := `<base href="` + base + `">`
		got := wholeText(context.Background(), head+`<img src="a.png"><p style="background:url(a.png)">`, "site/index.html", open)
		style := "background:url(&#34;" + image + "&#34;)"
		if want == "" {
			style = "background:url(a.png)"
		}
		if got != head+`<img src="`+image+`"><p style="`+style+`">` {
			t.Errorf("base %q: %s", base, got)
		}
	}
}

// A drawing of a sprite file comes into the page itself, so it stays out when
// it would do more there than draw.
func TestWholePageTakesOnlySpritesThatFit(t *testing.T) {
	t.Parallel()
	dir, open := folderOf(t, map[string]string{
		"good.svg": `<svg><symbol id="ok"/></svg>`, "twin.svg": `<svg><symbol id="ok"/></svg>`, "taken.svg": `<svg><symbol id="mine"/></svg>`,
		"event.svg": `<svg><symbol id="e"><path onload="run()"/></symbol></svg>`, "html.svg": `<svg><symbol id="h"><foreignObject><p>x</p></foreignObject></symbol></svg>`,
		"style.svg": `<svg><style/><symbol id="s"/></svg>`, "last.png": "L",
	})
	f, err := os.Create(filepath.Join(dir, "big.png"))
	noErr(t, err)
	noErr(t, f.Truncate(maxWholePage-pageCodeRoom-1000))
	noErr(t, f.Close())
	noErr(t, os.WriteFile(filepath.Join(dir, "large.svg"), []byte(`<svg><symbol id="l"/>`+strings.Repeat(" ", 1000)+`</svg>`), 0o600))
	use := func(files ...string) string {
		out := ""
		for _, file := range files {
			out += `<use href="` + file + `"/>`
		}
		return out
	}
	page := `<p id="mine"></p><svg>` + use("good.svg#ok", "twin.svg#ok", "taken.svg#mine", "event.svg#e", "html.svg#h", "style.svg#s") + `</svg>`
	got := wholeText(context.Background(), page, "index.html", open)
	want := `<p id="mine"></p><svg>` + use("#ok", "twin.svg#ok", "taken.svg#mine", "event.svg#e", "html.svg#h", "style.svg#s") + `</svg>` +
		`<svg aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden"><svg><symbol id="ok"/></svg></svg>`
	if got != want {
		t.Errorf("sprites\n got %s\nwant %s", got, want)
	}
	got = wholeText(context.Background(), `<img src="big.png"><svg><use href="large.svg#l"/></svg>`, "index.html", open)
	if !strings.HasSuffix(got, `<svg><use href="large.svg#l"/></svg>`) || !strings.HasPrefix(got, `<img src="data:`) {
		t.Errorf("a sprite past the room for pictures: %.40s … %s", got, got[len(got)-60:])
	}
}

// The text of a sheet can say what UAM writes for its own use, and one that
// names no file stays as its author wrote it.
func TestWholePageKeepsTheTextOfASheet(t *testing.T) {
	t.Parallel()
	_, open := folderOf(t, map[string]string{"a.png": "A"})
	whole := func(in string) string { return wholeText(context.Background(), in, "index.html", open) }
	got := whole(`<style>p { background: url(a.png) } p::after { content: "uam-file:x url(uam-file:a.png) uam-data-0." }</style>`)
	if !strings.Contains(got, `content:"uam-file:x url(uam-file:a.png) uam-data-0."`) || !strings.Contains(got, `url("`+dataOf("image/png", "A")+`")`) {
		t.Errorf("sheet = %s", got)
	}
	for _, same := range []string{
		`<style>p { background: URL( "data:image/png;base64,QQ==" ); color: rgb(1, 2, 3) }  @media (width > 1px) { }</style>`,
		`<style>@font-face { font-family: F; src: url(DATA:font/woff2;base64,QQ==) }</style>`,
	} {
		if got := whole(same); got != same {
			t.Errorf("wholePage(%s) = %s", same, got)
		}
	}
}

// Many open drawings take no more time for each one, and the reading ends with
// its request.
func TestTagsAreReadInOnePass(t *testing.T) {
	t.Parallel()
	const n = 100_000
	page := strings.Repeat("<svg>", n) + strings.Repeat("</math></template>", n) + `<style></style><link rel="stylesheet" href="a.css">`
	seen, begin := 0, time.Now()
	eachTag(page, func(tag pageTag) bool {
		seen++
		return !tag.inert
	})
	if took := time.Since(begin); seen != n+2 || took > 12*time.Second {
		t.Errorf("%d tags of %d in %s", seen, n+2, took)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, styles := scanPage(ctx, `<p>`+page); styles != nil {
		t.Error("a page was read to its end after its request")
	}
	if (&pageWriter{bundler: &bundler{ctx: ctx}}).fits(`<svg><path/></svg>`) {
		t.Error("a drawing was taken after its request")
	}
	if modules, styles := scanPage(context.Background(), `<template><script type="module" src="a.js"></script><link rel="stylesheet" href="a.css"></template><script type="module"></script>`); len(modules) != 1 || styles != nil {
		t.Errorf("scripts and sheets outside a template = %+v, %+v", modules, styles)
	}
}

// UAM's part does not get into a comment or a tag that is still open.
func TestPageHeadStandsOutsideAnOpenToken(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("words ", 3000)
	for page, want := range map[string]int{
		"<!--" + long + "--><!doctype html><p>x":                            len("<!--" + long + "--><!doctype html>"),
		`<!doctype html><html data-x="` + long + `"><head><p>x`:             len(`<!doctype html><html data-x="` + long + `"><head>`),
		"<!doctype html><!--" + long + "<p>x</p>":                           len("<!doctype html>"),
		"<!doctype html><!--" + strings.Repeat(long, 100) + "--><head><p>x": len("<!doctype html>"),
		"<!doctype html>":        len("<!doctype html>"),
		"<!doctype html <p":      0,
		"<!-- c --><!doctype ht": len("<!-- c -->"),
	} {
		if got := headOffset(page); got != int64(want) {
			t.Errorf("offset in %.30s… (%d bytes) = %d, want %d", page, len(page), got, want)
		}
	}
}

// A page in UTF-16 is sent as the UTF-8 that its answer names.
func TestAPageInUTF16IsSentAsUTF8(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, dir := viewTask(t, ts)
	view := authenticatedFileView(t, ts)
	const page = "<!doctype html><h1>\u00dcber \U0001f600</h1>"
	units := utf16.Encode([]rune("\ufeff" + page))
	for name, order := range map[string]binary.AppendByteOrder{"little": binary.LittleEndian, "big": binary.BigEndian} {
		var file []byte
		for _, u := range units {
			file = order.AppendUint16(file, u)
		}
		noErr(t, os.WriteFile(filepath.Join(dir, "out", name+".html"), file, 0o600))
		w := view(http.MethodGet, viewURL(sum.ID, "out/"+name+".html"), withHeader("Sec-Fetch-Dest", "iframe"))
		if want := page[:15] + pageScript + page[15:]; w.Body.String() != want {
			t.Errorf("%s endian page = %q", name, w.Body.String())
		}
	}
}

// The tests below use all of pageSlots or change its time, so they run alone.

// The page of a published version is known without a build, one more page waits
// for a free slot, and it stops waiting with its browser.
func TestPagesAreBuiltAFewAtATime(t *testing.T) {
	ts := newTestServer(t, ServerConfig{})
	sum, conv, dir := chartTask(t, ts.m, ts.prov, "")
	writeTree(t, dir, map[string]string{"site/index.html": `<h1>Site</h1><script src="app.js"></script>`, "site/app.js": "run()"})
	match := artifactIDText.FindStringSubmatch(publishCall(t, conv, "c1", `{"path":"site","title":"Site"}`).Text)
	if match == nil {
		t.Fatal("not published")
	}
	auth := ts.login(t, "127.0.0.1:8260")
	target := func(url string) string { return ts.do(http.MethodGet, url, "", auth).Header().Get("Location") }
	published, file := target("/api/sessions/"+sum.ID+"/artifacts/"+match[1]+"/v/1/"), target(viewURL(sum.ID, "site/"))
	get := func(url, dest string, opts ...reqOpt) *httptest.ResponseRecorder {
		return ts.do(http.MethodGet, url, "", append(opts, withHeader("Sec-Fetch-Dest", dest))...)
	}
	framed, tab := get(published, "iframe").Header().Get("ETag"), get(published, "document").Header().Get("ETag")
	if framed == "" || framed == tab || !strings.Contains(framed, version.String()) {
		t.Fatalf("ETags of a version = %q in a frame, %q in a tab", framed, tab)
	}
	for range cap(pageSlots) {
		pageSlots <- struct{}{}
	}
	if w := get(published, "iframe", withHeader("If-None-Match", "W/"+framed)); w.Code != http.StatusNotModified || w.Body.Len() != 0 || w.Header().Get("Content-Type") != "" {
		t.Errorf("a version the browser has = %d, %d bytes", w.Code, w.Body.Len())
	}
	ctx, leave := context.WithCancel(context.Background())
	done := make(chan *httptest.ResponseRecorder)
	go func() { done <- get(file, "iframe", func(r *http.Request) { *r = *r.WithContext(ctx) }) }()
	select {
	case w := <-done:
		t.Fatalf("a page was built without a free slot: %d %s", w.Code, w.Body)
	case <-time.After(50 * time.Millisecond):
	}
	leave()
	select {
	case w := <-done:
		if w.Body.Len() != 0 {
			t.Errorf("answer to a browser that left = %s", w.Body)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the page still waits after its browser left")
	}
	for range cap(pageSlots) {
		<-pageSlots
	}
	if w := get(file, "iframe"); w.Code != http.StatusOK || len(pageSlots) != 0 {
		t.Errorf("page with free slots = %d, %d slots in use", w.Code, len(pageSlots))
	}
	// A version that is not complete for lack of time is no copy to keep.
	defer func(d time.Duration) { wholePageTimeout = d }(wholePageTimeout)
	wholePageTimeout = 0
	if w := get(published, "iframe"); w.Header().Get("ETag") != "" || !strings.Contains(w.Body.String(), `<script src="app.js">`) {
		t.Errorf("version without time: ETag %q, %s", w.Header().Get("ETag"), w.Body)
	}
}

// A page needs little more memory than the files in it. A third copy of them
// would be over the limit, which leaves room for what the race detector adds.
func TestAWholePageUsesLittleMemory(t *testing.T) {
	dir, open := folderOf(t, map[string]string{
		"index.html": `<img src="a.png"><img src="b.png"><script src="app.js"></script>`, "app.js": strings.Repeat("run(1)\n\n", 128<<10),
	})
	for name, size := range map[string]int64{"a.png": 5 << 20, "b.png": 5 << 20} {
		f, err := os.Create(filepath.Join(dir, name))
		noErr(t, err)
		noErr(t, f.Truncate(size))
		noErr(t, f.Close())
	}
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.SetPathValue("path", "index.html")
	f, err := open("index.html")
	noErr(t, err)
	defer func() { _ = f.File.Close() }()
	w := &countedAnswer{header: http.Header{}}
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	servePage(w, r, f, open, pageScript, false)
	runtime.ReadMemStats(&after)
	if used := after.TotalAlloc - before.TotalAlloc; w.size < 14<<20 || used > 24<<20 {
		t.Fatalf("a page of 11 MiB used %d MiB for an answer of %d MiB", used>>20, w.size>>20)
	}
}

type countedAnswer struct {
	header http.Header
	size   int
}

func (w *countedAnswer) Header() http.Header { return w.header }
func (w *countedAnswer) WriteHeader(int)     {}
func (w *countedAnswer) Write(p []byte) (int, error) {
	w.size += len(p)
	return len(p), nil
}
