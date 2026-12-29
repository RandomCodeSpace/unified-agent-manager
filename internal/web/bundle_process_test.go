package web

import (
	"bytes"
	"context"
	"encoding/gob"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime/debug"
	"strings"
	"testing"
	"time"

	"github.com/evanw/esbuild/pkg/api"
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

// bundlerHere is a bundler for files whose process is a goroutine of this test,
// behind two pipes: coverage does not see what runs in a process of its own.
// The channel tells how the goroutine ended.
func bundlerHere(t *testing.T, files map[string]string) (*bundler, chan error) {
	t.Helper()
	dir, open := folderOf(t, files)
	root, err := os.OpenRoot(dir)
	noErr(t, err)
	t.Cleanup(func() { _ = root.Close() })
	orders, toBundler := io.Pipe()
	steps, toUAM := io.Pipe()
	ended := make(chan error, 1)
	go func() {
		err := serveBuilds(orders, toUAM)
		_, _ = orders.Close(), toUAM.Close()
		ended <- err
	}()
	b := &bundler{ctx: t.Context(), root: root, snap: &snapshotter{ctx: t.Context()}, open: open}
	b.process = pipedProcess(steps, toBundler)
	t.Cleanup(b.close)
	return b, ended
}

// pipedProcess is what uam has of a process that reads from to and writes to from.
func pipedProcess(from io.ReadCloser, to io.WriteCloser) *bundleProcess {
	end := func() { _, _ = to.Close(), from.Close() }
	return &bundleProcess{cmd: new(exec.Cmd), end: end, to: gob.NewEncoder(to), from: gob.NewDecoder(from)}
}

// One process does all builds of a publish, and one that fails does not stop
// the next.
func TestTheBundlerServesEachBuild(t *testing.T) {
	t.Parallel()
	b, ended := bundlerHere(t, map[string]string{
		"computed.html": `<script type="module">import('./' + name)</script>`,
		"missing.html":  `<script type="module">import './gone.js'</script>`,
		"unknown.html":  `<script type="module">import { gone } from './util'</script>`,
		"index.html":    `<link rel="stylesheet" href="sheet.css"><script type="module" src="main.js"></script>`,
		"main.js":       "import { label } from './util'; document.title = label",
		"util.ts":       "export const label: string = 'from-ts'",
		"sheet.css":     "@font-face{src:url(f.woff2)} b{background:url(b.png)} p{background:url(https://example.com/p.png)}",
		"f.woff2":       "font",
	})
	for page, want := range map[string]string{
		"computed.html": "computed.html (module scripts): " + errComputedImport.Error(),
		"missing.html":  "missing.html (inline module 1): gone.js is not in the published folder",
		"unknown.html":  "esbuild could not bundle it",
	} {
		b.warnings = nil
		if b.page(page); len(b.warnings) != 1 || !strings.HasSuffix(b.warnings[0], want) {
			t.Errorf("%s: warnings %q, want %q", page, b.warnings, want)
		}
	}
	b.warnings = nil
	if b.page("index.html"); len(b.warnings) != 0 || len(b.bundled) != 1 {
		t.Fatalf("bundled %q, warnings %q", b.bundled, b.warnings)
	}
	for name, wants := range map[string][]string{
		"index.uam-bundle.js":    {"from-ts", "document.title = label"},
		"index.uam-bundle-1.css": {"url(data:font/woff2", "url(b.png)", "url(https://example.com/p.png)"},
	} {
		text, err := b.root.ReadFile(name)
		noErr(t, err)
		for _, want := range wants {
			if !strings.Contains(string(text), want) {
				t.Errorf("%s lacks %q: %s", name, want, text)
			}
		}
	}
	// The sheet of a shown page: its files stay references.
	flat := &bundleBuild{dir: ".", entry: "page.html", virtual: map[string]string{"page.html": "b { background: url(b.png) }"}, flat: true}
	if made, err := b.build(flat); err != nil || len(made) != 1 || !strings.Contains(string(made[0].Contents), "b{background:url("+fileMark+"b.png)}") {
		t.Errorf("flat sheet = %+v, %v", made, err)
	}
	if _, err := b.build(&bundleBuild{dir: ".", entry: "gone.css"}); err == nil || err.Error() != "gone.css is not in the published folder" {
		t.Errorf("an entry that is missing: %v", err)
	}
	b.written = maxBundleOutput - 10
	if made, err := b.build(flat); len(made) != 0 || err == nil || err.Error() != "its bundle would pass 32 MiB" {
		t.Errorf("above the room that is left: %+v, %v", made, err)
	}
	b.close()
	if err := <-ended; err != nil {
		t.Errorf("the end of the orders is no failure: %v", err)
	}
}

// What uam refuses to give, the process passes on as the reason.
func TestTheBundlerSaysWhyAFileIsRefused(t *testing.T) {
	t.Parallel()
	b, _ := bundlerHere(t, map[string]string{
		"font.css": "@font-face{src:url(large.woff2)}", "large.woff2": strings.Repeat("x", maxInlineFont+1),
		"shut.css": "b{color:red}", "fine.css": "b{color:red}",
	})
	open := b.open
	b.open = func(p string) (*ServedFile, error) {
		f, err := open(p)
		if err == nil && p == "shut.css" {
			_ = f.File.Close()
		}
		return f, err
	}
	refused := func(entry, want string) {
		t.Helper()
		if _, err := b.build(&bundleBuild{dir: ".", entry: entry}); err == nil || !strings.HasSuffix(err.Error(), want) {
			t.Errorf("%s: %v, want %q", entry, err, want)
		}
	}
	refused("font.css", "large.woff2 is larger than 2 MiB, too large to inline")
	refused("shut.css", "shut.css cannot be read")
	b.read = maxBundleInput
	refused("fine.css", "the page's files pass 16 MiB, too much to bundle")
	// The request ends after the order went out.
	b.ctx = &endsLater{Context: context.Background()}
	refused("fine.css", errBundleTime.Error())
	// computedImport reads each script first, so no build gets here today.
	if err := buildError(api.Message{ID: "empty-glob", Text: "a path of this computer"}); !errors.Is(err, errComputedImport) {
		t.Errorf("a glob that matches nothing: %v", err)
	}
}

// The process ends when it cannot read or write any more.
func TestTheBundlerEndsWithItsStreams(t *testing.T) {
	t.Parallel()
	var order bytes.Buffer
	noErr(t, gob.NewEncoder(&order).Encode(buildOrder{Entry: "a.js", Room: 1 << 10}))
	if err := serveBuilds(bytes.NewReader(order.Bytes()[:order.Len()-1]), io.Discard); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Errorf("half an order: %v", err)
	}
	// Nobody answers what esbuild asks: the build fails, and no order follows.
	var steps bytes.Buffer
	noErr(t, serveBuilds(bytes.NewReader(order.Bytes()), &steps))
	var asked, done buildStep
	from := gob.NewDecoder(&steps)
	noErr(t, from.Decode(&asked))
	noErr(t, from.Decode(&done))
	if asked.Path != "a.js" || asked.Done || !done.Done || done.Err == "" {
		t.Errorf("steps = %+v, %+v", asked, done)
	}
	gone, out := io.Pipe()
	noErr(t, gone.Close())
	if err := serveBuilds(bytes.NewReader(order.Bytes()), out); !errors.Is(err, io.ErrClosedPipe) {
		t.Errorf("nobody hears the steps: %v", err)
	}
}

