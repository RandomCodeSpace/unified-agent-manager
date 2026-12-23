package web

import (
	"errors"
	"io"
	"io/fs"
	"maps"
	"net"
	"net/netip"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"mvdan.cc/sh/v3/syntax"
)

// credentialFolders hold keys and sign-ins wherever they are, and
// credentialHomeFolders do under the home folder; credentialFiles are the
// file names that do, as patterns. mentionsCredential finds one of those
// file paths in lower-case text without tripping on ordinary code property
// accesses (obj.key, res.token, process.env, jq .key). hostWord finds a host
// as lower-case text spells it: "//" or "@" when it follows one, the host,
// and the colon and digits of its port; a computed part can stand in the
// host. thisHost is this machine's own name. interfaceAddrs reads the
// addresses of its network interfaces, and addrCache holds them for
// machineAddrs. sameFolderWrappers run their command in the folder they
// stand in, plainSetOptions are the set -o options that leave wildcards
// alone, and varSettingBuiltins are builtins whose word arguments can name a
// shell variable to modify. gitMessages and hostMessages are the options git,
// and gh and glab, take text for that they keep or match and open no file
// for. matchers take what they look for as their first argument; their
// options here take a value, the short ones by letter. keepers keep or print
// what they are sent.
var (
	credentialFolders     = []string{".ssh", ".gnupg", ".aws", ".kube"}
	credentialHomeFolders = []string{".config/gh", ".config/glab-cli"}
	credentialFiles       = []string{".env", ".env.*", ".netrc", ".git-credentials", ".pypirc", ".npmrc", ".pgpass", ".token", "credentials.json", "id_rsa*", "id_ed25519*", "id_ecdsa*", "*.pem", "*.key", "*.p12", "*.pfx", "*.token"}
	globClass             = regexp.MustCompile(`\[[^\]]+\]`)
	// Exact credential folders, dotfiles, and rare crypto/key filenames
	// matched at a non-identifier boundary so code like process.env or
	// res.token does not trigger false positives.
	credentialDotExact     = regexp.MustCompile(`(?:^|[^a-z0-9_])\.(?:ssh|gnupg|aws|kube|netrc|git-credentials|pypirc|npmrc|pgpass|token)(?:[^a-z0-9]|$)`)
	credentialEnvMention   = regexp.MustCompile(`(?:^|[^a-z0-9_])(\.env(?:\.[a-z0-9._-]+)?)(?:[^a-z0-9_-]|$)`)
	credentialNamedMention = regexp.MustCompile(`(?:^|[^a-z0-9_])(?:credentials\.json(?:[^a-z0-9]|$)|(?:id_rsa|id_ed25519|id_ecdsa)|[a-z0-9_.*?-]*\.(?:pem|p12|pfx)(?:[^a-z0-9_]|$))`)
	// .key and .token are also common property names in JS/Python/Go
	// (obj.key, res.token), so in long/unread text match them only when they
	// appear as a path, quoted filename literal, wildcard pattern, curl
	// @file, or argument to a file-reading command.
	credentialKeyTokenMention = regexp.MustCompile(`(?:/|\\)[a-z0-9_.*?-]+\.(?:key|token)(?:[^a-z0-9_]|$)|['"` + "`" + `][a-z0-9_.*?-]+\.(?:key|token)['"` + "`" + `]|(?:^|[^a-z0-9_])[a-z0-9_.*?-]*[*?][a-z0-9_.*?-]*\.(?:key|token)(?:[^a-z0-9_]|$)|(?:\b(?:cat|head|tail|less|more|scp|base64)\s+(?:-[a-z0-9-]+\s+)*|(?:^|[\s=])@)[a-z0-9_-]+\.(?:key|token)(?:[^a-z0-9_]|$)`)
	hostWord                  = regexp.MustCompile(`(//|@)?(\[[0-9a-f:.]+\]|::[0-9a-f:.]+|[0-9a-z_` + computed + `][0-9a-z_.` + computed + `-]*)(:[0-9]*)?`)
	digits                    = regexp.MustCompile(`[0-9]+`)
	thisHost                  = func() string {
		name, _ := os.Hostname()
		return strings.ToLower(name)
	}()
	interfaceAddrs = net.InterfaceAddrs
	addrCache      struct {
		sync.Mutex
		read  time.Time
		addrs []netip.Addr
	}
	sameFolderWrappers = []string{"command", "builtin", "exec", "nice", "ionice", "nohup", "setsid", "stdbuf", "time", "timeout", "xargs"}
	plainSetOptions    = []string{"pipefail", "errexit", "nounset", "xtrace", "verbose", "errtrace"}
	varSettingBuiltins = []string{"read", "mapfile", "readarray", "unset", "printf", "declare", "typeset", "local", "export", "readonly", "getopts"}
	gitMessages        = []string{"-m", "--message", "-S", "-G", "--grep", "--format"}
	hostMessages       = []string{"-m", "--message", "-b", "--body", "-t", "--title", "-n", "--notes", "-d", "--description", "-f", "--raw-field", "-q", "--jq"}
	matchers           = map[string]struct {
		short string
		long  []string
	}{
		"jq":    {"f", []string{"--from-file", "--arg", "--argjson", "--indent", "--slurpfile", "--rawfile"}},
		"grep":  {"ABCmdDef", grepValues},
		"egrep": {"ABCmdDef", grepValues},
		"rg":    {"ABCmdMjrEtTgef", append([]string{"--type", "--type-not", "--glob", "--iglob", "--max-depth", "--max-columns", "--threads", "--replace", "--encoding", "--sort"}, grepValues...)},
	}
	grepValues    = []string{"--regexp", "--file", "--max-count", "--context", "--after-context", "--before-context"}
	keepers       = []string{"cat", "tee", "git", "gh", "glab"}
	editKeys      = regexp.MustCompile(`\{(?:up|down|left|right|backspace)\}`)
	printfSigns   = regexp.MustCompile(`%[-+ #0-9.*]*[a-zA-Z]|\\[abcefnrtv]`)
	printfNumbers = regexp.MustCompile(`%[-+ #0-9.]*[di]`)
)

// isEnvExample reports an example .env filename (.env.example, .env.sample,
// .env.template, .env.dist) that holds no live secrets.
func isEnvExample(base string) bool {
	return strings.HasPrefix(base, ".env.") && slices.Contains([]string{".example", ".sample", ".template", ".dist"}, filepath.Ext(base))
}

// mentionsCredential reports whether lower-case text names a credential
// folder or file path (used for words >4096 bytes and unreadable commands).
func mentionsCredential(lower string) bool {
	if credentialDotExact.MatchString(lower) || credentialNamedMention.MatchString(lower) || credentialKeyTokenMention.MatchString(lower) {
		return true
	}
	for _, m := range credentialEnvMention.FindAllStringSubmatch(lower, -1) {
		if !isEnvExample(m[1]) {
			return true
		}
	}
	return false
}

// machineAddrs are the addresses of this machine's network interfaces,
// read again after a minute: an interface can come up while uam runs. A
// failed read keeps the last list and is tried again on the next call.
func machineAddrs() []netip.Addr {
	addrCache.Lock()
	defer addrCache.Unlock()
	if !addrCache.read.IsZero() && time.Since(addrCache.read) < time.Minute {
		return addrCache.addrs
	}
	addrs, err := interfaceAddrs()
	if err != nil {
		return addrCache.addrs
	}
	var out []netip.Addr
	for _, a := range addrs {
		if ipnet, ok := a.(*net.IPNet); ok {
			if addr, ok := netip.AddrFromSlice(ipnet.IP); ok {
				out = append(out, addr.Unmap())
			}
		}
	}
	addrCache.read, addrCache.addrs = time.Now(), out
	return out
}

