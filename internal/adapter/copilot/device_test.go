package copilot

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// fakeFlow is the CLI's sign-in flow: Advance returns steps in order, then
// waits until its context ends.
type fakeFlow struct {
	mu       sync.Mutex
	beginErr error
	// advanceErr fails the next Advance; cancelErr fails Cancel.
	advanceErr, cancelErr error
	steps                 []rpc.AccountAuthenticateStep
	begins                []rpc.AccountAuthenticateBeginRequest
	advances              []rpc.AccountAuthenticateAdvanceRequest
	cancels               int
}

func (f *fakeFlow) Begin(_ context.Context, req rpc.AccountAuthenticateBeginRequest) (*rpc.AccountAuthenticateFlow, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.begins = append(f.begins, req)
	if f.beginErr != nil {
		return nil, f.beginErr
	}
	return &rpc.AccountAuthenticateFlow{FlowID: "flow-1"}, nil
}

func (f *fakeFlow) Advance(ctx context.Context, req *rpc.AccountAuthenticateAdvanceRequest) (rpc.AccountAuthenticateStep, error) {
	f.mu.Lock()
	f.advances = append(f.advances, *req)
	if err := f.advanceErr; err != nil {
		f.mu.Unlock()
		return nil, err
	}
	if len(f.steps) == 0 {
		f.mu.Unlock()
		<-ctx.Done()
		return nil, ctx.Err()
	}
	step := f.steps[0]
	f.steps = f.steps[1:]
	f.mu.Unlock()
	return step, nil
}

func (f *fakeFlow) Cancel(context.Context, *rpc.AccountAuthenticateFlow) (*rpc.AccountAuthenticateCancelResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cancels++
	return &rpc.AccountAuthenticateCancelResult{}, f.cancelErr
}

func (f *fakeFlow) counts() (begins, cancels int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.begins), f.cancels
}

var (
	deviceStep = &rpc.AccountAuthenticateStepDeviceCode{UserCode: "AB12-CD34", VerificationURI: "https://github.com/login/device", ExpiresIn: 899, Interval: 5}
	signedIn   = &rpc.AccountAuthenticateStepCompleted{Account: rpc.Account{AccountID: "https://github.com:octo", Login: "octo", Host: githubHost}}
	octoStatus = copilot.GetAuthStatusResponse{IsAuthenticated: true, AuthType: copilot.String("user"), Login: copilot.String("octo"), Host: copilot.String(githubHost)}
)

// deviceFlowProvider is accountProvider whose CLI runs flow.
func deviceFlowProvider(t *testing.T, env map[string]string, steps ...rpc.AccountAuthenticateStep) (*webProvider, *accountFake, *fakeFlow) {
	t.Helper()
	p, fc := accountProvider(t, env)
	fc.flow = &fakeFlow{steps: steps}
	return p, fc, fc.flow
}

func TestDeviceSignInShowsTheCodeAndRestartsTheCLI(t *testing.T) {
	p, fc, flow := deviceFlowProvider(t, nil, deviceStep, signedIn)
	fc.status = copilot.GetAuthStatusResponse{StatusMessage: copilot.String("Not authenticated")}
	if _, err := p.Account(context.Background()); err != nil {
		t.Fatal(err)
	}
	var shown []agentapi.DeviceCode
	// The flow saves the sign-in; the restarted runtime uses it.
	fc.status = octoStatus
	acct, err := p.DeviceSignIn(context.Background(), func(c agentapi.DeviceCode) { shown = append(shown, c) })
	if err != nil || !acct.SignedIn || acct.Login != "octo" || acct.Source != agentapi.AccountStored {
		t.Fatalf("DeviceSignIn = %+v, %v", acct, err)
	}
	if len(shown) != 1 || shown[0] != (agentapi.DeviceCode{URL: "https://github.com/login/device", Code: "AB12-CD34"}) {
		t.Fatalf("shown = %+v", shown)
	}
	if gh, ok := flow.begins[0].(rpc.AccountAuthenticateBeginRequestGitHub); len(flow.begins) != 1 || !ok || gh.Method == nil || *gh.Method != rpc.AuthenticateMethodDeviceCode {
		t.Fatalf("begins = %+v", flow.begins)
	}
	if _, cancels := flow.counts(); cancels != 0 {
		t.Fatalf("a completed flow was cancelled %d times", cancels)
	}
	fc.mu.Lock()
	started, stopped := fc.started, fc.stopped
	fc.mu.Unlock()
	// The signed-out read restarted the CLI once already.
	if started != 3 || stopped != 2 {
		t.Fatalf("CLI started %d, stopped %d times; want a restart", started, stopped)
	}
}

