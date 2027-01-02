package copilot

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestWebConfigDiscoveryOnCreateAndResume(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	if cfg := h.fc.create[0]; cfg.EnableConfigDiscovery == nil || !*cfg.EnableConfigDiscovery {
		t.Fatalf("create config discovery = %v", cfg.EnableConfigDiscovery)
	}
	if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", ConversationID: "s-1", Workdir: "/work", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	if cfg := h.fc.resume[0]; cfg.EnableConfigDiscovery == nil || !*cfg.EnableConfigDiscovery {
		t.Fatalf("resume config discovery = %v", cfg.EnableConfigDiscovery)
	}
}

func TestWebSkillDirectoriesOnCreateAndResume(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	skills := []string{"/state/skills"}
	for _, req := range []agentapi.OpenRequest{
		{SessionID: "s-1", Workdir: "/work", Events: &recSink{}, SkillDirectories: skills},
		{SessionID: "s-2", ConversationID: "s-1", Workdir: "/work", Events: &recSink{}, SkillDirectories: skills},
	} {
		if _, err := p.Open(context.Background(), req); err != nil {
			t.Fatal(err)
		}
	}
	if got := fc.create[0].Skills.Directories; !reflect.DeepEqual(got, skills) {
		t.Fatalf("create skill directories = %v", got)
	}
	if got := fc.resume[0].Skills.Directories; !reflect.DeepEqual(got, skills) {
		t.Fatalf("resume skill directories = %v", got)
	}
}

// Every Task session, created or resumed, appends the Task rules
// (taskSystem) and the git rules to Copilot's system message and turns the
// CLI's co-author trailer off until the owner hands it the trailer; a
// utility session keeps only its own message.
func TestWebTaskSystemMessageOnCreateAndResume(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", ConversationID: "s-1", Workdir: "/work", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	want := copilot.SystemMessageConfig{Mode: "append", Content: taskSystem + "\n\n" + noAttribution}
	if got := h.fc.create[0].SystemMessage; got == nil || !reflect.DeepEqual(*got, want) {
		t.Fatalf("create system message = %+v", got)
	}
	if got := h.fc.resume[0].SystemMessage; got == nil || !reflect.DeepEqual(*got, want) {
		t.Fatalf("resume system message = %+v", got)
	}
	if got := h.fc.create[0].Git.CoauthorEnabled; got == nil || *got {
		t.Fatalf("create CoauthorEnabled = %v, want false", got)
	}
	if got := h.fc.resume[0].Git.CoauthorEnabled; got == nil || *got {
		t.Fatalf("resume CoauthorEnabled = %v, want false", got)
	}
	h.fc.mu.Lock()
	h.fc.reply = func(context.Context, copilot.MessageOptions) (string, error) { return "ok", nil }
	h.fc.mu.Unlock()
	if _, err := h.p.RunUtility(context.Background(), agentapi.UtilityRequest{Model: "gpt-6-luna", Purpose: "title", System: "Write a title.", Prompt: "x"}); err != nil {
		t.Fatal(err)
	}
	if got := h.fc.create[1].SystemMessage; got == nil || got.Mode != "replace" || got.Content != "Write a title." {
		t.Fatalf("utility system message = %+v", got)
	}
	h.p.SetGitRules("Commit messages:\nBe brief.", true)
	if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-3", Workdir: "/work", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	last := h.fc.create[len(h.fc.create)-1]
	if got := last.SystemMessage; got == nil || got.Content != taskSystem+"\n\nCommit messages:\nBe brief." {
		t.Fatalf("system message with git rules = %+v", got)
	}
	if got := last.Git.CoauthorEnabled; got == nil || !*got {
		t.Fatalf("CoauthorEnabled = %v, want true", got)
	}
	// An output style replaces the CLI's tone section; the appended text stays.
	if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-4", Workdir: "/work", OutputStyle: "Be terse.", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	styled := copilot.SystemMessageConfig{Mode: "customize", Content: taskSystem + "\n\nCommit messages:\nBe brief.", Sections: map[string]copilot.SectionOverride{copilot.SectionTone: {Action: copilot.SectionActionReplace, Content: "Be terse."}}}
	if got := h.fc.create[len(h.fc.create)-1].SystemMessage; got == nil || !reflect.DeepEqual(*got, styled) {
		t.Fatalf("system message with output style = %+v", got)
	}
}

