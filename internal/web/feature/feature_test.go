package feature

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDecodeToolArgs(t *testing.T) {
	t.Parallel()
	for raw, want := range map[string]string{
		``:                    "",
		` `:                   "",
		`{"name":"a"}`:        "",
		`{"name":"a","x":1}`:  `invalid arguments: unknown field "x"`,
		`{"name":"a"} {}`:     "invalid arguments: one JSON object is expected",
		`{"name":`:            "invalid arguments: unexpected EOF",
		`{"name":"a"}` + "\n": "",
	} {
		var args struct {
			Name string `json:"name"`
		}
		err := DecodeToolArgs(json.RawMessage(raw), &args)
		if got := ""; err != nil {
			got = err.Error()
			if status, _ := ErrorStatus(err); got != want || status != http.StatusBadRequest {
				t.Errorf("%q = %d %q, want %q", raw, status, got, want)
			}
		} else if want != "" {
			t.Errorf("%q was accepted, want %q", raw, want)
		}
	}
}

func TestDecodeBody(t *testing.T) {
	t.Parallel()
	for body, want := range map[string]int{`{"a":1}`: 0, `{"a":1} 2`: http.StatusBadRequest, `{`: http.StatusBadRequest, `{"a":"` + strings.Repeat("x", 64) + `"}`: http.StatusRequestEntityTooLarge} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		r.Body = http.MaxBytesReader(w, r.Body, 32)
		var v map[string]any
		if ok := DecodeBody(w, r, &v); ok != (want == 0) || !ok && w.Code != want {
			t.Errorf("%q = %v %d %s, want %d", body, ok, w.Code, w.Body, want)
		}
	}
}

// The file is the owner's alone, and a folder on the way that is a link or a
// file is refused.
func TestWritePrivateJSON(t *testing.T) {
	t.Parallel()
	root := filepath.Join(t.TempDir(), "uploads")
	path := filepath.Join(root, "thread", "charts", "a.json")
	if err := WritePrivateJSON(root, path, map[string]int{"n": 1}); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != `{"n":1}` {
		t.Fatalf("file = %s, %v", data, err)
	}
	for p, want := range map[string]os.FileMode{path: 0o600, filepath.Dir(path): 0o700, root: 0o700} {
		if info, err := os.Stat(p); err != nil || info.Mode().Perm() != want {
			t.Errorf("%s: %v, %v; want %v", p, info.Mode(), err, want)
		}
	}
	if err := WritePrivateJSON(root, path, func() {}); err == nil {
		t.Error("a value without a JSON form was written")
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(root, "linked")); err != nil {
		t.Fatal(err)
	}
	if err := WritePrivateJSON(root, filepath.Join(root, "linked", "a.json"), 1); err == nil || !strings.Contains(err.Error(), "is not a directory") {
		t.Errorf("a linked folder = %v", err)
	}
}

func TestUUID(t *testing.T) {
	t.Parallel()
	a, err := NewUUID()
	b, _ := NewUUID()
	if err != nil || !ValidUUID(a) || a == b || ValidUUID(a+"0") || ValidUUID("../"+a) || ValidUUID("") {
		t.Fatalf("UUIDs %q and %q: %v", a, b, err)
	}
}
