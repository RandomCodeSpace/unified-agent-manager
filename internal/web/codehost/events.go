package codehost

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

// maxEvents bounds the events that one question gives.
const maxEvents = 50

// EventKind is what can happen in a repository.
type EventKind int

const (
	// PipelineFailed is a failed pipeline of the default branch.
	PipelineFailed EventKind = iota
	// IssueLabeled is an open issue that has a label.
	IssueLabeled
	// RequestOpened is an open pull or merge request from a branch of the repository.
	RequestOpened
)

// EventQuery is which events are asked for.
type EventQuery struct {
	Kind EventKind
	// Label is that of IssueLabeled.
	Label string
	// Every is how often the caller asks. An answer of GitLab counts for a minute less,
	// also for others that ask the same.
	Every time.Duration
}

// Event is something that happened in a repository.
type Event struct {
	// Key tells the event from the others of the repository.
	Key string
	// Ref names it, as "issue #4". Title is cleaned, and URL is "" when the address is
	// not on the host.
	Ref, Title, URL string
	// Allowed, when set, asks the host whether who caused the event may label issues
	// there; an error means "not known yet". Without it, only somebody who can write to
	// the repository can have caused the event.
	Allowed func(ctx context.Context) (bool, error)
}

// Events are the events that q asks for in the repository that the origin of the
// checkout in dir names, oldest first.
func (c *Client) Events(ctx context.Context, dir string, q EventQuery) ([]Event, error) {
	remote, err := c.git(ctx, dir, "remote", "get-url", "origin")
	if err != nil {
		return nil, err
	}
	r, ok := c.repoAt(dir, remote)
	if !ok {
		return nil, errors.New("origin is not a repository host")
	}
	var events []Event
	if r.GitHub() {
		events, err = r.gitHubEvents(ctx, q)
	} else {
		events, err = r.gitLabEvents(ctx, q)
	}
	slices.Reverse(events) // both hosts list newest first
	return events, err
}

func (r Repo) gitHubEvents(ctx context.Context, q EventQuery) ([]Event, error) {
	limit := strconv.Itoa(maxEvents)
	var args []string
	switch q.Kind {
	case IssueLabeled:
		args = []string{"issue", "list", "--state", "open", "--label", q.Label, "--limit", limit, "--json", "number,title,url"}
	case RequestOpened:
		args = []string{"pr", "list", "--state", "open", "--limit", limit, "--json", "number,title,url,isCrossRepository"}
	default:
		out, err := r.cli(ctx, "repo", "view", r.Path, "--json", "defaultBranchRef")
		var repo struct {
			Default struct {
				Name string `json:"name"`
			} `json:"defaultBranchRef"`
		}
		if err != nil || json.Unmarshal([]byte(out), &repo) != nil || repo.Default.Name == "" {
			return nil, fmt.Errorf("default branch not read: %v", err)
		}
		out, err = r.cli(ctx, "run", "list", "--repo", r.Path, "--branch", repo.Default.Name, "--status", "failure", "--limit", "20", "--json", "databaseId,attempt,displayTitle,workflowName,url,event")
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
		var events []Event
		for _, run := range runs {
			// --branch matches a fork's pull request from its own default
			// branch too; only these run the branch's own workflows and need
			// write access to start.
			if !slices.Contains([]string{"push", "schedule", "workflow_dispatch"}, run.Event) {
				continue
			}
			events = append(events, Event{Key: fmt.Sprintf("run:%d.%d", run.ID, run.Attempt), Ref: fmt.Sprintf("pipeline #%d", run.ID),
				Title: cleanTitle(run.Workflow + ": " + run.Title + " (on " + repo.Default.Name + ")"), URL: gitHubURL(run.URL)})
		}
		return events, nil
	}
	out, err := r.cli(ctx, append(args, "--repo", r.Path)...)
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
	var events []Event
	for _, it := range items {
		if it.Fork {
			// Anyone can open one from a fork; a branch here needs write access.
			continue
		}
		e := Event{Key: key + strconv.Itoa(it.Number), Ref: fmt.Sprintf("%s #%d", noun, it.Number), Title: cleanTitle(it.Title), URL: gitHubURL(it.URL)}
		if q.Kind == IssueLabeled {
			e.Allowed = func(ctx context.Context) (bool, error) { return r.gitHubLabelerAllowed(ctx, it.Number, q.Label) }
		}
		events = append(events, e)
	}
	return events, nil
}

