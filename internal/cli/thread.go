package cli

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/google/uuid"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/adapter/copilot"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web"
)

const threadHelp = `uam thread — start and follow Threads from a script

  uam thread start --project <name|ID|folder> [options] <prompt>
      Start a Thread and print its ID and address. A prompt of - is read
      from standard input. What you do not give is as on the New thread page.
        --model <ID>          the model
        --effort <level>      the effort
        --mode <mode>         safe, assisted or allow-all
        --worktree            work in a new worktree
        --title <title>       the Thread's name
        --wait                wait for the end of the work
        --timeout <time>      with --wait: wait at most this long, such as 30m
        --json                print one JSON object
  uam thread list [--project <name|ID|folder>] [--state <state>] [--json]
      List the Threads, newest first.
  uam thread show <ID> [--json]
      Show the state, the number of changed files and the last reply.
  uam thread send <ID> <prompt|->
      Send a message. While the Thread works, it is steered or queued, as
      set in Settings.
  uam thread wait <ID>... [--timeout <time>]
      Wait until none of the Threads works any more. There is no time limit
      without --timeout. A restart of UAM does not end the wait.
  uam thread stop <ID>
      Stop the Thread's turn.

States: working, needs-answer, needs-permission, needs-sign-in, paused,
finished, failed, stopped, interrupted, idle, settled, archived.

Exit codes of start --wait and wait:
  0  finished
  1  failed or stopped
  2  needs a person: a question, a permission, a sign-in, a paused queue
  3  the time limit passed
  4  UAM does not run, or the call is wrong
With more than one Thread, 1 goes before 2, and 2 before 0. The other
commands use the same codes for what they asked UAM to do.`

// The states of a Thread in a script's words (stateOf). Settled and archived
// Threads are listed by their stage.
const (
	stateWorking     = "working"
	stateAnswer      = "needs-answer"
	statePermission  = "needs-permission"
	stateSignIn      = "needs-sign-in"
	statePaused      = "paused"
	stateFinished    = "finished"
	stateFailed      = "failed"
	stateStopped     = "stopped"
	stateInterrupted = "interrupted"
	stateIdle        = "idle"
)

var threadStates = []string{stateWorking, stateAnswer, statePermission, stateSignIn, statePaused, stateFinished, stateFailed, stateStopped, stateInterrupted, stateIdle, web.StageSettled, web.StageArchived}

// stillWorks is stateOf's code for a Thread that goes on by itself.
const stillWorks = -1

// stateOf is how s stands and the exit code a wait for it ends with. It
// follows the notices UAM sends: a turn that completed has finished once
// nothing it started runs and nothing waits to be sent.
func stateOf(s web.SessionSummary) (string, int) {
	// A queue that UAM sends by itself: a budget that is reached holds it.
	goesOn := s.Sending || s.Queued > 0 && !s.QueuePaused && (s.Budget == nil || !s.Budget.Reached) ||
		s.Budget != nil && s.Budget.WrappingUp // its last turn, which sums up
	switch s.State {
	case web.StateStarting, web.StateWorking:
		return stateWorking, stillWorks
	case web.StateAwaitingAnswer:
		return stateAnswer, exitPerson
	case web.StateAwaitingPermission:
		return statePermission, exitPerson
	}
	switch w := s.Waiting; {
	case w.Reason == "account":
		return stateSignIn, exitPerson
	case w.Ended != "": // the Thread it starts after did not finish
		return statePaused, exitPerson
	case w.Reason != "":
		return stateWorking, stillWorks
	}
	if goesOn || s.Retry != nil {
		return stateWorking, stillWorks
	}
	switch s.State {
	case web.StateFailed:
		if s.FailureKind == string(agentapi.ErrorAuthentication) {
			return stateSignIn, exitPerson
		}
		return stateFailed, exitFailed
	case web.StateInterrupted:
		return stateInterrupted, exitFailed
	case web.StateCancelled:
		return stateStopped, exitFailed
	}
	switch {
	case s.Queued > 0:
		return statePaused, exitPerson
	case s.SubagentsRunning > 0 || s.BackgroundTasksRunning > 0:
		return stateWorking, stillWorks
	case s.Denied != "":
		// The owner denied a request, and the turn ended over it.
		return stateStopped, exitFailed
	case s.State == web.StateCompleted:
		return stateFinished, 0
	}
	return stateIdle, 0
}

