package web

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
)

func TestKeyWordsNameTheWork(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		text, want string
		cut        bool
	}{
		{"Add dark mode", "add-dark-mode", false},
		{"Fix the login redirect loop when the session cookie expires on Safari", "fix-login-redirect-loop", true},
		{"can you look at why the nightly build is failing on arm64 and fix it", "nightly-build-failing-arm64", true},
		// An address names nothing; neither does punctuation.
		{"Please review https://github.com/acme/app/pull/482 (retry/backoff)!", "review-retry-backoff", false},
		// Only filler still names something.
		{"can you do it", "can-you-do-it", false},
		// Words are never cut, so a name ends before the one that does not fit.
		{"internationalization accessibility improvements everywhere", "internationalization", true},
		// But a first word too long for any name is.
		{strings.Repeat("x", 60) + " tail", strings.Repeat("x", maxNameBytes), true},
		// Names git refuses or reads as something else come out harmless.
		{"HEAD", "head", false},
		{"-rf --force", "rf-force", false},
		{"refs/heads/main..@{u}.lock", "refs-heads-main-u", true},
		{"FIX   The   Bug", "fix-bug", false},
		// No ASCII letter or digit: nothing to name from.
		{"Обнови зависимости и почини тесты", "", false},
		{"   \n\t", "", false},
		{"", "", false},
	} {
		if got, cut := keyWords(c.text); got != c.want || cut != c.cut {
			t.Errorf("keyWords(%q) = %q, %t; want %q, %t", c.text, got, cut, c.want, c.cut)
		}
	}
	// A given name keeps all its key words: a routine's runs differ only by
	// their date and time.
	for text, want := range map[string]string{
		"Dependency check · 2026-12-10 09:00": "dependency-check-2026-12-10-09-00",
		"Fix parser":                          "fix-parser",
		"Nightly dependency check for the web app · 2026-12-10 09:00": "nightly-dependency-check-web-app-2026-12-10-09",
		"Обнови зависимости":                                          "",
		strings.Repeat("y", 60):                                       strings.Repeat("y", maxGivenBytes),
	} {
		if got := givenName(text); got != want {
			t.Errorf("givenName(%q) = %q, want %q", text, got, want)
		}
	}
}

func TestModelNameTakesOnlyAName(t *testing.T) {
	t.Parallel()
	for reply, want := range map[string]string{
		"fix-login-redirect":             "fix-login-redirect",
		"  `Fix_Login/Redirect`\n\nnote": "fix-login-redirect",
		"one-two-three-four-five-six":    "one-two-three-four",
		// A sentence is no name, and neither is one in another script.
		"Sure! Here is a name: fix-login": "",
		"обновить-зависимости":            "",
		"":    "",
		"---": "",
	} {
		if got := modelName(reply); got != want {
			t.Errorf("modelName(%q) = %q, want %q", reply, got, want)
		}
	}
}

