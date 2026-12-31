package web

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/daemonruntime"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// Health (Settings → Server → Health) runs a fixed list of checks when the
// page asks for them, never by itself, and says for each one what it found
// and what to do about it. A check only reads: it starts, restarts and
// changes nothing. The free space alone is also read in between (disk_low.go).

// Health states, as the page and the report show them.
const (
	healthOK     = "ok"
	healthLook   = "look"
	healthBroken = "broken"
)

const (
	// healthWait bounds the whole run: checks run at the same time, and one
	// that has not answered by then says so.
	healthWait = 10 * time.Second
	// sizeWait bounds sizing uam's folder, which can hold many files, so the
	// line still says what it counted by then.
	sizeWait = 5 * time.Second
	// recentError is how long an error in the log asks for a look.
	recentError = 24 * time.Hour
	// oldBackup is the age from which the newest backup asks for a look.
	oldBackup = 30 * 24 * time.Hour
	// fullDisk is the free space below which saving is about to fail.
	fullDisk = 100 << 20
)

// HealthCheck is one line of the Health page.
type HealthCheck struct {
	Name  string `json:"name"`
	State string `json:"state"`
	// Text is what the check found, in uam's own words with versions, sizes
	// and times only: the report carries it.
	Text string `json:"text"`
	// Detail is what only the page shows: a path, a host, an account or
	// another program's words.
	Detail string `json:"detail,omitempty"`
	// Fix is the next step where no page of Settings takes it; Page is the
	// one that does.
	Fix  string `json:"fix,omitempty"`
	Page string `json:"page,omitempty"`
}

// Health is GET /api/health.
type Health struct {
	CheckedAt time.Time     `json:"checked_at"`
	Checks    []HealthCheck `json:"checks"`
}

// BootService is the systemd user unit that starts uam at boot, as the
// service's command line knows it.
type BootService struct {
	// Available is false without a systemd user manager.
	Available bool
	// Installed: the unit is there; Foreign: uam did not write it. Removed:
	// uam web service remove ran.
	Installed, Foreign, Removed bool
	Enabled, Lingering          bool
	// Other is the settings folder of the UAM that the unit starts when that is
	// not this one, which then has no boot service.
	Other string
	// Env names the variables a start at boot gets, as far as uam knows.
	Env []string
}

// healthState keeps the last run, for the report, and runs one at a time.
type healthState struct {
	mu   sync.Mutex
	last Health
}

type healthProbe struct {
	// name is the line of a probe that does not answer.
	name string
	run  func(context.Context) []HealthCheck
}

// Health runs every check now.
func (s *Server) Health(ctx context.Context) Health {
	s.health.mu.Lock()
	defer s.health.mu.Unlock()
	return s.runHealthLocked(ctx)
}

// lastHealth is the run the page shows, made now when there was none.
func (s *Server) lastHealth(ctx context.Context) Health {
	s.health.mu.Lock()
	defer s.health.mu.Unlock()
	if s.health.last.CheckedAt.IsZero() {
		return s.runHealthLocked(ctx)
	}
	return s.health.last
}

func (s *Server) runHealthLocked(ctx context.Context) Health {
	h := Health{CheckedAt: s.m.now(), Checks: runProbes(ctx, healthWait, s.healthProbes())}
	if ctx.Err() == nil {
		s.health.last = h
	}
	return h
}

// runProbes runs probes at the same time and returns their lines in order.
func runProbes(ctx context.Context, wait time.Duration, probes []healthProbe) []HealthCheck {
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	answers := make([]chan []HealthCheck, len(probes))
	for i, p := range probes {
		answers[i] = make(chan []HealthCheck, 1)
		go func() {
			defer log.Recover("health check")
			answers[i] <- p.run(ctx)
		}()
	}
	var out []HealthCheck
	for i, p := range probes {
		select {
		case checks := <-answers[i]:
			out = append(out, checks...)
			continue
		case <-ctx.Done():
		}
		select {
		case checks := <-answers[i]: // answered in time, read late
			out = append(out, checks...)
		default:
			out = append(out, HealthCheck{Name: p.name, State: healthLook, Text: fmt.Sprintf("No answer in %d seconds.", int(wait.Seconds())), Fix: "Check again."})
		}
	}
	return out
}

