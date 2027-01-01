package web

import (
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// gitLabHostSettings are the saved GitLab hosts with their tokens, read
// when a credential is resolved.
func (m *Manager) gitLabHostSettings() []store.WebGitLabHost {
	cfg, err := m.store.Load()
	if err != nil {
		return nil
	}
	return cfg.WebSettings.GitLabHosts
}

const (
	maxGitLabHosts      = 32
	maxGitLabTokenBytes = 4096
)

// checkGitLabHosts refuses a settings change naming an invalid or repeated
// host, an unknown credential source or a token that cannot be one.
func checkGitLabHosts(list []GitLabHostPatch) error {
	if len(list) > maxGitLabHosts {
		return newError(http.StatusBadRequest, "at most %d GitLab hosts can be configured", maxGitLabHosts)
	}
	seen := make(map[string]bool, len(list))
	for _, h := range list {
		host := codehost.CleanHost(h.Host)
		switch {
		case host == "":
			return newError(http.StatusBadRequest, "a GitLab host must be a host name such as gitlab.example.com, or gitlab.example.com:8443 when it has a port")
		case seen[host]:
			return newError(http.StatusBadRequest, "GitLab host %s is listed twice", host)
		case !codehost.ValidSource(strings.ToLower(strings.TrimSpace(h.AuthSource))):
			return newError(http.StatusBadRequest, "auth_source must be auto, pat, env, gcm or glab")
		case len(h.Token) > maxGitLabTokenBytes || strings.ContainsFunc(strings.TrimSpace(h.Token), func(r rune) bool { return r <= ' ' || r == 0x7f }):
			return newError(http.StatusBadRequest, "a GitLab token must be one word of at most %d bytes", maxGitLabTokenBytes)
		}
		seen[host] = true
	}
	return nil
}

// mergeGitLabHosts is the stored list a checked change makes: a host keeps
// its saved token, even one this process cannot decrypt, unless the change
// brings a new one or clears it. A host whose sign-in changes is marked with
// now, or a later time than its last mark.
func mergeGitLabHosts(list []GitLabHostPatch, saved []store.WebGitLabHost, now time.Time) []store.WebGitLabHost {
	out := make([]store.WebGitLabHost, 0, len(list))
	for _, h := range list {
		next := store.WebGitLabHost{Host: codehost.CleanHost(h.Host), AuthSource: strings.ToLower(strings.TrimSpace(h.AuthSource))}
		if next.AuthSource == "auto" {
			next.AuthSource = ""
		}
		var old store.WebGitLabHost
		if i := slices.IndexFunc(saved, func(s store.WebGitLabHost) bool { return s.Host == next.Host }); i >= 0 {
			old = saved[i]
		}
		tok := strings.TrimSpace(h.Token)
		switch {
		case tok != "":
			next.Token = tok
		case !h.ClearToken:
			next.Token, next.SealedToken, next.TokenError = old.Token, old.SealedToken, old.TokenError
		}
		next.ChangedAt = old.ChangedAt
		if tok != "" || next != old {
			next.ChangedAt = now.UTC()
			if !next.ChangedAt.After(old.ChangedAt) {
				next.ChangedAt = old.ChangedAt.Add(time.Nanosecond)
			}
		}
		out = append(out, next)
	}
	return out
}

// gitLabHostsView is the settings view of stored GitLab hosts: no tokens.
func gitLabHostsView(list []store.WebGitLabHost) []GitLabHostSetting {
	var out []GitLabHostSetting
	for _, h := range list {
		out = append(out, GitLabHostSetting{Host: h.Host, AuthSource: h.AuthSource, TokenPresent: h.Token != "", TokenError: h.TokenError, ChangedAt: h.ChangedAt})
	}
	return out
}
