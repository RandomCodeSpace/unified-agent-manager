package codehost

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Comment is a comment of an unresolved review thread, or on GitHub the text of a review
// that asks for changes.
type Comment struct {
	// ID tells the comment from each other one. The core saves it.
	ID, Author, Path, Body string
	Line                   int
}

// gitHubWriters are the author associations whose review text is a Comment:
// on a public repository anyone else can comment too.
var gitHubWriters = []string{"OWNER", "MEMBER", "COLLABORATOR"}

// maxReviewPages bounds the pages of one read. One that cannot finish is an error, so
// that nobody sends a part of the comments or merges.
const maxReviewPages = 20

// Review is the open request from branch with its comments, as Request picks it; nil for
// none. number is the one that the caller knows, "" for none: GitLab is asked for it
// first, and for others only when it is not open any more or goes into another branch than
// base. Only GitLab gives the state in the same answer; on GitHub it is nil.
func (r Repo) Review(ctx context.Context, branch, base, number string) (*Request, *State, error) {
	if r.GitHub() {
		req, err := r.gitHubReview(ctx, branch, base)
		return req, nil, err
	}
	r, err := r.FindSignedIn(ctx)
	if err != nil {
		return nil, nil, err
	}
	if number != "" {
		req, state, err := r.ReviewAt(ctx, number)
		if err != nil {
			return nil, nil, err
		}
		if req.State == Open && req.Base == base {
			return req, &state, nil
		}
		// Merged, closed or aimed elsewhere, and there can be another.
	}
	reqs, err := r.gitLabRequests(ctx, Open, branch, false)
	req := pick(reqs, base)
	if err != nil || req == nil {
		return nil, nil, err
	}
	req, state, err := r.ReviewAt(ctx, req.Number)
	if err != nil || req.State != Open {
		return nil, nil, err
	}
	return req, &state, nil
}

// ReviewAt reads the merge request number of r, a project that GitLab named (Find), and
// its comments. These are read each time: GitLab can give a request the same date after a
// thread of it was opened again or resolved.
func (r Repo) ReviewAt(ctx context.Context, number string) (*Request, State, error) {
	mr, err := r.readGitLabRequest(ctx, number)
	req := mr.request(r)
	if err == nil && mr.Notes > 0 {
		err = r.readGitLabNotes(ctx, req)
	}
	if err != nil {
		return nil, State{}, err
	}
	req.green = mr.Status == "mergeable" && mr.ofHead && mr.Pipeline.Status == "success"
	return req, mr.state(), nil
}

// Green reports whether the host would merge q, which Review or ReviewAt read, now: every
// required check passed and no change is requested. GitHub is asked for it, but not when
// q has an open thread or is a draft. GitLab merges with open threads unless the project
// forbids it, so a caller that does not want that looks at Unresolved.
func (q *Request) Green(ctx context.Context) bool {
	if !q.repo.GitHub() {
		return q.green
	}
	if q.Unresolved > 0 || q.Draft || q.Changes {
		return false
	}
	out, err := q.repo.cli(ctx, "pr", "view", q.Number, "--repo", q.repo.Path, "--json", "mergeStateStatus,headRefOid")
	var view struct {
		State string `json:"mergeStateStatus"`
		Head  string `json:"headRefOid"`
	}
	// CLEAN: mergeable, and every required check passed.
	return err == nil && json.Unmarshal([]byte(out), &view) == nil && view.State == "CLEAN" && view.Head == q.Head
}

