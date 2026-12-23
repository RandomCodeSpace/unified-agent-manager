package agentapi

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"syscall"
)

var (
	savedOutputName   = regexp.MustCompile(`^\d+-copilot-tool-output-[\w-]+\.txt$`)
	savedOutputFolder = regexp.MustCompile(`^copilot-[0-9a-f-]{36}$`)

	errNotSavedOutput = errors.New("not an output the provider saved")
)

// ReadSavedOutput reads at most limit bytes of the file a provider saved a
// tool's whole output to; whole is false when the file is longer. path must
// be the one the provider named with that call (ToolCall.SavedOutput), which
// ties the file to its session: every session of one Copilot CLI saves in
// the same folder. That is the CLI's own folder in the temp folder or, where
// only the owner may write, the temp folder itself (CLI 1.0.129). Anything
// but this user's regular file there, a link too, is refused.
func ReadSavedOutput(path string, limit int64) (text string, whole bool, err error) {
	if !filepath.IsAbs(path) || !savedOutputName.MatchString(filepath.Base(path)) {
		return "", false, errNotSavedOutput
	}
	tmp, err := filepath.EvalSymlinks(os.TempDir())
	if err != nil {
		return "", false, err
	}
	dir, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		return "", false, err
	}
	if dir != tmp && (filepath.Dir(dir) != tmp || !savedOutputFolder.MatchString(filepath.Base(dir))) {
		return "", false, errNotSavedOutput
	}
	f, err := os.OpenFile(filepath.Join(dir, filepath.Base(path)), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0) // #nosec G304 -- checked above and below: the provider's own saved output.
	if err != nil {
		return "", false, err
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return "", false, err
	}
	if st, ok := info.Sys().(*syscall.Stat_t); !info.Mode().IsRegular() || !ok || int(st.Uid) != os.Getuid() {
		return "", false, errNotSavedOutput
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return "", false, err
	}
	return string(data[:min(int64(len(data)), limit)]), int64(len(data)) <= limit, nil
}
