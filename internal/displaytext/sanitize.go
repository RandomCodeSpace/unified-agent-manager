// Package displaytext prepares untrusted metadata for display in a terminal.
package displaytext

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

type parseState uint8

const (
	ground parseState = iota
	escape
	csi
	controlString
	controlStringEscape
)

// Sanitize returns valid UTF-8 terminal display text. It removes ANSI CSI,
// OSC, DCS, SOS, PM, and APC control sequences; drops unsafe control runes
// and Unicode direction controls; and turns horizontal tabs and line breaks
// into spaces.
func Sanitize(s string) string {
	return sanitize(s, false)
}

// SanitizeText is Sanitize for multi-line text such as a command's output:
// it keeps tabs and line breaks, with CRLF and a lone CR as LF.
func SanitizeText(s string) string {
	return sanitize(strings.ReplaceAll(s, "\r\n", "\n"), true)
}

func sanitize(s string, lines bool) string {
	var b strings.Builder
	b.Grow(len(s))
	state := ground
	for i := 0; i < len(s); {
		// Accept the legacy single-byte C1 representation as well as valid
		// UTF-8 C1 runes. DecodeRuneInString otherwise treats it as invalid.
		if s[i] >= 0x80 && s[i] <= 0x9f {
			state = step(state, rune(s[i]), &b, lines)
			i++
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		if r == utf8.RuneError && size == 1 {
			i++ // discard invalid bytes; output is always valid UTF-8
			continue
		}
		state = step(state, r, &b, lines)
		i += size
	}
	return b.String()
}

func step(state parseState, r rune, b *strings.Builder, lines bool) parseState {
	switch state {
	case escape:
		return stepEscape(r, b, lines)
	case csi:
		if r == 0x1b {
			return escape
		}
		if r == 0x9c || r >= 0x40 && r <= 0x7e {
			return ground
		}
		return csi
	case controlString:
		return stepControlString(r)
	case controlStringEscape:
		if r == '\\' || r == 0x9c || r == 0x07 {
			return ground
		}
		if r == 0x1b {
			return controlStringEscape
		}
		return controlString
	default:
		return appendGround(r, b, lines)
	}
}

func stepEscape(r rune, b *strings.Builder, lines bool) parseState {
	switch r {
	case '[':
		return csi
	case ']', 'P', 'X', '^', '_':
		return controlString
	case 0x1b:
		return escape
	default:
		return appendGround(r, b, lines)
	}
}

func stepControlString(r rune) parseState {
	switch r {
	case 0x07, 0x9c:
		return ground
	case 0x1b:
		return controlStringEscape
	default:
		return controlString
	}
}

func appendGround(r rune, b *strings.Builder, lines bool) parseState {
	switch r {
	case 0x1b:
		return escape
	case 0x9b:
		return csi
	case 0x90, 0x98, 0x9d, 0x9e, 0x9f:
		return controlString
	case '\t', '\n', '\r':
		switch {
		case !lines:
			b.WriteByte(' ')
		case r == '\t':
			b.WriteByte('\t')
		default:
			b.WriteByte('\n')
		}
		return ground
	}
	// Direction embeddings, overrides and isolates (U+202A to U+202E, U+2066
	// to U+2069) can make text read in another order than it is stored.
	if r < 0x20 || r == 0x7f || r >= 0x80 && r <= 0x9f || r >= 0x202a && r <= 0x202e || r >= 0x2066 && r <= 0x2069 {
		return ground
	}
	b.WriteRune(r)
	return ground
}

// TrimBlock drops s's leading blank lines and trailing white space. The
// first line keeps its indentation, which Markdown reads (an indented code
// block). It is "" when s is blank.
func TrimBlock(s string) string {
	s = strings.TrimRightFunc(s, unicode.IsSpace)
	for {
		line, rest, more := strings.Cut(s, "\n")
		if !more || strings.TrimSpace(line) != "" {
			return s
		}
		s = rest
	}
}

// Clip is s cut to at most n runes, with an ellipsis when some were cut.
func Clip(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n]) + "…"
}
