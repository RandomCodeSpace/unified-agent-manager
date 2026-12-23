package web

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// Health (Settings → Server → Health) runs a fixed list of checks when the
// page asks for them, never by itself, and says for each one what it found
// and what to do about it.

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
	// recentError is how long an error in the log asks for a look.
	recentError = 24 * time.Hour
	// oldBackup is the age from which the newest backup asks for a look.
	oldBackup = 30 * 24 * time.Hour
	// kindDaily is the kind of the daily copies, listed once uam makes them.
	kindDaily = "daily"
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
	// Env names the variables a start at boot gets.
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
			probes = append(probes, healthProbe{p.DisplayName() + " CLI", func(ctx context.Context) []HealthCheck { return checkCLISetup(ctx, p, in) }})
		}
		if am, ok := p.(agentapi.AccountManager); ok && p.Capabilities().Account {
			probes = append(probes, healthProbe{p.DisplayName() + " sign-in", func(ctx context.Context) []HealthCheck { return m.checkSignIn(ctx, p, am) }})
		}
	}
	m.mu.Unlock()
	probes = append(probes, one("Git", checkGit), one("GitHub CLI", m.checkGH), healthProbe{"GitLab", m.checkGitLab})
	if m.bootService != nil {
		boot := sync.OnceValue(m.bootService)
		probes = append(probes,
			one("Proxy and certificates", func(context.Context) HealthCheck { return checkNetworkEnv(os.Getenv, boot()) }),
			one("Boot service", func(context.Context) HealthCheck { return checkBoot(boot()) }))
	}
	return append(probes, healthProbe{"Disk", func(context.Context) []HealthCheck { return m.checkDisks() }},
		one("Backup", func(context.Context) HealthCheck { return m.checkBackups() }),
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
		c.State, c.Text, c.Page = healthLook, s.version+" is running. It restarts when no Thread works or waits.", "uam"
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

// checkSignIn reads p's sign-in as its Settings page does, which starts its
// runtime, and then says how the runtime is.
func (m *Manager) checkSignIn(ctx context.Context, p agentapi.Provider, am agentapi.AccountManager) []HealthCheck {
	name := p.Name()
	in := HealthCheck{Name: p.DisplayName() + " sign-in", State: healthBroken, Page: name}
	run := HealthCheck{Name: p.DisplayName() + " runtime", State: healthOK, Text: "Running."}
	acct, err := m.Account(ctx, name)
	m.mu.Lock()
	mismatch := m.infos[name].AccountMismatch
	// Custom models run signed out, so there the sign-in is not missed.
	custom := slices.ContainsFunc(m.settings.CustomModels, func(c CustomModel) bool { return customChat(c.Role) })
	m.mu.Unlock()
	switch {
	case err != nil:
		in.State, in.Text = healthLook, "Not known, because the runtime did not answer."
		run.State, run.Text, run.Detail, run.Page = healthBroken, "Does not answer.", shortError(err), name
		return []HealthCheck{in, run}
	case mismatch:
		in.Text = "Signed in with another account than the one this server is linked to."
	case acct.SignedIn && acct.Rejected != "":
		in.Text = "The sign-in was revoked or has expired."
	case acct.SignedIn:
		in.State, in.Text, in.Detail, in.Page = healthOK, "Signed in.", acct.Login, ""
	case custom:
		in.State, in.Text = healthLook, "Signed out. Only custom models can run."
	default:
		in.Text = "Signed out."
	}
	if inspect, ok := p.(agentapi.CLIInspector); ok && !inspect.RuntimeRunning() {
		run.State, run.Text = healthLook, "Not running. It starts with the next Thread."
	} else if u, ok := am.(agentapi.CLIUpdater); ok {
		m.cli.mu.Lock()
		old := m.cliStatusLocked(name).Running
		m.cli.mu.Unlock()
		if n := u.RuntimeStalls(); n > 0 {
			run.State, run.Text, run.Page = healthLook, fmt.Sprintf("Running, but requests stalled in %d turns since it started. A restart makes new connections.", n), name
		} else if old != "" {
			run.State, run.Text, run.Page = healthLook, "Running "+old+". It restarts onto the installed release when no Thread works or waits.", name
		}
	}
	return []HealthCheck{in, run}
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
	needed := set.CIFixLoop || set.MergeWhenGreen || set.ReviewFeedback || set.RoutineEvents
	lacks := func(text, fix string) HealthCheck {
		if !needed {
			return HealthCheck{State: healthOK, Text: text + " No feature that is on needs it."}
		}
		return HealthCheck{State: healthLook, Text: text + " Pipelines and reviews on GitHub need it.", Fix: fix}
	}
	out, err := m.runGH(ctx, "/", "--version")
	version := toolVersionRE.FindString(out)
	if err != nil || version == "" {
		return lacks("Not installed.", "On the server, install the GitHub CLI and run gh auth login.")
	}
	// The token this prints is dropped; an old gh does not know the command.
	switch _, err = m.runGH(ctx, "/", "auth", "token"); {
	case err == nil:
		return HealthCheck{State: healthOK, Text: version + " is installed and signed in."}
	case strings.Contains(err.Error(), "unknown command"):
		return HealthCheck{State: healthOK, Text: version + " is installed. It is too old to tell its sign-in."}
	}
	return lacks(version+" is installed but not signed in.", "On the server, run gh auth login.")
}

// checkGitLab reads the sign-in of each GitLab host the Projects use, with
// the check of Settings → GitLab.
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
	var hosts, first []string
	for _, dir := range dirs {
		if gate, ok := m.glab.origin(ctx, dir); ok && !slices.Contains(hosts, gate.Host) {
			hosts, first = append(hosts, gate.Host), append(first, dir)
		}
	}
	checks := make([]HealthCheck, len(hosts))
	var wg sync.WaitGroup
	for i, host := range hosts {
		wg.Go(func() {
			st := m.checkGlabStatus(ctx, first[i])
			c := HealthCheck{Name: "GitLab", State: healthOK, Text: "Signed in.", Detail: host}
			switch {
			case st.Authenticated:
				c.Detail += ", " + st.Username
			case st.AuthSource == gitLabAuthNone:
				c.State, c.Text, c.Page = healthLook, "No sign-in was found.", "gitlab"
			default:
				c.State, c.Text, c.Page = healthBroken, "The host did not accept the sign-in or did not answer.", "gitlab"
			}
			if st.Installed {
				c.Text += " glab is installed."
			} else {
				c.Text += " glab is not installed. UAM does not need it."
			}
			checks[i] = c
		})
	}
	wg.Wait()
	return checks
}

