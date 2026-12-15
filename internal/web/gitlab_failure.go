package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A failed job's chip names what failed ("Tests failed · 2 tests"), read
// from GitLab's failure reason or the end of its job log. Only the kind and
// a count leave this file: job logs can carry runner tokens.

// gitLabFailureKinds are tried in order after failed tests; the first match
// names the failure.
var gitLabFailureKinds = []struct {
	kind string
	re   *regexp.Regexp
}{
	{"infra", regexp.MustCompile(`(?i)exit code 137|no space left on device|pull access denied|job failed \(system failure\)`)},
	{"auth", regexp.MustCompile(`(?i)\b401 unauthorized|\b403 forbidden|authentication (?:failed|required)|HTTP Basic: Access denied|permission denied \(publickey\)|could not read username`)},
	{"timeout", regexp.MustCompile(`(?i)execution took longer than|job timed out|panic: test timed out`)},
	{"lint", regexp.MustCompile(`(?i)\b(?:golangci-lint|eslint|stylelint|ruff|flake8|pylint|rubocop|shellcheck|hadolint|markdownlint)\b`)},
	{"typecheck", regexp.MustCompile(`\berror TS\d+:`)},
	{"build", regexp.MustCompile(`(?i)build failed|compilation failed|could not compile|BUILD FAILURE|\berror\[E\d+\]|cannot find symbol|\.go:\d+:\d+: |npm ERR!|make: \*\*\* .*Error \d+`)},
}

var gitLabFailureLabels = map[string]string{
	"tests": "Tests failed", "build": "Build failed", "lint": "Lint failed", "typecheck": "Type check failed",
	"timeout": "Timed out", "infra": "Runner failure", "auth": "Auth failed",
}

// goTopFailRE counts failed Go tests, not their failed subtests.
var goTopFailRE = regexp.MustCompile(`(?m)^--- FAIL: `)

// gitLabFailedTests counts failed tests: Go's top-level --- FAIL lines, else
// the failed count of Jest, Vitest, pytest, cargo or TAP output. A Go
// package that failed to build or timed out counts none. It reads each line
// as the job printed it, without a runner's stamps.
func gitLabFailedTests(tail string) int {
	tail = gitLabRunnerStampRE.ReplaceAllString(tail, "")
	if n := len(goTopFailRE.FindAllString(tail, -1)); n > 0 || goFailPkgRE.MatchString(tail) {
		return n
	}
	if c := countsOf(tail); c != nil {
		return c.failed
	}
	return 0
}

// gitLabRunnerStampRE is the timestamp and stream mark a runner may put
// before each log line ("2026-12-15T04:37:35.635651Z 01O ").
var gitLabRunnerStampRE = regexp.MustCompile(`(?m)^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z [0-9a-f]{2}[OE][+ ]?`)

// gitLabFailureOf names what a failed job's log tail failed on; an empty
// Kind when nothing is recognised.
func gitLabFailureOf(tail string) store.WebGitLabFailure {
	// The line patterns read each line as the job printed it.
	tail = gitLabRunnerStampRE.ReplaceAllString(tail, "")
	if n := gitLabFailedTests(tail); n > 0 {
		return store.WebGitLabFailure{Kind: "tests", Detail: fmt.Sprintf("%d %s", n, plural(n, "test", "tests"))}
	}
	for _, k := range gitLabFailureKinds {
		if k.re.MatchString(tail) {
			return store.WebGitLabFailure{Kind: k.kind}
		}
	}
	return store.WebGitLabFailure{}
}

// readGitLabJobFailure trusts GitLab's own runner failure reasons and reads
// the job log only for the rest; tail is the log's end when it was read.
func readGitLabJobFailure(ctx context.Context, gate glabGate, projectID int64, job GitLabJob) (failure store.WebGitLabFailure, tail string, err error) {
	if job.FailureReason == "stuck_or_timeout_failure" {
		return store.WebGitLabFailure{Kind: "timeout"}, "", nil
	}
	if slices.Contains(gitLabInfraReasons, job.FailureReason) {
		return store.WebGitLabFailure{Kind: "infra"}, "", nil
	}
	trace, err := readGitLabJobTrace(ctx, gate, projectID, job.ID)
	if err != nil {
		return store.WebGitLabFailure{}, "", err
	}
	return gitLabFailureOf(trace.Text), trace.Text, nil
}

// gitLabFailureJobs bounds the failed job logs one refresh reads.
const gitLabFailureJobs = 5

func gitLabFailureKey(gate glabGate, jobID int64) string {
	return gate.Host + "\n" + gate.Path + "\n" + strconv.FormatInt(jobID, 10)
}

// labelGitLabJob names what job failed on from f.
func labelGitLabJob(job *GitLabJob, f store.WebGitLabFailure) {
	job.FailureKind, job.FailureDetail = gitLabFailureLabels[f.Kind], ""
	if f.Kind == "infra" {
		job.FailureDetail = "not your change"
	} else if job.FailureKind != "" {
		job.FailureDetail = f.Detail
	}
}

// labelGitLabJobs labels the failed jobs already classified, without
// reading GitLab, and reports whether every failed job has been.
func (m *Manager) labelGitLabJobs(gate glabGate, jobs []GitLabJob) bool {
	m.gitlab.mu.Lock()
	defer m.gitlab.mu.Unlock()
	all := true
	for i := range jobs {
		if jobs[i].Status != "failed" {
			continue
		}
		f, found := m.gitlab.failures[gitLabFailureKey(gate, jobs[i].ID)]
		if found {
			labelGitLabJob(&jobs[i], f)
		}
		all = all && found
	}
	return all
}