func (s *Server) healthProbes() []healthProbe {
	m := s.m
	one := func(name string, check func(context.Context) HealthCheck) healthProbe {
		return healthProbe{name, func(ctx context.Context) []HealthCheck {
			c := check(ctx)
			c.Name = name
			return []HealthCheck{c}
		}}
	}
	probes := []healthProbe{one("UAM", s.checkUAM)}
	m.mu.Lock()
	for _, name := range m.order {
		p := m.providers[name]
		if in, ok := p.(agentapi.CLIInspector); ok {
			probes = append(probes,
				healthProbe{p.DisplayName() + " CLI", func(ctx context.Context) []HealthCheck { return checkCLISetup(ctx, p, in) }},
				healthProbe{p.DisplayName() + " sign-in", func(ctx context.Context) []HealthCheck { return m.checkSignIn(ctx, p, in) }})
		}
	}
	m.mu.Unlock()
	probes = append(probes, one("Git", checkGit), one("GitHub CLI", m.checkGH), healthProbe{"GitLab", m.checkGitLab})
	if m.bootService != nil {
		// Both lines take one read of the unit, within the run's time limit.
		var once sync.Once
		var unit BootService
		boot := func(ctx context.Context) BootService {
			once.Do(func() { unit = m.bootService(ctx) })
			return unit
		}
		probes = append(probes,
			one("Proxy and certificates", func(ctx context.Context) HealthCheck {
				return checkNetworkEnv(daemonruntime.NetworkEnvSet(), boot(ctx))
			}),
			one("Boot service", func(ctx context.Context) HealthCheck { return checkBoot(boot(ctx)) }))
	}
	return append(probes, healthProbe{"Disk", func(context.Context) []HealthCheck { return m.checkDisks() }},
		healthProbe{"Alerts", func(context.Context) []HealthCheck { return m.checkAlerts() }}, one("Backup", func(context.Context) HealthCheck { return m.checkBackups() }),
		one("Data and log", m.checkSizes), one("Last error", func(context.Context) HealthCheck { return checkLastError(log.Files(), m.now()) }))
}

func (s *Server) checkUAM(ctx context.Context) HealthCheck {
	c := HealthCheck{State: healthOK, Text: s.version + " is running."}
	st, err := s.m.ServiceStatus(ctx, true)
	switch {
	case err != nil:
		// A service that cannot restart itself has no installed one to compare.
	case st.Error != "":
		c.State, c.Text, c.Detail, c.Page = healthLook, s.version+" is running. The installed UAM cannot be read.", st.Error, "uam"
	case st.Restart == restartAvailable:
		c.State, c.Text, c.Page = healthLook, fmt.Sprintf("%s is running. %s is installed and waits for a restart.", s.version, st.Installed), "uam"
	case st.Restart == restartPending:
		c.State, c.Text, c.Page = healthLook, s.version+" is running. It restarts when no thread works or waits.", "uam"
	}
	return c
}

// checkCLISetup says whether p's CLI is installed, new enough and, when it
// is a Node.js script, whether Node.js is.
func checkCLISetup(ctx context.Context, p agentapi.Provider, in agentapi.CLIInspector) []HealthCheck {
	setup := in.CLISetup(ctx)
	c := HealthCheck{Name: p.DisplayName() + " CLI", State: healthBroken, Page: p.Name()}
	const again = " Then run uam web stop and uam web in that shell."
	switch {
	case !setup.Found:
		c.Text, c.Fix, c.Page = "Not installed, or not on the PATH of UAM.", "On the server, run "+setup.Install+"."+again, ""
	case errors.Is(setup.Err, agentapi.ErrNoAnswer):
		c.State, c.Text = healthLook, shortError(setup.Err)
	case setup.Err != nil:
		c.Text, c.Detail = "The installed CLI does not start.", shortError(setup.Err)
	case setup.TooOld:
		c.Text = fmt.Sprintf("%s is installed. UAM needs %s or newer.", setup.Installed, setup.Minimum)
	default:
		c.State, c.Page, c.Text = healthOK, "", fmt.Sprintf("%s is installed. UAM needs %s or newer.", setup.Installed, setup.Minimum)
	}
	if setup.NodeMinimum == "" {
		return []HealthCheck{c}
	}
	node := HealthCheck{Name: "Node.js", State: healthOK, Text: fmt.Sprintf("%s is installed. The CLI needs %s or newer.", setup.Node, setup.NodeMinimum)}
	if setup.Node == "" {
		node.Text = "Not found on the PATH of UAM. The CLI needs " + setup.NodeMinimum + " or newer."
	}
	if setup.Node == "" || setup.NodeTooOld {
		node.State, node.Fix = healthBroken, "On the server, install Node.js "+setup.NodeMinimum+" or newer."+again
	}
	return []HealthCheck{c, node}
}

