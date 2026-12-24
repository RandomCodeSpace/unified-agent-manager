package web

import (
	"cmp"
	"context"
	"maps"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// The new thread page can list the open issues of the Project's repository
// (Settings › open_issues), to start a Thread from each issue the owner
// ticks. The list is read when the page opens and kept for openIssuesTTL, and
// each issue that a Thread starts from is read again. Nothing polls. On GitLab
// the page also has the open issues that are assigned to the account, of all the
// projects of the host, and the one issue that the owner names with a link. The
// Thread starts in the Project that is open. The package codehost reads them.

const (
	openIssuesTTL = time.Minute
	// defaultIssueInstruction is sent for an empty composer.
	defaultIssueInstruction = "Work on this issue, then check that it is done."
)

// OpenIssues answers GET /api/projects/{id}/issues, newest activity first.
// Host is "github" or "gitlab"; "" while the switch is off or the Project has
// neither remote.
type OpenIssues struct {
	Host   string           `json:"host,omitempty"`
	Issues []codehost.Issue `json:"issues"`
}

// FoundIssue answers GET /api/projects/{id}/issues/find?ref=…: the one issue
// that ref names. NotMine is set when it is not assigned to the account.
type FoundIssue struct {
	Issue   codehost.Issue `json:"issue"`
	NotMine bool           `json:"not_mine,omitempty"`
}

// IssueRead is the POST /api/projects/{id}/issues/{number} body: what the
// owner wants done with the issue, and the issue's own project on GitLab when
// its row names it (codehost.Issue.Project).
type IssueRead struct {
	Instruction string `json:"instruction"`
	Project     string `json:"project"`
}

// IssueStart is what a Thread that works on an issue starts with: its name,
// the issue it keeps, and its first message.
type IssueStart struct {
	Name  string         `json:"name"`
	Issue store.WebIssue `json:"issue"`
	Text  string         `json:"text"`
}

// openIssuesCache keeps each repository's list for openIssuesTTL.
type openIssuesCache struct {
	mu   sync.Mutex
	list map[string]openIssuesEntry
}

type openIssuesEntry struct {
	issues []codehost.Issue
	at     time.Time
}

func (s *Server) handleOpenIssues(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	respond(w, http.StatusOK)(s.m.OpenIssues(r.Context(), r.PathValue("id"), r.URL.Query().Get("assigned") == "1"))
}

func (s *Server) handleFindIssue(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	respond(w, http.StatusOK)(s.m.FindIssue(r.Context(), r.PathValue("id"), r.URL.Query().Get("ref")))
}

func (s *Server) handleReadIssue(w http.ResponseWriter, r *http.Request) {
	raw := r.PathValue("number")
	number, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || number <= 0 || len(raw) > 12 {
		writeError(w, http.StatusBadRequest, "the issue number is not valid")
		return
	}
	var body IssueRead
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusOK)(s.m.ReadIssue(r.Context(), r.PathValue("id"), number, body))
}

// issueRepo is Project id's repository; ok is false, with no error, while the
// switch is off or its origin is no GitHub or GitLab remote.
func (m *Manager) issueRepo(ctx context.Context, id string) (repo codehost.Repo, ok bool, err error) {
	m.mu.Lock()
	p := m.projects[id]
	if p == nil {
		m.mu.Unlock()
		return codehost.Repo{}, false, errProjectNotFound
	}
	on, dir := m.settings.OpenIssues && !p.Scratch, p.Dir
	m.mu.Unlock()
	if !on {
		return codehost.Repo{}, false, nil
	}
	repo, ok = m.host.IssueRepo(ctx, dir)
	return repo, ok, nil
}

