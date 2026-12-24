package codehost

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// Status is a sign-in at a GitLab, as Settings → Accounts → GitLab gets it. Only
// explicit public metadata crosses the API boundary: the output of a credential
// helper and the error bodies of GitLab can contain credentials and are never in it.
type Status struct {
	// Installed reports glab on the service's PATH (Client.GlabInstalled). GitLab does
	// not need it. Who asks sets it, and CheckedAt.
	Installed bool `json:"installed"`
	// AuthSource names the credential source in use, SourceNone for none.
	AuthSource    string         `json:"auth_source,omitempty"`
	CheckedAt     time.Time      `json:"checked_at"`
	Hostname      string         `json:"hostname,omitempty"`
	Authenticated bool           `json:"authenticated"`
	Username      string         `json:"username,omitempty"`
	Name          string         `json:"name,omitempty"`
	Message       string         `json:"message,omitempty"`
	Token         *tokenStatus   `json:"token,omitempty"`
	Project       *projectStatus `json:"project,omitempty"`
}

type tokenStatus struct {
	Scopes    []string `json:"scopes,omitempty"`
	ExpiresAt *string  `json:"expires_at"`
}

type projectStatus struct {
	Path        string `json:"path"`
	Readable    bool   `json:"readable"`
	AccessLevel int    `json:"access_level,omitempty"`
}

// Status reads who uam is signed in as at r's GitLab and what the token may do, and
// with project also what the account may do in r's project. The caller limits the time
// of all of it with ctx: ErrSlow as the cause of its end is told as GitLab's.
func (r Repo) Status(ctx context.Context, project bool) Status {
	out := Status{Hostname: r.SignIn(), AuthSource: r.source(ctx)}
	if project {
		out.Project = &projectStatus{Path: r.Path}
	}
	if out.AuthSource == SourceNone {
		out.Message = fmt.Sprintf("No GitLab credentials were found for this instance. Add a personal access token for %[1]s below, set GITLAB_HOST and GITLAB_TOKEN, or sign in with Git Credential Manager or with glab auth login --hostname %[1]s on the UAM server.", out.Hostname)
		return out
	}
	var user struct {
		ID       int64  `json:"id"`
		Username string `json:"username"`
		Name     string `json:"name"`
	}
	if err := r.Get(ctx, "user", &user, Ask{}); err != nil || user.ID <= 0 || user.Username == "" {
		out.Message = "GitLab did not accept the credential. Check the token and connectivity for this instance."
		// A server that is away, slow or behind a sign-in page has said nothing
		// about the credential.
		var refused *Error
		if err != nil && (!errors.As(err, &refused) || refused.StatusCode != http.StatusUnauthorized && refused.StatusCode != http.StatusForbidden) {
			if errors.Is(context.Cause(ctx), ErrSlow) {
				err = ErrSlow
			}
			out.Message = strings.TrimSuffix(err.Error(), ".") + "."
		}
		return out
	}
	out.Authenticated, out.Username, out.Name = true, user.Username, user.Name
	out.Token = r.tokenStatus(ctx, user.ID)
	if project {
		out.Project.Readable, out.Project.AccessLevel = r.access(ctx)
	}
	return out
}

// tokenStatus is what the token of the account user may do, nil when GitLab does not
// say it.
func (r Repo) tokenStatus(ctx context.Context, user int64) *tokenStatus {
	var token struct {
		ID int64 `json:"id"`
		tokenStatus
	}
	// Personal tokens and OAuth expose different metadata endpoints. Missing
	// metadata stays unknown; the account check remains independently useful.
	if r.Get(ctx, "personal_access_tokens/self", &token, Ask{}) == nil && token.ID > 0 {
		return &token.tokenStatus
	}
	var oauth struct {
		OwnerID   int64    `json:"resource_owner_id"`
		Scopes    []string `json:"scope"`
		ExpiresIn *int64   `json:"expires_in"`
	}
	// This address is outside /api/v4 on the same host.
	if r.Get(ctx, "/oauth/token/info", &oauth, Ask{}) != nil || oauth.OwnerID != user || oauth.Scopes == nil {
		return nil
	}
	out := &tokenStatus{Scopes: oauth.Scopes}
	if oauth.ExpiresIn != nil {
		expires := time.Now().UTC().Add(time.Duration(*oauth.ExpiresIn) * time.Second).Format(time.RFC3339)
		out.ExpiresAt = &expires
	}
	return out
}

// access is whether the account can read r's project, and its level there.
func (r Repo) access(ctx context.Context) (readable bool, level int) {
	type access struct {
		AccessLevel int `json:"access_level"`
	}
	var project struct {
		ID          int64 `json:"id"`
		Permissions struct {
			ProjectAccess *access `json:"project_access"`
			GroupAccess   *access `json:"group_access"`
		} `json:"permissions"`
	}
	if r.Get(ctx, r.Endpoint(), &project, Ask{}) != nil || project.ID <= 0 {
		return false, 0
	}
	if p := project.Permissions.ProjectAccess; p != nil {
		level = p.AccessLevel
	}
	if p := project.Permissions.GroupAccess; p != nil {
		level = max(level, p.AccessLevel)
	}
	return true, level
}
