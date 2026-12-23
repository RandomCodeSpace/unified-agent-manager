package copilot

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
)

// newSDKClient points the SDK at the installed CLI, which lists skills by
// name only.
func newSDKClient() (sdkClient, error) { return newSDKClientListing(true) }

// newSDKClientListing is newSDKClient with the choice of skill list:
// skillNames sets skillListBudget.
func newSDKClientListing(skillNames bool) (sdkClient, error) {
	path, err := resolveCopilot()
	if err != nil {
		return nil, err
	}
	return sdkClientAt(nativeCopilot(path), true, skillNames), nil
}

// installedCLI is the CLI binary newSDKClient starts now, and its file.
func installedCLI() (string, os.FileInfo, error) {
	path, err := resolveCopilot()
	if err != nil {
		return "", nil, err
	}
	path = nativeCopilot(path)
	info, err := os.Stat(path)
	return path, info, err
}

// sdkClientAt points the SDK at the CLI at path, retaining the user's login
// and configuration. Disable shell history in the runtime and its children
// and turn on the feature assisted permissions need, without changing the
// service environment or the manual web terminal. export adds the local
// usage export; a client that runs no model leaves it out, so it creates no
// export file. skillNames sets skillListBudget. OpenSpec's telemetry and
// update check are off for every command the CLI runs. The service took
// the custom model keys out of its environment (store.TakeCustomModelKeys)
// and gives the CLI each key with the session (byom).
func sdkClientAt(path string, export, skillNames bool) sdkClient {
	env := slices.DeleteFunc(os.Environ(), func(kv string) bool { return strings.HasPrefix(kv, journalRotation+"=") })
	env = append(withFeatureFlag(env, "AUTO_APPROVAL"), "HISTFILE="+os.DevNull, "HISTSIZE=0")
	env = withDefault(env, wsMaxAge, "15")
	env = spectools.OpenSpecOffline(env)
	if skillNames {
		env = withDefault(env, skillListBudget, "1")
	}
	if owner := cliOwner(); owner != "" {
		env = append(env, CLIOwnerEnv+"="+owner)
	}
	var telemetry *copilot.TelemetryConfig
	if export {
		var err error
		if telemetry, err = usageTelemetry(env, os.UserHomeDir); err != nil {
			log.Warn("copilot local usage export unavailable; SDK usage remains enabled")
		}
	}
	a := sdkClientAdapter{c: copilot.NewClient(&copilot.ClientOptions{
		Mode:          copilot.ModeCodingAgent,
		Runtime:       copilot.SpawnedStdioConnection{Path: path, Env: env},
		ClientInfo:    &copilot.ClientInfo{ApplicationName: "uam"},
		Observability: copilot.ClientObservabilityOptions{Telemetry: telemetry},
	})}
	if telemetry != nil && telemetry.FilePath != "" {
		a.export = telemetry.FilePath
	}
	return a
}

// journalRotation is the size in bytes at which the CLI moves the older part
// of a session's events.jsonl to numbered files beside it at a compaction.
// uam reads the whole journal from events.jsonl, so it starts the CLI without
// it: the CLI then never rotates (probed on CLI 1.0.127 and 1.0.129).
const journalRotation = "COPILOT_SESSION_EVENT_LOG_ROTATION_BYTES"

// wsMaxAge caps the age (seconds) at which the CLI still reuses its model
// WebSocket. A firewall or proxy that drops an idle tunnel without closing it
// leaves the CLI sending the next request into a dead socket, where it hangs
// with no timeout. GitHub's side does not end such a socket in time: a
// healthy idle socket stayed open past 40 s, and a blackholed one was closed
// about 61 s after its last traffic, after two unanswered pings. So a socket
// older than 15 s at reuse is replaced instead. Probed on CLI 1.0.127
// (2026-12-16): unset, a turn after a silent drop hung for 240 s; at 15 it
// answered in 3 s. Undocumented CLI setting (1.0.103); the owner's own value
// wins.
const wsMaxAge = "COPILOT_CLI_WEBSOCKET_MAX_CONNECTION_AGE_SECS"

