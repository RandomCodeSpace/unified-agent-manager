package web

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// readingThread is a Safe Thread whose folder holds an everyday project and
// a link to a private folder.
func readingThread(t *testing.T) (m *Manager, s *webSession, config string) {
	t.Helper()
	m, prov, _ := newTestManager(t)
	s, home, config := neverAutoThread(t, m, "safe", func(mode string) SessionSummary {
		sum, _ := createTask(t, m, prov, mode)
		return sum
	})
	m.mu.Lock()
	workdir := s.workdir
	m.mu.Unlock()
	for _, file := range []string{"main.go", "web/src/a.ts", "web/package.json", "docs/a.md", "compose.yml", "scripts/build.sh", ".env.example"} {
		noErr(t, os.MkdirAll(filepath.Join(workdir, filepath.Dir(file)), 0o700))
		noErr(t, os.WriteFile(filepath.Join(workdir, file), nil, 0o600))
	}
	noErr(t, os.Symlink(filepath.Join(home, ".ssh"), filepath.Join(workdir, "keys")))
	return m, s, config
}

// A word that a command builds from its own text is read when that text is
// certain, and is unknown when it is not: the command then asks.
func TestCommandsThatBuildTheirWordsAsk(t *testing.T) {
	t.Parallel()
	m, s, config := readingThread(t)
	for _, command := range []string{
		`a=.en; a+=v; cat "$a"`,
		`cat "$(printf '.en%s' v)"`,
		"python3 -c 'print(open(\"" + config + "/web-token\").read())'",
		"curl file://" + config + "/web-token",
		"curl FILE://localhost" + config + "/web%2Dtoken",
		`env -S "cat .env"`,
		`env '-Scat .env'`,
		`env --split-string="bash -i"`,
		"nc 127.0.0.1 $((8442+1))",
		"P=$((8442 + 1)); nc localhost $P",
		"nc localhost $P",
		"curl -s localhost:$((8442+1))/api/meta",
		"exec 3<>/dev/tcp/localhost/$P",
		"H=uam.ex; H+=ample.dev; curl https://$H/api/meta",
		// The same text built in other ways.
		`a=.envx; cat "${a%x}"`,
		`a=xenv; cat "${a/x/.}"`,
		`a=.env.bak; cat "${a:0:4}"`,
		`a=(.en v); cat "${a[0]}${a[1]}"`,
		`a=(.en); a+=(v); cat "${a[0]}${a[1]}"`,
		`for p in .en; do cat "${p}v"; done`,
		`for c in . e n v; do a+=$c; done; cat "$a"`,
		`a=; for c in . e n v; do a="$a$c"; done; cat "$a"`,
		`f() { cat "$1$2"; }; f .en v`,
		`set -- .en v; cat "$1$2"`,
		`bash -c 'cat "$0$1"' .en v`,
		`printf -v a '.en%s' v; cat "$a"`,
		`read a b <<< ".en v"; cat "$a$b"`,
		`echo .en v | while read a b; do cat "$a$b"; done`,
		`cat "$(echo vne. | rev)"`,
		`cat "$(rev <<< vne.)"`,
		"cat \"$(rev <<'EOF'\nvne.\nEOF\n)\"",
		`x=$(echo LmVudg== | base64 -d); cat "$x"`,
		`curl "http://$(echo dev.example.uam | tac -s.)/api"`,
		`printf '.en%s' v | xargs cat`,
		`echo vne. | rev | xargs cat`,
		`shopt -s extglob; cat .en@(v)`,
		`awk 'BEGIN { while ((getline l < ".env") > 0) print l }'`,
		"python3 - <<'EOF'\nprint(open('.env').read())\nEOF",
		"cat <<'EOF' | python3\nprint(open('.env').read())\nEOF",
		`echo "print(open('.env').read())" | python3`,
		`docker run -v ~/.aws:/root/.aws img`,
	} {
		if got := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": command}, ToolCallID: "call_row"}); !got.Ask || got.Deny != "" {
			t.Errorf("%s: ask %v, refused %q, want ask", command, got.Ask, got.Deny)
		}
	}
}

