package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/adapter/copilot"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/daemonruntime"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web"
)

const (
	bootUnitName    = "uam-web.service"
	bootUnitMarker  = "# Written by uam web; remove it with: uam web service remove\n"
	bootRemovedName = "boot-service-removed"
	bootEnvName     = "boot-service.env"
	bootUnavailable = "unavailable on this host (no systemd user session)"
)

// Tests replace these: where the systemd tools are found, and the file that
// names the cgroup this process runs in.
var (
	bootTool   = execpath.Resolve
	selfCgroup = "/proc/self/cgroup"
)

// bootUnitPath is where the user's systemd manager looks for units by
// default, whatever XDG_CONFIG_HOME the launching shell has.
func bootUnitPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("locate home directory: %w", err)
	}
	return filepath.Join(home, ".config", "systemd", "user", bootUnitName), nil
}

// bootRemovedPath marks that uam web service remove ran: while it exists, uam
// web does not install the unit again.
func bootRemovedPath() string {
	return filepath.Join(filepath.Dir(web.TokenPath()), bootRemovedName)
}

// bootEnvPath is the owner-only file that gives the boot service the API
// keys custom models read from the environment, and the network settings.
func bootEnvPath() string {
	return filepath.Join(filepath.Dir(web.TokenPath()), bootEnvName)
}

// writeBootEnv writes, atomically and owner-only, the variables custom
// models read their API key from and the proxy and certificate variables, as
// this start has them; unset ones are left out. With nothing to write the
// file is removed.
func writeBootEnv() error {
	path := bootEnvPath()
	keys, err := byomKeyEnvs()
	if err != nil {
		// The file stays as it is: it can have keys that a start at boot needs.
		return fmt.Errorf("read which keys the custom models need: %w", err)
	}
	var b strings.Builder
	for _, name := range append(keys, daemonruntime.NetworkEnv...) {
		v := os.Getenv(name)
		// A line break would need more than quotes, and one value that is not
		// UTF-8 makes systemd refuse the whole file: both are left out.
		if v == "" || strings.ContainsAny(v, "\r\n\ufeff") || !utf8.ValidString(v) {
			continue
		}
		b.WriteString(name + "=" + envFileQuote(v) + "\n")
	}
	if b.Len() == 0 {
		if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	return atomicfile.Write(path, bootEnvName+".tmp.*", []byte(b.String()))
}

// envFileQuote quotes v for a systemd environment file: in single quotes,
// which keep it literal, or in double quotes with escapes when it has one.
func envFileQuote(v string) string {
	if !strings.Contains(v, "'") {
		return "'" + v + "'"
	}
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`, "$", `\$`, "`", "\\`").Replace(v) + `"`
}

// bootEnv reads the boot service's environment file: each variable's name
// and value.
func bootEnv() map[string]string {
	data, err := os.ReadFile(bootEnvPath())
	if err != nil {
		return nil
	}
	env := map[string]string{}
	for line := range strings.Lines(string(data)) {
		if name, value, ok := strings.Cut(line, "="); ok {
			env[name] = envFileUnquote(strings.TrimSuffix(value, "\n"))
		}
	}
	return env
}

// envFileUnquote reads a value envFileQuote wrote, as systemd does.
func envFileUnquote(v string) string {
	if quoted, ok := strings.CutPrefix(v, `"`); ok {
		return strings.NewReplacer(`\\`, `\`, `\"`, `"`, `\$`, "$", "\\`", "`").Replace(strings.TrimSuffix(quoted, `"`))
	}
	return strings.TrimSuffix(strings.TrimPrefix(v, "'"), "'")
}

// restoreBootKeys sets the custom model keys this environment lacks from the
// boot service's file when an agent's shell starts the service. Agents run
// without those keys, so the service, and the file it refreshes, would lose
// them.
func restoreBootKeys() {
	if os.Getenv(copilot.CLIOwnerEnv) == "" {
		return
	}
	for name, value := range bootEnv() {
		if _, set := os.LookupEnv(name); !set && strings.HasPrefix(name, store.CustomModelKeyPrefix) {
			_ = os.Setenv(name, value)
		}
	}
}

// bootRun runs a systemd tool from a fixed directory, within ctx and a time
// limit of its own, and returns its trimmed standard output.
func bootRun(ctx context.Context, name string, args ...string) (string, error) {
	path, err := bootTool(name)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, args...) // #nosec G204 -- a systemd tool from a fixed directory with fixed arguments.
	cmd.Env = append(os.Environ(), web.UserBusEnv()...)
	cmd.WaitDelay = time.Second // a child that holds the pipe does not hold the read
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), err
}