// threadInfo is a Thread as --json prints it.
type threadInfo struct {
	ID           string    `json:"id"`
	URL          string    `json:"url"`
	Title        string    `json:"title"`
	Project      string    `json:"project,omitempty"`
	State        string    `json:"state"`
	Detail       string    `json:"detail,omitempty"`
	ChangedFiles int       `json:"changed_files"`
	UpdatedAt    time.Time `json:"updated_at"`
	// Reply is the last reply; only show has it.
	Reply *string `json:"reply,omitempty"`
}

func (s *service) info(t web.SessionSummary, projects []web.Project) threadInfo {
	state, _ := stateOf(t)
	out := threadInfo{ID: t.ID, URL: s.state.ThreadURL(t.ID), Title: cmp.Or(t.Name, t.Title, "New thread"), State: cmp.Or(t.Stage, state), Detail: t.StateDetail, UpdatedAt: t.UpdatedAt}
	if i := slices.IndexFunc(projects, func(p web.Project) bool { return p.ID == t.ProjectID }); i >= 0 {
		out.Project = projects[i].Name
	}
	if t.Diff != nil {
		out.ChangedFiles = t.Diff.Files
	}
	return out
}

// runThread is `uam thread <command>`.
func runThread(ctx context.Context, args []string) error {
	err := threadCommand(ctx, args)
	if err == nil {
		return nil
	}
	if errors.Is(err, flag.ErrHelp) {
		fmt.Println(threadHelp)
		return nil
	}
	code := exitFailed
	var coded interface{ ExitCode() int }
	switch {
	case errors.As(err, &coded):
		code = coded.ExitCode()
	case errors.Is(err, context.DeadlineExceeded):
		code, err = exitTime, errors.New("the time limit passed")
	}
	if msg := err.Error(); msg != "" {
		fmt.Fprintf(os.Stderr, "uam: %s\n", displaytext.Sanitize(msg))
	}
	return &exitError{code: code, msg: err.Error()}
}

func threadCommand(ctx context.Context, args []string) error {
	name := ""
	if len(args) > 0 {
		name, args = args[0], args[1:]
	}
	switch name {
	case "start":
		return threadStart(ctx, args)
	case "list":
		return threadList(ctx, args)
	case "show":
		return threadShow(ctx, args)
	case "send":
		return threadSend(ctx, args)
	case "wait":
		return threadWait(ctx, args)
	case "stop":
		return threadStop(ctx, args)
	case "help", "-h", "-help", "--help":
		return flag.ErrHelp
	case "":
		return exitErrorf(exitCall, "uam thread needs a command; see uam thread --help")
	}
	return exitErrorf(exitCall, "unknown command %q; see uam thread --help", name)
}

// parseThread parses args, with flags before and after the positional ones,
// and returns the positional ones: at least lo, and at most hi unless hi is 0.
func parseThread(fs *flag.FlagSet, args []string, lo, hi int) ([]string, error) {
	fs.SetOutput(io.Discard)
	var given []string
	for {
		if err := fs.Parse(args); errors.Is(err, flag.ErrHelp) {
			return nil, err
		} else if err != nil {
			return nil, exitErrorf(exitCall, "%s: %v; see uam thread --help", fs.Name(), err)
		}
		if used := len(args) - fs.NArg(); fs.NArg() == 0 || used > 0 && args[used-1] == "--" {
			given = append(given, fs.Args()...)
			break
		}
		given, args = append(given, fs.Arg(0)), fs.Args()[1:]
	}
	if slices.Contains(given, "") {
		return nil, exitErrorf(exitCall, "%s: an argument is empty; see uam thread --help", fs.Name())
	}
	if len(given) < lo {
		return nil, exitErrorf(exitCall, "%s: too few arguments; see uam thread --help", fs.Name())
	}
	if hi > 0 && len(given) > hi {
		return nil, exitErrorf(exitCall, "%s: too many arguments; put the prompt in quotes, and see uam thread --help", fs.Name())
	}
	return given, nil
}