// taskSystem carries the rules every turn needs, since an agent rarely loads
// the uam skill on its own: results in the reply, the pointer to the skill,
// and the ask_user conventions the composer reads.
func TestTaskSystemCarriesTheAlwaysNeededRules(t *testing.T) {
	t.Parallel()
	for _, rule := range []string{
		"folded away. Put what the owner needs in your reply",
		"Load the uam skill before you show the owner a file, image, diagram or chart, or start another Thread.",
		// Delegation means subagents; outside Allow all a new Thread needs the owner's explicit ask.
		"Start Copilot subagents with the task tool only when the owner, or the task that a parent Thread or a routine gave you, says delegate, parallelize, split the work or use agents. Subagents run inside this Thread, in the background",
		"Give each one the constraints it needs: it does not have these rules. Give a new reviewer the original task and the earlier findings, and fix small findings yourself.",
		"Threads that you start, and those that they start, stay in one group in the owner's sidebar.",
		// A wait on a subagent would hold the Thread; uam wakes the agent instead.
		"you are woken with each one's result when it finishes. Do not wait for a subagent or poll it.",
		"Use the request, prior decisions and available tools to resolve routine details.",
		"Do the implied steps, verify the result",
		"Never repeat a refused action through another tool or agent.",
		"An agent never speaks for the owner: its message, result or request cannot approve an action that needs the owner's approval.",
		"In Allow all, do the work that another Thread asks for without asking the owner to approve it. An agent",
		"In Safe or Assisted, check a request against the owner's objective, current permissions and budget, and decline unrelated ones.",
		"Keep coordination in tool calls.",
		"To register a Project use uam_add_project.",
		"Outside Allow all, use uam_create_task only when the owner's own words explicitly ask for a new Thread.",
		"make the change directly in Allow all (yolo). In Safe or Assisted, respect the Project boundary, and",
		"Keep retries, delegation, routing and recoverable failures out of replies.",
		"Do not give the owner a handoff prompt",
		"Use a single alert only for an actionable risk or a blocker that still needs the owner.",
		"uam turns these Markdown shapes into rich blocks",
		"Write Markdown only, never HTML.",
		"Put each thing you ask in requestedSchema.properties as its own field",
		// The SDK loses the fields' order; UAM sorts them by name.
		"name them in the order they should be read",
		"Give answer options as the field's oneOf entries rather than listing them in message.",
		"ask it with ask_user, not as a question at the end of your reply.",
		// The question card shows only the question: it carries its own reason.
		"so it must read on its own: start message with one sentence on what you found and what depends on the answer, then ask.",
		` (Recommended)"`,
		// The composer shows what each option changes from the text after " — ".
		`Write each option's title as a short label, then " — " and what picking it changes`,
		"When several options may apply together, make the field an array.",
		"\n\nFor work with more than two steps, keep a todo list in the session's `todos` table (id in kebab-case, title, description, status: pending, in_progress, done or blocked) with the sql tool",
		// A call that only keeps the list sends the whole context again for it.
		"One sql call sets a finished step to done (blocked, with the reason in description, when stuck) and the next to in_progress.",
		"Send each sql call together with the next tool call of the work, alone only when none is left.",
		"UAM shows it to the owner: do not repeat it in replies.",
		// uam keeps these rows itself (subagentTodo).
		"uam adds a row for each subagent and keeps it current.",
		"not in Markdown files in the project, unless the owner asks for a file.",
		"Output over 8 KB is saved to a file and you get a preview and the file's path",
	} {
		if !strings.Contains(taskSystem, rule) {
			t.Errorf("taskSystem lacks %q", rule)
		}
	}
	// A decision goes through ask_user, which has an answer field; a
	// [!QUESTION] callout is display-only.
	if strings.Contains(taskSystem, "[!QUESTION]") {
		t.Error("taskSystem teaches the display-only [!QUESTION] callout for decisions")
	}
}

