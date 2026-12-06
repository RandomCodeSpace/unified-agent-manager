package copilot

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func (s *fakeSession) ReadTaskOutput(ctx context.Context, id, cursor string, waitMs int32) (*rpc.TasksReadOutputResult, error) {
	return s.readOutput(ctx, id, cursor, waitMs)
}

// shellLog answers reads of text the way CLI 1.0.108 does: a byte-offset
// cursor, at most perRead bytes a read ending at a line break, and the exit
// once a read of an ended shell reaches the end.
func shellLog(text *string, ended *bool, perRead int, reads *[]string) func(_ context.Context, id, cursor string, _ int32) (*rpc.TasksReadOutputResult, error) {
	return func(_ context.Context, id, cursor string, _ int32) (*rpc.TasksReadOutputResult, error) {
		*reads = append(*reads, id+"@"+cursor)
		at := len(strings.TrimPrefix(cursor, "at:"))
		if cursor != "" && !strings.HasPrefix(cursor, "at:") || at > len(*text) {
			return nil, rejectedError{errors.New("JSON-RPC Error -32602: invalid tasks.readOutput cursor")}
		}
		end := len(*text)
		if at+perRead < end {
			end = at + strings.LastIndexByte((*text)[at:at+perRead], '\n') + 1
		}
		res := &rpc.TasksReadOutputResult{Text: (*text)[at:end], Cursor: "at:" + strings.Repeat("x", end)}
		if *ended && end == len(*text) {
			res.Exit = &rpc.TaskShellOutputExit{Status: rpc.TaskStatusCompleted}
		}
		return res, nil
	}
}

func TestWebBackgroundOutputReadsInBoundedChunks(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	reader := h.conv.(agentapi.BackgroundOutputReader)
	ctx := context.Background()
	// 36 KB of 12-byte lines with control sequences, read 20 KB at a time by the CLI.
	text := strings.Repeat("\x1b[31mé\x1b[0m\n", 3000)
	ended := false
	var reads []string
	h.fs.readOutput = shellLog(&text, &ended, 20000, &reads)

	var got strings.Builder
	cursor, calls := "", 0
	for {
		out, err := reader.ReadBackgroundOutput(ctx, "server", cursor)
		if err != nil {
			t.Fatal(err)
		}
		calls++
		if len(out.Text) > backgroundOutputCap || !utf8.ValidString(out.Text) || strings.ContainsRune(out.Text, '\x1b') {
			t.Fatalf("chunk %d: %d bytes, unsafe or over the cap", calls, len(out.Text))
		}
		if out.Text != "" && !strings.HasSuffix(out.Text, "\n") {
			t.Fatalf("chunk %d ends inside a line: %q", calls, out.Text[len(out.Text)-8:])
		}
		if out.Done {
			t.Fatal("a running shell's output reported done")
		}
		got.WriteString(out.Text)
		cursor = out.Cursor
		if !out.More && out.Text == "" {
			break
		}
		if calls > 60 {
			t.Fatal("the cursor does not advance")
		}
	}
	if want := strings.Repeat("é\n", 3000); got.String() != want {
		t.Fatalf("read %d bytes, want %d", got.Len(), len(want))
	}
	if reads[0] != "server@" {
		t.Fatalf("first read = %q, want the start of server's output", reads[0])
	}

	// The shell prints once more and ends: the next read has the new text, the one after says done.
	text += "last\n"
	ended = true
	out, err := reader.ReadBackgroundOutput(ctx, "server", cursor)
	if err != nil || out.Text != "last\n" || out.More {
		t.Fatalf("after more output = %+v, %v", out, err)
	}
	if out, err = reader.ReadBackgroundOutput(ctx, "server", out.Cursor); err != nil || !out.Done || out.Text != "" || out.More {
		t.Fatalf("at the end = %+v, %v", out, err)
	}
}

