package web

import (
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

// On GitLab the new thread page also has the open issues that are assigned to
// the account, of all the projects of the host, and the one issue that the
// owner names with a link. UAM reads both with its GitLab client, as each other
// click of the owner. The Thread starts in the Project that is open.

// FoundIssue answers GET /api/projects/{id}/issues/find?ref=…: the one issue
// that ref names. NotMine is set when it is not assigned to the account.
type FoundIssue struct {
	Issue   OpenIssue `json:"issue"`
	NotMine bool      `json:"not_mine,omitempty"`
}

// gitLabIssue is an issue as GitLab's API gives it.
type gitLabIssue struct {
	IID         int64     `json:"iid"`
	ProjectID   int64     `json:"project_id"`
	Title       string    `json:"title"`
	State       string    `json:"state"`
	Description string    `json:"description"`
	Labels      []string  `json:"labels"`
	UpdatedAt   time.Time `json:"updated_at"`
	References  struct {
		Full string `json:"full"`
	} `json:"references"`
	Assignees []struct {
		ID int64 `json:"id"`
	} `json:"assignees"`
}

// home is r for the project that has i, as GitLab names it; ok is false for one
// that no command can name.
func (i gitLabIssue) home(r issueRepo) (issueRepo, bool) {
	path, _ := strings.CutSuffix(i.References.Full, "#"+strconv.FormatInt(i.IID, 10))
	if i.IID <= 0 || !gitLabProjectPath(path) {
		return r, false
	}
	return r.of(path, i.ProjectID), true
}

// row is i in a list, in repo.
func (i gitLabIssue) row(repo issueRepo) OpenIssue {
	row := OpenIssue{Number: i.IID, Title: eventTitle(i.Title), URL: repo.issueURL(i.IID), UpdatedAt: i.UpdatedAt, Project: repo.Path, Other: repo.own != ""}
	for _, label := range i.Labels {
		row.addLabel(label)
	}
	return row
}

// gitLabProjectPath reports whether path is a project's, below its group.
func gitLabProjectPath(path string) bool {
	return strings.Contains(path, "/") && plainRepoPath(path)
}

// of is r for the issues of the project at path, whose ID is id, 0 when that is
// not known. The Project's own project stays r: GitLab can have a new name for
// it, and does not tell capitals from small letters.
func (r issueRepo) of(path string, id int64) issueRepo {
	if r.id != 0 && r.id == id || strings.EqualFold(path, r.Path) {
		return r
	}
	r.own, r.Path, r.Web, r.id, r.forkOf = r.Path, path, "", 0, 0
	return r
}

// ref names an issue in the Project: with its own project when that is another
// one.
func (r issueRepo) ref(number int64) string {
	ref := "#" + strconv.FormatInt(number, 10)
	if r.own != "" {
		ref = r.Path + ref
	}
	return ref
}

// threadName names a Thread after issue number. The project of an issue from
// another one stands after the title: before it, a long path would hide the title
// in the sidebar.
func (r issueRepo) threadName(number int64, title string) string {
	ref := r.ref(number)
	// Clip adds a mark after its limit.
	if left := maxNameRunes - 1 - len(ref) - len(" ()"); r.own != "" && title != "" && left > 0 {
		return clipRunes(title, left) + " (" + ref + ")"
	}
	return clipRunes(strings.TrimSpace(ref+" "+title), maxNameRunes-1)
}

// assignedIssues are the open issues of all the projects of repo's GitLab that
// are assigned to the account. One answer is for all the Projects of the host.
func assignedIssues(ctx context.Context, repo issueRepo) ([]OpenIssue, error) {
	var rows []gitLabIssue
	endpoint := "issues?scope=assigned_to_me&state=opened&order_by=updated_at&sort=desc&per_page=" + strconv.Itoa(maxOpenIssues)
	if err := gitLabGetKept(ctx, repo.glabGate, endpoint, openIssuesTTL, &rows); err != nil {
		return nil, gitLabIssueError("", err)
	}
	issues := []OpenIssue{}
	for _, i := range rows {
		if home, ok := i.home(repo); ok && len(issues) < maxOpenIssues {
			issues = append(issues, i.row(home))
		}
	}
	return issues, nil
}

// readGitLabIssue reads issue number of the project at path on the GitLab of own,
// the Project's repository, and gives own for that project (of), as GitLab names
// it. An answer that is younger than keep counts.
func readGitLabIssue(ctx context.Context, own issueRepo, path string, number int64, keep time.Duration) (gitLabIssue, issueRepo, error) {
	var issue gitLabIssue
	repo := own.of(path, 0)
	if err := gitLabGetKept(ctx, repo.glabGate, gitLabProject(repo.glabGate)+"/issues/"+strconv.FormatInt(number, 10), keep, &issue); err != nil {
		return issue, repo, gitLabIssueError(repo.ref(number), err)
	}
	if issue.IID != number {
		return issue, repo, newError(http.StatusBadGateway, "GitLab gave an answer UAM cannot read.")
	}
	if home, ok := issue.home(own); ok {
		repo = home
	}
	return issue, repo, nil
}

// gitLabIssueError words a failed read of the issue ref, or of the list when
// ref is "".
func gitLabIssueError(ref string, err error) error {
	var refused *gitLabAPIError
	switch {
	case errors.Is(err, errGitLabNoCredentials):
		return newError(http.StatusConflict, "There are %s.", err)
	case ref != "" && errors.As(err, &refused) && refused.StatusCode == http.StatusForbidden:
		return newError(http.StatusConflict, "The GitLab account has no right to read %s.", ref)
	case ref != "" && errors.As(err, &refused) && refused.StatusCode == http.StatusNotFound:
		return newError(http.StatusConflict, "GitLab shows no issue %s to this account.", ref)
	}
	return newError(http.StatusBadGateway, "%s.", strings.TrimSuffix(err.Error(), "."))
}

func (s *Server) handleFindIssue(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	respond(w, http.StatusOK)(s.m.FindIssue(r.Context(), r.PathValue("id"), r.URL.Query().Get("ref")))
}

// FindIssue reads the open issue that ref names on the GitLab of Project id: a
// link to it, group/project#12, or #12 of the Project's own project.
func (m *Manager) FindIssue(ctx context.Context, id, ref string) (FoundIssue, error) {
	repo, ok, err := m.issueRepo(ctx, id)
	if err != nil {
		return FoundIssue{}, err
	}
	if !ok || repo.github {
		return FoundIssue{}, errNoIssues
	}
	path, number, err := repo.named(ref)
	if err != nil {
		return FoundIssue{}, err
	}
	issue, repo, err := readGitLabIssue(ctx, repo, path, number, openIssuesTTL)
	if err != nil {
		return FoundIssue{}, err
	}
	if issue.State != "opened" {
		return FoundIssue{}, newError(http.StatusConflict, "%s is closed.", repo.ref(number))
	}
	return FoundIssue{Issue: issue.row(repo), NotMine: issue.notMine(ctx, repo.glabGate)}, nil
}

// notMine reports whether i is not assigned to the account of gate; false when
// GitLab does not say whose account it is.
func (i gitLabIssue) notMine(ctx context.Context, gate glabGate) bool {
	if len(i.Assignees) == 0 {
		return true
	}
	var me struct {
		ID int64 `json:"id"`
	}
	if err := gitLabGetKnown(ctx, gate, "user", &me); err != nil || me.ID <= 0 {
		return false
	}
	for _, a := range i.Assignees {
		if a.ID == me.ID {
			return false
		}
	}
	return true
}

var errNoIssueLink = newError(http.StatusBadRequest, "This is not the link of an issue.")

const maxIssueLink = 2048

var (
	// issueRefText is an issue as GitLab writes it in a text: group/project#12.
	issueRefText = regexp.MustCompile(`^([^\s#]*)#(\d{1,12})$`)
	// issuePage is the path of an issue's page, or of a page below it. Links from
	// before GitLab 12 have no "-".
	issuePage = regexp.MustCompile(`^/(.+?)/(?:-/)?(?:issues(?:/incident)?|work_items)/(\d{1,12})(?:/.*)?$`)
)

// named is the project and the number of the issue that ref names.
func (r issueRepo) named(ref string) (path string, number int64, err error) {
	ref = strings.TrimSpace(ref)
	if len(ref) > maxIssueLink {
		return "", 0, errNoIssueLink
	}
	digits := ""
	if m := issueRefText.FindStringSubmatch(ref); m != nil && !strings.Contains(m[1], "://") {
		path, digits = cmp.Or(m[1], r.Path), m[2]
	} else if u, err := url.Parse(ref); err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != "" {
		below, err := r.below(u)
		if err != nil {
			return "", 0, err
		}
		path, digits = issueOfPage(below, u.Query().Get("show"))
	}
	number, err = strconv.ParseInt(digits, 10, 64)
	if err != nil || number <= 0 || !gitLabProjectPath(path) {
		return "", 0, errNoIssueLink
	}
	return path, number, nil
}

// issueOfPage is the project and the number of the issue on GitLab's page at
// path. An issue that is open beside a list or a board is in show, as JSON in
// base64.
func issueOfPage(path, show string) (project, number string) {
	if show != "" {
		var open struct {
			IID  json.Number `json:"iid"`
			Path string      `json:"full_path"`
		}
		b, err := base64.RawStdEncoding.DecodeString(strings.TrimRight(show, "="))
		if err == nil && json.Unmarshal(b, &open) == nil {
			return open.Path, open.IID.String()
		}
	}
	// What is below /groups/ is a group's: an epic, and no issue of a project.
	if m := issuePage.FindStringSubmatch(path); m != nil && !strings.HasPrefix(path, "/groups/") {
		return m[1], m[2]
	}
	return "", ""
}

// below is the path that u has below the address of r's GitLab, which can be on
// a port and in a subfolder. A link to another place is refused.
func (r issueRepo) below(u *url.URL) (string, error) {
	place := func(u *url.URL) string {
		port := u.Port()
		if port == "443" || port == "80" {
			port = ""
		}
		return strings.ToLower(u.Hostname()) + ":" + port
	}
	var here string
	// What GitLab says of itself counts before the address of its API.
	for _, site := range slices.Compact([]string{strings.TrimSuffix(r.Web, "/"+r.Path), r.base}) {
		at, err := url.Parse(site)
		if err != nil || at.Host == "" {
			continue
		}
		here = cmp.Or(here, at.Host+at.Path)
		folder := at.Path + "/"
		if place(at) == place(u) && len(u.Path) > len(folder) && strings.EqualFold(u.Path[:len(folder)], folder) {
			return u.Path[len(at.Path):], nil
		}
	}
	return "", newError(http.StatusBadRequest, "The link is to %s, but this Project is on %s.", displaytext.Sanitize(u.Host), here)
}