// classifyGitLabJobs reads what the failed jobs not yet classified failed
// on, at most gitLabFailureJobs a call, and labels them. Each job is read
// once: from the commit's receipt when UAM tracks it, else its job log. The
// caller holds gitlab.work.
func (m *Manager) classifyGitLabJobs(ctx context.Context, gate glabGate, projectID int64, commitKey string, jobs []GitLabJob) {
	if m.labelGitLabJobs(gate, jobs) {
		return
	}
	read := 0
	for _, job := range jobs {
		if job.Status != "failed" || read == gitLabFailureJobs || ctx.Err() != nil {
			continue
		}
		key := gitLabFailureKey(gate, job.ID)
		m.gitlab.mu.Lock()
		_, found := m.gitlab.failures[key]
		m.gitlab.mu.Unlock()
		if found {
			continue
		}
		read++
		if m.readGitLabJobFailureOnce(ctx, gate, projectID, key, commitKey, job) == nil {
			break
		}
	}
	m.labelGitLabJobs(gate, jobs)
}

func (m *Manager) rememberGitLabFailure(key string, f store.WebGitLabFailure) {
	m.gitlab.mu.Lock()
	defer m.gitlab.mu.Unlock()
	if m.gitlab.failures == nil {
		m.gitlab.failures = make(map[string]store.WebGitLabFailure)
	}
	if len(m.gitlab.failures) >= 4096 {
		clear(m.gitlab.failures)
	}
	m.gitlab.failures[key] = f
}

// readGitLabJobFailureOnce answers from the receipt of the job's commit, or
// reads the job and saves what it found there. A log the patterns miss goes
// to the decision model, in the background. nil while GitLab rate limits.
func (m *Manager) readGitLabJobFailureOnce(ctx context.Context, gate glabGate, projectID int64, failureKey, commitKey string, job GitLabJob) *store.WebGitLabFailure {
	cfg, err := m.store.Load()
	if err != nil {
		return nil
	}
	rec, tracked := cfg.WebGitLab[commitKey]
	if f, found := rec.Failures[job.ID]; found {
		m.rememberGitLabFailure(failureKey, f)
		return &f
	}
	f, tail, err := readGitLabJobFailure(ctx, gate, projectID, job)
	m.gitLabRememberBackoff(gate.Host, err)
	if gitLabLimited(err) || ctx.Err() != nil {
		return nil
	}
	m.rememberGitLabFailure(failureKey, f)
	// An unreadable log is not read again by this process; only a read one is saved.
	switch {
	case err == nil && f.Kind == "" && strings.TrimSpace(tail) != "":
		m.startGitLabFailureDecision(failureKey, commitKey, tracked, job, tail)
	case err == nil && tracked:
		m.saveGitLabJobFailure(commitKey, job.ID, f)
	}
	return &f
}

// gitLabFailureOptions are the kinds the decision model picks from for a log
// the patterns miss; "other" gets no label.
var gitLabFailureOptions = []DecisionOption{
	{ID: "tests", Description: "Automated tests ran and some failed"},
	{ID: "build", Description: "Compiling, bundling or packaging failed"},
	{ID: "lint", Description: "A linter, formatter or static style check failed"},
	{ID: "typecheck", Description: "A type checker reported type errors"},
	{ID: "timeout", Description: "The job or one of its steps ran out of time"},
	{ID: "infra", Description: "The runner, network, container image, disk or memory failed, not the code"},
	{ID: "auth", Description: "Credentials, tokens or permissions were missing or refused"},
	{ID: "other", Description: "The log shows a failure that fits none of the other options"},
}

// startGitLabFailureDecision asks the decision model what a job failed on,
// from its name, stage and the last 8 KB of its log, without holding up
// GitLab reads. Shutdown waits for it.
func (m *Manager) startGitLabFailureDecision(failureKey, commitKey string, tracked bool, job GitLabJob, tail string) {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.titles.Add(1)
	m.mu.Unlock()
	go func() {
		defer log.Recover("ci failure kind", &m.mu)
		defer m.titles.Done()
		result, err := m.Decide(context.Background(), DecisionRequest{Purpose: "ci-failure-kind",
			Instructions: "Name what this failed GitLab CI job failed on, from its name, stage and the end of its log.",
			Input:        "Job: " + job.Name + "\nStage: " + job.Stage + "\nLog tail:\n" + gitLabLogTail(tail, 8<<10),
			Options:      gitLabFailureOptions})
		var f store.WebGitLabFailure
		if err == nil && !result.Abstained {
			f.Kind = result.Choice
		}
		// A failed call is not saved: the next process asks again.
		if err == nil && tracked {
			m.saveGitLabJobFailure(commitKey, job.ID, f)
		}
		if err == nil {
			m.rememberGitLabFailure(failureKey, f)
		}
	}()
}

func (m *Manager) saveGitLabJobFailure(key string, jobID int64, f store.WebGitLabFailure) {
	if err := m.store.Update(func(cfg *store.Config) error {
		rec, ok := cfg.WebGitLab[key]
		if !ok {
			return nil
		}
		if rec.Failures == nil {
			rec.Failures = make(map[int64]store.WebGitLabFailure)
		}
		rec.Failures[jobID] = f
		cfg.WebGitLab[key] = rec
		return nil
	}); err != nil {
		log.Warn("gitlab failure kind not saved", "job", jobID, "error", err)
	}
}

// gitLabLimited is true for GitLab's 429 and for the backoff it leaves.
func gitLabLimited(err error) bool {
	if err == nil {
		return false
	}
	var apiErr *gitLabAPIError
	if errors.As(err, &apiErr) {
		return apiErr.StatusCode == http.StatusTooManyRequests
	}
	status, _ := errorStatus(err)
	return status == http.StatusTooManyRequests
}
