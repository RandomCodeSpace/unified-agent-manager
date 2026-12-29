package copilot

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/mod/semver"
	"golang.org/x/sys/unix"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const (
	// cliCommandTimeout bounds each version, release and npm folder read.
	cliCommandTimeout = 30 * time.Second
	// cliDownloadTimeout bounds the download of a release, which can be slow
	// behind a proxy: npm and movingBody end one that stands still long before.
	// cliUpdateTimeout bounds the rest of the update, the install included.
	cliDownloadTimeout = time.Hour
	cliUpdateTimeout   = 10 * time.Minute
	copilotPackage     = "@github/copilot"
	// maxReleaseBytes bounds a release archive download; maxSumsBytes its
	// checksum list.
	maxReleaseBytes = 512 << 20
	maxSumsBytes    = 64 << 10
	// minCLIVersion is the Copilot CLI release paired with SDK v2.0.16.
	minCLIVersion = "1.0.129"
)

// cliStallTimeout is how long a download can stand still, as npm's own limit
// (fetch-timeout). A proxy can check the whole archive before it sends the
// first byte. Tests shorten it.
var cliStallTimeout = 5 * time.Minute

var (
	// installedVersionExpr finds the version `copilot --version` prints,
	// which may be a prerelease such as 1.0.93-1.
	installedVersionExpr = regexp.MustCompile(`\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?`)
	// releaseExpr is a stable release, the only kind offered.
	releaseExpr = regexp.MustCompile(`^\d+\.\d+\.\d+$`)
	// releaseBase is where Copilot CLI releases are published: /latest
	// redirects to the newest stable tag, and each tag holds one archive
	// per platform with a SHA256SUMS.txt. Tests point it at a local server.
	releaseBase = "https://github.com/github/copilot-cli/releases"
)

// probeClient builds the SDK client an update starts on a staged release,
// the way the runtime's is built: the SDK's protocol handshake is what says
// whether it can drive that release. Tests replace it.
var probeClient = func(path string) sdkClient { return sdkClientAt(nativeCopilot(path), false) }

// cliInstall is how the copilot on PATH was put there, which decides how
// it is updated: with the npm that installed it, or by replacing the
// standalone binary the install script, a Homebrew cask or a person placed.
type cliInstall struct {
	path   string // copilot on PATH
	target string // the file it resolves to
	pkg    string // the folder of npm's package with target
	npm    string // the npm that manages it; empty for a standalone binary
	manual string // why it cannot be updated here; empty when it can
}

// locateCLI finds the installed copilot and how it is managed.
func locateCLI(ctx context.Context) (cliInstall, error) {
	path, err := resolveCopilot()
	if err != nil {
		return cliInstall{}, err
	}
	target, err := filepath.EvalSymlinks(path)
	if err != nil {
		return cliInstall{}, fmt.Errorf("resolve %s: %w", path, err)
	}
	inst := cliInstall{path: path, target: target}
	// npm's global command resolves to the loader in its package folder.
	folder := filepath.FromSlash("/node_modules/" + copilotPackage)
	if at := strings.Index(target, folder+string(filepath.Separator)); at >= 0 {
		inst.pkg = target[:at+len(folder)]
		inst.npm, inst.manual, err = npmFor(ctx, path, target)
		return inst, err
	}
	switch {
	case releaseAsset() == "":
		inst.manual = "Copilot CLI updates here support Linux and macOS on x64 and arm64; update it the way it was installed"
	case unix.Access(filepath.Dir(target), unix.W_OK) != nil:
		inst.manual = fmt.Sprintf("Copilot CLI at %s is in a folder this user cannot write; update it the way it was installed", target)
	}
	inst.manual = cleanText(inst.manual)
	return inst, nil
}

// CLIInstalled reads the installed CLI's version, which asks no source.
func (p *webProvider) CLIInstalled(ctx context.Context) (string, error) {
	path, err := resolveCopilot()
	if err != nil {
		return "", err
	}
	return askVersion(ctx, path)
}