// globChars start a wildcard in a file name pattern. computed stands in a
// word's text for a part the shell computes, and built for one the script
// makes from text of its own in a way uam does not follow: characters no
// command holds. A word is read as at most maxTexts texts.
const (
	globChars = "*?["
	computed  = string(rune(0xfdd0))
	built     = string(rune(0xfdd1))
	maxTexts  = 128
)

// setOwnAPI records how a shell command reaches this service: the port it
// listens on and the hosts of its public origins. The addresses in alerts
// come from them too.
func (m *Manager) setOwnAPI(listen string, origins []string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, m.ownPort, _ = net.SplitHostPort(listen)
	m.address = DaemonState{Listen: listen, PublicOrigins: origins}
	m.ownHosts = nil
	for _, o := range origins {
		if u, err := url.Parse(o); err == nil && u.Host != "" {
			m.ownHosts = append(m.ownHosts, strings.ToLower(u.Host))
		}
	}
}

// neverAutoLocked reports a permission request that no mode allows on its
// own, whatever a reviewer says, so the owner decides: it names a file
// that holds credentials, or its shell command or the address it fetches
// calls this service. A command that cannot be read in full counts too. A
// part of a word that the shell computes is a wildcard: the word counts
// where it can lead into a private folder, and by the listed names it
// spells. The list is fixed here, not text a model reads. The caller holds
// m.mu.
func (m *Manager) neverAutoLocked(s *webSession, ix *interaction) bool {
	return m.neverAutoWhyLocked(s, ix) != ""
}

// The kinds of never-automatic request, as neverAutoWhyLocked names them: the
// owner reads one on the request, and the agent when the owner denies it.
const (
	neverAutoPrivateFile = "It names a credential file or a private folder of UAM or Copilot, so no mode runs it without the owner."
	neverAutoOwnAPI      = "It calls UAM's own API or uses its token, so no mode runs it without the owner."
	neverAutoUnread      = "UAM cannot read all of this command (an interactive shell, or text the shell computes), so no mode runs it without the owner."
)

