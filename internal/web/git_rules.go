package web

import "cmp"

// maxMRPromptRunes bounds the owner's prompt in Settings.
const maxMRPromptRunes = 4000

// maxCoAuthorRunes bounds the co-author trailer's value in Settings.
const maxCoAuthorRunes = 200

// defaultCommitPrompt is the commit message instructions when Settings
// leaves them empty.
const defaultCommitPrompt = `Write one line only: "type(scope): summary" (Conventional Commits). Type is feat, fix, docs, style, refactor, perf, test, build, ci, chore or revert. The scope is optional, and "!" after it marks a breaking change. Write the summary in the imperative, in plain words, at most 72 characters, with no period at the end. Add no body.`

// gitRules are the instructions agents get for commits and pull or merge
// requests (agentapi.ProviderSettings), and whether the provider adds its own
// co-author trailer: only when the co-author is on without a name.
func (s Settings) gitRules() (string, bool) {
	rules := "Commit messages:\n" + cmp.Or(s.CommitPrompt, defaultCommitPrompt) + "\n\nPull and merge requests:\n" + s.mrPrompt() + "\n\n"
	switch {
	case !s.CoAuthor.Enabled:
		return rules + "Write commit messages and pull or merge request titles and descriptions as the owner's own work: no Co-authored-by trailer and no line crediting an AI, agent or tool, unless the owner asks for one.", false
	case s.CoAuthor.Name != "":
		return rules + `End every commit message with the trailer "Co-authored-by: ` + s.CoAuthor.Name + `" after a blank line. Add no other co-author trailer and no line crediting an AI, agent or tool.`, false
	default:
		return rules + "Add no line crediting an AI, agent or tool other than the co-author trailer.", true
	}
}

// defaultMRPrompt is the pull and merge request instructions when Settings
// leaves them empty. Agents get them.
const defaultMRPrompt = `- Title: one short line in plain, professional words that names the outcome, in the style of the repository's commits (Conventional Commits when it uses them).
- Description: explain the change to a reader who has not seen the work: the problem or need, what is different now, why it is solved this way, and how it was checked. Use short paragraphs or bullets in plain words, as long as the change needs. Do not go through the files and what changed in each: the diff shows that.`

// mrPrompt is the prompt in force.
func (s Settings) mrPrompt() string {
	if s.GitLabMRPrompt != "" {
		return s.GitLabMRPrompt
	}
	return defaultMRPrompt
}
