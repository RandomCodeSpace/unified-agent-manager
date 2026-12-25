---
id: adr/0008-feature-packages
kind: adr
summary: Decision to move features of the web service into packages below internal/web, and to declare each setting once.
status: current
topics: [adr, architecture, web, features, settings]
covers:
  - internal/web/features.go
  - internal/web/charts/
  - internal/web/codehost/
  - internal/web/feature/
  - internal/web/stats/
  - internal/web/search/
  - internal/web/alerts/
  - internal/web/terminal/
  - internal/web/browser/
  - internal/web/computer/
  - internal/web/routines/
  - internal/web/shell/
  - internal/web/ship/
---

# ADR 0008: Feature packages and one declaration per setting

- Status: Accepted
- Date: 2026-12-23

Line numbers are those of commit `0995296b`. Counts come from the type-checked source.

## Context

`internal/web` is one package of 76,000 lines and 87,000 lines of tests. `Manager`
(`internal/web/manager.go:85`) has 114 fields and 1,088 methods. Each file can use each field and take each
lock. In 13 days, 128 commits changed the package: `types.go` in 49 of them, `server.go` in 47, `manager.go`
in 39 and `settings.go` in 35. Builders that work at the same time meet there.

## Decision

A feature that has its own state leaves `internal/web` and becomes a package below it. The core keeps Threads,
turns, the queue and the lock. A setting has one declaration. A new feature starts in its own package.

### The boundary

```go
package feature // internal/web/feature: copies, failures, HTTP replies

type Thread struct{ ID, ConversationID string } // a copy: values only
type Error struct{ Status int; Message, Code string /* ... */ }

package search // internal/web/search

type Core interface { // what this feature needs, and no more
	CopilotHome() (string, error)
	Threads() []feature.Thread
}
func New(core Core) *Feature
func (f *Feature) Routes(mux *http.ServeMux)

package web // internal/web/features.go
type features struct{ search *search.Feature }
type core struct{ m *Manager } // implements the Core of each feature
```

