package web

import (
	"context"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"testing"
	"time"
)

// testBundler is the bundling process of the tests: this test binary again
// (TestMain). The race detector needs more memory than the process may have.
func testBundler() int {
	run := RunBundler
	if raceDetector {
		debug.SetMaxStack(maxBundleStack)
		run = serveBuilds
	}
	if err := run(os.Stdin, os.Stdout); err != nil {
		return 1
	}
	return 0
}

// shallowStack keeps the stack of this process small: when it reads a file that
// nests too deeply, that ends the test before it takes much memory.
func shallowStack(t *testing.T) {
	t.Helper()
	before := debug.SetMaxStack(64 << 20)
	t.Cleanup(func() { debug.SetMaxStack(before) })
}

// tooDeep is far more levels than any real file has.
const tooDeep = 200_000

// A page that esbuild cannot read is shown as it was written.
func TestADeeplyNestedPageIsShownAsItIs(t *testing.T) {
	shallowStack(t)
	const named = "b{background:url(a.png)}"
	parens, blocks := named+strings.Repeat("(", tooDeep), named+strings.Repeat("a{", tooDeep)
	_, open := folderOf(t, map[string]string{"parens.css": parens, "blocks.css": blocks, "fine.css": named, "a.png": "A"})
	for _, page := range []string{
		"<style>" + parens + "</style>",
		`<link rel="stylesheet" href="blocks.css">`,
		`<style>@import "parens.css";</style>`,
		`<p style="background:url(a.png);--x:` + strings.Repeat("[", tooDeep) + `">`,
	} {
		// The next sheet still gets its picture.
		got := wholeText(context.Background(), page+`<link rel="stylesheet" href="fine.css">`, "index.html", open)
		if want := page + "<style>b{background:url(\"" + dataOf("image/png", "A") + "\")}\n</style>"; got != want {
			t.Errorf("page %.40s… = %d bytes, want %d", page, len(got), len(want))
		}
	}
}

// The same through the routes: a file of the Thread's folder and a published page.
func TestDeeplyNestedPagesAreServed(t *testing.T) {
	shallowStack(t)
	ts := newTestServer(t, ServerConfig{})
	sum, conv, dir := chartTask(t, ts.m, ts.prov, "")
	page := "<style>b{background:url(a.png)}" + strings.Repeat("(", tooDeep) + "</style>"
	writeTree(t, dir, map[string]string{"site/index.html": page})
	match := artifactIDText.FindStringSubmatch(publishCall(t, conv, "c1", `{"path":"site","title":"Site"}`).Text)
	if match == nil {
		t.Fatal("not published")
	}
	auth := ts.login(t, "127.0.0.1:8260")
	for _, url := range []string{viewURL(sum.ID, "site/"), "/api/sessions/" + sum.ID + "/artifacts/" + match[1] + "/v/1/"} {
		target := ts.do(http.MethodGet, url, "", auth).Header().Get("Location")
		if w := ts.do(http.MethodGet, target, "", withHeader("Sec-Fetch-Dest", "iframe")); w.Code != http.StatusOK || !strings.HasSuffix(w.Body.String(), page) {
			t.Errorf("GET %s = %d, %d bytes", url, w.Code, w.Body.Len())
		}
	}
}

// A script or a sheet that nests too deeply is published as it is, and the agent
// is told. Not only brackets nest: so do operators, members and statements.
func TestPublishLeavesDeeplyNestedFiles(t *testing.T) {
	shallowStack(t)
	ts := newTestServer(t, ServerConfig{})
	sum, conv, dir := chartTask(t, ts.m, ts.prov, "")
	files := map[string]string{
		"site/index.html": `<script type="module" src="fine.js"></script>`, "site/fine.js": "document.title = 'fine'",
		"site/sheet.html": `<link rel="stylesheet" href="deep.css">`,
		"site/deep.css":   "@font-face{src:url(f.woff2)}" + strings.Repeat("a{", tooDeep), "site/f.woff2": "font",
	}
	for name, script := range map[string]string{
		"list": strings.Repeat("[", tooDeep), "not": strings.Repeat("!", tooDeep) + "1", "arrow": "x=" + strings.Repeat("a=>", tooDeep) + "1",
		"member": "x=a" + strings.Repeat(".b", tooDeep), "branch": strings.Repeat("if(a);else ", tooDeep) + ";",
	} {
		files["site/"+name+".html"] = `<script type="module" src="./` + name + `.js"></script>`
		files["site/"+name+".js"] = script
	}
	writeTree(t, dir, files)
	res := publishCall(t, conv, "c1", `{"path":"site","title":"Deep"}`)
	if res.Failed || !strings.Contains(res.Text, "index.html (index.uam-bundle.js)") {
		t.Fatalf("publish = %+v", res)
	}
	for _, want := range []string{
		"sheet.html: the fonts of deep.css are not inlined: it is nested too deeply",
		"list.html: its module scripts are not bundled: it is nested too deeply", "not.html: its", "arrow.html: its", "member.html: its", "branch.html: its",
	} {
		if !strings.Contains(res.Text, want) {
			t.Errorf("result lacks %q: %s", want, res.Text)
		}
	}
	v := publishedTree(t, ts, sum.ID, res.Text, 1)
	for name, text := range files {
		if name != "site/index.html" && readFileT(t, filepath.Join(v, strings.TrimPrefix(name, "site/"))) != text {
			t.Errorf("%s changed", name)
		}
	}
}

