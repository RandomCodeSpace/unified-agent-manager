package agentapi

import (
	"context"
	"errors"
	"fmt"
)

var (
	// ErrSignedOut is returned, wrapped, by Provider.Check when the runtime
	// is installed but has no usable account sign-in.
	ErrSignedOut = errors.New("the provider is signed out")
	// ErrCLITooOld is matched, through errors.Is, by Provider.Check's error
	// when the installed runtime CLI is older than the oldest release this
	// uam drives: the provider cannot start until the CLI is updated.
	ErrCLITooOld = errors.New("the provider's CLI is too old")
	// ErrNoAnswer is matched, through errors.Is, by Provider.Check's error
	// when the runtime did not answer in time. It says nothing about whether
	// the provider can run: the service keeps what it knew and asks again.
	ErrNoAnswer = errors.New("the provider's CLI did not answer in time")
	// ErrEnvAccount refuses a sign-in or sign-out while a token in the
	// service environment takes precedence over any stored sign-in.
	ErrEnvAccount = errors.New("a token in the service environment takes precedence")
	// ErrSignInRejected wraps the runtime's refusal of a sign-in or
	// sign-out, such as a token GitHub did not accept.
	ErrSignInRejected = errors.New("the sign-in was refused")
	// ErrSignInRevoked is returned, wrapped, by Provider.Check while the
	// runtime reports a sign-in its host refuses, revoked or expired
	// (Account.Rejected). It is also ErrSignedOut.
	ErrSignInRevoked = fmt.Errorf("the provider's host refuses its sign-in: %w", ErrSignedOut)
)

// Account sources: how a signed-in runtime gets its credential.
const (
	// AccountStored is a sign-in the runtime stored, by its own login
	// command or by AccountManager.SignIn.
	AccountStored = "stored"
	// AccountEnv is a token in a service environment variable (EnvVar).
	AccountEnv = "env"
	// AccountGitHubCLI is the GitHub CLI's own sign-in.
	AccountGitHubCLI = "gh-cli"
	// AccountOther is any other source the runtime reports.
	AccountOther = "other"
)

// Account is a provider runtime's sign-in, shared by all its conversations.
// It never carries a credential.
type Account struct {
	SignedIn bool   `json:"signed_in"`
	Login    string `json:"login,omitempty"`
	Host     string `json:"host,omitempty"`
	// Source is one of the Account* constants; "" while signed out.
	Source string `json:"source,omitempty"`
	// EnvVar names the service environment variable whose token takes
	// precedence over a stored sign-in; its value is never reported.
	EnvVar string `json:"env_var,omitempty"`
	// Message is the runtime's sanitized status or error text.
	Message string `json:"message,omitempty"`
	// Stored is false after a SignIn the runtime could not keep: it lasts
	// until the runtime stops.
	Stored *bool `json:"stored,omitempty"`
	// Rejected is the host's sanitized reason for refusing the sign-in the
	// runtime still reports (revoked or expired), found by
	// AccountChecker.CheckAccount; empty while none was refused.
	Rejected string `json:"rejected,omitempty"`
}

// AccountChecker is implemented by an AccountManager whose runtime reports
// a saved sign-in without asking its host whether it still works.
// CheckAccount reads the sign-in as Account does and also makes one call the
// host must accept; a refusal comes back in Account.Rejected.
type AccountChecker interface {
	CheckAccount(ctx context.Context) (Account, error)
}

// AccountManager is implemented by a provider whose Capabilities.Account is
// true. A change applies to every conversation of the runtime.
type AccountManager interface {
	Account(ctx context.Context) (Account, error)
	// SignIn validates and stores token as the runtime's sign-in. The token
	// goes to the runtime only; it is never logged or kept.
	SignIn(ctx context.Context, token string) (Account, error)
	// SignOut removes the stored sign-in in effect.
	SignOut(ctx context.Context) (Account, error)
}

// DeviceCode is what a person enters at URL to approve a device sign-in.
type DeviceCode struct {
	URL  string `json:"verification_uri"`
	Code string `json:"user_code"`
}

// DeviceSignInManager is implemented by a provider whose
// Capabilities.DeviceSignIn is true: its runtime signs in through GitHub's
// device flow, so the person approves in their own browser and no token
// passes through here.
type DeviceSignInManager interface {
	// DeviceSignIn starts the flow, calls show with the code to enter, and
	// returns once the sign-in is approved and in effect, refused, expired,
	// or ctx ends.
	DeviceSignIn(ctx context.Context, show func(DeviceCode)) (Account, error)
}