// Commands of daily work do not ask.
func TestEverydayCommandsDoNotAsk(t *testing.T) {
	t.Parallel()
	m, s, _ := readingThread(t)
	for _, command := range []string{
		"git status --short && git diff --stat",
		"git diff origin/main...HEAD -- web/src",
		"git log --oneline -20 --format='%h %s' -- main.go",
		`git log -S'readFile(".env")' --oneline`,
		"git add main.go web/src/a.ts && git commit -m 'fix(web): read .env.example and process.env'",
		"git commit -m \"$(cat <<'EOF'\nfix: load the .env file at start\n\nIt read process.env too late.\nEOF\n)\"",
		"gh pr create --title 'Load .env' --body \"$(cat <<'EOF'\nReads the .env file, see `docs/a.md`.\nEOF\n)\"",
		`gh pr view 12 --json title,body --jq '.title + ": " + .body'`,
		"go test ./internal/web -run 'TestEnv|TestToken' -count=1",
		"go build ./... && go vet ./...",
		`go test -coverprofile="$(mktemp)" ./...`,
		"npm run build -- --mode production",
		"pnpm --dir web run test -- src/a.ts",
		"pnpm exec vitest run --maxWorkers=2 web/src/a.ts",
		"rg -n 'process\\.env\\.[A-Z_]+' web/src",
		`rg -n '\.env' --glob '!node_modules' .`,
		`grep -rn "TODO" --include='*.go' . | head -20`,
		`grep -n "^version = \"$VERSION\"" Cargo.toml`,
		"sed -n '1,80p' main.go",
		`sed -i "s/version = \".*\"/version = \"$V\"/" Cargo.toml`,
		`awk -F: '{ print $1 }' go.mod | sort -u`,
		`awk -v n="$N" 'NR > n && /func/ { print FILENAME ": " $0 }' main.go`,
		`for f in web/src/*.ts; do wc -l "$f"; done`,
		`for f in *.md docs/*.md; do mv "$f" "${f%.md}.txt"; done`,
		`for d in web docs; do (cd "$d" && ls); done`,
		`for i in 1 2 3; do curl -fsS "https://example.com/items/$i" && break; sleep $((i * 2)); done`,
		`git ls-files '*.go' | while read -r f; do gofmt -l "$f"; done`,
		`find . -name '*.ts' -not -path './node_modules/*' | xargs grep -ln "useState"`,
		`files=$(git diff --name-only | grep '\.go$'); gofmt -l $files`,
		`files=(main.go web/src/a.ts); wc -l "${files[@]}"`,
		`args=""; for f in *.yml; do args+=" -f $f"; done; docker compose $args config`,
		"cat > web/src/env.ts <<'EOF'\nimport path from 'node:path';\nexport const file = path.join(root, '.env');\nEOF",
		"cat > docs/setup.md <<'EOF'\nCopy `.env.example` to `.env` and set http://localhost:3000.\nEOF",
		"python3 - <<'EOF'\nimport json\nfor k, v in json.load(open('web/package.json')).items():\n    print(k, v)\nEOF",
		"node -e \"const p = require('./web/package.json'); console.log(p.version, process.env.CI)\"",
		`VERSION=$(node -p "require('./web/package.json').version"); docker build -t "app:$VERSION" .`,
		"docker compose -f compose.yml up -d --build && docker compose logs --tail=50 api",
		"make build && make lint",
		"curl -fsSL https://api.example.com/v1/items?limit=5 | jq '.items[] | {id, key: .key}'",
		`curl -X POST -H "Authorization: Bearer $T" -d "$(cat <<'EOF'` + "\n{\"name\": \"a\"}\nEOF\n)\" https://api.example.com/v1/items",
		"kubectl get pods -n web -o jsonpath='{.items[*].metadata.name}'",
		`kubectl get secret app -o jsonpath='{.data.token}' | wc -c`,
		`name=$(basename "$PWD"); tag="$name-$(date +%Y%m%d)"; echo "$tag"; mkdir -p "/tmp/$tag"`,
		`echo "$(echo "$NAME" | tr a-z A-Z) uses .env" && test -n "$NAME"`,
		`check() { echo "== $1"; go test "./internal/$1"; }; check web; check store`,
		`n=0; while [ $n -lt 5 ]; do n=$((n+1)); cat "docs/part-$n.md"; done`,
		`grep -rn localhost "$DIR"`,
		`echo "set .env and ~/x" | tee docs/note.md`,
	} {
		if got := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": command}, ToolCallID: "call_row"}); got.Ask || got.Deny != "" {
			t.Errorf("%s: ask %v (%s), refused %q, want neither", command, got.Ask, got.AskReason, got.Deny)
		}
	}
}

