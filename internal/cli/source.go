package cli

import (
	"flag"
	"fmt"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/sourcebundle"
)

func runSource(args []string) error {
	fs := flag.NewFlagSet("source", flag.ContinueOnError)
	modulePath := fs.String("module", "", "module path for the copy, such as gitlab.com/group/uam (default: unchanged)")
	if err := fs.Parse(args); err != nil {
		return ignoreHelp(err)
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("usage: uam source [--module <path>] <dir>")
	}
	dir := fs.Arg(0)
	res, err := sourcebundle.Write(dir, *modulePath)
	if err != nil {
		return err
	}
	fmt.Printf("Wrote %d files to %s, module %s\n", res.Files, dir, res.To)
	return nil
}