// CLIRelease reads the installed CLI's version and the newest stable
// release: from npm, with the npm configuration in effect for the service
// user, when npm installed it; else from the published releases.
func (p *webProvider) CLIRelease(ctx context.Context) (agentapi.CLIRelease, error) {
	var rel agentapi.CLIRelease
	// Before npm is asked: the installed version is known without its answer.
	var err error
	if rel.Installed, err = p.CLIInstalled(ctx); err != nil {
		return rel, err
	}
	if belowMinimum(rel.Installed) {
		rel.Minimum = minCLIVersion
	}
	inst, err := locateCLI(ctx)
	if err != nil {
		return rel, err
	}
	latest, err := latestRelease(ctx, inst, rel.Installed)
	if err != nil {
		return rel, err
	}
	rel.Latest, rel.Manual = latest, inst.manual
	rel.Newer = newerRelease(latest, rel.Installed) && !belowMinimum(latest)
	return rel, nil
}

// belowMinimum reports whether version is older than minCLIVersion. A
// suffixed build of it (1.0.129-1) is not; a version that is not valid
// semver is never taken for too old.
func belowMinimum(version string) bool {
	v := "v" + version
	return semver.IsValid(v) && semver.Compare(v, "v"+minCLIVersion+"-0") < 0
}

// cliTooOld reports an installed CLI older than minCLIVersion.
type cliTooOld struct{ installed string }

// Is makes the error agentapi.ErrCLITooOld for the service.
func (cliTooOld) Is(target error) bool { return target == agentapi.ErrCLITooOld }

func (e cliTooOld) Error() string {
	return fmt.Sprintf("the installed Copilot CLI %s is too old for this uam. Update to %s or newer in Settings", e.installed, minCLIVersion)
}

// tooOldError is a CLI start the SDK refused, in words the owner can act on
// when the installed CLI is older than minCLIVersion; else nil.
func tooOldError(ctx context.Context, startErr error) error {
	var old cliTooOld
	if errors.As(startErr, &old) {
		return old
	}
	if !strings.Contains(startErr.Error(), "protocol version mismatch") {
		return nil
	}
	path, err := resolveCopilot()
	if err != nil {
		return nil
	}
	installed, err := cliVersion(ctx, path)
	if err != nil || !belowMinimum(installed) {
		return nil
	}
	log.Warn("the installed copilot CLI is too old for this uam", "version", installed, "error", startErr)
	return cliTooOld{installed}
}

// latestRelease is the newest stable release that the source gives out, as far
// as the source says so.
func latestRelease(ctx context.Context, inst cliInstall, installed string) (string, error) {
	if inst.npm == "" {
		return latestPublished(ctx)
	}
	latest, err := runCLI(ctx, cliCommandTimeout, inst.npm, "view", copilotPackage+"@latest", "version")
	if err != nil {
		err = fmt.Errorf("npm view %s: %w", copilotPackage, err)
		if updateCause(err) != agentapi.CLIRefused {
			return "", err
		}
	}
	// A source can name a latest version that it does not give out yet, or
	// npm's own settings can hold it back. npm then says which one it takes.
	if inst.manual == "" && (err != nil || newerRelease(latest, installed)) {
		offered, offerErr := offeredRelease(ctx, inst.npm)
		switch {
		case offered != "":
			return offered, nil
		case ctx.Err() != nil:
			return "", ctx.Err()
		case err == nil && offerErr != nil && updateCause(offerErr) == agentapi.CLIRefused:
			return "", offerErr // nor any other release
		}
	}
	if err != nil {
		return "", err
	}
	if !releaseExpr.MatchString(latest) {
		return "", fmt.Errorf("npm reported no stable release of %s: %s", copilotPackage, cleanText(latest))
	}
	return latest, nil
}

// offeredRE is the copilot package in npm's list of what it would install: as
// JSON, or a line of text before it from npm 10.
var offeredRE = regexp.MustCompile(`(?m)(?:"name":\s*"` + copilotPackage + `",\s*"version":\s*"|^add ` + copilotPackage + ` )(\d+\.\d+\.\d+)(?:"|\s*$)`)

