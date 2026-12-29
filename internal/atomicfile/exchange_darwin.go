package atomicfile

import "golang.org/x/sys/unix"

// Exchange gives each of two paths on one disk the other's name in one step.
func Exchange(a, b string) error { return unix.RenamexNp(a, b, unix.RENAME_SWAP) }