// neverAutoWhyLocked is neverAutoLocked with the kind of the request, "" for
// one a mode may allow. The caller holds m.mu.
func (m *Manager) neverAutoWhyLocked(s *webSession, ix *interaction) string {
	if len(ix.Files) == 0 && len(ix.Paths) == 0 && len(ix.URLs) == 0 && len(ix.patterns) == 0 && ix.Command == "" {
		return ""
	}
	// uam's and Copilot's own folders are private, except what a Thread
	// uses there by design: its uploads and its session folder, and the
	// skills, to read. Its own folder is no exception, so a Thread started
	// in the home folder still asks. guarded are the places a pattern is
	// judged by: the private folders, and the credential folders and files
	// of the home folder.
	var private, open, readable, guarded []string
	// scratch is a No Project Thread's own folder, resolved.
	var scratch string
	vars := map[string]string{}
	home, _ := m.userHomeDir()
	if m.store != nil {
		private = append(private, filepath.Dir(m.store.Path()))
		open, readable = append(open, m.taskUploadDir(s.id)), slices.Clone(m.skillDirs)
		// A No Project Thread works in its own folder in the scratch root
		// (scratch.go); the root, its marker and other Threads' folders stay
		// private.
		if p := m.projects[s.projectID]; p != nil && p.Scratch && m.isScratchFolder(s.workdir) {
			scratch = resolvedPath(s.workdir)
			open = append(open, scratch)
		}
	}
	if scope, err := m.configurationScope(""); err == nil {
		private = append(private, scope.base)
		readable = append(readable, filepath.Join(scope.base, "skills"))
	}
	if dir := m.sessionStateDirLocked(s); dir != "" {
		open = append(open, dir)
	}
	if home != "" {
		vars["HOME"] = home
		for _, dir := range credentialHomeFolders {
			private = append(private, filepath.Join(home, dir))
		}
		for _, name := range slices.Concat(credentialFolders, credentialFiles) {
			if !strings.Contains(name, "*") {
				guarded = append(guarded, filepath.Join(home, name))
			}
		}
	}
	if s.workdir != "" {
		vars["PWD"] = s.workdir
	}
	// names are the private folders as a word can spell them when part of
	// it is computed: by their path from the home folder.
	var names []string
	for _, dir := range private {
		name, err := filepath.Rel(home, dir)
		if err != nil || !filepath.IsLocal(name) {
			name = strings.TrimPrefix(dir, "/")
		}
		if len(name) > 1 {
			names = append(names, strings.ToLower(name))
		}
	}
	guarded = append(guarded, private...)
	// A private folder is spelled as configured or as its links resolve.
	spelled := slices.Clone(private)
	for _, dirs := range [][]string{private, open, readable, guarded} {
		for i, dir := range dirs {
			dirs[i] = resolvedPath(dir)
		}
	}
	spelled = append(spelled, private...)
	within := func(dirs []string, path string) bool {
		return slices.ContainsFunc(dirs, func(dir string) bool { return withinDir(dir, path) })
	}
	// canDiskMatch says wildcards inside root can be judged by the actual
	// files they match on disk: true when every folder the command can stand
	// in is known and within root, and nothing changes how the shell matches
	// wildcards.
	root := resolvedPath(s.workdir)
	canDiskMatch := false
	// scanned bounds the names all of the request's wildcards read on disk,
	// and left is the work its command may still take to read.
	scanned, left := 16384, maxReading
	// credential judges one name: read says the request only reads it, and
	// glob that the shell matches it against file names. A computed part is
	// a wildcard for where the name leads, and none of a listed name's text.
	// A relative name is read from dir.
	var credential func(dir, raw string, read, glob, prose bool) bool
	credential = func(dir, raw string, read, glob, prose bool) bool {
		if raw == "" {
			return false
		}
		if len(raw) > 4096 {
			return true
		}
		if left -= nameSteps; left < 0 {
			return ix.Command == "" // else the command counts as not read
		}
		if rest, ok := strings.CutPrefix(raw, "~"); ok {
			// ~name is a home folder the shell looks up.
			if rest != "" && rest[0] != '/' {
				return true
			}
			if home != "" {
				raw = home + rest
			}
		}
		if part := strings.Contains(raw, computed); part || glob && strings.ContainsAny(raw, globChars) {
			pattern, ok := resolvedPattern(rawJoin(dir, strings.ReplaceAll(raw, computed, "*")))
			if !ok {
				return true
			}
			// A pattern in a No Project Thread's own folder is judged as in
			// any working folder, not by the private folder around it.
			inScratch := scratch != "" && withinDir(scratch, filepath.Dir(pattern[:strings.IndexAny(pattern, globChars)]))
			names := func() bool {
				return credentialName(raw, glob, prose) || credentialName(pattern, glob, prose) || !inScratch && globWithin(guarded, pattern)
			}
			if part {
				return names()
			}
			// A wildcard in the Thread's own folder counts by the files it
			// matches there, links followed: a name it could match and does
			// not is no file. Elsewhere the names it could match count too.
			// A listing that is not whole says nothing, so the request waits.
			here := canDiskMatch && withinOwnDir(root, pattern) && !strings.Contains(raw, "**")
			if !here && names() {
				return true
			}
			matches, ok := diskMatches(pattern, &scanned)
			return !ok || slices.ContainsFunc(matches, func(match string) bool {
				left += nameSteps // scanned bounds the matches
				return credential(dir, match, read, false, false)
			})
		}
		// Links are followed, so a link into a credential folder counts as
		// that folder.
		path := resolvedPath(rawJoin(dir, raw))
		if credentialName(raw, false, prose) || credentialName(path, false, prose) {
			return true
		}
		return within(private, path) && !within(open, path) && (!read || !within(readable, path))
	}
	if slices.ContainsFunc(ix.Files, func(f string) bool { return credential(s.workdir, f, !ix.FileWrite, false, false) }) ||
		slices.ContainsFunc(ix.patterns, func(p string) bool {
			// Any pattern can match some key file (*, README*), so one counts by
			// the name it spells, but for the few names that start with a dot.
			return credential(s.workdir, p, true, strings.HasPrefix(path.Base(p), "."), false)
		}) ||
		slices.ContainsFunc(ix.Paths, func(p string) bool { return credential(s.workdir, p, ix.PathAccess == "read", false, false) }) {
		return neverAutoPrivateFile
	}
	// The address a fetch names is read like a word of a command: its host
	// and port alone, so what its path or query mentions does not count. One
	// that does not parse to a host is read whole.
	if slices.ContainsFunc(ix.URLs, func(u string) bool {
		if parsed, err := url.Parse(u); err == nil && parsed.Host != "" {
			u = "//" + parsed.Host
		} else if plain, err := url.PathUnescape(u); err == nil {
			u = plain
		}
		return strings.Contains(u, computed) || m.callsOwnAPI([]shellWord{{text: u}})
	}) {
		return neverAutoOwnAPI
	}
	if ix.Command == "" {
		return ""
	}
	// No command holds the character that stands for a computed part. A
	// command uam cannot read in full is still judged by the words it could
	// read and by what its text mentions, so unread is the only kind it
	// gets when nothing else is found.
	words, in, ok := shellWords(ix.Command, 2, vars, &left)
	unread := !ok || in.built || strings.ContainsAny(ix.Command, computed+built)
	// folders are the folders the command can stand in, as its text gives
	// them: the Thread's (or its leading absolute cd target), the one the
	// provider names, each one it changes to, read from every folder before
	// it, and each one a command names for itself (env -C). scriptUnknown
	// says the script itself can stand in a folder its text does not give;
	// unknown also counts an unreported shell cwd unless the command starts
	// with an unconditional absolute cd (cd /abs/path && ...). With more
	// folders than are judged, the request waits.
	scriptUnknown := unread || in.unknown
	var folders []string
	if in.startDir != "" {
		folders = []string{in.startDir}
	} else {
		folders = []string{s.workdir}
	}
	stand := func(from []string, target string) {
		if rest, tilde := strings.CutPrefix(target, "~"); tilde && home != "" && (rest == "" || rest[0] == '/') {
			target = home + rest
		}
		if target == "" || target == "-" || target[0] == '~' || strings.ContainsAny(target, computed+globChars) {
			scriptUnknown = true
			return
		}
		if filepath.IsAbs(target) {
			from = from[:1]
		}
		for _, dir := range from {
			if left -= nameSteps; left < 0 {
				scriptUnknown = true
				return
			}
			if dir = resolvedPath(rawJoin(dir, target)); !slices.Contains(folders, dir) {
				folders = append(folders, dir)
			}
		}
	}
	if in.startDir == "" && filepath.IsAbs(ix.Cwd) {
		stand(folders, ix.Cwd)
	}
	capped := false
	for _, target := range in.cd {
		if stand(slices.Clone(folders), target); len(folders) > 32 {
			capped = true
			break
		}
	}
	for n, i := len(folders), 0; !capped && i < len(in.at); i++ {
		if stand(folders[:n:n], in.at[i]); len(folders) > 32 {
			capped = true
		}
	}
	if capped {
		unread, scriptUnknown, folders = true, true, folders[:32]
	}
	unknown := scriptUnknown || (in.startDir == "" && !filepath.IsAbs(ix.Cwd))
	cwdSafe := in.startDir != "" || ix.Cwd == "" || withinOwnDir(root, resolvedPath(ix.Cwd))
	canDiskMatch = s.workdir != "" && !in.globChanged && !scriptUnknown && cwdSafe &&
		!slices.ContainsFunc(folders, func(dir string) bool { return !withinOwnDir(root, resolvedPath(dir)) })
	// A word that starts with a computed part can start anywhere, so it
	// counts by how it goes on: the last names of a private folder, then a
	// name in it. A relative word in a shell whose folder is not known
	// (bare) counts only when the name that follows the folder's names is
	// in that folder, or the word holds a wildcard or "..": a branch such as
	// uam/fix-login names nothing in a private folder called uam.
	ends := func(text string, bare bool) bool {
		rest, starts := strings.CutPrefix(text, computed)
		tail := pathNames(rest)
		for len(tail) > 0 && tail[0] == ".." {
			tail = tail[1:]
		}
		wildcard := slices.ContainsFunc(tail, func(name string) bool { return name == ".." || strings.ContainsAny(name, computed+globChars) })
		return starts && len(tail) > 1 && slices.ContainsFunc(spelled, func(dir string) bool {
			in := pathNames(strings.ToLower(dir))
			for k := 1; k <= min(len(in), len(tail)); k++ {
				// A name with a wildcard is one it can match; all wildcards
				// name nothing in particular.
				if slices.EqualFunc(in[len(in)-k:], tail[:k], func(name, part string) bool {
					part = strings.ToLower(part)
					return strings.Trim(part, "*?") != "" && globsMeet(globClass.ReplaceAllString(part, "?"), name)
				}) {
					if !bare || wildcard || k == len(tail) {
						return true
					}
					if _, err := os.Lstat(filepath.Join(dir, tail[k])); !errors.Is(err, fs.ErrNotExist) {
						return true
					}
				}
			}
			return false
		})
	}
	named := func(w shellWord, text string) bool {
		lower := strings.ToLower(text)
		// An HTTP(S) URL is not a local file path (own-API URLs are already
		// caught by callsOwnAPI, and any $(...) inside it is walked as its own words).
		if len(text) <= 4096 && (strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://")) {
			return false
		}
		if strings.HasPrefix(lower, "file://") {
			_, name, _ := strings.Cut(text[len("file://"):], "/")
			if plain, err := url.PathUnescape(name); err == nil {
				name = plain
			}
			text = "/" + name
			lower = strings.ToLower(text)
		}
		mentions := slices.ContainsFunc(names, func(name string) bool {
			_, rest, found := strings.Cut(lower, name)
			return found && (rest == "" || !strings.ContainsAny(rest[:1], "abcdefghijklmnopqrstuvwxyz0123456789_-"))
		})
		// Code, a list or a volume is more than one name, and so is a text
		// too long for one: it counts by the names it mentions.
		if several := w.reads && !w.glob && strings.ContainsAny(text, " \t\n\"'`()<>;|&,:"); (several || len(text) > 4096) && (mentions || mentionsCredential(lower)) {
			return true
		}
		if len(text) > 4096 {
			return false
		}
		// A word that is all computed says nothing of where it leads.
		if text != "" && strings.Trim(text, computed) == "" {
			return false
		}
		if mentions && strings.Contains(text, computed) || ends(text, false) {
			return true
		}
		if filepath.IsAbs(text) || strings.HasPrefix(text, "~") {
			return credential(s.workdir, text, false, w.glob, w.prose)
		}
		// A relative name is read from each folder, and where the folder is
		// not known it counts like a word that starts with a computed part.
		return unknown && ends(computed+"/"+text, true) ||
			slices.ContainsFunc(folders, func(dir string) bool { return credential(dir, text, false, w.glob, w.prose) })
	}
	for _, w := range words {
		left -= 10 + len(w.text)
	}
	if left >= 0 && (m.callsOwnAPI(words) || runsOwnCLI(words)) {
		return neverAutoOwnAPI
	}
	// --env-file=.env and curl's name=@file name a file after the last =.
	// Only check the value side when the prefix before = looks like a flag
	// or variable name (not inline code with spaces/newlines or an http URL).
	// A command does not say whether it reads or writes what it names.
	judged := map[shellWord]bool{}
	if slices.ContainsFunc(words, func(w shellWord) bool {
		if w.call = nil; left < 0 || judged[w] {
			return false
		}
		judged[w] = true
		if named(w, w.text) {
			return true
		}
		if i := strings.LastIndexByte(w.text, '='); i >= 0 &&
			!strings.ContainsAny(w.text[:i], " \t\n") &&
			!strings.HasPrefix(w.text, "http://") && !strings.HasPrefix(w.text, "https://") {
			value := strings.TrimPrefix(w.text[i+1:], "@")
			return value != "" && named(w, value)
		}
		return false
	}) {
		return neverAutoPrivateFile
	}
	if left < 0 {
		return neverAutoUnread
	}
	if !unread {
		return ""
	}
	// What uam cannot read counts by what its text mentions anywhere: this
	// machine without a written port, this service's host or port, a
	// private folder or a credential name.
	lower := strings.ToLower(ix.Command)
	if bare, open, _ := namesThisMachine(lower); bare || open || m.namesOwnAPI(lower) || m.ownPort != "" &&
		slices.ContainsFunc(digits.FindAllString(lower, -1), func(d string) bool { return strings.TrimLeft(d, "0") == m.ownPort }) {
		return neverAutoOwnAPI
	}
	if mentionsCredential(lower) || slices.ContainsFunc(names, func(name string) bool { return strings.Contains(lower, name) }) {
		return neverAutoPrivateFile
	}
	return neverAutoUnread
}