// checkSignIn says how p's runtime and its sign-in are, and changes neither:
// a runtime that is not running is not started, and what it says about the
// sign-in is not recorded.
func (m *Manager) checkSignIn(ctx context.Context, p agentapi.Provider, in agentapi.CLIInspector) []HealthCheck {
	name := p.Name()
	signIn := HealthCheck{Name: p.DisplayName() + " sign-in", State: healthBroken, Page: name}
	run := HealthCheck{Name: p.DisplayName() + " runtime", State: healthOK, Text: "Running."}
	acct, running, err := in.RuntimeAccount(ctx)
	link, linked := m.accountLink(name)
	m.mu.Lock()
	info := m.infos[name]
	// Custom models run signed out, so there the sign-in is not missed.
	custom := slices.ContainsFunc(m.settings.CustomModels, func(c CustomModel) bool { return customChat(c.Role) })
	m.mu.Unlock()
	var signedIn, rejected, mismatch bool
	then := ""
	switch {
	case !running:
		// The last thing known, from when it ran.
		run.Text, then = "Not running. It starts with the next thread.", " This is from when it last ran."
		if !info.Available && !info.SignedOut && !info.AccountMismatch {
			signIn.State, signIn.Text = healthLook, "Not known until Copilot runs."
			return []HealthCheck{signIn, run}
		}
		signedIn, rejected, mismatch = info.Available, info.SignInRejected, info.AccountMismatch
	case err != nil:
		signIn.State, signIn.Text = healthLook, "Not known, because the runtime did not answer."
		run.State, run.Text, run.Detail, run.Page = healthBroken, "Does not answer.", shortError(err), name
		return []HealthCheck{signIn, run}
	default:
		signedIn, rejected = acct.SignedIn, acct.Rejected != ""
		mismatch = signedIn && linked && acct.Login != "" && !sameAccount(link, acct)
		signIn.Detail = acct.Login
	}
	switch {
	case mismatch:
		signIn.Text = "Signed in with another account than the one this server is linked to."
	case rejected:
		signIn.Text = "The sign-in was revoked or has expired."
	case signedIn:
		signIn.State, signIn.Text, signIn.Page = healthOK, "Signed in.", ""
	case custom:
		signIn.State, signIn.Text = healthLook, "Signed out. Only custom models can run."
	default:
		signIn.Text = "Signed out."
	}
	signIn.Text += then
	if u, ok := p.(agentapi.CLIUpdater); ok && running {
		if n := u.RuntimeStalls(); n > 0 {
			run.State, run.Text, run.Page = healthLook, fmt.Sprintf("Running, but requests stalled in %d turns since it started. A restart makes new connections.", n), name
		} else if old := m.runningCLI(name); old != "" {
			run.State, run.Text, run.Page = healthLook, "Running "+old+". It restarts onto the installed release when no thread works or waits.", name
		}
	}
	return []HealthCheck{signIn, run}
}

// runningCLI is the older release name's runtime still runs after an update,
// "" when it runs the installed one.
func (m *Manager) runningCLI(name string) string {
	m.cli.mu.Lock()
	defer m.cli.mu.Unlock()
	if st := m.cli.by[name]; st != nil {
		return st.Running
	}
	return ""
}

