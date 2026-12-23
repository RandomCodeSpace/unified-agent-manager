package cli

import (
	"bytes"
	"compress/flate"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
)

const (
	statsCodeMark = "UAM1:"
	base45Digits  = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:"
	// maxStatsLines is far above what the stats of a machine take (20 KB).
	maxStatsLines = 4 << 20
)

// runStats answers uam stats read: the text of the QR codes that Settings →
// Session stats shows, in any order, back as the lines of its Copy button.
// The page writes the codes in web/packages/ui/src/lib/statsCodes.ts.
func runStats(args []string, in io.Reader, out io.Writer) error {
	if len(args) != 1 || args[0] != "read" {
		return errors.New("usage: uam stats read, with the text of the QR codes on standard input")
	}
	text, err := io.ReadAll(io.LimitReader(in, maxStatsLines))
	if err != nil {
		return err
	}
	packed, err := joinStatsCodes(string(text))
	if err != nil {
		return err
	}
	lines, err := io.ReadAll(io.LimitReader(flate.NewReader(bytes.NewReader(packed)), maxStatsLines))
	if err != nil {
		return fmt.Errorf("the codes do not belong together, or a part of one is lost: %w", err)
	}
	_, err = out.Write(lines)
	return err
}

// joinStatsCodes puts the parts in order and gives back their bytes. Each code
// reads UAM1:<n>/<of>:<part>: and a scanner sets what it likes after it.
func joinStatsCodes(text string) ([]byte, error) {
	var parts []string
	for _, code := range strings.Split(text, statsCodeMark)[1:] {
		place, part, _ := strings.Cut(strings.TrimSpace(code), ":")
		n, of, _ := strings.Cut(place, "/")
		at, errAt := strconv.Atoi(n)
		count, errCount := strconv.Atoi(of)
		part, whole := strings.CutSuffix(part, ":")
		if errAt != nil || errCount != nil || at < 1 || at > count || count > 99 || !whole || parts != nil && len(parts) != count {
			return nil, fmt.Errorf("this is no whole code of the session stats: %.20q", statsCodeMark+code)
		}
		if parts == nil {
			parts = make([]string, count)
		}
		parts[at-1] = part
	}
	if parts == nil {
		return nil, fmt.Errorf("no code of the session stats: each one starts with %q", statsCodeMark)
	}
	for i, part := range parts {
		if part == "" {
			return nil, fmt.Errorf("code %d of %d is missing", i+1, len(parts))
		}
	}
	return unbase45(strings.Join(parts, ""))
}

// unbase45 reads Base45 (RFC 9285): three digits are two bytes, the lowest
// digit first, and two digits at the end are one.
func unbase45(text string) ([]byte, error) {
	out := make([]byte, 0, len(text)*2/3)
	for len(text) > 0 {
		size := min(3, len(text))
		n, most := 0, 1<<16
		if size < 3 {
			most = 1 << 8
		}
		for i := size - 1; i >= 0; i-- {
			digit := strings.IndexByte(base45Digits, text[i])
			if digit < 0 {
				return nil, fmt.Errorf("%q is in no code of the session stats", text[i])
			}
			n = n*45 + digit
		}
		if size == 1 || n >= most {
			return nil, errors.New("a part of a code is lost or changed")
		}
		if size == 3 {
			out = append(out, byte(n>>8)) // #nosec G115 -- n is below 1<<16
		}
		out = append(out, byte(n)) // #nosec G115 -- the low byte is what is wanted
		text = text[size:]
	}
	return out, nil
}