// With no system keychain the CLI asks before it stores the sign-in in its
// own file; uam allows it, and only one code is shown.
func TestDeviceSignInWithoutAKeychainAllowsPlaintextStorage(t *testing.T) {
	p, fc, flow := deviceFlowProvider(t, nil, deviceStep, &rpc.AccountAuthenticateStepPlaintextConsentRequired{}, signedIn)
	fc.status = octoStatus
	shown := 0
	acct, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) { shown++ })
	if err != nil || !acct.SignedIn || shown != 1 {
		t.Fatalf("DeviceSignIn = %+v, %v, shown %d", acct, err, shown)
	}
	if len(flow.advances) != 3 || flow.advances[1].AllowPlaintext != nil || flow.advances[2].AllowPlaintext == nil || !*flow.advances[2].AllowPlaintext {
		t.Fatalf("advances = %+v", flow.advances)
	}
}

func TestDeviceSignInFailuresSayWhy(t *testing.T) {
	consents := make([]rpc.AccountAuthenticateStep, maxSignInSteps)
	for i := range consents {
		consents[i] = &rpc.AccountAuthenticateStepPlaintextConsentRequired{}
	}
	for _, tc := range []struct {
		name    string
		steps   []rpc.AccountAuthenticateStep
		begin   error
		advance error
		want    string
		// cancelled: the flow was still running, so UAM cancels it.
		cancelled bool
	}{
		{"expired", []rpc.AccountAuthenticateStep{deviceStep, &rpc.AccountAuthenticateStepFailed{Reason: rpc.AccountAuthenticateFailureOther, Message: "Device code expired before authorization completed"}}, nil, nil, "the sign-in was refused: Device code expired before authorization completed", false},
		{"reason only", []rpc.AccountAuthenticateStep{deviceStep, &rpc.AccountAuthenticateStepFailed{Reason: rpc.AccountAuthenticateFailureTenantDenied}}, nil, nil, "the sign-in was refused: tenant-denied", false},
		{"cancelled by the CLI", []rpc.AccountAuthenticateStep{deviceStep, &rpc.AccountAuthenticateStepFailed{Reason: rpc.AccountAuthenticateFailureCancelled}}, nil, nil, context.Canceled.Error(), false},
		{"begin refused", nil, errors.New("Unknown method account.authenticate.begin"), nil, "start the Copilot sign-in: Unknown method account.authenticate.begin", false},
		{"advance refused", nil, nil, errors.New("connection reset"), "copilot sign-in: connection reset", true},
		{"unsupported step", []rpc.AccountAuthenticateStep{&rpc.AccountAuthenticateStepOpenURL{URL: "https://github.com/login/oauth"}}, nil, nil, "a step UAM does not support: open-url", true},
		{"no end", consents, nil, nil, "copilot sign-in did not finish", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, _, flow := deviceFlowProvider(t, nil, tc.steps...)
			flow.beginErr, flow.advanceErr = tc.begin, tc.advance
			// A refused cancel is only logged.
			flow.cancelErr = errors.New("flow gone")
			_, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) {})
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("DeviceSignIn error = %v, want %q", err, tc.want)
			}
			// Only a flow the CLI left running is cancelled.
			if _, cancels := flow.counts(); (cancels == 1) != tc.cancelled {
				t.Fatalf("cancels = %d", cancels)
			}
		})
	}
}

// A CLI that cannot start fails the sign-in before any flow.
func TestDeviceSignInWithoutACLI(t *testing.T) {
	old := lookupEnv
	lookupEnv = func(string) (string, bool) { return "", false }
	t.Cleanup(func() { lookupEnv = old })
	p := newWebProvider(func() (sdkClient, error) { return nil, errors.New("no copilot binary") }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	if _, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) {}); err == nil || !strings.Contains(err.Error(), "no copilot binary") {
		t.Fatalf("DeviceSignIn = %v", err)
	}
}