// refuseAgent refuses a command in the shell of an agent UAM runs. It stops
// accidents, such as an agent that starts Threads in a circle.
func refuseAgent(tool string) error {
	if os.Getenv(copilot.CLIOwnerEnv) == "" {
		return nil
	}
	return exitErrorf(exitCall, "this is the shell of an agent that UAM runs; %s", tool)
}

func printJSON(v any) error { return json.NewEncoder(os.Stdout).Encode(v) }

// readPrompt is the prompt arg, or standard input for "-".
func readPrompt(arg string) (string, error) {
	if arg == "-" {
		data, err := io.ReadAll(io.LimitReader(os.Stdin, web.MaxPromptBytes+1))
		if err != nil {
			return "", exitErrorf(exitCall, "read the prompt: %v", err)
		}
		arg = strings.TrimRight(string(data), "\r\n")
	}
	switch {
	case strings.TrimSpace(arg) == "":
		return "", exitErrorf(exitCall, "the prompt is empty")
	case len(arg) > web.MaxPromptBytes:
		return "", exitErrorf(exitCall, "the prompt is longer than %d KiB", web.MaxPromptBytes>>10)
	}
	return arg, nil
}

func (s *service) projects(ctx context.Context) ([]web.Project, error) {
	var out struct {
		Projects []web.Project `json:"projects"`
	}
	err := s.call(ctx, http.MethodGet, "api/projects", nil, &out)
	return out.Projects, err
}

// project finds the Project ref names by its ID, its folder or its name.
func findProject(projects []web.Project, ref string) (web.Project, error) {
	folder, err := filepath.Abs(ref)
	if err != nil {
		return web.Project{}, exitErrorf(exitCall, "%v", err)
	}
	if real, err := filepath.EvalSymlinks(folder); err == nil {
		folder = real
	}
	for _, is := range []func(p web.Project) bool{
		func(p web.Project) bool { return p.ID == ref },
		func(p web.Project) bool { return strings.EqualFold(p.Name, ref) },
		func(p web.Project) bool { return p.Dir == folder && !p.Scratch },
	} {
		var found []web.Project
		var ids []string
		for _, p := range projects {
			if is(p) {
				found, ids = append(found, p), append(ids, p.ID)
			}
		}
		switch len(found) {
		case 0:
		case 1:
			return found[0], nil
		default:
			return web.Project{}, exitErrorf(exitCall, "%d Projects have the name %q; use an ID: %s", len(found), ref, strings.Join(ids, ", "))
		}
	}
	return web.Project{}, exitErrorf(exitCall, "UAM has no Project with the name, ID or folder %q", ref)
}

// threadChoices are what start was given; an empty one is not.
type threadChoices struct{ model, effort, mode string }

