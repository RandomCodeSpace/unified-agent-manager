package stats

import (
	"path"
	"regexp"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/syntax"
)

// The kinds of check a command can run, in the order a claim names them.
const (
	CheckTest      = "test"
	CheckBuild     = "build"
	CheckLint      = "lint"
	CheckVet       = "vet"
	CheckTypecheck = "typecheck"
)

const checkPM = `(?:npm|pnpm|yarn|bun)(?:\s+run)?`

// checkKinds recognise a simple command by how it starts.
var checkKinds = []struct {
	kind string
	re   *regexp.Regexp
}{
	{CheckVet, regexp.MustCompile(`^go\s+vet\b`)},
	{CheckTypecheck, regexp.MustCompile(`^(?:tsc\b|npx\s+tsc\b|mypy\b|pyright\b|cargo\s+check\b|` + checkPM + `\s+(?:typecheck|type-check|tsc|check-types)\b)`)},
	{CheckLint, regexp.MustCompile(`^(?:eslint\b|npx\s+eslint\b|golangci-lint\b|staticcheck\b|ruff\b|flake8\b|pylint\b|shellcheck\b|cargo\s+clippy\b|prettier\s+.*--check\b|npx\s+prettier\s+.*--check\b|gofmt\s+-l\b|make\s+lint\b|` + checkPM + `\s+lint\b)`)},
	{CheckTest, regexp.MustCompile(`^(?:go\s+test\b|cargo\s+test\b|(?:python3?\s+-m\s+)?pytest\b|npx\s+(?:jest|vitest|playwright\s+test|mocha)\b|jest\b|vitest\b|mocha\b|node\s+(?:--\S+\s+)*--test\b|deno\s+test\b|bun\s+test\b|dotnet\s+test\b|mvn\s+(?:\S+\s+)*(?:test|verify)\b|(?:\./)?gradlew?\s+test\b|rspec\b|phpunit\b|tox\b|ctest\b|make\s+test\b|` + checkPM + `\s+test(?::\S+)?\b)`)},
	{CheckBuild, regexp.MustCompile(`^(?:go\s+build\b|cargo\s+build\b|vite\s+build\b|npx\s+vite\s+build\b|dotnet\s+build\b|mvn\s+(?:\S+\s+)*(?:package|install|verify)\b|(?:\./)?gradlew?\s+build\b|make(?:\s+build)?\s*$|` + checkPM + `\s+build\b)`)},
}

// checkWrapperRE matches a wrapper a command line starts with.
var checkWrapperRE = regexp.MustCompile(`^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+|time\s+|sudo\s+|timeout\s+\S+\s+|env\s+|rtk\s+)`)

// Check is a check that a simple command runs: its kind, and the start of the
// command that says so.
type Check struct{ Kind, Tool string }

// Checks are the checks the simple command text runs, none for most.
func Checks(text string) []Check {
	var out []Check
	for _, c := range checkKinds {
		if tool := c.re.FindString(text); tool != "" {
			out = append(out, Check{c.kind, tool})
		}
	}
	return out
}

// CommandText is a simple command as text, without the wrappers it starts
// with; "" when it cannot be written out.
func CommandText(call *syntax.CallExpr) string {
	words := make([]string, 0, len(call.Args))
	for _, arg := range call.Args {
		if lit := arg.Lit(); lit != "" {
			words = append(words, lit)
			continue
		}
		var b strings.Builder
		if syntax.NewPrinter().Print(&b, arg) != nil {
			return ""
		}
		words = append(words, b.String())
	}
	s := strings.Join(words, " ")
	for next := checkWrapperRE.ReplaceAllString(s, ""); next != s; next = checkWrapperRE.ReplaceAllString(s, "") {
		s = next
	}
	return s
}

// The kinds of work a step or a shell command does, as the rows name them.
const (
	kindWait         = "wait"
	kindTest         = "test"
	kindBuild        = "build"
	kindLint         = "lint"
	kindInstall      = "install"
	kindGitlabCI     = "gitlab_ci"
	kindGitlab       = "gitlab_cli"
	kindGithub       = "github_cli"
	kindInfra        = "infra"
	kindGitWrite     = "git_write"
	kindNet          = "net"
	kindDatabase     = "database"
	kindBrowser      = "browser"
	kindInlineScript = "inline_script"
	kindScript       = "script"
	kindChange       = "change_files"
	kindUnlisted     = "unlisted"
	kindGitRead      = "git_read"
	kindSearch       = "search"
	kindRead         = "read"
	kindSystem       = "system"
	kindOther        = "other"
)

// shellKinds order the kinds of a command line that does more than one thing:
// it counts as the first of these that it does.
var shellKinds = []string{
	kindWait, kindTest, kindBuild, kindLint, kindInstall, kindGitlabCI, kindGitlab, kindGithub, kindInfra, kindGitWrite, kindNet, kindDatabase,
	kindBrowser, kindInlineScript, kindScript, kindChange, kindUnlisted, kindGitRead, kindSearch, kindRead, kindSystem,
}

