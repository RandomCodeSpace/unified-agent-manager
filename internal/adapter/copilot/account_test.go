package copilot

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// accountFake adds the account RPCs to fakeClient.
type accountFake struct {
	*fakeClient
	status   copilot.GetAuthStatusResponse
	current  rpc.AccountGetCurrentAuthResult
	loginErr error
	logins   []rpc.AccountLoginRequest
	logouts  []rpc.AccountLogoutRequest
	flow     *fakeFlow
}

func (f *accountFake) DeviceFlow() (deviceFlow, error) {
	if f.flow == nil {
		return nil, errors.New("no sign-in flow")
	}
	return f.flow, nil
}

func (f *accountFake) AuthStatus(context.Context) (*copilot.GetAuthStatusResponse, error) {
	st := f.status
	return &st, nil
}

func (f *accountFake) CurrentAuth(context.Context) (*rpc.AccountGetCurrentAuthResult, error) {
	cur := f.current
	return &cur, nil
}

func (f *accountFake) Login(_ context.Context, req *rpc.AccountLoginRequest) (*rpc.AccountLoginResult, error) {
	f.logins = append(f.logins, *req)
	if f.loginErr != nil {
		return nil, f.loginErr
	}
	f.status = copilot.GetAuthStatusResponse{IsAuthenticated: true, AuthType: copilot.String("user"), Login: copilot.String("octo"), Host: copilot.String(githubHost)}
	return &rpc.AccountLoginResult{StoredInVault: true}, nil
}

func (f *accountFake) Logout(_ context.Context, req *rpc.AccountLogoutRequest) error {
	f.logouts = append(f.logouts, *req)
	f.status = copilot.GetAuthStatusResponse{IsAuthenticated: false, StatusMessage: copilot.String("Not authenticated")}
	return nil
}

func accountProvider(t *testing.T, env map[string]string) (*webProvider, *accountFake) {
	t.Helper()
	old := lookupEnv
	lookupEnv = func(name string) (string, bool) { v, ok := env[name]; return v, ok }
	t.Cleanup(func() { lookupEnv = old })
	fc := &accountFake{fakeClient: &fakeClient{}}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	return p, fc
}

func TestAccountReportsSourceAndEnvVarWithoutCredentials(t *testing.T) {
	p, fc := accountProvider(t, map[string]string{"GITHUB_TOKEN": "secret-value", "GH_TOKEN": ""})
	fc.status = copilot.GetAuthStatusResponse{IsAuthenticated: true, AuthType: copilot.String("gh-cli"), Login: copilot.String("octo"), Host: copilot.String(githubHost), StatusMessage: copilot.String("octo (via gh)")}
	acct, err := p.Account(context.Background())
	if err != nil || !acct.SignedIn || acct.Source != agentapi.AccountGitHubCLI || acct.Login != "octo" || acct.EnvVar != "GITHUB_TOKEN" {
		t.Fatalf("Account = %+v, %v", acct, err)
	}

	// Signed out by a bad environment token: the runtime's reason is shown,
	// and the variable is named by the runtime's current auth.
	fc.status = copilot.GetAuthStatusResponse{StatusMessage: copilot.String("Not authenticated")}
	fc.current = rpc.AccountGetCurrentAuthResult{AuthErrors: []string{"Failed to fetch PAT user login (401): Bad credentials"}}
	acct, err = p.Account(context.Background())
	if err != nil || acct.SignedIn || acct.Source != "" || acct.Message != "Failed to fetch PAT user login (401): Bad credentials" {
		t.Fatalf("signed out Account = %+v, %v", acct, err)
	}
	if !p.signedOut(context.Background()) {
		t.Fatal("signedOut = false while signed out")
	}
}

