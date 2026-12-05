package web

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func TestGlabManagerDispatch(t *testing.T) {
	t.Parallel()
	s := &webSession{id: "fixture"}
	dir := t.TempDir()
	m := &Manager{sessions: map[string]*webSession{s.id: s}, now: time.Now}
	m.glab.dirs = map[string]glabCachedGate{dir: {gate: glabGate{Dir: dir}, ok: true, at: time.Now()}}
	use := agentapi.ToolUse{Tool: "bash", Workdir: dir, Args: map[string]any{"command": "glab issue list"}}
	if got := m.preToolUse(t.Context(), s, use); got.Args["command"] != "glab issue list -P 10" {
		t.Fatalf("warm hook=%+v", got)
	}
	s.fuses = map[fuseKey]*fuseEntry{{kind: "permission", key: "shell"}: {count: 2}}
	if got := m.preToolUse(t.Context(), s, use); got.Deny == "" || got.Args != nil {
		t.Fatalf("first deny lost: %+v", got)
	}
	s.fuses = nil
	m.glab.dirs[dir] = glabCachedGate{at: time.Now()}
	if got := m.preToolUse(t.Context(), s, use); got.Args != nil || got.Deny != "" {
		t.Fatalf("disabled gate=%+v", got)
	}
}

func TestGlabShellRules(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ command, want, deny string }{
		{"glab search -s x", "", "glab search"},
		{"rtk glab search x", "", "glab issue list"},
		{"rtk proxy glab issue list --paginate", "", "-P 10"},
		{"glab issue list -A", "", "-p <page>"},
		{"glab mr list --all", "", "-P 10"},
		{"glab auth login", "", "outside the Thread"},
		{"glab ci view", "", "glab ci get"},
		{"glab ci status --live", "", "without --live"},
		{"glab ci trace -p 42", "", "<job-id>"},
		{"glab ci retry --pipeline-id 42", "", "<job-id>"},
		{"glab ci trace --branch main", "", "<job-id>"},
		{"glab mr create --title example", "", "-y or -f"},
		{"glab issue list", "glab issue list -P 10", ""},
		{"glab --repo=group/repo issue list", "glab --repo=group/repo issue list -P 10", ""},
		{"glab -Rgroup/repo issue list -P 50", "glab -Rgroup/repo issue list -P 20", ""},
		{"rtk proxy glab mr list -P 50", "rtk proxy glab mr list -P 20", ""},
		{"glab ci list --per-page=80", "glab ci list --per-page=20", ""},
		{"glab incident list -P99", "glab incident list -P20", ""},
		{"glab issue list -P 5 -P 70", "glab issue list -P 5 -P 20", ""},
		{"glab issue list -P '70'", "glab issue list -P 20", ""},
		{"glab issue list -P 4", "", ""},
		{"glab ci trace lint -p 42", "", ""},
		{"glab ci trace \"lint\" -p 42", "", ""},
		{"glab ci retry 17 -p 42", "", ""},
		{"glab mr create -y", "", ""},
		{"glab mr create --fill", "", ""},
		{"glab mr note list", "", ""},
		{"for i in 1 2; do glab issue list; done", "", ""},
		{"(glab issue list)", "", ""},
		{"(glab search x)", "", "glab search"},
		{"x=$(glab ci view)", "", "glab ci get"},
		{"echo glab api projects", "", ""},
		{"other-glab issue list", "", ""},
		{"glab issue list | head -5", "glab issue list -P 10 | head -5", ""},
		{"glab work-items list", "glab work-items list -P 10", ""},
		{"glab work-items ls --type epic -g group", "glab work-items ls --type epic -g group -P 10", ""},
		{"rtk glab work-items list --per-page 50 -F json", "rtk glab work-items list --per-page 20 -F json", ""},
		{"glab work-items list -A", "", "--after <cursor>"},
		{"glab work-items list --paginate", "", "-P 10"},
		{"glab work-items list -P 5", "", ""},
		// This gate has no host for uam to name.
		{"glab api projects/1", "", "GitLab host"},
	} {
		t.Run(tc.command, func(t *testing.T) {
			args := map[string]any{"command": tc.command, "description": "kept", "timeout": 1000}
			got := glabCommand(t.Context(), glabGate{}, tc.command, args, nil)
			if (got.Deny == "") != (tc.deny == "") || !strings.Contains(got.Deny, tc.deny) {
				t.Fatalf("deny=%q want=%q", got.Deny, tc.deny)
			}
			if tc.want == "" {
				if got.Args != nil {
					t.Fatalf("unexpected rewrite=%v", got.Args)
				}
				return
			}
			if got.Args["command"] != tc.want || got.Args["description"] != "kept" || got.Args["timeout"] != 1000 || got.Context == "" || args["command"] != tc.command {
				t.Fatalf("rewrite=%+v", got)
			}
			if workItems := strings.Contains(tc.command, "work-items"); strings.Contains(got.Context, "--after <cursor>") != workItems || strings.Contains(got.Context, "-p 2") == workItems {
				t.Fatalf("next-page hint=%q", got.Context)
			}
		})
	}
}