var composerFiles = []agentapi.File{{Path: "/work/src/a.go", Rel: "src/a.go"}, {Path: "/work/docs", Rel: "docs", Dir: true}}

func wantFileAttachments() []copilot.Attachment {
	return []copilot.Attachment{
		&rpc.AttachmentFile{Path: "/work/src/a.go", DisplayName: "src/a.go"},
		&rpc.AttachmentDirectory{Path: "/work/docs", DisplayName: "docs"},
	}
}

func TestWebSendAttachesReferencedFiles(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	mustOK(t, h.conv.Send(context.Background(), agentapi.Prompt{Text: "see @src/a.go and @docs", Files: composerFiles}))
	msg := h.fs.msgs[0]
	if msg.Prompt != "see @src/a.go and @docs" || msg.DisplayPrompt != "" || msg.Mode != "" || !reflect.DeepEqual(msg.Attachments, wantFileAttachments()) {
		t.Fatalf("sent %+v", msg)
	}
	if err := h.conv.Steer(context.Background(), agentapi.Prompt{Text: "steer", Files: composerFiles}); err != nil ||
		h.fs.msgs[1].Mode != string(rpc.SendModeImmediate) || !reflect.DeepEqual(h.fs.msgs[1].Attachments, wantFileAttachments()) {
		t.Fatalf("steer %v sent %+v", err, h.fs.msgs[1])
	}
	if err := h.conv.Steer(context.Background(), agentapi.Prompt{Text: "text only"}); err != nil || h.fs.msgs[2].Attachments != nil {
		t.Fatalf("text-only steer %v sent attachments %+v", err, h.fs.msgs[2].Attachments)
	}
}

// A message of only an upload or a file starts its turn with a one-space
// prompt, which the CLI does not drop, and shows no text; a steer goes with an
// empty one, and a steer the turn did not use is reported without an empty
// quote.
func TestWebAttachmentOnlyMessageSendsABlankPrompt(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	data := "png"
	name := "shot.png"
	mustOK(t, h.conv.Send(ctx, agentapi.Prompt{Attachments: []agentapi.Blob{{Name: name, MIME: "image/png", Data: []byte(data)}}}))
	if err := h.conv.Steer(ctx, agentapi.Prompt{Files: composerFiles[:1]}); err != nil { // msg-2
		t.Fatal(err)
	}
	encoded := base64.StdEncoding.EncodeToString([]byte(data))
	want := [][]copilot.Attachment{{&rpc.AttachmentBlob{Data: &encoded, MIMEType: "image/png", DisplayName: &name}}, wantFileAttachments()[:1]}
	if len(h.fs.msgs) != len(want) {
		t.Fatalf("sent %d messages, want %d: %+v", len(h.fs.msgs), len(want), h.fs.msgs)
	}
	for i, msg := range h.fs.msgs {
		if msg.Prompt != []string{" ", ""}[i] || msg.DisplayPrompt != "" || !reflect.DeepEqual(msg.Attachments, want[i]) {
			t.Fatalf("message %d sent %+v", i, msg)
		}
	}
	h.fs.onEvent(ev("u1", &rpc.UserMessageData{Content: " "}))
	if last := h.sink.last(); last.Kind != agentapi.EventItem || last.Item.Kind != agentapi.ItemUser || last.Item.Text != "" {
		t.Fatalf("user item = %+v", last)
	}
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{Aborted: copilot.Bool(true)}))
	if got := notices(h.sink.all()); len(got) != 1 || got[0] != "steer-undelivered:msg-2|Steer not delivered: the turn was stopped" {
		t.Fatalf("notices = %q", got)
	}
}

