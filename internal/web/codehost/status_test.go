package codehost

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

const statusPath = "projects/group%2Fsub%2Frepo"

// statusAnswers are those about the account 7 and its personal token.
func statusAnswers() map[string]codehosttest.Answer {
	return map[string]codehosttest.Answer{
		"user":                        {Body: `{"id":7,"username":"alex","name":"Alex Morgan","email":"private@example.test","token":"glpat-private"}`},
		"personal_access_tokens/self": {Body: `{"id":4,"scopes":["api","read_repository"],"expires_at":"2027-01-31","token":"glpat-private"}`},
		statusPath:                    {Body: `{"id":12,"permissions":{"project_access":{"access_level":20},"group_access":{"access_level":40}}}`},
	}
}

// The answer has what the page shows, in its names, and nothing that is private.
func TestStatus(t *testing.T) {
	t.Parallel()
	for project, want := range map[bool]string{
		false: `{"installed":false,"auth_source":"env","checked_at":"0001-01-01T00:00:00Z","hostname":"gitlab.example.com","authenticated":true,"username":"alex","name":"Alex Morgan","token":{"scopes":["api","read_repository"],"expires_at":"2027-01-31"}}`,
		true:  `{"installed":false,"auth_source":"env","checked_at":"0001-01-01T00:00:00Z","hostname":"gitlab.example.com","authenticated":true,"username":"alex","name":"Alex Morgan","token":{"scopes":["api","read_repository"],"expires_at":"2027-01-31"},"project":{"path":"group/sub/repo","readable":true,"access_level":40}}`,
	} {
		gate := gitLabClientFake(t, statusAnswers())
		if got := codehosttest.JSON(gate.Status(t.Context(), project)); got != want {
			t.Errorf("project %v = %s", project, got)
		}
		if asked := strings.Contains(gitLabCalls(gate), statusPath); asked != project {
			t.Errorf("the project was asked for = %v, want %v", asked, project)
		}
	}
}

func TestStatusUnknownMetadataAndProjectAccess(t *testing.T) {
	t.Parallel()
	refused := codehosttest.Answer{Status: http.StatusNotFound, Body: `{"message":"glpat-private diagnostic"}`}
	got := gitLabClientFake(t, map[string]codehosttest.Answer{
		"user":                        {Body: `{"id":7,"username":"alex"}`},
		"personal_access_tokens/self": refused, "/oauth/token/info": refused, statusPath: refused,
	}).Status(t.Context(), true)
	if !got.Authenticated || got.Token != nil || got.Project == nil || got.Project.Readable || got.Project.AccessLevel != 0 {
		t.Fatalf("unknown access must stay unknown: %+v", got)
	}
	b, _ := json.Marshal(got)
	if strings.Contains(string(b), "private") {
		t.Fatal("GitLab diagnostic escaped into status")
	}
}

func TestStatusOAuthMetadata(t *testing.T) {
	t.Parallel()
	for _, owner := range []string{"7", "8"} {
		t.Run(owner, func(t *testing.T) {
			t.Parallel()
			got := gitLabClientFake(t, map[string]codehosttest.Answer{
				"user":              {Body: `{"id":7,"username":"alex"}`},
				"/oauth/token/info": {Body: `{"resource_owner_id":` + owner + `,"scope":["api","write_repository"],"expires_in":7200}`},
			}).Status(t.Context(), false)
			if !got.Authenticated {
				t.Fatal("OAuth account not recognized")
			}
			if owner != "7" {
				if got.Token != nil {
					t.Fatal("returned another account's token metadata")
				}
				return
			}
			if got.Token == nil || len(got.Token.Scopes) != 2 || got.Token.ExpiresAt == nil {
				t.Fatalf("OAuth metadata = %+v", got.Token)
			}
			expires, err := time.Parse(time.RFC3339, *got.Token.ExpiresAt)
			if err != nil || time.Until(expires) < 119*time.Minute || time.Until(expires) > 121*time.Minute {
				t.Fatalf("OAuth expiry = %v, %v", expires, err)
			}
		})
	}
}

