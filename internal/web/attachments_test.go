package web

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
)

func encoded(t *testing.T, enc func(*bytes.Buffer, image.Image) error) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: 255, A: 255})
	var b bytes.Buffer
	noErr(t, enc(&b, img))
	return b.Bytes()
}

func pngBytes(t *testing.T) []byte {
	return encoded(t, func(b *bytes.Buffer, img image.Image) error { return png.Encode(b, img) })
}

var (
	webpBytes = []byte("RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00\x30\x01\x00\x9d\x01\x2a\x01\x00\x01\x00\x02\x00\x34\x25\xa4\x00\x03\x70\x00\xfe\xfb\x94\x00\x00")
	pdfBytes  = []byte("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n")
)

func sha(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

var mediaModels = []agentapi.Model{
	{ID: "auto", Name: "Auto"},
	{ID: "vision", Name: "Vision", Media: &agentapi.Media{Images: true, Types: []string{"image/png", "image/jpeg"}}},
	{ID: "docs", Name: "Docs", Media: &agentapi.Media{Images: true, PDF: true}},
	{ID: "blind", Name: "Blind", Media: &agentapi.Media{}},
}

// storedRecords counts the records of the Thread id's uploads.
func storedRecords(t *testing.T, m *Manager, id string) int {
	t.Helper()
	n := 0
	noErr(t, m.store.Records().Walk(uploadsDir+"/"+id, func(string, []byte) error { n++; return nil }))
	return n
}

func uploadTask(t *testing.T, model string) (*Manager, *agenttest.Provider, SessionSummary, *agenttest.Conversation, *storeDir) {
	t.Helper()
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels(mediaModels, nil)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, t.TempDir()), Model: model})
	noErr(t, err)
	return m, prov, sum, prov.Last(), &storeDir{filepath.Dir(st.Path())}
}

type storeDir struct{ dir string }

func (d *storeDir) task(id string) string { return filepath.Join(d.dir, uploadsDir, id) }

func mustUpload(t *testing.T, m *Manager, id, name string, data []byte) agentapi.Attachment {
	t.Helper()
	att, err := m.Upload(id, name, data)
	if err != nil {
		t.Fatalf("Upload(%s): %v", name, err)
	}
	return att
}

func TestUploadSniffsTheBytesAndAppliesLimits(t *testing.T) {
	t.Parallel()
	m, _, sum, _, dirs := uploadTask(t, "docs")
	jpg := encoded(t, func(b *bytes.Buffer, img image.Image) error { return jpeg.Encode(b, img, nil) })
	gifData := encoded(t, func(b *bytes.Buffer, img image.Image) error { return gif.Encode(b, img, nil) })
	for _, tc := range []struct {
		name string
		data []byte
		mime string
	}{
		{"shot.png", pngBytes(t), "image/png"},
		{"photo.txt", jpg, "image/jpeg"},
		{"anim.gif", gifData, "image/gif"},
		{"pic.webp", webpBytes, "image/webp"},
		{"spec.pdf", pdfBytes, "application/pdf"},
		{"../../notes.md", []byte("# notes\nsecond line\n"), "text/plain"},
		{"page.html", []byte("<!doctype html><html><script>alert(1)</script></html>"), "text/plain"},
		{"big.txt", bytes.Repeat([]byte("a"), maxTextBytes), "text/plain"},
		{"bm.txt", []byte("BM notes: bitmap looks start like this"), "text/plain"},
		{"tags.txt", []byte("ID3 tags are read first"), "text/plain"},
		{"print.txt", []byte("%!PS-Adobe-3.0 is a PostScript header"), "text/plain"},
		{"term.log", []byte("\x1b[31mred\x1b[0m\n"), "text/plain"},
		// Anything else is a file the agent reads by path, whatever its name says.
		{"logo.png", []byte(`<?xml version="1.0"?><!-- x --><svg xmlns="http://www.w3.org/2000/svg"></svg>`), mimeFile},
		{"logo.svg", []byte("\xef\xbb\xbf <SVG></SVG>"), mimeFile},
		{"archive.png", []byte("PK\x03\x04\x14\x00\x00\x00\x08\x00fake zip"), mimeFile},
		{"photo.heic", []byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic"), mimeFile},
		{"song.txt", []byte("ID3\x03\x00\x00\x00\x00\x00\x00mp3"), mimeFile},
		{"prog.png", []byte("MZ\x90\x00\x03\x00\x00\x00"), mimeFile},
		{"nul.txt", []byte("text\x00with a NUL"), mimeFile},
		{"utf16.txt", []byte("\xff\xfeh\x00i\x00"), mimeFile},
		{"latin1.txt", []byte("caf\xe9"), mimeFile},
	} {
		att, err := m.Upload(sum.ID, tc.name, tc.data)
		if err != nil || att.MIME != tc.mime || att.Size != int64(len(tc.data)) || !validRequestID(att.ID) {
			t.Fatalf("%s = %+v, %v; want %s", tc.name, att, err, tc.mime)
		}
		if tc.name == "../../notes.md" && att.Name != "notes.md" {
			t.Fatalf("name = %q, want the base name", att.Name)
		}
	}
	for _, tc := range []struct {
		name   string
		data   []byte
		status int
	}{
		{"empty.txt", nil, http.StatusBadRequest},
		{"huge.png", append(pngBytes(t), make([]byte, maxImageBytes)...), http.StatusRequestEntityTooLarge},
		{"huge.pdf", append(append([]byte{}, pdfBytes...), make([]byte, maxPDFBytes)...), http.StatusRequestEntityTooLarge},
		{"huge.txt", bytes.Repeat([]byte("a"), maxTextBytes+1), http.StatusRequestEntityTooLarge},
	} {
		if _, err := m.Upload(sum.ID, tc.name, tc.data); statusOf(err) != tc.status {
			t.Fatalf("%s = %v, want %d", tc.name, err, tc.status)
		}
	}

	root := filepath.Join(dirs.dir, uploadsDir)
	for dir, mode := range map[string]os.FileMode{root: 0o700, dirs.task(sum.ID): 0o700} {
		if info, err := os.Stat(dir); err != nil || info.Mode().Perm() != mode {
			t.Fatalf("%s mode = %v, %v", dir, info.Mode(), err)
		}
	}
	files, _ := os.ReadDir(dirs.task(sum.ID))
	if n := storedRecords(t, m, sum.ID); len(files) != 21 || n != 21 {
		t.Fatalf("stored %d files and %d records, want 21 uploads", len(files), n)
	}
	for _, f := range files {
		if info, _ := f.Info(); info.Mode().Perm() != 0o600 {
			t.Fatalf("%s mode = %v", f.Name(), info.Mode())
		}
	}
	if strings.HasPrefix(dirs.task(sum.ID), sum.Workdir) {
		t.Fatal("uploads must live outside the project directory")
	}
}

func TestUploadsFollowTheModelGate(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, _ := uploadTask(t, "blind")
	png1 := pngBytes(t)
	if _, err := m.Upload(sum.ID, "a.png", png1); statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "model blind does not accept images") {
		t.Fatalf("image on a blind model = %v", err)
	}
	if _, err := m.Upload(sum.ID, "a.pdf", pdfBytes); statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "PDF") {
		t.Fatalf("PDF on a blind model = %v", err)
	}
	text := mustUpload(t, m, sum.ID, "a.txt", []byte("hello"))

	model := "vision"
	if _, err := m.SetModel(sum.ID, &model, nil, nil); err != nil {
		t.Fatal(err)
	}
	gifData := encoded(t, func(b *bytes.Buffer, img image.Image) error { return gif.Encode(b, img, nil) })
	if _, err := m.Upload(sum.ID, "a.gif", gifData); statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "image/gif") {
		t.Fatalf("unlisted image type = %v", err)
	}
	if _, err := m.Upload(sum.ID, "a.pdf", pdfBytes); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("PDF without application/pdf = %v", err)
	}
	a := mustUpload(t, m, sum.ID, "a.png", png1)
	b := mustUpload(t, m, sum.ID, "b.png", append(append([]byte{}, png1...), 0))
	send := func(ids ...string) error {
		_, err := m.Submit(sum.ID, PromptRequest{Text: "look", RequestID: mustUUID(t), Attachments: ids})
		return err
	}
	if err := send(a.ID, b.ID); err != nil {
		t.Fatalf("two images on a model that takes images = %v", err)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")

	// The gate applies when the prompt is sent, not only at upload.
	blind := "blind"
	if _, err := m.SetModel(sum.ID, &blind, nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := send(a.ID); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("image after switching to a blind model = %v", err)
	}
	auto := "auto"
	if _, err := m.SetModel(sum.ID, &auto, nil, nil); err != nil {
		t.Fatal(err)
	}
	mustUpload(t, m, sum.ID, "c.pdf", pdfBytes)
	if err := send(a.ID, b.ID, text.ID); err != nil {
		t.Fatalf("auto reports no gate and accepts images: %v", err)
	}

	// The browser gets the gate with the model list.
	raw, _ := json.Marshal(m.Providers()[0].Models)
	if !strings.Contains(string(raw), `"media":{"images":true,"pdf":false,"types":["image/png","image/jpeg"]}`) ||
		!strings.Contains(string(raw), `"media":{"images":false,"pdf":false}`) || strings.Count(string(raw), `"media"`) != 3 {
		t.Fatalf("model list = %s", raw)
	}
}

func TestPromptCannotUseAnotherThreadsUploadInTheSameProject(t *testing.T) {
	t.Parallel()
	m, prov, owner, conv, _ := uploadTask(t, "docs")
	upload := mustUpload(t, m, owner.ID, "note.txt", []byte("private note"))
	other, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: owner.ProjectID, Model: "docs"})
	noErr(t, err)
	req := PromptRequest{Text: "read this", RequestID: mustUUID(t), Attachments: []string{upload.ID}}
	if _, err := m.Submit(other.ID, req); statusOf(err) != http.StatusBadRequest || len(prov.Last().Prompts()) != 0 {
		t.Fatalf("other thread submitted an upload: err %v, prompts %d", err, len(prov.Last().Prompts()))
	}

	req.RequestID = mustUUID(t)
	_, err = m.Submit(owner.ID, req)
	noErr(t, err)
	if prompts := conv.Prompts(); len(prompts) != 1 || len(prompts[0].Attachments) != 1 || string(prompts[0].Attachments[0].Data) != "private note" {
		t.Fatal("original thread lost its upload after the refused submission")
	}
}