func (r Repo) gitHubReview(ctx context.Context, branch, base string) (*Request, error) {
	reqs, err := r.gitHubRequests(ctx, Open, branch, false)
	req := pick(reqs, base)
	if err != nil || req == nil {
		return nil, err
	}
	reviews, err := r.gitHubReviewPages(ctx, req.Number)
	if err != nil {
		return nil, err
	}
	// The association is a cheap first cut; an org member or a collaborator
	// may still only read, so the author's role on the repository decides.
	roles := map[string]bool{}
	var roleErr error
	writer := func(login, association string) bool {
		if !slices.Contains(gitHubWriters, association) || roleErr != nil {
			return false
		}
		if ok, seen := roles[login]; seen {
			return ok
		}
		role, err := r.gitHubRole(ctx, login)
		roleErr = err
		roles[login] = err == nil && slices.Contains([]string{"admin", "maintain", "write"}, role)
		return roles[login]
	}
	for _, t := range reviews.threads {
		if t.IsResolved {
			continue
		}
		req.Unresolved++
		for _, c := range t.Comments.Nodes {
			if c.Author.Login != reviews.viewer && writer(c.Author.Login, c.Association) {
				req.Comments = append(req.Comments, Comment{ID: "gh:" + c.ID, Author: "@" + c.Author.Login, Path: t.Path, Line: t.Line, Body: c.Body})
			}
		}
	}
	// A collaborator's Request changes blocks the merge even where branch
	// protection requires no review, and its summary is sent like a comment.
	for _, review := range reviews.latest {
		if review.State != "CHANGES_REQUESTED" || !writer(review.Author.Login, review.Association) {
			continue
		}
		req.Changes = true
		if strings.TrimSpace(review.Body) != "" && review.Author.Login != reviews.viewer {
			req.Comments = append(req.Comments, Comment{ID: "gh:" + review.ID, Author: "@" + review.Author.Login, Body: review.Body})
		}
	}
	if roleErr != nil {
		// Never act on a round whose authors could not all be checked.
		return nil, fmt.Errorf("reviewer access not read: %v", roleErr)
	}
	return req, nil
}

type githubReviewComment struct {
	ID, Body, State string
	Association     string `json:"authorAssociation"`
	Author          struct{ Login string }
}

type githubReviewThread struct {
	IsResolved bool
	Path       string
	Line       int
	Comments   struct{ Nodes []githubReviewComment }
}

type githubReviews struct {
	viewer  string
	threads []githubReviewThread
	latest  []githubReviewComment
}

type reviewConnection[T any] struct {
	Nodes    []T
	PageInfo struct {
		HasNextPage *bool
		EndCursor   string
	}
}

func (c reviewConnection[T]) appendPage(dst *[]T, cursor *string) (bool, error) {
	info := c.PageInfo
	if c.Nodes == nil || info.HasNextPage == nil || (*info.HasNextPage && (info.EndCursor == "" || info.EndCursor == *cursor)) {
		return false, errors.New("incomplete GitHub review page")
	}
	*dst = append(*dst, c.Nodes...)
	*cursor = info.EndCursor
	return *info.HasNextPage, nil
}

func (r Repo) gitHubReviewPages(ctx context.Context, number string) (githubReviews, error) {
	const query = `query($owner: String!, $name: String!, $number: Int!, $threads: String, $reviews: String, $readThreads: Boolean!, $readReviews: Boolean!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
   pullRequest(number: $number) {
    reviewThreads(first: 100, after: $threads) @include(if: $readThreads) {
     pageInfo { hasNextPage endCursor }
     nodes { isResolved path line comments(first: 50) { nodes { id body authorAssociation author { login } } } }
    }
    latestReviews(first: 100, after: $reviews) @include(if: $readReviews) {
     pageInfo { hasNextPage endCursor }
     nodes { id state body authorAssociation author { login } }
    }
   }
  }
 }`
	owner, name, _ := strings.Cut(r.Path, "/")
	var result githubReviews
	var threads, reviews string
	readThreads, readReviews := true, true
	for range maxReviewPages {
		args := []string{"api", "graphql", "-f", "query=" + query, "-f", "owner=" + owner, "-f", "name=" + name, "-F", "number=" + number, "-F", "readThreads=" + strconv.FormatBool(readThreads), "-F", "readReviews=" + strconv.FormatBool(readReviews)}
		if readThreads && threads != "" {
			args = append(args, "-f", "threads="+threads)
		}
		if readReviews && reviews != "" {
			args = append(args, "-f", "reviews="+reviews)
		}
		out, err := r.cli(ctx, args...)
		if err != nil {
			return githubReviews{}, err
		}
		var resp struct {
			Errors []json.RawMessage
			Data   struct {
				Viewer     struct{ Login string }
				Repository struct {
					PullRequest struct {
						ReviewThreads reviewConnection[githubReviewThread]
						LatestReviews reviewConnection[githubReviewComment]
					}
				}
			}
		}
		if json.Unmarshal([]byte(out), &resp) != nil || len(resp.Errors) != 0 || resp.Data.Viewer.Login == "" {
			return githubReviews{}, errors.New("review threads not read")
		}
		if result.viewer != "" && result.viewer != resp.Data.Viewer.Login {
			return githubReviews{}, errors.New("GitHub reviewer changed during pagination")
		}
		result.viewer = resp.Data.Viewer.Login
		pr := resp.Data.Repository.PullRequest
		if readThreads {
			readThreads, err = pr.ReviewThreads.appendPage(&result.threads, &threads)
			if err != nil {
				return githubReviews{}, err
			}
		}
		if readReviews {
			for _, review := range pr.LatestReviews.Nodes {
				if review.State == "" {
					return githubReviews{}, errors.New("incomplete GitHub review")
				}
			}
			readReviews, err = pr.LatestReviews.appendPage(&result.latest, &reviews)
			if err != nil {
				return githubReviews{}, err
			}
		}
		if !readThreads && !readReviews {
			return result, nil
		}
	}
	return githubReviews{}, errors.New("too many GitHub review pages")
}