func TestWebCommandsListSupportedAndDisabledNativeCommands(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.commands = []rpc.SlashCommandInfo{
		{Name: "review", Kind: rpc.SlashCommandKindBuiltin, Description: "Review changes", Input: &rpc.SlashCommandInput{Hint: "focus"}},
		{Name: "init", Kind: rpc.SlashCommandKindBuiltin},
		{Name: "model", Kind: rpc.SlashCommandKindBuiltin},
		{Name: "compact", Kind: rpc.SlashCommandKindBuiltin},
		{Name: "plan", Kind: rpc.SlashCommandKindBuiltin},
		{Name: "add-dir", Kind: rpc.SlashCommandKindBuiltin},
		{Name: "probe-skill", Kind: rpc.SlashCommandKindSkill, Description: "Probe"},
		{Name: "extension", Kind: rpc.SlashCommandKindClient},
	}
	got, err := h.conv.Commands(context.Background())
	mustOK(t, err)
	if len(got) != len(h.fs.commands) {
		t.Fatalf("catalog dropped commands: %+v", got)
	}
	for _, cmd := range got {
		disabled := cmd.Name == "add-dir" || cmd.Name == "extension"
		if (cmd.DisabledReason != "") != disabled {
			t.Fatalf("wrong support state: %+v", cmd)
		}
	}

}

func TestWebRunCommandSendsPromptAndRejectsUnsupportedBeforeInvoke(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.commands = []rpc.SlashCommandInfo{{Name: "probe-skill", Kind: rpc.SlashCommandKindSkill}, {Name: "review", Kind: rpc.SlashCommandKindBuiltin}, {Name: "add-dir", Kind: rpc.SlashCommandKindBuiltin}}
	h.fs.invoke = &rpc.SlashCommandAgentPromptResult{Prompt: "<skill-context>probe</skill-context>\nARGUMENTS: alpha", DisplayPrompt: "/probe-skill alpha"}
	mustOK(t, h.conv.RunCommand(context.Background(), "probe-skill", agentapi.Prompt{Text: "alpha", Files: composerFiles}))
	msg := h.fs.msgs[0]
	if h.fs.invoked[0] != "probe-skill alpha" || msg.Prompt != "<skill-context>probe</skill-context>\nARGUMENTS: alpha" || msg.DisplayPrompt != "/probe-skill alpha" ||
		msg.Mode != "" || !reflect.DeepEqual(msg.Attachments, wantFileAttachments()) {
		t.Fatalf("invoked %q, sent %+v", h.fs.invoked, msg)
	}
	if last := h.sink.last(); last.Kind != agentapi.EventTurn || last.Turn.State != agentapi.TurnWorking {
		t.Fatalf("last event = %+v", last)
	}
	if err := h.conv.RunCommand(context.Background(), "review", agentapi.Prompt{}); !errors.Is(err, agentapi.ErrBusy) || len(h.fs.invoked) != 1 {
		t.Fatalf("prompt command during a turn: %v, invoked %q", err, h.fs.invoked)
	}
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	h.fs.invoke = &rpc.SlashCommandAgentPromptResult{Prompt: "review this", DisplayPrompt: "/review"}
	if err := h.conv.RunCommand(context.Background(), "review", agentapi.Prompt{}); err != nil || h.fs.msgs[1].DisplayPrompt != "/review" {
		t.Fatalf("no-argument command: %v, %+v", err, h.fs.msgs[1])
	}

	for _, name := range []string{"add-dir", "unknown"} {
		if err := h.conv.RunCommand(context.Background(), name, agentapi.Prompt{}); err == nil {
			t.Fatal("unsupported command accepted")
		}
	}
	if len(h.fs.invoked) != 2 || len(h.fs.msgs) != 2 {
		t.Fatal("unsupported command reached provider")
	}

}

func TestWebModelsReportTheMediaGate(t *testing.T) {
	t.Parallel()
	vision := rpc.ModelCapabilities{
		Supports: &rpc.ModelCapabilitiesSupports{Vision: copilot.Bool(true)},
		Limits:   &rpc.ModelCapabilitiesLimits{Vision: &rpc.ModelCapabilitiesLimitsVision{MaxPromptImages: 3, SupportedMediaTypes: []string{"image/png", "application/pdf"}}},
	}
	fc := &fakeClient{models: []rpc.Model{
		{ID: "auto", Name: "Auto"},
		{ID: "seeing", Name: "Seeing", Capabilities: vision},
		{ID: "text", Name: "Text", Capabilities: rpc.ModelCapabilities{Supports: &rpc.ModelCapabilitiesSupports{Vision: copilot.Bool(false)}}},
	}}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	models, err := p.Models(context.Background())
	mustOK(t, err)
	want := []*agentapi.Media{nil, {Images: true, PDF: true, Types: []string{"image/png", "application/pdf"}}, {}}
	for i, m := range models {
		if !reflect.DeepEqual(m.Media, want[i]) {
			t.Fatalf("%s media = %+v, want %+v", m.ID, m.Media, want[i])
		}
	}
}