// neverAutoKeysLocked refuses the keys a write_bash call sends to a
// running shell when they are a never-automatic command: keys raise no
// request the owner could answer. The caller holds m.mu.
func (m *Manager) neverAutoKeysLocked(s *webSession, use agentapi.ToolUse) string {
	if use.Tool != "write_bash" {
		return ""
	}
	left := maxReading
	parts, read := shellParts(shellText(use), &left)
	held := !read
	for _, part := range parts {
		// A running shell may stand in any folder, so "." is its folder
		// here. Lines that are no command are input for another program: they
		// count by what they name. Keys that edit a line leave it unread.
		why := m.neverAutoWhyLocked(s, &interaction{Interaction: agentapi.Interaction{Command: part.text, Cwd: "."}})
		held = held || why != "" && (part.file != nil || why != neverAutoUnread)
		for line := range strings.SplitSeq(part.text, "\n") {
			held = held || editKeys.MatchString(line) && strings.TrimSpace(editKeys.ReplaceAllString(line, "")) != ""
		}
	}
	if !held {
		return ""
	}
	return "uam: keys sent to a running shell cannot wait for the owner, and these name a credential file or uam's own web address, or are a command uam cannot read in full. Run it as its own shell command so the owner can decide."
}

// callsOwnAPI reports whether words reach this service: one names its port
// or a public host of it, or names this machine with a port the shell
// computes, there or as the next word, or with no port when the service has
// the default one or another word of the same command is its port.
func (m *Manager) callsOwnAPI(words []shellWord) bool {
	bare, open, local := make([]bool, len(words)), make([]bool, len(words)), map[*syntax.CallExpr]bool{}
	for i, w := range words {
		short := false
		bare[i], open[i], short = namesThisMachine(strings.ToLower(w.text))
		local[w.call] = local[w.call] || bare[i] || open[i] || short
	}
	web := m.ownPort == "80" || m.ownPort == "443"
	for i, w := range words {
		if bare[i] && strings.HasPrefix(w.text, "/dev/tcp/") && strings.Contains(w.text, computed) {
			return true
		}
		if bare[i] && w.reads && i+1 < len(words) && words[i+1].call == w.call && strings.Trim(words[i+1].text, computed) == "" {
			return true
		}
		if open[i] || bare[i] && web || m.namesOwnAPI(w.text) || local[w.call] && m.ownPort != "" &&
			slices.ContainsFunc(digits.FindAllString(w.text, -1), func(d string) bool { return strings.TrimLeft(d, "0") == m.ownPort }) {
			return true
		}
	}
	return false
}

// runsOwnCLI reports whether words run uam's own command line on this
// service: uam thread and uam web sign in with its token file, and can start a
// Thread in another mode, stop the service or print the token.
func runsOwnCLI(words []shellWord) bool {
	for i, w := range words[:max(len(words)-1, 0)] {
		if next := words[i+1]; path.Base(w.text) != "uam" || next.call != w.call || next.text != "thread" && next.text != "web" {
			continue
		}
		// It is the command, not a folder that has the name: after the wrappers
		// and their options, the last of which can seem to take it as a value.
		var call []string
		for _, before := range words[:i+1] {
			if before.call == w.call {
				call = append(call, before.text)
			}
		}
		if commandIndex(call) >= len(call)-1 || path.Base(call[0]) == "find" {
			return true
		}
	}
	return false
}

// namesThisMachine reports how lower-case text names this machine: bare
// with no port written out after the name, open with a port the shell
// computes, and short when text is nothing but a name that counts by its
// place alone.
func namesThisMachine(text string) (bare, open, short bool) {
	for _, at := range hostWord.FindAllStringSubmatchIndex(text, -1) {
		host := strings.TrimSuffix(strings.Trim(text[at[4]:at[5]], "[]"), ".")
		named, anywhere := thisMachine(host)
		if !named {
			continue
		}
		rest := text[at[1]:]
		if !anywhere {
			// Such a name is a host after "//" or "@", or before the colon
			// of a port; before "://" it is a scheme.
			short = short || at[1]-at[0] == len(text)
			if at[2] < 0 && (at[6] < 0 || strings.HasPrefix(rest, "//")) {
				continue
			}
		}
		// A port is written out by its digits, with no computed part
		// around them.
		switch written := at[7]-at[6] > 1; {
		case strings.HasPrefix(rest, computed) || !written && strings.HasSuffix(host, computed):
			open = true
		case !written:
			bare = true
		}
	}
	return bare, open, short
}

// thisMachine reports whether host, in lower case, names this machine:
// localhost, a loopback, unspecified or interface address, or the host
// name. anywhere is false for a name that counts in a host's place only: a
// short one, an address written as plain numbers, and one with a computed
// part, which is a wildcard in a host that has other text.
func thisMachine(host string) (named, anywhere bool) {
	part := strings.Contains(host, computed)
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasPrefix(host, "127.") {
		return true, !part
	}
	own := func(addr netip.Addr) bool {
		addr = addr.Unmap()
		return addr.IsLoopback() || addr.IsUnspecified() || slices.Contains(machineAddrs(), addr)
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		return own(addr), true
	}
	if addr, ok := numberAddr(host); ok {
		return own(addr), false
	}
	if !part || strings.Trim(host, computed+".-_") == "" {
		return host == thisHost, false
	}
	names := []string{"localhost", "0.0.0.0", thisHost}
	for _, addr := range machineAddrs() {
		names = append(names, addr.String())
	}
	pattern := strings.ReplaceAll(host, computed, "*")
	return slices.ContainsFunc(names, func(name string) bool { return globsMeet(pattern, name) }), false
}

// numberAddr reads host as an IPv4 address the way a resolver does: one to
// four numbers, each decimal, octal (0177) or hex (0x7f), the last filling
// the bytes left (2130706433, 127.1).
func numberAddr(host string) (netip.Addr, bool) {
	parts := strings.Split(host, ".")
	if len(parts) > 4 {
		return netip.Addr{}, false
	}
	var sum uint64
	for i, part := range parts {
		n, err := strconv.ParseUint(part, 0, 32)
		left := 8 * (4 - i)
		if last := i == len(parts)-1; err != nil || !last && n > 255 || n >= 1<<left {
			return netip.Addr{}, false
		} else if !last {
			n <<= left - 8
		}
		sum |= n
	}
	return netip.AddrFrom4([4]byte{byte(sum >> 24), byte(sum >> 16), byte(sum >> 8), byte(sum)}), true
}

