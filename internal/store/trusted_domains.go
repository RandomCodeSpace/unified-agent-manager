package store

import (
	"fmt"
	"net/netip"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/publicsuffix"
)

// MaxTrustedDomains is the most entries WebSettings.TrustedDomains may hold.
const MaxTrustedDomains = 50

const (
	maxDomainLength      = 253
	maxDomainLabelLength = 63
	maxErrorEntryRunes   = 120
)

// trustedDomainError is a user-facing validation message returned by
// CleanTrustedDomain and CleanTrustedDomains.
type trustedDomainError string

func (e trustedDomainError) Error() string { return string(e) }

func domainErr(format string, args ...any) error {
	return trustedDomainError(fmt.Sprintf(format, args...))
}

// CleanTrustedDomains trims, lower-cases, validates and deduplicates domains
// while keeping their order. Empty input returns nil with no error.
func CleanTrustedDomains(domains []string) ([]string, error) {
	if len(domains) == 0 {
		return nil, nil
	}
	seen := make(map[string]struct{}, len(domains))
	out := make([]string, 0, len(domains))
	for _, raw := range domains {
		cleaned, err := CleanTrustedDomain(raw)
		if err != nil {
			return nil, err
		}
		if _, dup := seen[cleaned]; dup {
			continue
		}
		seen[cleaned] = struct{}{}
		out = append(out, cleaned)
		if len(out) > MaxTrustedDomains {
			return nil, domainErr("At most %d trusted domains can be saved.", MaxTrustedDomains)
		}
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

// CleanTrustedDomain trims, lower-cases and validates a single trusted domain:
// a host name of labels [a-z0-9-] (1-63 chars, no leading or trailing hyphen,
// total at most 253), an IPv4 address, or localhost, optionally prefixed by *.
// (host names only) and optionally followed by :port (1-65535).
func CleanTrustedDomain(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", domainErr("Enter a host name, for example x.com.")
	}
	shown := safeErrorEntry(trimmed)
	s := strings.ToLower(trimmed)

	if strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) && !unicode.IsSpace(r) }) {
		return "", domainErr("%q is not a valid host name. Enter a host name or IPv4 address, for example x.com.", shown)
	}
	if hasSchemeOrPath(s) {
		return "", domainErr("%q is not a host name. Enter the host name only, for example x.com. Leave out https:// and the path.", shown)
	}
	if strings.ContainsFunc(s, unicode.IsSpace) {
		return "", domainErr("%q contains whitespace. Enter one host name, for example x.com.", shown)
	}

	wildcard := false
	rest := s
	if strings.HasPrefix(rest, "*.") {
		wildcard = true
		rest = rest[2:]
	}
	if strings.Contains(rest, "*") || rest == "" {
		return "", domainErr("%q is not a valid host name. Use * only as a leading *. prefix, for example *.example.com.", shown)
	}

	host := rest
	if before, after, hasColon := strings.Cut(rest, ":"); hasColon {
		if strings.HasPrefix(rest, "[") || strings.Contains(after, ":") {
			return "", domainErr("%q is not a valid host name. Enter a host name or IPv4 address, for example x.com.", shown)
		}
		if before == "" {
			return "", domainErr("%q is not a valid host name. Enter a host name or IPv4 address, for example x.com.", shown)
		}
		if !validTrustedPort(after) {
			return "", domainErr("%q has an invalid port. Use a port number from 1 to 65535.", shown)
		}
		host = before
	}

	if host == "" || len(host) > maxDomainLength {
		return "", domainErr("%q is not a valid host name. Enter a host name or IPv4 address, for example x.com.", shown)
	}

	labels := strings.Split(host, ".")
	if allASCIIDigits(labels[len(labels)-1]) {
		addr, err := netip.ParseAddr(host)
		if err != nil || !addr.Is4() {
			return "", domainErr("%q is not a valid host name. Enter a host name or IPv4 address, for example x.com.", shown)
		}
		if wildcard {
			return "", domainErr("%q is not valid. Wildcards apply to host names, not IP addresses.", shown)
		}
		return s, nil
	}

	for _, label := range labels {
		if !validDomainLabel(label) {
			return "", domainErr("%q is not a valid host name. Enter a host name or IPv4 address, for example x.com.", shown)
		}
	}
	// A wildcard over a public suffix (*.com, *.co.uk, *.github.io) trusts
	// every site registered under it. A one-label suffix the list does not
	// know (*.localhost, *.corp) only matches the default rule and stays allowed.
	if suffix, icann := publicsuffix.PublicSuffix(host); wildcard && suffix == host && (icann || strings.Contains(suffix, ".")) {
		return "", domainErr("%q would trust every site under a public suffix. Use your own domain, for example *.example.com.", shown)
	}
	return s, nil
}

func hasSchemeOrPath(s string) bool {
	if strings.Contains(s, "://") || strings.ContainsAny(s, "/?#") {
		return true
	}
	scheme, rest, ok := strings.Cut(s, ":")
	if !ok || allASCIIDigits(rest) {
		return false
	}
	switch scheme {
	case "http", "https", "ws", "wss", "ftp", "file", "data", "blob", "javascript", "mailto":
		return true
	}
	return false
}

func validTrustedPort(p string) bool {
	if len(p) == 0 || len(p) > 5 || p[0] == '0' || !allASCIIDigits(p) {
		return false
	}
	n := 0
	for i := 0; i < len(p); i++ {
		n = n*10 + int(p[i]-'0')
	}
	return n >= 1 && n <= 65535
}

func allASCIIDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func validDomainLabel(label string) bool {
	if len(label) == 0 || len(label) > maxDomainLabelLength {
		return false
	}
	if label[0] == '-' || label[len(label)-1] == '-' {
		return false
	}
	for i := 0; i < len(label); i++ {
		c := label[i]
		if (c < 'a' || c > 'z') && (c < '0' || c > '9') && c != '-' {
			return false
		}
	}
	return true
}

// safeErrorEntry strips control characters and caps length so an error message
// stays readable on one line even for adversarial input.
func safeErrorEntry(s string) string {
	var b strings.Builder
	b.Grow(min(len(s), maxErrorEntryRunes))
	runes := 0
	for _, r := range s {
		if unicode.IsControl(r) {
			if !unicode.IsSpace(r) {
				continue
			}
			r = ' '
		}
		if runes >= maxErrorEntryRunes {
			b.WriteString("...")
			break
		}
		if !utf8.ValidRune(r) {
			continue
		}
		b.WriteRune(r)
		runes++
	}
	if b.Len() == 0 {
		return s
	}
	return b.String()
}

// cleanTrustedDomains keeps the valid entries of loaded trusted domains,
// normalised and deduplicated in order, up to MaxTrustedDomains. The others
// are set aside.
func cleanTrustedDomains(w *WebSettings, a *aside) {
	if len(w.TrustedDomains) == 0 {
		w.TrustedDomains = nil
		return
	}
	seen := make(map[string]struct{}, len(w.TrustedDomains))
	var keep []string
	for _, raw := range w.TrustedDomains {
		cleaned, err := CleanTrustedDomain(raw)
		if err != nil {
			a.keepItem("trusted domain", err.Error(), jsonString(raw), "web_settings", "trusted_domains")
			continue
		}
		if _, dup := seen[cleaned]; dup {
			continue
		}
		if len(keep) >= MaxTrustedDomains {
			a.keepItem("trusted domain", "more than this version allows", jsonString(cleaned), "web_settings", "trusted_domains")
			continue
		}
		seen[cleaned] = struct{}{}
		keep = append(keep, cleaned)
	}
	w.TrustedDomains = keep
}
