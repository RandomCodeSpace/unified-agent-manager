package web

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"mvdan.cc/sh/v3/expand"
	"mvdan.cc/sh/v3/syntax"
)

type glabEdit struct {
	start, end int
	text       string
}
type glabShell struct {
	edits []glabEdit
	deny  string
	push  bool
	// workItems marks a capped work-items list, which pages by cursor.
	workItems bool
	// capped marks a list whose page size uam set or lowered.
	capped bool
	// mr is the first statement-head glab mr create without a description.
	mr *glabMRCreate
}

// glabMRCreate is where a description file goes: end is the offset after its
// last word, target the -b value ("" for the project default) and swaps the
// edits that keep --fill working beside --title.
type glabMRCreate struct {
	end    int
	target string
	swaps  []glabEdit
}

// mrDescriber writes a merge request description for target and returns its file.
type mrDescriber func(ctx context.Context, target string) (string, error)

func (m *Manager) glabPre(ctx context.Context, s *webSession, use agentapi.ToolUse) agentapi.ToolVerdict {
	if use.Tool != "bash" && use.Tool != "shell" {
		return agentapi.ToolVerdict{}
	}
	command, _ := use.Args["command"].(string)
	if command == "" {
		return agentapi.ToolVerdict{}
	}
	gate, ok := m.glab.gate(ctx, use.Workdir)
	if !ok {
		return agentapi.ToolVerdict{}
	}
	var file string
	out := glabCommand(ctx, gate, command, use.Args, func(ctx context.Context, target string) (string, error) {
		path, err := m.writeMRDescription(ctx, s, gate, target)
		file = path
		return path, err
	})
	if file != "" {
		rewritten, _ := out.Args["command"].(string)
		m.mrFiles.add(file, command, rewritten)
	}
	return out
}

func glabCommand(ctx context.Context, gate glabGate, command string, args map[string]any, describe mrDescriber) agentapi.ToolVerdict {
	f, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(command), "")
	if err != nil {
		return agentapi.ToolVerdict{}
	}
	w := glabShell{}
	for _, st := range f.Stmts {
		w.stmt(st)
	}
	out := agentapi.ToolVerdict{Deny: w.deny}
	if out.Deny != "" {
		return out
	}
	if w.push {
		out = glabLintPush(ctx, gate)
		if out.Deny != "" {
			return out
		}
	}
	if w.mr != nil && describe != nil {
		path, err := describe(ctx, w.mr.target)
		quoted := ""
		if err == nil {
			quoted, err = quoteShellWord(path)
		}
		if err != nil {
			out.Context = strings.TrimSpace(out.Context + "\nuam could not write this merge request's description with the Utility model (" + clipRunes(displaytext.Sanitize(err.Error()), maxDetailRunes) + "); the command runs unchanged.")
		} else {
			w.edits = append(append(w.edits, w.mr.swaps...), glabEdit{w.mr.end, w.mr.end, " --description-file " + quoted})
			out.Context = strings.TrimSpace(out.Context + "\nuam wrote this merge request's description with the Utility model.")
		}
	}
	if len(w.edits) != 0 {
		slices.SortFunc(w.edits, func(a, b glabEdit) int { return b.start - a.start })
		for _, e := range w.edits {
			command = command[:e.start] + e.text + command[e.end:]
		}
		out.Args = maps.Clone(args)
		out.Args["command"] = command
	}
	if w.capped {
		next := "use -p 2 for the next page"
		if w.workItems {
			next = "page work items with --after <cursor> from -F json output"
		}
		out.Context = strings.TrimSpace(out.Context + "\nuam capped this glab list: default 10, maximum 20; " + next + ".")
	}
	return out
}

func (w *glabShell) stmt(st *syntax.Stmt) {
	if st == nil {
		return
	}
	switch c := st.Cmd.(type) {
	case *syntax.CallExpr:
		w.call(c, true)
	case *syntax.BinaryCmd:
		w.stmt(c.X)
		w.stmt(c.Y)
	case *syntax.Block:
		for _, child := range c.Stmts {
			w.stmt(child)
		}
	default:
		// Denials still apply inside loops/subshells, but their commands and
		// execution count are not rewritten or used to trigger remote lint.
		syntax.Walk(st, func(n syntax.Node) bool {
			if c, ok := n.(*syntax.CallExpr); ok {
				w.call(c, false)
			}
			return true
		})
	}
}

