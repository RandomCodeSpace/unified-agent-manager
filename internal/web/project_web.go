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

// MarshalJSON adds the local image to the badge and the Project's web
// address from its branch link or its origin remote (refreshBranches).
func (p Project) MarshalJSON() ([]byte, error) {
	type plain Project
	type badge struct {
		Badge
		Image *projectImage `json:"image,omitempty"`
	}
	var link string
	if p.BranchLink != nil {
		link = *p.BranchLink
	}
	return json.Marshal(struct {
		plain
		Badge  badge  `json:"badge"`
		WebURL string `json:"web_url,omitempty"`
	}{plain(p), badge{p.Badge, p.image}, cmp.Or(projectWebURL(link), p.originWeb)})
}
