package web

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// Defer the round, including any merge, if the bounded read cannot finish.
const maxReviewPages = 20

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

func (m *Manager) gitHubReviewPages(ctx context.Context, dir, repo, number string) (githubReviews, error) {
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
	owner, name, _ := strings.Cut(repo, "/")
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
		out, err := m.host.GH(ctx, dir, args...)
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

type gitLabDiscussion struct{ Notes []gitLabNote }

func gitLabDiscussions(ctx context.Context, gate codehost.Repo, endpoint string) ([]gitLabDiscussion, error) {
	var all []gitLabDiscussion
	for page := 1; page <= maxReviewPages; page++ {
		path := endpoint
		if page > 1 {
			path += "&page=" + strconv.Itoa(page)
		}
		var batch []gitLabDiscussion
		var h http.Header
		err := gate.Get(ctx, path, &batch, codehost.Ask{Header: &h})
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
