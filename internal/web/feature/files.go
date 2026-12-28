package feature

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// WritePrivateJSON replaces path with v's JSON, owner-only, creating its
// directories under root.
func WritePrivateJSON(root, path string, v any) error {
	return WriteRecord(nil, root, path, v)
}

// WriteRecord is WritePrivateJSON with v's JSON in records, or on disk when
// records is nil.
func WriteRecord(records *store.Records, root, path string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	rel, err := filepath.Rel(root, filepath.Dir(path))
	if err != nil {
		return err
	}
	dir := root
	for _, part := range append([]string{"."}, strings.Split(rel, string(filepath.Separator))...) {
		dir = filepath.Join(dir, part)
		if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
		if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
			return fmt.Errorf("%s is not a directory", dir)
		}
	}
	return records.Write(path, ".chart-*", data)
}

// WorktreesFolder is the folder inside a repository that holds the worktrees uam
// makes of it. It is not part of the folder it is in (InDir): a Thread there does
// not work in its worktrees.
const WorktreesFolder = ".worktrees"

// InDir reports whether dir is top or inside it, top's worktrees folder
// left out.
func InDir(top, dir string) bool {
	rel, err := filepath.Rel(top, dir)
	return err == nil && filepath.IsLocal(rel) && !InWorktreesFolder(rel)
}

// InWorktreesFolder reports whether rel, a path relative to a folder, is in
// that folder's worktrees folder: the worktrees uam makes inside a
// repository are other Threads' folders, not part of the repository's own.
func InWorktreesFolder(rel string) bool {
	first, _, _ := strings.Cut(rel, string(filepath.Separator))
	return first == WorktreesFolder
}
