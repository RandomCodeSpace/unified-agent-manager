package atomicfile

import (
	"os"

	"golang.org/x/sys/unix"
)

// Exchange gives each of two paths on one disk the other's name in one step.
func Exchange(a, b string) error { return unix.RenamexNp(a, b, unix.RENAME_SWAP) }

// ExchangeIn is Exchange of two names in the open folder dir.
func ExchangeIn(dir *os.File, a, b string) error {
	return unix.RenameatxNp(int(dir.Fd()), a, int(dir.Fd()), b, unix.RENAME_SWAP) // #nosec G115 -- a file descriptor fits an int.
}
