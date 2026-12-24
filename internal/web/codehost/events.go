package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
)

// The events of a Project's repository that routines can start on: read with gh
// (github.com), or with the credentials of the GitLab client glab. The package
// routines says when, and what it does with them.
const (
	routineEventPoll = routines.EventPoll
	// maxRoutineEventList bounds the events one poll reads.
	maxRoutineEventList = 50
	maxEventTitleRunes  = 200
)

// repoEvent is an event that was read: the key the routine remembers it by,
// and what its run is told.
type repoEvent struct {
	key string
	ev  store.RoutineEvent
	// allowed, when set, reports whether someone who may start the run
	// caused the event; an error means "not known yet".
	allowed func(context.Context) (bool, error)
}

// RepoEvents are the events of schedule s in the repository of dir, oldest
// first.
func (c core) RepoEvents(dir string, s store.RoutineSchedule) ([]routines.Event, error) {
	ctx := codehost.ByItself(c.m.ctx)
	read, err := c.m.readRoutineEvents(ctx, dir, s)
	events := make([]routines.Event, 0, len(read))
	for _, e := range read {
		event := routines.Event{Key: e.key, Event: e.ev}
		if e.allowed != nil {
			event.Allowed = func() (bool, error) { return e.allowed(ctx) }
		}
		events = append(events, event)
	}
	return events, err
}

// readRoutineEvents lists the events of schedule s in dir's repository,
// oldest first.
func (m *Manager) readRoutineEvents(ctx context.Context, dir string, s store.RoutineSchedule) ([]repoEvent, error) {
	remote, err := gitText(ctx, dir, "remote", "get-url", "origin")
	if err != nil {
		return nil, err
	}
	host, repo, ok := codehost.ParseRemote(remote)
	if !ok {
		return nil, fmt.Errorf("origin is not a repository host")
	}
	var events []repoEvent
	if host == "github.com" {
		events, err = m.readGitHubEvents(ctx, dir, repo, s)
	} else {
		events, err = m.readGitLabEvents(ctx, dir, s)
	}
	slices.Reverse(events) // both hosts list newest first
	return events, err
}

func eventTitle(title string) string {
	return clipRunes(strings.TrimSpace(displaytext.Sanitize(title)), maxEventTitleRunes)
}

func (m *Manager) readGitHubEvents(ctx context.Context, dir, repoPath string, s store.RoutineSchedule) ([]repoEvent, error) {
	limit := strconv.Itoa(maxRoutineEventList)
	var args []string
	switch s.Kind {
	case store.ScheduleIssueLabel:
		args = []string{"issue", "list", "--state", "open", "--label", s.Label, "--limit", limit, "--json", "number,title,url"}
	case store.ScheduleRequestOpened:
		args = []string{"pr", "list", "--state", "open", "--limit", limit, "--json", "number,title,url,isCrossRepository"}
	default:
		out, err := m.host.GH(ctx, dir, "repo", "view", repoPath, "--json", "defaultBranchRef")
		var repo struct {
			Default struct {
				Name string `json:"name"`
			} `json:"defaultBranchRef"`
		}
		if err != nil || json.Unmarshal([]byte(out), &repo) != nil || repo.Default.Name == "" {
			return nil, fmt.Errorf("default branch not read: %v", err)
		}
		out, err = m.host.GH(ctx, dir, "run", "list", "--repo", repoPath, "--branch", repo.Default.Name, "--status", "failure", "--limit", "20", "--json", "databaseId,attempt,displayTitle,workflowName,url,event")
		var runs []struct {
			ID       int64  `json:"databaseId"`
			Attempt  int    `json:"attempt"`
			Title    string `json:"displayTitle"`
			Workflow string `json:"workflowName"`
			URL      string `json:"url"`
			Event    string `json:"event"`
		}
		if err != nil || json.Unmarshal([]byte(out), &runs) != nil {
			return nil, fmt.Errorf("runs not read: %v", err)
		}
		var events []repoEvent
		for _, r := range runs {
			// --branch matches a fork's pull request from its own default
			// branch too; only these run the branch's own workflows and need
			// write access to start.
			if !slices.Contains([]string{"push", "schedule", "workflow_dispatch"}, r.Event) {
				continue
			}
			events = append(events, repoEvent{key: fmt.Sprintf("run:%d.%d", r.ID, r.Attempt), ev: store.RoutineEvent{
				Ref: fmt.Sprintf("pipeline #%d", r.ID), Title: eventTitle(r.Workflow + ": " + r.Title + " (on " + repo.Default.Name + ")"), URL: gitHubURL(r.URL)}})
		}
		return events, nil
	}
	out, err := m.host.GH(ctx, dir, append(args, "--repo", repoPath)...)
	var items []struct {
		Number int    `json:"number"`
		Title  string `json:"title"`
		URL    string `json:"url"`
		Fork   bool   `json:"isCrossRepository"`
	}
	if err != nil || json.Unmarshal([]byte(out), &items) != nil {
		return nil, fmt.Errorf("%s list not read: %v", args[0], err)
	}
	noun, key := "issue", "issue:"
	if args[0] == "pr" {
		noun, key = "pull request", "pr:"
	}
	var events []repoEvent
	for _, it := range items {
		if it.Fork {
			// Anyone can open one from a fork; a branch here needs write access.
			continue
		}
		e := repoEvent{key: key + strconv.Itoa(it.Number), ev: store.RoutineEvent{Ref: fmt.Sprintf("%s #%d", noun, it.Number), Title: eventTitle(it.Title), URL: gitHubURL(it.URL)}}
		if s.Kind == store.ScheduleIssueLabel {
			e.allowed = func(ctx context.Context) (bool, error) {
				return m.gitHubLabelerAllowed(ctx, dir, repoPath, it.Number, s.Label)
			}
		}
		events = append(events, e)
	}
	return events, nil
}