func TestPromptAttachmentsSendOnceAndStay(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, dirs := uploadTask(t, "docs")
	img, doc := pngBytes(t), []byte("codeword: PLUM")
	a := mustUpload(t, m, sum.ID, "shot.png", img)
	b := mustUpload(t, m, sum.ID, "note.txt", doc)
	for _, ids := range [][]string{{"nope"}, {a.ID, a.ID, b.ID, "0f3e6a0e-4a7b-4c7e-9d1a-0c2b3a4d5e6f"}} {
		if _, err := m.Submit(sum.ID, PromptRequest{Text: "x", RequestID: mustUUID(t), Attachments: ids}); statusOf(err) != http.StatusBadRequest {
			t.Fatalf("attachments %v = %v", ids, err)
		}
	}
	var six []string
	for i := range 6 {
		six = append(six, mustUpload(t, m, sum.ID, "n.txt", []byte{'a' + byte(i)}).ID)
	}
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "x", RequestID: mustUUID(t), Attachments: six}); statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "at most 5") {
		t.Fatalf("six attachments = %v", err)
	}

	rid := mustUUID(t)
	sub, err := m.Submit(sum.ID, PromptRequest{Text: "what is this?", RequestID: rid, Attachments: []string{a.ID, b.ID}})
	if err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("send = %+v, %v", sub, err)
	}
	want := []agentapi.Blob{{Name: "shot.png", MIME: "image/png", Data: img}, {Name: "note.txt", MIME: "text/plain", Data: doc}}
	if p := conv.Prompts(); len(p) != 1 || len(p[0].Attachments) != 2 || p[0].Attachments[0].Name != want[0].Name ||
		!bytes.Equal(p[0].Attachments[0].Data, img) || p[0].Attachments[1].MIME != "text/plain" || !bytes.Equal(p[0].Attachments[1].Data, doc) {
		t.Fatalf("sent %+v", conv.Prompts())
	}
	// A retried request ID returns the recorded outcome; nothing is sent or
	// uploaded again.
	if again, err := m.Submit(sum.ID, PromptRequest{Text: "what is this?", RequestID: rid, Attachments: []string{a.ID, b.ID}}); err != nil || again != sub || len(conv.Prompts()) != 1 {
		t.Fatalf("retry = %+v, %v, sends %d", again, err, len(conv.Prompts()))
	}
	files, _ := os.ReadDir(dirs.task(sum.ID))
	if n := storedRecords(t, m, sum.ID); len(files) != 8 || n != 8 {
		t.Fatalf("stored %d files and %d records after a retry, want 8 uploads", len(files), n)
	}
	var record upload
	data := []byte(savedRecord(t, m, filepath.Join(dirs.task(sum.ID), a.ID+".json")))
	if json.Unmarshal(data, &record) != nil || record.UsedAt.IsZero() || record.SHA256 != sha(img) {
		t.Fatalf("record after send = %s", data)
	}

	// A steer and a queued prompt keep their attachments.
	conv.EmitTurn(agentapi.TurnWorking, "")
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "steer", RequestID: mustUUID(t), Mode: ModeSteer, Attachments: []string{b.ID}}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("steer with an attachment = %+v, %v", sub, err)
	}
	if p := conv.SteerPrompts(); len(p) != 1 || p[0].Text != "steer" || len(p[0].Attachments) != 1 || !bytes.Equal(p[0].Attachments[0].Data, doc) {
		t.Fatalf("steered %+v", p)
	}
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "later", RequestID: mustUUID(t), Mode: ModeQueue, Attachments: []string{b.ID}}); err != nil {
		t.Fatal(err)
	}
	if q := detail(t, m, sum.ID).Queue; len(q) != 1 || len(q[0].Attachments) != 1 || q[0].Attachments[0] != b {
		t.Fatalf("queue = %+v, want %+v", q, b)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "queued prompt sent", func() bool { return len(conv.Prompts()) == 2 })
	if p := conv.Prompts()[1]; len(p.Attachments) != 1 || !bytes.Equal(p.Attachments[0].Data, doc) {
		t.Fatalf("drained %+v", p)
	}

	conv.EmitTurn(agentapi.TurnCompleted, "")
	m.prov().SetCommands([]agentapi.Command{{Name: "review"}}, nil)
	if _, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "review", Attachments: []string{a.ID}}); err != nil {
		t.Fatal(err)
	}
	if runs := conv.CommandRuns(); len(runs) != 1 || len(runs[0].Args.Attachments) != 1 || !bytes.Equal(runs[0].Args.Attachments[0].Data, img) {
		t.Fatalf("command runs = %+v", runs)
	}
}

// A message of only uploads or file references is sent, steered and queued
// with no text, never with the blanks typed; a message with nothing is
// refused before it reaches the provider.
func TestAttachmentOnlyMessages(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, _ := uploadTask(t, "docs")
	doc := []byte("codeword: PLUM")
	a := mustUpload(t, m, sum.ID, "note.txt", doc)
	noErr(t, os.WriteFile(filepath.Join(sum.Workdir, "main.go"), []byte("package main\n"), 0o600))
	for _, req := range []PromptRequest{{}, {Text: " \n\t"}, {Text: " ", Files: []string{}, Attachments: []string{}}, {Mode: ModeQueue}, {Mode: ModeSteer}} {
		req.RequestID = mustUUID(t)
		if _, err := m.Submit(sum.ID, req); statusOf(err) != http.StatusBadRequest || err.Error() != "prompt text, a file or an attachment is required" {
			t.Fatalf("empty %+v = %v", req, err)
		}
	}
	if n := len(conv.Prompts()); n != 0 {
		t.Fatalf("empty messages sent %d prompts", n)
	}

	rid := mustUUID(t)
	sub, err := m.Submit(sum.ID, PromptRequest{Text: " \n", RequestID: rid, Attachments: []string{a.ID}})
	if err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("attachment-only send = %+v, %v", sub, err)
	}
	if again, err := m.Submit(sum.ID, PromptRequest{Text: " \n", RequestID: rid, Attachments: []string{a.ID}}); err != nil || again != sub {
		t.Fatalf("retry = %+v, %v", again, err)
	}
	if p := conv.Prompts(); len(p) != 1 || p[0].Text != "" || len(p[0].Attachments) != 1 || !bytes.Equal(p[0].Attachments[0].Data, doc) {
		t.Fatalf("sent %+v", p)
	}

	conv.EmitTurn(agentapi.TurnWorking, "")
	if sub, err := m.Submit(sum.ID, PromptRequest{RequestID: mustUUID(t), Mode: ModeSteer, Files: []string{"main.go"}}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("file-only steer = %+v, %v", sub, err)
	}
	if p := conv.SteerPrompts(); len(p) != 1 || p[0].Text != "" || len(p[0].Files) != 1 || p[0].Files[0].Rel != "main.go" {
		t.Fatalf("steered %+v", p)
	}
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "\t", RequestID: mustUUID(t), Mode: ModeQueue, Attachments: []string{a.ID}}); err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("attachment-only queue = %+v, %v", sub, err)
	}
	if q := detail(t, m, sum.ID).Queue; len(q) != 1 || q[0].Text != "" || len(q[0].Attachments) != 1 {
		t.Fatalf("queue = %+v", q)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "queued prompt sent", func() bool { return len(conv.Prompts()) == 2 })
	if p := conv.Prompts()[1]; p.Text != "" || len(p.Attachments) != 1 || !bytes.Equal(p.Attachments[0].Data, doc) {
		t.Fatalf("drained %+v", p)
	}
}

// A PDF also goes as a named copy on disk: Copilot reads a document it can
// pass natively by its name, and otherwise gives the agent the path.
func TestPromptPDFCarriesANamedCopy(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, dirs := uploadTask(t, "docs")
	for i, name := range []string{"Forms.pdf", "scan"} {
		a := mustUpload(t, m, sum.ID, name, pdfBytes)
		if _, err := m.Submit(sum.ID, PromptRequest{Text: "read it", RequestID: mustUUID(t), Attachments: []string{a.ID}}); err != nil {
			t.Fatal(err)
		}
		waitUntil(t, "prompt sent", func() bool { return len(conv.Prompts()) == i+1 })
		p := conv.Prompts()[i]
		want := filepath.Join(dirs.task(sum.ID), a.ID+".d", strings.TrimSuffix(name, ".pdf")+".pdf")
		if len(p.Attachments) != 1 || p.Attachments[0].Path != want || !bytes.Equal(p.Attachments[0].Data, pdfBytes) {
			t.Fatalf("%s sent %+v, want path %s", name, p.Attachments, want)
		}
		if data, err := os.ReadFile(want); err != nil || !bytes.Equal(data, pdfBytes) {
			t.Fatalf("named copy = %q, %v", data, err)
		}
		conv.EmitTurn(agentapi.TurnCompleted, "")
	}
	img := mustUpload(t, m, sum.ID, "shot.png", pngBytes(t))
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "and this", RequestID: mustUUID(t), Attachments: []string{img.ID}}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "image sent", func() bool { return len(conv.Prompts()) == 3 })
	if p := conv.Prompts()[2]; len(p.Attachments) != 1 || p.Attachments[0].Path != "" {
		t.Fatalf("an image has a path: %+v", p.Attachments)
	}
}

