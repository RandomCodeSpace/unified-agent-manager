package web

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"slices"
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
	}{
		{"Add dark mode", "add-dark-mode"},
		{"Fix the login redirect loop when the session cookie expires on Safari", "fix-login-redirect-loop"},
		{"can you look at why the nightly build is failing on arm64 and fix it", "nightly-build-failing-arm64"},
		// An address names nothing; neither does punctuation.
		{"Please review https://github.com/acme/app/pull/482 (retry/backoff)!", "review-retry-backoff"},
		// The first sentence alone names it once it has three key words.
		{"Migrate from Jest to Vitest. Keep the coverage", "migrate-jest-vitest"},
		{"Hi! The build is broken: Windows only", "build-broken-windows-only"},
		// Only filler still names something.
		{"can you do it", "can-you-do-it"},
		// Words are never cut, so a name ends before the one that does not fit.
		{"internationalization accessibility improvements everywhere", "internationalization"},
		// But a first word too long for any name is.
		{strings.Repeat("x", 60) + " tail", strings.Repeat("x", maxNameBytes)},
		// Names git refuses or reads as something else come out harmless.
		{"HEAD", "head"},
		{"-rf --force", "rf-force"},
		{"refs/heads/main..@{u}.lock", "refs-heads-main-u"},
		{"FIX   The   Bug", "fix-bug"},
		// No ASCII letter or digit: nothing to name from.
		{"Обнови зависимости и почини тесты", ""},
		{"   \n\t", ""},
		{"", ""},
	} {
		if got := keyWords(c.text); got != c.want {
			t.Errorf("keyWords(%q) = %q, want %q", c.text, got, c.want)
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
		name := keyWords(text)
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

// The key words name the branch of an English message, however long, with no
// model call. These are messages as people write them.
func TestKeyWordsNameRealMessages(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	m, project := assistManager(t, openTestStore(t), prov)
	for text, want := range map[string]string{
		"The login page redirects to a blank screen after the session expires. Find out why and fix it, with a test.":                                              "login-page-redirects-blank",
		"Can you add a dark mode toggle to the settings page? It should remember the choice per user and follow the system theme by default.":                      "add-dark-mode-toggle",
		"I want you to review the last 5 commits on this branch and tell me if there is anything that could break the API for existing clients.":                   "review-last-5-commits",
		"Update all dependencies to their latest compatible versions, run the tests and fix whatever breaks.":                                                      "update-dependencies-latest",
		"There is a flaky test in internal/queue, TestDrainOrder, it fails about once in 20 runs in CI. Please find the race and fix it.":                          "flaky-test-internal-queue",
		"Write a README section that explains how to set up the project locally with Docker, including the environment variables needed.":                          "write-readme-section-explains",
		"Refactor the payment module so that the Stripe client is injected instead of created globally, then update the callers.":                                  "refactor-payment-module-stripe",
		"hey, the export button on the orders table does nothing when the filter is active. see https://example.com/issues/42 for a video":                         "export-button-orders-table",
		"Please look into why the dashboard takes 8 seconds to load for customers with many projects and make it faster.":                                          "dashboard-takes-8-seconds",
		"Add pagination to the GET /api/users endpoint, with a cursor and a limit of 100, and update the OpenAPI spec.":                                            "add-pagination-get-api",
		"Implement issue #318: users should be able to reset their password by email. Use the existing mailer.":                                                    "implement-issue-318",
		"Create a small CLI tool in Go that converts CSV files to JSON lines. It must stream large files.":                                                         "create-small-cli-tool",
		"Explain how authentication works in this repo and draw a diagram of the token flow.":                                                                      "explain-authentication-works",
		"We need to migrate from Jest to Vitest. Keep the coverage thresholds and make sure CI still passes.":                                                      "migrate-jest-vitest",
		"The Docker image is 1.2 GB. Make it smaller without changing the runtime behaviour.":                                                                      "docker-image-1-2",
		"I'm seeing `TypeError: Cannot read properties of undefined (reading 'map')` on the invoices page when a customer has no invoices. Fix it.":                "seeing-typeerror-cannot-read",
		"Translate the app into German and French. Extract the strings first, then add a language switcher in the header.":                                         "translate-app-german-french",
		"You are working on the coffee ordering app. Build the menu page with categories, prices and an add to cart button, following the design in docs/menu.md.": "coffee-ordering-app",
		"Rename the Task type to Thread everywhere, including the database columns, API fields and docs. Provide a migration.":                                     "rename-task-type-thread",
		"Can you please help me? Fix the login redirect bug.":                                                                                                      "fix-login-redirect-bug",
		"Hi there, how are you today? The export of large orders fails.":                                                                                           "today-export-large-orders",
		"Can you please help me with this?": "can-you-please-help",
		"Check that our terraform for the staging cluster matches what is deployed and list the drift.": "check-terraform-staging-cluster",
	} {
		if got := m.workName(t.Context(), project, text, false); got != want {
			t.Errorf("workName(%q) = %q, want %q", text, got, want)
		}
	}
	if n := utilityCalls(prov, purposeBranchName); n != 0 {
		t.Fatalf("%d model calls for names the key words give", n)
	}
}

// A message in another language, whose letters a branch name cannot hold,
// is named by the Utility model as a counted Utility call; a typed name, a
// reply that is no name, a failure and a late answer all get the key words,
// and none of them fails or holds the create.
func TestWorkNameAsksTheUtilityModelOnlyForOtherLetters(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	m, project := assistManager(t, openTestStore(t), prov)
	const german = "Füge auf der Startseite eine Suche hinzu"
	reply := func(text string, err error) {
		prov.SetUtilityHook(func(ctx context.Context, req agentapi.UtilityRequest) (string, error) {
			if req.Purpose != purposeBranchName || req.Prompt != german && !strings.HasPrefix(req.Prompt, "Обнови") || req.Timeout != branchNameTimeout {
				t.Errorf("request = %+v", req)
			}
			if text == "late" {
				<-ctx.Done()
				return "", ctx.Err()
			}
			return text, err
		})
	}
	reply("add-home-search\n", nil)
	if got := m.workName(t.Context(), project, german, false); got != "add-home-search" {
		t.Fatalf("named by the model = %q", got)
	}
	reply("update-deps-fix-tests", nil)
	if got := m.workName(t.Context(), project, "Обнови зависимости и почини тесты", false); got != "update-deps-fix-tests" {
		t.Fatalf("non-ASCII text = %q", got)
	}
	asked := utilityCalls(prov, purposeBranchName)
	// A name someone gave keeps every key word that fits, and asks nobody.
	if got := m.workName(t.Context(), project, "Füge Suche hinzu", true); got != "f-ge-suche-hinzu" {
		t.Fatalf("typed name = %q", got)
	}
	if got := m.workName(t.Context(), project, " ", false); got != "" {
		t.Fatalf("empty text = %q", got)
	}
	if utilityCalls(prov, purposeBranchName) != asked {
		t.Fatal("the model was asked for a name the key words give")
	}
	for what, hook := range map[string]func(){
		"a sentence": func() { reply("Sure, here you go: add-search", nil) },
		"a failure":  func() { reply("", errors.New("model down")) },
	} {
		hook()
		if got := m.workName(t.Context(), project, german, false); got != "f-ge-auf-der" {
			t.Fatalf("%s = %q", what, got)
		}
	}
	// A late model: the caller's deadline stands in for branchNameTimeout.
	reply("late", nil)
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	start := time.Now()
	if got := m.workName(ctx, project, german, false); got != "f-ge-auf-der" || time.Since(start) > 2*time.Second {
		t.Fatalf("late model = %q after %s", got, time.Since(start))
	}
	// Every ask is in the Utility log, like any Utility call, and says
	// whether its answer was a name; a failure and a late one gave none.
	var valid []bool
	logged := 0
	for _, c := range m.UtilityLog(0, 50).Calls {
		if c.Purpose == purposeBranchName && c.ProjectID == project {
			logged++
			if c.Valid != nil {
				valid = append(valid, *c.Valid)
			}
		}
	}
	if logged != utilityCalls(prov, purposeBranchName) || logged != 5 || !slices.Equal(valid, []bool{false, true, true}) {
		t.Fatalf("logged %d of %d calls, valid = %v", logged, utilityCalls(prov, purposeBranchName), valid)
	}
	// After four replies that are no name the model is not asked that day.
	reply("Sure, here you go: add-search", nil)
	for range 5 {
		m.workName(t.Context(), project, german, false)
	}
	if got := m.UtilityLog(0, 1).Today.PausedPurposes; utilityCalls(prov, purposeBranchName) != 8 || !slices.Equal(got, []string{purposeBranchName}) {
		t.Fatalf("%d calls, paused = %v", utilityCalls(prov, purposeBranchName), got)
	}
	// With Background AI off nothing is asked.
	if _, err := m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": "none"}}); err != nil {
		t.Fatal(err)
	}
	if got := m.workName(t.Context(), project, german, false); got != "f-ge-auf-der" || utilityCalls(prov, purposeBranchName) != 8 {
		t.Fatalf("Background AI off = %q, %d calls", got, utilityCalls(prov, purposeBranchName))
	}
}

// A Thread started in a new worktree with a first message in another language
// gets the Utility model's name for its branch and its folder, which share it; the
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
	const text = "Обнови страницу входа для Safari"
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