var gitHubLogin = regexp.MustCompile(`^[A-Za-z0-9-]{1,39}$`)

// gitHubLabelerAllowed reports whether whoever last applied label to issue n
// has triage access or more: an issue template labels any author's issue.
func (m *Manager) gitHubLabelerAllowed(ctx context.Context, dir, repo string, n int, label string) (bool, error) {
	out, err := m.host.GH(ctx, dir, "api", "--paginate", fmt.Sprintf("repos/%s/issues/%d/events?per_page=100", repo, n),
		"--jq", `.[] | select(.event == "labeled") | {label: .label.name, login: .actor.login}`)
	if err != nil {
		return false, err
	}
	login := ""
	for dec := json.NewDecoder(strings.NewReader(out)); ; {
		var e struct{ Label, Login string }
		if err := dec.Decode(&e); err != nil {
			if !errors.Is(err, io.EOF) {
				return false, fmt.Errorf("issue events not read: %w", err)
			}
			break
		}
		if strings.EqualFold(e.Label, label) {
			login = e.Login
		}
	}
	if !gitHubLogin.MatchString(login) {
		return false, nil // no labeled event read, or a bot
	}
	role, err := m.gitHubRole(ctx, dir, repo, login)
	return slices.Contains([]string{"admin", "maintain", "write", "triage"}, role), err
}

// gitHubRole is login's role on the GitHub repository repo ("owner/name"),
// "" when login is no collaborator.
func (m *Manager) gitHubRole(ctx context.Context, dir, repo, login string) (string, error) {
	if !gitHubLogin.MatchString(login) {
		return "", nil
	}
	out, err := m.host.GH(ctx, dir, "api", "repos/"+repo+"/collaborators/"+login+"/permission")
	if err != nil {
		if strings.Contains(err.Error(), "HTTP 404") {
			return "", nil
		}
		return "", err
	}
	var perm struct {
		Role string `json:"role_name"`
	}
	if err := json.Unmarshal([]byte(out), &perm); err != nil {
		return "", fmt.Errorf("permission not read: %w", err)
	}
	return perm.Role, nil
}

// gitHubURL is raw when it is a github.com page, else "".
func gitHubURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host != "github.com" || u.User != nil {
		return ""
	}
	return u.String()
}