// readGitLabNotes reads the comments of req's unresolved threads into it.
func (r Repo) readGitLabNotes(ctx context.Context, req *Request) error {
	project := r.endpoint()
	var me struct {
		Username string `json:"username"`
	}
	if err := r.Get(ctx, "user", &me, Ask{Rarely: true}); err != nil {
		return err
	}
	discussions, err := r.gitLabDiscussions(ctx, project+"/merge_requests/"+req.Number+"/discussions?per_page=100")
	if err != nil {
		return err
	}
	// Only members with Developer access or more steer the agent; cached for
	// this read, and any error skips the round.
	writers := make(map[int64]bool)
	writer := func(user int64) (bool, error) {
		if ok, seen := writers[user]; seen {
			return ok, nil
		}
		var member struct {
			AccessLevel int `json:"access_level"`
		}
		err := r.Get(ctx, fmt.Sprintf("%s/members/all/%d", project, user), &member, Ask{Keep: 10 * time.Minute})
		var apiErr *Error
		if errors.As(err, &apiErr) && apiErr.StatusCode == http.StatusNotFound {
			err, member.AccessLevel = nil, 0
		}
		if err != nil {
			return false, err
		}
		writers[user] = member.AccessLevel >= 30
		return writers[user], nil
	}
	for _, d := range discussions {
		open := slices.ContainsFunc(d.Notes, func(n gitLabNote) bool {
			return n.Resolvable && !n.Resolved
		})
		if !open {
			continue
		}
		req.Unresolved++
		for _, n := range d.Notes {
			if n.System || n.Author.Username == me.Username {
				continue
			}
			if ok, err := writer(n.Author.ID); err != nil {
				return err
			} else if !ok {
				continue
			}
			c := Comment{ID: "gl:" + strconv.FormatInt(n.ID, 10), Author: "@" + n.Author.Username, Body: n.Body}
			if n.Position != nil {
				c.Path, c.Line = n.Position.NewPath, n.Position.NewLine
			}
			req.Comments = append(req.Comments, c)
		}
	}
	return nil
}

// gitLabNote is a note of a merge request discussion.
type gitLabNote struct {
	ID     int64  `json:"id"`
	Body   string `json:"body"`
	Author struct {
		ID       int64  `json:"id"`
		Username string `json:"username"`
	} `json:"author"`
	Resolvable bool `json:"resolvable"`
	Resolved   bool `json:"resolved"`
	System     bool `json:"system"`
	Position   *struct {
		NewPath string `json:"new_path"`
		NewLine int    `json:"new_line"`
	} `json:"position"`
}

type gitLabDiscussion struct{ Notes []gitLabNote }

func (r Repo) gitLabDiscussions(ctx context.Context, endpoint string) ([]gitLabDiscussion, error) {
	var all []gitLabDiscussion
	for page := 1; page <= maxReviewPages; page++ {
		path := endpoint
		if page > 1 {
			path += "&page=" + strconv.Itoa(page)
		}
		var batch []gitLabDiscussion
		var h http.Header
		err := r.Get(ctx, path, &batch, Ask{Header: &h})
		if err != nil {
			return nil, err
		}
		if batch == nil {
			return nil, errors.New("incomplete GitLab discussion page")
		}
		for _, discussion := range batch {
			if discussion.Notes == nil {
				return nil, errors.New("incomplete GitLab discussion")
			}
		}
		all = append(all, batch...)
		next := h.Get("X-Next-Page")
		if next == "" && len(batch) < 100 {
			return all, nil
		}
		if next != "" && next != strconv.Itoa(page+1) {
			return nil, errors.New("invalid GitLab discussion page")
		}
	}
	return nil, errors.New("too many GitLab discussion pages")
}