// A file that is not an image, a PDF or text goes as a named copy the agent
// reads by path, whatever the model's gate, and downloads as bytes.
func TestPromptOtherFileCarriesANamedCopy(t *testing.T) {
	t.Parallel()
	// "vision" lists png and jpeg only: a file passes a gate that names types.
	m, _, sum, conv, dirs := uploadTask(t, "vision")
	zip := []byte("PK\x03\x04\x14\x00\x00\x00\x08\x00fake zip")
	a := mustUpload(t, m, sum.ID, "bundle.zip", zip)
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "unpack it", RequestID: mustUUID(t), Attachments: []string{a.ID}}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "prompt sent", func() bool { return len(conv.Prompts()) == 1 })
	want := filepath.Join(dirs.task(sum.ID), a.ID+".d", "bundle.zip")
	if p := conv.Prompts()[0]; len(p.Attachments) != 1 || p.Attachments[0].MIME != mimeFile || p.Attachments[0].Path != want {
		t.Fatalf("sent %+v, want path %q", p.Attachments, want)
	}
	if data, err := os.ReadFile(want); err != nil || !bytes.Equal(data, zip) {
		t.Fatalf("named copy = %d bytes, %v", len(data), err)
	}
	// The provider reports the named copy as text by its name; the stored type wins.
	it := agentapi.Item{Attachments: []agentapi.Attachment{{Name: "bundle.zip", MIME: mimeText, SHA256: sha(zip)}}}
	m.mu.Lock()
	m.sessions[sum.ID].linkUploadsLocked(&it)
	m.mu.Unlock()
	if got := it.Attachments[0]; got.ID != a.ID || got.MIME != mimeFile {
		t.Fatalf("linked %+v, want the stored file", got)
	}
}

// Text over 8 KiB goes as a named copy the agent reads by path, never named
// as a PDF; smaller text stays inline. Both are counted, as is long prompt
// text sent inline.
func TestPromptLargeTextCarriesANamedCopy(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, dirs := uploadTask(t, "docs")
	small := []byte("one line\n")
	large := bytes.Repeat([]byte("a log line\n"), largeTextBytes/10)
	cases := []struct {
		name, copyName string
		data           []byte
	}{{"build.log", "build.log", large}, {"notes.pdf", "notes.pdf.txt", large}, {"note.txt", "", small}}
	for i, c := range cases {
		a := mustUpload(t, m, sum.ID, c.name, c.data)
		if _, err := m.Submit(sum.ID, PromptRequest{Text: "read it", RequestID: mustUUID(t), Attachments: []string{a.ID}}); err != nil {
			t.Fatal(err)
		}
		waitUntil(t, "prompt sent", func() bool { return len(conv.Prompts()) == i+1 })
		p := conv.Prompts()[i]
		want := ""
		if c.copyName != "" {
			want = filepath.Join(dirs.task(sum.ID), a.ID+".d", c.copyName)
		}
		if len(p.Attachments) != 1 || p.Attachments[0].MIME != mimeText || p.Attachments[0].Path != want || !bytes.Equal(p.Attachments[0].Data, c.data) {
			t.Fatalf("%s sent %+v, want path %q", c.name, p.Attachments, want)
		}
		if want != "" {
			if data, err := os.ReadFile(want); err != nil || !bytes.Equal(data, c.data) {
				t.Fatalf("named copy = %d bytes, %v", len(data), err)
			}
		}
		conv.EmitTurn(agentapi.TurnCompleted, "")
	}
	if _, err := m.Submit(sum.ID, PromptRequest{Text: string(large), RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	if files, text := countOf(m, "large_text_files"), countOf(m, "large_prompt_text"); files != 2 || text != 1 {
		t.Fatalf("counts: large_text_files %d, large_prompt_text %d", files, text)
	}
}

// prov returns the only provider of a test manager.
func (m *Manager) prov() *agenttest.Provider {
	return m.providers[m.order[0]].(*agenttest.Provider)
}

func TestTranscriptAttachmentsLinkToTheStoredCopy(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels(mediaModels, nil)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, t.TempDir()), Model: "docs"})
	noErr(t, err)
	img := pngBytes(t)
	a := mustUpload(t, m, sum.ID, "shot.png", img)
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "see", RequestID: mustUUID(t), Attachments: []string{a.ID}}); err != nil {
		t.Fatal(err)
	}
	user := agentapi.Item{ID: "u1", Kind: agentapi.ItemUser, Text: "see", Attachments: []agentapi.Attachment{
		{Name: "shot.png", MIME: "image/png", SHA256: sha(img)},
		{Name: "gone.pdf", MIME: "application/pdf", SHA256: sha([]byte("other"))},
	}}
	prov.Last().EmitItem(user)
	items := detail(t, m, sum.ID).Items
	wantLinked := []agentapi.Attachment{{ID: a.ID, Name: "shot.png", MIME: "image/png", Size: int64(len(img)), SHA256: sha(img)}, {Name: "gone.pdf", MIME: "application/pdf", SHA256: sha([]byte("other"))}}
	if len(items) != 1 || len(items[0].Attachments) != 2 || items[0].Attachments[0] != wantLinked[0] || items[0].Attachments[1] != wantLinked[1] {
		t.Fatalf("items = %+v", items)
	}
	raw, _ := json.Marshal(items[0])
	if !strings.Contains(string(raw), `"attachments":[{"id":"`+a.ID+`","name":"shot.png","mime":"image/png","size":`) ||
		strings.Contains(string(raw), "sha256") || strings.Contains(string(raw), sha(img)) || !strings.Contains(string(raw), `{"name":"gone.pdf","mime":"application/pdf"}`) {
		t.Fatalf("item JSON = %s", raw)
	}

	// After a restart the stored copies load from disk, and the reopened
	// history links to them.
	// A directory whose Task is gone is removed then.
	orphan := filepath.Join(filepath.Dir(st.Path()), uploadsDir, mustUUID(t))
	noErr(t, os.MkdirAll(orphan, 0o700))
	convID := sum.ConversationID
	noErr(t, m.Shutdown(context.Background()))
	prov2 := agenttest.NewProvider("fake", allCaps)
	prov2.SetModels(mediaModels, nil)
	prov2.AddConversation(convID, []agentapi.Item{user})
	m2 := startManager(t, st, prov2)
	noErr(t, m2.View(context.Background(), sum.ID))
	if items := detail(t, m2, sum.ID).Items; len(items) != 1 || items[0].Attachments[0].ID != a.ID {
		t.Fatalf("history items = %+v", items)
	}
	if got, data, _, err := m2.Attachment(sum.ID, a.ID); err != nil || got.MIME != "image/png" || !bytes.Equal(data, img) {
		t.Fatalf("stored copy after restart = %+v, %v", got, err)
	}
	if _, err := os.Stat(orphan); !os.IsNotExist(err) {
		t.Fatalf("an unknown task's upload directory survived a start: %v", err)
	}
}

func TestUploadsGoWithTheTaskAndExpireUnused(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, dirs := uploadTask(t, "docs")
	used := mustUpload(t, m, sum.ID, "used.txt", []byte("used"))
	queued := mustUpload(t, m, sum.ID, "queued.txt", []byte("queued"))
	stale := mustUpload(t, m, sum.ID, "stale.txt", []byte("stale"))
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "x", RequestID: mustUUID(t), Attachments: []string{used.ID}}); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "y", RequestID: mustUUID(t), Mode: ModeQueue, Attachments: []string{queued.ID}}); err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(uploadExpiry + time.Minute)
	m.now = func() time.Time { return later }
	m.sweepUploads()
	for id, kept := range map[string]bool{used.ID: true, queued.ID: true, stale.ID: false} {
		_, _, _, err := m.Attachment(sum.ID, id)
		_, statErr := os.Stat(filepath.Join(dirs.task(sum.ID), id))
		if (err == nil) != kept || (statErr == nil) != kept {
			t.Fatalf("upload %s: kept=%v, lookup %v, file %v", id, kept, err, statErr)
		}
	}

	conv.EmitTurn(agentapi.TurnCompleted, "")
	// The queue empties before the drained prompt is sent; end that turn only
	// once the provider has it, so the send cannot mark the Task busy after.
	waitUntil(t, "queued prompt sent", func() bool { return len(conv.Prompts()) == 2 })
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "turn ended", func() bool { return !busy(detail(t, m, sum.ID).State) })
	if _, err := m.Archive(sum.ID); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.Delete(sum.ID))
	if _, err := os.Stat(dirs.task(sum.ID)); !os.IsNotExist(err) {
		t.Fatalf("uploads survived deleting the task: %v", err)
	}

	other, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, t.TempDir()), Model: "docs"})
	noErr(t, err)
	mustUpload(t, m, other.ID, "a.txt", []byte("a"))
	if _, err := m.Archive(other.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Upload(other.ID, "b.txt", []byte("b")); statusOf(err) != http.StatusConflict {
		t.Fatalf("upload to an archived task = %v", err)
	}
	noErr(t, m.RemoveProject(other.ProjectID))
	if _, err := os.Stat(dirs.task(other.ID)); !os.IsNotExist(err) {
		t.Fatalf("uploads survived removing the project: %v", err)
	}
}

func TestAttachmentRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	ts.prov.SetModels(mediaModels, nil)
	ts.m.RefreshModels()
	auth := withCookie(ts)
	sum, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, ts.m, t.TempDir())})
	noErr(t, err)
	base := "/api/sessions/" + sum.ID + "/attachments"
	octet := withHeader("Content-Type", "application/octet-stream")
	img := pngBytes(t)

	w := ts.do(http.MethodPost, base+"?name=shot.png", string(img), auth, octet)
	var att agentapi.Attachment
	if w.Code != http.StatusCreated || json.Unmarshal(w.Body.Bytes(), &att) != nil || att.MIME != "image/png" || att.Name != "shot.png" || att.Size != int64(len(img)) {
		t.Fatalf("upload = %d %s", w.Code, w.Body)
	}
	if !strings.HasPrefix(w.Body.String(), `{"id":"`+att.ID+`","name":"shot.png","mime":"image/png","size":`) {
		t.Fatalf("upload JSON = %s", w.Body)
	}
	for _, tc := range []struct {
		what string
		opts []reqOpt
		code int
	}{
		{"JSON type", []reqOpt{auth}, http.StatusUnsupportedMediaType},
		{"browser type", []reqOpt{auth, withHeader("Content-Type", "image/png")}, http.StatusUnsupportedMediaType},
		{"form type", []reqOpt{auth, withHeader("Content-Type", "multipart/form-data; boundary=x")}, http.StatusUnsupportedMediaType},
		{"cross-site", []reqOpt{auth, octet, withHeader("Sec-Fetch-Site", "cross-site")}, http.StatusForbidden},
		{"foreign origin", []reqOpt{auth, octet, withHeader("Origin", "https://evil.example")}, http.StatusForbidden},
		{"no cookie", []reqOpt{octet}, http.StatusUnauthorized},
		{"cookie for another host", []reqOpt{auth, octet, withHost("evil.example")}, http.StatusUnauthorized},
	} {
		if w := ts.do(http.MethodPost, base+"?name=x.png", string(img), tc.opts...); w.Code != tc.code {
			t.Fatalf("%s = %d %s, want %d", tc.what, w.Code, w.Body, tc.code)
		}
	}
	if w := ts.do(http.MethodPost, base, strings.Repeat("a", maxUploadBytes+1), auth, octet); w.Code != http.StatusRequestEntityTooLarge || !strings.Contains(w.Body.String(), "at most 10 MiB") {
		t.Fatalf("oversized upload = %d %s", w.Code, w.Body)
	}
	// An SVG is stored as a file for the agent, never as an image or text.
	if w := ts.do(http.MethodPost, base, `<svg xmlns="http://www.w3.org/2000/svg"/>`, auth, octet); w.Code != http.StatusCreated || !strings.Contains(w.Body.String(), mimeFile) {
		t.Fatalf("svg upload = %d %s", w.Code, w.Body)
	}
	// Only the upload route takes a non-JSON body, and the others keep the
	// 1 MiB cap.
	ts.want(t, http.StatusUnsupportedMediaType, http.MethodPost, "/api/sessions/"+sum.ID+"/prompt", `{"text":"x"}`, auth, octet)
	ts.want(t, http.StatusUnsupportedMediaType, http.MethodPost, base+"/extra", string(img), auth, octet)
	ts.want(t, http.StatusRequestEntityTooLarge, http.MethodPost, "/api/sessions/"+sum.ID+"/prompt", `{"text":"`+strings.Repeat("x", maxBodyBytes)+`"}`, auth)

	w = ts.do(http.MethodGet, base+"/"+att.ID, "", auth)
	h := w.Header()
	if w.Code != http.StatusOK || !bytes.Equal(w.Body.Bytes(), img) || h.Get("Content-Type") != "image/png" || h.Get("X-Content-Type-Options") != "nosniff" ||
		h.Get("Content-Disposition") != `inline; filename=shot.png` || h.Get("Content-Security-Policy") != contentSecurity {
		t.Fatalf("serve image = %d %v", w.Code, h)
	}
	for _, method := range []string{http.MethodHead, http.MethodGet} {
		w = ts.do(method, base+"/"+att.ID+"?download=1", "", auth)
		if h := w.Header(); w.Code != http.StatusOK || h.Get("Content-Disposition") != `attachment; filename=shot.png` || h.Get("Content-Security-Policy") != contentSecurity || h.Get("X-Frame-Options") != "DENY" {
			t.Fatalf("%s image download = %d %v", method, w.Code, h)
		}
		if method == http.MethodHead && w.Body.Len() != 0 || method == http.MethodGet && !bytes.Equal(w.Body.Bytes(), img) {
			t.Fatalf("%s image download body bytes = %d", method, w.Body.Len())
		}
	}
	w = ts.do(http.MethodPost, base+"?name="+`r%C3%A9sum%C3%A9%22.html`, "<html><body>hi</body></html>", auth, octet)
	if w.Code != http.StatusCreated || json.Unmarshal(w.Body.Bytes(), &att) != nil {
		t.Fatalf("html as text = %d %s", w.Code, w.Body)
	}
	w = ts.do(http.MethodGet, base+"/"+att.ID, "", auth)
	if h := w.Header(); h.Get("Content-Type") != "text/plain; charset=utf-8" || !strings.HasPrefix(h.Get("Content-Disposition"), "attachment; filename*=utf-8''r%C3%A9sum%C3%A9%22.html") || h.Get("Content-Security-Policy") != contentSecurity || h.Get("X-Frame-Options") != "DENY" {
		t.Fatalf("serve text = %v", h)
	}
	ts.want(t, http.StatusNotFound, http.MethodGet, base+"/"+mustUUID(t), "", auth)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, base+"/"+att.ID, "")
	other, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, ts.m, t.TempDir())})
	noErr(t, err)
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/sessions/"+other.ID+"/attachments/"+att.ID, "", auth)
}

// toolItem is a completed tool call that returned images.
func toolItem(id, agentID string, images ...agentapi.Image) agentapi.Item {
	return agentapi.Item{ID: id, Kind: agentapi.ItemTool, AgentID: agentID, Tool: &agentapi.ToolCall{Name: "view", Status: agentapi.ToolCompleted}, Images: images}
}

func toolImage(name string, data []byte) agentapi.Image {
	return agentapi.Image{Name: name, MIME: "image/png", SHA256: sha(data), Data: data}
}