func (m *Manager) readGitLabEvents(ctx context.Context, dir string, s store.RoutineSchedule) ([]repoEvent, error) {
	gate, err := m.gitLabFound(ctx, dir)
	if err != nil {
		return nil, err
	}
	project := gate.Endpoint()
	page := "&per_page=" + strconv.Itoa(maxRoutineEventList)
	var items []struct {
		ID     int64  `json:"id"`
		IID    int64  `json:"iid"`
		Title  string `json:"title"`
		WebURL string `json:"web_url"`
		Source int64  `json:"source_project_id"`
		Target int64  `json:"target_project_id"`
	}
	noun, key, sigil, branch := "issue", "issue:", "#", ""
	switch s.Kind {
	case store.ScheduleIssueLabel:
		err = gate.Get(ctx, project+"/issues?state=opened&order_by=created_at&sort=desc&labels="+url.QueryEscape(s.Label)+page, &items, codehost.Ask{Keep: routineEventPoll - time.Minute, Refused: true})
	case store.ScheduleRequestOpened:
		noun, key, sigil = "merge request", "mr:", "!"
		err = gate.Get(ctx, project+"/merge_requests?state=opened&order_by=created_at&sort=desc"+page, &items, codehost.Ask{Keep: routineEventPoll - time.Minute, Refused: true})
	default:
		if branch, err = gate.DefaultBranch(ctx); err != nil {
			return nil, fmt.Errorf("default branch not read: %w", err)
		}
		noun, key = "pipeline", "pipeline:"
		err = gate.Get(ctx, project+"/pipelines?status=failed&order_by=id&sort=desc&ref="+url.QueryEscape(branch)+page, &items, codehost.Ask{Keep: routineEventPoll - time.Minute, Refused: true})
	}
	if err != nil {
		return nil, err
	}
	var events []repoEvent
	for _, it := range items {
		if it.Source != it.Target {
			// A merge request from a fork; see readGitHubEvents.
			continue
		}
		n, title := it.IID, eventTitle(it.Title)
		if branch != "" {
			n, title = it.ID, "failed on "+branch
		}
		e := repoEvent{key: key + strconv.FormatInt(n, 10), ev: store.RoutineEvent{Ref: fmt.Sprintf("%s %s%d", noun, sigil, n), Title: title, URL: gate.SafeURL(it.WebURL)}}
		if s.Kind == store.ScheduleIssueLabel {
			e.allowed = func(ctx context.Context) (bool, error) { return gitLabLabelerAllowed(ctx, gate, project, n, s.Label) }
		}
		events = append(events, e)
	}
	return events, nil
}

// gitLabLabelerAllowed reports whether whoever last added label to issue
// iid is a Reporter or more, the lowest role that can label.
func gitLabLabelerAllowed(ctx context.Context, gate codehost.Repo, project string, iid int64, label string) (bool, error) {
	var user int64
	const maxPages = 20
	for page := 1; ; page++ {
		if page > maxPages {
			return false, errors.New("too many label events")
		}
		var batch []struct {
			Action string `json:"action"`
			Label  struct {
				Name string `json:"name"`
			} `json:"label"`
			User struct {
				ID int64 `json:"id"`
			} `json:"user"`
		}
		if err := gate.Get(ctx, fmt.Sprintf("%s/issues/%d/resource_label_events?per_page=100&page=%d", project, iid, page), &batch, codehost.Ask{}); err != nil {
			return false, err
		}
		for _, e := range batch {
			if e.Action == "add" && strings.EqualFold(e.Label.Name, label) {
				user = e.User.ID
			}
		}
		if len(batch) < 100 {
			break
		}
	}
	if user <= 0 {
		return false, nil
	}
	var member struct {
		Access int `json:"access_level"`
	}
	if err := gate.Get(ctx, fmt.Sprintf("%s/members/all/%d", project, user), &member, codehost.Ask{}); err != nil {
		var apiErr *codehost.Error
		if errors.As(err, &apiErr) && apiErr.StatusCode == http.StatusNotFound {
			return false, nil
		}
		return false, err
	}
	return member.Access >= 20, nil
}