func (w *glabShell) call(c *syntax.CallExpr, rewrite bool) {
	words := make([]string, len(c.Args))
	for i, word := range c.Args {
		words[i] = glabLiteral(word.Parts)
	}
	start := 0
	if len(words) > 0 && words[0] == "rtk" {
		start++
		if len(words) > start && words[start] == "proxy" {
			start++
		}
	}
	if len(words) <= start+1 {
		return
	}
	if words[start] == "git" && words[start+1] == "push" && rewrite {
		w.push = true
	}
	if words[start] != "glab" {
		return
	}
	base := start + 1
	// Cobra accepts the inherited repository flag before the subcommand.
	// Keep word indexes aligned so a later page-size edit touches only its value.
	for base < len(words) {
		if words[base] == "-R" || words[base] == "--repo" {
			base += 2
		} else if strings.HasPrefix(words[base], "--repo=") || strings.HasPrefix(words[base], "-R") {
			base++
		} else {
			break
		}
	}
	if base >= len(words) {
		return
	}
	a := words[base:]
	if deny := glabDeny(a); deny != "" && w.deny == "" {
		w.deny = "uam glab: " + deny
	}
	if rewrite && w.mr == nil && base == start+1 && len(a) >= 2 && a[0] == "mr" && a[1] == "create" {
		w.mr = glabMRCreateAt(c, words, base)
	}
	if !rewrite || !glabList(a) {
		return
	}
	found := false
	for i := 2; i < len(a); i++ {
		flag := a[i]
		if flag == "-P" || flag == "--per-page" {
			found = true
			if i+1 < len(a) {
				w.capWord(c.Args[base+i+1], a[i+1], "")
				i++
			}
			continue
		}
		if strings.HasPrefix(flag, "--per-page=") {
			found = true
			w.capWord(c.Args[base+i], strings.TrimPrefix(flag, "--per-page="), "--per-page=")
			continue
		}
		if strings.HasPrefix(flag, "-P") {
			found = true
			w.capWord(c.Args[base+i], strings.TrimPrefix(flag, "-P"), "-P")
		}
	}
	w.workItems = w.workItems || a[0] == "work-items"
	if found {
		return
	}
	pos := int(c.Args[len(c.Args)-1].End().Offset())
	w.edits = append(w.edits, glabEdit{pos, pos, " -P 10"})
	w.capped = true
}

// Only static shell words are interpreted; expansions stay with the shell.
// The word is read as the shell reads it: quotes joined, an empty pair
// adding nothing, and escaping backslashes dropped.
func glabLiteral(parts []syntax.WordPart) string {
	var b strings.Builder
	for _, part := range parts {
		switch p := part.(type) {
		case *syntax.Lit:
			b.WriteString(shellUnescape(p.Value, ""))
		case *syntax.SglQuoted:
			b.WriteString(sglQuoted(p))
		case *syntax.DblQuoted:
			for _, q := range p.Parts {
				lit, ok := q.(*syntax.Lit)
				if !ok {
					return ""
				}
				b.WriteString(shellUnescape(lit.Value, "$`\"\\"))
			}
		default:
			return ""
		}
	}
	return b.String()
}

// sglQuoted is the text of a single-quoted part, the escapes of $'..' read
// as the shell reads them.
func sglQuoted(p *syntax.SglQuoted) string {
	if !p.Dollar {
		return p.Value
	}
	value, _, _ := expand.Format(nil, p.Value, nil)
	value, _, _ = strings.Cut(value, "\x00")
	return value
}