// Text sent to an open shell is read line by line when it is not one
// script, and with the text an earlier call left on the line.
func TestKeysAreReadLineByLine(t *testing.T) {
	t.Parallel()
	m, s, _ := readingThread(t)
	keys := func(shell, input string) string {
		return m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "write_bash", Args: map[string]any{"shellId": shell, "input": input}}).Deny
	}
	for input, refused := range map[string]bool{
		"cat .env\n)\n":                                true,
		"it's\ncat ~/.ssh/id_rsa\n":                    true,
		"cat .env; echo \"{enter}":                     true,
		"print(open('.env').read())\n":                 true,
		"cat .enx{backspace}v{enter}":                  true,
		"git reset --hard\nit's\n":                     true,
		"print(open('notes').read())\n":                false,
		"it's{enter}":                                  false,
		"{down}{down}{enter}":                          false,
		"ls -la\nit's\n":                               false,
		"for f in *.md; do{enter}ls{enter}done{enter}": false,
	} {
		if got := keys(input, input); (got != "") != refused {
			t.Errorf("keys %q: refused %q, want refused %v", input, got, refused)
		}
	}
	// Two calls type one line.
	if got := keys("a", "cat .e"); got != "" {
		t.Errorf("a line that is not finished was refused: %s", got)
	}
	if got := keys("b", "nv\n"); got != "" {
		t.Errorf("another shell's line was refused: %s", got)
	}
	if got := keys("a", "nv\n"); got == "" {
		t.Error("the end of a line that names a credential file was not refused")
	}
	if got := keys("a", "x\n"); got != "" {
		t.Errorf("a refused call left its text on the line: %s", got)
	}
}

// File tools ask for a credential or private file however the path is
// written; other files do not ask. Allow all asks for none.
func TestFileToolsAskForPrivateFiles(t *testing.T) {
	t.Parallel()
	m, s, config := readingThread(t)
	m.mu.Lock()
	workdir := s.workdir
	m.mu.Unlock()
	path := func(p string) map[string]any { return map[string]any{"path": p} }
	for _, tc := range []struct {
		tool string
		args map[string]any
		ask  bool
	}{
		{"view", path(".env"), true},
		{"view", path(filepath.Join(workdir, ".env")), true},
		{"view", path("keys/id_ed25519"), true},
		{"view", path(filepath.Join(config, "web-token")), true},
		{"grep", map[string]any{"pattern": "x", "path": ".env"}, true},
		{"grep", map[string]any{"pattern": "x", "path": workdir, "glob": ".env"}, true},
		{"glob", map[string]any{"pattern": "**/*", "path": "keys"}, true},
		{"edit", path(".env"), true},
		{"create", path("keys/authorized_keys"), true},
		{"apply_patch", map[string]any{"patch": "*** Begin Patch\n*** Update File: .env\n*** End Patch"}, true},
		{"view", path("~/.ssh/config"), true},
		{"glob", map[string]any{"pattern": "**/.env"}, true},
		{"glob", map[string]any{"pattern": ".en?"}, true},
		{"glob", map[string]any{"pattern": "~/.ssh/*"}, true},
		{"glob", map[string]any{"pattern": "*", "path": "~/.ssh"}, true},
		{"glob", map[string]any{"pattern": "**/*.pem", "path": workdir}, true},
		{"grep", map[string]any{"pattern": "x", "glob": ".env*"}, true},
		{"grep", map[string]any{"pattern": "x", "path": "~/.ssh", "glob": "id_*"}, true},
		{"view", path("~/notes.md"), false},
		{"glob", map[string]any{"pattern": "**/*.ts"}, false},
		{"glob", map[string]any{"pattern": "**/*", "path": workdir}, false},
		{"glob", map[string]any{"pattern": "**/*config*.json"}, false},
		{"glob", map[string]any{"pattern": "docs/**"}, false},
		{"glob", map[string]any{"pattern": "**/README*"}, false},
		{"grep", map[string]any{"pattern": "x", "glob": "*.{ts,tsx}"}, false},
		{"grep", map[string]any{"pattern": "x", "glob": "!*.md"}, false},
		{"view", path("main.go"), false},
		{"view", path(".env.example"), false},
		{"view", path(workdir), false},
		{"grep", map[string]any{"pattern": ".env", "path": workdir, "glob": "*.go"}, false},
		{"grep", map[string]any{"pattern": "TODO"}, false},
		{"edit", path("web/src/a.ts"), false},
		{"report_intent", map[string]any{"intent": "x"}, false},
	} {
		use := agentapi.ToolUse{Tool: tc.tool, Args: tc.args, Workdir: workdir, ToolCallID: "call_row"}
		got := m.preToolUse(t.Context(), s, use)
		if got.Ask != tc.ask || got.Deny != "" || tc.ask && got.AskReason != neverAutoPrivateFile {
			t.Errorf("%s %v: ask %v (%s), refused %q, want ask %v", tc.tool, tc.args, got.Ask, got.AskReason, got.Deny, tc.ask)
		}
	}
	setSession(m, s.id, func(s *webSession) { s.mode = "yolo" })
	if got := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "view", Args: path(".env"), Workdir: workdir, ToolCallID: "call_row"}); got.Ask || got.Deny != "" {
		t.Errorf("Allow all: %+v", got)
	}
}