// toolVersionRE finds the version a tool prints; nothing else of its output
// is shown.
var toolVersionRE = regexp.MustCompile(`\d+\.\d+(?:\.\d+)*`)

func checkGit(ctx context.Context) HealthCheck {
	missing := HealthCheck{State: healthBroken, Text: "Not installed. Projects, changes and worktrees need it.", Fix: "On the server, install git."}
	git, err := execpath.Resolve("git")
	if err != nil {
		return missing
	}
	out, code, _, err := runGit(ctx, git, "/", 4096, "--version")
	version := toolVersionRE.FindString(string(out))
	if err != nil || code != 0 || version == "" {
		return HealthCheck{State: healthBroken, Text: "Installed, but it does not run.", Fix: missing.Fix}
	}
	return HealthCheck{State: healthOK, Text: version + " is installed."}
}

// checkGH says whether gh is here with a saved sign-in. It asks gh only, not
// GitHub. Without the features that use it a missing one is no problem.
func (m *Manager) checkGH(ctx context.Context) HealthCheck {
	set := m.Settings()
	needed := set.CIFixLoop || set.MergeWhenGreen || set.ReviewFeedback || set.Ship || set.RoutineEvents
	lacks := func(text, fix string) HealthCheck {
		if !needed {
			return HealthCheck{State: healthOK, Text: text + " No feature that is on needs it."}
		}
		return HealthCheck{State: healthLook, Text: text + " Pipelines and reviews on GitHub need it.", Fix: fix}
	}
	out, err := m.host.GH(ctx, "/", "--version")
	version := toolVersionRE.FindString(out)
	if err != nil || version == "" {
		return lacks("Not installed.", "On the server, install the GitHub CLI and run gh auth login.")
	}
	// The token this prints is dropped; an old gh does not know the command.
	switch _, err = m.host.GH(ctx, "/", "auth", "token"); {
	case err == nil:
		return HealthCheck{State: healthOK, Text: version + " is installed and signed in."}
	case strings.Contains(err.Error(), "unknown command"):
		return HealthCheck{State: healthOK, Text: version + " is installed. It is too old to tell its sign-in."}
	}
	return lacks(version+" is installed but not signed in.", "On the server, run gh auth login.")
}

// checkGitLab reads the sign-in of each GitLab host the Projects use, with
// the check of Settings → Accounts.
func (m *Manager) checkGitLab(ctx context.Context) []HealthCheck {
	m.mu.Lock()
	var dirs []string
	for _, p := range m.projects {
		if p.Dir != "" && !p.Scratch {
			dirs = append(dirs, p.Dir)
		}
	}
	m.mu.Unlock()
	slices.Sort(dirs)
	var hosts []string
	var first []codehost.Repo // of each host
	for _, dir := range dirs {
		if gate, ok := m.gitLabRepo(ctx, dir); ok && !slices.Contains(hosts, gate.SignIn()) {
			hosts, first = append(hosts, gate.SignIn()), append(first, gate)
		}
	}
	checks := make([]HealthCheck, len(hosts))
	var wg sync.WaitGroup
	for i, host := range hosts {
		wg.Go(func() {
			gate := first[i]
			st := m.glabStatus(ctx, gate.Dir)
			c := HealthCheck{Name: "GitLab", State: healthOK, Text: "Signed in.", Detail: host}
			switch {
			case st.Authenticated:
				c.Detail += ", " + st.Username
			case st.AuthSource == codehost.SourceNone:
				c.State, c.Text, c.Page = healthLook, "No sign-in was found.", "gitlab"
			default:
				c.State, c.Text, c.Page = healthBroken, "The host did not accept the sign-in or did not answer.", "gitlab"
			}
			if st.Installed {
				c.Text += " glab is installed."
			} else {
				c.Text += " glab is not installed. UAM does not need it."
			}
			c.Text += " " + gate.Known().Usage()
			checks[i] = c
		})
	}
	wg.Wait()
	return checks
}