// offeredRelease is the newest stable release npm would install, "" when it
// does not say. Nothing is installed.
func offeredRelease(ctx context.Context, npm string) (string, error) {
	dir, err := os.MkdirTemp("", "uam-copilot-")
	if err != nil {
		return "", err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	out, err := runCLI(ctx, cliCommandTimeout, npm, "install", "--dry-run", "--json", "--prefix", dir, "--no-save", "--no-audit", "--no-fund", copilotPackage+"@>=1.0.0")
	if err != nil {
		log.Debug("npm did not say which copilot release it takes", "error", err)
		return "", fmt.Errorf("npm install --dry-run %s: %w", copilotPackage, err)
	}
	if found := offeredRE.FindStringSubmatch(out); found != nil {
		return found[1], nil
	}
	return "", nil
}

// latestPublished reads the newest stable release from where /latest
// redirects, which prereleases never are.
func latestPublished(ctx context.Context) (string, error) {
	rctx, cancel := context.WithTimeout(ctx, cliCommandTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(rctx, http.MethodGet, releaseBase+"/latest", nil)
	if err != nil {
		return "", err
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("read the newest Copilot CLI release: %w", err)
	}
	_ = resp.Body.Close()
	loc := resp.Header.Get("Location")
	version := strings.TrimPrefix(path.Base(loc), "v")
	if resp.StatusCode/100 != 3 || !releaseExpr.MatchString(version) {
		return "", fmt.Errorf("the newest Copilot CLI release is not published where expected (HTTP %d)", resp.StatusCode)
	}
	return version, nil
}

// UpdateCLI installs version the way the installed CLI was installed. It
// first stages version and starts an SDK client on it, so a release the SDK
// refuses is never installed for real. Then it puts version in place while
// starts of a new CLI wait; a running CLI keeps serving its conversations,
// and new ones, until RestartCLI stops it.
func (p *webProvider) UpdateCLI(ctx context.Context, version string) (err error) {
	if !releaseExpr.MatchString(version) {
		return fmt.Errorf("%q is not a Copilot CLI release", version)
	}
	if belowMinimum(version) {
		return fmt.Errorf("the Copilot CLI %s release is older than %s, the oldest this uam drives", version, minCLIVersion)
	}
	inst, err := locateCLI(ctx)
	if err != nil {
		return err
	}
	if inst.manual != "" {
		return errors.New(inst.manual)
	}
	// What npm installed is replaced by a rename, so its successor is made on
	// the same disk: beside it, with a name that npm leaves alone.
	place, name := "", "uam-copilot-"
	if inst.npm != "" {
		place, name = filepath.Dir(inst.pkg), stagingName
		unlock, err := lockFolder(place)
		if err != nil {
			return err
		}
		defer unlock()
	}
	dir, err := os.MkdirTemp(place, name)
	if err != nil {
		return updateFailure(fmt.Errorf("create the Copilot CLI staging folder: %w", err), false)
	}
	defer func() {
		if errors.Is(err, errEarlierKept) {
			return
		}
		if err := os.RemoveAll(dir); err != nil {
			log.Warn("remove the copilot staging folder failed", "dir", dir, "error", err)
		}
	}()
	staged, err := stageRelease(ctx, inst.npm, dir, version)
	if err != nil {
		return updateFailure(err, true)
	}
	ctx, cancel := context.WithTimeout(ctx, cliUpdateTimeout)
	defer cancel()
	return updateFailure(p.installStaged(ctx, inst, dir, staged, version), false)
}

// installStaged starts an SDK client on staged, the copilot of the release in
// dir, then puts the release in place of inst.
func (p *webProvider) installStaged(ctx context.Context, inst cliInstall, dir, staged, version string) error {
	if err := probeRelease(ctx, staged, version); err != nil {
		return err
	}
	release, err := p.holdStarts()
	if err != nil {
		return err
	}
	defer release()
	// The package folder is moved aside and the binary is renamed over, so the
	// running CLI's files are never written to.
	if inst.npm != "" {
		err = replacePackage(inst, dir, func() error { return installedIs(ctx, inst.path, version) })
	} else {
		err = replaceBinary(staged, inst.target)
	}
	if err != nil {
		return err
	}
	p.mu.Lock()
	p.outdated = p.client != nil
	p.mu.Unlock()
	release()
	if inst.npm != "" {
		return nil
	}
	err = installedIs(ctx, inst.path, version)
	if errors.Is(err, errOtherVersion) {
		return err
	}
	if err != nil {
		// The release is in place, so the update stands: the restart starts
		// it and the next check reads its version. Failing here would leave
		// the replaced CLI running with no restart to come.
		log.Warn("read the copilot CLI version after the update failed", "version", version, "error", err)
	}
	return nil
}

var errOtherVersion = errors.New("the update did not change the version")

// installedIs is nil when the copilot at path runs version.
func installedIs(ctx context.Context, path, version string) error {
	installed, err := cliVersion(ctx, path)
	if err != nil {
		return err
	}
	if installed != version {
		return fmt.Errorf("%w: copilot reports %s after installing %s", errOtherVersion, installed, version)
	}
	return nil
}

// stagingName starts the name of the folder a release is staged in beside the
// installed package.
const stagingName = ".copilot-uam-new-"

// errEarlierKept is a failed update that left the earlier CLI in its staging
// folder.
var errEarlierKept = errors.New("the earlier Copilot CLI could not be put back")

// lockFolder keeps other uam services of this computer from an update in the
// folder dir until unlock. A disk without locks gives none.
func lockFolder(dir string) (unlock func(), err error) {
	f, err := os.Open(dir) // #nosec G304 -- the folder of npm's own copilot package.
	if err != nil {
		return nil, err
	}
	unlock = func() { _ = f.Close() }
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); errors.Is(err, syscall.EWOULDBLOCK) {
		unlock()
		return nil, errors.New("another UAM updates the Copilot CLI now")
	}
	return unlock, nil
}

// replacePackage puts the package npm staged in dir in place of inst's, and
// puts the old one back unless works then says that the new one does. npm's
// own global install would download the release again, and one that is broken
// off or gets no program for this computer leaves no copilot that works.
func replacePackage(inst cliInstall, dir string, works func() error) error {
	staged := stagedPackage(dir)
	command, err := filepath.Rel(inst.pkg, inst.target)
	if err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(staged, command)); err != nil {
		return fmt.Errorf("the release has no %s, which the installed command starts: %w", command, err)
	}
	if err := exchangeFolders(staged, inst.pkg); err != nil {
		return err
	}
	if err := works(); err != nil {
		if back := exchangeFolders(staged, inst.pkg); back != nil {
			return errors.Join(err, fmt.Errorf("%w from %s: %w", errEarlierKept, dir, back))
		}
		return err
	}
	// Of updates that ended with their service: the lock says that none runs.
	left, _ := filepath.Glob(filepath.Join(filepath.Dir(dir), stagingName+"*"))
	for _, old := range left {
		if err := os.RemoveAll(old); err != nil {
			log.Warn("remove a copilot staging folder failed", "dir", old, "error", err)
		}
	}
	return nil
}