// gitHubLabelerAllowed reports whether whoever last applied label to issue n
// has triage access or more: an issue template labels any author's issue.
func (r Repo) gitHubLabelerAllowed(ctx context.Context, n int, label string) (bool, error) {
	out, err := r.cli(ctx, "api", "--paginate", fmt.Sprintf("repos/%s/issues/%d/events?per_page=100", r.Path, n),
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
	role, err := r.gitHubRole(ctx, login)
	return slices.Contains([]string{"admin", "maintain", "write", "triage"}, role), err
}

// gitHubURL is raw when it is a github.com page, else "".
func gitHubURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host != "github.com" || u.User != nil {
		return ""
	}
	return u.String()
}

func (r Repo) gitLabEvents(ctx context.Context, q EventQuery) ([]Event, error) {
	r, err := r.FindSignedIn(ctx)
	if err != nil {
		return nil, err
	}
	project, how := r.endpoint(), Ask{Keep: q.Every - time.Minute, Refused: true}
	page := "&per_page=" + strconv.Itoa(maxEvents)
	var items []struct {
		ID     int64  `json:"id"`
		IID    int64  `json:"iid"`
		Title  string `json:"title"`
		WebURL string `json:"web_url"`
		Source int64  `json:"source_project_id"`
		Target int64  `json:"target_project_id"`
	}
	noun, key, sigil, branch := "issue", "issue:", "#", ""
	switch q.Kind {
	case IssueLabeled:
		err = r.Get(ctx, project+"/issues?state=opened&order_by=created_at&sort=desc&labels="+url.QueryEscape(q.Label)+page, &items, how)
	case RequestOpened:
		noun, key, sigil = "merge request", "mr:", "!"
		err = r.Get(ctx, project+"/merge_requests?state=opened&order_by=created_at&sort=desc"+page, &items, how)
	default:
		if branch, err = r.defaultBranch(ctx); err != nil {
			return nil, fmt.Errorf("default branch not read: %w", err)
		}
		noun, key = "pipeline", "pipeline:"
		err = r.Get(ctx, project+"/pipelines?status=failed&order_by=id&sort=desc&ref="+url.QueryEscape(branch)+page, &items, how)
	}
	if err != nil {
		return nil, err
	}
	var events []Event
	for _, it := range items {
		if it.Source != it.Target {
			// A merge request from a fork; see gitHubEvents.
			continue
		}
		n, title := it.IID, cleanTitle(it.Title)
		if branch != "" {
			n, title = it.ID, "failed on "+branch
		}
		e := Event{Key: key + strconv.FormatInt(n, 10), Ref: fmt.Sprintf("%s %s%d", noun, sigil, n), Title: title, URL: r.safeURL(it.WebURL)}
		if q.Kind == IssueLabeled {
			e.Allowed = func(ctx context.Context) (bool, error) { return r.gitLabLabelerAllowed(ctx, n, q.Label) }
		}
		events = append(events, e)
	}
	return events, nil
}

// gitLabLabelerAllowed reports whether whoever last added label to issue
// iid is a Reporter or more, the lowest role that can label.
func (r Repo) gitLabLabelerAllowed(ctx context.Context, iid int64, label string) (bool, error) {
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
		if err := r.Get(ctx, fmt.Sprintf("%s/issues/%d/resource_label_events?per_page=100&page=%d", r.endpoint(), iid, page), &batch, Ask{}); err != nil {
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
	if err := r.Get(ctx, fmt.Sprintf("%s/members/all/%d", r.endpoint(), user), &member, Ask{}); err != nil {
		var apiErr *Error
		if errors.As(err, &apiErr) && apiErr.StatusCode == http.StatusNotFound {
			return false, nil
		}
		return false, err
	}
	return member.Access >= 20, nil
}
