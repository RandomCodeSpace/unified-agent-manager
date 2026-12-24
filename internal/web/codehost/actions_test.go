package codehost

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// actionsRepo is a repository on GitHub whose gh gives said by its arguments, and an
// error for others. asked gets each run.
func actionsRepo(t *testing.T, said map[string]string, asked *[]string) Repo {
	t.Helper()
	dir := t.TempDir()
	c := New(Options{GH: func(_ context.Context, in string, args ...string) (string, error) {
		line := strings.Join(args, " ")
		*asked = append(*asked, line)
		if out, ok := said[line]; ok && in == dir {
			return out, nil
		}
		return "", errors.New("gh failed")
	}})
	return Repo{Host: gitHub, Path: "o/r", Dir: dir, c: c}
}

const listRuns = "run list --repo o/r --branch feat --commit abc --limit 20 --json databaseId,attempt,status,conclusion,workflowName,url"

func TestRunsOfACommit(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		list string
		want Runs
		err  string
	}{
		"none":    {list: `[]`, want: Runs{None: true}},
		"going":   {list: `[{"databaseId":1,"status":"completed","conclusion":"failure"},{"databaseId":2,"status":"in_progress"}]`, want: Runs{Going: true}},
		"passed":  {list: `[{"databaseId":1,"status":"completed","conclusion":"success"},{"databaseId":2,"status":"completed","conclusion":"cancelled"}]`},
		"no JSON": {list: `gh: hello`, err: "gh run list: "},
		"failed": {list: `[{"databaseId":7,"attempt":2,"status":"completed","conclusion":"failure","workflowName":"C\u001b[31mI","url":"https://github.com/o/r/actions/runs/7"},
			{"databaseId":8,"attempt":1,"status":"completed","conclusion":"success"},
			{"databaseId":9,"attempt":1,"status":"completed","conclusion":"timed_out","workflowName":"Slow"},
			{"databaseId":10,"attempt":1,"status":"completed","conclusion":"startup_failure","workflowName":"Bad"}]`,
			want: Runs{Failed: []Run{{7, 2, "CI", "https://github.com/o/r/actions/runs/7"}, {9, 1, "Slow", ""}, {10, 1, "Bad", ""}}}},
	} {
		var asked []string
		got, err := actionsRepo(t, map[string]string{listRuns: tc.list}, &asked).Runs(t.Context(), "feat", "abc")
		if !reflect.DeepEqual(got, tc.want) || (err == nil) != (tc.err == "") || err != nil && !strings.HasPrefix(err.Error(), tc.err) {
			t.Errorf("%s = %+v, %v", name, got, err)
		}
		if !slices.Equal(asked, []string{listRuns}) {
			t.Errorf("%s asked %q", name, asked)
		}
	}
	var asked []string
	if _, err := actionsRepo(t, nil, &asked).Runs(t.Context(), "feat", "abc"); err == nil || err.Error() != "gh failed" {
		t.Errorf("a failed gh = %v", err)
	}
	if _, err := gitLabClientFake(t, nil).Runs(t.Context(), "feat", "abc"); !errors.Is(err, ErrNoHost) {
		t.Errorf("a GitLab = %v", err)
	}
}

// The jobs are read before the log, which is read only when it is asked for.
func TestRunFailure(t *testing.T) {
	t.Parallel()
	const jobs, log = "run view 7 --repo o/r --json jobs", "run view 7 --repo o/r --log-failed"
	run := Run{ID: 7, Attempt: 1, Workflow: "CI"}
	said := map[string]string{
		jobs: `{"jobs":[{"name":"unit\u001b[31m-tests","conclusion":"failure"},{"name":"build","conclusion":"success"},{"name":"e2e","conclusion":"timed_out"}]}`,
		log:  "unit-tests\tgo test\tFAIL\r\ntoken=" + codehosttest.Token + "\n",
	}
	for name, tc := range map[string]struct {
		said  map[string]string
		log   bool
		jobs  []string
		text  string
		asked []string
	}{
		"without the log": {said, false, []string{"unit-tests", "e2e"}, "", []string{jobs}},
		"with the log":    {said, true, []string{"unit-tests", "e2e"}, "unit-tests\tgo test\tFAIL\ntoken=[redacted]\n", []string{jobs, log}},
		"no failed job":   {map[string]string{jobs: `{"jobs":[{"name":"build","conclusion":"success"}]}`}, false, []string{"CI"}, "", []string{jobs}},
		"no JSON":         {map[string]string{jobs: `hello`}, false, []string{"CI"}, "", []string{jobs}},
	} {
		var asked []string
		jobs, text, err := actionsRepo(t, tc.said, &asked).RunFailure(t.Context(), run, tc.log)
		if err != nil || !slices.Equal(jobs, tc.jobs) || text != tc.text || !slices.Equal(asked, tc.asked) {
			t.Errorf("%s = %q, %q, %v after %q", name, jobs, text, err, asked)
		}
	}
	var asked []string
	if jobs, text, err := actionsRepo(t, nil, &asked).RunFailure(t.Context(), run, true); err == nil || text != "" || !slices.Equal(jobs, []string{"CI"}) {
		t.Errorf("a failed gh = %q, %q, %v", jobs, text, err)
	}
}