// exchangeFolders gives staged and installed each other's place, in one step
// where the disk can, so that there is a copilot at each moment.
func exchangeFolders(staged, installed string) error {
	err := atomicfile.Exchange(staged, installed)
	if !errors.Is(err, errors.ErrUnsupported) && !errors.Is(err, syscall.EINVAL) {
		return err
	}
	return exchangeByRenames(staged, installed)
}

func exchangeByRenames(staged, installed string) error {
	aside := staged + "-aside"
	if err := os.Rename(staged, aside); err != nil {
		return err
	}
	if err := os.Rename(installed, staged); err != nil {
		return errors.Join(err, os.Rename(aside, staged))
	}
	if err := os.Rename(aside, installed); err != nil {
		if back := os.Rename(staged, installed); back != nil {
			return errors.Join(err, fmt.Errorf("%w from %s: %w", errEarlierKept, staged, back))
		}
		return err
	}
	return nil
}

// stagedPackage is the copilot package that npm put below the prefix dir.
func stagedPackage(dir string) string {
	return filepath.Join(dir, "lib", "node_modules", filepath.FromSlash(copilotPackage))
}

// stageRelease downloads version into dir, with npm unless it is empty, and
// returns the copilot in it.
func stageRelease(ctx context.Context, npm, dir, version string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, cliDownloadTimeout)
	defer cancel()
	if npm != "" {
		return stageNPM(ctx, npm, dir, version)
	}
	return stageBinary(ctx, dir, version)
}

