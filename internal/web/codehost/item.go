package codehost

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Item is the state of one merge request, issue, epic, pipeline or job.
type Item struct {
	// State is GitLab's word, such as opened, merged or success.
	State string `json:"state"`
	Draft bool   `json:"draft,omitempty"`
	// Title is also the name of a job, and the branch of a pipeline.
	Title string `json:"title,omitempty"`
}

// keepItem is how long the state of an item counts for who points at it again.
const keepItem = 20 * time.Second

// itemPages are the kinds of an item, and where GitLab's API has them.
var itemPages = map[string]string{"mr": "merge_requests", "issue": "issues", "epic": "epics", "pipeline": "pipelines", "job": "jobs"}

// Item reads the state of the item number, of a kind in itemPages, in the project at path on
// r's GitLab, "" for r. An epic is in the group at path.
func (r Repo) Item(ctx context.Context, kind, path string, number int64) (Item, error) {
	in, place := itemPages[kind], r.endpoint()
	switch {
	case in == "" || number <= 0:
		return Item{}, feature.Errorf(http.StatusBadRequest, "This is not an item of a GitLab project.")
	case kind == "epic" && PlainPath(path+"/epics"):
		place = "groups/" + url.PathEscape(path)
	case kind != "epic" && PlainPath(path):
		place = r.other(path, 0).endpoint()
	case kind == "epic" || path != "":
		return Item{}, feature.Errorf(http.StatusBadRequest, "This is not the path of a GitLab project.")
	}
	var got struct {
		State, Status, Title, Name, Ref string
		Draft                           bool
	}
	if err := r.Get(ctx, place+"/"+in+"/"+strconv.FormatInt(number, 10), &got, Ask{Keep: keepItem}); err != nil {
		return Item{}, itemError(err)
	}
	item := Item{State: cleanTitle(got.State), Draft: got.Draft, Title: cleanTitle(got.Title)}
	switch kind {
	case "pipeline":
		item.State, item.Title = cleanTitle(got.Status), cleanTitle(got.Ref)
	case "job":
		item.State, item.Title = cleanTitle(got.Status), cleanTitle(got.Name)
	}
	if item.State == "" {
		return Item{}, feature.Errorf(http.StatusBadGateway, "GitLab gave an answer UAM cannot read.")
	}
	return item, nil
}

// itemError is err, with 409 for what only the owner can change.
func itemError(err error) error {
	status := http.StatusBadGateway
	var refused *Error
	if errors.Is(err, ErrNoCredentials) || errors.As(err, &refused) && (refused.StatusCode == http.StatusForbidden || refused.StatusCode == http.StatusNotFound) {
		status = http.StatusConflict
	}
	return feature.Errorf(status, "%s", err)
}