func TestToolImagesAreSniffedDedupedAndKeptWithTheTask(t *testing.T) {
	t.Parallel()
	m, prov, sum, conv, dirs := uploadTask(t, "docs")
	img := pngBytes(t)
	gifData := encoded(t, func(b *bytes.Buffer, img image.Image) error { return gif.Encode(b, img, nil) })
	conv.EmitItem(toolItem("t1", "",
		toolImage("../shots/shot.png", img),
		toolImage("again.png", img),
		agentapi.Image{MIME: "image/jpeg", Data: gifData}, // the type comes from the bytes
		agentapi.Image{MIME: "image/webp", Data: webpBytes},
		toolImage("logo.svg", []byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`)),
		toolImage("doc.png", pdfBytes),
		toolImage("huge.png", append(append([]byte{}, img...), make([]byte, maxToolImageBytes)...)),
		agentapi.Image{MIME: "image/png", SHA256: sha([]byte("never stored"))},
	))
	m.imageWG.Wait()
	items := detail(t, m, sum.ID).Items
	if len(items) != 1 || len(items[0].Images) != 3 {
		t.Fatalf("items = %+v", items)
	}
	got := items[0].Images
	for i, want := range []struct{ name, mime string }{{"shot.png", "image/png"}, {"", "image/gif"}, {"", "image/webp"}} {
		if !validRequestID(got[i].ID) || got[i].Name != want.name || got[i].MIME != want.mime || got[i].Data != nil {
			t.Fatalf("image %d = %+v, want %+v", i, got[i], want)
		}
	}
	if got[0].Size != int64(len(img)) {
		t.Fatalf("size = %d", got[0].Size)
	}
	wantNote := "4 images not kept: not a png, jpeg, gif or webp image; over 5 MiB; the provider did not record its bytes"
	if items[0].ImagesNote != wantNote {
		t.Fatalf("note = %q, want %q", items[0].ImagesNote, wantNote)
	}
	raw, _ := json.Marshal(items[0])
	if !strings.Contains(string(raw), `"images":[{"id":"`+got[0].ID+`","mime":"image/png","size":`+strconv.Itoa(len(img))+`,"name":"shot.png"},{"id":"`+got[1].ID+`","mime":"image/gif","size":`) ||
		!strings.Contains(string(raw), `"images_note":"`+wantNote+`"`) || strings.Contains(string(raw), sha(img)) || strings.Contains(string(raw), "data") {
		t.Fatalf("item JSON = %s", raw)
	}

	// The same bytes from another call, or from a subagent, name the same
	// stored copy.
	prov.Last().EmitSubagent(agentapi.Subagent{ID: "agent-1", Name: "helper", Status: agentapi.SubagentRunning})
	conv.EmitItem(toolItem("t2", "", toolImage("other.png", img)))
	conv.EmitItem(toolItem("t1", "agent-1", toolImage("sub.png", img)))
	m.imageWG.Wait()
	if items := detail(t, m, sum.ID).Items; len(items) != 2 || len(items[1].Images) != 1 || items[1].Images[0].ID != got[0].ID || items[1].ImagesNote != "" {
		t.Fatalf("items after a repeat = %+v", items)
	}
	sub, err := m.Subagent(sum.ID, "agent-1")
	if err != nil || len(sub.Items) != 1 || len(sub.Items[0].Images) != 1 || sub.Items[0].Images[0].ID != got[0].ID {
		t.Fatalf("subagent detail = %+v, %v", sub, err)
	}

	// Stored beside the uploads, owner-only, with a record marked tool.
	files, _ := os.ReadDir(dirs.task(sum.ID))
	if n := storedRecords(t, m, sum.ID); len(files) != 3 || n != 3 {
		t.Fatalf("stored %d files and %d records, want 3 images", len(files), n)
	}
	for _, f := range files {
		if info, _ := f.Info(); info.Mode().Perm() != 0o600 {
			t.Fatalf("%s mode = %v", f.Name(), info.Mode())
		}
	}
	var record upload
	data := []byte(savedRecord(t, m, filepath.Join(dirs.task(sum.ID), got[0].ID+".json")))
	if json.Unmarshal(data, &record) != nil || !record.Tool || record.SHA256 != sha(img) || record.Name != "shot.png" {
		t.Fatalf("record = %s", data)
	}
	if att, stored, _, err := m.Attachment(sum.ID, got[1].ID); err != nil || att.MIME != "image/gif" || !bytes.Equal(stored, gifData) {
		t.Fatalf("stored gif = %+v, %v", att, err)
	}

	// A tool image never expires and is not a prompt attachment.
	later := time.Now().Add(uploadExpiry + time.Hour)
	m.now = func() time.Time { return later }
	m.sweepUploads()
	if _, _, _, err := m.Attachment(sum.ID, got[0].ID); err != nil {
		t.Fatalf("tool image expired: %v", err)
	}
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "x", RequestID: mustUUID(t), Attachments: []string{got[0].ID}}); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("tool image as an attachment = %v", err)
	}

	prov.Last().EmitSubagent(agentapi.Subagent{ID: "agent-1", Name: "helper", Status: agentapi.SubagentIdle})
	if _, err := m.Archive(sum.ID); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.Delete(sum.ID))
	if _, err := os.Stat(dirs.task(sum.ID)); !os.IsNotExist(err) {
		t.Fatalf("tool images survived deleting the task: %v", err)
	}
}

// Emit must not block: images are stored on their own goroutine, the item
// is published at once without them and again once they are stored.
func TestEmitReturnsWhileToolImagesStore(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, _ := uploadTask(t, "docs")
	img := pngBytes(t)
	entered, release := make(chan struct{}, 1), make(chan struct{})
	m.storeImageHook = func() {
		entered <- struct{}{}
		<-release
	}
	returned := make(chan struct{})
	go func() {
		conv.EmitItem(toolItem("t1", "", toolImage("shot.png", img)))
		close(returned)
	}()
	select {
	case <-returned:
	case <-time.After(3 * time.Second):
		t.Fatal("Emit waited for image storage")
	}
	<-entered // storage is under way and held
	items := detail(t, m, sum.ID).Items
	if len(items) != 1 || items[0].Tool == nil || len(items[0].Images) != 0 || items[0].ImagesNote != "" {
		t.Fatalf("item while its images store = %+v", items)
	}
	// Nothing else waits on it either.
	conv.EmitItem(toolItem("t2", ""))
	if items := detail(t, m, sum.ID).Items; len(items) != 2 {
		t.Fatalf("items while images store = %+v", items)
	}
	close(release)
	m.imageWG.Wait()
	items = detail(t, m, sum.ID).Items
	if len(items[0].Images) != 1 || !validRequestID(items[0].Images[0].ID) || items[0].Images[0].Name != "shot.png" {
		t.Fatalf("item after its images stored = %+v", items[0])
	}
	if _, data, _, err := m.Attachment(sum.ID, items[0].Images[0].ID); err != nil || !bytes.Equal(data, img) {
		t.Fatalf("stored image = %v", err)
	}
	// Images on anything but a tool item are dropped.
	conv.EmitItem(agentapi.Item{ID: "u1", Kind: agentapi.ItemAssistant, Text: "hi", Images: []agentapi.Image{toolImage("x.png", img)}, ImagesNote: "n"})
	if it := detail(t, m, sum.ID).Items[2]; it.Images != nil || it.ImagesNote != "" {
		t.Fatalf("non-tool item kept images: %+v", it)
	}
}

func TestToolImagesStopAtTheTaskCap(t *testing.T) {
	m, prov, sum, conv, dirs := uploadTask(t, "docs")
	img := pngBytes(t)
	const keep = 50
	// The budget holds exactly `keep` images of this size.
	defer func(was int64) { maxToolImageTotal = was }(maxToolImageTotal)
	maxToolImageTotal = int64(keep * (len(img) + 1))
	var first []agentapi.Image
	for i := range keep {
		first = append(first, toolImage("", append(append([]byte{}, img...), byte(i))))
	}
	conv.EmitItem(toolItem("t1", "", first...))
	extra := append(append([]byte{}, img...), 0xff, 0xff)
	conv.EmitItem(toolItem("t2", "", toolImage("", extra), first[7]))
	m.imageWG.Wait()
	items := detail(t, m, sum.ID).Items
	if len(items[0].Images) != keep || items[0].ImagesNote != "" {
		t.Fatalf("first item kept %d images, note %q", len(items[0].Images), items[0].ImagesNote)
	}
	if got := items[1]; len(got.Images) != 1 || got.Images[0].ID != items[0].Images[7].ID || got.ImagesNote != fmt.Sprintf("1 image not kept: a thread keeps at most %d MiB of images", maxToolImageTotal>>20) {
		t.Fatalf("item past the cap = %+v", got)
	}
	if files, _ := os.ReadDir(dirs.task(sum.ID)); len(files) != keep {
		t.Fatalf("stored %d files, want %d", len(files), keep)
	}
	// A subagent's images have their own budget, so the main agent's full one does not stop them.
	prov.Last().EmitSubagent(agentapi.Subagent{ID: "sub-1", Name: "helper", Status: agentapi.SubagentRunning})
	conv.EmitItem(toolItem("t3", "sub-1", toolImage("", append(append([]byte{}, img...), 0xfe, 0xfe))))
	m.imageWG.Wait()
	if files, _ := os.ReadDir(dirs.task(sum.ID)); len(files) != keep+1 {
		t.Fatalf("after a subagent's image stored %d files, want %d", len(files), keep+1)
	}
	// Uploads do not count against the cap, and the cap does not stop them.
	mustUpload(t, m, sum.ID, "note.txt", []byte("note"))
}

func TestToolImagesFromStaleConversationAreNotStored(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, dirs := uploadTask(t, "docs")
	s, err := m.lookup(sum.ID)
	noErr(t, err)
	// The old provider may deliver an event after UAM has replaced its
	// conversation. It must not create either a row or an image file.
	m.mu.Lock()
	s.gen++
	m.mu.Unlock()
	conv.EmitItem(toolItem("stale", "", toolImage("shot.png", pngBytes(t))))
	m.imageWG.Wait()
	if items := detail(t, m, sum.ID).Items; len(items) != 0 {
		t.Fatalf("stale conversation added items: %+v", items)
	}
	if files, err := os.ReadDir(dirs.task(sum.ID)); !os.IsNotExist(err) && (err != nil || len(files) != 0) {
		t.Fatalf("stale conversation stored files: %v, %v", files, err)
	}
}

func TestToolImagesSurviveARestart(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, t.TempDir())})
	noErr(t, err)
	img, later := pngBytes(t), append(pngBytes(t), 1)
	prov.Last().EmitItem(toolItem("t1", "", toolImage("shot.png", img)))
	m.imageWG.Wait()
	stored := detail(t, m, sum.ID).Items[0].Images[0]

	// A directory whose Task is gone is removed at start.
	orphan := filepath.Join(filepath.Dir(st.Path()), uploadsDir, mustUUID(t))
	noErr(t, os.MkdirAll(orphan, 0o700))
	noErr(t, os.WriteFile(filepath.Join(orphan, mustUUID(t)+".json"), []byte(`{"tool":true}`), 0o600))
	noErr(t, m.Shutdown(context.Background()))
	// The provider's record keeps the first image by digest only, and the
	// second with its bytes, which UAM had not stored.
	prov2 := agenttest.NewProvider("fake", allCaps)
	prov2.AddConversation(sum.ConversationID, []agentapi.Item{
		toolItem("t1", "", agentapi.Image{MIME: "image/png", SHA256: strings.ToUpper(sha(img))}),
		toolItem("t2", "", toolImage("", later)),
	})
	m2 := startManager(t, st, prov2)
	if _, err := os.Stat(orphan); !os.IsNotExist(err) {
		t.Fatalf("an unknown task's image directory survived a start: %v", err)
	}
	noErr(t, m2.View(context.Background(), sum.ID))
	items := detail(t, m2, sum.ID).Items
	if len(items) != 2 || len(items[0].Images) != 1 || !reflect.DeepEqual(items[0].Images[0], stored) || len(items[1].Images) != 1 || !validRequestID(items[1].Images[0].ID) {
		t.Fatalf("history items = %+v, want %+v first", items, stored)
	}
	if _, data, _, err := m2.Attachment(sum.ID, items[1].Images[0].ID); err != nil || !bytes.Equal(data, later) {
		t.Fatalf("image stored from history = %v", err)
	}
}

func TestToolImageRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	sum, conv := createSession(t, ts.m, ts.prov)
	sub, _, err := ts.m.Subscribe(sum.ID)
	noErr(t, err)
	defer ts.m.Unsubscribe(sub)
	img := pngBytes(t)
	conv.EmitSubagent(agentapi.Subagent{ID: "agent-1", Name: "helper", Status: agentapi.SubagentRunning})
	conv.EmitItem(toolItem("t1", "", toolImage("", img)))
	conv.EmitItem(toolItem("t1", "agent-1", toolImage("shot.png", img)))

	// The item frame comes at once without its images, then again with them.
	var f frame
	var it agentapi.Item
	for it.Images == nil {
		f = frameOf(t, sub, "item")
		decodeField(t, f, "item", &it)
	}
	if len(it.Images) != 1 || !validRequestID(it.Images[0].ID) || !strings.Contains(string(f.data["item"]), `"images":[{"id":"`+it.Images[0].ID+`","mime":"image/png","size":`+strconv.Itoa(len(img))+`}]`) {
		t.Fatalf("item frame = %s", f.data["item"])
	}
	id := it.Images[0].ID
	// The subagent's copy of the item is stored on its own; wait for it.
	waitUntil(t, "subagent tool image stored", func() bool {
		w := ts.do(http.MethodGet, "/api/sessions/"+sum.ID+"/subagents/agent-1", "", auth)
		return strings.Contains(w.Body.String(), `"images":[{"id":"`)
	})
	for _, path := range []string{"/api/sessions/" + sum.ID, "/api/sessions/" + sum.ID + "/subagents/agent-1"} {
		w := ts.do(http.MethodGet, path, "", auth)
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"images":[{"id":"`+id+`"`) {
			t.Fatalf("%s = %d %s", path, w.Code, w.Body)
		}
	}

	w := ts.do(http.MethodGet, "/api/sessions/"+sum.ID+"/attachments/"+id, "", auth)
	h := w.Header()
	if w.Code != http.StatusOK || !bytes.Equal(w.Body.Bytes(), img) || h.Get("Content-Type") != "image/png" || h.Get("X-Content-Type-Options") != "nosniff" ||
		h.Get("Content-Disposition") != "inline" || h.Get("Content-Security-Policy") != contentSecurity || h.Get("Cache-Control") != "no-store" {
		t.Fatalf("serve tool image = %d %v", w.Code, h)
	}
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions/"+sum.ID+"/attachments/"+id, "")
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/sessions/"+sum.ID+"/attachments/"+id, "", auth, withHost("evil.example"))
	other, _ := createSession(t, ts.m, ts.prov)
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/sessions/"+other.ID+"/attachments/"+id, "", auth)
}

// History loading and importing bypass conversation.Open, but must still keep tool images.
func TestToolImagesInReadOnlyHistoryAndImport(t *testing.T) {
	t.Parallel()
	for _, imported := range []bool{false, true} {
		t.Run(fmt.Sprint("import=", imported), func(t *testing.T) {
			img := pngBytes(t)
			h := agentapi.History{Items: []agentapi.Item{toolItem("image", "", toolImage("shot.png", img))}}
			var m *Manager
			var id string
			if imported {
				manager, prov, _, project := importManager(t)
				m = manager
				prov.SetPrevious([]agentapi.PreviousConversation{{ID: prevA}}, nil)
				prov.SetHistory(prevA, h)
				sum, err := m.Import(context.Background(), project.ID, prevA)
				noErr(t, err)
				id = sum.ID
			} else {
				manager, prov, _, tasks := closedTasks(t, StageSettled)
				m, id = manager, tasks[0].ID
				prov.SetHistory(tasks[0].ConversationID, h)
				noErr(t, m.View(context.Background(), id))
			}
			d := waitHistory(t, m, id, HistoryLoaded)
			if len(d.Items) != 1 || len(d.Items[0].Images) != 1 {
				t.Fatalf("images lost from history: %+v", d.Items)
			}
			stored := d.Items[0].Images[0]
			if stored.ID == "" || len(stored.Data) != 0 {
				t.Fatalf("image is not a stored reference: %+v", stored)
			}
			if _, data, _, err := m.Attachment(id, stored.ID); err != nil || !bytes.Equal(data, img) {
				t.Fatalf("stored image = %v", err)
			}
		})
	}
}

// A name without a usable base is stored as "attachment", an unterminated
// processing instruction is text rather than SVG, and a Task that does not
// exist or a stopping service stores and serves nothing.
func TestUploadNamesMissingTasksAndShutdown(t *testing.T) {
	t.Parallel()
	m, _, sum, _, dirs := uploadTask(t, "docs")
	for _, tc := range []struct {
		name, want string
		data       []byte
	}{
		{"", "attachment", []byte("plain")},
		{"notes/..", "attachment", []byte("dots")},
		{"page.php", "page.php", []byte("<?php echo 'no closing tag';\n")},
	} {
		att := mustUpload(t, m, sum.ID, tc.name, tc.data)
		if att.Name != tc.want || att.MIME != mimeText {
			t.Fatalf("upload %q = %+v, want name %q as text", tc.name, att, tc.want)
		}
	}
	missing := mustUUID(t)
	if _, err := m.Upload(missing, "a.txt", []byte("a")); statusOf(err) != http.StatusNotFound {
		t.Fatalf("upload to a missing task = %v", err)
	}
	if _, _, _, err := m.Attachment(missing, mustUUID(t)); statusOf(err) != http.StatusNotFound {
		t.Fatalf("attachment of a missing task = %v", err)
	}

	files, _ := os.ReadDir(dirs.task(sum.ID))
	noErr(t, m.Shutdown(context.Background()))
	if _, err := m.Upload(sum.ID, "late.txt", []byte("late")); err != errShuttingDown {
		t.Fatalf("upload while stopping = %v", err)
	}
	if after, _ := os.ReadDir(dirs.task(sum.ID)); len(after) != len(files) {
		t.Fatalf("stored %d files while stopping, had %d", len(after), len(files))
	}
}

// An uploads path that is not a directory is never written through: the
// service starts, and uploads and tool images fail to store.
func TestUploadsRootThatIsNotADirectory(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels(mediaModels, nil)
	st := openTestStore(t)
	root := filepath.Join(filepath.Dir(st.Path()), uploadsDir)
	noErr(t, os.WriteFile(root, []byte("not a directory"), 0o600))
	m := startManager(t, st, prov)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, t.TempDir()), Model: "docs"})
	noErr(t, err)
	if _, err := m.Upload(sum.ID, "a.txt", []byte("a")); statusOf(err) != http.StatusInternalServerError || err.Error() != "store attachment: "+root+" is not a directory" {
		t.Fatalf("upload = %v", err)
	}
	prov.Last().EmitItem(toolItem("t1", "", toolImage("shot.png", pngBytes(t))))
	m.imageWG.Wait()
	if items := detail(t, m, sum.ID).Items; len(items) != 1 || len(items[0].Images) != 0 || items[0].ImagesNote != "1 image not kept: could not be stored" {
		t.Fatalf("items = %+v", items)
	}
	if data, err := os.ReadFile(root); err != nil || string(data) != "not a directory" {
		t.Fatalf("uploads path = %q, %v", data, err)
	}
}

// At start only whole records load: one that does not parse, names another
// upload or has no regular file beside it is skipped, and entries of the
// uploads directory that are not Task directories are left alone.
func TestUploadRecordsLoadOnlyWhole(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, t.TempDir())})
	noErr(t, err)
	kept := mustUpload(t, m, sum.ID, "kept.txt", []byte("kept"))
	lost := mustUpload(t, m, sum.ID, "lost.txt", []byte("lost"))
	moved := mustUpload(t, m, sum.ID, "moved.txt", []byte("moved"))
	noErr(t, m.Shutdown(context.Background()))
	root := filepath.Join(filepath.Dir(st.Path()), uploadsDir)
	task := filepath.Join(root, sum.ID)
	record := []byte(savedRecord(t, m, filepath.Join(task, kept.ID+".json")))
	garbled, renamed := mustUUID(t), mustUUID(t)
	for name, data := range map[string][]byte{
		garbled + ".json": []byte("{not json"),
		garbled:           []byte("garbled"),
		renamed + ".json": record, // names kept, not renamed
		renamed:           []byte("kept"),
	} {
		if path := filepath.Join(task, name); strings.HasSuffix(name, ".json") {
			noErr(t, st.Records().Write(path, "", data))
		} else {
			noErr(t, os.WriteFile(path, data, 0o600))
		}
	}
	noErr(t, os.Remove(filepath.Join(task, lost.ID)))
	noErr(t, os.Remove(filepath.Join(task, moved.ID)))
	noErr(t, os.Mkdir(filepath.Join(task, moved.ID), 0o700))
	stray := []string{filepath.Join(root, "README"), filepath.Join(root, "not-a-task")}
	noErr(t, os.WriteFile(stray[0], []byte("left alone"), 0o600))
	noErr(t, os.Mkdir(stray[1], 0o700))

	m2 := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if _, data, _, err := m2.Attachment(sum.ID, kept.ID); err != nil || string(data) != "kept" {
		t.Fatalf("whole record = %q, %v", data, err)
	}
	for what, id := range map[string]string{"unparsable record": garbled, "record of another upload": renamed, "record without its file": lost.ID, "record beside a directory": moved.ID} {
		if _, _, _, err := m2.Attachment(sum.ID, id); statusOf(err) != http.StatusNotFound {
			t.Fatalf("%s loaded: %v", what, err)
		}
	}
	for _, path := range stray {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("stray entry %s removed: %v", path, err)
		}
	}
}

// Storage the service may not write or read is logged and survived: an
// uploads directory it cannot create fails the upload, an expired upload it
// cannot delete is forgotten anyway, an orphan it cannot remove stays, and a
// Task directory it cannot list loads no uploads.
func TestUploadStorageWithoutPermissions(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("root ignores file permissions")
	}
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	base := filepath.Dir(st.Path())
	root := filepath.Join(base, uploadsDir)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, t.TempDir())})
	noErr(t, err)
	chmod := func(dir string, mode os.FileMode) {
		t.Helper()
		noErr(t, os.Chmod(dir, mode))
	}

	chmod(base, 0o500)
	_, err = m.Upload(sum.ID, "a.txt", []byte("a"))
	chmod(base, 0o700)
	if statusOf(err) != http.StatusInternalServerError || !strings.Contains(err.Error(), "permission denied") {
		t.Fatalf("upload without an uploads directory = %v", err)
	}

	stale := mustUpload(t, m, sum.ID, "stale.txt", []byte("stale"))
	task := filepath.Join(root, sum.ID)
	chmod(task, 0o500)
	later := time.Now().Add(uploadExpiry + time.Minute)
	m.now = func() time.Time { return later }
	m.sweepUploads()
	chmod(task, 0o700)
	if _, _, _, err := m.Attachment(sum.ID, stale.ID); statusOf(err) != http.StatusNotFound {
		t.Fatalf("expired upload = %v", err)
	}
	if _, err := os.Stat(filepath.Join(task, stale.ID)); err != nil {
		t.Fatalf("the undeletable file: %v", err)
	}

	other, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, t.TempDir())})
	noErr(t, err)
	unlisted := mustUpload(t, m, other.ID, "b.txt", []byte("b"))
	noErr(t, m.Shutdown(context.Background()))
	gone := mustUUID(t)
	locked := filepath.Join(root, gone, "locked")
	noErr(t, os.MkdirAll(locked, 0o700))
	noErr(t, os.WriteFile(filepath.Join(locked, "file"), []byte("x"), 0o600))
	otherTask := filepath.Join(root, other.ID)
	chmod(locked, 0o500)
	chmod(otherTask, 0o300)
	t.Cleanup(func() {
		_ = os.Chmod(locked, 0o700)
		_ = os.Chmod(otherTask, 0o700)
	})
	m2 := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	orphans, err := m2.orphanUploadRoot(false)
	noErr(t, err)
	apart := filepath.Join(orphans, gone, "locked")
	t.Cleanup(func() { _ = os.Chmod(apart, 0o700) })
	if _, err := os.Stat(filepath.Join(apart, "file")); err != nil {
		t.Fatalf("the files of a thread that is gone: %v", err)
	}
	if _, _, _, err := m2.Attachment(other.ID, unlisted.ID); statusOf(err) != http.StatusNotFound {
		t.Fatalf("upload of an unlistable directory = %v", err)
	}
}

// A PDF still goes, as bytes without a path, when its named copy cannot be
// made, and its upload is marked used.
func TestPromptPDFWithoutANamedCopy(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("root ignores file permissions")
	}
	m, _, sum, conv, dirs := uploadTask(t, "docs")
	task := dirs.task(sum.ID)
	for i, tc := range []struct {
		what     string
		mode     os.FileMode
		lockCopy bool // the named copy's directory exists, read-only
	}{
		{"task directory without read", 0o100, false},
		{"task directory without write", 0o500, false},
		{"read-only named copy directory", 0o700, true},
	} {
		a := mustUpload(t, m, sum.ID, "doc.pdf", pdfBytes)
		copyDir := filepath.Join(task, a.ID+".d")
		if tc.lockCopy {
			noErr(t, os.Mkdir(copyDir, 0o500))
			t.Cleanup(func() { _ = os.Chmod(copyDir, 0o700) })
		}
		noErr(t, os.Chmod(task, tc.mode))
		sub, err := m.Submit(sum.ID, PromptRequest{Text: "read it", RequestID: mustUUID(t), Attachments: []string{a.ID}})
		noErr(t, os.Chmod(task, 0o700))
		if err != nil || sub.Status != SubmissionAccepted {
			t.Fatalf("%s: send = %+v, %v", tc.what, sub, err)
		}
		waitUntil(t, "prompt sent", func() bool { return len(conv.Prompts()) == i+1 })
		if p := conv.Prompts()[i]; len(p.Attachments) != 1 || p.Attachments[0].Path != "" || !bytes.Equal(p.Attachments[0].Data, pdfBytes) {
			t.Fatalf("%s: sent %+v", tc.what, p.Attachments)
		}
		if _, err := os.Stat(filepath.Join(copyDir, "doc.pdf")); !os.IsNotExist(err) {
			t.Fatalf("%s: named copy = %v", tc.what, err)
		}
		var record upload
		data := []byte(savedRecord(t, m, filepath.Join(task, a.ID+".json")))
		if json.Unmarshal(data, &record) != nil || record.UsedAt.IsZero() {
			t.Fatalf("%s: record = %s", tc.what, data)
		}
		conv.EmitTurn(agentapi.TurnCompleted, "")
	}
}

func TestNamedCopyFallback(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	u := &upload{ID: "upload", Name: "doc.pdf", MIME: mimePDF, Size: int64(len(pdfBytes))}
	// No source link is available. Publish the bytes the caller already read.
	path, err := namedCopy(dir, u, pdfBytes)
	noErr(t, err)
	got, err := os.ReadFile(path)
	noErr(t, err)
	if !bytes.Equal(got, pdfBytes) {
		t.Fatal("fallback changed the upload")
	}

	// An occupied destination must survive a failed rename without staging debris.
	noErr(t, os.Remove(path))
	noErr(t, os.Mkdir(path, 0o700))
	if _, err := namedCopy(dir, u, pdfBytes); err == nil {
		t.Fatal("published over a directory")
	}
	files, err := os.ReadDir(filepath.Dir(path))
	noErr(t, err)
	if len(files) != 1 || files[0].Name() != u.Name || !files[0].IsDir() {
		t.Fatalf("after failed publication: %v", files)
	}
}

func TestNamedCopyConcurrentReaders(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	u := &upload{ID: "upload", Name: "doc.pdf", MIME: mimePDF, Size: int64(len(pdfBytes))}
	src := filepath.Join(dir, u.ID)
	noErr(t, os.WriteFile(src, pdfBytes, 0o600))
	stamp := time.Unix(1000, 0)
	noErr(t, os.Chtimes(src, stamp, stamp))
	sub := filepath.Join(dir, u.ID+".d")
	noErr(t, os.Mkdir(sub, 0o700))
	for range 16 {
		start := make(chan struct{})
		var ready, readers sync.WaitGroup
		for range 12 {
			ready.Add(1)
			readers.Go(func() {
				ready.Done()
				<-start
				path, err := namedCopy(dir, u, pdfBytes)
				if err != nil {
					t.Error(err)
					return
				}
				if data, err := os.ReadFile(path); err != nil || !bytes.Equal(data, pdfBytes) {
					t.Errorf("named copy = %d bytes, %v", len(data), err)
				}
			})
		}
		ready.Wait()
		close(start)
		readers.Wait()
		info, err := os.Stat(src)
		noErr(t, err)
		if !info.ModTime().Equal(stamp) {
			t.Fatal("creating the named copy rewrote the original upload")
		}
		noErr(t, os.Remove(filepath.Join(sub, u.Name)))
	}
}

// A PDF sent again goes with the named copy made the first time.
func TestPromptPDFReusesItsNamedCopy(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, dirs := uploadTask(t, "docs")
	a := mustUpload(t, m, sum.ID, "spec.pdf", pdfBytes)
	want := filepath.Join(dirs.task(sum.ID), a.ID+".d", "spec.pdf")
	for i := range 2 {
		if _, err := m.Submit(sum.ID, PromptRequest{Text: "read it", RequestID: mustUUID(t), Attachments: []string{a.ID}}); err != nil {
			t.Fatal(err)
		}
		waitUntil(t, "prompt sent", func() bool { return len(conv.Prompts()) == i+1 })
		if p := conv.Prompts()[i]; len(p.Attachments) != 1 || p.Attachments[0].Path != want {
			t.Fatalf("send %d = %+v, want path %s", i, p.Attachments, want)
		}
		conv.EmitTurn(agentapi.TurnCompleted, "")
	}
	if data, err := os.ReadFile(want); err != nil || !bytes.Equal(data, pdfBytes) {
		t.Fatalf("named copy = %q, %v", data, err)
	}
}

// An upload whose file is gone, or is no longer its size, is refused when a
// prompt carries it and is not served.
func TestUploadWhoseFileChangedIsRefused(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, dirs := uploadTask(t, "docs")
	gone := mustUpload(t, m, sum.ID, "gone.txt", []byte("gone"))
	short := mustUpload(t, m, sum.ID, "short.txt", []byte("twelve bytes"))
	noErr(t, os.Remove(filepath.Join(dirs.task(sum.ID), gone.ID)))
	noErr(t, os.WriteFile(filepath.Join(dirs.task(sum.ID), short.ID), []byte("short"), 0o600))
	for _, a := range []agentapi.Attachment{gone, short} {
		sub, err := m.Submit(sum.ID, PromptRequest{Text: "x", RequestID: mustUUID(t), Attachments: []string{a.ID}})
		if err != nil || sub.Status != SubmissionRejected || sub.Error != "attachment "+a.Name+" is no longer stored" {
			t.Fatalf("send %s = %+v, %v", a.Name, sub, err)
		}
		if _, _, _, err := m.Attachment(sum.ID, a.ID); statusOf(err) != http.StatusNotFound || !strings.Contains(err.Error(), "attachment not found") {
			t.Fatalf("serve %s = %v", a.Name, err)
		}
	}
	if p := conv.Prompts(); len(p) != 0 {
		t.Fatalf("sent %+v", p)
	}
}

// A user's upload is never a tool image: the same bytes returned by a tool
// are stored as a tool image of their own.
func TestToolImagesAreNotMatchedToUploads(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, _ := uploadTask(t, "docs")
	img := pngBytes(t)
	up := mustUpload(t, m, sum.ID, "shot.png", img)
	conv.EmitItem(toolItem("t1", "", toolImage("shot.png", img)))
	m.imageWG.Wait()
	items := detail(t, m, sum.ID).Items
	if len(items) != 1 || len(items[0].Images) != 1 || items[0].Images[0].ID == up.ID || !validRequestID(items[0].Images[0].ID) {
		t.Fatalf("items = %+v, upload %s", items, up.ID)
	}
	if _, data, _, err := m.Attachment(sum.ID, items[0].Images[0].ID); err != nil || !bytes.Equal(data, img) {
		t.Fatalf("tool image = %v", err)
	}
}

// Tool images whose Task is deleted while they wait to be stored are not
// written, and nor is a file stored for a Task deleted meanwhile.
func TestFilesOfADeletedTaskAreNotKept(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, dirs := uploadTask(t, "docs")
	s, err := m.lookup(sum.ID)
	noErr(t, err)
	entered, release := make(chan struct{}, 1), make(chan struct{})
	m.storeImageHook = func() {
		entered <- struct{}{}
		<-release
	}
	conv.EmitItem(toolItem("t1", "", toolImage("shot.png", pngBytes(t))))
	<-entered
	if _, err := m.Archive(sum.ID); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.Delete(sum.ID))
	close(release)
	m.imageWG.Wait()
	if _, err := os.Stat(dirs.task(sum.ID)); !os.IsNotExist(err) {
		t.Fatalf("a deleted task's tool image was stored: %v", err)
	}

	u := &upload{ID: mustUUID(t), Name: "late.txt", MIME: mimeText, Size: 4, CreatedAt: time.Now()}
	if err := m.storeUpload(s, u, []byte("late")); !errors.Is(err, errTaskRemoved) {
		t.Fatalf("store for a deleted task = %v", err)
	}
	if _, err := os.Stat(dirs.task(sum.ID)); !os.IsNotExist(err) {
		t.Fatalf("a deleted task's upload was kept: %v", err)
	}
	m.mu.Lock()
	recorded := s.uploads[u.ID]
	m.mu.Unlock()
	if recorded != nil {
		t.Fatal("a deleted task recorded the upload")
	}
}

func TestTaskUploadDirStaysInsideTheUploadRoot(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	root := m.uploadRoot()
	id := mustUUID(t)
	if got, want := m.taskUploadDir(id), filepath.Join(root, id); got != want {
		t.Fatalf("taskUploadDir(%q) = %q, want %q", id, got, want)
	}
	for _, id := range []string{"..", "../x", "../../x", "a/../../x", "/x", "a/b"} {
		got := m.taskUploadDir(id)
		if rel, err := filepath.Rel(root, got); err != nil || !filepath.IsLocal(rel) {
			t.Errorf("taskUploadDir(%q) = %q, outside %q", id, got, root)
		}
	}
}

// An answer carries images only for a question that advertised image limits,
// and each image is checked against them before the provider sees it. A
// question without limits (an older CLI) refuses images and answers as text.
func TestAnswerImagesFollowTheQuestionLimits(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, _ := uploadTask(t, "auto")
	img := mustUpload(t, m, sum.ID, "shot.png", pngBytes(t))
	anim := mustUpload(t, m, sum.ID, "anim.gif", encoded(t, func(b *bytes.Buffer, i image.Image) error { return gif.Encode(b, i, nil) }))
	limits := &agentapi.ImageLimits{MIMETypes: []string{"image/png"}, MaxBytes: 3 << 20, MaxCount: 1}
	ask := func(id string, images *agentapi.ImageLimits) {
		q := question(id)
		q.Questions[0].Images = images
		conv.EmitInteraction(q)
	}

	ask("text", nil)
	if _, err := m.Answer(sum.ID, "text", agentapi.Answer{Answers: [][]string{{"red"}}, Attachments: []string{img.ID}}); statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "does not take images") {
		t.Fatalf("image answer to a text question = %v, want 400", err)
	}
	ask("img", limits)
	for name, bad := range map[string]agentapi.Answer{
		"unknown upload": {Answers: [][]string{{}}, Attachments: []string{"nope"}},
		"wrong type":     {Answers: [][]string{{}}, Attachments: []string{anim.ID}},
		"too many":       {Answers: [][]string{{}}, Attachments: []string{img.ID, anim.ID}},
		"declined":       {Reject: true, Attachments: []string{img.ID}},
		"no answer":      {Answers: [][]string{{}}},
	} {
		if _, err := m.Answer(sum.ID, "img", bad); statusOf(err) != http.StatusBadRequest {
			t.Fatalf("%s = %v, want 400", name, err)
		}
	}
	small := *limits
	small.MaxBytes = 10
	ask("small", &small)
	if _, err := m.Answer(sum.ID, "small", agentapi.Answer{Answers: [][]string{{}}, Attachments: []string{img.ID}}); statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "larger") {
		t.Fatalf("oversized image = %v, want 400", err)
	}
	if n := len(conv.Responds()); n != 0 {
		t.Fatalf("invalid answers reached the provider %d times", n)
	}

	if _, err := m.Answer(sum.ID, "img", agentapi.Answer{Answers: [][]string{{}}, Attachments: []string{img.ID}}); err != nil {
		t.Fatalf("image-only answer: %v", err)
	}
	if _, err := m.Answer(sum.ID, "text", agentapi.Answer{Answers: [][]string{{"red"}}}); err != nil {
		t.Fatalf("text answer: %v", err)
	}
	got := conv.Responds()
	if len(got) != 2 || len(got[0].Answer.Images) != 1 || got[0].Answer.Images[0].MIME != "image/png" || !bytes.Equal(got[0].Answer.Images[0].Data, pngBytes(t)) || got[1].Answer.Images != nil {
		t.Fatalf("responds = %+v", got)
	}
}

// A one-question ask_user elicitation marks its field required, yet images
// alone still answer it when the question advertises image limits.
func TestAnswerImagesOnRequiredElicitationForm(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, _ := uploadTask(t, "auto")
	img := mustUpload(t, m, sum.ID, "shot.png", pngBytes(t))
	limits := &agentapi.ImageLimits{MIMETypes: []string{"image/png"}, MaxBytes: 3 << 20, MaxCount: 1}
	conv.EmitInteraction(agentapi.Interaction{
		ID:          "elicit-img",
		Kind:        agentapi.InteractionQuestion,
		Title:       "Question from Copilot",
		Elicitation: &agentapi.Elicitation{Mode: agentapi.ElicitationForm},
		Questions: []agentapi.Question{{
			Text:   "Screenshot",
			Custom: true,
			Field:  &agentapi.Field{Name: "screenshot", Type: agentapi.FieldString, Required: true},
			Images: limits,
		}},
	})
	if _, err := m.Answer(sum.ID, "elicit-img", agentapi.Answer{Answers: [][]string{{}}}); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("empty answer without images = %v, want 400", err)
	}
	if _, err := m.Answer(sum.ID, "elicit-img", agentapi.Answer{Answers: [][]string{{}}, Attachments: []string{img.ID}}); err != nil {
		t.Fatalf("image-only answer to required form field: %v", err)
	}
	got := conv.Responds()
	if len(got) != 1 || len(got[0].Answer.Images) != 1 || got[0].Answer.Images[0].MIME != "image/png" || !bytes.Equal(got[0].Answer.Images[0].Data, pngBytes(t)) {
		t.Fatalf("responds = %+v", got)
	}
}

// The head a resumed queue is sending still carries its upload: a sweep while
// the conversation opens, or while the provider takes the prompt, expires
// nothing of it, however old the upload is.
func TestSweepKeepsTheUploadOfAQueuedPromptBeingSent(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, a, b, queued := restartWithQueue(t)
	att := queued[1].Attachments[0].ID
	noErr(t, m.CancelQueued(sum.ID, a))
	s, err := m.lookup(sum.ID)
	noErr(t, err)
	m.mu.Lock()
	s.uploads[att].CreatedAt = time.Now().Add(-uploadExpiry - time.Minute)
	m.mu.Unlock()
	sweeps := 0
	prov.SetOpenHook(func(c *agenttest.Conversation) {
		// The drain has taken the head: it is in no queue now.
		m.sweepUploads()
		sweeps++
		c.SetSendHook(func(context.Context, string) error {
			// The provider has the prompt, and the upload is not marked used yet.
			m.sweepUploads()
			sweeps++
			return nil
		})
	})
	noErr(t, m.ResumeQueue(sum.ID))
	if last := waitLastSubmission(t, m, sum.ID, b); last.Status != SubmissionAccepted {
		t.Fatalf("resumed prompt = %+v", last)
	}
	prompts := prov.Last().Prompts()
	if sweeps != 2 || len(prompts) != 1 || len(prompts[0].Attachments) != 1 || string(prompts[0].Attachments[0].Data) != queuedAttachmentBytes {
		t.Fatalf("after %d sweeps the prompt went out as %+v", sweeps, prompts)
	}
	if _, data, _, err := m.Attachment(sum.ID, att); err != nil || string(data) != queuedAttachmentBytes {
		t.Fatalf("the sent upload = %q, %v", data, err)
	}
	// Sent, it is kept like any used upload, and the send's hold on it ends
	// once the send returns, after its outcome is recorded.
	waitUntil(t, "the hold ended", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return !s.uploads[att].UsedAt.IsZero() && s.uploads[att].sending == 0
	})
}

// An upload whose record cannot be written leaves no bytes behind: nothing
// would list them, so nothing would remove them.
func TestUploadWithoutARecordLeavesNoBytes(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	dir := filepath.Join(root, "task")
	u := &upload{ID: mustUUID(t), Name: "a.txt", MIME: mimeText, Size: 1, CreatedAt: time.Now()}
	// A folder that is not empty where the record goes: nothing replaces it.
	noErr(t, os.MkdirAll(filepath.Join(dir, u.ID+".json", "x"), 0o700))
	if err := (&Manager{}).writeUpload(root, dir, u, []byte("a")); err == nil {
		t.Fatal("an upload was stored without its record")
	}
	entries, err := os.ReadDir(dir)
	noErr(t, err)
	if len(entries) != 1 || entries[0].Name() != u.ID+".json" {
		t.Fatalf("left behind: %v", entries)
	}
}

// Of several stored copies with the same content, the transcript links to
// the one a prompt carried: the others expire.
func TestTranscriptAttachmentLinksToTheUsedDuplicate(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, _ := uploadTask(t, "docs")
	img := pngBytes(t)
	// Enough unused copies that map order does not find the used one by luck.
	for range 8 {
		mustUpload(t, m, sum.ID, "shot.png", img)
	}
	used := mustUpload(t, m, sum.ID, "shot.png", img)
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "see", RequestID: mustUUID(t), Attachments: []string{used.ID}}); err != nil {
		t.Fatal(err)
	}
	conv.EmitItem(agentapi.Item{ID: "u1", Kind: agentapi.ItemUser, Text: "see", Attachments: []agentapi.Attachment{{Name: "shot.png", MIME: "image/png", SHA256: sha(img)}}})
	if items := detail(t, m, sum.ID).Items; len(items) != 1 || len(items[0].Attachments) != 1 || items[0].Attachments[0].ID != used.ID {
		t.Fatalf("items = %+v, want the used upload %s", items, used.ID)
	}
}

// A use whose record could not be written is not lost with the next start:
// the upload stays used meanwhile, and the next sweep writes the record.
func TestUploadUseIsRecordedByTheNextSweep(t *testing.T) {
	t.Parallel()
	m, _, sum, _, dirs := uploadTask(t, "docs")
	a := mustUpload(t, m, sum.ID, "a.txt", []byte("a"))
	record := filepath.Join(dirs.task(sum.ID), a.ID+".json")
	repair := atomicfile.FailWrites(record, syscall.EIO)
	t.Cleanup(repair)
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "x", RequestID: mustUUID(t), Attachments: []string{a.ID}}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("prompt = %+v, %v", sub, err)
	}
	m.sweepUploads()
	if u := m.readUploads(dirs.task(sum.ID))[a.ID]; u == nil || !u.UsedAt.IsZero() {
		t.Fatalf("record after a failed write = %+v", u)
	}
	repair()
	m.sweepUploads()
	if u := m.readUploads(dirs.task(sum.ID))[a.ID]; u == nil || u.UsedAt.IsZero() {
		t.Fatalf("record after the sweep = %+v", u)
	}
	// Written, it is not written again.
	noErr(t, m.store.Records().Delete(record))
	m.sweepUploads()
	if _, err := m.store.Records().Read(record); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a saved record was written again: %v", err)
	}
}

// A named copy's file name fits a directory entry however many bytes its
// characters take, and keeps its extension.
func TestNamedCopyOfALongNameFits(t *testing.T) {
	t.Parallel()
	m, _, sum, conv, _ := uploadTask(t, "docs")
	name := strings.Repeat("漢", maxNameRunes-4) + ".bin"
	a := mustUpload(t, m, sum.ID, name, []byte{0, 1, 2})
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "read it", RequestID: mustUUID(t), Attachments: []string{a.ID}}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("prompt = %+v, %v", sub, err)
	}
	prompts := conv.Prompts()
	if len(prompts) != 1 || len(prompts[0].Attachments) != 1 {
		t.Fatalf("prompts = %+v", prompts)
	}
	path := prompts[0].Attachments[0].Path
	// 255 bytes less ".bin" is not a whole number of 3-byte characters.
	if base := filepath.Base(path); base != strings.Repeat("漢", 83)+".bin" {
		t.Fatalf("named copy = %q (%d bytes)", base, len(base))
	}
	if data, err := os.ReadFile(path); err != nil || !bytes.Equal(data, []byte{0, 1, 2}) {
		t.Fatalf("named copy holds %v, %v", data, err)
	}
	// A suffix added to a full name fits too, and an "extension" that is most
	// of the name is not kept.
	long := strings.Repeat("a", maxFileNameBytes)
	if got := clipFileName(long + ".pdf"); got != long[:maxFileNameBytes-4]+".pdf" {
		t.Fatalf("clipped PDF name = %q", got)
	}
	if got := clipFileName("a." + long); got != "a."+long[:maxFileNameBytes-2] {
		t.Fatalf("clipped name without a real extension = %q", got)
	}
}