// newThread is the create request for a Thread in project, with what c does
// not say as on the New thread page. note says when that page would, too.
func newThread(meta web.Meta, settings web.Settings, project web.Project, c threadChoices) (req web.CreateRequest, note string, err error) {
	d := web.NewThreadDefaults(meta.Providers, settings)
	var info web.ProviderInfo
	if i := slices.IndexFunc(meta.Providers, func(p web.ProviderInfo) bool { return p.Name == d.Provider }); i >= 0 {
		info = meta.Providers[i]
	}
	if c.model != "" {
		i := slices.IndexFunc(info.Models, func(m agentapi.Model) bool { return m.ID == c.model })
		if i < 0 {
			i = slices.IndexFunc(info.Models, func(m agentapi.Model) bool { return strings.EqualFold(m.Name, c.model) })
		}
		if i < 0 {
			ids := make([]string, len(info.Models))
			for i, m := range info.Models {
				ids[i] = m.ID
			}
			return req, "", exitErrorf(exitCall, "UAM offers no model %q; it offers: %s", c.model, strings.Join(ids, ", "))
		}
		// The default effort and context size stay where the model offers them.
		m := info.Models[i]
		d.Model = m.ID
		if !slices.Contains(m.Efforts, d.Effort) {
			d.Effort = ""
		}
		if !slices.ContainsFunc(m.ContextSizes, func(size agentapi.ContextSize) bool { return size.ID == d.ContextSize }) {
			d.ContextSize = "default"
		}
	}
	d.Effort = cmp.Or(c.effort, d.Effort)
	switch c.mode {
	case "":
		// As in the browser, a default the provider cannot offer now is Safe.
		if d.Mode == "assisted" && (info.Capabilities.AssistedUnavailable != "" || !info.Capabilities.AssistedPermissions) {
			d.Mode, note = "safe", "Assisted is unavailable, so this Thread starts in Safe"
		}
	case "safe", "assisted":
		d.Mode = c.mode
	case "allow-all":
		d.Mode = "yolo"
	default:
		return req, "", exitErrorf(exitCall, "the mode must be safe, assisted or allow-all, not %q", c.mode)
	}
	return web.CreateRequest{ProjectID: project.ID, Provider: d.Provider, Model: d.Model, Effort: d.Effort, ContextSize: d.ContextSize, Mode: d.Mode}, note, nil
}

func threadStart(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("thread start", flag.ContinueOnError)
	var c threadChoices
	ref, title := fs.String("project", "", ""), fs.String("title", "", "")
	fs.StringVar(&c.model, "model", "", "")
	fs.StringVar(&c.effort, "effort", "", "")
	fs.StringVar(&c.mode, "mode", "", "")
	worktree, wait, asJSON := fs.Bool("worktree", false, ""), fs.Bool("wait", false, ""), fs.Bool("json", false, "")
	timeout := fs.Duration("timeout", 0, "")
	given, err := parseThread(fs, args, 1, 1)
	if err != nil {
		return err
	}
	if err := refuseAgent("start a Thread with UAM's own tool uam_create_task"); err != nil {
		return err
	}
	switch {
	case *ref == "":
		return exitErrorf(exitCall, "thread start: --project is missing; see uam thread --help")
	case *timeout < 0 || *timeout > 0 && !*wait:
		return exitErrorf(exitCall, "thread start: --timeout is a time above zero and needs --wait")
	}
	prompt, err := readPrompt(given[0])
	if err != nil {
		return err
	}

	s := newService()
	projects, err := s.projects(ctx)
	if err != nil {
		return err
	}
	project, err := findProject(projects, *ref)
	if err != nil {
		return err
	}
	var meta web.Meta
	var settings web.Settings
	if err := s.call(ctx, http.MethodGet, "api/meta", nil, &meta); err != nil {
		return err
	}
	if err := s.call(ctx, http.MethodGet, "api/settings", nil, &settings); err != nil {
		return err
	}
	req, note, err := newThread(meta, settings, project, c)
	if err != nil {
		return err
	}
	if note != "" {
		fmt.Fprintf(os.Stderr, "uam: %s\n", note)
	}
	req.Name, req.RequestID = *title, uuid.NewString()
	if *worktree {
		// Only names the branch, as the browser's does.
		req.Place = &web.PlaceRequest{Mode: "worktree", About: displaytext.Clip(prompt, 2000)}
	}
	var t web.SessionSummary
	if err := s.call(ctx, http.MethodPost, "api/sessions", req, &t); err != nil {
		return err
	}
	if !*asJSON {
		// Now, so a script has them whatever happens next.
		fmt.Printf("%s\n%s\n", t.ID, s.state.ThreadURL(t.ID))
	}
	code := 0
	if err = s.submit(ctx, t.ID, prompt, web.ModeSend); err != nil {
		err = fmt.Errorf("the Thread was made, but its prompt was not sent: %w", err)
	} else if *wait {
		var threads []web.SessionSummary
		if threads, code, err = s.wait(ctx, []string{t.ID}, *timeout); len(threads) > 0 {
			t = threads[0]
		}
	} else if *asJSON {
		var now web.SessionSummary
		if now, err = s.summary(ctx, t.ID); err == nil {
			t = now
		}
	}
	if *asJSON {
		if err := printJSON(s.info(t, projects)); err != nil {
			return err
		}
	} else if *wait && err == nil {
		state, _ := stateOf(t)
		fmt.Println(state)
	}
	if err != nil {
		return err
	}
	return ended(code)
}

