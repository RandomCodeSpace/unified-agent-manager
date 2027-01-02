package stats

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

func TestShellCommandKinds(t *testing.T) {
	t.Parallel()
	for command, want := range map[string]string{
		"cd web && rg -n foo src | head -20":                  kindSearch,
		"cat a.go; git status":                                kindGitRead,
		"git -C ../x --no-pager log --oneline -5":             kindGitRead,
		"git branch --show-current":                           kindGitRead,
		"git add -A && git commit -m 'x'":                     kindGitWrite,
		"git branch new-one":                                  kindGitWrite,
		"go vet ./... && go test ./...":                       kindTest,
		"uv run pytest -q 2>&1 | tail -5":                     kindTest,
		"go test ./... > /tmp/out.txt":                        kindTest,
		"npm run build":                                       kindBuild,
		"npx tsc --noEmit":                                    kindLint,
		"npm ci":                                              kindInstall,
		"until glab ci status; do sleep 20; done":             kindWait,
		"glab ci trace 123":                                   kindWait,
		"glab ci list":                                        kindGitlabCI,
		"glab mr view 3":                                      kindGitlab,
		"curl -s https://example.com | jq .":                  kindNet,
		"cat > a.txt <<'EOF'\nx\nEOF":                         kindChange,
		"sed -i s/a/b/ a.txt":                                 kindChange,
		"sed -n 1,20p a.txt":                                  kindRead,
		"echo x >> a.txt":                                     kindChange,
		"ls 2>/dev/null":                                      kindSearch,
		"python3 - <<'EOF'\nprint(1)\nEOF":                    kindInlineScript,
		"python -c 'print(1)'":                                kindInlineScript,
		"python3 tool.py --x":                                 kindScript,
		"./scripts/run.sh":                                    kindScript,
		"kubectl get pods | grep web":                         kindInfra,
		"my-company-tool sync | grep ok":                      kindUnlisted,
		"for f in *.go; do wc -l $f; done":                    kindRead,
		"X=1 timeout 5 rg foo":                                kindSearch,
		"echo done":                                           kindOther,
		"if then (":                                           kindOther,
		"":                                                    kindOther,
		"(cd web && docker compose up -d) && sudo -n ls /etc": kindInfra,
	} {
		if got := readShell(command).kind; got != want {
			t.Errorf("%q is %s, want %s", command, got, want)
		}
	}
	work := readShell("my-company-tool sync && /opt/bin/rg x | sort | wc -l")
	if got := fmt.Sprint(work.programs, work.commands); got != "[unlisted rg wc] 3" {
		t.Errorf("programs and commands: %s", got)
	}
}

// steps writes a journal of one agent's steps, a second apart.
type steps struct {
	t     *testing.T
	lines []string
	at    time.Time
	calls int
}

func (s *steps) line(kind, agent string, data map[string]any) {
	s.at = s.at.Add(time.Second)
	raw, err := json.Marshal(map[string]any{"type": kind, "agentId": agent, "timestamp": s.at.Format(time.RFC3339Nano), "data": data})
	noErr(s.t, err)
	s.lines = append(s.lines, string(raw))
}

// did is a tool call and its result.
type did struct {
	tool    string
	args    any
	gave    string
	failure string
}

func (s *steps) prompt() { s.line("user.message", "", map[string]any{"content": "secret prompt"}) }

func (s *steps) step(agent string, credits float64, tools ...did) {
	initiator := "agent"
	if agent != "" {
		initiator = "sub-agent"
	}
	s.line("assistant.turn_start", agent, map[string]any{"turnId": "0"})
	s.line("session.usage_record", agent, map[string]any{"usage": map[string]any{"model": "m", "initiator": initiator, "inputTokens": 60_000, "copilotUsage": map[string]any{"totalNanoAiu": credits * 1e9}}})
	for _, tool := range tools {
		s.calls++
		id := fmt.Sprint("t", s.calls)
		s.line("tool.execution_start", agent, map[string]any{"turnId": "0", "toolCallId": id, "toolName": tool.tool, "arguments": tool.args})
		done := map[string]any{"toolCallId": id, "success": tool.failure == "", "result": map[string]any{"content": tool.gave}}
		if tool.failure != "" {
			done["error"] = map[string]any{"message": tool.failure, "code": "failure"}
		}
		s.line("tool.execution_complete", agent, done)
	}
	s.line("assistant.turn_end", agent, map[string]any{"turnId": "0"})
}

func bash(command, gave string, exit int) did {
	return did{tool: "bash", args: map[string]any{"command": command, "description": "secret"}, gave: fmt.Sprintf("%s\n<shellId: 1 completed with exit code %d>", gave, exit)}
}

func view(path, gave string) did {
	return did{tool: "view", args: map[string]any{"path": path}, gave: gave}
}

func (s *steps) count() *Counts {
	home := s.t.TempDir()
	journal(s.t, home, "s", s.lines...)
	first := count(s.t, home, s.at)
	// The second time the counts come from the cache: nothing is lost there.
	again := count(s.t, home, s.at)
	rows := rowMap(again.All)
	for key, value := range rowMap(first.All) {
		if key != "scan.journals_read" && rows[key] != value {
			s.t.Errorf("from the cache %s = %q, want %q", key, rows[key], value)
		}
	}
	if rows["scan.journals_read"] != "0" {
		s.t.Errorf("the second count read %s journals", rows["scan.journals_read"])
	}
	return first
}

