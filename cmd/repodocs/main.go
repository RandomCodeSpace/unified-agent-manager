package main

import (
	"os"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/repodocs"
)

func main() {
	os.Exit(repodocs.Run(os.Args[1:], os.Stdout, os.Stderr))
}