// A sheet can name one file many times. What comes of it has a limit, and this
// process needs little memory for it.
func TestRepeatedFilesOfASheetHaveALimit(t *testing.T) {
	if raceDetector {
		t.Skip("the memory of the bundling process has no limit here")
	}
	files := map[string]string{"large.css": strings.Repeat("b{color:red}\n", 8<<10), "f.woff2": strings.Repeat("x", 128<<10)}
	const sheets = 21
	for i := range sheets {
		files[fmt.Sprintf("s%d.css", i)] = strings.Repeat(fmt.Sprintf(`@import "s%d.css";`, i+1), 2)
	}
	files[fmt.Sprintf("s%d.css", sheets)] = "b{color:red}"
	var media strings.Builder
	for i := range 400 {
		fmt.Fprintf(&media, `@import "large.css" (width:%dpx);`, i)
	}
	files["media.css"], files["fonts.css"] = media.String(), strings.Repeat("@font-face{src:url(f.woff2)}", 300)
	dir, open := folderOf(t, files)
	for page, whole := range map[string]string{
		`<link rel="stylesheet" href="s4.css">`:    "<style>b{color:red}\n</style>",
		`<link rel="stylesheet" href="s0.css">`:    "",
		`<link rel="stylesheet" href="media.css">`: "",
	} {
		if whole == "" {
			whole = page
		}
		got := ""
		if used := allocated(func() { got = wholeText(context.Background(), page, "index.html", open) }); got != whole || used > 16<<20 {
			t.Errorf("%s = %.60s…, %d bytes, with %d MiB", page, got, len(got), used>>20)
		}
	}
	noErr(t, os.WriteFile(filepath.Join(dir, "index.html"), []byte(`<link rel="stylesheet" href="fonts.css">`), 0o600))
	var warnings []string
	if used := allocated(func() {
		_, warnings = bundlePages(context.Background(), dir, &snapshotter{ctx: context.Background()})
	}); used > 16<<20 || len(warnings) != 1 || !strings.Contains(warnings[0], "are not inlined") {
		t.Errorf("fonts: %d MiB, %q", used>>20, warnings)
	}
}

// The script of UAM's own page is a real one: minified, in many files and large.
func TestPublishBundlesALargeRealScript(t *testing.T) {
	files, err := fs.Glob(embedded, "dist/assets/*.js")
	noErr(t, err)
	if len(files) == 0 {
		t.Skip("the page is not built")
	}
	dir, entry, total := t.TempDir(), "", 0
	for _, p := range files {
		data, err := fs.ReadFile(embedded, p)
		noErr(t, err)
		name := filepath.Base(p)
		if strings.HasPrefix(name, "index-") {
			entry = name
		}
		total += len(data)
		noErr(t, os.WriteFile(filepath.Join(dir, name), data, 0o600))
	}
	noErr(t, os.WriteFile(filepath.Join(dir, "index.html"), []byte(`<script type="module" src="./`+entry+`"></script>`), 0o600))
	bundled, warnings := bundlePages(context.Background(), dir, &snapshotter{ctx: context.Background()})
	info, err := os.Stat(filepath.Join(dir, "index.uam-bundle.js"))
	if err != nil || len(bundled) != 1 || len(warnings) != 0 || info.Size() < 1<<20 {
		t.Fatalf("bundled %q, warnings %q, %v of %d bytes", bundled, warnings, info, total)
	}
}

// The end of a request ends its build too, which esbuild itself cannot stop.
func TestABuildEndsWithItsRequest(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	dir := t.TempDir()
	noErr(t, os.WriteFile(filepath.Join(dir, "index.html"), []byte(`<script type="module" src="./slow.js"></script>`), 0o600))
	// esbuild needs some ten seconds for this one.
	noErr(t, os.WriteFile(filepath.Join(dir, "slow.js"), []byte("x=(a"+strings.Repeat(",a", 40_000)+")"), 0o600))
	began := time.Now()
	_, warnings := bundlePages(ctx, dir, &snapshotter{ctx: ctx})
	if took := time.Since(began); took > 3*time.Second || len(warnings) != 1 || !strings.Contains(warnings[0], "took too long") {
		t.Fatalf("warnings %q after %s", warnings, took)
	}
}