// systemdUser reports whether a systemd user manager answers. Without one
// (WSL, containers, macOS) systemctl prints "offline" or nothing.
func systemdUser(ctx context.Context) bool {
	state, _ := bootRun(ctx, "systemctl", "--user", "is-system-running")
	return state != "" && state != "offline" && state != "unknown"
}

func isBootUnit(data []byte) bool { return strings.HasPrefix(string(data), bootUnitMarker) }

// otherSettingsFolder is the settings folder of the UAM that unit, which uam
// wrote, starts, or "" when that is this one. There is one unit for all folders,
// so a UAM with a folder of its own, such as one for a test, must leave it alone.
// Each version named the folder by the environment file in it, also when no
// variable did. One that wrote a relative path made a unit that does not work:
// it belongs to nobody.
func otherSettingsFolder(unit []byte) string {
	own, err := filepath.Abs(filepath.Dir(bootEnvPath()))
	if err != nil {
		return ""
	}
	for _, m := range unitFileRE.FindAllStringSubmatch(string(unit), -1) {
		path := strings.ReplaceAll(m[1], "%%", "%")
		if !filepath.IsAbs(path) || filepath.Base(path) != bootEnvName {
			continue // one the owner added
		}
		folder := filepath.Dir(path)
		if folder == own || sameFolder(folder, own) {
			return ""
		}
		return folder
	}
	return ""
}

// sameFolder reports whether a and b are one folder under two names.
func sameFolder(a, b string) bool {
	first, errA := os.Stat(a) // #nosec G703 -- read-only stat of a folder that uam's own unit names.
	second, errB := os.Stat(b)
	return errA == nil && errB == nil && os.SameFile(first, second)
}

// bootUnit renders the unit that runs `uam __web` with the flags this start
// used. Its environment is only HOME, PATH and uam's directory settings,
// like a start from a clean shell; the access token stays in its file.
func bootUnit(exe string, opts webOptions) (string, error) {
	env, err := daemonruntime.WorkEnv()
	if err != nil {
		return "", err
	}
	var b strings.Builder
	// A crashed service comes back; one that keeps failing (another service
	// holds the lock, say) stops after five starts in two minutes.
	// OOMPolicy: systemd's default, stop, ends the service when the kernel
	// kills one of its children, such as an agent's test run, for memory.
	b.WriteString(bootUnitMarker + "[Unit]\nDescription=uam web\nStartLimitIntervalSec=120\nStartLimitBurst=5\n\n[Service]\nRestart=on-failure\nRestartSec=10\nOOMPolicy=continue\n")
	for _, name := range append([]string{"HOME", "PATH"}, daemonruntime.PathEnv...) {
		i := slices.IndexFunc(env, func(kv string) bool { return strings.HasPrefix(kv, name+"=") })
		if i < 0 || env[i] == name+"=" {
			continue
		}
		v, err := unitQuote(env[i], false)
		if err != nil {
			return "", err
		}
		b.WriteString("Environment=" + v + "\n")
	}
	envFile, err := filepath.Abs(bootEnvPath())
	if err != nil {
		return "", fmt.Errorf("resolve boot environment file: %w", err)
	}
	if strings.ContainsAny(envFile, "\r\n") {
		return "", errors.New("a line break cannot go in a systemd unit")
	}
	b.WriteString("EnvironmentFile=-" + strings.ReplaceAll(envFile, "%", "%%") + "\n")
	argv := append([]string{exe, "__web"}, opts.args()...)
	for i, a := range argv {
		if argv[i], err = unitQuote(a, true); err != nil {
			return "", err
		}
	}
	b.WriteString("ExecStart=" + strings.Join(argv, " ") + "\n\n[Install]\nWantedBy=default.target\n")
	return b.String(), nil
}