// summary is Thread id as the list shows it; it opens no conversation.
func (s *service) summary(ctx context.Context, id string) (web.SessionSummary, error) {
	var threads []web.SessionSummary
	if err := s.call(ctx, http.MethodGet, "api/sessions", nil, &threads); err != nil {
		return web.SessionSummary{ID: id}, err
	}
	if i := slices.IndexFunc(threads, func(t web.SessionSummary) bool { return t.ID == id }); i >= 0 {
		return threads[i], nil
	}
	return web.SessionSummary{ID: id}, exitErrorf(exitFailed, "the Thread %s was deleted", id)
}

// threadPath is Thread id's part of the API.
func threadPath(id string) string { return "api/sessions/" + url.PathEscape(id) }

// ended is the end of a wait: its code, with nothing more to say.
func ended(code int) error {
	if code == 0 {
		return nil
	}
	return &exitError{code: code}
}

// submit sends prompt to Thread id as the composer does.
func (s *service) submit(ctx context.Context, id, prompt, mode string) error {
	var sub web.Submission
	if err := s.call(ctx, http.MethodPost, threadPath(id)+"/prompt", web.PromptRequest{Text: prompt, RequestID: uuid.NewString(), Mode: mode}, &sub); err != nil {
		return err
	}
	switch sub.Status {
	case web.SubmissionRejected, web.SubmissionCancelled, web.SubmissionUncertain:
		return exitErrorf(exitFailed, "%s", cmp.Or(sub.Error, "the message was "+sub.Status))
	}
	return nil
}

func threadList(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("thread list", flag.ContinueOnError)
	ref, state, asJSON := fs.String("project", "", ""), fs.String("state", "", ""), fs.Bool("json", false, "")
	if given, err := parseThread(fs, args, 0, 0); err != nil {
		return err
	} else if len(given) > 0 {
		return exitErrorf(exitCall, "thread list: unexpected arguments %q", given)
	}
	if *state != "" && !slices.Contains(threadStates, *state) {
		return exitErrorf(exitCall, "the state must be one of %s", strings.Join(threadStates, ", "))
	}
	s := newService()
	projects, err := s.projects(ctx)
	if err != nil {
		return err
	}
	var only web.Project
	if *ref != "" {
		if only, err = findProject(projects, *ref); err != nil {
			return err
		}
	}
	var threads []web.SessionSummary
	if err := s.call(ctx, http.MethodGet, "api/sessions", nil, &threads); err != nil {
		return err
	}
	list := []threadInfo{}
	for _, t := range threads {
		info := s.info(t, projects)
		// As the sidebar, without what is put away unless asked for.
		if (only.ID == "" || t.ProjectID == only.ID) && (info.State == *state || *state == "" && t.Stage == web.StageActive) {
			list = append(list, info)
		}
	}
	if *asJSON {
		return printJSON(list)
	}
	out := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	for _, t := range list {
		_, _ = fmt.Fprintf(out, "%s\t%s\t%s\t%s\n", t.ID, t.State, t.Project, t.Title)
	}
	return out.Flush()
}