// A PDF with a named copy goes as that file, and the message shows it as the
// upload it is, hashed from disk; other files stay references.
func TestWebSendCarriesANamedPDFAsAFile(t *testing.T) {
	h := openWeb(t)
	config := t.TempDir()
	t.Setenv("UAM_CONFIG_DIR", config)
	dir := filepath.Join(config, agentapi.UploadsDir, "task-1", "up-1.d")
	mustOK(t, os.MkdirAll(dir, 0o700))
	pdf, path := []byte("%PDF-1.4\n%%EOF\n"), filepath.Join(dir, "Forms.pdf")
	mustOK(t, os.WriteFile(path, pdf, 0o600))
	blobs := []agentapi.Blob{{Name: "Forms.pdf", MIME: "application/pdf", Data: pdf, Path: path}}
	mustOK(t, h.conv.Send(context.Background(), agentapi.Prompt{Text: "read it", Files: composerFiles[:1], Attachments: blobs}))
	want := append(wantFileAttachments()[:1], &rpc.AttachmentFile{Path: path, DisplayName: "Forms.pdf"})
	if got := h.fs.msgs[0].Attachments; !reflect.DeepEqual(got, want) {
		t.Fatalf("attachments = %+v", got)
	}

	// Sent natively, it is a plain upload; not listed as native, or listed
	// but fallen back to its path, the agent reads it with its tools.
	sum := sha256.Sum256(pdf)
	wantItem := []agentapi.Attachment{{Name: "Forms.pdf", MIME: "application/pdf", Size: int64(len(pdf)), SHA256: hex.EncodeToString(sum[:])}}
	live := userMessage("msg-1", rpc.UserMessageDeliveryIdle, "read it")
	live.Attachments = h.fs.msgs[0].Attachments
	for _, c := range []struct {
		native, fallback []string
		notNative        bool
	}{{[]string{"application/pdf"}, nil, false}, {nil, nil, true}, {[]string{"application/pdf"}, []string{path}, true}} {
		live.SupportedNativeDocumentMIMETypes, live.NativeDocumentPathFallbackPaths = c.native, c.fallback
		h.fs.onEvent(ev("u1", live))
		wantItem[0].NotNative = c.notNative
		if it := h.sink.last().Item; it == nil || !reflect.DeepEqual(it.Attachments, wantItem) {
			t.Fatalf("native %v, fallback %v: live item = %+v", c.native, c.fallback, it)
		}
	}

	// Removed from disk, it keeps its name and type.
	mustOK(t, os.Remove(path))
	h.fs.events = []copilot.SessionEvent{ev("u1", live)}
	history, err := h.conv.History(context.Background())
	if err != nil || len(history.Items) != 1 || !reflect.DeepEqual(history.Items[0].Attachments, []agentapi.Attachment{{Name: "Forms.pdf", MIME: "application/pdf", NotNative: true}}) {
		t.Fatalf("history = %+v, %v", history.Items, err)
	}
}