func newSteps(t *testing.T) *steps {
	return &steps{t: t, at: time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)}
}

func TestStepsByWhatTheyDo(t *testing.T) {
	t.Parallel()
	s := newSteps(t)
	s.prompt()
	s.step("", 4, view("/w/secret/alpha.go", "calls betaHandler here"))
	s.step("", 3, bash("rg -n betaHandler /w/secret", "/w/secret/beta.go:3", 0))                                           // it follows
	s.step("", 2, bash("cat /w/secret/unrelated.md", "text", 0))                                                           // independent
	s.step("", 1, bash("sed -n 1,9p /w/secret/unrelated.md", "text", 0))                                                   // the same file
	s.step("", 5, did{tool: "edit", args: map[string]any{"path": "/w/secret/alpha.go"}}, bash("go test ./...", "FAIL", 1)) // mixed
	s.step("", 6, bash("go build ./...", "a.go:1:2: undefined: secretName", 1))
	s.step("", 1)
	s.line("subagent.started", "a1", map[string]any{"agentName": "explore"})
	s.step("a1", 7, view("/w/secret/alpha.go", "x"))
	s.prompt()
	s.step("", 1, view("/w/secret/alpha.go", "x")) // edited since
	s.line("session.compaction_complete", "", map[string]any{})
	s.step("", 1, view("/w/secret/alpha.go", "x"))
	s.step("", 1, did{tool: "apply_patch", args: "*** Begin Patch\n*** Update File: /w/secret/alpha.go\n"})
	got := s.count()
	rows := rowMap(got.All)
	assertRows(t, rows, map[string]string{
		"steps.main_read": "5", "step_ai_units.main_read": "9", "steps.main_search": "1", "steps.main_mixed": "1", "steps.main_build": "1", "steps.main_reply": "1", "steps.main_edit": "1",
		"steps.subagent_read": "1", "step_ai_units.subagent_read": "7", "subagent_kind_ai_units.explore": "7", "step_repeats.read": "2",
		"looks.main_steps": "6", "looks.main_after_look": "4", "looks.main_same_file": "2", "looks.main_independent": "1", "looks.main_independent_ai_units": "2",
		"shell.test": "1", "shell_failed.test": "1", "shell_failed.build": "1", "shell.read": "2", "shell_programs.go": "2", "shell_programs.joined_commands": "0",
		"reads.views": "4", "reads.views_again": "1", "reads.views_again_after_compaction": "1",
		"edits.prompts": "2", "edits.prompts_checked_after": "1", "edits.prompts_no_command_after": "1", "edits.compile_errors": "1",
		"context.main_calls_50k_to_100k": "10", "context.main_ai_units_50k_to_100k": "25",
	})
	assertExcludes(t, text(got), "secret", "alpha", "handler")
}

func TestWhatAFirewallCosts(t *testing.T) {
	t.Parallel()
	s := newSteps(t)
	fetch := func(url, gave, failure string) did {
		return did{tool: "web_fetch", args: map[string]any{"url": url}, gave: gave, failure: failure}
	}
	page := string(make([]byte, 300))
	s.prompt()
	s.step("", 4, fetch("https://a.secret/1", "", "TypeError: fetch failed"))
	s.step("", 1, bash("curl -s https://a.secret/1", "curl: (6) Could not resolve host: a.secret", 6))
	s.step("", 3, fetch("https://b.secret/1", "Access to this site is blocked by your organization: access denied", ""))
	s.step("", 2, fetch("https://c.secret/1", page, ""), fetch("https://c.secret/2", "", "Error: Failed to fetch https://c.secret/2 - status code 404"))
	s.step("", 1, fetch("https://c.secret/1", page, ""), fetch("https://d.secret", "Contents", ""))
	s.step("", 1, bash("npm ci", "npm error code SELF_SIGNED_CERT\nself-signed certificate in certificate chain", 1))
	s.step("", 1, bash("rg ENOTFOUND app.log", "ENOTFOUND", 0))
	got := s.count()
	assertRows(t, rowMap(got.All), map[string]string{
		"web_fetch.calls": "6", "web_fetch.failure_no_answer": "1", "web_fetch.failure_status_404": "1", "web_fetch.maybe_block_pages": "1", "web_fetch.empty_results": "1", "web_fetch.same_again": "1",
		"web_fetch.steps_lost": "2", "web_fetch.steps_lost_ai_units": "7", "web_fetch.steps_lost_then_shell": "1",
		"shell_network_errors.by_name": "1", "shell_network_errors.by_certificate": "1", "shell_network_errors.in_net": "1", "shell_network_errors.in_install": "1",
	})
	assertExcludes(t, text(got), "secret")
}

func TestFetchFailureClasses(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ code, message, want string }{
		{"failure", "Error: Failed to fetch https://x - status code 403", "status_403"},
		{"failure", "TimeoutError: The operation was aborted due to timeout", "timeout"},
		{"rejected", "The user rejected this tool call.", "not_run"},
		{"failure", "file protocol not supported", "bad_address"},
		{"failure", "unable to get local issuer certificate", "no_answer"},
		{"failure", "strange", "other"},
	} {
		if got := fetchFailureClass(c.code, c.message); got != c.want {
			t.Errorf("%q is %s, want %s", c.message, got, c.want)
		}
	}
}
