package copilot

import (
	"regexp"
	"strings"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
)

// SetAgentPrompt gives the main agent of sessions opened or resumed
// afterwards text in place of the CLI's own working rules; "" leaves those.
func (p *webProvider) SetAgentPrompt(text string) {
	p.customMu.Lock()
	defer p.customMu.Unlock()
	p.agentPrompt = text
}

// ownPrompt is the text that replaces the CLI's working rules in a session
// opened now, "" for none.
func (p *webProvider) ownPrompt() string {
	p.customMu.Lock()
	defer p.customMu.Unlock()
	return p.agentPrompt
}

// cliRules are the blocks of working rules that the CLI (1.0.129) writes
// among what only it knows: which skills there are, the session's folder, how
// a turn in autopilot ends. Some are for the models of one maker. A block that
// is not listed stays, as a later CLI may say something new in it.
var cliRules = func() *regexp.Regexp {
	var any []string
	for _, name := range []string{
		// The section of the tools.
		"bash", "powershell", "view", "edit", "create", "grep", "rg", "glob", "ask_user", "sql", "task", "search_code_subagent",
		"tool_preferences", "gh_cli_preference", "code_search_tools",
		// The section of the session.
		"exploration_and_reading_files", "user_progress_updates", "preamble_messages", "tool_use_guidelines",
		"editing_constraints", "autonomy_and_persistence", "destructive_actions", "subagent_usage",
	} {
		any = append(any, `^<`+name+`>\n.*?^</`+name+`>\n*`)
	}
	any = append(any, `^IMPORTANT: when calling a tool whose parameter is an object[^\n]*\n*`)
	return regexp.MustCompile(`(?ms)` + strings.Join(any, "|"))
}()

// modelLine is how the CLI tells the agent which model it is.
var modelLine = regexp.MustCompile(`(?m)^.*Powered by <model .*$`)

// ownSystemMessage is systemMessage with prompt in place of the CLI's working
// rules. The CLI still writes its safety rules, the folder, the owner's and
// the Project's instruction files, the skills and the session's folder.
func ownSystemMessage(prompt, system, style string) *copilot.SystemMessageConfig {
	if style != "" {
		prompt += "\n\n# Output style\n" + style
	}
	transform := func(f func(string) string) copilot.SectionOverride {
		return copilot.SectionOverride{Action: "transform", Transform: func(now string) (string, error) { return f(now), nil }}
	}
	remove := copilot.SectionOverride{Action: copilot.SectionActionRemove}
	withoutRules := transform(func(now string) string { return cliRules.ReplaceAllString(now, "") })
	return &copilot.SystemMessageConfig{Mode: "customize", Content: system, Sections: map[string]copilot.SectionOverride{
		// The sections of the tone and of the use of tools are parts of it.
		copilot.SectionIdentity: transform(func(now string) string {
			return strings.TrimSpace(prompt + "\n\n" + modelLine.FindString(now))
		}),
		copilot.SectionCodeChangeRules:     remove,
		copilot.SectionGuidelines:          remove,
		copilot.SectionLastInstructions:    remove,
		copilot.SectionToolInstructions:    withoutRules,
		copilot.SectionRuntimeInstructions: withoutRules, // system is here too
	}}
}