// namesOwnAPI reports whether word names this service's port, with or
// without leading zeros, or one of its public hosts. A computed part of a
// host after "//" or "@" is a wildcard, in a host that has other text.
func (m *Manager) namesOwnAPI(word string) bool {
	word = strings.ToLower(word)
	if slices.ContainsFunc(m.ownHosts, func(h string) bool { return strings.Contains(word, h) }) {
		return true
	}
	var hosts [][]int
	if strings.Contains(word, computed) {
		hosts = hostWord.FindAllStringSubmatchIndex(word, -1)
	}
	for _, at := range hosts {
		host := word[at[4]:at[5]]
		if at[2] < 0 || !strings.Contains(host, computed) || strings.Trim(host, computed+".-_") == "" {
			continue
		}
		pattern := strings.ReplaceAll(host, computed, "*")
		if slices.ContainsFunc(m.ownHosts, func(h string) bool {
			name, _, _ := strings.Cut(h, ":")
			return globsMeet(pattern, name)
		}) {
			return true
		}
	}
	for rest, found := word, m.ownPort != ""; found; {
		if _, rest, found = strings.Cut(rest, ":"); found {
			if after, ok := strings.CutPrefix(strings.TrimLeft(rest, "0"), m.ownPort); ok && (after == "" || after[0] < '0' || after[0] > '9') {
				return true
			}
		}
	}
	return false
}

// credentialName reports a path whose file name, or a folder in it, is one
// that holds credentials: .env files, key and certificate stores, SSH keys
// and sign-in files. Example files (.env.example) are not, nor is text that
// is no file name (a jq filter such as .key). With glob, name is a pattern
// and counts when a name it can match does.
func credentialName(name string, glob, prose bool) bool {
	meets := func(part, pattern string) bool {
		ok, _ := path.Match(pattern, part)
		return ok
	}
	if glob {
		name = globClass.ReplaceAllString(name, "?")
		// A wildcard matches a leading dot too. A part that is all
		// wildcards names nothing in particular: it stands for its folder.
		meets = func(part, pattern string) bool {
			return strings.Trim(part, "*?") != "" && globsMeet(part, pattern)
		}
	}
	parts := strings.Split(strings.ToLower(name), "/")
	if slices.ContainsFunc(parts, func(p string) bool {
		return slices.ContainsFunc(credentialFolders, func(f string) bool { return meets(p, f) })
	}) {
		return true
	}
	base := parts[len(parts)-1]
	if !glob && isEnvExample(base) {
		return false
	}
	// Structured paths and disk matches are always filenames. Only
	// ambiguous shell text can be a filter or an inline expression.
	text := prose && (strings.HasPrefix(base, ".") || strings.ContainsAny(name, " \t\n|()[]{}"))
	return slices.ContainsFunc(credentialFiles, func(f string) bool {
		if text && f[0] == '*' {
			return false
		}
		// A pattern meets a family of names (id_rsa*, .env.*) by the plain
		// name or by starting with it, else *.go would.
		if key, family := strings.CutSuffix(f, "*"); glob && family {
			return meets(base, key) || strings.HasPrefix(base, key)
		}
		return meets(base, f)
	})
}

// globsMeet reports whether some name matches both patterns a and b, where
// * is any text and ? any one character.
func globsMeet(a, b string) bool {
	// meet[j] says a[i:] and b[j:] share a name, and next the same for i+1.
	meet, next := make([]bool, len(b)+1), make([]bool, len(b)+1)
	for i := len(a); i >= 0; i-- {
		for j := len(b); j >= 0; j-- {
			switch {
			case i == len(a) && j == len(b):
				meet[j] = true
			case i < len(a) && a[i] == '*':
				meet[j] = next[j] || j < len(b) && meet[j+1]
			case j < len(b) && b[j] == '*':
				meet[j] = meet[j+1] || i < len(a) && next[j]
			default:
				meet[j] = i < len(a) && j < len(b) && (a[i] == '?' || b[j] == '?' || a[i] == b[j]) && next[j+1]
			}
		}
		meet, next = next, meet
	}
	return next[0]
}

// pathNames are the names of path, without the empty ones and ".".
func pathNames(path string) []string {
	return slices.DeleteFunc(strings.Split(path, "/"), func(n string) bool { return n == "" || n == "." })
}

// resolvedPattern is resolvedPath for an absolute file name pattern: the
// part before its first wildcard is resolved, the rest kept. ok is false
// when a ".." follows a wildcard, so where it leads is not known.
func resolvedPattern(pattern string) (resolved string, ok bool) {
	names := pathNames(pattern)
	i := slices.IndexFunc(names, func(n string) bool { return strings.ContainsAny(n, globChars) })
	if i < 0 || slices.Contains(names[i:], "..") {
		return "", false
	}
	return filepath.Join(resolvedPath("/"+strings.Join(names[:i], "/")), strings.Join(names[i:], "/")), true
}

// globWithin reports whether pattern, from resolvedPattern, can name
// something in one of dirs, which are resolved too. A wildcard matches a
// leading dot.
func globWithin(dirs []string, pattern string) bool {
	names := pathNames(globClass.ReplaceAllString(pattern, "?"))
	return slices.ContainsFunc(dirs, func(dir string) bool {
		in := pathNames(dir)
		if len(names) < len(in) {
			return false
		}
		for i, name := range in {
			if !globsMeet(names[i], name) {
				return false
			}
		}
		return true
	})
}

// diskMatches are the files pattern, from resolvedPattern, matches on
// disk, a leading dot matched too. ok is false for a pattern that is none,
// and when the listing is not whole: a folder holds more than 4096 names,
// the request's patterns read more than budget names in all, or it matches
// more than 1024 at a level. The limits bound the time the caller's lock is held.
func diskMatches(pattern string, budget *int) (matches []string, ok bool) {
	names := pathNames(pattern)
	matches = []string{"/"}
	for _, name := range names {
		var next []string
		for _, dir := range matches {
			if !strings.ContainsAny(name, globChars) {
				next = append(next, filepath.Join(dir, name))
				continue
			}
			entries, whole := dirNames(dir, min(4096, *budget))
			if !whole {
				return nil, false
			}
			*budget -= len(entries)
			for _, entry := range entries {
				// The shell writes a class of all but as [!...].
				switch hit, err := path.Match(strings.ReplaceAll(name, "[!", "[^"), entry); {
				case err != nil || hit && len(next) == 1024:
					return nil, false
				case hit:
					next = append(next, filepath.Join(dir, entry))
				}
			}
		}
		matches = next
	}
	return matches, true
}

// dirNames are the names in dir. whole is false when it holds more than
// limit, or its listing fails. What is no folder holds none, and nor does
// one this user may not read: the agent's shell cannot list it either. Only
// a folder is opened, and never waited for: opening a pipe waits for its
// other end.
func dirNames(dir string, limit int) (names []string, whole bool) {
	info, err := os.Stat(dir)
	if err == nil && !info.IsDir() {
		return nil, true
	}
	if err == nil {
		var f *os.File
		if f, err = os.OpenFile(dir, os.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NONBLOCK, 0); err == nil { // #nosec G304 -- lists a folder's names to judge a request; reads no file.
			defer func() { _ = f.Close() }()
			names, err = f.Readdirnames(limit + 1)
		}
	}
	if err == io.EOF || errors.Is(err, fs.ErrNotExist) || errors.Is(err, fs.ErrPermission) || errors.Is(err, syscall.ENOTDIR) || errors.Is(err, syscall.ELOOP) {
		return nil, true
	}
	return names, err == nil && len(names) <= limit
}