// stageNPM has npm install version globally below the prefix dir, as it would be
// installed, and returns the copilot in it.
func stageNPM(ctx context.Context, npm, dir, version string) (string, error) {
	install := func(name string) error {
		pkg := name + "@" + version
		if _, err := runCLI(ctx, cliDownloadTimeout, npm, "install", "-g", "--prefix", dir, "--no-audit", "--no-fund", pkg); err != nil {
			return fmt.Errorf("npm install %s: %w", pkg, err)
		}
		return nil
	}
	// The program itself is in an optional package. npm leaves out one it
	// cannot get, refused or broken off, and still reports success. Asked for
	// by its name, npm says what is wrong, or has it for the second time.
	for range 2 {
		if err := install(copilotPackage); err != nil {
			return "", err
		}
		platform, missing := missingPlatform(stagedPackage(dir))
		if !missing {
			return filepath.Join(dir, "bin", "copilot"), nil
		}
		if platform == "" {
			break
		}
		if err := install(platform); err != nil {
			return "", err
		}
		if err := os.RemoveAll(stagedPackage(dir)); err != nil {
			return "", err
		}
	}
	return "", errors.New("npm installed the Copilot CLI without its program for this computer")
}

// missingPlatform reports whether the copilot package pkg has none of the
// packages with its program that it names, and which one is for this computer,
// "" when that cannot be told.
func missingPlatform(pkg string) (name string, missing bool) {
	data, err := os.ReadFile(filepath.Join(pkg, "package.json")) // #nosec G304 -- inside the staging folder uam just created.
	if err != nil {
		return "", false
	}
	var manifest struct {
		OptionalDependencies map[string]string `json:"optionalDependencies"`
	}
	if json.Unmarshal(data, &manifest) != nil {
		return "", false
	}
	for program := range manifest.OptionalDependencies {
		if !strings.HasPrefix(program, copilotPackage+"-") {
			continue
		}
		if _, err := os.Stat(filepath.Join(pkg, "node_modules", filepath.FromSlash(program))); err == nil {
			return "", false
		}
		missing = true
	}
	for _, own := range platformPackages() {
		if missing && manifest.OptionalDependencies[own] != "" {
			return own, true
		}
	}
	return "", missing
}

// stageBinary downloads version's archive for this platform into dir,
// checks it against the release's checksum list, and returns the copilot
// binary unpacked from it.
func stageBinary(ctx context.Context, dir, version string) (string, error) {
	asset := releaseAsset()
	base := releaseBase + "/download/v" + version + "/"
	sums, err := fetchBytes(ctx, base+"SHA256SUMS.txt", maxSumsBytes)
	if err != nil {
		return "", fmt.Errorf("download the Copilot CLI %s checksums: %w", version, err)
	}
	want := ""
	for line := range strings.Lines(string(sums)) {
		if sum, name, ok := strings.Cut(strings.TrimSpace(line), " "); ok && strings.TrimSpace(name) == asset {
			want = sum
		}
	}
	if want == "" {
		return "", fmt.Errorf("the Copilot CLI %s release lists no checksum for %s", version, asset)
	}
	archive := filepath.Join(dir, asset)
	got, err := fetchFile(ctx, base+asset, archive, maxReleaseBytes)
	if err != nil {
		return "", fmt.Errorf("download the Copilot CLI %s archive: %w", version, err)
	}
	if got != want {
		return "", fmt.Errorf("the Copilot CLI %s archive does not match its published checksum", version)
	}
	staged := filepath.Join(dir, "copilot")
	if err := unpackBinary(archive, staged); err != nil {
		return "", fmt.Errorf("unpack the Copilot CLI %s archive: %w", version, err)
	}
	return staged, nil
}