// glab api passes only as one GET of one REST page. Every allowed and capped
// form here was refused while glab api was refused outright.
func TestGlabAPIRules(t *testing.T) {
	t.Parallel()
	gate := glabGate{Host: "gitlab.example.com"}
	run := func(command string) agentapi.ToolVerdict {
		return glabCommand(t.Context(), gate, command, map[string]any{"command": command}, nil)
	}
	// uam names the checkout's host itself: glab would pick one from its folder.
	t.Run("allowed", func(t *testing.T) {
		for _, tc := range []struct{ command, want string }{
			{"glab api projects/:id/issues", "glab api --hostname gitlab.example.com projects/:id/issues"},
			{"glab api 'projects/group%2Fproj/merge_requests?state=opened&page=2'", "glab api --hostname gitlab.example.com 'projects/group%2Fproj/merge_requests?state=opened&page=2'"},
			{`glab api "projects/1/pipelines?per_page=20"`, `glab api --hostname gitlab.example.com "projects/1/pipelines?per_page=20"`},
			{"glab api -X GET projects/1", "glab api --hostname gitlab.example.com -X GET projects/1"},
			{"glab api -XGET projects/1", "glab api --hostname gitlab.example.com -XGET projects/1"},
			{"glab api -X=GET projects/1", "glab api --hostname gitlab.example.com -X=GET projects/1"},
			{"glab api --method=get projects/1", "glab api --hostname gitlab.example.com --method=get projects/1"},
			{"glab api projects/1 --method GET", "glab api --hostname gitlab.example.com projects/1 --method GET"},
			{`glab api -X "G"'ET' projects/1`, `glab api --hostname gitlab.example.com -X "G"'ET' projects/1`},
			{"glab api -i projects/1 --silent", "glab api --hostname gitlab.example.com -i projects/1 --silent"},
			{"glab api --include projects/1", "glab api --hostname gitlab.example.com --include projects/1"},
			{"rtk glab api projects/1", "rtk glab api --hostname gitlab.example.com projects/1"},
			{"rtk proxy glab api projects/1", "rtk proxy glab api --hostname gitlab.example.com projects/1"},
			{"glab api projects/1 | jq .id", "glab api --hostname gitlab.example.com projects/1 | jq .id"},
			{"cd /tmp/other && glab api user", "cd /tmp/other && glab api --hostname gitlab.example.com user"},
			{"glab api 'projects/1/repository/commits?ref_name=a..b'", "glab api --hostname gitlab.example.com 'projects/1/repository/commits?ref_name=a..b'"},
			// An unquoted ? is a shell wildcard, so uam quotes the endpoint.
			{"glab api projects/1/jobs?per_page=5", "glab api --hostname gitlab.example.com 'projects/1/jobs?per_page=5'"},
			{`glab api "projects/1/issues"?state=opened`, "glab api --hostname gitlab.example.com 'projects/1/issues?state=opened'"},
			{`glab api projects/1/issues\?state=opened`, `glab api --hostname gitlab.example.com projects/1/issues\?state=opened`},
			{"glab api projects/1/issues'?'state=opened", "glab api --hostname gitlab.example.com projects/1/issues'?'state=opened"},
			// Short flags in one group, read as glab reads them.
			{"glab api -iXGET user", "glab api --hostname gitlab.example.com -iXGET user"},
			{"glab api -iX GET user", "glab api --hostname gitlab.example.com -iX GET user"},
			{"glab api -iX=get user", "glab api --hostname gitlab.example.com -iX=get user"},
			{"glab api -ii user", "glab api --hostname gitlab.example.com -ii user"},
			// With the host named, nothing is rewritten, so these run anywhere.
			{"glab api --hostname gitlab.example.com projects/1", ""},
			{"glab api projects/1 --hostname=GitLab.Example.com", ""},
			{"(glab api --hostname gitlab.example.com projects/1)", ""},
			{"if glab api --hostname gitlab.example.com projects/1 >/dev/null; then echo ok; fi", ""},
			{"id=$(glab api --hostname gitlab.example.com projects/:id | jq .id)", ""},
			{"x=$(glab api --hostname gitlab.example.com 'issues?state=opened')", ""},
		} {
			got := run(tc.command)
			rewritten, _ := got.Args["command"].(string)
			if got.Deny != "" || rewritten != tc.want || got.Context != "" {
				t.Errorf("%s: verdict=%+v", tc.command, got)
			}
		}
	})
	t.Run("capped", func(t *testing.T) {
		for _, tc := range []struct{ command, want string }{
			{"glab api 'projects/1/issues?per_page=100&page=2'", "glab api --hostname gitlab.example.com 'projects/1/issues?per_page=20&page=2'"},
			{"glab api projects/1/issues?per_page=50", "glab api --hostname gitlab.example.com 'projects/1/issues?per_page=20'"},
			{`glab api -i "projects/1/issues?state=opened&per_page=21" | jq .`, "glab api --hostname gitlab.example.com -i 'projects/1/issues?state=opened&per_page=20' | jq ."},
			{"glab api 'issues?per_page=5&per_page=99'", "glab api --hostname gitlab.example.com 'issues?per_page=5&per_page=20'"},
			{"glab api 'issues?per%5Fpage=100'", "glab api --hostname gitlab.example.com 'issues?per_page=20'"},
			{"glab api 'issues?per_page=%31%30%30'", "glab api --hostname gitlab.example.com 'issues?per_page=20'"},
			{"glab api 'issues?per_page=all'", "glab api --hostname gitlab.example.com 'issues?per_page=20'"},
			{"rtk glab api issues?per_page=100 --silent", "rtk glab api --hostname gitlab.example.com 'issues?per_page=20' --silent"},
		} {
			got := run(tc.command)
			if got.Deny != "" || got.Args["command"] != tc.want || !strings.Contains(got.Context, "page=2") {
				t.Errorf("%s: verdict=%+v", tc.command, got)
			}
		}
	})
	t.Run("refused", func(t *testing.T) {
		for _, tc := range []struct{ command, deny string }{
			// Any method but GET, however it is spelled.
			{"glab api -X POST projects/1/issues", "only reads"},
			{"glab api -XPOST projects/1/issues", "only reads"},
			{"glab api -X=delete projects/1", "only reads"},
			{"glab api --method=put projects/1", "only reads"},
			{"glab api projects/1 --method PATCH", "only reads"},
			{`glab api -X "PO"'ST' projects/1`, "only reads"},
			{`glab api -X P\OST projects/1`, "only reads"},
			{"glab api -X GET projects/1 -X DELETE", "only reads"},
			{"glab api projects/1 -X", "only reads"},
			{"glab api -X${m} projects/1", "literally"},
			{"glab api -X $m projects/1", "only reads"},
			{`glab api --method="$m" projects/1`, "literally"},
			{"glab api -X $(echo POST) projects/1", "only reads"},
			// Fields and bodies make glab send a POST.
			{"glab api projects/1/issues -f title=x", "endpoint query"},
			{"glab api projects/1/issues -ftitle=x", "endpoint query"},
			{"glab api projects/1/issues -F confidential=true", "endpoint query"},
			{"glab api projects/1/issues --field title=x", "endpoint query"},
			{"glab api projects/1/issues --raw-field=title=x", "endpoint query"},
			{"glab api projects/1/issues --input -", "endpoint query"},
			{"glab api projects/1/uploads --form file=@x", "endpoint query"},
			{"glab api projects/1 -H 'X-HTTP-Method-Override: DELETE'", "no request headers"},
			{"glab api projects/1 --header=X-HTTP-Method-Override:DELETE", "no request headers"},
			{"glab api issues --paginate", "page=<n>"},
			{"glab api issues --paginate=true", "page=<n>"},
			// Flags uam does not know, and combined short flags.
			{"glab api issues --output ndjson", "one endpoint"},
			{"glab api -iX POST projects/1", "only reads"},
			{"glab api -iXPOST projects/1", "only reads"},
			{"glab api -iX=delete projects/1", "only reads"},
			{"glab api -Xi GET projects/1", "only reads"},
			{"glab api projects/1 -iX", "only reads"},
			{"glab api -if a=b projects/1", "endpoint query"},
			{"glab api -iF a=b projects/1", "endpoint query"},
			{"glab api -iH 'X-HTTP-Method-Override: DELETE' projects/1", "no request headers"},
			{"glab api -iz projects/1", "one endpoint"},
			{"glab api -ih projects/1", "one endpoint"},
			{"glab api -i=false projects/1", "one endpoint"},
			{"glab api -i-hostname=gitlab.example.com projects/1", "one endpoint"},
			{"glab api --include=false projects/1", "one endpoint"},
			{"glab api -- projects/1", "one endpoint"},
			{"glab api - projects/1", "one endpoint"},
			{"glab api --help", "one endpoint"},
			{"glab api projects/1 projects/2", "one endpoint"},
			{"glab api -i", "one endpoint"},
			{"glab api", "one endpoint"},
			// Another host.
			{"glab api --hostname gitlab.example.org projects/1", "--hostname"},
			{"glab api --hostname=evil.example projects/1", "--hostname"},
			{"glab api projects/1 --hostname", "--hostname"},
			{"glab api --hostname $h projects/1", "--hostname"},
			{"GITLAB_HOST=evil.example glab api projects/1", "plainly"},
			{"NO_COLOR=1 glab api projects/1", "plainly"},
			// GraphQL and endpoints that are not a relative REST path.
			{"glab api graphql", "GraphQL"},
			{"glab api GraphQL", "GraphQL"},
			{"glab api graphql/", "GraphQL"},
			{"glab api %67raphql", "GraphQL"},
			{"glab api 'graphql?query=x'", "GraphQL"},
			{"glab api graphql -f query='query { currentUser { username } }'", "GraphQL"},
			{"glab api https://gitlab.example.com/api/v4/projects", "relative REST path"},
			{"glab api https://evil.example/api/v4/projects", "relative REST path"},
			{"glab api //evil.example/projects", "relative REST path"},
			{"glab api /projects", "relative REST path"},
			{"glab api projects/../../graphql", "relative REST path"},
			{"glab api projects/%2e%2e/%2E%2E/graphql", "relative REST path"},
			{"glab api 'projects/1/issues?next=https://evil.example'", "relative REST path"},
			{"glab api projects/%zz", "relative REST path"},
			// Words the shell would expand into something else.
			{"glab api {projects,-XPOST}", "relative REST path"},
			{"glab api projects/{1,2}", "relative REST path"},
			{"glab api projects/*", "relative REST path"},
			{"glab api ~/projects", "relative REST path"},
			{"glab api projects/[12]", "relative REST path"},
			{"glab api 'projects/1/issues?labels=[a]'", "relative REST path"},
			{"glab api issues?state=open*", "relative REST path"},
			{"glab api issues?assignee=~root", "relative REST path"},
			{"glab api projects/@(1|2)", "literally"},
			{"glab api 'projects/1 -XPOST'", "relative REST path"},
			{"glab api ''", "literally"},
			{"glab api $endpoint", "literally"},
			{`glab api "projects/$id/issues"`, "literally"},
			{"glab api projects/${id}", "literally"},
			{"glab api $(echo projects)", "literally"},
			{"glab api `echo projects`", "literally"},
			{"glab api projects/1 $flags", "literally"},
			{`glab api projects/1 "$@"`, "literally"},
			{"glab api <(echo projects)", "literally"},
			// Flags before api, and a subcommand the shell computes.
			{"glab -X POST api projects/1/issues", "plainly"},
			{"glab -XPOST api projects/1/issues", "plainly"},
			{"glab -R group/repo api projects", "plainly"},
			{"glab --repo=group/repo api projects", "plainly"},
			{"glab $sub projects/1", "literally"},
			{`glab "$@"`, "literally"},
			{"glab -X POST $sub projects/1", "plainly"},
			// Wrappers and other spellings of glab.
			{"command glab api -X POST projects/1/issues", "plainly"},
			{"command glab api projects/1", "plainly"},
			{"env glab api projects/1", "plainly"},
			{"env GITLAB_HOST=evil.example glab api projects/1", "plainly"},
			{"/usr/bin/env glab api -XDELETE projects/1", "plainly"},
			{"echo -XPOST | xargs glab api projects/1/issues", "plainly"},
			{"xargs -n1 glab api", "plainly"},
			{"exec glab api -X POST projects/1", "plainly"},
			{"timeout 5 glab api -X POST projects/1", "plainly"},
			{"nohup glab api -X POST projects/1 &", "plainly"},
			{"eval glab api -X POST projects/1", "plainly"},
			{"sudo glab api -X POST projects/1", "plainly"},
			{"/usr/bin/glab api -X POST projects/1", "plainly"},
			{"./glab api projects/1", "plainly"},
			{`\glab api -X POST projects/1`, "only reads"},
			{`"glab" 'api' -X POST projects/1`, "only reads"},
			{"command glab $sub projects/1", "plainly"},
			{"sudo -u x glab api projects/1", "plainly"},
			{"timeout 5 glab api projects/1", "plainly"},
			{"timeout -s KILL 5 glab api projects/1", "plainly"},
			{"env -i glab api projects/1", "plainly"},
			{"env nice glab api projects/1", "plainly"},
			{"env A=1 B=2 /usr/bin/glab api projects/1", "plainly"},
			{"env $w glab api projects/1", "plainly"},
			{"xargs -n 1 glab api", "plainly"},
			// Inside substitutions, subshells, loops and redirections.
			{"echo $(glab api -X POST projects/1/issues)", "only reads"},
			{"x=$(glab api -X DELETE projects/1)", "only reads"},
			{"x=`glab api -X DELETE projects/1`", "only reads"},
			{`echo "id: $(glab api graphql)"`, "GraphQL"},
			{"cat <(glab api -XPOST projects/1)", "only reads"},
			{"glab issue list > $(glab api -XPOST projects/1)", "only reads"},
			{"{ echo a; } > $(glab api -XPOST projects/1)", "only reads"},
			{"true && FOO=$(glab api -XPOST projects/1) env", "only reads"},
			{"(glab api -X POST projects/1)", "only reads"},
			{"for i in 1 2; do glab api -f a=b projects/1; done", "endpoint query"},
			{"x=$(glab api 'issues?per_page=100')", "per_page=20"},
			{"for p in 1 2; do glab api issues?per_page=100; done", "per_page=20"},
			// Where uam does not rewrite, the host and the quotes must be written.
			{"(glab api projects/1)", "--hostname gitlab.example.com"},
			{"if glab api projects/1 >/dev/null; then echo ok; fi", "--hostname gitlab.example.com"},
			{"id=$(glab api projects/:id | jq .id)", "--hostname gitlab.example.com"},
			{"for d in a b; do cd $d && glab api user; done", "--hostname gitlab.example.com"},
			{"(glab api --hostname gitlab.example.com issues?state=opened)", "quote"},
			{"x=$(glab api issues?state=opened --hostname gitlab.example.com)", "quote"},
			{"glab search -s x", "glab search"},
		} {
			got := run(tc.command)
			if got.Deny == "" || !strings.Contains(got.Deny, tc.deny) || got.Args != nil {
				t.Errorf("%s: deny=%q want=%q args=%v", tc.command, got.Deny, tc.deny, got.Args)
			}
		}
	})
	t.Run("untouched", func(t *testing.T) {
		for _, command := range []string{
			"echo glab api -X POST projects/1",
			"grep -rn glab api",
			"git commit -m 'allow glab api -X POST'",
			"command -v glab",
			"command glab --version",
			"glab --version",
			"env glab issue view 4",
			"xargs glab issue view",
			"glab issue view $iid",
			"glab mr view api",
			// A wrapper running another command that only names glab api.
			`env printf '%s\n' glab api`,
			"env FOO=1 nice printf glab api",
			"xargs echo glab api",
			"timeout 5 echo glab api projects/1",
			"sudo env grep -rn glab api",
		} {
			if got := run(command); got.Deny != "" || got.Args != nil {
				t.Errorf("%s: verdict=%+v", command, got)
			}
		}
	})
}