`internal/web` imports the feature. Thus the compiler refuses the opposite import (tried: "import cycle not
allowed"), and a feature cannot name `Manager`, `m.mu` or `webSession`. Feature packages stay below
`internal/web`, because `scripts/ci-changes:65` runs the browser tests for that folder.

There is no `Feature` interface, no registry and no optional method. `features.go` calls each feature by name.
`internal/agentapi` shows the cost of the other way: 49 interfaces and 68 type assertions for one provider.

The first feature needs only `Routes`. Each other part arrives with the first feature that needs it:

| Part | Go type | First user |
|---|---|---|
| Stop | `Stop()`, called before the HTTP server waits for its requests: it ends what they wait for and starts nothing new | Alerts, Terminal |
| Wait | `Wait(ctx context.Context)`, called in `shutdown` before the providers stop | Terminal |
| Settings | `SettingsChanged(on bool)`, called after each save, in the order of the saves, without `m.mu` | Terminal |
| Folder claim | `Core.HoldFolder(claim func() (dir string, err error)) (release func(), err error)`: `claim` checks the folder while no worktree is being removed; it runs without `m.mu` | Terminal |
| Browser event | `Core.ThreadWritten(id string, frames ...feature.Frame)` for a Thread's pages; the core sets the number | Cards |
| Notice | `Notify(n feature.Notice)`, called for each notice of a Thread, under `m.mu` (rule 3) | Alerts |
| Loop | `Run()` in the Manager's loops | Alerts |
| Wake | `New` takes a channel that the core also has. The core sends to it under `m.mu`, and `Run` looks at once at what is due | Routines |
| Background work | `Core.Go(what string, run func()) bool`: the stop waits for `run`, and it does not start when the service stops | Routines |
| Change | `Core.BeginChange()` and `Core.AwaitChange()`: no backup starts until the work is done | Routines |
| Saved state | `Core.ChangeAlerts(change func(*store.WebAlerts) error) error`: one part of the file | Alerts |

Agent cards were removed on 2026-12-24, and with them the browser event (`Frame`): only they used it.

### The lock

1. The core holds `m.mu`. Each method of `core` takes it, copies and releases it.
2. A feature has its own lock for its own state. It can hold that lock while it calls the core.
3. The core never calls a feature while it holds `m.mu`. The lock order is always feature, then core.
   `Notify` is the one exception, because the notices
   must keep their order: it only puts the notice in a bounded queue, under a lock that the feature never holds
   while it calls the core.
4. A feature tells the core what the core must know. The core does not ask. A worktree removal knows the folders
   of the Terminal's commands from `HoldFolder`; it does not read the runs.

**Read a Thread:** a feature calls `Threads` and gets copies. `feature.Thread` gets a field when a feature
reads it. **Change a Thread:** a feature asks for a whole action, such as create, send or cancel. The core
does the check and the change under one lock. It never runs feature code under `m.mu`: that code could call
the core again and stop the service.

State that must be saved together with the queue stays in the core. Example: `queueCIRound` (`ci_loop.go:109`)
adds a prompt and its "sent" mark in one save. Without this, a restart sends the prompt two times.

## Which features leave

"In" is the number of objects of the feature that other files use, handlers included. "Session" is the number
of `webSession` fields that it uses.

| Feature | Lines | Methods | Session | In | Decision |
|---|---|---|---|---|---|
| Search | 254 | 2 | 3 | 9 | Leaves first. Smallest, one route, one agent tool |
| Terminal | 496 | 6 | 2 | 9 | Leaves. Smallest one with a stop and a setting |
| Reading of shell commands | 653 | 0 | 0 | 6 | Leaves as a library. See "Shell commands" |
| Backups | 1,944 | 40 | 1 | 14 | Stays. See "Step 5" |
| GitLab and `gh` clients | 1,694 | 12 | 0 | 76 | Leaves as a library since 2026-12-24. See "Step 6" |
| Charts | 1,240 | 15 | 2 | 16 | Leaves. No test uses its internals |
| Spec set-up, extensions, issue | 2,092 | 21 | 8 | 13 | Leaves. 8 of the 13 are HTTP handlers |
| Session statistics, the calculation | 1,544 | 0 | 0 | 4 | Leaves as a library. See "Statistics" |
| Agent cards | 1,568 | 7 | 2 | 16 | Leaves. `fork.go` reads its file, so that needs one method |
| Routines | 1,478 | 32 | 15 | 21 | Leaves. The table said "stays" first. See "Routines" |
| Spec steps and auto-run | 2,051 | 37 | 43 | 49 | Stays. It is part of the turn: 20 files call it |
| Specs repo | 936 | 18 | 6 | 24 | Stays. It decides which folders a Thread can use |
| Ship, what it knows without a Thread | 894 | 0 | 0 | 45 | Leaves as a library. See "Ship" |
| CI and review loops | 1,084 | 20 | 14 | 6 | Stays. See below |
| GitLab monitor | 1,211 | 21 | 9 | 33 | Stays until the loops are stable |
| Published pages | 1,319 | 8 | 5 | 18 | Stays. It uses 7 private parts of `Server`: file keys, cookies, page policy |
| Hand-off | 636 | 5 | 13 | 3 | Stays. It is the end of a child Thread, not GitHub |
| Notifications | 621 | 11 | 7 | 14 | Stays. It runs in `changedLocked` (`persist.go:18`) |
| CLI update | 506 | 16 | 6 | 13 | Stays. It closes conversations and holds `s.op` |

The two loops share one operation: "send a uam turn when the Thread is idle" (`ci_loop.go:130`,
`review_loop.go:216`). After the Ship work is merged, make that operation one method of the core. Then look at
this decision again.

## Settings

Today `repo_tool` is in 12 files. Five of them only copy it: `types.go`, the PATCH body (`server.go:749`), the
change and the comparison (`settings.go:207`, `:628`), the load (`manager.go:523`) and the mock.

27 of the 36 boolean settings have the same name, type and JSON tag in `store.WebSettings` and in
`web.Settings`. They move to one struct, and both types embed it:

```go
// WebSwitches are the settings that are off until the owner turns them on.
type WebSwitches struct {
	// RepoTool gives Threads the read-only uam_repo tool.
	RepoTool bool `json:"repo_tool,omitempty"`
}
func (w *WebSwitches) Set(key string, on bool) bool // for PATCH
```

The field is the name, the default, the stored form and the description. Load and save are one assignment
each, and `==` compares. Code still reads `m.settings.RepoTool`. One boolean then needs four files and its
test: `store.go`, the Go file that uses it, `types-platform.ts` and `Settings.tsx`.

Nine booleans stay as they are: they are on by default, or are stored inverted, or are always in the answer. A
setting with a value gets one line in a table:

```go
var valueSettings = []valueSetting{
	// The key finds the fields in SettingsPatch, Settings and store.WebSettings.
	wholeOr("compact_threshold", store.DefaultCompactionThreshold, checkCompactThreshold),
}
```

Custom models, GitLab hosts and the models per provider keep their own functions, because they merge with the
saved values and hold keys.

**Saved files.** Keys and forms do not change, so an old file loads and an older uam reads a new file. An
unknown key goes to `unknown` and is written again (`store.go:242`). Rule: never change the type of a key; add
a new key.

**One trap.** `knownKeys` (`store.go:171`) reads only the top fields of a struct. With an embedded struct, the
27 keys also go to `unknown`, and the old value returns: a switch that is turned off comes back on. Step 2
must change `knownKeys` to `reflect.VisibleFields`.

## agentapi

Only `DecisionRunner` and `ChoicesRunner` have a second production type (`custom_decision.go:18`). `Provider`,
`Conversation` and `EventSink` are the contract itself. Another interface stays only if a test needs a
provider without it.

| Now | Then |
|---|---|
| `CustomModelUser`, `GitHubMCPUser`, `ToolsOnDemandUser`, `ToolProgramsUser`, `AutoModeRecoveryUser`, `GitRulesUser` | `Provider.Configure(ProviderSettings)` |
| `ContextReader`, `ContextHeaviestReader`, `ContextPrefixReader` | `ContextReader` |
| `MCPController`, `MCPStatusReader`, `MCPCallbackController` | `MCPController` |
| `AccountManager`, `AccountChecker` | `AccountManager` |
| `HistoryPager`, `SubagentPager` | `HistoryPager` |

`SkillGlobalSetter` goes: no code asks for it. A merge must make a helper, a branch or a check of a caller
disappear. So the background shell pair, the three record readers and `Titler` with `UtilityRunner` stay
apart: there a merge only moves a method name. `Capabilities` stays: 25 of its values are always true in the
adapter (`internal/adapter/copilot/web.go:180`), but the browser reads them and the fakes turn them off. Add
no new value that is always true.

## Go and TypeScript types

Keep the TypeScript types by hand, and check them. Of 201 interfaces, 138 have a Go struct with the same name,
and 112 of these have the same fields. 77 properties are unions of texts, which Go does not know. 756 of 3,232
lines are comments for the browser developer. No tool in the module graph writes TypeScript, and a generator
of our own costs more than it gives. A Go test compares the field names of both sides. A known difference is
in a list with its reason. `git_rules_test.go:115` already reads a TypeScript file in this way. All comments
stay where they are.

## Tests

A moved feature has two kinds of tests. Its own package tests it with a fake `Core` of a few lines, without a
Manager. `internal/web` keeps one test for each route with the real core.

Tests in `internal/web` use `m.mu.Lock`, `s.op.Lock` or `m.sessions` 960 times. Only about 30 of these uses
are in tests of features that leave. The others test turns, the queue and spec steps, which stay. Do not start
a separate job for them. New tests use a method of the Manager.

Tests that read the source must include the feature packages. Before this change, `registeredRoutes`
(`uam_ops_routes_test.go:148`) read one folder. A moved write route would leave the check for agent tools
without a failure.

## Steps

Each step is one pull request that moves code and does not change behaviour. After each one, `main` can be
released. "Lines" is code plus tests.

| # | Step | Main files | Lines | Proof | After |
|---|---|---|---|---|---|
| 1 | Boundary and search | `features.go`, `feature/`, `search/` | +487 -270 | `TestSearchRoute`, `TestUAMSearch*`, `TestUAMReadSearch`, the route check | - |
| 2 | 27 switches in one struct | `store.go`, `settings.go`, `types.go`, `server.go`, mock | -340, 60 test lines | all store tests, exact JSON in `TestGitHubMCPSetting` and `TestAutopilotSetting` | fixed defaults |
| 3 | Rules for value settings | `settings.go`, `server.go` | 600 | settings, SDD, custom model and GitLab host tests | 2 |
| 4 | Terminal (done) | `terminal/`, `worktree_cleanup.go` | 496 + 517 | command runner and worktree clean-up tests | 1, 2, saved-data work |
| 5 | Backups (stays, see "Step 5") | - | - | - | - |
| 6 | GitLab and `gh` clients (stayed first, done as step 15) | - | - | - | - |
| 7 | `Provider.Configure` | `agentapi`, `provider_settings.go`, adapter | 250 | provider settings tests, adapter tests | 2 |
| 8 | Other interface merges | `agentapi`, adapter, 12 callers | 400 | context, MCP, account and history tests | 7 |
| 9 | Check of TypeScript fields | one Go test | 150 | the test | - |
| 10 | Charts (done; the pinned charts were removed on 2026-12-24) | `charts/` | 1,240 + 619 | chart and agent tool tests | 1, saved-data work |
| 11 | Spec set-up (stopped, see "Step 11") | `specsetup/` | 1,380 + 1,603 | spec set-up, extension, issue and suggestion tests | 6, a Utility call |
| 12 | Agent cards (done) | `cards/` | 1,568 + 1,203 | surface, conformance and fork tests | 1 |
| 13 | Ship, the part without a Thread (done, see "Ship") | `ship/` | 750 + 830 | the tests of `ship/`, all Ship tests of the core | - |
| 14 | Routines (done, see "Routines") | `routines/`, `routine_core.go` | 1,786 + 2,001 | schedule, run and event tests, routine tests with the real core | 1 |
| 15 | GitLab and `gh` clients (done, see "Step 6") | `codehost/`, `gitlab_hosts.go` | 2,602 + 2,693 | client, credential, budget and address tests | - |
| 16 | Merge and pull requests (done, see "Step 6") | `codehost/requests.go`, `reviews.go`, `state.go` | 925 + 708 | request, review and state tests of `codehost/`; the tests of the review loop, Ship and the count of requests | 15 |
| 17 | Issues and events of a repository (done, see "Step 6") | `codehost/issues.go`, `codehost/events.go`, `open_issues.go` | 1,075 + 1,461 | list, link, message and event tests of `codehost/`, the issue routes and routine tests of the core | 14, 15 |
| 18 | Pipelines, runs of GitHub Actions, the sign-in in Settings (done, see "Step 6") | `codehost/pipelines.go`, `failure.go`, `actions.go`, `status.go` | 233 + 269 | pipeline, run and status tests, the loop and the watch with the real core | 15 |
| 19 | The next step of a Ship, from values (done, see "Ship") | `ship/next.go` | 137 + 185 | the table of the steps in `ship/`, all Ship tests of the core | 13, 16 |

**In parallel.** After step 1 there are four lanes: settings (2, 3), provider (7, 8), types (9) and features
(4, 6, 10, 11, 12). Two builders can move different features at the same time. They meet only in single
lines of `features.go`, the `Manager` struct and the route list. Steps 2 and 7 both change `settings.go`: do 2
first. Do not start 2, 4, 6 or 10 before the open work on the same files is merged.

**Where work can stop with a gain.** After 1: a new feature can start in its own package. After 2: one boolean
needs four files. After 8: 32 interfaces.

## Step 5

Backups stays in the core. No code moved: it needs about 15 methods of the core, and a `Core` of that size is a
second Manager, not a boundary. The Terminal needs 5. Backups uses 54 objects of `internal/web`, and 23 files
use 26 of its own.

| Part | What it needs of the core | Proposal |
|---|---|---|
| Job gate (`beginChange`, `awaitChange`, `holdPromptLocked`, `turnWaitLocked`) | `m.mu`: a job starts only while no Thread works and nothing changes, in one step | Stays: 15 files ask it before they change data, some of them under `m.mu` |
| Job and its progress | The gate, the running count, the stop, an event for all pages | Stays with the gate: they are one state |
| Make a backup | A save of all state, the saved file, the conversations, the versions, the specs repos | Stays: it copies what each other part keeps |
| Restore | The CLI update, the restart, the scratch folder, the bounds of the specs repos | Stays: it replaces the core's data and restarts the service |
| Archive, passphrase, staging | Nothing | Is a package already: `internal/backup` |

The 15 methods: `DataDir`, `Now`, `CopilotHome` and `Threads` are there. `Config`, `SaveState`, `HoldTurns`,
`CanRestore`, `Restart`, `CLIVersion`, `Broadcast`, `UserHome`, `InScratch`, `SpecsBounds` and `RemoteURL` would be
new, and only Backups would use them.

The first table counted the lock: Backups takes `m.mu` mostly for its own state. That is true, but the gate is a
part of this state, and the core reads it under the same lock.

Look at this decision again when one of these is true:

- The specs repos and the scratch folder are packages. Then their three methods are calls of a library.
- The list of methods is clearly shorter. `RemoteURL` is no longer in it since 2026-12-24: `codehost` reads the address of a remote.
- A second feature needs the gate. Then the gate gets its own type in the core, and `HoldTurns` has two users.

## Step 6

All that asks GitLab or GitHub is the library `codehost/` since 2026-12-24. It has no `Core`, no route and no saved state, and it
never takes `m.mu`. The Manager has one `Client`. `Client.Repo` gives the `Repo` that the origin of a folder names, on
either host, and a `Repo` answers the questions. `Client.Repo` only reads the origin. `Repo.Placed` asks glab where that
GitLab is, which can take long: a caller makes its checks of the folder and of the names first.

**Why the decision changed.** Before, this document said that the clients stay: each reader made its own request to an
address in the API of GitLab, so a move of the files gave a face as large as the code. So the base moved first, and then
the readers one after another. Each one now asks for a result, such as the requests of a branch, and the names that only
addresses need are not in the face.

| Measured without tests | Names that the core uses, fields included | Names of the core that it uses |
|---|---|---|
| The files before the change | 142 | 53 |
| The library | 111 | 0 |
| With the runs of GitHub Actions and the status of a sign-in (step 18) | 125: 2 more functions and types, 12 more fields | 0 |
| With all readers (steps 16 to 19), 4,658 lines | 198: 109 functions, types and constants, 89 fields of the answers | 0 |

The three packages `codehost/`, `ship/` and `routines/` took 6,317 lines out of the core (83,422 to 77,105). They have 7,003 lines, and
with the calls the product code grew by 1,418 lines. The files about GitLab, Ship and the routines that stay in the core have 6,049 lines.

| What the library needs | How it gets it |
|---|---|
| The saved hosts, a count for Session stats | Functions in `Options` |
| Git, with the limits and the messages of the core | `Options.Git`: the reading git of the core (`gitText` in `changes.go`) |
| The clock, `gh`, `glab`, the credential helpers, the network | The machine's own. Tests give them in `Options`, so they need no Manager |

| What stays in the core | Why |
|---|---|
| When to ask, for which Thread, and what is saved: the monitor, the watch, the loops, Ship, the routines | They read and change Threads |
| The class of a failed job that no pattern knows (`gitlab_failure.go`) | It asks a model and saves the answer |
| The hosts in Settings (`gitlab_hosts.go`), and which GitLab the page looks at (`glab_status.go`) | They read the settings and the Projects. `Repo.Status` makes all requests of that look and gives the answer of the page |
| When a failed pipeline or run goes back to the agent (`ci_loop.go`) | It reads the Thread and saves the round with the queue. `Repo.Runs` says what the runs of a commit did. The core then asks `Repo.RunFailure` for the logs, only when it can send the round |
| When GitLab is asked again (`gitLabWatch` in `gitlab_watch.go`) | It knows times only and could move. But the watch, the review loop and Ship read and set 5 of its fields: a move of 99 lines needs 16 exported names |
| The marks and the receipts of UAM's own commits (`gitlab_provenance.go`) | They are text, shell commands and git, and ask no host. The core uses each of the parts by itself, so a move makes neither side smaller |
| The plan of the reads of a merge request (`gitlab_requests.go`), the rounds of comments (`review_loop.go`), the steps of a Ship (`ship_step.go`) | They say when to ask and what a Thread does with the answer. They do not know how a host is asked |

The requests followed on the same day. No file of the core calls `gh pr` or `glab mr` for a request or knows the address of a merge
request. A `Repo` gives `Requests`, `Request` (the newest of a
branch), `Review` (with its open comments) and `State` (what decides a merge), on either host. A `Request` does `Merge`, `Update` and
`Green`. GitLab alone has `OpenRequests`, `ReviewAt` and `ChangedRequests`: with them the core plans its reads, because one question is
for all Threads of a project. What holds a request is a `Hold` of the library. Ship translates it to the reason that it saves and shows.

| Measured without tests | Lines in the core | Names that the rest of the core uses | Names of the rest that they use |
|---|---|---|---|
| The four files before the change | 1,518 | 57 | 102 |
| The two that stay | 593 | 16 | 100 |

The core uses 59 more names of the library, of which 29 are fields of `Request`, `Comment` and `State`.

With the last reader these names went from the face: `SafeURL`, `Endpoint`, `Other`, `Below`, `DefaultBranch`, `IssueURL`, `CLI`,
`Commands` and `ErrPage`. The core uses `Repo.Get` with `Ask` only in the tests of the limit, and `ErrNoCLI` only in tests. `Client.GH`
stays for two questions that are no reader's: is the origin a fork, and is `gh` there with a sign-in.

**Issues.** `Client.IssueRepo` gives the repository of a folder when it can have issues, and a `Repo` then lists them, finds the one
that a link names, and reads one to work on it. The last one is an `IssueText`: it gives the name of the Thread, what the Thread keeps, and the words
for the agent. So the core knows little of a project that is not the one of the folder: only Ship puts the saved name of such an issue into its message. The errors are complete sentences for
the page. The core keeps the setting, the folder of the Project, the list that it keeps for a minute, the owner's instruction, and the claim of an issue by a Thread.

**Events.** `Client.Events` answers with the key, the name, the title and the address of each event, and with `Allowed`: a question
if the person who caused it may do that. It takes a kind and a label, because the words of a schedule are of the routines. It takes a folder and not a `Repo`: the
reason why an origin was not read goes to the log.

`Client.mu` guards all that the client remembers. It is held for no request and no program. The only functions of
`Options` that are called under it are `Count` and `Now`: they must be fast and must not use the client. The core can hold `m.mu` for nothing that asks: see "The lock".

Patterns that also read the output of a local command are in `feature`: the counts of a test run (`CountTests`) and the
kind of a failure (`FailureOf`). `codehost/codehosttest` is a GitLab for the tests of the library and of its users.

"Start from an issue" in "Step 11" waited for this library, and its reading is in it now.

## Step 11

Step 11 was started and stopped before code moved: it needs more of the core than this document says. Spec
set-up uses 106 objects of `internal/web`. Agent cards use 39 and charts use 45. The 2,092 lines in the first
table include `specs_shell.go` (712 lines). That file reads shell commands for the git guard, and only the
guards use it, so it stays.

| Part | What it needs of the core | Proposal |
|---|---|---|
| Check of a Thread | The conversation, its operation lock and its generation; it can close the conversation | Stays: it changes a Thread, not a Project |
| Start from an issue | Origin, program, token and limits of the GitLab client: `codehost` has them now | The reading is in that library since 2026-12-24. The claim by a Thread stays |
| Suggestions | One Utility call: daily limit, log, job slot, and the count that a stop waits for | Leaves when the core has one method for such a call |
| Extensions | The specs repo, and the record of the suggestions | Leaves together with the suggestions |
| Set-up | The specs repo, and the answer of `ProjectSpec` | Leaves together with the extensions: they share one lock |

The last three parts are about 970 lines. They need a `Core` of about 12 methods: `Context`, `Now`,
`Settings`, `Project`, `Projects`, `Threads`, `SpecsRepo`, `State`, `OfferSetup`, `ChangeSuggest`,
`RemoteHost` and `AskUtility`. Eleven of them copy a value or do one whole action. `AskUtility` is a new part of
the boundary, and other users of the Utility model can use it too. Decide on it first.

## Routines

Routines leave the core. The first table said that they stay, because they had their own lock already. That was a reason to
move them: the lock order was correct, and only comments kept it. Now the compiler refuses a routine that takes `m.mu`,
and the tests of the schedule, the limits, the runs and the events need no Manager.

Measured on 2026-12-24 (commit `ab25e1be`), type-checked, without the tests: the five files were 1,786 lines. The core used
49 of their objects, and they used 133 of the core. Now the core uses 11 methods of `Feature`, `New`, `EventPoll`, and the
types that these and `Core` name.

| Part | Where |
|---|---|
| The list, its checks and its routes, the timer, the limits, the runs, the events seen, the next runs | `routines/` |
| The Threads of the runs: start, stop, how one is now, its worktrees. The checks of a model and a place | `routine_core.go`, which has the methods of `core` |
| What a repository has: issues, requests, pipelines, and who caused an event | `codehost/events.go`. `core.RepoEvents` puts the schedule in its words |
| The tool with which an agent changes a routine | `uam_routines.go`. It needs the Thread, its mode and a card for the owner |

`routines.Core` has 17 methods. This is more than the Terminal needs (5) and more than the 15 for which Backups stayed. The
number alone does not decide. Backups shares one state with the core: the gate, which 15 files ask under `m.mu`. The routines share
none. Each method is a whole action or one question:

- `StartRun` makes the Thread: the request, its checks, the quota, the worktree, the first message.
- `RunProgress` says how the Thread of a run is. In the same step, under one lock, it fails a Thread whose turn was interrupted,
  and ends a wait for another try that the limit does not allow. Two calls could cut a retry that was sent in between.
- `RunThread` is one value for all other questions about an earlier run.

Three rules came with this feature:

- **A project goes.** `Feature.RemoveProject` runs the write of the core with the lock of the routines held, and forgets them
  after it. So no routine is made or fires for a Project while it goes, and all stay when the write fails.
- **A last check.** The agent's tool gives a `Check` to each change. It runs with the lock of the routines held, takes `m.mu`,
  and must not call the package.
- **Locks before it.** The core calls the feature with `projectMu` or the `op` of a Thread held. So no method that the feature
  calls with its own lock may take these. The comment of `routines.Core` names the four that can.

## Statistics

The calculation of Session stats and the reader of Claude Code's usage are the library `stats/`. It is not a feature:
it has no route, no `Core` and no state. Files go in and numbers come out, so its tests need no Manager. The core
uses four names: `Count`, its `Counts.SaveCache`, `NewClaudeUsage` and `ShellPoll`.

The background scan, the file with the summary, uam's own counts and the configuration stay in
`internal/web/session_stats.go` and `uam_counts.go`: they read the Threads and the settings.

The saved counts of each journal (`session-stats.cache`) name the Go types of the counts. The package is a part of
these names, so the first scan after this change counts each journal again, as after each change of the counts.

## What the proof showed

Step 1 is on this branch. Search works in its package, and its tests run without a Manager. The first design
changed in two places. `Error` moved to `feature`, because a feature must answer with the same JSON as the
core; `internal/web` keeps the name as an alias, so its tests did not change. The route check had to read the
feature packages too. A test that filled `m.searchSlot` is now a test of the search package.

Step 2 was tried on a copy that is not on this branch. The store tests and about 800 tests of `internal/web`
that use settings passed, with 342 fewer lines. That copy also showed the trap in `knownKeys`. Steps 3 to 12
are not tried.

## Shell commands

The reading of a shell command is the library `shell/`: text goes in, and the commands with their words, variables
and folder come out. It runs nothing and reads no file. The folder that a `cd` leads to can need the disk for links, so the
caller gives that function (`cdTarget` in `git_guard.go`). The core uses `Walk`, `Call`, `Literal`, `Plain`,
`IsGitEnv` and `GitScopeEnv`.

The rules of the git guard stay in `git_guard.go`, together with the reading of git's own options: each rule needs its
own part of them. The check of a test command (`turn_evidence.go`) also reads a script, but for its own question, so it
stays too. The check of a Ship is in the library `ship/`.

## Ship

A plain move of the files of Ship gives a large face: the rest of the core used 71 of their names, and they used 275 names of
the core (2,800 lines, measured on 2026-12-24). Most of these lines are about a Thread: the click, the saved record, the
queue, the permission request, the merge. But a part of each file needs only values and git. That part is the library
`ship/`. The core uses 45 names of it, methods included, and its tests need no Manager.

| Part | The core gives | The answer |
|---|---|---|
| Rules (`limits.go`) | `Limits`: the repository, the two branches, the two folders | `Allow`: may this command run without a question |
| Branch (`git.go`, `branch.go`) | A `Git`, made from a function that reads and one that asks origin | `Follow`: the same commit, commits of others, not pushed, left out by the host, or behind |
| Next step (`next.go`) | A `Look`: a copy of the saved record, the request and its state, the time, and if the second model still reads | `Next`: a `Step`, for example wait for the checks or merge. `MergeNow`: merge, wait or ask the owner |
| Review (`review.go`) | Two commits | `Diff`, with the prompt for the model, and the faults in its reply |
| Messages (`message.go`) | Names and texts | What the agent gets |

The library brings commits from origin, but it moves no branch and no file. `shipMove` in the core does that, after
`beginWrite`. It takes the function that runs git, and not `gitRepo`: 33 files of the core use that type. The states of a Ship
and their reasons stay in the core, because the library does not use them.

Before, this document said that the library does not know `store.WebShip`. `Next` reads a copy of it now, because the next step needs
8 of its fields. `Next` changes nothing: `shipStep` in the core does the step and saves the record. The first case that is true
decides, and `TestNext` has a row for each case and for each pair of cases whose order matters. This adds 14 names to the face, of
which 9 are the kinds of a step. For them, one function without a lock says why a Ship waits. What reads or asks something
between two steps stays in the core: the branch, the rounds of comments and of the review come before `Next`, and the
question about changed files comes after it, only when `Next` says `Merge`.

What more than one package needs is in `feature/`: the removal of credentials, the names of files that hold them, the
quoting of lines, the reading of a model's answer, `InDir`, and the mark on a commit.

## Consequences

- The steps move about 7,400 of 76,000 lines and 63 of 1,088 methods. The Manager stays large, but new
  features do not make it larger.
- The compiler does not check rule 3 of the lock. A call to a feature under `m.mu` can stop the service. Nothing
  that runs with `m.mu` held may use `m.features`, over any number of calls.
  `TestLockedFunctionsCallNoFeature` checks this. `alert` is the one exception.
- `core` can become a second Manager. A method stays in it only while a feature's `Core` names it.