// probeRelease checks that the staged copilot runs as version and that an
// SDK client starts on it: the protocol handshake refuses a release the SDK
// cannot drive.
func probeRelease(ctx context.Context, staged, version string) error {
	got, err := cliVersion(ctx, staged)
	if err != nil {
		return err
	}
	if got != version {
		return fmt.Errorf("the staged Copilot CLI reports %s, not %s", got, version)
	}
	c := probeClient(staged)
	sctx, cancel := context.WithTimeout(ctx, webStartTimeout)
	defer cancel()
	if err := c.Start(sctx); err != nil {
		c.ForceStop()
		msg := exitText(err)
		if strings.Contains(msg, "protocol version mismatch") {
			return fmt.Errorf("%w: %s", agentapi.ErrCLIIncompatible, msg)
		}
		return fmt.Errorf("start Copilot CLI %s: %s", version, msg)
	}
	// Stop kills the CLI even when it reports an error.
	if err := stopClient(ctx, c); err != nil {
		log.Warn("stop the staged copilot CLI failed", "error", err)
	}
	return nil
}

// releaseAsset names this platform's archive in a release, as the install
// script picks it; empty on a platform without one.
func releaseAsset() string {
	os, ok := map[string]string{"linux": "linux", "darwin": "darwin"}[runtime.GOOS]
	arch, ok2 := map[string]string{"amd64": "x64", "arm64": "arm64"}[runtime.GOARCH]
	if !ok || !ok2 {
		return ""
	}
	return "copilot-" + os + "-" + arch + ".tar.gz"
}

func fetchBytes(ctx context.Context, url string, limit int64) ([]byte, error) {
	resp, err := fetch(ctx, url)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, fmt.Errorf("larger than %d bytes", limit)
	}
	return b, nil
}

// fetchFile downloads url to path and returns the SHA-256 of what it wrote.
func fetchFile(ctx context.Context, url, path string, limit int64) (string, error) {
	resp, err := fetch(ctx, url)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) // #nosec G304 -- path is inside the staging folder uam just created.
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	sum := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, sum), io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return "", err
	}
	if n > limit {
		return "", fmt.Errorf("larger than %d bytes", limit)
	}
	return hex.EncodeToString(sum.Sum(nil)), nil
}

// fetch requests url. The caller closes the body, which ends a download that
// stands still (movingBody).
func fetch(ctx context.Context, url string) (*http.Response, error) {
	ctx, end := context.WithCancelCause(ctx)
	timer := time.AfterFunc(cliStallTimeout, func() { end(errStalled) })
	fail := func(err error) (*http.Response, error) {
		timer.Stop()
		if errors.Is(context.Cause(ctx), errStalled) {
			err = errStalled
		}
		end(nil)
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return fail(err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return fail(err)
	}
	if resp.StatusCode != http.StatusOK {
		_ = resp.Body.Close()
		return fail(httpStatus(resp.StatusCode))
	}
	timer.Reset(cliStallTimeout)
	resp.Body = &movingBody{ReadCloser: resp.Body, timer: timer, ctx: ctx, end: end}
	return resp, nil
}

// unpackBinary writes the copilot file of the gzipped tar at archive to
// path, executable. Nothing else in the archive is written.
func unpackBinary(archive, path string) error {
	f, err := os.Open(archive) // #nosec G304 -- the archive uam downloaded into its staging folder.
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	tr := tar.NewReader(gz)
	for {
		h, err := tr.Next()
		if err != nil {
			if errors.Is(err, io.EOF) {
				return errors.New("no copilot file in the archive")
			}
			return err
		}
		if h.Typeflag != tar.TypeReg || filepath.Base(h.Name) != "copilot" {
			continue
		}
		out, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o755) // #nosec G302,G304 -- the staged binary must be executable; path is inside the staging folder.
		if err != nil {
			return err
		}
		_, err = io.Copy(out, io.LimitReader(tr, maxReleaseBytes)) // #nosec G110 -- bounded by maxReleaseBytes.
		if cerr := out.Close(); err == nil {
			err = cerr
		}
		return err
	}
}