// skillListBudget is the CLI's budget, in characters, for describing skills
// in every request (15,000 unless set). At 1 it describes none and lists
// every skill by name, which the skill tool still invokes; the model finds
// one by what it is for with skillSearch. The descriptions
// filled the budget on any machine with a few dozen skills, in every call of
// every Thread and subagent. 0 means unset to the CLI; the owner's own value
// wins.
const skillListBudget = "SKILL_CHAR_BUDGET"

// withDefault returns env with key=value added unless env already sets key.
func withDefault(env []string, key, value string) []string {
	if slices.ContainsFunc(env, func(kv string) bool { return strings.HasPrefix(kv, key+"=") }) {
		return env
	}
	return append(env, key+"="+value)
}

// cliFeatureFlags lists the CLI's enabled feature flags, comma-separated.
const cliFeatureFlags = "COPILOT_CLI_ENABLED_FEATURE_FLAGS"

// withFeatureFlag returns a copy of env whose CLI feature flags include
// flag, added to the flags env sets, if any. AUTO_APPROVAL is the CLI's gate
// for the assisted permission mode.
func withFeatureFlag(env []string, flag string) []string {
	out := slices.Clone(env)
	for i := len(out) - 1; i >= 0; i-- {
		flags, ok := strings.CutPrefix(out[i], cliFeatureFlags+"=")
		if !ok {
			continue
		}
		switch {
		case slices.ContainsFunc(strings.Split(flags, ","), func(f string) bool { return strings.TrimSpace(f) == flag }):
		case flags == "":
			out[i] += flag
		default:
			out[i] += "," + flag
		}
		return out
	}
	return append(out, cliFeatureFlags+"="+flag)
}

const (
	cliMissing = "GitHub Copilot CLI (copilot) is not installed or not on PATH"
	// cliInstallCommand installs the CLI in the user's home with GitHub's own
	// script. Unlike the npm package it needs no Node.js, and no root where
	// npm's global folder belongs to the system.
	cliInstallCommand = "curl -fsSL https://gh.io/copilot-install | bash"
	// cliUpdateCommand updates the CLI npm installed.
	cliUpdateCommand = "npm install -g " + copilotPackage
	// minNodeMajor is the oldest Node.js the CLI's npm package supports
	// (docs.github.com, "Installing GitHub Copilot CLI").
	minNodeMajor = 22
	// startAgain ends an error the browser shows with what makes the running
	// service see a changed PATH.
	startAgain = ", then start uam web again from that shell (uam web stop, then uam web)"
)

func resolveCopilot() (string, error) {
	path, err := exec.LookPath("copilot")
	if err != nil {
		return "", errors.New(cliMissing + ". On the server, run " + cliInstallCommand + startAgain)
	}
	if nodeScript(path) {
		if _, err := exec.LookPath("node"); err != nil {
			return "", fmt.Errorf("%s is a Node.js script but node is not on PATH. On the server, install Node.js %d or newer%s", path, minNodeMajor, startAgain)
		}
	}
	return path, nil
}

// CheckSetup looks on PATH for the Copilot CLI and, when npm installed it, the
// Node.js it needs, for uam web to report at start. It returns what is missing
// or too old and the steps that fix it, or "" when the CLI is ready.
func CheckSetup(ctx context.Context) (problem string, fix []string) {
	ctx, cancel := context.WithTimeout(ctx, webCheckTimeout)
	defer cancel()
	path, err := exec.LookPath("copilot")
	if err != nil {
		return cliMissing, []string{cliInstallCommand}
	}
	fromNPM := nodeScript(path)
	if fromNPM {
		if node := nodeProblem(ctx); node != "" {
			return fmt.Sprintf("the GitHub Copilot CLI needs Node.js %d or newer, and %s", minNodeMajor, node),
				[]string{fmt.Sprintf("Install Node.js %d or newer: https://nodejs.org/en/download", minNodeMajor)}
		}
	}
	installed, err := cliVersion(ctx, path)
	switch {
	case err != nil:
		return err.Error(), nil
	case !belowMinimum(installed):
		return "", nil
	case fromNPM:
		fix = []string{cliUpdateCommand}
	default:
		fix = []string{"copilot update"}
	}
	return fmt.Sprintf("the installed Copilot CLI %s is too old for this uam, which needs %s or newer", installed, minCLIVersion), fix
}

