package web

import (
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// hunkHeaderRE reads a hunk header's line numbers and counts ("@@ -3,7 +3,8 @@").
var hunkHeaderRE = regexp.MustCompile(`^@@ -\d+(,\d+)? \+(\d+)(,\d+)? @@`)

// hunkLine is one line of a hunk with its line end: kind is ' ', '-' or '+'.
type hunkLine struct {
	kind byte
	text string
}

var errHunk = newError(http.StatusBadRequest, "hunk must be one hunk of the file's diff")

// parseHunk reads the lines of one hunk and the line of the file as it is now
// where it starts, counted from 0.
func parseHunk(hunk string) (lines []hunkLine, at int, err error) {
	rows := strings.SplitAfter(strings.TrimSuffix(hunk, "\n")+"\n", "\n")
	rows = rows[:len(rows)-1] // the text after the last line end
	header := hunkHeaderRE.FindStringSubmatch(rows[0])
	if header == nil {
		return nil, 0, newError(http.StatusBadRequest, "hunk must start at its @@ line")
	}
	oldLeft, newLeft := hunkCount(header[1]), hunkCount(header[3])
	if at, _ = strconv.Atoi(header[2]); newLeft > 0 {
		at--
	}
	for _, row := range rows[1:] {
		switch row[0] {
		case '\\': // "\ No newline at end of file" is about the line before
			if len(lines) == 0 {
				return nil, 0, errHunk
			}
			last := &lines[len(lines)-1]
			last.text = strings.TrimSuffix(last.text, "\n")
			continue
		case ' ':
			oldLeft--
			newLeft--
		case '-':
			oldLeft--
		case '+':
			newLeft--
		default:
			return nil, 0, errHunk
		}
		// Exactly the counts of the header: what follows them is of another file.
		if oldLeft < 0 || newLeft < 0 {
			return nil, 0, errHunk
		}
		lines = append(lines, hunkLine{row[0], row[1:]})
	}
	if oldLeft != 0 || newLeft != 0 || at < 0 {
		return nil, 0, errHunk
	}
	return lines, at, nil
}

// hunkCount is a header's line count: ",7" is 7, an omitted count is 1.
func hunkCount(s string) int {
	if s == "" {
		return 1
	}
	n, _ := strconv.Atoi(s[1:])
	return n
}

// revertHunk takes one hunk of the diff of data back and changes no byte of
// another line. The hunk is at its line, or at the one other place that fits. A
// diff leaves out the CR of a line that Git stores without it, so the lines that
// come back have the line end of those they replace.
func revertHunk(data []byte, hunk string) ([]byte, error) {
	lines, at, err := parseHunk(hunk)
	if err != nil {
		return nil, err
	}
	rows := strings.SplitAfter(string(data), "\n")
	if rows[len(rows)-1] == "" {
		rows = rows[:len(rows)-1]
	}
	var now []string
	for _, l := range lines {
		if l.kind != '-' {
			now = append(now, l.text)
		}
	}
	if at, err = hunkPlace(rows, now, at); err != nil {
		return nil, err
	}
	out := slices.Clone(rows[:at])
	next, cr := at, false
	for i, l := range lines {
		if l.kind != '-' {
			cr = hiddenCR(rows[next], l.text)
			if next++; l.kind == ' ' {
				out = append(out, rows[next-1])
			}
			continue
		}
		// The line that took its place, else the one before or after it.
		if j := i + slices.IndexFunc(lines[i:], func(l hunkLine) bool { return l.kind != '-' }); j >= i && (lines[j].kind == '+' || next == at) {
			cr = hiddenCR(rows[next], lines[j].text)
		}
		if text, ok := strings.CutSuffix(l.text, "\n"); ok && cr {
			l.text = text + "\r\n"
		}
		out = append(out, l.text)
	}
	return []byte(strings.Join(append(out, rows[next:]...), "")), nil
}

// hunkPlace is where the lines now are in rows: at, or their only other place.
func hunkPlace(rows, now []string, at int) (int, error) {
	fits := func(at int) bool {
		if len(now) == 0 {
			return len(rows) == 0 // the file became empty
		}
		return at+len(now) <= len(rows) && slices.EqualFunc(rows[at:at+len(now)], now, func(row, text string) bool {
			return row == text || hiddenCR(row, text)
		})
	}
	if fits(at) {
		return at, nil
	}
	found := -1
	for i := range rows {
		if fits(i) {
			if found >= 0 {
				found = -1
				break
			}
			found = i
		}
	}
	if found < 0 {
		return 0, newError(http.StatusConflict, "the file changed since this diff was read, or Git stores it in another form; refresh and try again, or revert the whole file")
	}
	return found, nil
}

// hiddenCR reports whether row is the line text of a diff with a CR that the
// diff leaves out.
func hiddenCR(row, text string) bool {
	return len(row) == len(text)+1 && strings.HasSuffix(row, "\r\n") && row[:len(row)-2] == strings.TrimSuffix(text, "\n")
}