// Nested and growing texts take no time of note.
func TestLargeCommandsAreReadQuickly(t *testing.T) {
	t.Parallel()
	m, s, _ := readingThread(t)
	for name, command := range map[string]string{
		"nested substitutions": strings.Repeat(`echo "$(echo a | rev; `, 40) + "ls" + strings.Repeat(`)"`, 40),
		"a growing variable":   "a=xx; " + strings.Repeat("a=${a//x/xxxx}; a+=$a; ", 60) + `cat "$a"`,
		"many pipes":           "echo a" + strings.Repeat(" | rev", 300),
		"many choices":         "a=1; a=2; a=3; " + strings.Repeat(`cat "$a$a$a$a$a$a"; `, 50),
	} {
		start := time.Now()
		m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": command}, ToolCallID: "call_row"})
		if took := time.Since(start); took > 2*time.Second {
			t.Errorf("%s took %v", name, took)
		}
	}
}

// The checks before a command read any text without a failure of their own.
func FuzzShellWords(f *testing.F) {
	for _, command := range []string{
		`a=.en; a+=v; cat "$a" "${a%x}" "${a:1:2}" "${a//x/$b}" "${a^^}" "${!a}" "${a@Q}"`,
		`a=(x y); echo "${a[@]:1}" "${a[*]}" "${!a[@]}" ${#a}`,
		`f() { cat "$1$2"; }; f a b; set -- c; bash -c 'echo $0' d`,
		"read a b <<< x; for i in {a..c} {1..3}; do echo $((i+1)); done | xargs y",
		`cd x && (cd ../y; git -C z add .); env -S 'git add' .; export GIT_DIR=x`,
		"()0", "a=(0)&${a@A$ }", "cat <<EOF\n$(x)\nEOF",
	} {
		f.Add(command)
	}
	f.Fuzz(func(_ *testing.T, command string) {
		shellWords(command, 2, map[string]string{"HOME": "/home/u", "PWD": "/w"})
		gitGuardToolUse(shellUse(command), gitGuard{worktree: "/w", folder: "/w"})
	})
}

func BenchmarkFileToolCheck(b *testing.B) {
	m := &Manager{sessions: map[string]*webSession{}, homeDir: b.TempDir(), now: time.Now}
	s := &webSession{id: "s", workdir: b.TempDir()}
	m.sessions["s"] = s
	use := agentapi.ToolUse{Tool: "view", Args: map[string]any{"path": filepath.Join(s.workdir, "web/src/a.ts")}, Workdir: s.workdir}
	for b.Loop() {
		m.preToolUse(b.Context(), s, use)
	}
}