func TestSignInSendsTheTokenOnlyToTheRuntime(t *testing.T) {
	p, fc := accountProvider(t, nil)
	fc.status = copilot.GetAuthStatusResponse{StatusMessage: copilot.String("Not authenticated")}
	const token = "github_pat_example"
	fc.loginErr = errors.New("Request account.login failed with message: token " + token + " was refused: 401 Unauthorized")
	_, err := p.SignIn(context.Background(), "  "+token+"\n")
	if err == nil || strings.Contains(err.Error(), token) || !strings.Contains(err.Error(), "401 Unauthorized") {
		t.Fatalf("refused SignIn error = %v", err)
	}
	if len(fc.logins) != 1 || fc.logins[0].Token != token || fc.logins[0].Host != githubHost || fc.logins[0].Login != nil {
		t.Fatalf("login requests = %+v", fc.logins)
	}

	fc.loginErr = nil
	acct, err := p.SignIn(context.Background(), token)
	if err != nil || !acct.SignedIn || acct.Source != agentapi.AccountStored || acct.Login != "octo" || acct.Stored == nil || !*acct.Stored {
		t.Fatalf("SignIn = %+v, %v", acct, err)
	}

	// Structured *copilot.RPCError extracts Message directly and still redacts the token.
	fc.loginErr = &copilot.RPCError{Code: -32603, Message: "token " + token + " rejected by GitHub"}
	_, err = p.SignIn(context.Background(), token)
	if !errors.Is(err, agentapi.ErrSignInRejected) || strings.Contains(err.Error(), token) || strings.Contains(err.Error(), "JSON-RPC Error") || !strings.Contains(err.Error(), "rejected by GitHub") {
		t.Fatalf("RPCError SignIn = %v", err)
	}

	for _, bad := range []string{"", "two words", strings.Repeat("x", maxTokenBytes+1)} {
		if _, err := p.SignIn(context.Background(), bad); !errors.Is(err, agentapi.ErrSignInRejected) {
			t.Fatalf("SignIn(%q) = %v", bad, err)
		}
	}
	if len(fc.logins) != 3 {
		t.Fatalf("malformed tokens reached the runtime: %d logins", len(fc.logins))
	}
}