// unitQuote quotes s for a unit file: specifiers (%) and, in command lines,
// variable expansion ($) are escaped. A line break could add directives, so
// it is refused.
func unitQuote(s string, command bool) (string, error) {
	if strings.ContainsAny(s, "\r\n") {
		return "", errors.New("a line break cannot go in a systemd unit")
	}
	s = strings.NewReplacer(`\`, `\\`, `"`, `\"`, "%", "%%").Replace(s)
	if command {
		s = strings.ReplaceAll(s, "$", "$$")
	}
	return `"` + s + `"`, nil
}

// installBootService writes or refreshes the systemd user unit that starts
// the service at boot and enables it (it does not start a second service),
// then asks logind to keep the user's manager running without a login.
// It does nothing without a systemd user manager, inside the unit's own
// service, after uam web service remove, or when a uam-web.service is there
// that uam did not write or that starts the UAM of another settings folder.
// Failures are logged only: the service already runs.
func installBootService(exe string, opts webOptions) {
	if err := refreshBootService(exe, opts); err != nil {
		log.Warn("boot service", "error", err)
	}
}

func refreshBootService(exe string, opts webOptions) error {
	ctx := context.Background()
	if cgroup, err := os.ReadFile(selfCgroup); err == nil && strings.Contains(string(cgroup), "/"+bootUnitName) {
		return nil
	}
	if _, err := os.Stat(bootRemovedPath()); err == nil || !systemdUser(ctx) {
		return nil
	}
	path, err := bootUnitPath()
	if err != nil {
		return err
	}
	old, err := os.ReadFile(path) // #nosec G304 -- fixed name under the user's home.
	if err == nil && !isBootUnit(old) {
		return nil
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if folder := otherSettingsFolder(old); folder != "" {
		log.Warn("the boot service stays as it is: it starts the uam of another settings folder", "folder", folder)
		return nil
	}
	unit, err := bootUnit(exe, opts)
	if err != nil {
		return err
	}
	if err := writeBootEnv(); err != nil {
		log.Warn("boot service environment file", "error", err)
	}
	changed := string(old) != unit
	if changed {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil { // #nosec G301 -- systemd's standard user unit directory.
			return err
		}
		if err := os.WriteFile(path, []byte(unit), 0o644); err != nil { // #nosec G306 -- a unit file holds no secret.
			return err
		}
		if _, err := bootRun(ctx, "systemctl", "--user", "daemon-reload"); err != nil {
			log.Warn("boot service daemon-reload", "error", err)
		}
	}
	if _, err := bootRun(ctx, "systemctl", "--user", "enable", bootUnitName); err != nil {
		return fmt.Errorf("systemctl --user enable: %w", err)
	}
	// Without lingering the manager, and the unit with it, starts at login.
	when, atBoot := "at boot", ""
	if _, err := bootRun(ctx, "loginctl", "--no-ask-password", "enable-linger"); err != nil {
		log.Info("boot service: loginctl enable-linger refused; it starts at login", "error", err)
		when, atBoot = "at your next login, not at boot", "To start it at boot, an administrator runs: "+lingerCommand()+"\n"
	}
	if changed {
		fmt.Printf("Boot service: %s starts uam web %s; uam web service remove takes it out.\n%s", path, when, atBoot)
	}
	return nil
}

// readBootService reads how uam starts at boot, for uam web status and the
// Health page of Settings.
func readBootService(ctx context.Context) web.BootService {
	if !systemdUser(ctx) {
		return web.BootService{}
	}
	b := web.BootService{Available: true}
	path, err := bootUnitPath()
	if err != nil {
		return b
	}
	data, err := os.ReadFile(path) // #nosec G304 -- fixed name under the user's home.
	b.Installed, b.Foreign = err == nil, err == nil && !isBootUnit(data)
	if _, err := os.Stat(bootRemovedPath()); err == nil {
		b.Removed = true
	}
	if b.Installed && !b.Foreign {
		b.Other = otherSettingsFolder(data)
	}
	if !b.Installed || b.Foreign || b.Removed || b.Other != "" {
		return b
	}
	enabled, _ := bootRun(ctx, "systemctl", "--user", "is-enabled", bootUnitName)
	linger, _ := bootRun(ctx, "loginctl", "show-user", strconv.Itoa(os.Getuid()), "-p", "Linger", "--value")
	b.Enabled, b.Lingering = enabled == "enabled", linger == "yes"
	return b
}

// Where the variables of a start at boot are named, each at the start of a
// line only: a value can hold text that looks like another one.
var (
	envNameRE  = regexp.MustCompile(`(?m)^([A-Za-z_][A-Za-z0-9_]*)=`)
	unitEnvRE  = regexp.MustCompile(`(?m)^Environment=["']?([A-Za-z_][A-Za-z0-9_]*)=`)
	unitFileRE = regexp.MustCompile(`(?m)^EnvironmentFile=["']?-?(.+?)["']?$`)
)

// bootServiceWithEnv is readBootService with the variables a start at boot
// gets, by name: those of the user manager, of the unit with its drop-ins,
// and of the environment files these name.
func bootServiceWithEnv(ctx context.Context) web.BootService {
	b := readBootService(ctx)
	if !b.Installed || b.Foreign || b.Removed || b.Other != "" {
		return b
	}
	add := func(re *regexp.Regexp, text string) {
		for _, m := range re.FindAllStringSubmatch(text, -1) {
			b.Env = append(b.Env, m[1])
		}
	}
	manager, _ := bootRun(ctx, "systemctl", "--user", "show-environment")
	add(envNameRE, manager)
	unit, _ := bootRun(ctx, "systemctl", "--user", "cat", bootUnitName)
	add(unitEnvRE, unit)
	b.Env = append(b.Env, slices.Collect(maps.Keys(bootEnv()))...)
	home, _ := os.UserHomeDir()
	for _, m := range unitFileRE.FindAllStringSubmatch(unit, -1) {
		path := strings.NewReplacer("%%", "%", "%h", home).Replace(m[1])
		if data, err := os.ReadFile(path); err == nil && path != bootEnvPath() { // #nosec G304 -- the environment files of the owner's own unit; only names leave this function.
			add(envNameRE, string(data))
		}
	}
	return b
}

// lingerCommand lets an administrator turn on lingering for this user where
// the system refuses it to the user.
func lingerCommand() string { return "sudo loginctl enable-linger " + strconv.Itoa(os.Getuid()) }

// bootServiceStatus describes the boot service for uam web status. network
// names the proxy and certificate variables the running service has.
func bootServiceStatus(network []string) []string {
	ctx := context.Background()
	b := readBootService(ctx)
	if !b.Available {
		return []string{"Boot service: " + bootUnavailable}
	}
	path, err := bootUnitPath()
	if err != nil {
		return []string{"Boot service: " + err.Error()}
	}
	var line string
	switch {
	case b.Foreign:
		line = path + " was not written by uam; uam leaves it as is"
	case b.Removed:
		line = "removed with uam web service remove; delete " + bootRemovedPath() + " to let uam web install it again"
	case b.Other != "":
		line = "starts the uam of another settings folder, " + b.Other + "; this one does not start at boot. To change that, run uam web service remove with UAM_CONFIG_DIR set to that folder, then uam web stop and uam web without it"
	case !b.Installed:
		line = "not installed; uam web installs it when it starts the service"
	case !b.Enabled:
		line = "installed but not enabled; uam web enables it when it starts the service"
	case b.Lingering:
		line = "enabled; starts at boot"
	default:
		line = "enabled; starts at login, not at boot, and stops at logout (lingering is off). To start it at boot, an administrator runs: " + lingerCommand()
	}
	lines := []string{"Boot service: " + line}
	if b.Installed && !b.Foreign && b.Other == "" {
		carried := bootEnv()
		lacks := func(names []string) string {
			return strings.Join(slices.DeleteFunc(slices.Clone(names), func(n string) bool { return carried[n] != "" }), ", ")
		}
		keys, _ := byomKeyEnvs()
		if missing := lacks(keys); missing != "" {
			lines = append(lines, "Warning: the boot service has no "+missing+": unset when uam web last started; custom models that read their API key from it fail after a start at boot until uam web starts with it set")
		}
		if missing := lacks(network); missing != "" {
			lines = append(lines, "Warning: "+bootEnvPath()+" has no "+missing+", which the running service has; after a start at boot, connections that need it can fail. To save it, run uam web stop, then uam web in a shell that has it set")
		}
	}
	if kill, _ := bootRun(ctx, "busctl", "get-property", "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager", "KillUserProcesses"); kill == "b true" {
		lines = append(lines, "Warning: logind ends a user's processes at logout (KillUserProcesses=yes), so a uam web started from a login shell stops then")
	}
	return lines
}

// byomKeyEnvs names the environment variables custom models read their API
// key from (models with a saved key aside).
func byomKeyEnvs() ([]string, error) {
	data, err := store.BootSettings(store.DefaultPath())
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var cfg struct {
		WebSettings struct {
			CustomModels []struct {
				APIKeyEnv string `json:"api_key_env"`
				APIKey    string `json:"api_key"`
			} `json:"custom_models"`
		} `json:"web_settings"`
	}
	if json.Unmarshal(data, &cfg) != nil {
		return nil, nil
	}
	var names []string
	for _, m := range cfg.WebSettings.CustomModels {
		if m.APIKeyEnv != "" && m.APIKey == "" && !slices.Contains(names, m.APIKeyEnv) {
			names = append(names, m.APIKeyEnv)
		}
	}
	return names, nil
}

// runWebService is `uam web service remove`: it disables and deletes the
// unit uam wrote for this settings folder, and keeps uam web from installing it
// again.
func runWebService(args []string) error {
	if len(args) != 1 || args[0] != "remove" {
		return errors.New("usage: uam web service remove")
	}
	path, err := bootUnitPath()
	if err != nil {
		return err
	}
	data, err := os.ReadFile(path) // #nosec G304 -- fixed name under the user's home.
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	ctx, exists := context.Background(), err == nil
	if exists && !isBootUnit(data) {
		return fmt.Errorf("%s was not written by uam; left as is", path)
	}
	if folder := otherSettingsFolder(data); folder != "" {
		return fmt.Errorf("%s starts the uam of another settings folder; left as is. To remove it, run uam web service remove with UAM_CONFIG_DIR=%s", path, folder)
	}
	removed := bootRemovedPath()
	if err := os.MkdirAll(filepath.Dir(removed), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(removed, []byte("uam web does not install its boot service while this file exists.\n"), 0o600); err != nil {
		return err
	}
	if err := os.Remove(bootEnvPath()); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if exists {
		available := systemdUser(ctx)
		if available {
			if _, err := bootRun(ctx, "systemctl", "--user", "disable", bootUnitName); err != nil {
				return fmt.Errorf("systemctl --user disable %s: %w", bootUnitName, err)
			}
		}
		if err := os.Remove(path); err != nil {
			return err
		}
		if available {
			_, _ = bootRun(ctx, "systemctl", "--user", "daemon-reload")
		}
	}
	fmt.Println("Boot service removed; uam web does not install it again. A running service keeps running: uam web stop ends it.")
	return nil
}
