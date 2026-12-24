package codehost

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

var gitHubLogin = regexp.MustCompile(`^[A-Za-z0-9-]{1,39}$`)

// gitHubRole is login's role on r, a repository on GitHub, "" when login is no
// collaborator.
func (r Repo) gitHubRole(ctx context.Context, login string) (string, error) {
	if !gitHubLogin.MatchString(login) {
		return "", nil
	}
	out, err := r.CLI(ctx, "api", "repos/"+r.Path+"/collaborators/"+login+"/permission")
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