// replaceBinary puts staged in place of target: a copy beside target, then
// a rename, so the file is never half-written where the runtime starts it.
func replaceBinary(staged, target string) error {
	in, err := os.Open(staged) // #nosec G304 -- the binary uam staged and probed.
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	err = atomicfile.WriteFrom(target, ".copilot-uam-update-*", func(out *os.File) error {
		if _, err := io.Copy(out, in); err != nil {
			return err
		}
		return out.Chmod(0o755) // #nosec G302 -- the installed CLI must be executable.
	})
	if err != nil {
		return fmt.Errorf("replace %s: %w", target, err)
	}
	return nil
}

// holdStarts makes starts wait until release is called: a CLI started now
// would run the install being replaced. release may be called more than once.
func (p *webProvider) holdStarts() (release func(), err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.awaitStartLocked()
	switch {
	case p.shut:
		return nil, agentapi.ErrClosed
	case p.updating != nil:
		return nil, errors.New("the Copilot CLI is already updating")
	}
	held := make(chan struct{})
	p.updating = held
	return sync.OnceFunc(func() {
		p.mu.Lock()
		p.updating = nil
		p.mu.Unlock()
		close(held)
	}), nil
}

// RestartCLI stops a CLI that runs a release UpdateCLI replaced, so the next
// call starts the installed one. Starts wait meanwhile, and quiesce first
// closes the idle conversations; its error, or a conversation or utility
// prompt still running on the CLI (ErrCLIBusy), leaves it running for a
// later call. With no outdated CLI running it does nothing.
func (p *webProvider) RestartCLI(ctx context.Context, quiesce func() error) error {
	p.mu.Lock()
	outdated := p.outdated
	p.mu.Unlock()
	if !outdated {
		return nil
	}
	release, err := p.holdStarts()
	if err != nil {
		return err
	}
	defer release()
	if err := quiesce(); err != nil {
		return err
	}
	return p.stopOutdated(ctx)
}

