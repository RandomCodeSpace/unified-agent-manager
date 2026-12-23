package web

import (
	"net"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

// ownCommands finds uam's commands that sign in with the owner's token, also
// with options before their name or with quotes around the words.
var ownCommands = regexp.MustCompile(`(?:^|[^\w.-])uam[\s\\'"]+(?:-\S*[\s\\'"]+)*(?:thread|web)\b`)

// ownAPIReason is what the owner reads on a request that uses UAM, and the
// agent when the owner denies it.
const ownAPIReason = "It names UAM's own command, port or address. UAM works with the owner's rights, so only the owner can allow this."

// setOwnAPI records how an agent reaches this service: the port it listens on
// and the hosts of its public origins, without the port that an address need
// not name. usesUAMLocked looks for them, and in Assisted the reviewer is told
// about them. The addresses in alerts come from them too.
func (m *Manager) setOwnAPI(listen string, origins []string) {
	var patterns, places []string
	if _, port, _ := net.SplitHostPort(listen); port != "" {
		patterns, places = append(patterns, `\b0*`+port+`\b`), append(places, "port "+port+" of this computer")
	}
	for _, origin := range origins {
		if u, err := url.Parse(origin); err == nil && u.Host != "" {
			host := strings.TrimSuffix(u.Host, map[string]string{"http": ":80", "https": ":443"}[u.Scheme])
			patterns, places = append(patterns, `(?i:`+regexp.QuoteMeta(host)+`)`), append(places, host)
		}
	}
	var address *regexp.Regexp
	rules := `Require approval for: the commands "uam thread" and "uam web"`
	if len(patterns) > 0 {
		address = regexp.MustCompile(strings.Join(patterns, "|"))
		rules += "; any request to " + strings.Join(places, " or to ")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.address = DaemonState{Listen: listen, PublicOrigins: origins}
	m.ownAddress = address
	m.assistedRules = rules + ". That is UAM, the program that runs this session with the rights of its owner."
}

// usesUAMLocked says why a request with these texts waits for the owner in
// Safe and Assisted, "" when it does not: one names one of ownCommands, or the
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