// globOption reports an option among args that can change how a shell
// matches a wildcard: -O or +O, and -o or +o with any name but a plain one.
func globOption(args []string) bool {
	for i, arg := range args {
		if len(arg) < 2 || arg[0] != '-' && arg[0] != '+' || arg[1] == '-' {
			continue
		}
		if strings.Contains(arg, "O") || strings.Contains(arg, "o") && (i+1 == len(args) || !slices.Contains(plainSetOptions, args[i+1])) {
			return true
		}
	}
	return false
}

// shellWord is the text of one word of a script, with computed in place of
// each part the shell computes; glob says the shell matches it against file
// names, and call is the command it is a word of. Prose marks inline
// code and messages where a suffix can be a property name, and reads that a
// program can open what the word names: not a message or a search pattern.
type shellWord struct {
	text  string
	glob  bool
	call  *syntax.CallExpr
	prose bool
	reads bool
}

// shellFolders says where a script runs. changedDir: it changes folder (cd,
// pushd, popd, or a wrapper/computed command that can). globChanged: it
// changes how the shell matches a wildcard (shopt, set -o/-O, GLOBIGNORE,
// BASHOPTS, SHELLOPTS, or a computed command). unknown: it can stand in a
// folder its text does not give. popd: it called popd. built: a word a
// program can open has a part that is built. startDir: the
// resolved absolute directory when the script unconditionally starts with
// `cd <abs-dir>` (alone or at the head of an &&-chain). cd are the folders
// it changes to, as written, and at those a command names for itself
// (env -C, tar -C).
type shellFolders struct {
	changedDir, globChanged, unknown, popd, built bool
	startDir                                      string
	cd, at                                        []string
}

// leadingStartDir returns the resolved absolute directory when f
// unconditionally begins with `cd <abs-dir>` (alone or at the head of a pure
// &&-chain) with no redirects, assignments, or negation, so nothing runs
// before the cd and nothing runs if the cd fails. Only HOME (never PWD) is
// expanded, since the shell's initial PWD may be unknown.
func leadingStartDir(f *syntax.File, home string, left *int) string {
	if len(f.Stmts) != 1 {
		return ""
	}
	stmt := f.Stmts[0]
	for {
		if stmt == nil || stmt.Negated || stmt.Background || len(stmt.Redirs) > 0 {
			return ""
		}
		bin, ok := stmt.Cmd.(*syntax.BinaryCmd)
		if !ok {
			break
		}
		if bin.Op != syntax.AndStmt {
			return ""
		}
		stmt = bin.X
	}
	call, ok := stmt.Cmd.(*syntax.CallExpr)
	if !ok || len(call.Assigns) > 0 || len(call.Args) == 0 {
		return ""
	}
	homeVars := &shellValues{left: left}
	if home != "" {
		homeVars.texts = map[string][]string{"HOME": {home}}
	}
	args := make([]string, len(call.Args))
	for i, w := range call.Args {
		alts := homeVars.wordTexts(w.Parts, new(bool))
		if len(alts) != 1 || strings.ContainsAny(alts[0], computed+built) {
			return ""
		}
		args[i] = alts[0]
	}
	i := 0
	if args[0] == "builtin" {
		i = 1
	}
	if i >= len(args) || args[i] != "cd" {
		return ""
	}
	target, endOpts := "", false
	for _, a := range args[i+1:] {
		if !endOpts && a == "--" {
			endOpts = true
			continue
		}
		if !endOpts && a != "-" && strings.HasPrefix(a, "-") {
			continue
		}
		if target != "" {
			return ""
		}
		target = a
	}
	if target == "" {
		target = "~"
	}
	if suffix, tilde := strings.CutPrefix(target, "~"); tilde && home != "" && (suffix == "" || suffix[0] == '/') {
		target = home + suffix
	}
	if !filepath.IsAbs(target) || strings.ContainsAny(target, computed+globChars) {
		return ""
	}
	return resolvedPath(target)
}

// shellWords returns every word of script, of the commands inside its
// words and of the scripts it runs, depth levels down. ok is false when the
// script cannot be read in full; the check is a seatbelt, not a parser of
// every shell form. in says where the script runs. A value of vars counts
// only while it is the one the shell has. left is the work it may take.
func shellWords(script string, depth int, vars map[string]string, left *int) (words []shellWord, in shellFolders, ok bool) {
	words, ok = readShell(script, depth, vars, &shellValues{left: left}, &in, true)
	if _, pwd := vars["PWD"]; ok && in.changedDir && pwd {
		sameDir := !in.unknown && !in.popd && len(in.cd) > 0
		basePWD := resolvedPath(vars["PWD"])
		home := vars["HOME"]
		for _, target := range in.cd {
			*left -= nameSteps
			if rest, tilde := strings.CutPrefix(target, "~"); tilde && home != "" && (rest == "" || rest[0] == '/') {
				target = home + rest
			}
			if *left < 0 || target == "" || target == "-" || target[0] == '~' || strings.ContainsAny(target, computed+globChars) || resolvedPath(rawJoin(basePWD, target)) != basePWD {
				sameDir = false
				break
			}
		}
		if !sameDir {
			vars = maps.Clone(vars)
			if in.startDir != "" && len(in.cd) == 1 && !in.unknown && !in.popd {
				vars["PWD"] = in.startDir
			} else {
				delete(vars, "PWD")
			}
			in = shellFolders{changedDir: true}
			words, ok = readShell(script, depth, vars, &shellValues{left: left}, &in, true)
		}
	}
	return words, in, ok
}