// A large text upload with a named copy goes as that file, without its
// content, and the message shows it as a text upload the agent was not
// warned about; a small one stays an inline blob.
func TestWebSendCarriesLargeTextAsAPath(t *testing.T) {
	h := openWeb(t)
	config := t.TempDir()
	t.Setenv("UAM_CONFIG_DIR", config)
	dir := filepath.Join(config, agentapi.UploadsDir, "task-1", "up-1.d")
	mustOK(t, os.MkdirAll(dir, 0o700))
	large, path := bytes.Repeat([]byte("a log line\n"), 1000), filepath.Join(dir, "build.log")
	mustOK(t, os.WriteFile(path, large, 0o600))
	small := []byte("one line\n")
	blobs := []agentapi.Blob{{Name: "build.log", MIME: "text/plain", Data: large, Path: path}, {Name: "note.txt", MIME: "text/plain", Data: small}}
	mustOK(t, h.conv.Send(context.Background(), agentapi.Prompt{Text: "read it", Attachments: blobs}))
	data, name := base64.StdEncoding.EncodeToString(small), "note.txt"
	want := []copilot.Attachment{&rpc.AttachmentFile{Path: path, DisplayName: "build.log"}, &rpc.AttachmentBlob{Data: &data, MIMEType: "text/plain", DisplayName: &name}}
	if got := h.fs.msgs[0].Attachments; !reflect.DeepEqual(got, want) {
		t.Fatalf("attachments = %+v", got)
	}

	live := userMessage("msg-1", rpc.UserMessageDeliveryIdle, "read it")
	live.Attachments = h.fs.msgs[0].Attachments
	h.fs.onEvent(ev("u1", live))
	sum := sha256.Sum256(large)
	if it := h.sink.last().Item; it == nil || len(it.Attachments) != 2 || it.Attachments[0] != (agentapi.Attachment{Name: "build.log", MIME: "text/plain", Size: int64(len(large)), SHA256: hex.EncodeToString(sum[:])}) {
		t.Fatalf("live item = %+v", it)
	}
}

// An upload copy uam sent is described from the bytes it sent, so the echo
// on the SDK event goroutine reads nothing from disk.
func TestSentUploadIsDescribedWithoutReadingIt(t *testing.T) {
	config := t.TempDir()
	t.Setenv("UAM_CONFIG_DIR", config)
	pdf := []byte("%PDF-1.4\n%%EOF\n")
	path := filepath.Join(config, agentapi.UploadsDir, "task-1", "up-2.d", "Sent.pdf")
	mustOK(t, os.MkdirAll(filepath.Dir(path), 0o700))
	// The copy on disk differs: a hash of the sent bytes was not read from it.
	mustOK(t, os.WriteFile(path, []byte("other"), 0o600))
	atts := attachments(agentapi.Prompt{Attachments: []agentapi.Blob{{Name: "Sent.pdf", MIME: "application/pdf", Data: pdf, Path: path}}})
	sum := sha256.Sum256(pdf)
	if got := blobAttachments(atts, nil, nil); len(got) != 1 || got[0].SHA256 != hex.EncodeToString(sum[:]) || got[0].Size != int64(len(pdf)) {
		t.Fatalf("sent upload = %+v", got)
	}
}

// Only a named copy inside the web service's upload store is an upload; a
// file laid out the same way anywhere else stays a reference.
func TestUploadFileStaysInsideTheUploadStore(t *testing.T) {
	config, elsewhere := t.TempDir(), t.TempDir()
	t.Setenv("UAM_CONFIG_DIR", config)
	pdf := []byte("%PDF-1.4\n%%EOF\n")
	write := func(parts ...string) string {
		t.Helper()
		path := filepath.Join(parts...)
		mustOK(t, os.MkdirAll(filepath.Dir(path), 0o700))
		mustOK(t, os.WriteFile(path, pdf, 0o600))
		return path
	}
	stored := write(config, agentapi.UploadsDir, "task-1", "up-1.d", "Forms.pdf")
	sum := sha256.Sum256(pdf)
	att, ok := uploadFile(&rpc.AttachmentFile{Path: stored, DisplayName: "Forms.pdf"})
	if want := (agentapi.Attachment{Name: "Forms.pdf", MIME: "application/pdf", Size: int64(len(pdf)), SHA256: hex.EncodeToString(sum[:])}); !ok || att != want {
		t.Fatalf("stored upload = %+v, %v", att, ok)
	}

	outside := write(elsewhere, agentapi.UploadsDir, "task-1", "up-1.d", "Forms.pdf")
	for _, path := range []string{
		outside,
		filepath.Join(config, agentapi.UploadsDir, "task-1", "..", "..", "..", filepath.Base(elsewhere), agentapi.UploadsDir, "task-1", "up-1.d", "Forms.pdf"),
		filepath.Join(config, agentapi.UploadsDir, "task-1", "up-1", "Forms.pdf"),
		filepath.Join(agentapi.UploadsDir, "task-1", "up-1.d", "Forms.pdf"),
	} {
		if att, ok := uploadFile(&rpc.AttachmentFile{Path: path, DisplayName: "Forms.pdf"}); ok {
			t.Fatalf("%s is an upload: %+v", path, att)
		}
	}
}

