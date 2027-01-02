package copilot

import copilot "github.com/microsoft/copilot-sdk/go/v2"

// systemMessage appends system to the CLI's prompt. An output style replaces
// the CLI's tone section rather than adding to it, so it costs only its own
// length. prompt, when there is one, replaces all of the CLI's working rules.
func systemMessage(prompt, system, style string) *copilot.SystemMessageConfig {
	if prompt != "" {
		return ownSystemMessage(prompt, system, style)
	}
	if style == "" {
		return &copilot.SystemMessageConfig{Mode: "append", Content: system}
	}
	return &copilot.SystemMessageConfig{Mode: "customize", Content: system, Sections: map[string]copilot.SectionOverride{
		copilot.SectionTone: {Action: copilot.SectionActionReplace, Content: style},
	}}
}
