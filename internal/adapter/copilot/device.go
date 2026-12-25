package copilot

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const (
	// deviceSignInTimeout is how long GitHub keeps a device code.
	deviceSignInTimeout = 15 * time.Minute
	// maxLoginOutput bounds what is kept of a command's error output.
	maxLoginOutput = 8 << 10
	// maxSignInSteps bounds the steps one sign-in may take.
	maxSignInSteps = 32
)

// deviceFlow is the CLI's sign-in flow (account.authenticate), owned by the
// SDK connection that began it.
type deviceFlow interface {
	Begin(ctx context.Context, req rpc.AccountAuthenticateBeginRequest) (*rpc.AccountAuthenticateFlow, error)
	Advance(ctx context.Context, req *rpc.AccountAuthenticateAdvanceRequest) (rpc.AccountAuthenticateStep, error)
	Cancel(ctx context.Context, flow *rpc.AccountAuthenticateFlow) (*rpc.AccountAuthenticateCancelResult, error)
}

func (a sdkClientAdapter) DeviceFlow() (deviceFlow, error) {
	server, err := a.server()
	if err != nil {
		return nil, err
	}
	return server.Account.Authenticate(), nil
}

// DeviceSignIn signs the CLI in through GitHub's device flow. show gets the
// code to enter at GitHub; the person approves in their own browser and no
// token passes through uam. With no system keychain the CLI asks before it
// stores the sign-in in its own config file, readable only by its user;
// uam allows it. The flow saves the account without making it the one in
// use, so the CLI is restarted afterwards: a new CLI uses it. That would end
// open conversations, so it is refused while any is open, before the flow
// and again at the restart.
func (p *webProvider) DeviceSignIn(ctx context.Context, show func(agentapi.DeviceCode)) (agentapi.Account, error) {
	if name := envTokenVar(); name != "" {
		return agentapi.Account{}, fmt.Errorf("%w: %s", agentapi.ErrEnvAccount, name)
	}
	if p.openConversations() > 0 {
		return agentapi.Account{}, fmt.Errorf("%w: close the open Copilot threads first; signing in restarts Copilot", agentapi.ErrSignInRejected)
	}
	ac, err := p.accountClient(ctx)
	if err != nil {
		return agentapi.Account{}, err
	}
	flows, err := ac.DeviceFlow()
	if err != nil {
		return agentapi.Account{}, err
	}
	if err := deviceLogin(ctx, flows, show); err != nil {
		return agentapi.Account{}, err
	}
	if err := p.restartClient(ctx); errors.Is(err, agentapi.ErrCLIBusy) {
		return agentapi.Account{}, fmt.Errorf("%w: the sign-in is saved, but Copilot started work meanwhile and signing in restarts it; close the open Copilot threads, then sign in again", agentapi.ErrSignInRejected)
	} else if err != nil {
		log.Warn("restart copilot CLI after sign-in failed", "error", err)
	}
	p.signInChanged()
	if ac, err = p.accountClient(ctx); err != nil {
		return agentapi.Account{}, err
	}
	return readAccount(ctx, ac)
}

// deviceLogin runs one device-code flow to its end, calling show with the
// code. A flow that does not complete is cancelled, so the CLI stops polling
// GitHub for it.
func deviceLogin(ctx context.Context, flows deviceFlow, show func(agentapi.DeviceCode)) error {
	lctx, cancel := context.WithTimeout(ctx, deviceSignInTimeout)
	defer cancel()
	method := rpc.AuthenticateMethodDeviceCode
	flow, err := flows.Begin(lctx, rpc.AccountAuthenticateBeginRequestGitHub{Method: &method})
	if err != nil {
		return fmt.Errorf("start the Copilot sign-in: %s", rpcText(err))
	}
	ended := false
	defer func() {
		if !ended {
			cctx, ccancel := context.WithTimeout(context.WithoutCancel(ctx), webAuthTimeout)
			defer ccancel()
			if _, err := flows.Cancel(cctx, flow); err != nil {
				log.Debug("cancel copilot sign-in failed", "error", rpcText(err))
			}
		}
	}()
	shown := ""
	req := &rpc.AccountAuthenticateAdvanceRequest{FlowID: flow.FlowID}
	for range maxSignInSteps {
		step, err := flows.Advance(lctx, req)
		switch {
		case ctx.Err() != nil:
			return ctx.Err()
		case lctx.Err() != nil:
			return errCodeExpired
		case err != nil:
			return fmt.Errorf("copilot sign-in: %s", rpcText(err))
		}
		req = &rpc.AccountAuthenticateAdvanceRequest{FlowID: flow.FlowID}
		switch s := step.(type) {
		case *rpc.AccountAuthenticateStepDeviceCode:
			if code := s.VerificationURI + " " + s.UserCode; code != shown {
				shown = code
				show(agentapi.DeviceCode{URL: s.VerificationURI, Code: s.UserCode})
				break
			}
			// The same code again: wait as long as GitHub asks between polls.
			sleepCtx(lctx, time.Duration(max(s.Interval, 1))*time.Second)
		case *rpc.AccountAuthenticateStepPlaintextConsentRequired:
			allow := true
			req.AllowPlaintext = &allow
			log.Info("copilot sign-in: no system keychain, the sign-in is kept in Copilot's own config file")
		case *rpc.AccountAuthenticateStepCompleted:
			ended = true
			return nil
		case *rpc.AccountAuthenticateStepFailed:
			ended = true
			return signInFailure(s)
		default:
			return fmt.Errorf("copilot sign-in asked for a step UAM does not support: %s", cleanText(string(step.Kind())))
		}
	}
	return errors.New("copilot sign-in did not finish")
}

