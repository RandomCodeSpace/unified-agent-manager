package web

import (
	"context"
	"encoding/gob"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"

	"github.com/evanw/esbuild/pkg/api"
	"golang.org/x/sys/unix"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// esbuild reads files of any author and has no limit of its own for what it
// needs. So it runs in a process of its own, a second run of this program
// (BundleCommand), with limits for its stack, memory and time. That process opens
// no file: it asks for each one here, where bundler decides. When a limit ends
// it, only the page it worked for stays as it was.

// BundleCommand is the command of that process. Only uam starts it.
const BundleCommand = "__bundle"

const (
	// maxBundleMemory and maxBundleStack are what the process may use. For a
	// real script of 9 MB esbuild needs 280 MiB and less than 1 MiB of stack;
	// a level of brackets or operators takes 0.3 to 6 KiB of it.
	maxBundleMemory = 1 << 30
	maxBundleStack  = 64 << 20
	// maxBundleSeconds is the processor time of a process that nobody ends any
	// more, because uam itself was killed.
	maxBundleSeconds = 300
	// maxBundleOutput bounds what the builds for one page, or for one publish,
	// give back in all: a sheet can name one file many times.
	maxBundleOutput = 2 * maxBundleInput
)

// errBundleEnded is why a build has no answer: its process ended.
var errBundleEnded = errors.New("it is nested too deeply, or bundling it needs too much memory")

// buildOrder starts a build, whose files may have Room bytes in all.
type buildOrder struct {
	Entry string
	Flat  bool
	Room  int64
}

// buildStep is what the process says: esbuild asks where Path of Importer is,
// or for the text at Path (Load), or it is done, with Files or Err.
type buildStep struct {
	Path, Importer string
	Kind           api.ResolveKind
	Load           bool

	Done  bool
	Files []api.OutputFile
	Err   string
}

// buildAnswer answers a step that asks: Path is a file of the snapshot, or with
// External a reference that stays; Text is a file's, for Loader.
type buildAnswer struct {
	Path     string
	External bool
	Text     string
	Loader   api.Loader
	Err      string
}

// RunBundler is the process: it does the builds that in asks for, one after the
// other, until in ends.
func RunBundler(in io.Reader, out io.Writer) error {
	debug.SetMaxStack(maxBundleStack)
	// The collector works harder before the limit that ends the process.
	debug.SetMemoryLimit(maxBundleMemory * 3 / 4)
	for what, limit := range map[int]uint64{unix.RLIMIT_DATA: maxBundleMemory, unix.RLIMIT_CPU: maxBundleSeconds} {
		if err := unix.Setrlimit(what, &unix.Rlimit{Cur: limit, Max: limit}); err != nil {
			return fmt.Errorf("limit the bundler: %w", err)
		}
	}
	return serveBuilds(in, out)
}

func serveBuilds(in io.Reader, out io.Writer) error {
	asks := &buildAsks{from: gob.NewDecoder(in), to: gob.NewEncoder(out)}
	for {
		var order buildOrder
		if err := asks.from.Decode(&order); errors.Is(err, io.EOF) {
			return nil
		} else if err != nil {
			return err
		}
		done := buildStep{Done: true}
		files, err := runBuild(order, asks.ask)
		if err != nil {
			done.Err = err.Error()
		} else {
			done.Files = files
		}
		if err := asks.to.Encode(done); err != nil {
			return err
		}
	}
}

// buildAsks asks uam. esbuild does so on several goroutines: one at a time.
type buildAsks struct {
	mu   sync.Mutex
	from *gob.Decoder
	to   *gob.Encoder
}

func (a *buildAsks) ask(step buildStep) (buildAnswer, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	var answer buildAnswer
	if err := a.to.Encode(step); err != nil {
		return answer, err
	}
	if err := a.from.Decode(&answer); err != nil {
		return answer, err
	}
	if answer.Err != "" {
		return answer, errors.New(answer.Err)
	}
	return answer, nil
}

// runBuild runs esbuild for one entry. Its plugin asks for every path, so a
// bundle holds only the files uam gives it. An import with a computed path is
// never bundled, whatever it would match. Only the plugin's own errors are
// passed on.
func runBuild(order buildOrder, ask func(buildStep) (buildAnswer, error)) ([]api.OutputFile, error) {
	res := api.Build(api.BuildOptions{
		EntryPoints: []string{order.Entry},
		Bundle:      true,
		Write:       false,
		Format:      api.FormatIIFE,
		Platform:    api.PlatformBrowser,
		Outfile:     "/" + bundleSuffix + ".js",
		// Without its spaces a flat sheet has no comment naming its files.
		MinifyWhitespace: order.Flat,
		LogLevel:         api.LogLevelSilent,
		LogOverride:      map[string]api.LogLevel{"empty-glob": api.LogLevelError},
		Plugins: []api.Plugin{{Name: "uam-snapshot", Setup: func(pb api.PluginBuild) {
			pb.OnResolve(api.OnResolveOptions{Filter: ".*"}, func(args api.OnResolveArgs) (api.OnResolveResult, error) {
				answer, err := ask(buildStep{Path: args.Path, Importer: args.Importer, Kind: args.Kind})
				if err != nil || answer.External {
					return api.OnResolveResult{Path: answer.Path, External: true}, err
				}
				return api.OnResolveResult{Path: answer.Path, Namespace: bundleNamespace}, nil
			})
			pb.OnLoad(api.OnLoadOptions{Filter: ".*", Namespace: bundleNamespace}, func(args api.OnLoadArgs) (api.OnLoadResult, error) {
				answer, err := ask(buildStep{Path: args.Path, Load: true})
				if err == nil {
					err = computedImport(args.Path, answer.Text, answer.Loader)
				}
				if err != nil {
					return api.OnLoadResult{}, err
				}
				return api.OnLoadResult{Contents: &answer.Text, Loader: answer.Loader, ResolveDir: bundleResolveDir}, nil
			})
			pb.OnLoad(api.OnLoadOptions{Filter: ".*"}, func(api.OnLoadArgs) (api.OnLoadResult, error) {
				return api.OnLoadResult{}, errComputedImport
			})
		}}},
	})
	if len(res.Errors) > 0 {
		return nil, buildError(res.Errors[0])
	}
	size := int64(0)
	for _, f := range res.OutputFiles {
		size += int64(len(f.Contents))
	}
	if size > order.Room {
		return nil, fmt.Errorf("its bundle would pass %d MiB", maxBundleOutput>>20)
	}
	return res.OutputFiles, nil
}

func buildError(e api.Message) error {
	switch {
	case e.ID == "empty-glob":
		return errComputedImport
	case e.PluginName != "uam-snapshot":
		// Only the plugin's own words are passed on: they name snapshot
		// files alone, and a syntax error was already caught by its check.
		return errors.New("esbuild could not bundle it")
	case e.Location != nil:
		return fmt.Errorf("%s: %s", strings.TrimPrefix(e.Location.File, bundleNamespace+":"), e.Text)
	}
	return errors.New(e.Text)
}

// bundleProcess is a process that runs, and what uam tells it and hears.
type bundleProcess struct {
	cmd  *exec.Cmd
	end  context.CancelFunc
	to   *gob.Encoder
	from *gob.Decoder
}

// startBundler starts the process. It ends with ctx, or by stop.
func startBundler(ctx context.Context) (*bundleProcess, error) {
	// On Linux this is the program that runs, also after an update put another
	// one in its place.
	program := "/proc/self/exe"
	if runtime.GOOS != "linux" {
		var err error
		if program, err = os.Executable(); err != nil {
			return nil, err
		}
	}
	ctx, end := context.WithCancel(ctx)
	cmd := exec.CommandContext(ctx, program, BundleCommand) // #nosec G204 -- uam's own program with a fixed argument.
	cmd.Args[0] = "uam"
	// It needs none of the service's environment. Go is not to write where it
	// was when a limit ends it.
	cmd.Env = []string{"GOTRACEBACK=none"}
	in, err := cmd.StdinPipe()
	if err == nil {
		var out io.ReadCloser
		if out, err = cmd.StdoutPipe(); err == nil {
			if err = cmd.Start(); err == nil {
				return &bundleProcess{cmd: cmd, end: end, to: gob.NewEncoder(in), from: gob.NewDecoder(out)}, nil
			}
		}
	}
	end()
	return nil, err
}

func (p *bundleProcess) stop() {
	p.end()
	_ = p.cmd.Wait()
}

// build does one build, and answers what esbuild asks for with answer.
func (p *bundleProcess) build(order buildOrder, answer func(buildStep) buildAnswer) ([]api.OutputFile, error) {
	if err := p.to.Encode(order); err != nil {
		return nil, errBundleEnded
	}
	for {
		var step buildStep
		if err := p.from.Decode(&step); err != nil {
			return nil, errBundleEnded
		}
		switch {
		case step.Err != "":
			return nil, errors.New(step.Err)
		case step.Done:
			return step.Files, nil
		}
		if err := p.to.Encode(answer(step)); err != nil {
			return nil, errBundleEnded
		}
	}
}

// build runs esbuild for one entry, in the process of b, which starts with the
// first build. A build that ends the process leaves the next one a new one.
func (b *bundler) build(build *bundleBuild) ([]api.OutputFile, error) {
	if b.ctx.Err() != nil {
		return nil, errBundleTime
	}
	if b.process == nil && b.broken == nil {
		if b.process, b.broken = startBundler(b.ctx); b.broken != nil {
			log.Warn("the process that bundles pages did not start", "error", b.broken)
		}
	}
	if b.broken != nil {
		return nil, errors.New("UAM could not start the process that bundles it")
	}
	files, err := b.process.build(buildOrder{Entry: build.entry, Flat: build.flat, Room: maxBundleOutput - b.written}, func(step buildStep) buildAnswer {
		do := b.resolve
		if step.Load {
			do = b.load
		}
		answer, err := do(build, step)
		if err != nil {
			return buildAnswer{Err: err.Error()}
		}
		return answer
	})
	if errors.Is(err, errBundleEnded) {
		b.close()
		if b.ctx.Err() != nil {
			err = errBundleTime
		}
	}
	for _, f := range files {
		b.written += int64(len(f.Contents))
	}
	return files, err
}

// close ends the process of b, if it has one.
func (b *bundler) close() {
	if b.process != nil {
		b.process.stop()
		b.process = nil
	}
}