// historyWait is how long show waits for a recorded conversation to load.
var historyWait = 30 * time.Second

func threadShow(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("thread show", flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "")
	given, err := parseThread(fs, args, 1, 1)
	if err != nil {
		return err
	}
	s := newService()
	projects, err := s.projects(ctx)
	if err != nil {
		return err
	}
	var t web.SessionDetail
	for until := time.Now().Add(historyWait); ; time.Sleep(awayPause) {
		if err := s.call(ctx, http.MethodGet, threadPath(given[0])+"?history=recent", nil, &t); err != nil {
			return err
		}
		if t.History != web.HistoryLoading || time.Now().After(until) {
			break
		}
	}
	info, reply := s.info(t.SessionSummary, projects), lastReply(t.Items)
	info.Reply = &reply
	if *asJSON {
		return printJSON(info)
	}
	fmt.Printf("%s\n%s\nTitle:          %s\nProject:        %s\nState:          %s\n", info.ID, info.URL, info.Title, info.Project, info.State)
	if info.Detail != "" {
		fmt.Printf("Reason:         %s\n", info.Detail)
	}
	fmt.Printf("Changed files:  %d\n", info.ChangedFiles)
	if t.History == web.HistoryUnavailable {
		fmt.Fprintf(os.Stderr, "uam: the conversation could not be read: %s\n", t.HistoryReason)
	}
	if reply != "" {
		fmt.Printf("\n%s\n", displaytext.SanitizeText(reply))
	}
	return nil
}

// lastReply is the main agent's last text in items.
func lastReply(items []agentapi.Item) string {
	for _, it := range slices.Backward(items) {
		if it.Kind == agentapi.ItemAssistant && it.AgentID == "" && strings.TrimSpace(it.Text) != "" {
			return strings.TrimSpace(it.Text)
		}
	}
	return ""
}

func threadSend(ctx context.Context, args []string) error {
	given, err := parseThread(flag.NewFlagSet("thread send", flag.ContinueOnError), args, 2, 2)
	if err != nil {
		return err
	}
	if err := refuseAgent("send to a Thread with UAM's own tool uam_send"); err != nil {
		return err
	}
	prompt, err := readPrompt(given[1])
	if err != nil {
		return err
	}
	s := newService()
	var settings web.Settings
	if err := s.call(ctx, http.MethodGet, "api/settings", nil, &settings); err != nil {
		return err
	}
	return s.submit(ctx, given[0], prompt, settings.SendDefault)
}

func threadStop(ctx context.Context, args []string) error {
	given, err := parseThread(flag.NewFlagSet("thread stop", flag.ContinueOnError), args, 1, 1)
	if err != nil {
		return err
	}
	if err := refuseAgent("ask for a stop with UAM's own tool uam_send"); err != nil {
		return err
	}
	return newService().call(ctx, http.MethodPost, threadPath(given[0])+"/cancel", struct{}{}, nil)
}

func threadWait(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("thread wait", flag.ContinueOnError)
	timeout := fs.Duration("timeout", 0, "")
	ids, err := parseThread(fs, args, 1, 0)
	if err != nil {
		return err
	}
	if *timeout < 0 {
		return exitErrorf(exitCall, "thread wait: --timeout is a time above zero")
	}
	threads, code, err := newService().wait(ctx, ids, *timeout)
	if wrong := (*exitError)(nil); errors.As(err, &wrong) && wrong.code == exitCall {
		threads = nil // a wrong call prints no states
	}
	for _, t := range threads {
		state, _ := stateOf(t)
		fmt.Printf("%s  %s\n", t.ID, state)
	}
	if err != nil {
		return err
	}
	return ended(code)
}