// OpenIssues lists the open issues of Project id's repository; with assigned,
// and on GitLab only, those of each project that are assigned to the account.
func (m *Manager) OpenIssues(ctx context.Context, id string, assigned bool) (OpenIssues, error) {
	repo, ok, err := m.issueRepo(ctx, id)
	if err != nil || !ok {
		return OpenIssues{Issues: []codehost.Issue{}}, err
	}
	answer := OpenIssues{Host: "gitlab"}
	if repo.GitHub() {
		answer.Host = "github"
	}
	if assigned && !repo.GitHub() {
		answer.Issues, err = repo.AssignedIssues(ctx)
		return answer, err
	}
	key, now := repo.Arg(), m.now()
	m.openIssues.mu.Lock()
	kept, found := m.openIssues.list[key]
	m.openIssues.mu.Unlock()
	if found && now.Sub(kept.at) < openIssuesTTL {
		answer.Issues = kept.issues
		return answer, nil
	}
	if answer.Issues, err = repo.Issues(ctx); err != nil {
		return OpenIssues{}, err
	}
	m.openIssues.mu.Lock()
	defer m.openIssues.mu.Unlock()
	maps.DeleteFunc(m.openIssues.list, func(_ string, e openIssuesEntry) bool { return now.Sub(e.at) >= openIssuesTTL })
	if m.openIssues.list == nil {
		m.openIssues.list = make(map[string]openIssuesEntry)
	}
	m.openIssues.list[key] = openIssuesEntry{issues: answer.Issues, at: now}
	return answer, nil
}

// ReadIssue reads open issue number of Project id's repository, or of the
// project that read names, for a Thread that does read's instruction with it.
func (m *Manager) ReadIssue(ctx context.Context, id string, number int64, read IssueRead) (IssueStart, error) {
	repo, ok, err := m.issueRepo(ctx, id)
	if err != nil {
		return IssueStart{}, err
	}
	if !ok {
		return IssueStart{}, errNoIssues
	}
	issue, err := repo.ReadIssue(ctx, read.Project, number)
	if err != nil {
		return IssueStart{}, err
	}
	return IssueStart{Name: issue.Name(), Issue: issue.Saved(), Text: issueMessage(issue, read.Instruction)}, nil
}

// issueMessage is a Thread's first message: the owner's instruction, then the issue.
func issueMessage(issue codehost.IssueText, instruction string) string {
	return cmp.Or(strings.TrimSpace(instruction), defaultIssueInstruction) + "\n\n" + issue.Prompt()
}

var errNoIssues = newError(http.StatusConflict, "this Project cannot start from issues")

// FindIssue reads the open issue that ref names on the GitLab of Project id: a
// link to it, group/project#12, or #12 of the Project's own project.
func (m *Manager) FindIssue(ctx context.Context, id, ref string) (FoundIssue, error) {
	repo, ok, err := m.issueRepo(ctx, id)
	if err != nil {
		return FoundIssue{}, err
	}
	if !ok || repo.GitHub() {
		return FoundIssue{}, errNoIssues
	}
	issue, notMine, err := repo.FindIssue(ctx, ref)
	if err != nil {
		return FoundIssue{}, err
	}
	return FoundIssue{Issue: issue, NotMine: notMine}, nil
}

// claimIssue lets one create at a time start a Thread from issue in Project
// id, while no open Thread there has it; release ends the claim.
func (m *Manager) claimIssue(ctx context.Context, id string, issue store.WebIssue) (release func(), err error) {
	repo, ok, err := m.issueRepo(ctx, id)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, errNoIssues
	}
	if !repo.HasIssue(issue) {
		return nil, newError(http.StatusBadRequest, "the issue is not in %s", cmp.Or(issue.Project, repo.Path))
	}
	key := "issue " + id + " " + issue.URL
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.sessions {
		if s.projectID == id && s.stage == StageActive && s.origin.issue.URL == issue.URL {
			return nil, newError(http.StatusConflict, "the issue is already in the thread “%s”", cmp.Or(s.name, s.title, "New thread"))
		}
	}
	if _, running := m.creating[key]; running {
		return nil, newError(http.StatusConflict, "the issue is already being started")
	}
	m.creating[key] = make(chan struct{})
	return func() { m.releaseCreate(key) }, nil
}

// loadIssue is a saved issue that a version of UAM could have written, else
// none.
func loadIssue(i store.WebIssue) store.WebIssue {
	if u, err := url.Parse(i.URL); i.IID <= 0 || err != nil || u.Scheme != "https" || u.Host == "" {
		return store.WebIssue{}
	}
	if !codehost.PlainPath(i.Project) {
		i.Project = ""
	}
	return i
}
