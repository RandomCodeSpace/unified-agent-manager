package spectools

import (
	"context"
	"errors"
	"regexp"
	"slices"
	"strings"
)

// storeID is OpenSpec's store id grammar: kebab-case with lowercase
// letters, numbers and single hyphens.
var storeID = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)

// maxStoreID caps a store id UAM makes.
const maxStoreID = 64

// StoreID is the OpenSpec store id of a Project's folder in a specs repo:
// the repo's and the folder's names in kebab-case, such as
// team-specs-ledger-app. "" when nothing of either name is left.
func StoreID(repo, folder string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(repo + "-" + folder) {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			if dash && b.Len() > 0 {
				b.WriteByte('-')
			}
			b.WriteRune(r)
			dash = false
		} else {
			dash = true
		}
	}
	id := b.String()
	if len(id) > maxStoreID {
		id = strings.TrimRight(id[:maxStoreID], "-")
	}
	return id
}

// SpecKitEnv returns a copy of env with SPECIFY_INIT_DIR set to dir, so
// Spec Kit's CLI and scripts use the set-up in dir wherever they start.
func SpecKitEnv(env []string, dir string) []string {
	env = slices.DeleteFunc(slices.Clone(env), func(kv string) bool {
		name, _, _ := strings.Cut(kv, "=")
		return name == "SPECIFY_INIT_DIR"
	})
	return append(env, "SPECIFY_INIT_DIR="+dir)
}

// RunStoreSetup makes dir, a Project's folder in a specs repo, the
// OpenSpec store id and registers it on this machine, as
// `openspec store setup <id> --path <dir> --no-init-git` does: it makes no
// git repository and commits nothing. A store already there is kept. run
// nil runs the process.
func RunStoreSetup(ctx context.Context, dir, id string, run ExecFunc) (SetupResult, error) {
	if !storeID.MatchString(id) {
		return SetupResult{}, errors.New("not a valid OpenSpec store id")
	}
	return runTool(ctx, dir, toolEnv(), []string{"openspec", "store", "setup", id, "--path", dir, "--no-init-git"}, run), nil
}

// WriteStorePointer creates openspec/config.yaml in dir with only
// "store: <id>", OpenSpec's pointer to a store, never replacing a file,
// and returns what it made.
func WriteStorePointer(dir, id string) (OrgWritten, *OrgError) {
	if !storeID.MatchString(id) {
		return OrgWritten{}, &OrgError{Kind: OrgOpenSpecConfig, Stage: StageWrite, Message: "not a valid OpenSpec store id"}
	}
	return writeOrgFiles(dir, []orgData{{kind: OrgOpenSpecConfig, target: "openspec/config.yaml", data: []byte("store: " + id + "\n")}})
}