// checkNetworkEnv takes set, the names of daemonruntime.NetworkEnv this
// service has. Only names are ever shown, never a value.
func checkNetworkEnv(set []string, boot BootService) HealthCheck {
	var lost []string
	if boot.Installed && boot.Enabled && !boot.Foreign {
		lost = slices.DeleteFunc(slices.Clone(set), func(name string) bool { return slices.Contains(boot.Env, name) })
	}
	switch {
	case len(set) == 0:
		return HealthCheck{State: healthOK, Text: "No variable is set."}
	case len(lost) > 0:
		return HealthCheck{
			State: healthLook, Text: fmt.Sprintf("Set: %s. A start at boot does not get: %s.", strings.Join(set, ", "), strings.Join(lost, ", ")),
			Fix: "Run uam web stop, then uam web in a shell that has them set.",
		}
	}
	return HealthCheck{State: healthOK, Text: "Set: " + strings.Join(set, ", ") + "."}
}

func checkBoot(b BootService) HealthCheck {
	const start = "On the server, run uam web stop, then uam web."
	switch {
	case !b.Available:
		return HealthCheck{State: healthLook, Text: "UAM does not start at boot: this server has no systemd user session.", Fix: "After each boot, run uam web on the server."}
	case b.Foreign:
		return HealthCheck{State: healthOK, Text: "The unit is not one that UAM wrote. UAM leaves it as it is."}
	case b.Removed:
		return HealthCheck{State: healthOK, Text: "Off. It was removed with uam web service remove."}
	case b.Other != "":
		return HealthCheck{
			State: healthLook, Text: "This UAM does not start at boot: the boot service starts the UAM of another settings folder.",
			Fix: "uam web status on the server names that folder. To start this UAM at boot instead, run uam web service remove with UAM_CONFIG_DIR set to that folder, then uam web stop and uam web without it.",
		}
	case !b.Installed:
		return HealthCheck{State: healthLook, Text: "Not installed.", Fix: start}
	case !b.Enabled:
		return HealthCheck{State: healthLook, Text: "Installed but not enabled.", Fix: start}
	case !b.Lingering:
		return HealthCheck{State: healthLook, Text: "UAM starts at login, not at boot, and stops at logout.", Fix: "On the server, run loginctl enable-linger, or ask its administrator to."}
	}
	return HealthCheck{State: healthOK, Text: "UAM starts at boot."}
}

// diskState is what a folder uam writes to is on.
type diskState struct {
	dir string
	// space is nil when it cannot be read.
	space *DiskInfo
	// readOnly: its filesystem takes no writes. denied: uam may not write to
	// the folder, or to its nearest parent while it does not exist.
	readOnly, denied bool
}

// readOnlyFS is ST_RDONLY of Linux's statfs flags and MNT_RDONLY of macOS's.
const readOnlyFS = 1

func readDisk(dir string) diskState {
	d := diskState{dir: dir, space: diskInfo(dir)}
	at := existingParent(dir)
	var st unix.Statfs_t
	if err := unix.Statfs(at, &st); err == nil {
		d.readOnly = uint64(st.Flags)&readOnlyFS != 0 // #nosec G115 -- a flag set; its type differs per platform.
	}
	err := unix.Access(at, unix.W_OK|unix.X_OK)
	d.readOnly = d.readOnly || errors.Is(err, unix.EROFS)
	d.denied = err != nil
	return d
}

// existingParent is dir, or its nearest parent that exists.
func existingParent(dir string) string {
	for {
		if _, err := os.Stat(dir); err == nil || filepath.Dir(dir) == dir { // #nosec G703 -- a folder that UAM uses; only its presence is read.
			return dir
		}
		dir = filepath.Dir(dir)
	}
}