func TestDeviceSignInIsRefusedBeforeTheFlowBegins(t *testing.T) {
	p, _, flow := deviceFlowProvider(t, map[string]string{"GH_TOKEN": "secret-value"}, deviceStep, signedIn)
	if _, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) {}); !errors.Is(err, agentapi.ErrEnvAccount) {
		t.Fatalf("with an environment token: %v", err)
	}
	lookupEnv = func(string) (string, bool) { return "", false }
	p.mu.Lock()
	p.convs[&conversation{}] = struct{}{}
	p.mu.Unlock()
	if _, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) {}); !errors.Is(err, agentapi.ErrSignInRejected) || !strings.Contains(err.Error(), "close the open Copilot threads") {
		t.Fatalf("with an open conversation: %v", err)
	}
	p.mu.Lock()
	clear(p.convs)
	p.mu.Unlock()
	if begins, _ := flow.counts(); begins != 0 {
		t.Fatalf("the flow began %d times", begins)
	}
}

// A cancelled sign-in cancels the flow, so the CLI stops polling GitHub.
func TestDeviceSignInCanceledCancelsTheFlow(t *testing.T) {
	p, _, flow := deviceFlowProvider(t, nil, deviceStep)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := p.DeviceSignIn(ctx, func(agentapi.DeviceCode) { cancel() })
		done <- err
	}()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("canceled DeviceSignIn = %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("DeviceSignIn kept waiting after cancel")
	}
	if _, cancels := flow.counts(); cancels != 1 {
		t.Fatalf("flow cancelled %d times", cancels)
	}
}

// The same code again is a poll: it is shown once.
func TestDeviceSignInShowsARepeatedCodeOnce(t *testing.T) {
	again := *deviceStep
	again.Interval = 0
	p, fc, _ := deviceFlowProvider(t, nil, &again, &again, signedIn)
	fc.status = octoStatus
	shown := 0
	if _, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) { shown++ }); err != nil || shown != 1 {
		t.Fatalf("DeviceSignIn = %v, shown %d", err, shown)
	}
}

// A conversation that opens while the code waits for approval keeps its CLI:
// the restart is refused and the sign-in says why.
func TestDeviceSignInDoesNotRestartUnderAConversationOpenedMeanwhile(t *testing.T) {
	p, fc, _ := deviceFlowProvider(t, nil, deviceStep, signedIn)
	if _, err := p.Account(context.Background()); err != nil {
		t.Fatal(err)
	}
	fc.mu.Lock()
	before := fc.stopped
	fc.mu.Unlock()
	conv := &conversation{}
	t.Cleanup(func() { p.mu.Lock(); clear(p.convs); p.mu.Unlock() })
	_, err := p.DeviceSignIn(context.Background(), func(agentapi.DeviceCode) {
		p.mu.Lock()
		p.convs[conv] = struct{}{}
		p.mu.Unlock()
	})
	if !errors.Is(err, agentapi.ErrSignInRejected) || !strings.Contains(err.Error(), "close the open Copilot threads") {
		t.Fatalf("DeviceSignIn error = %v", err)
	}
	fc.mu.Lock()
	stopped := fc.stopped
	fc.mu.Unlock()
	p.mu.Lock()
	_, open := p.convs[conv]
	running := p.client != nil
	p.mu.Unlock()
	if stopped != before || !open || !running || conv.closed {
		t.Fatalf("CLI stopped %d more times, conversation open %v, client running %v, closed %v", stopped-before, open, running, conv.closed)
	}
}

// waitProcessGone fails unless the process whose pid is in pidFile ends
// within a few seconds; a zombie counts as ended.
func waitProcessGone(t *testing.T, pidFile string) {
	t.Helper()
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatal(err)
	}
	pid := strings.TrimSpace(string(raw))
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		stat, err := os.ReadFile("/proc/" + pid + "/stat")
		if _, rest, ok := strings.Cut(string(stat), ") "); err != nil || ok && strings.HasPrefix(rest, "Z") {
			return
		}
	}
	_ = exec.Command("kill", "-9", pid).Run()
	t.Fatalf("child %s kept running", pid)
}