// programKinds are the programs the rows name, with the kind of work they do.
// A program that is not here is never named: it can be the owner's own.
var programKinds = func() map[string]string {
	out := map[string]string{}
	for kind, names := range map[string]string{
		kindWait:     "sleep wait",
		kindBuild:    "make cmake ninja mvn gradle gradlew dotnet cargo rustc gcc g++ clang javac vite webpack tsc",
		kindLint:     "gofmt goimports prettier oxfmt oxlint black isort",
		kindInstall:  "pip pip3 apt apt-get brew dnf yum apk",
		kindGitlab:   "glab",
		kindGithub:   "gh",
		kindInfra:    "docker docker-compose podman kubectl helm oc terraform tofu terragrunt ansible ansible-playbook az aws gcloud systemctl journalctl argocd kustomize vault",
		kindNet:      "curl wget ssh scp rsync ping nc dig nslookup openssl",
		kindDatabase: "psql mysql sqlite3 redis-cli mongosh sqlcmd",
		kindBrowser:  "playwright-cli",
		kindScript:   "python python3 node bash sh zsh ruby perl deno bun npx java go npm pnpm yarn uv uvx poetry pwsh",
		kindChange:   "mv cp rm mkdir rmdir touch chmod chown ln tar zip unzip gzip gunzip patch truncate",
		kindGitRead:  "git",
		kindSearch:   "rg grep egrep fgrep find fd ls tree ag",
		kindRead:     "cat sed head tail wc awk nl stat file jq yq less more diff cmp md5sum sha256sum base64 strings xxd od",
		kindSystem:   "ps kill pkill pgrep lsof ss netstat top free df du uname which type env date whoami id hostname printenv nproc uptime man",
	} {
		for _, name := range strings.Fields(names) {
			out[name] = kind
		}
	}
	return out
}()

// quietPrograms only prepare a command line or print: they say nothing of what
// it is for.
var quietPrograms = func() map[string]bool {
	out := map[string]bool{}
	for _, name := range strings.Fields("cd pushd popd echo printf export set unset true false : test [ [[ source . exit return read local declare shift trap ulimit umask alias eval exec command sort uniq cut tr xargs tee paste column rev seq basename dirname realpath readlink mktemp pwd") {
		out[name] = true
	}
	return out
}()

var (
	gitFlagsRE    = regexp.MustCompile(`^git(?:\s+(?:-C\s+\S+|-c\s+\S+|--\S+))*\s+`)
	gitReadRE     = regexp.MustCompile(`^(?:status|log|diff|show|blame|grep|ls-files|ls-tree|ls-remote|rev-parse|rev-list|describe|shortlog|cat-file|for-each-ref|merge-base|reflog|check-ignore|name-rev|whatchanged|range-diff|diff-tree|count-objects|help|version|stash\s+(?:list|show)|worktree\s+list|branch(?:\s+(?:-[arvl]+|--list|--show-current|--contains|--merged|--all|--remotes)\b.*)?\s*$|remote(?:\s+(?:-v|show|get-url)\b.*)?\s*$|tag(?:\s+(?:-l|--list)\b.*)?\s*$|config\s+(?:--get|--list|-l)\b)`)
	gitlabCIRE    = regexp.MustCompile(`^glab\s+(?:ci|pipeline|job|runner)\b|^glab\s+api\s+.*\b(?:pipelines|jobs)\b`)
	installRE     = regexp.MustCompile(`^(?:(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add|update|upgrade)\b|yarn\s*$|uv\s+(?:pip|sync|add|lock|tool\s+install)\b|go\s+(?:mod|get|install)\b|cargo\s+(?:install|add|fetch)\b|poetry\s+(?:install|add|lock)\b|python3?\s+-m\s+(?:pip|venv)\b)`)
	followRE      = regexp.MustCompile(`^(?:tail\s+(?:-\S+\s+)*-[a-zA-Z]*f|watch\s|gh\s+run\s+watch\b|glab\s+ci\s+(?:status\s+.*--live|trace)\b)`)
	inlineRE      = regexp.MustCompile(`^(?:python3?|node|ruby|perl|bash|sh|zsh|deno|bun|pwsh)\s+(?:-\S+\s+)*(?:-[a-zA-Z]*[ce]\b|-Command\b|--eval\b|-\s*$|-\s)`)
	interpreterRE = regexp.MustCompile(`^(?:python3?|node|ruby|perl|bash|sh|zsh)\s*$`)
	inPlaceRE     = regexp.MustCompile(`^(?:sed|perl)\s+(?:-\S+\s+)*(?:-[a-zA-Z]*i|--in-place)`)
	goReadRE      = regexp.MustCompile(`^go\s+(?:list|doc|env|version|tool)\b`)
	runnerPrefix  = regexp.MustCompile(`^(?:uv\s+run\s+(?:--\S+\s+)*|poetry\s+run\s+|pnpm\s+exec\s+|npx\s+(?:-y\s+|--yes\s+)?|bunx\s+|nice\s+(?:-n\s+\S+\s+)?|nohup\s+|sudo\s+(?:-n\s+)?|rtk\s+(?:proxy\s+)?)`)
)