func TestWebBackgroundOutputFailures(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	reader := h.conv.(agentapi.BackgroundOutputReader)
	ctx := context.Background()
	text, ended := "one\n", true
	var reads []string
	h.fs.readOutput = shellLog(&text, &ended, 100, &reads)
	// A cursor uam did not write, and one the CLI's log no longer reaches.
	for _, cursor := range []string{"nonsense", "-1:at:", "x:at:", "9:", "0:elsewhere"} {
		if _, err := reader.ReadBackgroundOutput(ctx, "server", cursor); !errors.Is(err, agentapi.ErrBackgroundOutputUnavailable) {
			t.Fatalf("cursor %q = %v, want unavailable", cursor, err)
		}
	}
	h.fs.readOutput = func(context.Context, string, string, int32) (*rpc.TasksReadOutputResult, error) {
		return nil, rejectedError{errors.New("JSON-RPC Error -32602: No detached shell task with id 'server'")}
	}
	if _, err := reader.ReadBackgroundOutput(ctx, "server", ""); !errors.Is(err, agentapi.ErrBackgroundOutputUnavailable) {
		t.Fatalf("refused read = %v, want unavailable", err)
	}
	h.fs.readOutput = func(context.Context, string, string, int32) (*rpc.TasksReadOutputResult, error) {
		return nil, errors.New("pipe \x1b[31mclosed")
	}
	if _, err := reader.ReadBackgroundOutput(ctx, "server", ""); err == nil || errors.Is(err, agentapi.ErrBackgroundOutputUnavailable) || strings.ContainsRune(err.Error(), '\x1b') {
		t.Fatalf("failed read = %v, want a plain error", err)
	}
	// The read holds no conversation lock: a blocked one leaves the conversation usable.
	entered, release := make(chan struct{}), make(chan struct{})
	h.fs.readOutput = func(context.Context, string, string, int32) (*rpc.TasksReadOutputResult, error) {
		close(entered)
		<-release
		return &rpc.TasksReadOutputResult{Cursor: "at:"}, nil
	}
	done := make(chan error, 1)
	go func() {
		_, err := reader.ReadBackgroundOutput(ctx, "server", "")
		done <- err
	}()
	<-entered
	if h.conv.(*conversation).isClosed() {
		t.Fatal("conversation closed")
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if err := h.conv.Close(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := reader.ReadBackgroundOutput(ctx, "server", ""); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("closed read = %v, want ErrClosed", err)
	}
}

// The CLI keeps readable output only for a detached shell, so the snapshot
// marks an attached one; a shell of another or unknown mode stays readable.
func TestWebBackgroundTasksMarkAttachedShellOutputUnreadable(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.setTasks(
		&rpc.TaskShellInfo{ID: "0", Command: "make test", AttachmentMode: rpc.TaskShellInfoAttachmentModeAttached, Status: rpc.TaskStatusRunning},
		&rpc.TaskShellInfo{ID: "1", Command: "sleep 120", AttachmentMode: rpc.TaskShellInfoAttachmentModeDetached, Status: rpc.TaskStatusRunning},
		&rpc.TaskShellInfo{ID: "2", Command: "true", Status: rpc.TaskStatusCompleted},
	)
	h.fs.onEvent(ev("background", &rpc.SessionBackgroundTasksChangedData{}))
	settleTasks(t, h, 1)
	got := h.sink.last().BackgroundTasks
	if got == nil || len(got.Tasks) != 3 || !got.Tasks[0].OutputUnreadable || got.Tasks[1].OutputUnreadable || got.Tasks[2].OutputUnreadable {
		t.Fatalf("background tasks = %+v", got)
	}
}

func TestWebBackgroundOutputJumpsToTheNewestChunk(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	reader := h.conv.(agentapi.BackgroundOutputReader)
	ctx := context.Background()
	var lines strings.Builder
	for i := range 10003 {
		fmt.Fprintf(&lines, "line %05d\n", i)
	}
	text, ended := lines.String(), false
	var reads []string
	h.fs.readOutput = shellLog(&text, &ended, 20000, &reads)

	first, err := reader.ReadBackgroundOutput(ctx, "server", "")
	if err != nil || !first.More {
		t.Fatalf("first read = %v, more %v", err, first.More)
	}
	reads = nil
	out, err := reader.ReadBackgroundOutput(ctx, "server", agentapi.BackgroundOutputLatest+first.Cursor)
	if err != nil {
		t.Fatal(err)
	}
	// The newest lines, whole, filling one chunk although the CLI's last read is short.
	if !strings.HasSuffix(text, out.Text) || !strings.HasPrefix(out.Text, "line ") || len(out.Text) > backgroundOutputCap || len(out.Text) <= backgroundOutputCap-11 {
		t.Fatalf("jump = %d bytes starting %q", len(out.Text), out.Text[:12])
	}
	if out.More || out.Done || len(reads) != 7 || reads[0] != "server@" {
		t.Fatalf("jump = more %v done %v after %d reads", out.More, out.Done, len(reads))
	}
	// It follows on from the end like any read.
	text += "next\n"
	ended = true
	if out, err = reader.ReadBackgroundOutput(ctx, "server", out.Cursor); err != nil || out.Text != "next\n" || !out.Done {
		t.Fatalf("after the jump = %+v, %v", out, err)
	}

	// One long line of an ended shell: the newest bytes, cut on a character.
	text = strings.Repeat("é", 9000)
	if out, err = reader.ReadBackgroundOutput(ctx, "server", agentapi.BackgroundOutputLatest); err != nil || !strings.HasSuffix(text, out.Text) || len(out.Text) != backgroundOutputCap || !out.Done {
		t.Fatalf("long line jump = %d bytes, done %v, %v", len(out.Text), out.Done, err)
	}
	// A failing read on the way is reported, not skipped over.
	h.fs.readOutput = func(_ context.Context, _, cursor string, _ int32) (*rpc.TasksReadOutputResult, error) {
		if cursor == "" {
			return &rpc.TasksReadOutputResult{Text: "one\n", Cursor: "at:x"}, nil
		}
		return nil, rejectedError{errors.New("JSON-RPC Error -32602: invalid tasks.readOutput cursor")}
	}
	if _, err := reader.ReadBackgroundOutput(ctx, "server", agentapi.BackgroundOutputLatest); !errors.Is(err, agentapi.ErrBackgroundOutputUnavailable) {
		t.Fatalf("failed jump = %v, want unavailable", err)
	}
}

// A shell that prints between any two reads is never caught up with: the jump
// stops at backgroundJumpLimit with the newest chunk it has, and the next
// read follows on from there.
func TestWebBackgroundOutputJumpStopsChasingAShellThatKeepsPrinting(t *testing.T) {
	limit := backgroundJumpLimit
	backgroundJumpLimit = 30 * time.Millisecond
	t.Cleanup(func() { backgroundJumpLimit = limit })
	h := openWeb(t)
	reader := h.conv.(agentapi.BackgroundOutputReader)
	text, ended := strings.Repeat("line\n", 4000), false
	var reads []string
	log := shellLog(&text, &ended, 20000, &reads)
	h.fs.readOutput = func(ctx context.Context, id, cursor string, waitMs int32) (*rpc.TasksReadOutputResult, error) {
		if cursor != "" && waitMs > int32(backgroundJumpLimit.Milliseconds()) {
			t.Fatalf("waitMs %d exceeds jump limit", waitMs)
		}
		if len(reads) > 2000 {
			return nil, errors.New("the jump is still reading")
		}
		time.Sleep(time.Millisecond)
		text += fmt.Sprintf("more %d\n", len(reads))
		return log(ctx, id, cursor, waitMs)
	}
	out, err := reader.ReadBackgroundOutput(context.Background(), "server", agentapi.BackgroundOutputLatest)
	if err != nil {
		t.Fatal(err)
	}
	if out.Text == "" || !strings.HasSuffix(text, out.Text) || len(out.Text) > backgroundOutputCap || out.More || out.Done || len(reads) < 2 {
		t.Fatalf("jump = %d bytes, more %v, done %v, after %d reads", len(out.Text), out.More, out.Done, len(reads))
	}
	next, err := reader.ReadBackgroundOutput(context.Background(), "server", out.Cursor)
	if want := fmt.Sprintf("more %d\n", len(reads)-1); err != nil || next.Text != want {
		t.Fatalf("after the jump = %+v, %v, want %q", next, err, want)
	}
}

func TestBackgroundOutputLongPollDeadlineAndCancellation(t *testing.T) {
	limit := backgroundJumpLimit
	backgroundJumpLimit = 100 * time.Millisecond
	t.Cleanup(func() { backgroundJumpLimit = limit })
	for _, callerCancels := range []bool{false, true} {
		t.Run(fmt.Sprintf("callerCancels=%v", callerCancels), func(t *testing.T) {
			h := openWeb(t)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			h.fs.readOutput = func(readCtx context.Context, _, cursor string, waitMs int32) (*rpc.TasksReadOutputResult, error) {
				if cursor == "" {
					if waitMs != 0 {
						t.Fatalf("initial read waitMs = %d", waitMs)
					}
					return &rpc.TasksReadOutputResult{Text: "one\n", Cursor: "next"}, nil
				}
				if _, ok := readCtx.Deadline(); !ok || cursor != "next" || waitMs <= 0 || time.Duration(waitMs)*time.Millisecond > backgroundJumpLimit {
					t.Fatalf("follow read cursor=%q waitMs=%d deadline set=%t", cursor, waitMs, ok)
				}
				if callerCancels {
					cancel()
				}
				<-readCtx.Done()
				return nil, readCtx.Err()
			}
			out, err := h.conv.(agentapi.BackgroundOutputReader).ReadBackgroundOutput(ctx, "server", agentapi.BackgroundOutputLatest)
			if callerCancels {
				if err == nil || !strings.Contains(err.Error(), context.Canceled.Error()) {
					t.Fatalf("canceled jump = %+v, %v", out, err)
				}
			} else if err != nil || out.Text != "one\n" || out.Cursor != "0:next" || out.Done || out.More {
				t.Fatalf("jump at deadline = %+v, %v", out, err)
			}
		})
	}
}
