package web

import (
	"slices"
	"strings"
)

// withTrustedDomains adds domains as scheme-less CSP host sources to each
// named directive in policy, replacing 'none' when present and appending
// otherwise. An empty domains list returns policy unchanged, byte for byte.
func withTrustedDomains(policy string, domains []string, directives ...string) string {
	if len(domains) == 0 || len(directives) == 0 {
		return policy
	}
	parts := strings.Split(policy, ";")
	for i, part := range parts {
		trimmed := strings.TrimSpace(part)
		name, rest, _ := strings.Cut(trimmed, " ")
		if !slices.Contains(directives, name) {
			continue
		}
		tokens := strings.Fields(rest)
		tokens = slices.DeleteFunc(tokens, func(tok string) bool { return tok == "'none'" })
		tokens = append(tokens, domains...)
		updated := name + " " + strings.Join(tokens, " ")
		if i > 0 {
			parts[i] = " " + updated
		} else {
			parts[i] = updated
		}
	}
	return strings.Join(parts, ";")
}

// viewPolicyWithDomains composes the Task file view CSP for mime with domains.
// Media types keep mediaSecurity unchanged; sandboxed files relax only
// connect-src and keep form-action 'none'.
func viewPolicyWithDomains(mime string, domains []string) string {
	policy := viewPolicy(mime)
	if policy != viewSecurity {
		return policy
	}
	return withTrustedDomains(policy, domains, "connect-src")
}

// artifactPolicyWithDomains composes the published page CSP for mime with
// domains. Media types keep mediaSecurity unchanged; published pages relax
// default-src (which frame-src falls back to), script-src, style-src, img-src,
// font-src and connect-src.
func artifactPolicyWithDomains(mime string, domains []string) string {
	policy := artifactPolicy(mime)
	if policy != artifactSecurity {
		return policy
	}
	return withTrustedDomains(policy, domains, "default-src", "script-src", "style-src", "img-src", "font-src", "connect-src")
}

// framePolicyWithDomains composes the Mermaid frame CSP with domains on
// img-src, style-src and font-src. script-src stays hash-only.
func framePolicyWithDomains(policy string, domains []string) string {
	return withTrustedDomains(policy, domains, "img-src", "style-src", "font-src")
}

func (s *Server) viewPolicy(mime string) string {
	return viewPolicyWithDomains(mime, s.m.Settings().TrustedDomains)
}

func (s *Server) artifactPolicy(mime string) string {
	return artifactPolicyWithDomains(mime, s.m.Settings().TrustedDomains)
}

func (s *Server) diagramFramePolicy() string {
	return framePolicyWithDomains(s.frameSecurity, s.m.Settings().TrustedDomains)
}