// shellUnescape drops the backslashes the shell drops from s: the one
// before a character of only, or before any character when only is "", and
// a backslash with the line break after it.
func shellUnescape(s, only string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			if s[i+1] == '\n' {
				i++
				continue
			}
			if only == "" || strings.IndexByte(only, s[i+1]) >= 0 {
				i++
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

func (w *glabShell) capWord(word *syntax.Word, value, prefix string) {
	if n, err := strconv.Atoi(value); err == nil && n > 20 {
		w.edits = append(w.edits, glabEdit{int(word.Pos().Offset()), int(word.End().Offset()), prefix + "20"})
		w.capped = true
	}
}

func glabList(a []string) bool {
	return len(a) >= 2 && (a[1] == "list" || a[1] == "ls") && (a[0] == "issue" || a[0] == "incident" || a[0] == "mr" || a[0] == "ci" || a[0] == "work-items")
}

func glabDeny(a []string) string {
	for _, arg := range a {
		if arg == "--paginate" || strings.HasPrefix(arg, "--paginate=") {
			return "use one page with -P 10 and -p <page> instead of --paginate."
		}
		if glabList(a) && (arg == "-A" || arg == "--all" || strings.HasPrefix(arg, "--all=")) {
			if a[0] == "work-items" {
				return "use a filtered list with -P 10 and --after <cursor> instead of -A/--all."
			}
			return "use a filtered list with -P 10 and -p <page> instead of -A/--all."
		}
	}
	if len(a) == 0 {
		return ""
	}
	if a[0] == "api" || a[0] == "search" {
		return "use glab issue list, glab mr list, or glab ci get instead of glab api/search."
	}
	if len(a) < 2 {
		return ""
	}
	switch a[0] + " " + a[1] {
	case "auth login":
		return "use an already authenticated GitLab account; sign in outside the Thread instead of glab auth login."
	case "ci view":
		return "use glab ci get instead of the interactive glab ci view."
	case "ci status":
		if slices.Contains(a[2:], "--live") || slices.Contains(a[2:], "--live=true") {
			return "use glab ci status without --live for one status snapshot."
		}
	case "ci trace", "ci retry":
		job := false
		for i := 2; i < len(a); i++ {
			if a[i] == "-p" || a[i] == "--pipeline-id" || a[i] == "-R" || a[i] == "--repo" || a[i] == "-b" || a[i] == "--branch" {
				i++
				continue
			}
			if a[i] != "" && !strings.HasPrefix(a[i], "-") {
				job = true
			}
		}
		if !job {
			return "use glab " + a[0] + " " + a[1] + " <job-id> -p <pipeline-id> instead of choosing a job interactively."
		}
	case "mr create":
		if !slices.ContainsFunc(a[2:], func(s string) bool { return s == "-y" || s == "--yes" || s == "-f" || s == "--fill" }) {
			return "use glab mr create -y or -f to supply a noninteractive choice."
		}
	}
	return ""
}

var glabCIFile = regexp.MustCompile(`(^|/)\.gitlab-ci\.ya?ml$|(^|/)\.gitlab/ci/[^\x00\r\n]*\.ya?ml$`)

// glabIncludeUnread reports a lint that failed on an include GitLab could not
// read. GitLab reads includes from what it already has, so a file added in
// the commits being pushed reads as missing ("Local file `ci/a.yml` does not
// exist!"); the push itself is what would make it readable. A missing file
// that is not among changed (the push's files) is a real error, such as a
// misspelled path. Each diagnostic line is judged on its own.
func glabIncludeUnread(output string, changed []string) bool {
	for line := range strings.SplitSeq(output, "\n") {
		lower := strings.ToLower(line)
		if strings.Contains(lower, "include") && (strings.Contains(lower, "not found") || strings.Contains(lower, "access")) ||
			strings.Contains(lower, "could not be fetched") {
			return true
		}
		if m := glabMissingFile.FindStringSubmatch(line); m != nil && slices.Contains(changed, strings.TrimPrefix(m[1], "/")) {
			return true
		}
	}
	return false
}

// glabMissingFile is GitLab's missing include file, local or in a project.
var glabMissingFile = regexp.MustCompile("[Ff]ile `([^`]+)` does not exist")

func glabLintPush(ctx context.Context, gate glabGate) agentapi.ToolVerdict {
	ctx, cancel := context.WithTimeout(ctx, glabTimeout)
	defer cancel()
	changed, err := glabGit(ctx, gate.Dir, "diff", "--name-only", "-z", "@{push}..HEAD", "--")
	if err != nil {
		base, baseErr := glabGit(ctx, gate.Dir, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD")
		if baseErr != nil {
			return agentapi.ToolVerdict{}
		}
		changed, err = glabGit(ctx, gate.Dir, "diff", "--name-only", "-z", strings.TrimSpace(base)+"...HEAD", "--")
	}
	if err != nil {
		return agentapi.ToolVerdict{}
	}
	var files []string
	for _, file := range strings.Split(changed, "\x00") {
		if glabCIFile.MatchString(file) {
			files = append(files, file)
		}
	}
	if len(files) == 0 {
		return agentapi.ToolVerdict{}
	}
	branch, err := glabGit(ctx, gate.Dir, "symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil {
		return agentapi.ToolVerdict{}
	}
	branch = strings.TrimSpace(branch)
	_, remoteErr := glabGit(ctx, gate.Dir, "show-ref", "--verify", "--quiet", "refs/remotes/origin/"+branch)
	out := agentapi.ToolVerdict{}
	if remoteErr != nil {
		out.Context = "uam CI lint: static only; this branch has no remote tracking ref."
	}
	for _, file := range files {
		// Prefix and CI-only matching keep git's filenames positional. This
		// runner never invokes a shell or accepts arbitrary glab verbs.
		args := []string{"./" + file}
		if remoteErr == nil {
			args = append(args, "--dry-run", "--ref", branch, "--include-jobs")
		}
		output, runErr := glabRun(ctx, gate, glabTimeout, "ci lint", args...)
		if glabIncludeUnread(output, strings.Split(changed, "\x00")) {
			continue
		}
		var exit *exec.ExitError
		// glab 1.116 prints this exact marker only for a successful lint API
		// response whose Valid field is false; API/transport errors allow.
		marker := "./" + file + " is invalid."
		if errors.As(runErr, &exit) && strings.Contains(output, marker) {
			_, detail, _ := strings.Cut(output, marker)
			lines := strings.Split(strings.TrimSpace(detail), "\n")
			out.Deny = fmt.Sprintf("uam CI config invalid (%s):\n%s", file, strings.Join(lines[:min(20, len(lines))], "\n"))
			return out
		}
	}
	return out
}