func TestRPCTextExtractsStructuredRPCErrorAndFallsBack(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		err  error
		want string
	}{
		{"plain rpc error", &copilot.RPCError{Code: -32603, Message: "invalid credentials"}, "invalid credentials"},
		{"wrapped rpc error", fmt.Errorf("outer: %w", &copilot.RPCError{Code: -32000, Message: "  rate limited \n"}), "rate limited"},
		{"rpc error with method prefix", &copilot.RPCError{Code: -32603, Message: "Request account.login failed with message: bad token"}, "bad token"},
		{"empty rpc message falls back", &copilot.RPCError{Code: -32603, Message: ""}, "JSON-RPC Error -32603:"},
		{"non-rpc error", errors.New("connection refused"), "connection refused"},
	} {
		if got := rpcText(tc.err); got != tc.want {
			t.Errorf("%s: rpcText = %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestEnvironmentTokenBlocksSignInAndSignOut(t *testing.T) {
	p, fc := accountProvider(t, map[string]string{"COPILOT_GITHUB_TOKEN": "x"})
	if _, err := p.SignIn(context.Background(), "github_pat_example"); !errors.Is(err, agentapi.ErrEnvAccount) || !strings.HasSuffix(err.Error(), "COPILOT_GITHUB_TOKEN") {
		t.Fatalf("SignIn under an environment token = %v", err)
	}
	if _, err := p.SignOut(context.Background()); !errors.Is(err, agentapi.ErrEnvAccount) {
		t.Fatalf("SignOut under an environment token = %v", err)
	}
	if len(fc.logins) != 0 || len(fc.logouts) != 0 {
		t.Fatalf("runtime called: logins %d, logouts %d", len(fc.logins), len(fc.logouts))
	}
}

// Only a stored sign-in is signed out; the GitHub CLI's own sign-in is left
// alone.
func TestSignOutRemovesOnlyAStoredSignIn(t *testing.T) {
	p, fc := accountProvider(t, nil)
	fc.status = copilot.GetAuthStatusResponse{IsAuthenticated: true, AuthType: copilot.String("gh-cli"), Login: copilot.String("octo")}
	if _, err := p.SignOut(context.Background()); !errors.Is(err, agentapi.ErrSignInRejected) || len(fc.logouts) != 0 {
		t.Fatalf("SignOut of a gh sign-in = %v, logouts %d", err, len(fc.logouts))
	}
	fc.status = copilot.GetAuthStatusResponse{IsAuthenticated: true, AuthType: copilot.String("user"), Login: copilot.String("octo"), Host: copilot.String(githubHost)}
	acct, err := p.SignOut(context.Background())
	if err != nil || acct.SignedIn || len(fc.logouts) != 1 {
		t.Fatalf("SignOut = %+v, %v, logouts %d", acct, err, len(fc.logouts))
	}
	user := fc.logouts[0].AuthInfo
	if user == nil || user.Type != rpc.AuthInfoTypeUser || deref(user.Login) != "octo" || user.Host != githubHost {
		t.Fatalf("logout request = %#v", fc.logouts[0].AuthInfo)
	}
}

func TestAccountRestartsASignedOutCLIToFindALoginMadeElsewhere(t *testing.T) {
	p, fc := accountProvider(t, nil)
	started := func() int {
		fc.mu.Lock()
		defer fc.mu.Unlock()
		return fc.started
	}
	fc.status = copilot.GetAuthStatusResponse{StatusMessage: copilot.String("Not authenticated")}
	if acct, err := p.Account(context.Background()); err != nil || acct.SignedIn {
		t.Fatalf("Account = %+v, %v", acct, err)
	}
	// The signed-out CLI was restarted to read a sign-in made outside UAM.
	if n := started(); n != 2 {
		t.Fatalf("CLI started %d times, want 2", n)
	}
	// Within signInRecheck, or with a conversation open, it is not restarted again.
	if _, err := p.Account(context.Background()); err != nil {
		t.Fatal(err)
	}
	p.mu.Lock()
	p.signInChecked = time.Time{}
	p.convs[&conversation{}] = struct{}{}
	p.mu.Unlock()
	if _, err := p.Account(context.Background()); err != nil {
		t.Fatal(err)
	}
	p.mu.Lock()
	clear(p.convs)
	p.mu.Unlock()
	if n := started(); n != 2 {
		t.Fatalf("CLI started %d times, want no more restarts", n)
	}
	// Signed in on the server: the next read reports it.
	fc.status = copilot.GetAuthStatusResponse{IsAuthenticated: true, AuthType: copilot.String("user"), Login: copilot.String("octo"), Host: copilot.String(githubHost)}
	if acct, err := p.Account(context.Background()); err != nil || !acct.SignedIn || acct.Login != "octo" {
		t.Fatalf("Account = %+v, %v", acct, err)
	}
	// A signed-in CLI is not restarted.
	if n := started(); n != 2 {
		t.Fatalf("CLI started %d times, want 2", n)
	}
}

// Signed out, the CLI lists no models, so only the custom models are
// offered; any other listing failure is still an error.
func TestModelsSignedOutOfferTheCustomModels(t *testing.T) {
	p, fc := accountProvider(t, nil)
	p.SetCustomModels([]agentapi.CustomModel{{Name: "mock", BaseURL: "http://127.0.0.1:9/v1", ModelID: "m1", APIKey: "k"}})
	fc.modelsErr = errors.New("Not authenticated. Please authenticate first.")
	models, err := p.Models(context.Background())
	if err != nil || len(models) != 1 || models[0].ID != "mock/m1" {
		t.Fatalf("signed-out Models = %+v, %v", models, err)
	}
	fc.status = copilot.GetAuthStatusResponse{IsAuthenticated: true}
	fc.modelsErr = errors.New("models.list timed out")
	if _, err := p.Models(context.Background()); err == nil || !strings.Contains(err.Error(), "timed out") {
		t.Fatalf("signed-in Models failure = %v", err)
	}
}

// revokedModels is how CLI 1.0.127 fails models.list once GitHub revoked its
// sign-in (probed 2026-12-16).
var revokedModels = &copilot.RPCError{Code: -32603, Message: `Request models.list failed with message: GenericFailure, {"kind":"http","status":401,"statusText":"Unauthorized","body":"unauthorized: token authentication failed\n","hasRequestId":true}`}

// GitHub revoked the sign-in the CLI still reports: CheckAccount finds it
// with models.list, Account and Check keep it until GitHub accepts the
// sign-in again, and a sign-in or sign-out forgets it.
func TestCheckAccountFindsARevokedSignIn(t *testing.T) {
	// Check needs a copilot on PATH that reports its version.
	dir := t.TempDir()
	mustOK(t, os.WriteFile(filepath.Join(dir, "copilot"), []byte("#!/bin/sh\necho 'GitHub Copilot CLI "+minCLIVersion+".'\n"), 0o755))
	t.Setenv("PATH", dir)
	p, fc := accountProvider(t, nil)
	fc.status = octoStatus
	acct, err := p.CheckAccount(context.Background())
	if err != nil || !acct.SignedIn || acct.Rejected != "" {
		t.Fatalf("accepted sign-in: %+v, %v", acct, err)
	}
	fc.mu.Lock()
	fc.modelsErr = revokedModels
	fc.mu.Unlock()
	want := "GitHub answered 401: unauthorized: token authentication failed"
	if acct, err = p.CheckAccount(context.Background()); err != nil || !acct.SignedIn || acct.Rejected != want {
		t.Fatalf("revoked sign-in: %+v, %v", acct, err)
	}
	if acct, err = p.Account(context.Background()); err != nil || acct.Rejected != want {
		t.Fatalf("Account after the check: %+v, %v", acct, err)
	}
	if err := p.Check(context.Background()); !errors.Is(err, agentapi.ErrSignInRevoked) || !errors.Is(err, agentapi.ErrSignedOut) {
		t.Fatalf("Check with a revoked sign-in = %v", err)
	}
	// Another failure says nothing about the sign-in: the refusal stays.
	fc.mu.Lock()
	fc.modelsErr = errors.New("connection reset")
	fc.mu.Unlock()
	if acct, _ = p.CheckAccount(context.Background()); acct.Rejected != want {
		t.Fatalf("after an unrelated failure: %+v", acct)
	}
	// GitHub accepts the sign-in again, fixed outside UAM.
	fc.mu.Lock()
	fc.modelsErr = nil
	fc.mu.Unlock()
	if err := p.Check(context.Background()); err != nil {
		t.Fatalf("Check once GitHub accepts the sign-in = %v", err)
	}
	if acct, _ = p.Account(context.Background()); acct.Rejected != "" {
		t.Fatalf("Account once GitHub accepts the sign-in: %+v", acct)
	}
	// A sign-in made here forgets a refusal.
	fc.mu.Lock()
	fc.modelsErr = revokedModels
	fc.mu.Unlock()
	_, _ = p.CheckAccount(context.Background())
	p.signInChanged()
	if acct, _ = p.Account(context.Background()); acct.Rejected != "" {
		t.Fatalf("Account after a sign-in: %+v", acct)
	}
}

func TestUnauthorizedReadsOnlyA401(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		want string
		ok   bool
	}{
		{"revoked", revokedModels, "GitHub answered 401: unauthorized: token authentication failed", true},
		{"no body", &copilot.RPCError{Code: -32603, Message: `failed with message: GenericFailure, {"status":401}`}, "GitHub answered 401", true},
		{"server error", &copilot.RPCError{Code: -32603, Message: `failed with message: GenericFailure, {"status":500,"body":"oops"}`}, "", false},
		{"not json", errors.New("status 401 {broken"), "", false},
		{"plain", errors.New("connection reset"), "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got, ok := unauthorized(tc.err); got != tc.want || ok != tc.ok {
				t.Fatalf("unauthorized = %q, %v", got, ok)
			}
		})
	}
}