// checkDisks checks where uam keeps its data and where new worktrees go. One
// line is enough while both are on one disk and can be written.
func (m *Manager) checkDisks() []HealthCheck {
	data := m.configDir()
	var worst HealthCheck
	var least uint64
	for _, dir := range m.worktreeFolders() {
		d := readDisk(dir)
		blocked := d.readOnly || d.denied
		if !blocked && sameDisk(dir, data) {
			continue
		}
		free := uint64(math.MaxUint64)
		if blocked {
			free = 0
		} else if d.space != nil {
			free = d.space.FreeBytes
		}
		if worst.Name == "" || free < least {
			worst, least = diskCheck("worktrees", d), free
		}
	}
	if worst.Name == "" {
		return []HealthCheck{diskCheck("settings and worktrees", readDisk(data))}
	}
	return []HealthCheck{diskCheck("settings", readDisk(data)), worst}
}

func diskCheck(what string, d diskState) HealthCheck {
	c := HealthCheck{Name: "Disk (" + what + ")", State: healthOK, Detail: d.dir}
	switch {
	case d.readOnly:
		c.State, c.Text, c.Fix = healthBroken, "The disk is read-only, so UAM cannot write.", "On the server, find out why the disk is read-only and mount it for writing again."
		return c
	case d.denied:
		c.State, c.Text, c.Fix = healthBroken, "UAM cannot write to the folder.", "On the server, make the folder writable for the user that UAM runs as."
		return c
	case d.space == nil:
		c.State, c.Text, c.Fix = healthLook, "The free space cannot be read.", "On the server, look at the disk of this folder."
		return c
	}
	c.Text = fmt.Sprintf("%s of %s free.", sizeText(int64(d.space.FreeBytes)), sizeText(int64(d.space.TotalBytes))) // #nosec G115 -- a disk's size fits an int64.
	switch {
	case d.space.FreeBytes < fullDisk:
		c.State, c.Page = healthBroken, "worktrees"
	case d.space.Low:
		c.State, c.Page = healthLook, "worktrees"
	}
	return c
}

// worktreeFolders are the folders new worktrees of the Projects go in.
func (m *Manager) worktreeFolders() []string {
	template, _ := m.copilotWorktreeSettings("")
	m.mu.Lock()
	defer m.mu.Unlock()
	var dirs []string
	for _, p := range m.projects {
		if p.Dir == "" || p.Scratch {
			continue
		}
		if path, err := worktreePath(template, p.Dir, "x", true); err == nil {
			dirs = append(dirs, filepath.Dir(path))
		}
	}
	return dirs
}

// sameDisk reports whether a and b, or their nearest existing parents, are
// on one filesystem.
func sameDisk(a, b string) bool {
	device := func(dir string) (uint64, bool) {
		fi, err := os.Stat(existingParent(dir)) // #nosec G703 -- as above; only its disk is read.
		if err != nil {
			return 0, false
		}
		st, ok := fi.Sys().(*syscall.Stat_t)
		if !ok {
			return 0, false
		}
		return uint64(st.Dev), true // #nosec G115 -- an identity, int32 on macOS.
	}
	x, okX := device(a)
	y, okY := device(b)
	return okX && okY && x == y
}

// sizeText is a size as the browser writes it: 64 GB, 1.9 GB, 412 MB.
func sizeText(bytes int64) string {
	const mb, gb = 1 << 20, 1 << 30
	switch {
	case bytes >= 10*gb:
		return fmt.Sprintf("%d GB", (bytes+gb/2)/gb)
	case bytes >= gb:
		return fmt.Sprintf("%.1f GB", float64(bytes)/gb)
	}
	return fmt.Sprintf("%d MB", (bytes+mb/2)/mb)
}

const healthTime = "2006-01-02 15:04"

func (m *Manager) checkBackups() HealthCheck {
	page := "features"
	if m.Settings().Backups {
		page = "backups"
	}
	items, err := backup.List(filepath.Join(m.configDir(), backup.DirName))
	if err != nil {
		return HealthCheck{State: healthLook, Text: "The backups folder cannot be read.", Detail: shortError(err)}
	}
	var made time.Time
	for _, item := range items {
		if item.Kind == backup.KindExport {
			made = later(made, item.MadeAt)
		}
	}
	daily, err := backup.LastDaily(filepath.Join(m.configDir(), backup.DirName, backup.DailyDirName))
	if err != nil {
		return HealthCheck{State: healthLook, Text: "The folder of the daily copies cannot be read.", Detail: shortError(err)}
	}
	return backupCheck(m.now(), made, daily, page)
}