// CLIOutdated reports whether the running CLI runs a release replaced since
// it started. One an install outside uam replaced, with npm or the CLI's
// install script say, is marked outdated here as UpdateCLI marks its own. A
// binary that cannot be read, as during an install, is not taken for new.
func (p *webProvider) CLIOutdated() bool {
	p.mu.Lock()
	client, outdated, path, file := p.client, p.outdated, p.cliPath, p.cliFile
	p.mu.Unlock()
	if client == nil || outdated || file == nil || p.installedCLI == nil {
		return client != nil && outdated
	}
	now, info, err := p.installedCLI()
	if err != nil || now == path && os.SameFile(info, file) && info.Size() == file.Size() && info.ModTime().Equal(file.ModTime()) {
		return false
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.client == client {
		p.outdated = true
	}
	return p.client != nil && p.outdated
}

// stopOutdated stops the outdated CLI. Ending an open conversation would
// fail its Task, so it refuses while any is open or a utility prompt runs;
// the check and the stop share the lock, so none starts between.
func (p *webProvider) stopOutdated(ctx context.Context) error {
	p.mu.Lock()
	if !p.outdated {
		p.mu.Unlock()
		return nil
	}
	if n := len(p.convs) + p.utilities; n > 0 {
		p.mu.Unlock()
		return fmt.Errorf("%w (%d); try again once they close", agentapi.ErrCLIBusy, n)
	}
	c := p.detachLocked()
	p.mu.Unlock()
	if err := p.stopDetached(ctx, c); err != nil {
		log.Warn("stop copilot CLI for an update failed", "error", err)
	}
	return nil
}

// npmFor finds the npm that manages the Node.js copilot at path, resolving
// to target: the one next to it, since npm links its global commands beside
// itself, else npm on PATH. manual says why that npm cannot update this
// copilot: it is not npm's global install, or npm's global folder is not
// writable.
func npmFor(ctx context.Context, path, target string) (npm, manual string, err error) {
	npm, err = exec.LookPath(filepath.Join(filepath.Dir(path), "npm"))
	if err != nil {
		if npm, err = exec.LookPath("npm"); err != nil {
			return "", "", errors.New("npm is not on PATH")
		}
	}
	root, err := runCLI(ctx, cliCommandTimeout, npm, "root", "-g")
	if err != nil {
		return "", "", fmt.Errorf("npm root -g: %w", err)
	}
	// A global folder that does not exist holds no copilot either.
	realRoot, rootErr := filepath.EvalSymlinks(root)
	switch {
	case rootErr != nil || !strings.HasPrefix(target, filepath.Join(realRoot, "@github", "copilot")+string(filepath.Separator)):
		manual = fmt.Sprintf("Copilot CLI at %s is a Node.js package npm did not install; update it the way it was installed", path)
	case unix.Access(realRoot, unix.W_OK) != nil:
		manual = fmt.Sprintf("npm's global folder %s is not writable by this user", root)
	}
	return npm, cleanText(manual), nil
}

// cliVersion is the version the CLI at path runs. The SDK runs it with
// --no-auto-update; without it the npm loader may report a newer
// self-update it downloaded instead of the binary the SDK runs.
func cliVersion(ctx context.Context, path string) (string, error) {
	limit := cliCommandTimeout
	if end, ok := ctx.Deadline(); ok {
		limit = max(limit, time.Until(end)) // a caller that waits longer for a slow machine decides
	}
	out, err := runCLI(ctx, limit, path, "--no-auto-update", "--version")
	if err != nil {
		return "", fmt.Errorf("copilot --version: %w", err)
	}
	// "GitHub Copilot CLI 1.0.93-1." ends the sentence with a dot.
	v := strings.TrimRight(installedVersionExpr.FindString(out), ".")
	if v == "" {
		return "", fmt.Errorf("copilot --version printed no version: %s", cleanText(out))
	}
	return v, nil
}

// newerRelease reports whether release (X.Y.Z) is newer than version, which
// may be a prerelease: a prerelease sorts below its release. A version that
// is not valid semver is never offered an update, so no downgrade is offered.
func newerRelease(release, version string) bool {
	v := "v" + version
	return semver.IsValid(v) && semver.Compare("v"+release, v) > 0
}

// runCLI runs name with args and returns its trimmed output. npm and the
// copilot loader run children that inherit the pipes, so the whole process
// group is killed when the command ends or times out. A failure carries the
// start of the command's error output, without npm's warnings.
func runCLI(ctx context.Context, timeout time.Duration, name string, args ...string) (string, error) {
	rctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(rctx, name, args...) // #nosec G204 -- the service owner's copilot and npm from PATH, or the copilot staged by uam, with fixed arguments and a validated version; no shell.
	if filepath.Base(name) == "npm" {
		// npm's global folder is that of the node it runs with, so that is the
		// one beside it, also where another Node.js is first on PATH.
		cmd.Env = append(os.Environ(), "PATH="+filepath.Dir(name)+string(os.PathListSeparator)+os.Getenv("PATH"))
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	var stdout, stderr boundedBuffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Start(); err != nil {
		return "", errors.New(exitText(err))
	}
	err := cmd.Wait()
	_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	switch {
	case ctx.Err() != nil:
		return "", ctx.Err()
	case rctx.Err() != nil:
		return "", fmt.Errorf("did not finish within %s", timeout)
	case err != nil:
		return "", errors.New(failureText(stderr.String(), err))
	}
	return strings.TrimSpace(stdout.String()), nil
}

// failureText is the start of a command's error output without npm's
// warnings, or its exit status when it printed nothing else.
func failureText(out string, err error) string {
	var lines []string
	for line := range strings.Lines(out) {
		if line = strings.TrimSpace(line); line != "" && !strings.HasPrefix(strings.ToLower(line), "npm warn") {
			lines = append(lines, line)
		}
	}
	if len(lines) == 0 {
		return exitText(err)
	}
	return cleanText(strings.Join(lines, " "))
}