// A process that ends at any time costs one build. The next has a new one.
func TestABuildOutlivesItsProcess(t *testing.T) {
	t.Parallel()
	b, _ := bundlerHere(t, nil)
	b.close()
	flat := &bundleBuild{dir: ".", entry: "page.html", virtual: map[string]string{"page.html": "b { color: red }"}, flat: true}
	for name, process := range map[string]func(orders *gob.Decoder, steps *gob.Encoder){
		"before the order": nil,
		"before a step":    func(orders *gob.Decoder, _ *gob.Encoder) { _ = orders.Decode(new(buildOrder)) },
		"before the answer": func(orders *gob.Decoder, steps *gob.Encoder) {
			_, _ = orders.Decode(new(buildOrder)), steps.Encode(buildStep{Path: "page.html"})
		},
	} {
		orders, toBundler := io.Pipe()
		steps, toUAM := io.Pipe()
		if process == nil {
			noErr(t, orders.Close())
		} else {
			go func() {
				process(gob.NewDecoder(orders), gob.NewEncoder(toUAM))
				_, _ = orders.Close(), toUAM.Close()
			}()
		}
		b.process = pipedProcess(steps, toBundler)
		if _, err := b.build(flat); !errors.Is(err, errBundleEnded) || b.process != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	if made, err := b.build(flat); err != nil || len(made) != 1 || string(made[0].Contents) != "b{color:red}\n" {
		t.Errorf("the next build = %+v, %v", made, err)
	}
}

// endsLater is a request that ends right after the first look at it.
type endsLater struct {
	context.Context
	looks int
}

func (c *endsLater) Done() <-chan struct{} {
	done := make(chan struct{})
	close(done)
	return done
}

func (c *endsLater) Err() error {
	if c.looks++; c.looks == 1 {
		return nil
	}
	return context.Canceled
}

// A process that does not start leaves the page as it is, and is not tried
// again for each sheet of it.
func TestABundlerThatDoesNotStart(t *testing.T) {
	t.Parallel()
	b := &bundler{ctx: &endsLater{Context: context.Background()}}
	const want = "UAM could not start the process that bundles it"
	if _, err := b.build(&bundleBuild{entry: "a.css"}); err == nil || err.Error() != want || b.process != nil {
		t.Fatalf("build = %v, process %v", err, b.process)
	}
	b.ctx = context.Background()
	if _, err := b.build(&bundleBuild{entry: "b.css"}); err == nil || err.Error() != want {
		t.Errorf("the next build = %v", err)
	}
	b.ctx = &endsLater{Context: context.Background(), looks: 1}
	if _, err := b.build(&bundleBuild{entry: "c.css"}); !errors.Is(err, errBundleTime) {
		t.Errorf("a build after the request = %v", err)
	}
}
