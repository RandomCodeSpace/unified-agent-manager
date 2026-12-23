package web

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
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
		if got := wholePage(context.Background(), in, "site/index.html", open); got != want {
			t.Errorf("wholePage(%s)\n got %s\nwant %s", in, got, want)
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
		"site/img/b.png":         "B", "site/img/b (1).png": "C", "site/f.woff2": "F", "site/f.eot": "\x00E", "site/bad.txt": "h1{}",
	})
	whole := func(in string) string { return wholePage(context.Background(), in, "site/index.html", open) }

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
			t.Errorf("wholePage(%s) = %s", same, got)
		}
	}
}

func TestWholePageWritesScriptsThatRunInOrder(t *testing.T) {
	t.Parallel()
	const tricky = "document.title = '</script><!-- <script>\u2028' // é"
	_, open := folderOf(t, map[string]string{
		"app.js": tricky, "lib/late.js": "\ufefflate()", "latin.js": "// caf\xe9", "wide.js": "\xff\xfea\x00", "main.mjs": "export {}", "style.css": "",
	})
	page := `<head><script defer id="l" data-x="1" onload="go()" integrity="sha256-x" crossorigin src="lib/late.js?v=3"></script>` +
		`<script SRC='app.js'></script></head><script type="text/JavaScript" async src="latin.js">ignored</script><script>inline()</script>`
	got := wholePage(context.Background(), page, "index.html", open)
	scripts := scriptsOf(t, got)
	if len(scripts) != 3 {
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
	// Nothing of a script's own text can end its tag or start a comment.
	if rest := writtenScript.ReplaceAllString(got, ""); rest != "<head></head><script>inline()</script>" {
		t.Errorf("page around the scripts = %s", rest)
	}
	const same = `<script type="module" src="main.mjs"></script><script nomodule src="app.js"></script><script src="gone.js"></script>` +
		`<script type="text/babel" src="app.js"></script><script src="style.css"></script><script src="wide.js"></script><script src="https://host.example/a.js"></script>`
	if got := wholePage(context.Background(), same, "index.html", open); got != same {
		t.Errorf("wholePage(%s) = %s", same, got)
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
	got := wholePage(context.Background(), page+`<script src="ok.js"></script>`, "index.html", open)
	if strings.Contains(got, "secret") || !strings.HasPrefix(got, page[:strings.Index(page, "<style>")]) || !strings.Contains(got, "fine") {
		t.Fatalf("page = %s", got)
	}
}

func TestWholePageFollowsTheBaseAndKeepsAPageWithItsOwnPolicy(t *testing.T) {
	t.Parallel()
	_, open := folderOf(t, map[string]string{"site/assets/a.png": "A", "site/assets/s.css": "p { background: url(a.png) url(gone.png) }", "site/a.png": "wrong"})
	whole := func(in string) string { return wholePage(context.Background(), in, "site/index.html", open) }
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
			t.Errorf("wholePage(%s) = %s", same, got)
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
	got := wholePage(context.Background(), page, "index.html", open)
	if strings.Count(got, `<img src="big.png">`) != 1 || strings.Count(got, "data:image/png") != 3 || len(scriptsOf(t, got[len(got)-200:])) != 1 ||
		!strings.HasPrefix(got, `<link rel="stylesheet" href="huge.css">`) || len(got) > 22<<20 {
		t.Fatalf("page of %d bytes, %d pictures written", len(got), strings.Count(got, "data:image/png"))
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if got := wholePage(ctx, page, "index.html", open); got != page {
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

// UAM's part stands before a policy of the page's own, which would refuse it.
func TestPageHeadStandsBeforeThePagesPolicy(t *testing.T) {
	t.Parallel()
	const start = `<!doctype html><html lang="en"><head><meta charset="utf-8"/>`
	for _, rest := range []string{`<meta http-equiv="Content-Security-Policy" content="script-src 'self'">`, "<title>x</title>", "text"} {
		if got := pageHeadOffset(strings.NewReader(start + rest)); got != int64(len(start)) {
			t.Errorf("offset before %s = %d, want %d", rest, got, len(start))
		}
	}
}
