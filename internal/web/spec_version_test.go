package web

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
)

// A Thread's spec state names each tool's version and the range UAM reads;
// a Spec Kit major UAM does not read reports unsupported_version and
// offers no step to run, while the feature's files still list.
func TestThreadSpecUnsupportedVersion(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	dir := specFolder(t, "speckit-clarify")
	sum, _ := specThread(t, ts, dir)
	path := "/api/sessions/" + sum.ID + "/spec"

	st, body := specGet(t, ts, path)
	sk := st.Tools[0]
	if sk.Tool != spectools.SpecKit || sk.Version != "1.5.1" || sk.Supported != "1.x" || sk.Problem != "" || st.Feature.Next == nil {
		t.Fatalf("Spec Kit 1.5.1 = %+v, next %+v", sk, st.Feature.Next)
	}
	if !strings.Contains(body, `"version":"1.5.1","supported":"1.x"`) || !strings.Contains(body, `"version":"","supported":"2.x"`) {
		t.Fatalf("body = %s", body)
	}

	noErr(t, os.WriteFile(filepath.Join(dir, ".specify", "integrations", "copilot.manifest.json"), []byte(`{"version":"2.0.0"}`), 0o600))
	st, body = specGet(t, ts, path)
	sk = st.Tools[0]
	if sk.Version != "2.0.0" || sk.Problem != spectools.ProblemUnsupportedVersion || st.Tool != spectools.SpecKit {
		t.Fatalf("Spec Kit 2.0.0 = %+v", sk)
	}
	if f := st.Feature; f == nil || f.Next != nil || len(f.Steps) == 0 || strings.Contains(body, `"next"`) {
		t.Fatalf("feature = %+v", st.Feature)
	}
}
