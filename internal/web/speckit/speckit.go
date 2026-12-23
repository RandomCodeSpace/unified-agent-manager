// Package speckit puts GitHub Spec Kit in a folder, words the messages that
// run its skills and reads the documents they write. It keeps no state: what
// a Thread does with Spec Kit is in its messages and in its files.
package speckit

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// What a feature message asks for: all steps in one turn, or the documents
// only.
const (
	All  = "all"
	Plan = "plan"
)

// Constitution is the message of the turn that writes a project's
// constitution. Its skill forbids all other work, so it is a turn of its own.
const Constitution = "/speckit-constitution Read this repository: its README, its build and check files and how its code is written. Write at most five short principles that the code already follows. Do no other work: no feature, no code, no commit."

// added starts what Message adds. The browser looks for it to fold that part
// (web/packages/ui/src/lib/specKit.ts).
const added = "Build this with the Spec Kit skills of this project: "

// Message is the owner's text as the feature message: their words first, as
// the title and the branch are made from them.
func Message(text, choice string) string {
	steps := "specify, clarify, plan, tasks, analyze, implement and converge, one after another in this turn. When one is done, go on with the next by yourself. Correct what analyze finds before you implement, and do the tasks that converge adds. Ask me with ask_user only when a decision is really mine. At the end, say in short what is built and what is open. Do not commit unless I ask."
	if choice == Plan {
		steps = "specify, clarify, plan and tasks, one after another in this turn. When one is done, go on with the next by yourself. Ask me with ask_user only when a decision is really mine. Then stop and tell me in short what you plan. Do not commit unless I ask."
	}
	return strings.TrimSpace(text + "\n\n" + added + steps)
}

// Split is a feature message's own text and its choice; "" for a choice says
// that text is another message.
func Split(text string) (own, choice string) {
	for _, choice := range []string{All, Plan} {
		if own, ok := strings.CutSuffix(text, Message("", choice)); ok {
			return strings.TrimSpace(own), choice
		}
	}
	return text, ""
}

// Title is a title that the provider made from the first words of a message,
// without what uam added there; "" when none of them is the owner's.
func Title(title string) string {
	if strings.HasPrefix(title, "/speckit-constitution") {
		return ""
	}
	own, _, _ := strings.Cut(title, strings.TrimSpace(added))
	return strings.TrimSpace(own)
}

const (
	constitutionFile = ".specify/memory/constitution.md"
	skillsDir        = ".github/skills"
	// maxConstitution bounds the company's file.
	maxConstitution = 256 << 10
)

// Find is the path of Spec Kit's program, also where its installer puts it:
// a service seldom has that folder on its PATH. "" when it is not installed.
func Find() string {
	if path, err := exec.LookPath("specify"); err == nil {
		return path
	}
	home, _ := os.UserHomeDir()
	if path, err := exec.LookPath(filepath.Join(home, ".local", "bin", "specify")); err == nil {
		return path
	}
	return ""
}

