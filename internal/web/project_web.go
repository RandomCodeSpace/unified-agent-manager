package web

import (
	"cmp"
	"context"
	"encoding/json"
	"strings"
)

// projectWebURL is the address of a Project's page on the web as a branch
// link gives it: what stands before GitHub's /tree/{branch} or GitLab's
// /-/tree/{branch}. A link that fails the branch link's checks
// (cleanBranchLink), has another shape, or holds a query or fragment gives
// "". See docs/guide/git-and-gitlab.md "Project web link".
func projectWebURL(branchLink string) string {
	link, err := cleanBranchLink(branchLink)
	if err != nil {
		return ""
	}
	for _, tree := range []string{"/-/tree/" + branchPlaceholder, "/tree/" + branchPlaceholder} {
		if web, ok := strings.CutSuffix(link, tree); ok && !strings.ContainsAny(web, "?#") {
			return web
		}
	}
	return ""
}

// originWebURL is the web address dir's origin remote gives: https on the
// remote's host, without any user, password or port. It reads git's local
// configuration within branchTimeout, never the network; "" without an
// origin uam can read.
func originWebURL(ctx context.Context, dir string) string {
	ctx, cancel := context.WithTimeout(ctx, branchTimeout)
	defer cancel()
	remote, _ := originRemoteURL(ctx, dir)
	link, _ := branchLinkFromRemote(remote)
	return projectWebURL(link)
}

// MarshalJSON adds web_url, the Project's page on the web, when uam knows
// it: from its branch link, else from its origin remote as last read with
// its branch (refreshBranches).
func (p Project) MarshalJSON() ([]byte, error) {
	type plain Project
	var link string
	if p.BranchLink != nil {
		link = *p.BranchLink
	}
	return json.Marshal(struct {
		plain
		WebURL string `json:"web_url,omitempty"`
	}{plain(p), cmp.Or(projectWebURL(link), p.originWeb)})
}