func backupCheck(now, made, daily time.Time, page string) HealthCheck {
	var text []string
	if !made.IsZero() {
		text = append(text, "Last backup: "+made.Local().Format(healthTime)+".")
	}
	if !daily.IsZero() {
		text = append(text, "Last daily copy: "+daily.Local().Format(healthTime)+".")
	}
	c := HealthCheck{State: healthOK, Text: strings.Join(text, " ")}
	switch last := later(made, daily); {
	case last.IsZero():
		c.State, c.Text, c.Page = healthLook, "There is no backup.", page
	case now.Sub(last) > oldBackup:
		c.State, c.Page = healthLook, page
	}
	return c
}

func later(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}

// checkAlerts says how the last alert went, once alerts to a web address are
// on. The page shows the host; the report does not.
func (m *Manager) checkAlerts() []HealthCheck {
	st := m.features.alerts.Status()
	c := HealthCheck{Name: "Alerts", State: healthOK, Text: "On.", Detail: st.Host}
	switch {
	case !st.On:
		return nil
	case st.Problem != "":
		c.State, c.Text, c.Page = healthLook, st.Problem, "alerts"
	case st.Last.Failure != "":
		c.State, c.Page = healthLook, "alerts"
		c.Text = fmt.Sprintf("The alert of %s was not sent. %s", st.Last.At.Local().Format(healthTime), st.Last.Failure)
	case !st.Last.At.IsZero():
		c.Text = "Last alert: " + st.Last.At.Local().Format(healthTime) + "."
	}
	return []HealthCheck{c}
}

// checkSizes sizes uam's folder and its log. It is never a problem by
// itself: the disk line says when space runs out.
func (m *Manager) checkSizes(ctx context.Context) HealthCheck {
	ctx, cancel := context.WithTimeout(ctx, sizeWait)
	defer cancel()
	data, whole := treeSizeUntil(ctx, m.configDir())
	atLeast := ""
	if !whole {
		atLeast = "at least "
	}
	var logs int64
	for _, file := range log.Files() {
		logs += fileSize(file)
	}
	return HealthCheck{State: healthOK, Text: fmt.Sprintf("Data: %s%s. Log: %s.", atLeast, sizeText(data), sizeText(logs))}
}

// logRecord is what uam reads back of a line of its log.
type logRecord struct {
	Time  time.Time `json:"time"`
	Level string    `json:"level"`
	Msg   string    `json:"msg"`
}

// checkLastError finds the newest error in files, newest file first.
func checkLastError(files []string, now time.Time) HealthCheck {
	for _, file := range files {
		data, err := os.ReadFile(file) // #nosec G304 -- uam's own log files.
		if errors.Is(err, fs.ErrNotExist) {
			continue // rotated meanwhile
		}
		if err != nil {
			return HealthCheck{State: healthLook, Text: "The log cannot be read.", Detail: shortError(err)}
		}
		for end := len(data); end > 0; {
			start := bytes.LastIndexByte(data[:end-1], '\n') + 1
			line := data[start:end]
			end = start
			var rec logRecord
			if !bytes.Contains(line, []byte(`"level":"ERROR"`)) || json.Unmarshal(line, &rec) != nil || rec.Level != "ERROR" {
				continue
			}
			c := HealthCheck{State: healthOK, Text: fmt.Sprintf("%s: %s.", rec.Time.Local().Format(healthTime), safeMessage(rec.Msg))}
			if now.Sub(rec.Time) < recentError {
				c.State, c.Fix = healthLook, "The report shows the log lines around it."
			}
			return c
		}
	}
	return HealthCheck{State: healthOK, Text: "The log has no error."}
}

// handleHealth is GET /api/health: it runs the checks. The cross-origin
// check in ServeHTTP skips GET, but this one does work.
func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if otherOrigin(r) {
		writeError(w, http.StatusForbidden, "cross-origin request rejected")
		return
	}
	writeJSON(w, http.StatusOK, s.Health(r.Context()))
}
