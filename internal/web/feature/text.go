package feature

import (
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"
)

// Truncated marks where Clamp cut a text.
const Truncated = "\n[truncated by uam]"

// Clamp cuts s to at most limit bytes on a rune boundary and marks the cut.
func Clamp(s string, limit int) string {
	if len(s) <= limit {
		return s
	}
	cut := limit
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + Truncated
}

// Plural is one for a count of 1, and many for each other count.
func Plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

// lineBreaks are the line separators a reader may break a line at.
var lineBreaks = strings.NewReplacer("\r\n", "\n", "\r", "\n", "\u2028", "\n", "\u2029", "\n", "\u0085", "\n")

// QuoteLines starts every line of an agent's or a repository's text with "> ",
// so no line of it can pass for uam's own lead line.
func QuoteLines(text string) string {
	return "> " + strings.ReplaceAll(lineBreaks.Replace(text), "\n", "\n> ")
}

// thinkRE is what a model wrote to itself before its answer.
var thinkRE = regexp.MustCompile(`(?is)<think>.*?</think>`)

// WithoutThinking is reply without what the model wrote to itself.
func WithoutThinking(reply string) string { return thinkRE.ReplaceAllString(reply, "") }

// DecodeAnswer decodes the one JSON object that a model answered with into v. It
// accepts a prose preamble or a fenced object, but never a second answer; the
// decoder handles balanced objects and escaped string braces. With quoted the
// object can hold source text, and that can itself contain a refusal: then only
// the model's preamble speaks for the model.
func DecodeAnswer(reply string, v any, maxBytes int, quoted bool) error {
	if len(reply) > maxBytes {
		return errors.New("answer is too long")
	}
	reply = strings.TrimSpace(WithoutThinking(reply))
	start := strings.IndexByte(reply, '{')
	if start < 0 {
		return errors.New("answer must contain one JSON object")
	}
	prose := reply
	if quoted {
		prose = reply[:start]
	}
	lower := strings.ToLower(prose)
	if strings.Contains(lower, "i cannot") || strings.Contains(lower, "as an ai") {
		return errors.New("refusal is not an answer")
	}
	dec := json.NewDecoder(strings.NewReader(reply[start:]))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	tail := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(reply[start+int(dec.InputOffset()):]), "```"))
	if tail != "" {
		return errors.New("answer must contain only one object")
	}
	return nil
}
