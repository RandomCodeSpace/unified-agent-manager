package copilot

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// workdirTimeout bounds the read and the move of a resumed session's
// working directory.
const workdirTimeout = 10 * time.Second

type workdirSession interface {
	workspaceIdentitySession
	SetWorkingDirectory(ctx context.Context, dir string) error
}

func (a sdkSessionAdapter) SetWorkingDirectory(ctx context.Context, dir string) error {
	_, err := a.s.RPC.Metadata.SetWorkingDirectory(ctx, &rpc.MetadataSetWorkingDirectoryRequest{WorkingDirectory: dir})
	return err
}

// moveWorkdir points a resumed session at workdir when the session records
// another working directory, as after a backup restored on another machine
// moved the Thread's folder. ResumeSession's WorkingDirectory alone leaves
// the recorded one in place (the 2026-12-18 probe); the CLI refuses a folder
// that does not exist, so a missing one is left alone. A failure is logged:
// the session still runs, as before the move.
func moveWorkdir(ctx context.Context, sess sdkSession, workdir string) {
	s, ok := sess.(workdirSession)
	if !ok {
		return
	}
	// Only a clean absolute folder: no element may climb out with "..".
	workdir = filepath.Clean(workdir)
	if !filepath.IsAbs(workdir) || strings.Contains(workdir, "..") {
		return
	}
	if fi, err := os.Stat(workdir); err != nil || !fi.IsDir() {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), workdirTimeout)
	defer cancel()
	ws, err := s.WorkspaceIdentity(ctx)
	if err != nil || ws == nil || ws.Workspace == nil || ws.Workspace.Cwd == nil {
		return
	}
	if filepath.Clean(*ws.Workspace.Cwd) == filepath.Clean(workdir) {
		return
	}
	if err := s.SetWorkingDirectory(ctx, workdir); err != nil {
		log.Warn("move copilot session working directory failed", "conversation", sess.ID(), "error", err)
		return
	}
	log.Info("moved copilot session working directory", "conversation", sess.ID())
}