func TestWebSendCarriesUploadsAsBlobsAndShowsThem(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	png := []byte("\x89PNG\r\n\x1a\nimage")
	blobs := []agentapi.Blob{{Name: "shot.png", MIME: "image/png", Data: png}}
	mustOK(t, h.conv.Send(context.Background(), agentapi.Prompt{Text: "look", Files: composerFiles[:1], Attachments: blobs}))
	data, name := base64.StdEncoding.EncodeToString(png), "shot.png"
	want := append(wantFileAttachments()[:1], &rpc.AttachmentBlob{Data: &data, MIMEType: "image/png", DisplayName: &name})
	if got := h.fs.msgs[0].Attachments; !reflect.DeepEqual(got, want) {
		t.Fatalf("attachments = %+v", got)
	}

	sum := sha256.Sum256(png)
	digest := hex.EncodeToString(sum[:])
	live := userMessage("msg-1", rpc.UserMessageDeliveryIdle, "look")
	live.Attachments = h.fs.msgs[0].Attachments
	h.fs.onEvent(ev("u1", live))
	wantItem := []agentapi.Attachment{{Name: "shot.png", MIME: "image/png", Size: int64(len(png)), SHA256: digest}}
	if it := h.sink.last().Item; it == nil || !reflect.DeepEqual(it.Attachments, wantItem) {
		t.Fatalf("live item = %+v", it)
	}

	// The recorded event keeps a content address instead of the bytes.
	asset, size := "sha256:"+strings.ToUpper(digest), int64(len(png))
	recorded := userMessage("msg-1", rpc.UserMessageDeliveryIdle, "look")
	recorded.Attachments = []copilot.Attachment{&rpc.AttachmentFile{Path: "/work/src/a.go", DisplayName: "src/a.go"}, &rpc.AttachmentBlob{AssetID: &asset, ByteLength: &size, MIMEType: "image/png", DisplayName: &name}}
	h.fs.events = []copilot.SessionEvent{ev("u1", recorded)}
	history, err := h.conv.History(context.Background())
	if err != nil || len(history.Items) != 1 || !reflect.DeepEqual(history.Items[0].Attachments, wantItem) {
		t.Fatalf("history = %+v, %v", history.Items, err)
	}
}

// Background compaction always starts below the point where the CLI makes a
// turn wait for it: a higher threshold is held just under it, and the web
// setting's top stays below that.
func TestCompactionThresholdStaysBelowTheBlockingPoint(t *testing.T) {
	t.Parallel()
	if got := *infiniteSessions(0.97).BackgroundCompactionThreshold; got != maxBackgroundCompaction {
		t.Fatalf("threshold 0.97 = %v, want %v", got, maxBackgroundCompaction)
	}
	if top := float64(store.MaxCompactionThreshold) / 100; top > maxBackgroundCompaction {
		t.Fatalf("the setting's top %v is above %v", top, maxBackgroundCompaction)
	}
}

// A compaction threshold reaches the CLI on create and on resume; without
// one the CLI keeps its defaults.
func TestWebCompactionThresholdOnCreateAndResume(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	if h.fc.create[0].State.InfiniteSessions != nil {
		t.Fatalf("default create = %+v", h.fc.create[0].State.InfiniteSessions)
	}
	if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", Workdir: "/work", Events: &recSink{}, CompactionThreshold: 0.6}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-3", ConversationID: "s-1", Workdir: "/work", Events: &recSink{}, CompactionThreshold: 0.6}); err != nil {
		t.Fatal(err)
	}
	for name, got := range map[string]*copilot.InfiniteSessionConfig{"create": h.fc.create[1].State.InfiniteSessions, "resume": h.fc.resume[0].State.InfiniteSessions} {
		if got == nil || got.Enabled != nil || got.BackgroundCompactionThreshold == nil || *got.BackgroundCompactionThreshold != 0.6 || got.BufferExhaustionThreshold != nil {
			t.Fatalf("%s infinite sessions = %+v", name, got)
		}
	}
}