// Every name uam writes is a branch name git takes and a plain folder name,
// with any prefix the setting allows.
func TestGeneratedNamesAreValidRefsAndFolders(t *testing.T) {
	t.Parallel()
	git, err := execpath.Resolve("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	repo := branchRepo(t)
	for _, text := range []string{"HEAD", "@", "a..b", "x.lock", "-leading", "trailing.", "sp ace~^:?*[\\", "refs/heads/x", strings.Repeat("long word ", 40), "ünïcödé wörds"} {
		name, _ := keyWords(text)
		// freeBranch names what the text does not.
		name = cmp.Or(name, unnamedWork+"-0a1b")
		if len(name) > maxNameBytes || strings.Trim(name, "abcdefghijklmnopqrstuvwxyz0123456789-") != "" || strings.HasPrefix(name, "-") || strings.HasSuffix(name, "-") {
			t.Errorf("keyWords(%q) = %q: not a plain folder name", text, name)
		}
		for _, prefix := range []string{"", "uam/", "feat-", "team/x/"} {
			if _, code, stderr, err := runGit(t.Context(), git, repo, 4096, "check-ref-format", "--branch", prefix+name); err != nil || code != 0 {
				t.Errorf("git refuses %q: %s %v", prefix+name, stderr, err)
			}
		}
	}
}

// A taken name gets a number, then hex digits; an empty one is "thread" and
// hex digits.
func TestFreeBranchAvoidsTakenNames(t *testing.T) {
	t.Parallel()
	repo, _, err := openRepo(t.Context(), worktreeRepo(t))
	noErr(t, err)
	pick := func(name string) string {
		branch, err := freeBranch(t.Context(), repo, "uam/", name)
		noErr(t, err)
		return branch
	}
	if got := pick("fix-login"); got != "uam/fix-login" {
		t.Fatalf("free name = %q", got)
	}
	gitIn(t, repo.top, "branch", "uam/fix-login")
	gitIn(t, repo.top, "update-ref", "refs/remotes/origin/uam/fix-login-2", "main") // only on a remote
	if got := pick("fix-login"); got != "uam/fix-login-3" {
		t.Fatalf("after a local and a remote one = %q", got)
	}
	for n := 3; n <= maxNameTail; n++ {
		gitIn(t, repo.top, "branch", "uam/fix-login-"+string(rune('0'+n)))
	}
	if got := pick("fix-login"); !strings.HasPrefix(got, "uam/fix-login-") || len(got) != len("uam/fix-login-")+4 {
		t.Fatalf("past the numbers = %q", got)
	}
	if got := pick(""); !strings.HasPrefix(got, "uam/thread-") || len(got) != len("uam/thread-")+4 {
		t.Fatalf("unnamed = %q", got)
	}
}

// A first message that holds more than its key words is named by the
// Utility model, as a counted Utility call; one the key words cover, a
// typed name, a reply that is no name, a failure and a late answer all get
// the key words, and none of them fails or holds the create.
func TestWorkNameAsksTheUtilityModelOnlyWhenKeyWordsFallShort(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	m, project := assistManager(t, openTestStore(t), prov)
	const long = "Fix the login redirect loop when the session cookie expires on Safari"
	reply := func(text string, err error) {
		prov.SetUtilityHook(func(ctx context.Context, req agentapi.UtilityRequest) (string, error) {
			if req.Purpose != purposeBranchName || req.Prompt != long && !strings.HasPrefix(req.Prompt, "Обнови") || req.Timeout != branchNameTimeout {
				t.Errorf("request = %+v", req)
			}
			if text == "late" {
				<-ctx.Done()
				return "", ctx.Err()
			}
			return text, err
		})
	}
	reply("safari-login-redirect\n", nil)
	if got := m.workName(t.Context(), project, long, false); got != "safari-login-redirect" {
		t.Fatalf("named by the model = %q", got)
	}
	// No ASCII words at all: only the model can name it.
	reply("update-deps-fix-tests", nil)
	if got := m.workName(t.Context(), project, "Обнови зависимости и почини тесты", false); got != "update-deps-fix-tests" {
		t.Fatalf("non-ASCII text = %q", got)
	}
	asked := utilityCalls(prov, purposeBranchName)
	if got := m.workName(t.Context(), project, "Add dark mode", false); got != "add-dark-mode" {
		t.Fatalf("short text = %q", got)
	}
	// A name someone gave keeps every key word that fits, and asks nobody.
	if got := m.workName(t.Context(), project, long, true); got != "fix-login-redirect-loop-session-cookie-expires" {
		t.Fatalf("typed name = %q", got)
	}
	if got := m.workName(t.Context(), project, " ", false); got != "" {
		t.Fatalf("empty text = %q", got)
	}
	if utilityCalls(prov, purposeBranchName) != asked {
		t.Fatal("the model was asked for a name the key words give")
	}
	for what, hook := range map[string]func(){
		"a sentence": func() { reply("Sure, here you go: fix-login", nil) },
		"a failure":  func() { reply("", errors.New("model down")) },
	} {
		hook()
		if got := m.workName(t.Context(), project, long, false); got != "fix-login-redirect-loop" {
			t.Fatalf("%s = %q", what, got)
		}
	}
	// A late model: the caller's deadline stands in for branchNameTimeout.
	reply("late", nil)
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	start := time.Now()
	if got := m.workName(ctx, project, long, false); got != "fix-login-redirect-loop" || time.Since(start) > 2*time.Second {
		t.Fatalf("late model = %q after %s", got, time.Since(start))
	}
	// Every ask is in the Utility log, like any Utility call.
	logged := 0
	for _, c := range m.UtilityLog(0, 50).Calls {
		if c.Purpose == purposeBranchName && c.ProjectID == project {
			logged++
		}
	}
	if logged != utilityCalls(prov, purposeBranchName) || logged != 5 {
		t.Fatalf("logged %d of %d calls", logged, utilityCalls(prov, purposeBranchName))
	}
	// With Background AI off nothing is asked.
	if _, err := m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": "none"}}); err != nil {
		t.Fatal(err)
	}
	if got := m.workName(t.Context(), project, long, false); got != "fix-login-redirect-loop" || utilityCalls(prov, purposeBranchName) != 5 {
		t.Fatalf("Background AI off = %q, %d calls", got, utilityCalls(prov, purposeBranchName))
	}
}

// A Thread started in a new worktree with a long first message gets the
// Utility model's name for its branch and its folder, which share it; the
// next Thread with the same message gets the name with a number.
func TestNewWorktreeSharesTheModelsNameWithItsFolder(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	m, _ := assistManager(t, openTestStore(t), prov)
	prov.SetUtilityHook(func(_ context.Context, req agentapi.UtilityRequest) (string, error) {
		if req.Purpose != purposeBranchName {
			return "", errors.New("not asked here")
		}
		return "safari-login-redirect", nil
	})
	project := addProject(t, m, worktreeRepo(t))
	const text = "Fix the login redirect loop when the session cookie expires on Safari"
	for _, want := range []string{"safari-login-redirect", "safari-login-redirect-2"} {
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: text, Place: &PlaceRequest{Mode: placeWorktree}})
		noErr(t, err)
		if sum.Worktree.Branch != "uam/"+want || filepath.Base(sum.Worktree.Path) != "uam-"+want {
			t.Fatalf("worktree = %+v, want branch uam/%s in folder uam-%s", sum.Worktree, want, want)
		}
	}
}

// The browser creates a Thread before it sends the first message, so that
// message comes with the place (about) and names the branch; a name given
// with the request still wins.
func TestThePlaceCarriesTheFirstMessageForTheName(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	repo, project := switchProject(t, ts)
	code, sum, no := createWithPlace(t, ts, project, `{"mode":"worktree","about":"Please add a dark mode toggle"}`)
	if code != http.StatusCreated || sum.Worktree.Branch != "uam/add-dark-mode-toggle" || filepath.Base(sum.Worktree.Path) != "uam-add-dark-mode-toggle" {
		t.Fatalf("worktree = %d %+v %+v", code, sum.Worktree, no)
	}
	w := ts.do(http.MethodPost, "/api/sessions", `{"project_id":"`+project+`","provider":"fake","name":"Parser fix","place":{"mode":"branch","about":"something else entirely"}}`, withCookie(ts))
	if w.Code != http.StatusCreated || headOf(t, repo) != "uam/parser-fix" {
		t.Fatalf("named Thread = %d %s, folder on %q", w.Code, w.Body, headOf(t, repo))
	}
}
