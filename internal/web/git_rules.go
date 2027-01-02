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
const defaultMRPrompt = `- Write for a colleague who uses the product but does not read code, such as a product owner, a tester or a manager.
- Title: one short line that says what is better for the people who use it. Keep the style of the repository's commits (Conventional Commits when it uses them).
- Description, at most 120 words, in three short parts:
  **What was wrong** (or **What was missing**): what a person saw or could not do, with one real example.
  **What is different now**: what the person sees or can do now.
  **How to check it**: the steps to see it in the product, then one sentence about the automatic tests.
- Name things as the product shows them. Use no names of files, functions, components, libraries or tests, and no internal words.
- When people see no difference, say that first, then what the change is good for. Here the name of a library or a tool is fine.
- Add **Good to know** only for a risk, a limit, or something that people must do after the update.`

// mrPrompt is the prompt in force.
func (s Settings) mrPrompt() string {
	if s.GitLabMRPrompt != "" {
		return s.GitLabMRPrompt
	}
	return defaultMRPrompt
}