// shellWork is what a command line does: the kind it counts as, the programs
// it names, and how many commands it joins.
type shellWork struct {
	kind     string
	programs []string
	commands int
}

// readShell reads what the command line does; its kind is other when the
// parser does not read it or it only prints.
func readShell(command string) shellWork {
	f, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(command), "")
	if err != nil {
		return shellWork{kind: kindOther}
	}
	r := shellReader{kinds: map[string]bool{}}
	for _, st := range f.Stmts {
		r.stmt(st, false)
	}
	out := shellWork{kind: kindOther, programs: r.programs, commands: r.commands}
	if i := slices.IndexFunc(shellKinds, func(k string) bool { return r.kinds[k] }); i >= 0 {
		out.kind = shellKinds[i]
	}
	return out
}

type shellReader struct {
	kinds    map[string]bool
	programs []string
	commands int
}

// stmt reads st; fed is whether it gets its input from a pipe, where a search
// or a read only filters what came before.
func (r *shellReader) stmt(st *syntax.Stmt, fed bool) {
	writes, inline := false, false
	for _, redirect := range st.Redirs {
		switch redirect.Op {
		case syntax.RdrOut, syntax.AppOut, syntax.RdrAll, syntax.AppAll, syntax.RdrClob:
			to := redirect.Word.Lit()
			writes = writes || to != "/dev/null" && !strings.HasPrefix(to, "&")
		case syntax.Hdoc, syntax.DashHdoc, syntax.WordHdoc:
			inline = true
		}
	}
	switch c := st.Cmd.(type) {
	case *syntax.CallExpr:
		r.call(c, fed, writes, inline)
	case *syntax.BinaryCmd:
		r.stmt(c.X, fed)
		r.stmt(c.Y, fed || c.Op == syntax.Pipe || c.Op == syntax.PipeAll)
	case *syntax.FuncDecl:
		r.stmt(c.Body, fed)
	case nil:
	default:
		syntax.Walk(c, func(n syntax.Node) bool {
			if inner, ok := n.(*syntax.Stmt); ok {
				r.stmt(inner, fed)
				return false
			}
			return true
		})
	}
}

func (r *shellReader) call(call *syntax.CallExpr, fed, writes, inline bool) {
	text := CommandText(call)
	for next := runnerPrefix.ReplaceAllString(text, ""); next != text && next != ""; next = runnerPrefix.ReplaceAllString(text, "") {
		text = next
	}
	if text == "" {
		return // it only sets variables
	}
	first, _, _ := strings.Cut(text, " ")
	name := path.Base(strings.Trim(first, `"'`))
	if quietPrograms[name] {
		if writes || name == "tee" {
			r.kinds[kindChange] = true
		}
		return
	}
	kind := programKind(name, text, strings.Contains(first, "/"), inline || fed)
	filters := fed && (kind == kindSearch || kind == kindRead)
	r.commands++
	if _, listed := programKinds[name]; listed {
		r.programs = append(r.programs, name)
	} else {
		r.programs = append(r.programs, kindUnlisted)
	}
	switch {
	case filters:
	case writes && (kind == kindRead || kind == kindUnlisted && inline):
		r.kinds[kindChange] = true
	default:
		r.kinds[kind] = true
	}
}

// programKind is the kind of work the simple command text does, whose program
// is name; hasPath is whether it is named with its folder, and input whether it
// is given text on its standard input.
func programKind(name, text string, hasPath, input bool) string {
	if checks := Checks(text); len(checks) > 0 {
		switch checks[0].Kind {
		case CheckTest, CheckBuild:
			return checks[0].Kind
		}
		return kindLint
	}
	switch {
	case followRE.MatchString(text):
		return kindWait
	case installRE.MatchString(text):
		return kindInstall
	case gitlabCIRE.MatchString(text):
		return kindGitlabCI
	case inPlaceRE.MatchString(text):
		return kindChange
	case goReadRE.MatchString(text):
		return kindRead
	case inlineRE.MatchString(text), input && interpreterRE.MatchString(text):
		return kindInlineScript
	case name == "git":
		if sub := gitFlagsRE.ReplaceAllString(text, ""); gitReadRE.MatchString(sub) || sub == text {
			return kindGitRead
		}
		return kindGitWrite
	}
	if kind, ok := programKinds[name]; ok {
		return kind
	}
	if hasPath || strings.HasSuffix(name, ".sh") || strings.HasSuffix(name, ".py") {
		return kindScript
	}
	return kindUnlisted
}