func TestGlabLintPush(t *testing.T) {
	for _, tc := range []struct {
		name, output          string
		changed, remote, deny bool
	}{
		{"no-ci", "./.gitlab-ci.yml is invalid.\n1 scrpt", false, true, false},
		{"invalid", "./.gitlab-ci.yml is invalid.\n1 jobs:test unknown keys: scrpt", true, true, true},
		{"static", "./.gitlab-ci.yml is invalid.\n1 jobs:test unknown keys: scrpt", true, false, true},
		{"include", "./.gitlab-ci.yml is invalid.\n1 include project not found", true, true, false},
		{"access", "./.gitlab-ci.yml is invalid.\n1 include access denied", true, true, false},
		// GitLab's own wording for includes added in the commits being pushed.
		{"new-local-include", "./.gitlab-ci.yml is invalid.\n1 Local file `/new.yml` does not exist!", true, false, false},
		{"new-project-file", "./.gitlab-ci.yml is invalid.\n1 Project `group/scratch` file `new.yml` does not exist!", true, true, false},
		{"misspelled-include", "./.gitlab-ci.yml is invalid.\n1 Local file `nwe.yml` does not exist!", true, true, true},
		{"include-word-elsewhere", "./.gitlab-ci.yml is invalid.\n1 jobs:include-docs config contains unknown keys: scrpt\n2 jobs:deploy needs build job, but build was not found", true, true, true},
		{"remote-include", "./.gitlab-ci.yml is invalid.\n1 Remote file `https://example.com/ci.yml` could not be fetched because of a timeout error!", true, true, false},
		{"missing-need", "./.gitlab-ci.yml is invalid.\n1 deploy job needs build job, but build does not exist in the pipeline.", true, true, true},
		{"api-error", "HTTP 503 service unavailable", true, true, false},
		{"valid", "CI/CD YAML is valid!", true, true, false},
		{"timeout", "", true, true, false},
		{"bounded", "./.gitlab-ci.yml is invalid.\n" + strings.Repeat("diagnostic\n", 25), true, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bin := glabTestFake(t, "printf '%s\\n' \"$@\" > \"$0.args\"\nprintf '%s\\n' '"+tc.output+"'\nexit 1")
			if tc.name == "timeout" {
				glabTestWrite(t, bin, "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$0.args\"\nexec sleep 2")
			}
			dir := glabTestRepo(t, "https://gitlab.com/group/scratch.git")
			glabTestWrite(t, filepath.Join(dir, "README"), "base")
			glabTestGit(t, dir, "add", ".")
			glabTestGit(t, dir, "commit", "-m", "base")
			base := glabTestGit(t, dir, "rev-parse", "HEAD")
			glabTestGit(t, dir, "update-ref", "refs/remotes/origin/main", base)
			glabTestGit(t, dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
			if tc.name == "invalid" {
				glabTestGit(t, dir, "config", "branch.main.remote", "origin")
				glabTestGit(t, dir, "config", "branch.main.merge", "refs/heads/main")
			}
			if !tc.remote {
				glabTestGit(t, dir, "switch", "-c", "new-branch")
			}
			file := "README"
			if tc.changed {
				file = ".gitlab-ci.yml"
			}
			glabTestWrite(t, filepath.Join(dir, file), "test:\n  scrpt: echo fixture\n")
			// An include file the push adds, which GitLab does not have yet.
			glabTestWrite(t, filepath.Join(dir, "new.yml"), "jobs: {}\n")
			glabTestGit(t, dir, "add", ".")
			glabTestGit(t, dir, "commit", "-m", "change")
			gate := glabGate{Dir: dir, Host: "gitlab.com", Path: "group/scratch", executable: bin}
			checkCtx := t.Context()
			if tc.name == "timeout" {
				var cancel context.CancelFunc
				checkCtx, cancel = context.WithTimeout(checkCtx, 300*time.Millisecond)
				defer cancel()
			}
			got := glabCommand(checkCtx, gate, "git push --dry-run", map[string]any{"command": "git push --dry-run"}, nil)
			if (got.Deny != "") != tc.deny {
				t.Fatalf("verdict=%+v", got)
			}
			if tc.name == "bounded" && strings.Count(got.Deny, "diagnostic") != 20 {
				t.Fatalf("unbounded detail=%q", got.Deny)
			}
			argv, err := os.ReadFile(bin + ".args")
			if !tc.changed {
				if err == nil {
					t.Fatal("lint ran without CI changes")
				}
				return
			}
			if err != nil || !strings.Contains(string(argv), "./.gitlab-ci.yml") || strings.Contains(string(argv), "--dry-run") != tc.remote {
				t.Fatalf("argv=%s err=%v", argv, err)
			}
			if !tc.remote && !strings.Contains(got.Context, "static only") {
				t.Fatal("missing static note")
			}
			ctx, cancel := context.WithCancel(t.Context())
			cancel()
			if got := glabLintPush(ctx, gate); got.Deny != "" {
				t.Fatalf("canceled lint denied: %+v", got)
			}
		})
	}
}