// sleepCtx waits d, or less if ctx ends first.
func sleepCtx(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
	case <-ctx.Done():
	}
}

// signInFailure is the reason shown for a flow the CLI ended without
// signing in.
func signInFailure(s *rpc.AccountAuthenticateStepFailed) error {
	msg := cleanText(s.Message)
	switch {
	case s.Reason == rpc.AccountAuthenticateFailureCancelled:
		return context.Canceled
	case msg == "":
		msg = cleanText(string(s.Reason))
	}
	return fmt.Errorf("%w: %s", agentapi.ErrSignInRejected, msg)
}

// copilotSettings is the CLI's settings file: settings.json in COPILOT_HOME,
// else in ~/.copilot.
func copilotSettings() (string, error) {
	home, _ := lookupEnv("COPILOT_HOME")
	if home == "" {
		dir, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		home = filepath.Join(dir, ".copilot")
	}
	return filepath.Join(home, "settings.json"), nil
}

// errCodeExpired is a device code not approved before UAM's deadline.
var errCodeExpired = fmt.Errorf("%w: the code expired; start again", agentapi.ErrSignInRejected)

func (p *webProvider) openConversations() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.convs)
}

// restartClient stops the running CLI so the next call starts one that reads
// the current sign-in. Stopping it would end the conversations and utility
// prompts on it, so it refuses (ErrCLIBusy) while any is open; the check and
// the stop share the lock, so none starts between.
func (p *webProvider) restartClient(ctx context.Context) error {
	p.mu.Lock()
	p.awaitStartLocked()
	if p.client == nil {
		p.mu.Unlock()
		return nil
	}
	if n := len(p.convs) + p.utilities; n > 0 {
		p.mu.Unlock()
		return fmt.Errorf("%w (%d)", agentapi.ErrCLIBusy, n)
	}
	c := p.detachLocked()
	p.mu.Unlock()
	return p.stopDetached(ctx, c)
}

// detachLocked clears the running client and its watchdog, so the next call
// starts a new CLI, and returns it; nil when none runs. The caller holds mu.
func (p *webProvider) detachLocked() sdkClient {
	c := p.client
	if c != nil {
		p.client, p.outdated = nil, false
		close(p.stop)
		p.stop = nil
	}
	return c
}

// stopDetached stops a client detachLocked returned.
func (p *webProvider) stopDetached(ctx context.Context, c sdkClient) error {
	err := stopClient(ctx, c)
	if rerr := p.releaseClientUsage(c); rerr != nil {
		log.Warn("release stopped copilot usage ownership failed", "error", rerr)
	}
	return err
}

// boundedBuffer keeps the first maxLoginOutput bytes written to it. The buffer is
// no embedded one: io.Copy would find its ReadFrom, which keeps all.
type boundedBuffer struct{ kept bytes.Buffer }

func (b *boundedBuffer) Write(p []byte) (int, error) {
	if room := maxLoginOutput - b.kept.Len(); room > 0 {
		b.kept.Write(p[:min(len(p), room)])
	}
	return len(p), nil
}

func (b *boundedBuffer) String() string { return b.kept.String() }