// nodeProblem says why the node on PATH cannot run the CLI's npm package, or
// "" when it can or does not tell its version.
func nodeProblem(ctx context.Context) string {
	path, err := exec.LookPath("node")
	if err != nil {
		return "node is not on PATH"
	}
	if version, tooOld := nodeVersion(ctx, path); tooOld {
		return "node is " + cleanText(version)
	}
	return ""
}

// nodeVersion is what the node at path says it is, "" when it does not run,
// and whether that is older than minNodeMajor.
func nodeVersion(ctx context.Context, path string) (version string, tooOld bool) {
	version, err := runCLI(ctx, webCheckTimeout, path, "--version")
	if err != nil {
		return "", false
	}
	major, _, _ := strings.Cut(strings.TrimPrefix(version, "v"), ".")
	n, err := strconv.Atoi(major)
	return version, err == nil && n < minNodeMajor
}

func nodeScript(path string) bool {
	f, err := os.Open(path) // #nosec G304 -- resolveCopilot supplies the service owner's PATH executable; only its bounded shebang is read.
	if err != nil {
		return false
	}
	defer func() { _ = f.Close() }()
	line, _ := bufio.NewReader(io.LimitReader(f, 256)).ReadString('\n')
	return strings.HasPrefix(line, "#!") && strings.Contains(line, "node")
}

// nativeCopilot returns the platform binary the npm loader at path runs,
// found the way Node resolves it from the loader, so the process the SDK
// starts, pings and kills is the CLI itself. Through the loader the CLI is
// the loader's child, and killing the loader leaves a hung CLI running. It
// returns path when path is not the npm loader, this Linux's C library
// cannot be told, or no platform package is installed.
func nativeCopilot(path string) string {
	target, err := filepath.EvalSymlinks(path)
	if err != nil || !nodeScript(target) {
		return path
	}
	platforms := []string{runtime.GOOS}
	if runtime.GOOS == "linux" {
		switch lddLibc(lddPath) {
		case "glibc":
		case "musl":
			platforms = []string{"linuxmusl", "linux"}
		default:
			return path
		}
	}
	arch := runtime.GOARCH
	if arch == "amd64" {
		arch = "x64"
	}
	for _, platform := range platforms {
		pkg := filepath.Join("node_modules", copilotPackage+"-"+platform+"-"+arch)
		for dir := filepath.Dir(target); ; dir = filepath.Dir(dir) {
			if filepath.Base(dir) != "node_modules" {
				if bin := packageBinary(filepath.Join(dir, pkg)); bin != "" {
					return bin
				}
			}
			if dir == filepath.Dir(dir) {
				break
			}
		}
	}
	return path
}

// lddPath is the ldd nativeCopilot reads the C library from. Tests replace
// it.
var lddPath = "/usr/bin/ldd"

// lddLibc names the C library ldd at path belongs to, as the npm loader's
// detect-libc reads it: "musl", "glibc", or "" when it does not tell.
func lddLibc(path string) string {
	b, err := os.ReadFile(path) // #nosec G304 -- the system ldd, or a test fixture.
	switch {
	case err != nil:
		return ""
	case strings.Contains(string(b), "musl"):
		return "musl"
	case strings.Contains(string(b), "GNU C Library"):
		return "glibc"
	}
	return ""
}

// packageBinary returns the executable the npm package in dir exports as
// its main entry, or "" when there is none.
func packageBinary(dir string) string {
	b, err := os.ReadFile(filepath.Join(dir, "package.json")) // #nosec G304 -- inside the service owner's copilot install found from PATH.
	if err != nil {
		return ""
	}
	var pkg struct {
		Exports json.RawMessage `json:"exports"`
	}
	if json.Unmarshal(b, &pkg) != nil {
		return ""
	}
	var entry string
	if json.Unmarshal(pkg.Exports, &entry) != nil {
		var entries map[string]json.RawMessage
		if json.Unmarshal(pkg.Exports, &entries) != nil || json.Unmarshal(entries["."], &entry) != nil {
			return ""
		}
	}
	bin := filepath.Join(dir, filepath.FromSlash(entry))
	if !strings.HasPrefix(bin, dir+string(filepath.Separator)) {
		return ""
	}
	if info, err := os.Stat(bin); err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o111 == 0 {
		return ""
	}
	return bin
}
