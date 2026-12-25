package agentapi

import (
	"context"
	"errors"
)

var (
	// ErrCLIIncompatible wraps the provider SDK's refusal of a runtime
	// release, with the SDK's reason. Nothing was installed.
	ErrCLIIncompatible = errors.New("this uam cannot drive that release")
	// ErrCLIBusy refuses a restart while conversations are still open on
	// the runtime. Nothing was stopped.
	ErrCLIBusy = errors.New("conversations are still open on the runtime")
)

// Why an update of a runtime failed (CLIUpdateError.Cause). The service counts
// them, so they name no host and quote no text.
const (
	CLIRefused      = "refused" // the package source does not give out the release
	CLINetwork      = "network"
	CLITime         = "time"
	CLIRoomOrRights = "room_or_rights"
	CLIIncompatible = "incompatible" // ErrCLIIncompatible
	CLIOther        = "other"
)

// CLIUpdateError is a failed update of a runtime. Text, when set, tells the
// owner in place of Err, which says what was seen.
type CLIUpdateError struct {
	Cause, Text string
	Err         error
}

func (e *CLIUpdateError) Error() string { return e.Err.Error() }
func (e *CLIUpdateError) Unwrap() error { return e.Err }

// CLIRelease is a provider runtime's installed and newest release.
type CLIRelease struct {
	// Installed is the version installed, which the next start runs.
	Installed string
	// Latest is the newest stable release; Newer is true when it is newer
	// than Installed. The adapter compares them: version schemes are its own.
	Latest string
	Newer  bool
	// Manual says why the runtime cannot be updated from here, such as an
	// install the adapter does not manage; empty when it can.
	Manual string
	// Minimum, set when Installed is older, is the oldest release this uam
	// drives: the runtime cannot start until it is updated.
	Minimum string
}

// CLIUpdater is implemented by a provider whose Capabilities.CLIUpdate is
// true: it updates its runtime, but only to a release its SDK accepts.
type CLIUpdater interface {
	// CLIRelease reads the installed and newest release. With an error,
	// Installed may still be set when only the newest could not be read.
	CLIRelease(ctx context.Context) (CLIRelease, error)
	// CLIInstalled reads the installed release alone, and asks no server.
	CLIInstalled(ctx context.Context) (string, error)
	// UpdateCLI installs version, a Latest that CLIRelease reported. A
	// release the SDK refuses fails with ErrCLIIncompatible, and a failure
	// whose cause is known is a *CLIUpdateError. A running
	// runtime keeps serving, conversations opened meanwhile included; only
	// the start of a new one waits while the files are replaced. ctx bounds
	// the whole update.
	UpdateCLI(ctx context.Context, version string) error
	// RestartCLI stops a running runtime whose release was replaced (see
	// CLIOutdated), so the next use starts the installed one. New starts
	// wait meanwhile, and quiesce is called first to close idle
	// conversations; its error, or anything still running on the runtime
	// (ErrCLIBusy), leaves it running for a later call. With no such runtime
	// it does nothing and returns nil.
	RestartCLI(ctx context.Context, quiesce func() error) error
	// CLIOutdated reports whether a running runtime runs a release replaced
	// on disk since it started, by UpdateCLI or by an install made outside
	// uam; RestartCLI then restarts it like an update's.
	CLIOutdated() bool
	// RestartRuntime stops the running runtime whatever runs on it, so the
	// next use starts a new one with fresh connections. A running turn ends
	// as cancelled with reason as its note; an idle conversation ends and
	// reopens on its next use. New starts wait meanwhile. With no runtime
	// running it does nothing and returns nil.
	RestartRuntime(ctx context.Context, reason string) error
	// RuntimeStalls counts the turns the running runtime's model requests
	// stalled twice in since it started; zero after a restart.
	RuntimeStalls() int
}

// CLISetup is what a provider's CLI needs on this machine and what is here.
type CLISetup struct {
	// Found is false without the CLI on PATH; Install is the command that
	// installs it.
	Found   bool
	Install string
	// Installed is its release, "" with Err when it does not report one;
	// Minimum is the oldest one this uam drives, TooOld says Installed is older.
	Installed, Minimum string
	TooOld             bool
	Err                error
	// NodeMinimum is the oldest Node.js the CLI runs on, "" when it needs none.
	// Node is the version on PATH, "" without one.
	NodeMinimum, Node string
	NodeTooOld        bool
}

// CLIInspector is implemented by a provider that can tell how its CLI is set
// up without asking the network and without starting a runtime.
type CLIInspector interface {
	CLISetup(ctx context.Context) CLISetup
	// RuntimeAccount reads the sign-in of the runtime that is running. It
	// starts and restarts none, and records nothing: without one running is
	// false. Rejected is what CheckAccount found last.
	RuntimeAccount(ctx context.Context) (acct Account, running bool, err error)
}
