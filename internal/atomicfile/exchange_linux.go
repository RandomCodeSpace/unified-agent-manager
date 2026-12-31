package atomicfile

import (
	"os"

	"golang.org/x/sys/unix"
)

// Exchange gives each of two paths on one disk the other's name in one step.
func Exchange(a, b string) error {
	return unix.Renameat2(unix.AT_FDCWD, a, unix.AT_FDCWD, b, unix.RENAME_EXCHANGE)
}

// ExchangeIn is Exchange of two names in the open folder dir.
func ExchangeIn(dir *os.File, a, b string) error {
	return unix.Renameat2(int(dir.Fd()), a, int(dir.Fd()), b, unix.RENAME_EXCHANGE) // #nosec G115 -- a file descriptor fits an int.
}
