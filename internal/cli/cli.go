package cli

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/version"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web"
)

// Main is the process entrypoint shared by the root command and cmd/uam.
func Main() {
	flag.Usage = func() { Usage(os.Stderr) }
	showVersion := flag.Bool("version", false, "print version and exit")
	flag.BoolVar(showVersion, "v", false, "print version and exit")
	// Defined, so a help request is not a flag error and prints like uam help.
	showHelp := flag.Bool("help", false, "print help and exit")
	flag.BoolVar(showHelp, "h", false, "print help and exit")
	flag.Parse()
	args := flag.Args()
	if *showVersion {
		args = []string{"version"}
	}
	if *showHelp {
		args = []string{"help"}
	}

	// Help and version are deliberately independent from both the cache logger
	// and the persistent store. They must remain usable when either location is
	// unavailable (for example during installation diagnostics).
	if handled, err := runBeforeLogger(args); handled {
		if err != nil && !errors.Is(err, context.Canceled) {
			fmt.Fprintf(os.Stderr, "uam: %v\n", err)
			os.Exit(1)
		}
		return
	}

	closer, err := log.Init()
	logged := err == nil
	if err != nil {
		log.UseStderr(os.Stderr)
		fmt.Fprintf(os.Stderr, "uam: failed to initialize logger: %v\n", err)
	} else {
		defer func() { _ = closer.Close() }()
	}

	ctx := context.Background()
	if err := Run(ctx, args); err != nil && !errors.Is(err, context.Canceled) {
		var exitCoder interface{ ExitCode() int }
		if errors.As(err, &exitCoder) {
			os.Exit(exitCoder.ExitCode())
		}
		// Without the log file the logger writes to standard error, where the
		// next line says the same.
		if logged {
			log.Error("run exited with error", "error", err)
		}
		fmt.Fprintf(os.Stderr, "uam: %v\n", err)
		os.Exit(1)
	}
}

// Usage prints the supported web service commands to w: standard output
// when the user asks for help, standard error otherwise.
func Usage(w io.Writer) {
	_, _ = fmt.Fprintln(w, `uam — Copilot web workspace

usage:
  uam                              show this help
  uam web [--listen 127.0.0.1:8260] [--public-origin <url>]... [--log-headers]
                                   start the authenticated web service
  uam web status [--json]           show service status
  uam web stop                      stop the web service
  uam web service remove            remove the boot service uam web installs
  uam web token set                 set the access token from stdin
  uam thread --help                start and follow Threads from a script
  uam stats read                   print the session stats from the text of
                                   their QR codes on stdin
  uam source [--module <path>] <dir>
                                   write the source this build came from into
                                   dir, moved to the given Go module path
  uam help
  uam version`)
}

// Run executes web service commands without opening the terminal session store.
func Run(ctx context.Context, args []string) error {
	if handled, err := runBeforeLogger(args); handled {
		return err
	}
	switch args[0] {
	case "web":
		return runWeb(ctx, args[1:])
	case "thread":
		return runThread(ctx, args[1:])
	case "__web":
		return runWebDaemon(args[1:])
	case "stats":
		return runStats(args[1:], os.Stdin, os.Stdout)
	case "source":
		return runSource(args[1:])
	case "new", "dispatch", "attach", "last", "ls", "list", "stop", "restart", "rm", "kill-all", "profile", "doctor", "notify-closed", "__host", "__attach", "__opencode":
		return fmt.Errorf("%s: terminal support has been removed; use uam web", args[0])
	default:
		return fmt.Errorf("unknown command %q; run uam help", args[0])
	}
}

// Help and version must work without a writable cache or config directory.
func runBeforeLogger(args []string) (bool, error) {
	if len(args) == 0 {
		Usage(os.Stderr)
		return true, nil
	}
	switch args[0] {
	case "-h", "--help", "help":
		Usage(os.Stdout)
		return true, nil
	case "version", "--version", "-v":
		fmt.Println(version.String())
		return true, nil
	case web.BundleCommand:
		// The service runs it beside itself, for a page: it writes no log.
		return true, web.RunBundler(os.Stdin, os.Stdout)
	default:
		return false, nil
	}
}

func ignoreHelp(err error) error {
	if errors.Is(err, flag.ErrHelp) {
		return nil
	}
	return err
}
