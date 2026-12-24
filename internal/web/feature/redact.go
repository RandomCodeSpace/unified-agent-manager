package feature

import "regexp"

// Redacted stands for a credential that was taken out of a text.
const Redacted = "[redacted]"

// RedactLog takes the credentials that a job script printed out of a log.
func RedactLog(text string) string { return redact(text, logCredentials) }

// RedactDiff takes the credentials out of a diff, whose lines start with git's
// mark, and leaves the code that only names one.
func RedactDiff(text string) string { return redact(text, diffCredentials) }

// redact keeps groups 1 and 2 of each match and replaces the text between them.
func redact(text string, patterns []*regexp.Regexp) string {
	for _, pattern := range patterns {
		text = pattern.ReplaceAllString(text, "${1}"+Redacted+"${2}")
	}
	return text
}

// logCredentials are credentials a job script printed. GitLab masks only masked
// variables, and every reader of a job log shows the text or sends it to the
// Utility model. A key after "/" is URL userinfo, handled last.
var logCredentials = []*regexp.Regexp{
	privateKeyPattern,
	authorizationPattern,
	bearerPattern,
	regexp.MustCompile(`(?im)((?:^|[^A-Za-z0-9_./-])[A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key|credential)[A-Za-z0-9_.-]*["']?[ \t]*[:=][ \t]*)(?:"[^"\n]*"|'[^'\n]*'|\S+)`),
	gitLabTokenPattern,
	regexp.MustCompile(`()\bGR1348941[0-9A-Za-z_-]{8,}`),
	urlPasswordPattern,
}

// diffCredentials are credentials in code: those that look like nothing else,
// and a text given to a name for one. Without quotes it is one only as a whole
// line of NAME=text or name: text, as in a script or YAML; the rest, as
// "token := read()" and "token = other", is code.
var diffCredentials = []*regexp.Regexp{
	privateKeyPattern,
	authorizationPattern,
	bearerPattern,
	gitLabTokenPattern,
	regexp.MustCompile(`()\b(?:gh[oprsu]_|github_pat_|xox[abp]-|AKIA)[0-9A-Za-z_-]{16,}`),
	regexp.MustCompile(`(?i)(` + credentialKey + `[A-Za-z0-9_.-]*["']?[ \t]*(?:=>|:=|[:=])[ \t]*["'\x60])[^"'\x60\s]{8,}(["'\x60])`),
	regexp.MustCompile(`(?im)^([+ -][ \t]*(?:-[ \t]+)?(?:(?:export|ENV|ARG)[ \t]+)?["']?[A-Za-z0-9_.-]*` + credentialKey + `[A-Za-z0-9_.-]*["']?(?:=|[ \t]*:[ \t]+))[^"'\x60\s$&*(){}\[\]<>,;]{8,}([ \t]*|[ \t]+#.*)$`),
	urlPasswordPattern,
}

const credentialKey = `(?:token|secret|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key|credential)`

// The credentials that look like nothing else, in a log or in code.
var (
	// An "=" cannot start the value: "authorization := read()" is code.
	authorizationPattern = regexp.MustCompile(`(?i)(\b(?:proxy-)?authorization[ \t]*[:=][ \t]*)(?:(?:bearer|basic|token)[ \t]+)?[^\s=]\S*`)
	bearerPattern        = regexp.MustCompile(`(?i)(\b(?:bearer|basic)[ \t]+)[A-Za-z0-9._~+/-]{8,}=*`)

	privateKeyPattern  = regexp.MustCompile(`(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)(?s:.*?)(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|\z)`)
	gitLabTokenPattern = regexp.MustCompile(`()\b(?:glpat|glptt|gldt|glrt|glrtr|glcbt|gljsrt|glimt|glagent|gloas|glsoat|glffct|glft|glwt|glhcat)-[0-9A-Za-z_.-]{8,}`)
	urlPasswordPattern = regexp.MustCompile(`(\b[a-z][a-z0-9+.-]*://[^/\s:@]+:)[^/\s@]+(@)`)
)