// readShell is shellWords for the values as given, and those the script around
// it gave; it adds to in.
func readShell(script string, depth int, given map[string]string, inherited *shellValues, in *shellFolders, top bool) (words []shellWord, ok bool) {
	if !inherited.spend(len(script)) {
		return nil, false
	}
	f, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(script), "")
	if err != nil {
		return nil, false
	}
	ok = true
	home := given["HOME"]
	if top {
		in.startDir = leadingStartDir(f, home, inherited.left)
	}
	// A variable the script assigns holds any value, or a text the script
	// gave it: a word is read both ways, by base and by held, which grows
	// by those texts.
	base := &shellValues{texts: map[string][]string{}, left: inherited.left}
	for name, value := range given {
		base.texts[name] = []string{value}
	}
	held := &shellValues{texts: maps.Clone(base.texts), left: inherited.left}
	// A nested script can see values assigned by its caller. Keep them as
	// alternatives, without treating them as fixed or changing the caller.
	maps.Copy(held.texts, inherited.texts)
	for _, t := range held.gather(f, home) {
		words = append(words, shellWord{text: strings.ReplaceAll(t, built, computed), reads: true})
		in.built = in.built || builtName(t)
	}
	sets := func(name string) {
		if _, known := given[name]; known {
			ok = false
		}
		switch name {
		case "GLOBIGNORE", "BASHOPTS", "SHELLOPTS": // it changes what a wildcard matches
			in.globChanged = true
		case "CDPATH": // cd may then go to a folder the text does not give
			ok = false
		}
	}
	// texts are the texts of a word, by base and by held.
	texts := func(parts []syntax.WordPart, held *shellValues, glob *bool) []string {
		all, more := slices.Clone(base.wordTexts(parts, glob)), held.wordTexts(parts, new(bool))
		for _, t := range more {
			if !slices.Contains(all, t) {
				all = append(all, t)
			}
		}
		return all
	}
	// run reads a script that script runs, when it has any text to read.
	run := func(inner string, vars map[string]string) {
		if inner = strings.ReplaceAll(inner, built, computed); depth == 0 || inner != "" && strings.Trim(inner, computed+" \t\n") == "" {
			ok = false
			return
		}
		locals := held
		if vars == nil && len(base.texts) > 0 {
			// A wrapper may replace the initial environment.
			locals = &shellValues{texts: maps.Clone(held.texts), left: held.left}
			for name := range base.texts {
				delete(locals.texts, name)
			}
		}
		more, read := readShell(inner, depth-1, vars, locals, in, false)
		words, ok = append(words, more...), ok && read
	}
	shell := func(w string) bool { return slices.Contains(shellNames, path.Base(w)) }
	// unread is a script file whose text the check does not have.
	unread := func(file string) bool {
		clean := path.Clean(file)
		sent, _ := path.Match("/proc/*/fd/*", clean)
		return file != "" && strings.Trim(file, computed) == "" || file == "-" || clean == "/dev/stdin" || strings.HasPrefix(clean, "/dev/fd/") || sent
	}
	// command reads one command: call are its words and alts every text of
	// each. wrapped says another program runs it (find, xargs): that one
	// may give it other values, and puts a text of its own for {}.
	var command func(call []string, alts [][]string, wrapped bool)
	command = func(call []string, alts [][]string, wrapped bool) {
		at := commandIndex(call)
		// env -S splits its text into a command by rules of its own.
		if e := slices.IndexFunc(call[:at], func(w string) bool { return path.Base(w) == "env" }); e >= 0 && slices.ContainsFunc(call[e:at], envSplits) {
			ok = false
		}
		if at == len(call) {
			return
		}
		args, env := call[at+1:], given
		if wrapped {
			env = nil
		}
		// A folder a command names for itself, or its wrapper does (sudo -D).
		for i := range call {
			for _, arg := range alts[i] {
				switch option, value, set := strings.Cut(arg, "="); {
				case set && (option == "--chdir" || option == "--directory"):
					in.at = append(in.at, value)
				case len(arg) > 2 && strings.HasPrefix(arg, "-C"):
					in.at = append(in.at, arg[2:])
				case i+1 < len(call) && (arg == "-C" || arg == "--chdir" || arg == "--directory" || arg == "-D" && i < at):
					in.at = append(in.at, alts[i+1]...)
				}
			}
		}
		switch name := path.Base(call[at]); {
		case strings.Contains(name, computed):
			// A name the shell computes can be any command: cd, shopt.
			in.changedDir, in.globChanged, in.unknown = true, true, true
		case name == "cd" || name == "pushd" || name == "popd":
			// cd alone goes home; pushd and popd alone go back to a folder
			// the script stood in.
			in.changedDir = true
			if name == "popd" {
				in.popd = true
			}
			if target := slices.IndexFunc(args, func(a string) bool { return a == "-" || !strings.HasPrefix(a, "-") && !strings.HasPrefix(a, "+") }); target >= 0 && name != "popd" {
				in.cd = append(in.cd, alts[at+1+target]...)
			} else if name == "cd" {
				in.cd = append(in.cd, "~")
			}
		case name == "shopt" || name == "set" && globOption(args):
			// The shell then matches a wildcard another way (nocaseglob,
			// extglob, dotglob), so the files on disk are not asked.
			in.globChanged = true
		case name == "eval":
			if inner := strings.Join(args, " "); strings.Contains(inner, computed) {
				ok = false
			} else {
				run(inner, env)
			}
		case name == "trap" || name == "alias":
			// trap takes its script before the signals, alias one after each =.
			for i := at + 1; i < len(call); i++ {
				if strings.HasPrefix(call[i], "-") {
					continue
				}
				for _, script := range alts[i] {
					if name == "alias" {
						_, script, _ = strings.Cut(script, "=")
					}
					run(script, env)
				}
				if name == "trap" {
					break
				}
			}
		case name == "find":
			for i, arg := range args {
				if slices.Contains(findRuns, arg) {
					if arg == "-execdir" || arg == "-okdir" { // it runs in each match's folder
						in.changedDir, in.unknown = true, true
					}
					command(args[i+1:], alts[at+i+2:], true)
				}
			}
			return
		case shell(name) && (shellScriptAt(call[at:]) > 0 || slices.Contains(args, "--version") || slices.Contains(args, "--help")):
		case shell(name) || name == "source" || name == ".":
			// The script is the file named first; with none, or with -s, a
			// shell runs what it is sent.
			file := slices.IndexFunc(args, func(a string) bool { return a == "-" || !strings.HasPrefix(a, "-") })
			if file < 0 || shell(name) && shortOption(args[:file], 's') || slices.ContainsFunc(alts[at+1+file], unread) {
				ok = false
			}
		}
		// The script of sh -c is read wherever its shell stands in the call
		// (docker exec, ssh).
		if i := slices.IndexFunc(call, shell); i >= 0 {
			if j := shellScriptAt(call[i:]); j > 0 {
				for _, script := range alts[i+j] {
					// Another program may run it in a folder of its own: any
					// but a wrapper known to stay where it stands.
					if wrapped || i > 0 {
						away := wrapped || i > at || slices.ContainsFunc(call[:i], func(w string) bool {
							return slices.Contains(shellWrappers, path.Base(w)) && !slices.Contains(sameFolderWrappers, path.Base(w))
						})
						script, env, in.changedDir, in.unknown = strings.ReplaceAll(script, "{}", computed), nil, in.changedDir || away, in.unknown || away
					}
					in.globChanged = in.globChanged || globOption(call[i+1:i+j])
					run(script, env)
				}
			}
		}
	}
	// text are the words the shell matches against no file names: a
	// here-document, and the patterns of case, [[ ]] and ${name%pattern}.
	// opened are the words outside a call that a program can open what they
	// name of, message those of a call it can not, and scripts those read
	// as a script of their own.
	owner, text, varSetter := map[*syntax.Word]*syntax.CallExpr{}, map[*syntax.Word]bool{}, map[*syntax.CallExpr]bool{}
	prose, opened, message, scripts := map[*syntax.Word]bool{}, map[*syntax.Word]bool{}, map[*syntax.Word]bool{}, map[*syntax.Word]bool{}
	// piped are the commands whose output another program reads.
	piped := map[syntax.Command]bool{}
	readCall := func(n *syntax.CallExpr) {
		call, alts := make([]string, len(n.Args)), make([][]string, len(n.Args))
		for i, w := range n.Args {
			alts[i] = texts(w.Parts, held, new(bool))
			for j, t := range alts[i] {
				alts[i][j] = strings.ReplaceAll(t, built, computed)
			}
			call[i] = alts[i][0]
		}
		if at := commandIndex(call); at < len(call) {
			name := path.Base(call[at])
			matcher, filter := matchers[name]
			for i := at + 1; i < len(call); i++ {
				prev := call[i-1]
				// What a matcher looks for is its first word that is no option
				// and no option's value, or the value of -e, or in the file -f
				// names.
				option := i > at+1 && takesValue(prev, matcher.short, matcher.long)
				second := i > at+2 && (call[i-2] == "--arg" || call[i-2] == "--argjson") // jq has two values here
				given := option && (prev == "--regexp" || prev[1] != '-' && strings.HasSuffix(prev, "e"))
				looked := given || filter && !option && !second && !strings.HasPrefix(call[i], "-")
				filter = filter && !looked && (!option || !slices.Contains([]string{"-f", "--file", "--from-file"}, prev))
				scripts[n.Args[i]] = name == "eval" || name == "trap" || name == "alias"
				message[n.Args[i]] = looked || name == "[" || name == "test" || (name == "echo" || name == "printf") && !piped[n] ||
					name == "git" && isMessage(gitMessages, prev, call[i]) || (name == "gh" || name == "glab") && isMessage(hostMessages, prev, call[i])
				switch {
				case name == "curl":
					for _, arg := range alts[i] {
						if file := curlFile(prev, arg); file != "" {
							words = append(words, shellWord{text: file, call: n})
						}
					}
				case looked:
					prose[n.Args[i]] = name == "jq"
				case name == "git" && (prev == "-m" || prev == "--message"),
					name == "node" && prev == "-e", strings.HasPrefix(name, "python") && prev == "-c":
					prose[n.Args[i]] = true
				}
			}
			if i := shellScriptAt(call[at:]); i > 0 {
				prose[n.Args[at+i]], scripts[n.Args[at+i]] = true, true
			}
			if strings.Contains(name, computed) || slices.Contains(varSettingBuiltins, name) {
				varSetter[n] = true
			}
		}
		command(call, alts, false)
	}
	base.walk(f, func(n syntax.Node) bool {
		switch n := n.(type) {
		case *syntax.Assign:
			if n.Name == nil {
				break
			}
			sets(n.Name.Value)
		case *syntax.WordIter:
			sets(n.Name.Value)
		case *syntax.BinaryCmd:
			// Text goes on through a program to the next one of the chain.
			if n.Op == syntax.Pipe || n.Op == syntax.PipeAll {
				_, matches := matchers[program(n.Y)]
				piped[n.X.Cmd] = piped[n] || !matches && !slices.Contains(keepers, program(n.Y))
				piped[n.Y.Cmd] = piped[n]
			}
		case *syntax.Stmt:
			// What a program is sent is code or data it reads, but for one
			// that keeps or prints it.
			keeps := slices.Contains(keepers, program(n)) && !piped[n.Cmd]
			for _, r := range n.Redirs {
				text[r.Hdoc] = true
				opened[r.Hdoc] = !keeps
				opened[r.Word] = r.Hdoc == nil && (r.Op != syntax.WordHdoc || !keeps)
			}
		case *syntax.CaseItem:
			for _, pattern := range n.Patterns {
				text[pattern] = true
			}
		case *syntax.BinaryTest:
			if pattern, isWord := n.Y.(*syntax.Word); isWord {
				text[pattern] = true
			}
		case *syntax.ParamExp:
			if index, isWord := n.Index.(*syntax.Word); isWord {
				text[index] = true // ${a[*]} is no pattern
			}
			if n.Exp != nil {
				text[n.Exp.Word] = true
			}
			if n.Repl != nil {
				text[n.Repl.Orig] = true
			}
		case *syntax.Word:
			// Walk visits prefix assignments before the first argument.
			if call := owner[n]; call != nil && call.Args[0] == n {
				readCall(call)
			}
			// The braces are split in a copy: Walk goes on into the word as
			// written, for the commands inside it, and does not know a
			// split one. Text that is no file name takes no assigned value,
			// and the shell expands no braces in it: a heredoc of code would
			// otherwise read as more texts than are judged.
			split, glob, held := *n, false, held
			if text[n] {
				held = base
			} else {
				syntax.SplitBraces(&split)
			}
			for _, t := range texts(split.Parts, held, &glob) {
				reads := opened[n] || owner[n] != nil && !message[n]
				in.built = in.built || reads && builtName(t)
				t = strings.ReplaceAll(t, built, computed)
				words = append(words, shellWord{t, glob && !text[n], owner[n], text[n] || prose[n], reads && !scripts[n]})
				// read HOME, env HOME=/tmp: a command can set a variable too,
				// but ordinary arguments (grep HOME, echo PWD) and heredocs do not.
				if !text[n] {
					if name, _, hasEq := strings.Cut(t, "="); hasEq && !strings.ContainsAny(name, " \t\n") || varSetter[owner[n]] {
						sets(name)
					}
				}
			}
		case *syntax.CallExpr:
			for _, w := range n.Args {
				owner[w] = n
			}
		}
		return ok
	})
	return words, ok && *base.left >= 0
}

