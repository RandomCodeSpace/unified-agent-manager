package stats

import (
	"crypto/sha256"
	"regexp"
	"slices"
)

// NetTally counts what a firewall, a proxy or a wrong address costs: the
// failures that look like a success, and the work that follows a failure. The
// name is exported, or gob leaves it out of the cache.
type NetTally struct {
	// Fetches that succeeded and gave a page that says it is blocked or asks
	// to sign in, and those that gave almost nothing.
	FetchBlockPages, FetchEmpty int
	// Fetches of an address and part already fetched in the session.
	FetchAgain int
	// Steps whose every call was a web_fetch that failed or was blocked, and
	// their AI units; and the steps right after one of them that tried the
	// shell's network programs.
	FetchLostSteps, FetchThenShell int
	FetchLostAiu                   float64
	// ShellNet is the shell commands that could not reach a server, by reason,
	// and ShellNetKinds by what they were for.
	ShellNet, ShellNetKinds map[string]int
}

func newNetTally() NetTally {
	return NetTally{ShellNet: map[string]int{}, ShellNetKinds: map[string]int{}}
}

const (
	// blockPageSize is how long a page that only says it is blocked can be:
	// a longer one is an article that can name the same words.
	blockPageSize = 6 << 10
	// emptyPageSize is the result of a web_fetch that holds no more than the
	// address and a title.
	emptyPageSize = 200
)

// blockPageRE matches what a company's web filter, a proxy or a sign-in says in
// place of the page.
var blockPageRE = regexp.MustCompile(`(?i)zscaler|netskope|forcepoint|fortiguard|blue ?coat|cisco umbrella|web ?filter|(?:access|page|site|website|request|url) (?:is |was |has been )?(?:denied|blocked)|blocked by (?:your|the|our) |proxy authentication required|sign in to your account|login\.microsoftonline\.com|single sign-on`)

// shellNetReasons are the messages of common programs that could not reach a
// server, by reason; the first that matches counts.
var shellNetReasons = []struct {
	reason string
	re     *regexp.Regexp
}{
	{"proxy", regexp.MustCompile(`(?i)\b407 proxy|proxy authentication required|proxyconnect|unable to connect to proxy|from proxy after CONNECT`)},
	{"certificate", regexp.MustCompile(`(?i)ssl certificate problem|self[- ]signed certificate|unable to get local issuer|certificate verify failed|x509: |CERT_[A-Z_]+|PKIX path building failed`)},
	{"name", regexp.MustCompile(`(?i)could not resolve host|ENOTFOUND|EAI_AGAIN|no such host|temporary failure in name resolution|name or service not known`)},
	{"timeout", regexp.MustCompile(`(?i)connection timed out|ETIMEDOUT|i/o timeout|tls handshake timeout|curl: \(28\)|connect timeout`)},
	{"reset", regexp.MustCompile(`(?i)connection reset by|ECONNRESET|curl: \((?:35|52|56)\)`)},
}

// networkKinds are the shell commands that talk to a server. Another command,
// such as a search in a log, can print the same words.
var networkKinds = map[string]bool{kindNet: true, kindInstall: true, kindGitlab: true, kindGitlabCI: true, kindGithub: true, kindGitWrite: true, kindInfra: true, kindBuild: true}

// addShellNet counts a shell command of kind whose output says that it did not
// reach a server.
func (t *tally) addShellNet(kind, output string) {
	if !networkKinds[kind] {
		return
	}
	for _, r := range shellNetReasons {
		if r.re.MatchString(output) {
			t.ShellNet[r.reason]++
			t.ShellNetKinds[kind]++
			return
		}
	}
}

// addFetchStart counts a fetch of what the session fetched already.
func (t *tally) addFetchStart(arguments []byte, js *journalScan) {
	key := sha256.Sum256(arguments)
	t.FetchAgain += b2i(js.fetched[key])
	js.fetched[key] = true
}

// addFetchResult counts a fetch that gave nothing useful, and notes it for its
// step.
func (t *tally) addFetchResult(call *openCall, content string, failed bool) {
	blocked := !failed && len(content) <= blockPageSize && blockPageRE.MatchString(content)
	t.FetchBlockPages += b2i(blocked)
	t.FetchEmpty += b2i(!failed && !blocked && len(content) < emptyPageSize)
	if call.step != nil && (failed || blocked) {
		call.step.lostFetches++
	}
}

// addLostFetches counts a step that only fetched and got nothing, and the
// network commands in the shell right after one.
func (t *tally) addLostFetches(before, step *openTurn) {
	if step.lost() {
		t.FetchLostSteps++
		t.FetchLostAiu += step.aiu
	}
	t.FetchThenShell += b2i(before != nil && before.lost() && slices.Contains(step.kinds, kindNet))
}

// lost reports whether every call of the step was a fetch that gave nothing.
func (w *stepWork) lost() bool { return len(w.kinds) > 0 && w.lostFetches == len(w.kinds) }

// networkRows adds the fetches that gave nothing, and the shell commands that
// did not reach a server.
func (t *tally) networkRows(out *rows) {
	out.add("web_fetch.maybe_block_pages", t.FetchBlockPages)
	out.add("web_fetch.empty_results", t.FetchEmpty)
	out.add("web_fetch.same_again", t.FetchAgain)
	out.add("web_fetch.steps_lost", t.FetchLostSteps)
	out.addF("web_fetch.steps_lost_ai_units", t.FetchLostAiu, 0)
	out.add("web_fetch.steps_lost_then_shell", t.FetchThenShell)
	out.counts("shell_network_errors.by_", ranked(t.ShellNet, 0))
	out.counts("shell_network_errors.in_", ranked(t.ShellNetKinds, 0))
}