func TestStatusUnavailable(t *testing.T) {
	t.Parallel()
	t.Run("no-credentials", func(t *testing.T) {
		t.Parallel()
		gate := gitLabClientFake(t, statusAnswers())
		gate.c.getenv = func(string) string { return "" }
		got := gate.Status(t.Context(), true)
		if got.Authenticated || got.AuthSource != SourceNone || got.Hostname != codehosttest.Host || !strings.Contains(got.Message, "No GitLab credentials") || got.Project.Path != gate.Path || gitLabCalls(gate) != "" {
			t.Fatalf("status = %+v", got)
		}
	})
	t.Run("authentication", func(t *testing.T) {
		t.Parallel()
		gate := gitLabClientFake(t, statusAnswers())
		gate.c.getenv = func(name string) string {
			return map[string]string{"GITLAB_HOST": codehosttest.Host, "GITLAB_TOKEN": "glpat-wrong-private"}[name]
		}
		got := gate.Status(t.Context(), false)
		if got.Authenticated || got.Username != "" || !strings.Contains(got.Message, "did not accept") || strings.Contains(got.Message, "private") {
			t.Fatalf("status = %+v", got)
		}
	})
	// A host with a port is asked on it, with glab's sign-in for it.
	t.Run("port", func(t *testing.T) {
		t.Parallel()
		const at = codehosttest.Host + ":8443"
		c := gitLabClientFake(t, statusAnswers()).c
		c.getenv = func(string) string { return "" }
		tools(map[string]string{"glab config get user --host " + at: "alex\n", "glab config get token --host " + at: codehosttest.Token + "\n"})(c)
		if got := c.At(t.Context(), at).Status(t.Context(), false); !got.Authenticated || got.Hostname != at || got.AuthSource != "glab" {
			t.Fatalf("status = %+v", got)
		}
	})
	// Without a sign-in for the port the message names the command for it.
	t.Run("port without sign-in", func(t *testing.T) {
		t.Parallel()
		const at = codehosttest.Host + ":8443"
		c := gitLabClientFake(t, statusAnswers()).c
		c.getenv = func(name string) string { return map[string]string{"GITLAB_HOST": at}[name] }
		tools(map[string]string{"glab config get user --host " + codehosttest.Host: "alex\n", "glab config get token --host " + codehosttest.Host: codehosttest.Token + "\n"})(c)
		if got := c.At(t.Context(), at).Status(t.Context(), false); got.Authenticated || !strings.Contains(got.Message, "glab auth login --hostname "+at+" ") {
			t.Fatalf("status = %+v", got)
		}
	})
	// What is not about the credential is not said of it.
	t.Run("no-answer", func(t *testing.T) {
		t.Parallel()
		for status, want := range map[int]string{
			http.StatusBadGateway: "GitLab could not complete the request (status 502). Try again later.",
			http.StatusOK:         ErrPage.Error() + ".",
			http.StatusForbidden:  "GitLab did not accept the credential.",
		} {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "text/html")
				w.WriteHeader(status)
				_, _ = io.WriteString(w, "<html></html>")
			}))
			t.Cleanup(srv.Close)
			if got := gitLabTestClient(srv).At(t.Context(), codehosttest.Host).Status(t.Context(), false); got.Authenticated || !strings.HasPrefix(got.Message, want) {
				t.Errorf("%d: status = %+v", status, got)
			}
		}
	})
	t.Run("slow", func(t *testing.T) {
		t.Parallel()
		gate := gitLabClientFake(t, statusAnswers())
		ctx, cancel := context.WithCancel(t.Context())
		gate.c.http.Transport = codehosttest.RoundTrip(func(r *http.Request) (*http.Response, error) {
			<-r.Context().Done()
			return nil, r.Context().Err()
		})
		_ = gate.source(t.Context()) // the wait is for GitLab's answer
		for cause, want := range map[error]string{ErrSlow: ErrSlow.Error() + ".", nil: "context deadline exceeded."} {
			late, stop := context.WithTimeoutCause(t.Context(), 20*time.Millisecond, cause)
			defer stop()
			if got := gate.Status(late, false); got.Authenticated || got.Message != want {
				t.Errorf("cause %v: status = %+v", cause, got)
			}
		}
		cancel()
		if got := gate.Status(ctx, false); got.Authenticated || got.Message != "context canceled." {
			t.Errorf("cancelled: status = %+v", got)
		}
	})
}
