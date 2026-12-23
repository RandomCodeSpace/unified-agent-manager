package web

import (
	"net"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

// ownCommands finds uam's commands that sign in with the owner's token.
var ownCommands = regexp.MustCompile(`(?:^|[^\w.-])uam\s+(?:thread|web)\b`)

// ownAPIReason is what the owner reads on a request that uses UAM, and the
// agent when the owner denies it.
const ownAPIReason = "It names UAM's own command, port or address. UAM works with the owner's rights, so only the owner can allow this."

// setOwnAPI records how an agent reaches this service: the port it listens on
// and the hosts of its public origins. usesUAMLocked looks for them, and in
// Assisted the reviewer is told about them. The addresses in alerts come from
// them too.
func (m *Manager) setOwnAPI(listen string, origins []string) {
	_, port, _ := net.SplitHostPort(listen)
	patterns, places := []string{`\b0*` + port + `\b`}, []string{"port " + port + " of this computer"}
	for _, origin := range origins {
		if u, err := url.Parse(origin); err == nil && u.Host != "" {
			patterns, places = append(patterns, `(?i:`+regexp.QuoteMeta(u.Host)+`)`), append(places, u.Host)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.address = DaemonState{Listen: listen, PublicOrigins: origins}
	m.ownAddress = regexp.MustCompile(strings.Join(patterns, "|"))
	m.assistedRules = `Require approval for: the commands "uam thread" and "uam web"; any request to ` + strings.Join(places, " or to ") +
		". That is UAM, the program that runs this session with the rights of its owner."
}

// usesUAMLocked says why a command or an address waits for the owner in Safe
// and Assisted, "" when it does not: its text names one of ownCommands, or the
// port or a public host of this service. Copilot cannot know these; all else is
// its decision. The caller holds m.mu.
func (m *Manager) usesUAMLocked(texts ...string) string {
	if slices.ContainsFunc(texts, func(text string) bool {
		return ownCommands.MatchString(text) || m.ownAddress != nil && m.ownAddress.MatchString(text)
	}) {
		return ownAPIReason
	}
	return ""
}