// networkEnv are the variables that send a program through a proxy or make
// it trust a certificate. Only these names are ever shown, never a value.
var networkEnv = []string{
	"HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
	"SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "NODE_USE_SYSTEM_CA", "NODE_TLS_REJECT_UNAUTHORIZED",
	"GIT_SSL_CAINFO", "GIT_SSL_CAPATH", "GIT_SSL_NO_VERIFY", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
}

func checkNetworkEnv(getenv func(string) string, boot BootService) HealthCheck {
	var set, lost []string
	for _, name := range networkEnv {
		if getenv(name) == "" {
			continue
		}
		set = append(set, name)
		if boot.Available && boot.Installed && boot.Enabled && !slices.Contains(boot.Env, name) {
			lost = append(lost, name)
		}
	}
	switch {
	case len(set) == 0:
		return HealthCheck{State: healthOK, Text: "No variable is set."}
	case len(lost) > 0:
		return HealthCheck{
			State: healthLook, Text: fmt.Sprintf("Set: %s. A start at boot does not get: %s.", strings.Join(set, ", "), strings.Join(lost, ", ")),
			Fix: "On the server, put them as NAME=value lines in ~/.config/environment.d/uam.conf. They apply after the server restarts.",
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
	case !b.Installed:
		return HealthCheck{State: healthLook, Text: "Not installed.", Fix: start}
	case !b.Enabled:
		return HealthCheck{State: healthLook, Text: "Installed but not enabled.", Fix: start}
	case !b.Lingering:
		return HealthCheck{State: healthLook, Text: "UAM starts at login, not at boot, and stops at logout.", Fix: "On the server, run loginctl enable-linger, or ask its administrator to."}
	}
	return HealthCheck{State: healthOK, Text: "UAM starts at boot."}
}

// checkDisks reads the free space where uam keeps its data and where new
// worktrees go, once when both are on one disk.
func (m *Manager) checkDisks() []HealthCheck {
	data := m.configDir()
	var tight string
	var least *DiskInfo
	for _, dir := range m.worktreeFolders() {
		if sameDisk(dir, data) {
			continue
		}
		if disk := diskInfo(dir); disk != nil && (least == nil || disk.FreeBytes < least.FreeBytes) {
			tight, least = dir, disk
		}
	}
	if least == nil {
		return []HealthCheck{diskCheck("settings and worktrees", data, diskInfo(data))}
	}
	return []HealthCheck{diskCheck("settings", data, diskInfo(data)), diskCheck("worktrees", tight, least)}
}

func diskCheck(what, dir string, disk *DiskInfo) HealthCheck {
	c := HealthCheck{Name: "Disk (" + what + ")", State: healthOK, Detail: dir}
	if disk == nil {
		c.State, c.Text = healthLook, "The free space cannot be read."
		return c
	}
	c.Text = fmt.Sprintf("%s of %s free.", sizeText(int64(disk.FreeBytes)), sizeText(int64(disk.TotalBytes))) // #nosec G115 -- a disk's size fits an int64.
	switch {
	case disk.FreeBytes < fullDisk:
		c.State, c.Page = healthBroken, "worktrees"
	case disk.Low:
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
		for {
			if fi, err := os.Stat(dir); err == nil {
				st, ok := fi.Sys().(*syscall.Stat_t)
				if !ok {
					return 0, false
				}
				return uint64(st.Dev), true // #nosec G115 -- an identity, int32 on macOS.
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				return 0, false
			}
			dir = parent
		}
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
	newest := map[string]time.Time{}
	for _, item := range items {
		if item.MadeAt.After(newest[item.Kind]) {
			newest[item.Kind] = item.MadeAt
		}
	}
	made, daily := newest[backup.KindExport], newest[kindDaily]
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
	case m.now().Sub(last) > oldBackup:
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

// checkSizes sizes uam's folder and its log. It is never a problem by
// itself: the disk line says when space runs out.
func (m *Manager) checkSizes(ctx context.Context) HealthCheck {
	data := treeSizeUntil(ctx, m.configDir())
	var logs int64
	for _, file := range log.Files() {
		logs += fileSize(file)
	}
	return HealthCheck{State: healthOK, Text: fmt.Sprintf("Data: %s. Log: %s.", sizeText(data), sizeText(logs)), Detail: m.configDir()}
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

// handleHealth is GET /api/health: it runs the checks.
func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.Health(r.Context()))
}
