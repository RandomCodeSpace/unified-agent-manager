package web

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"image"
	"image/png"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

const testProjectSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle r="8" fill="red"/></svg>`

func writeProjectFile(t *testing.T, dir, name string, data []byte) {
	t.Helper()
	path := filepath.Join(dir, name)
	noErr(t, os.MkdirAll(filepath.Dir(path), 0o700))
	noErr(t, os.WriteFile(path, data, 0o600))
}

func TestProjectImageFiles(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if got := findProjectImage(t.Context(), "p", filepath.Join(dir, "missing")); got != nil {
		t.Fatal("image from missing folder")
	}
	outside := t.TempDir()
	writeProjectFile(t, outside, "icon.svg", []byte(testProjectSVG))
	noErr(t, os.Symlink(outside, filepath.Join(dir, ".uam")))
	noErr(t, os.Symlink(filepath.Join(outside, "icon.svg"), filepath.Join(dir, "icon.svg")))
	noErr(t, syscall.Mkfifo(filepath.Join(dir, "icon.png"), 0o600))
	writeProjectFile(t, dir, "favicon.svg", []byte("<html/>"))
	writeProjectFile(t, dir, "favicon.png", []byte("not an image"))
	writeProjectFile(t, dir, "logo.svg", append([]byte(testProjectSVG), bytes.Repeat([]byte(" "), maxProjectImageBytes)...))
	writeProjectFile(t, dir, "favicon.ico", []byte{0, 0, 1, 0})
	writeProjectFile(t, dir, "icon.webp", []byte("not webp"))
	if got := findProjectImage(t.Context(), "p", dir); got != nil {
		t.Fatalf("accepted unsafe or invalid icon %s", got.Path)
	}
	var buf bytes.Buffer
	noErr(t, png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 24, 24))))
	writeProjectFile(t, dir, "public/favicon.png", buf.Bytes())
	writeProjectFile(t, dir, "assets/logo.svg", []byte(testProjectSVG))
	if got := findProjectImage(t.Context(), "p", dir); got == nil || got.Path != "public/favicon.png" || got.mime != "image/png" {
		t.Fatalf("expected valid public favicon, got %v", got)
	}
	// As drawing programs write them.
	for name, svg := range map[string]string{
		"latin-1":  "<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?><svg xmlns=\"http://www.w3.org/2000/svg\"><title>\xe9t\xe9</title></svg>",
		"entities": `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "svg11.dtd" [ <!ENTITY ns_svg "http://www.w3.org/2000/svg"> ]><svg xmlns="&ns_svg;"/>`,
	} {
		if got := projectImageType(".svg", []byte(svg)); got != "image/svg+xml" {
			t.Errorf("%s SVG = %q", name, got)
		}
	}
	writeProjectFile(t, dir, "icon.webp", webpBytes)
	if got := findProjectImage(t.Context(), "p", dir); got == nil || got.mime != "image/webp" {
		t.Fatalf("expected WebP, got %v", got)
	}
	// One 24px PNG in an ICO directory.
	ico := []byte{0, 0, 1, 0, 1, 0, 24, 24, 0, 0, 1, 0, 32, 0}
	ico = binary.LittleEndian.AppendUint32(ico, uint32(buf.Len()))
	ico = binary.LittleEndian.AppendUint32(ico, 22)
	writeProjectFile(t, dir, "favicon.ico", append(ico, buf.Bytes()...))
	if got := findProjectImage(t.Context(), "p", dir); got == nil || got.mime != "image/x-icon" {
		t.Fatalf("expected ICO, got %v", got)
	}
}

// allocated is how many bytes this process asks for while run works. Nothing
// else may run at the time, so its tests are not parallel.
func allocated(run func()) uint64 {
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	run()
	runtime.ReadMemStats(&after)
	return after.TotalAlloc - before.TotalAlloc
}

// pngWith is a picture with one more chunk, after its header.
func pngWith(t *testing.T, kind string, data []byte) []byte {
	t.Helper()
	var file bytes.Buffer
	noErr(t, png.Encode(&file, image.NewRGBA(image.Rect(0, 0, 8, 8))))
	const header = 8 + 25 // the signature and IHDR
	chunk := binary.BigEndian.AppendUint32(nil, uint32(len(data)))
	chunk = append(append(chunk, kind...), data...)
	chunk = binary.BigEndian.AppendUint32(chunk, crc32.ChecksumIEEE(chunk[4:]))
	return append(append(bytes.Clone(file.Bytes()[:header]), chunk...), file.Bytes()[header:]...)
}

// What an icon needs follows from its size alone, whatever it has in it.
func TestProjectIconsAreReadWithALimit(t *testing.T) {
	const root = `<svg xmlns="http://www.w3.org/2000/svg">`
	fill := strings.Repeat("x", 16<<10)
	for name, c := range map[string]struct {
		file string
		data []byte
		mime string
	}{
		"plain":    {"icon.svg", []byte(root + "<title>" + fill + "</title></svg>"), "image/svg+xml"},
		"elements": {"icon.svg", []byte(root + strings.Repeat("<g>", 5000) + strings.Repeat("</g>", 5000) + "</svg>"), "image/svg+xml"},
		"names": {"icon.svg", []byte(`<!DOCTYPE svg [<!ENTITY a "` + fill + `">]>` + root + "<title>" + strings.Repeat("&a;", 5000) + "</title></svg>"),
			"image/svg+xml"},
		"namespaces": {"icon.svg", []byte(`<!DOCTYPE svg [<!ENTITY ns "http://www.w3.org/2000/svg">]><svg xmlns="&ns;"><title>` + strings.Repeat("&ns;", 5000) + "</title></svg>"),
			"image/svg+xml"},
		"encodings": {"icon.svg", []byte(strings.Repeat(`<?xml version="1.0" encoding="ISO-8859-1"?>`, 16) + root + "<title>" + strings.Repeat("\xe9", 100) + "</title></svg>"), ""},
		"png":       {"icon.png", pngWith(t, "zTXt", []byte(fill)), "image/png"},
		"ico":       {"favicon.ico", append([]byte{0, 0, 1, 0, 0xff, 0x03}, make([]byte, 16<<10)...), "image/x-icon"},
		"webp":      {"icon.webp", append(bytes.Clone(webpBytes), fill...), "image/webp"},
	} {
		dir := t.TempDir()
		writeProjectFile(t, dir, c.file, c.data)
		mime := ""
		used := allocated(func() {
			if found := findProjectImage(t.Context(), "p", dir); found != nil {
				mime = found.mime
			}
		})
		if mime != c.mime {
			t.Errorf("%s: found %q, want %q", name, mime, c.mime)
		}
		if used > 4<<20 {
			t.Errorf("%s: a file of %d KiB needed %d MiB", name, len(c.data)>>10, used>>20)
		}
	}
}

// An icon in a folder that only the Project knows is found through git: the
// nearest one, then the best name, and none of tests or of other code.
func TestProjectImageInTheTrackedFiles(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	has := func(want string) {
		t.Helper()
		got := ""
		if image := findProjectImage(t.Context(), "p", dir); image != nil {
			got = image.Path
		}
		if got != want {
			t.Fatalf("icon = %q, want %q", got, want)
		}
	}
	add := func(names ...string) {
		t.Helper()
		for _, name := range names {
			writeProjectFile(t, dir, name, []byte(testProjectSVG))
			gitIn(t, dir, "add", "-f", name)
		}
	}
	add("node_modules/lib/logo.svg", "internal/testdata/icon.svg", "vendor/x/favicon.svg")
	writeProjectFile(t, dir, "page/icon.svg", []byte(testProjectSVG)) // not tracked
	has("")
	add("internal/ui/static/favicon.svg")
	has("internal/ui/static/favicon.svg")
	// In a conflict git names the file three times.
	blob := gitOutput(t, dir, "hash-object", "-w", "internal/ui/static/favicon.svg")
	conflict := exec.Command("git", "-C", dir, "update-index", "--index-info")
	stages := "0 " + strings.Repeat("0", len(blob)) + "\tinternal/ui/static/favicon.svg\n"
	for stage := 1; stage <= 3; stage++ {
		stages += fmt.Sprintf("100644 %s %d\tinternal/ui/static/favicon.svg\n", blob, stage)
	}
	conflict.Stdin = strings.NewReader(stages)
	noErr(t, conflict.Run())
	if got := trackedProjectImages(t.Context(), dir); !slices.Equal(got, []string{"internal/ui/static/favicon.svg"}) {
		t.Fatalf("files in a conflict = %q", got)
	}
	add("docs/images/logo.svg", "docs/static/favicon.svg")
	has("docs/static/favicon.svg")
	// One that is no image does not hide the next one.
	writeProjectFile(t, dir, "docs/static/favicon.svg", []byte("<html/>"))
	has("docs/images/logo.svg")
	add("public/favicon.svg")
	has("public/favicon.svg")
	if images := projectImages(t.Context(), map[string]store.WebProject{"p": {Dir: dir}, "none": {Scratch: true}, "gone": {Dir: dir + "/gone"}}); images["p"] == nil || images["none"] != nil || images["gone"] != nil {
		t.Fatalf("images = %v", images)
	}
	late, cancel := context.WithCancel(t.Context())
	cancel()
	if images := projectImages(late, map[string]store.WebProject{"p": {Dir: dir}}); images["p"] != nil {
		t.Fatal("looked for an icon after the time was over")
	}
}

func TestProjectImageOverridesSuggestions(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	m, _ := assistManager(t, openTestStore(t), prov)
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	defer srv.Close()
	ts := &testServer{srv: srv, m: m}
	auth := withCookie(ts)
	dir := t.TempDir()
	writeProjectFile(t, dir, ".uam/icon.svg", []byte(testProjectSVG))
	writeProjectFile(t, dir, "favicon.svg", []byte(strings.Replace(testProjectSVG, "red", "blue", 1)))
	body, err := json.Marshal(map[string]string{"dir": dir})
	noErr(t, err)
	w := ts.want(t, 201, http.MethodPost, "/api/projects", string(body), auth)
	var created struct {
		ID    string
		Badge struct{ Image *projectImage }
	}
	noErr(t, json.Unmarshal(w.Body.Bytes(), &created))
	img := created.Badge.Image
	if img == nil || img.Path != ".uam/icon.svg" || strings.Contains(w.Body.String(), "<svg") {
		t.Fatalf("creation badge = %s", w.Body)
	}
	path := "/api/projects/" + created.ID
	if !strings.HasPrefix(img.URL, path+"/icon?v=") {
		t.Fatalf("icon URL = %s", img.URL)
	}
	ts.want(t, 401, http.MethodGet, img.URL, "")
	ts.want(t, 404, http.MethodGet, "/api/projects/missing/icon", "", auth)
	w = ts.want(t, 200, http.MethodGet, img.URL+"&path=other", "", auth)
	if w.Body.String() != testProjectSVG || w.Header().Get(headerContentType) != "image/svg+xml" ||
		w.Header().Get(headerContentTypeOptions) != "nosniff" || w.Header().Get(headerContentDisposition) != "attachment" ||
		!strings.HasPrefix(w.Header().Get(headerContentSecurity), "sandbox; default-src 'none'") {
		t.Fatalf("image response = %v %s", w.Header(), w.Body)
	}
	for _, request := range []string{`{"assign":true}`, `{"exclude":"rocket"}`} {
		w = ts.want(t, 200, http.MethodPost, path+"/icon", request, auth)
		if !strings.Contains(w.Body.String(), img.URL) {
			t.Fatalf("did not use local image: %s", w.Body)
		}
	}
	if len(prov.DecisionRequests()) != 0 {
		t.Fatal("sent the project name to a model despite a local image")
	}
	ts.want(t, 200, http.MethodPatch, path, `{"badge":{"icon":"book","color":"teal","pinned":true}}`, auth)
	w = ts.want(t, 200, http.MethodPatch, path, `{"badge":{"icon":"","color":"blue","pinned":false}}`, auth)
	if strings.Contains(w.Body.String(), `"pinned":true`) || !strings.Contains(w.Body.String(), img.URL) {
		t.Fatalf("restoring the project icon = %s", w.Body)
	}
}

func TestProjectImageRefreshesWithTitle(t *testing.T) {
	t.Parallel()
	m, prov, st, id := titleManager(t)
	project := func() Project {
		m.mu.Lock()
		defer m.mu.Unlock()
		return *m.projects[id]
	}
	p := project()
	// Simulate the earlier automatic emoji choice. File discovery must never overwrite it.
	_, err := m.patchProject(id, projectPatch{initial: &p, Badge: &badgePatch{Icon: "🚀", Color: "teal"}})
	noErr(t, err)
	writeProjectFile(t, p.Dir, "logo.svg", []byte(testProjectSVG))
	sum, conv := retitleThread(t, m, prov, id)
	first := project()
	if first.image == nil || first.image.Path != "logo.svg" || first.Badge.Pinned || first.Badge.Icon != "🚀" {
		t.Fatalf("after first title: %+v", first)
	}
	replyTurn(conv, 1)
	decideWith(prov, agentapi.DecisionAnswer{Choice: "keep"}, nil)
	regenerate := func() {
		t.Helper()
		_, err := m.RegenerateTitle(sum.ID)
		noErr(t, err)
		if !settledTitle(t, m, sum.ID).TitleKept {
			t.Fatal("check should keep the title")
		}
	}
	noErr(t, os.Remove(filepath.Join(p.Dir, "logo.svg")))
	regenerate()
	if got := project(); got.image != nil || got.Badge != first.Badge {
		t.Fatalf("lost the fallback after file removal: %+v", got)
	}
	writeProjectFile(t, p.Dir, "public/favicon.svg", []byte(testProjectSVG))
	// A listing does not scan icons.
	if userProjects(m.Projects())[0].image != nil {
		t.Fatal("listing projects scanned for icons")
	}
	regenerate()
	found := project().image
	if found == nil || found.Path != "public/favicon.svg" {
		t.Fatal("missed icon added mid-project")
	}
	regenerate()
	if project().image != found {
		t.Fatal("unchanged icon replaced")
	}
	writeProjectFile(t, p.Dir, "public/favicon.svg", []byte(strings.Replace(testProjectSVG, "red", "tan", 1)))
	regenerate()
	updated := project().image
	if updated == nil || updated.URL == found.URL {
		t.Fatal("same-size replacement kept the old URL")
	}
	for _, r := range prov.DecisionRequests() {
		if r.Purpose != purposeTitleCheck {
			t.Fatalf("unexpected decision %q", r.Purpose)
		}
	}
	_, err = m.patchProject(id, projectPatch{Badge: &badgePatch{Icon: "book", Color: "red"}})
	noErr(t, err)
	noErr(t, m.Shutdown(context.Background()))
	loaded := userProjects(startManager(t, st).Projects())[0]
	if loaded.image == nil || loaded.image.URL != updated.URL || !loaded.Badge.Pinned || loaded.Badge.Icon != "book" {
		t.Fatalf("after restart: %+v", loaded)
	}
}

func TestProjectImageDuringAutomaticTitleCheck(t *testing.T) {
	t.Parallel()
	m, prov, _, id := titleManager(t)
	setRetitle(t, m, true)
	sum, conv := retitleThread(t, m, prov, id)
	decideWith(prov, agentapi.DecisionAnswer{Choice: "keep"}, nil)
	before := userProjects(m.Projects())[0]
	writeProjectFile(t, before.Dir, "icon.svg", []byte(testProjectSVG))
	replyTurn(conv, 1)
	replyTurn(conv, 2)
	if userProjects(m.Projects())[0].image != nil {
		t.Fatal("ordinary turn ends should not check for an icon")
	}
	replyTurn(conv, 3)
	settledTitle(t, m, sum.ID)
	// A settings write that read the Project before the check must retain the new image.
	m.mu.Lock()
	current := m.projects[id]
	before.Badge.Icon, before.Badge.Pinned = "book", true
	m.setProjectLocked(current, before)
	got := *current
	m.mu.Unlock()
	if got.image == nil || got.image.Path != "icon.svg" || !got.Badge.Pinned || got.Badge.Icon != "book" {
		t.Fatalf("concurrent badge edit = %+v", got)
	}
}
