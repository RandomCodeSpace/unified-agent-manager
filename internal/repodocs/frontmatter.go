package repodocs

import (
	"fmt"
	"strings"
)

// ParseFrontmatter extracts structured metadata from a leading YAML frontmatter
// block delimited by "---". Unknown top-level keys (including nested token maps
// such as DESIGN.md's colors/typography/shadows) are skipped safely.
//
// It returns the parsed Frontmatter, whether a frontmatter block was present,
// the body text after the closing "---", the 1-based line number where the body
// begins, and any syntax error.
func ParseFrontmatter(raw string) (Frontmatter, bool, string, int, error) {
	normalized := strings.ReplaceAll(raw, "\r\n", "\n")
	lines := strings.Split(normalized, "\n")
	if len(lines) == 0 || strings.TrimSpace(lines[0]) != "---" {
		return Frontmatter{}, false, normalized, 1, nil
	}

	endIdx := -1
	for i := 1; i < len(lines); i++ {
		if strings.TrimSpace(lines[i]) == "---" {
			endIdx = i
			break
		}
	}
	if endIdx == -1 {
		return Frontmatter{}, false, "", 0, fmt.Errorf("unterminated YAML frontmatter (missing closing ---)")
	}

	var fm Frontmatter
	var activeList string

	for i := 1; i < endIdx; i++ {
		line := lines[i]
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}

		// Indented line: either an item of a known block list or part of an
		// ignored nested YAML map (e.g. DESIGN.md tokens).
		if strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t") {
			if activeList != "" && strings.HasPrefix(trimmed, "- ") {
				item := unquoteYAML(strings.TrimSpace(strings.TrimPrefix(trimmed, "- ")))
				if item != "" {
					appendListField(&fm, activeList, item)
				}
			}
			continue
		}

		activeList = ""
		colon := strings.IndexByte(line, ':')
		if colon <= 0 {
			continue
		}
		key := strings.TrimSpace(line[:colon])
		val := strings.TrimSpace(line[colon+1:])

		switch key {
		case "id":
			fm.ID = unquoteYAML(val)
		case "kind":
			fm.Kind = Kind(unquoteYAML(val))
		case "title":
			fm.Title = unquoteYAML(val)
		case "summary":
			fm.Summary = unquoteYAML(val)
		case "status":
			fm.Status = Status(unquoteYAML(val))
		case "topics", "covers", "split_into":
			if val == "" {
				activeList = key
			} else if strings.HasPrefix(val, "[") && strings.HasSuffix(val, "]") {
				for _, item := range parseFlowList(val) {
					appendListField(&fm, key, item)
				}
			} else {
				appendListField(&fm, key, unquoteYAML(val))
			}
		}
	}

	bodyLines := lines[endIdx+1:]
	bodyStart := endIdx + 2 // 1-based line number of first line after "---"
	return fm, true, strings.Join(bodyLines, "\n"), bodyStart, nil
}

// FormatFrontmatter renders a Frontmatter block in canonical YAML order.
func FormatFrontmatter(fm Frontmatter) string {
	var b strings.Builder
	b.WriteString("---\n")
	fmt.Fprintf(&b, "id: %s\n", fm.ID)
	fmt.Fprintf(&b, "kind: %s\n", fm.Kind)
	if fm.Title != "" {
		fmt.Fprintf(&b, "title: %s\n", quoteIfNeeded(fm.Title))
	}
	fmt.Fprintf(&b, "summary: %s\n", quoteIfNeeded(fm.Summary))
	fmt.Fprintf(&b, "status: %s\n", fm.Status)
	if len(fm.Topics) > 0 {
		fmt.Fprintf(&b, "topics: [%s]\n", strings.Join(fm.Topics, ", "))
	} else {
		b.WriteString("topics: []\n")
	}
	if len(fm.Covers) > 0 {
		b.WriteString("covers:\n")
		for _, c := range fm.Covers {
			fmt.Fprintf(&b, "  - %s\n", quoteIfNeeded(c))
		}
	}
	if len(fm.SplitInto) > 0 {
		b.WriteString("split_into:\n")
		for _, s := range fm.SplitInto {
			fmt.Fprintf(&b, "  - %s\n", s)
		}
	}
	b.WriteString("---\n")
	return b.String()
}

func appendListField(fm *Frontmatter, key, val string) {
	switch key {
	case "topics":
		fm.Topics = append(fm.Topics, val)
	case "covers":
		fm.Covers = append(fm.Covers, val)
	case "split_into":
		fm.SplitInto = append(fm.SplitInto, val)
	}
}

func parseFlowList(s string) []string {
	inner := strings.TrimSpace(s[1 : len(s)-1])
	if inner == "" {
		return nil
	}
	var out []string
	var cur strings.Builder
	var quote byte
	for i := 0; i < len(inner); i++ {
		ch := inner[i]
		if quote != 0 {
			if ch == quote {
				quote = 0
			} else {
				cur.WriteByte(ch)
			}
			continue
		}
		if ch == '"' || ch == '\'' {
			quote = ch
			continue
		}
		if ch == ',' {
			if item := strings.TrimSpace(cur.String()); item != "" {
				out = append(out, item)
			}
			cur.Reset()
			continue
		}
		cur.WriteByte(ch)
	}
	if item := strings.TrimSpace(cur.String()); item != "" {
		out = append(out, item)
	}
	return out
}

func unquoteYAML(s string) string {
	s = strings.TrimSpace(s)
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		inner := s[1 : len(s)-1]
		inner = strings.ReplaceAll(inner, `\"`, `"`)
		inner = strings.ReplaceAll(inner, `\\`, `\`)
		return inner
	}
	if len(s) >= 2 && s[0] == '\'' && s[len(s)-1] == '\'' {
		return strings.ReplaceAll(s[1:len(s)-1], "''", "'")
	}
	// Strip trailing inline comment separated by whitespace.
	if idx := strings.Index(s, " #"); idx >= 0 {
		s = strings.TrimSpace(s[:idx])
	}
	return s
}

func quoteIfNeeded(s string) string {
	if s == "" {
		return `""`
	}
	needsQuote := strings.ContainsAny(s, ":#[]{}\"'`*&!|>%@") ||
		strings.HasPrefix(s, "-") ||
		strings.HasPrefix(s, " ") ||
		strings.HasSuffix(s, " ")
	if !needsQuote {
		return s
	}
	escaped := strings.ReplaceAll(s, `\`, `\\`)
	escaped = strings.ReplaceAll(escaped, `"`, `\"`)
	return `"` + escaped + `"`
}
