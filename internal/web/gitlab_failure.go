package web

import (
	"context"
	"strconv"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// A failed job's chip names what failed ("Tests failed · 2 tests"), as
// codehost.Repo.JobFailure or, for a log that it does not know, the decision model
// says. Each job is read once.

// gitLabFailureJobs bounds the failed job logs one refresh reads.
const gitLabFailureJobs = 5

func gitLabFailureKey(gate codehost.Repo, jobID int64) string {
	return gate.Host + "\n" + gate.Path + "\n" + strconv.FormatInt(jobID, 10)
}

// labelGitLabJobs labels the failed jobs already classified, without
// reading GitLab, and reports whether every failed job has been.
func (m *Manager) labelGitLabJobs(gate codehost.Repo, jobs []codehost.Job) bool {
	m.gitlab.mu.Lock()
	defer m.gitlab.mu.Unlock()
	all := true
	for i := range jobs {
		if jobs[i].Status != "failed" {
			continue
		}
		f, found := m.gitlab.failures[gitLabFailureKey(gate, jobs[i].ID)]
		if found {
			jobs[i].Label(f)
		}
		all = all && found
	}
	return all
}

// classifyGitLabJobs reads what the failed jobs not yet classified failed
// on, at most gitLabFailureJobs a call, and labels them. Each job is read
// once: from the commit's receipt when UAM tracks it, else its job log. The
// caller holds gitlab.work.
func (m *Manager) classifyGitLabJobs(ctx context.Context, gate codehost.Repo, projectID int64, commitKey string, jobs []codehost.Job) {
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
func (m *Manager) readGitLabJobFailureOnce(ctx context.Context, gate codehost.Repo, projectID int64, failureKey, commitKey string, job codehost.Job) *store.WebGitLabFailure {
	cfg, err := m.store.Load()
	if err != nil {
		return nil
	}
	rec, tracked := cfg.WebGitLab[commitKey]
	if f, found := rec.Failures[job.ID]; found {
		m.rememberGitLabFailure(failureKey, f)
		return &f
	}
	f, tail, err := gate.JobFailure(ctx, projectID, job)
	if codehost.Held(err) || ctx.Err() != nil {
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
func (m *Manager) startGitLabFailureDecision(failureKey, commitKey string, tracked bool, job codehost.Job, tail string) {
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
