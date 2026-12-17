package cli

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/sourcebundle"
)

func TestSourceCommandArguments(t *testing.T) {
	ctx := context.Background()
	if err := Run(ctx, []string{"source"}); err == nil || !strings.Contains(err.Error(), "usage: uam source") {
		t.Fatalf("no directory: err = %v", err)
	}
	if err := Run(ctx, []string{"source", "a", "b"}); err == nil || !strings.Contains(err.Error(), "usage: uam source") {
		t.Fatalf("two directories: err = %v", err)
	}
	if err := Run(ctx, []string{"source", "-h"}); err != nil {
		t.Fatalf("help: err = %v", err)
	}
	if err := Run(ctx, []string{"source", "--nope", "dir"}); err == nil {
		t.Fatal("accepted an unknown flag")
	}
}

// A test binary embeds the archive only when make built one first, so the
// command either writes the copy or explains that the build has none.
func TestSourceCommandWritesOrExplains(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "copy")
	err := Run(context.Background(), []string{"source", "--module", "example.com/fork/uam", dir})
	if errors.Is(err, sourcebundle.ErrUnavailable) {
		return
	}
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(dir, "go.mod"))
	if err != nil || !strings.HasPrefix(string(got), "module example.com/fork/uam\n") {
		t.Fatalf("go.mod = %q, %v", got, err)
	}
}