// builtName reports a word that can name anything: a part of it is built,
// with no folder written before it, or it is in the host of an address.
func builtName(text string) bool {
	before, _, found := strings.Cut(text, built)
	if !found {
		return false
	}
	if _, address, ok := strings.Cut(before, "://"); ok {
		return !strings.Contains(address, "/")
	}
	folders := pathNames(before[:strings.LastIndexByte(before, '/')+1])
	return !slices.ContainsFunc(folders, func(name string) bool { return name != ".." })
}

// takesValue reports whether option is one whose value is the next word: a
// group of short options that ends with a letter of short, or one of long.
func takesValue(option, short string, long []string) bool {
	if strings.HasPrefix(option, "--") {
		return slices.Contains(long, option)
	}
	i := strings.IndexAny(option, short)
	return len(option) > 1 && option[0] == '-' && short != "" && i == len(option)-1
}

// curlFile returns the file operand of a data, header or form argument.
// A form can specify attributes after the filename.
func curlFile(prev, arg string) string {
	switch {
	case strings.HasPrefix(arg, "-T"), strings.HasPrefix(arg, "-K"):
		return arg[2:]
	case strings.HasPrefix(arg, "-F"):
		prev, arg = "-F", arg[2:]
	case strings.HasPrefix(arg, "-d"), strings.HasPrefix(arg, "-H"):
		prev, arg = arg[:2], arg[2:]
	case strings.HasPrefix(arg, "--"):
		prev, arg, _ = strings.Cut(arg, "=")
	}
	switch prev {
	case "-F", "--form":
		_, value, _ := strings.Cut(arg, "=")
		if len(value) > 1 && (value[0] == '@' || value[0] == '<') {
			file, _, _ := strings.Cut(value[1:], ";")
			return strings.Trim(file, `"`)
		}
	case "--data-urlencode", "--url-query":
		if name, file, ok := strings.Cut(arg, "@"); ok && !strings.Contains(name, "=") {
			return file
		}
	case "-d", "--data", "--data-ascii", "--data-binary", "--json", "-H", "--header", "--proxy-header":
		if file, ok := strings.CutPrefix(arg, "@"); ok {
			return file
		}
	}
	return ""
}

// commandIndex is where the command of call starts, after the wrappers
// (env, timeout, sudo) that run it and their options. command -v only
// looks a name up, so it runs none.
func commandIndex(call []string) int {
	i := 0
	for i < len(call) && slices.Contains(shellWrappers, path.Base(call[i])) {
		if call[i] == "command" && i+1 < len(call) && strings.EqualFold(call[i+1], "-v") {
			return len(call)
		}
		for i++; i < len(call) && !slices.Contains(shellNames, path.Base(call[i])) &&
			(call[i] == "" || call[i][0] == '-' || call[i][0] >= '0' && call[i][0] <= '9' || strings.Contains(call[i], "=") || strings.HasPrefix(call[i-1], "-")); i++ {
		}
	}
	return i
}

// program is the name of the program stmt calls, "" when it is no call.
func program(stmt *syntax.Stmt) string {
	if call, ok := stmt.Cmd.(*syntax.CallExpr); ok && len(call.Args) > 0 {
		return path.Base(call.Args[0].Lit())
	}
	return ""
}

// isMessage reports whether arg is the value of one of options, prev being
// the word before it.
func isMessage(options []string, prev, arg string) bool {
	option, _, inline := strings.Cut(arg, "=")
	return slices.Contains(options, prev) || inline && slices.Contains(options, option) ||
		len(arg) > 2 && arg[0] == '-' && arg[1] != '-' && slices.Contains(options, arg[:2])
}