// literal makes a folder's name one that a pattern takes as it is.
var literal = strings.NewReplacer(`\`, `\\`, `*`, `\*`, `?`, `\?`, `[`, `\[`)

// match are the files of dir that pattern names.
func match(dir, pattern string) []string {
	files, _ := filepath.Glob(filepath.Join(literal.Replace(dir), pattern))
	return files
}

// Skills are the names of the Spec Kit skills in dir that Copilot can load.
func Skills(dir string) []string {
	names := match(dir, skillsDir+"/speckit-*/SKILL.md")
	for i, f := range names {
		names[i] = filepath.Base(filepath.Dir(f))
	}
	return names
}

// Ready reports whether dir has all of Spec Kit for Copilot. A branch can have
// one of its two folders only, when the other is not in Git, and an init that
// was stopped leaves a part: it writes the templates after the skills.
func Ready(dir string) bool {
	skills := Skills(dir)
	for _, name := range []string{"specify", "plan", "tasks", "implement"} {
		if !slices.Contains(skills, "speckit-"+name) {
			return false
		}
	}
	return len(match(dir, ".specify/templates/tasks-template.md")) == 1
}

// Company is what the owner sets for each project: Constitution, an absolute
// path or an https address, is copied to a project without one, and
// Extensions are installed with Spec Kit. Both are optional.
type Company struct {
	Constitution string
	Extensions   []string
}

// ExtensionStep starts the Step of an extension that was not installed.
const ExtensionStep = "specify extension add "

// Failure is a preparation that did not work: the command, or the step, and
// the end of what it said.
type Failure struct{ Step, Output string }

func (f *Failure) Error() string { return f.Step + ": " + f.Output }

// Prepare makes dir ready for a feature message. unwritten says that the
// project still needs its constitution. The company's is read before anything
// changes in dir, and it never replaces one that somebody wrote. After an
// extension failed (ExtensionStep), dir is ready without it.
func Prepare(ctx context.Context, dir string, company Company) (unwritten bool, err error) {
	ready := Ready(dir)
	var constitution []byte
	if company.Constitution != "" && (!ready || unwrittenIn(dir)) {
		if constitution, err = readCompany(ctx, company.Constitution); err != nil {
			return false, &Failure{"Read the company constitution " + shown(company.Constitution), err.Error()}
		}
	}
	if !ready {
		extensions, err := CleanExtensions(company.Extensions)
		if err != nil {
			return false, &Failure{"Extensions to install", "the list in Settings → Features → Spec Kit " + err.Error()}
		}
		specify := Find()
		if specify == "" {
			return false, &Failure{"specify init", "specify is not installed on this server. Settings → Features → Spec Kit has the command."}
		}
		if err := run(ctx, dir, specify, "init", "--here", "--force", "--non-interactive", "--integration", "copilot", "--script", "sh"); err != nil {
			return false, err
		}
		var missing error // the others are installed all the same
		for _, name := range extensions {
			missing = cmp.Or(missing, run(ctx, dir, specify, "extension", "add", name))
		}
		if missing != nil {
			return false, missing
		}
	}
	unwritten = unwrittenIn(dir)
	if unwritten && constitution != nil {
		if err := write(dir, constitution); err != nil {
			return false, &Failure{"Write " + constitutionFile, err.Error()}
		}
		unwritten = false
	}
	return unwritten, nil
}

// maxDocument bounds what is read of one document.
const maxDocument = 1 << 20

// document reads the file name in root, unless it is a link or too large.
func document(root *os.Root, name string) ([]byte, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxDocument {
		return nil, errors.New("not a file, or too large")
	}
	return root.ReadFile(name)
}

// unwrittenIn reports whether dir's constitution is missing or still Spec
// Kit's template. One that cannot be read is somebody's.
func unwrittenIn(dir string) bool {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return false
	}
	defer func() { _ = root.Close() }()
	text, err := document(root, constitutionFile)
	if err != nil {
		return errors.Is(err, fs.ErrNotExist)
	}
	return strings.Contains(string(text), "[PRINCIPLE_1_NAME]") || template(root, "constitution.md", text)
}

// template reports whether text is still the template of the document name.
func template(root *os.Root, name string, text []byte) bool {
	untouched, err := document(root, ".specify/templates/"+strings.TrimSuffix(name, ".md")+"-template.md")
	return err == nil && strings.TrimSpace(string(untouched)) == strings.TrimSpace(string(text))
}

func write(dir string, text []byte) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	if err := root.MkdirAll(filepath.Dir(constitutionFile), 0o750); err != nil {
		return err
	}
	return root.WriteFile(constitutionFile, text, 0o600)
}

// transport is replaced by tests.
var transport http.RoundTripper = http.DefaultTransport

// shown is source for a message: an address without its query, which is for
// the server there alone.
func shown(source string) string {
	if u, err := url.Parse(source); err == nil && u.Scheme == "https" {
		return "https://" + u.Host + u.EscapedPath()
	}
	return source
}

// readCompany reads the company's constitution, a text file of at most
// maxConstitution. Its errors have no address: Prepare names it (shown).
func readCompany(ctx context.Context, source string) ([]byte, error) {
	var from io.ReadCloser
	if strings.HasPrefix(source, "https://") {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, source, nil)
		if err != nil {
			return nil, err
		}
		client := http.Client{Transport: transport, Timeout: 30 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
			req.Header.Del("Referer") // it has the query of the address before
			if req.URL.Scheme != "https" || req.URL.User != nil || len(via) > 5 {
				return errors.New("the address leads to one without https or with a password, or in a circle")
			}
			return nil
		}}
		res, err := client.Do(req) // #nosec G704 -- the address is the owner's own setting.
		if err != nil {
			if u := (*url.Error)(nil); errors.As(err, &u) {
				err = u.Err
			}
			if strings.Contains(err.Error(), "Location") {
				err = errors.New("the address leads to one that UAM cannot read")
			}
			return nil, err
		}
		from = res.Body
		kind, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
		if res.StatusCode != http.StatusOK || kind == "text/html" || kind == "application/xhtml+xml" {
			_ = from.Close()
			return nil, fmt.Errorf("the address answers with %s, %s; UAM needs the plain text file, without a sign-in", res.Status, kind)
		}
	} else {
		info, err := os.Stat(source)
		if err == nil && !info.Mode().IsRegular() {
			err = errors.New("it is not a file")
		}
		if err == nil {
			from, err = os.Open(source) // #nosec G304 -- the path is the owner's own setting.
		}
		if err != nil {
			return nil, err
		}
	}
	defer func() { _ = from.Close() }()
	text, err := io.ReadAll(io.LimitReader(from, maxConstitution+1))
	start := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(string(text[:min(len(text), 1024)]), "\ufeff")))
	switch {
	case err != nil:
		return nil, err
	case len(text) > maxConstitution:
		return nil, errors.New("it is larger than 256 KB")
	case strings.TrimSpace(string(text)) == "" || !utf8.Valid(text) || strings.ContainsRune(string(text), 0):
		return nil, errors.New("it is not a text file")
	case strings.HasPrefix(start, "<!doctype html") || strings.HasPrefix(start, "<html"):
		return nil, errors.New("it is a web page, perhaps a sign-in; UAM needs the plain text file")
	}
	return text, nil
}

// CleanSource is source without space around it. It must be "", an absolute
// path or an https address without a password.
func CleanSource(source string) (string, error) {
	source = strings.TrimSpace(source)
	u, err := url.Parse(source)
	if source == "" || filepath.IsAbs(source) || err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil {
		return source, nil
	}
	return "", errors.New("must be an absolute path or an https address")
}

var extensionName = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)

// CleanExtensions checks extension names, one for each entry.
func CleanExtensions(names []string) ([]string, error) {
	for _, name := range names {
		if !extensionName.MatchString(name) {
			return nil, fmt.Errorf("has a name that is not one of Spec Kit's: %q", name)
		}
	}
	if len(names) > 20 {
		return nil, errors.New("takes at most 20 names")
	}
	return names, nil
}

// output keeps the end of what a command says.
type output []byte

func (o *output) Write(p []byte) (int, error) {
	*o = feature.KeepTail(*o, p, 16<<10)
	return len(p), nil
}

// run runs argv in dir without a shell, in a process group that ends with ctx.
func run(ctx context.Context, dir, name string, args ...string) error {
	var out output
	c := exec.CommandContext(ctx, name, args...) // #nosec G204 -- Spec Kit's program with fixed words and checked names.
	c.Dir, c.Env = dir, feature.CommandEnv()
	c.Stdout, c.Stderr = &out, &out
	c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	c.Cancel = func() error { return syscall.Kill(-c.Process.Pid, syscall.SIGKILL) }
	c.WaitDelay = time.Second
	err := c.Run()
	if err == nil {
		return nil
	}
	if ctx.Err() != nil {
		err = ctx.Err()
		if errors.Is(err, context.DeadlineExceeded) {
			err = errors.New("it did not end in time")
		}
	}
	return &Failure{"specify " + strings.Join(args, " "), strings.TrimSpace(string(out) + "\n" + err.Error())}
}

// Feature is what a Thread builds with Spec Kit, read from its folder.
type Feature struct {
	Name string `json:"name"`
	// Folder is the feature's folder in the Thread's.
	Folder string `json:"folder"`
	// Files are its documents that somebody has written, the specification,
	// the plan and the tasks first.
	Files []string `json:"files"`
	Tasks *Tasks   `json:"tasks,omitempty"`
	// Build is set while the Thread's own tasks are open.
	Build bool `json:"build,omitempty"`
}

// Tasks counts the boxes in tasks.md.
type Tasks struct {
	Done  int `json:"done"`
	Total int `json:"total"`
}

// Edited is the feature folder in dir that edits, a Thread's files with the
// time it wrote each, wrote last, and whether it wrote the tasks there. Of two
// with one time it is the one with the higher number. Paths are absolute or
// start in dir; real is dir without links, or "".
func Edited(dir, real string, edits map[string]time.Time) (folder string, tasks bool) {
	in := func(path string) (string, string) {
		for _, base := range []string{dir, real} {
			if rel, err := filepath.Rel(base, path); base != "" && filepath.IsAbs(path) && err == nil && filepath.IsLocal(rel) {
				path = rel
			}
		}
		parts := strings.SplitN(filepath.ToSlash(filepath.Clean(path)), "/", 3)
		if len(parts) < 3 || parts[0] != "specs" || strings.HasPrefix(parts[1], ".") {
			return "", ""
		}
		return "specs/" + parts[1], parts[2]
	}
	var last time.Time
	for path, at := range edits {
		if f, _ := in(path); f != "" && (folder == "" || at.After(last) || at.Equal(last) && f > folder) {
			folder, last = f, at
		}
	}
	for path := range edits {
		f, name := in(path)
		tasks = tasks || folder != "" && f == folder && name == "tasks.md"
	}
	return folder, tasks
}

var (
	heading   = regexp.MustCompile(`(?m)^#\s+(?:Feature Specification:\s*)?(.+?)\s*$`)
	box       = regexp.MustCompile(`(?m)^\s*[-*+]\s+\[([ xX])\]\s`)
	number    = regexp.MustCompile(`^[0-9-]+-`)
	documents = []string{"spec.md", "plan.md", "tasks.md"}
)

// maxFiles bounds the other files of a feature that are named.
const maxFiles = 30

// Read reads the feature in folder, as Edited gives it; nil when nothing is
// written there. Links are not followed.
func Read(dir, folder string) *Feature {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil
	}
	defer func() { _ = root.Close() }()
	for _, name := range []string{"specs", folder} {
		if info, err := root.Lstat(name); err != nil || !info.IsDir() {
			return nil
		}
	}
	f := &Feature{Folder: folder, Name: strings.ReplaceAll(number.ReplaceAllString(filepath.Base(folder), ""), "-", " ")}
	for _, name := range documents {
		if text, err := document(root, folder+"/"+name); err == nil && !template(root, name, text) {
			f.read(name, string(text))
			f.Files = append(f.Files, name)
		}
	}
	written := len(f.Files)
	_ = fs.WalkDir(root.FS(), folder, func(path string, d fs.DirEntry, err error) error {
		name := strings.TrimPrefix(path, folder+"/")
		switch {
		case err != nil || len(f.Files) >= written+maxFiles:
			return fs.SkipAll
		case strings.HasPrefix(d.Name(), ".") && d.IsDir():
			return fs.SkipDir
		case d.Type().IsRegular() && !strings.HasPrefix(d.Name(), ".") && !slices.Contains(documents, name):
			f.Files = append(f.Files, name)
		}
		return nil
	})
	if len(f.Files) == 0 {
		return nil
	}
	return f
}

// read takes the name of the feature from its specification, and the count
// from its tasks.
func (f *Feature) read(name, text string) {
	switch name {
	case "spec.md":
		if m := heading.FindStringSubmatch(text); m != nil && !strings.HasPrefix(m[1], "[") {
			f.Name = m[1]
		}
	case "tasks.md":
		if all := box.FindAllStringSubmatch(text, -1); len(all) > 0 {
			f.Tasks = &Tasks{Total: len(all)}
			for _, m := range all {
				if m[1] != " " {
					f.Tasks.Done++
				}
			}
		}
	}
}
