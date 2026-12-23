package web

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/cards"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
)

// uamRouteOps maps each owner write route an agent can also take to the uam
// op ("uam <op>") or host tool that does it, scoped to what the agent may
// touch (its own Thread, the Threads it started, its Project's routines).
var uamRouteOps = map[string][]string{
	"POST /api/message-pairs/{id}/{action}":       {"uam unlink"}, // all other pair actions belong to the owner
	"POST /api/sessions":                          {createTaskToolName},
	"POST /api/projects":                          {addProjectToolName, createTaskToolName},
	"PATCH /api/sessions/{id}":                    {"uam rename", "uam set_budget", approvalTool.Name}, // model, effort, mode and agent stay the owner's
	"POST /api/sessions/{id}/settle":              {"uam settle"},
	"POST /api/sessions/{id}/archive":             {"uam archive"},
	"POST /api/sessions/{id}/chart/pin":           {"uam pin_chart"},
	"DELETE /api/projects/{id}/charts/{chart_id}": {"uam unpin_chart"},
	"POST /api/sessions/{id}/prompt":              {sendToolName},
}

// uamRouteExclusions are the owner write routes no agent op takes, each with
// why.
var uamRouteExclusions = map[string]string{
	"/":                           "static UI files, read only",
	"/api/":                       "unknown API paths answer 404",
	"POST /api/routines/{id}/run": "uses the routine's daily run limit, which the scheduled runs need",
	"POST /api/login":             "sign-in",
	"POST /api/logout":            "sign-out",
	"POST /api/logout/others":     "sign-out",
	"POST /api/access-token":      "replaces the token browsers sign in with",
	"POST /api/viewing":           "the owner's viewing presence",
	"POST /api/read":              "what the owner has read",
	"POST /api/events/watch":      "points the owner's event stream at another Thread",
	"POST /api/fs/dirs":           "makes folders anywhere for the folder picker; agents use their shell",
	"POST /api/push/subscribe":    "browser push subscription",
	"POST /api/push/unsubscribe":  "browser push subscription",
	"PATCH /api/alerts":           "settings, with an address that can hold a secret",
	"POST /api/alerts/test":       "sends the owner's test alert to the outside",
	"POST /api/service/restart":   "restarts uam and every Thread",
	"DELETE /api/service/restart": "cancels a pending uam restart",

	"POST /api/backups":              "copies all of UAM's data and, with a passphrase, its keys; only the owner makes backups",
	"DELETE /api/backups/running":    "the owner's backup or restore",
	"POST /api/backups/upload":       "brings an outside archive in for a restore; only the owner restores",
	"DELETE /api/backups/{id}":       "destroys one of the owner's backups",
	"POST /api/backups/{id}/preview": "tries the owner's passphrase against a backup's keys and tokens",
	"POST /api/backups/{id}/restore": "replaces all of UAM's data and restarts uam; only the owner restores",

	"PATCH /api/projects/{id}":                                          "project settings",
	"DELETE /api/projects/{id}":                                         "destroys a project and its Threads",
	"POST /api/projects/{id}/directories":                               "only the owner can change trusted folders for every Thread in a Project",
	"POST /api/sessions/{id}/directories":                               "only the owner can change a Thread's trusted folders",
	"DELETE /api/sessions/{id}/session-grants":                          "only the owner clears the permissions they granted for the session",
	"POST /api/projects/{id}/icon":                                      "project settings",
	"POST /api/projects/{id}/branch-link/detect":                        "project settings",
	"POST /api/projects/{id}/spec":                                      "the owner's choice not to set up Spec Kit or OpenSpec in a Project",
	"POST /api/sessions/{id}/spec":                                      "the owner's choice to run a Thread through Spec Kit or OpenSpec",
	"POST /api/sessions/{id}/spec/check":                                "reloads a Thread's skills and agents, which change its tools",
	"POST /api/projects/{id}/spec/setup":                                "runs Spec Kit's or OpenSpec's setup command in the Project's folder, which the owner confirms",
	"POST /api/projects/{id}/spec/extensions":                           "installs or removes a Spec Kit extension in the Project's folder, which the owner confirms",
	"POST /api/projects/{id}/spec/suggestions":                          "the owner's choice that a suggested Spec Kit extension is not useful in a Project",
	"POST /api/projects/{id}/spec/issue":                                "reads a GitLab issue with the owner's glab sign-in, for the owner's first spec step",
	"POST /api/projects/{id}/issues/{number}":                           "reads an issue with the owner's gh or glab sign-in, for the Thread the owner starts from it",
	"POST /api/specs-repos":                                             "makes a folder and runs git init in it, for the owner's specs repo",
	"PUT /api/projects/{id}/specs-repo":                                 "the owner's choice of where a Project's specs go, which grants its Threads that folder",
	"POST /api/projects/{id}/previous/{conversation_id}/import":         "imports the owner's provider history",
	"POST /api/projects/{id}/routines":                                  "routines run unattended on a schedule; the owner sets them",
	"PATCH /api/routines/{id}":                                          "routines run unattended on a schedule; the owner sets them",
	"DELETE /api/routines/{id}":                                         "routines run unattended on a schedule; the owner sets them",
	"POST /api/projects/{id}/charts/{chart_id}/refresh":                 "reruns a pinned chart's command without a permission request",
	"POST /api/worktrees/remove":                                        "destroys worktrees, which can hold unsaved work",
	"POST /api/worktrees/clean":                                         "the owner's click; the same clean-up runs every hour",
	"POST /api/worktrees/remote-notice":                                 "says that a person has a page with the notice open, or closed it; only the page knows",
	"POST /api/worktrees/branch/remove":                                 "deletes a branch whose work may be nowhere else",
	"POST /api/projects/{id}/terminal/run":                              "the owner's terminal, behind Settings → Terminal; agents use their shell",
	"POST /api/projects/{id}/terminal/cancel":                           "the owner's terminal, behind Settings → Terminal; agents use their shell",
	"DELETE /api/sessions/{id}/artifacts/{artifact}":                    "deletes what the owner was shown; uam_publish adds versions and keeps the last ones",
	"DELETE /api/sessions/{id}/artifacts/{artifact}/versions/{version}": "deletes what the owner was shown; uam_publish adds versions and keeps the last ones",

	"PATCH /api/settings":                                       "settings",
	"POST /api/settings/custom-models/test-decision":            "settings, with provider keys",
	"POST /api/settings/custom-models/discover":                 "settings, with provider keys",
	"POST /api/sessions/{id}/mcp/reconnect":                     "a Thread's MCP servers, which change its tools",
	"POST /api/sessions/{id}/mcp/servers/{name}/enable":         "a Thread's MCP servers, which change its tools",
	"POST /api/sessions/{id}/mcp/servers/{name}/disable":        "a Thread's MCP servers, which change its tools",
	"POST /api/sessions/{id}/mcp/servers/{name}/restart":        "a Thread's MCP servers, which change its tools",
	"POST /api/sessions/{id}/mcp/servers/{name}/sign-in":        "sign-in",
	"POST /api/sessions/{id}/mcp/servers/{name}/sign-in/finish": "sign-in",

	"POST /api/providers/{provider}/account/sign-in":  "sign-in",
	"POST /api/providers/{provider}/account/device":   "sign-in",
	"DELETE /api/providers/{provider}/account/device": "sign-in",
	"DELETE /api/providers/{provider}/account/link":   "sign-in",
	"POST /api/providers/{provider}/account/sign-out": "sign-out",
	"POST /api/providers/{provider}/cli/update":       "installs the provider CLI every Thread runs",
	"POST /api/providers/{provider}/cli/restart":      "restarts the provider CLI every Thread runs",

	"DELETE /api/sessions/{id}":                                 "destroys a Thread's record",
	"POST /api/sessions/{id}/reopen":                            "brings back a Thread the owner put away",
	"POST /api/sessions/{id}/unarchive":                         "brings back a Thread the owner put away",
	"POST /api/sessions/{id}/close":                             "the owner's stop of a Thread's conversation",
	"POST /api/sessions/{id}/cancel":                            "the owner's stop of a turn",
	"POST /api/settle-check":                                    "the owner's request for settle suggestions, a Utility model call",
	"POST /api/sessions/{id}/settle-check":                      "the owner's request for settle suggestions, a Utility model call",
	"POST /api/sessions/{id}/pin":                               "the owner's sidebar order",
	"POST /api/sessions/{id}/unpin":                             "the owner's sidebar order",
	"POST /api/sessions/{id}/settle-suggestions/on":             "the owner's choice of which Threads UAM suggests settling",
	"POST /api/sessions/{id}/settle-suggestions/off":            "the owner's choice of which Threads UAM suggests settling",
	"POST /api/sessions/{id}/subagents/{agent_id}/cancel":       "the owner's stop of a subagent",
	"POST /api/sessions/{id}/background-tasks/{task_id}/cancel": "the owner's stop of a background task",
	"POST /api/sessions/{id}/command":                           "slash commands change the Thread's mode, model and session",
	"POST /api/sessions/{id}/interactions/{iid}":                "answers a permission request or question to the owner",
	"POST /api/sessions/{id}/surface/action":                    "the owner's answer to a uam_surface card",
	"POST /api/sessions/{id}/queue/resume":                      "the owner's prompt queue",
	"POST /api/sessions/{id}/queue/clear":                       "the owner's prompt queue",
	"DELETE /api/sessions/{id}/queue/{request_id}":              "the owner's prompt queue",
	"PUT /api/sessions/{id}/queue/{request_id}":                 "the owner's prompt queue",
	"POST /api/sessions/{id}/queue/{request_id}/steer":          "the owner's prompt queue",
	"POST /api/sessions/{id}/attachments":                       "uploads",
	"POST /api/sessions/{id}/file-grants":                       "shares files outside sign-in",
	"DELETE /api/sessions/{id}/file-grants/{grant_id}":          "shares files outside sign-in",
	"POST /api/sessions/{id}/files/resolve":                     "a read in a POST body; agents read files directly",
	"POST /api/sessions/{id}/changes/revert":                    "discards work; agents use their own git and edit tools",
	"POST /api/sessions/{id}/git/init":                          "agents use git in their shell",
	"POST /api/sessions/{id}/git/branch":                        "agents use git in their shell",
	"POST /api/sessions/{id}/aside":                             "the owner's side question to a Utility model",
	"POST /api/sessions/{id}/suggestions":                       "the owner's composer suggestions",
	"POST /api/sessions/{id}/ship":                              "the owner's click is the permission to push and merge",
	"POST /api/sessions/{id}/ship/stop":                         "ends what the owner's click started",
	"POST /api/sessions/{id}/title":                             "starts a Utility model run the owner pays for; agents rename",
	"POST /api/sessions/{id}/rerun":                             "rewrites the owner's conversation",
	"POST /api/sessions/{id}/fork":                              "rewrites the owner's conversation",
	"POST /api/sessions/{id}/fork/dismiss":                      "rewrites the owner's conversation",
	"POST /api/sessions/{id}/rewind":                            "rewrites the owner's conversation",
	"POST /api/sessions/{id}/rewind/reconcile":                  "rewrites the owner's conversation",
	"POST /api/sessions/{id}/rewind/release":                    "rewrites the owner's conversation",
	"POST /api/sessions/{id}/resend":                            "rewrites the owner's conversation",
	"POST /api/sessions/{id}/gitlab/refresh":                    "asks GitLab with the owner's glab sign-in; the pipeline op reads the cache",
	"POST /api/sessions/{id}/gitlab/investigate":                "starts a Utility model run the owner pays for",
}

// registeredRoutes reads every route pattern that the non-test files of this
// package and of the feature packages below it register with a ServeMux's
// Handle or HandleFunc: string literals, string constants, and
// concatenations of the two.
func registeredRoutes(t *testing.T) []string {
	t.Helper()
	below, err := filepath.Glob("*/*.go")
	if err != nil {
		t.Fatal(err)
	}
	dirs := map[string]bool{".": true}
	for _, path := range below {
		dirs[filepath.Dir(path)] = true
	}
	var routes []string
	for dir := range dirs {
		routes = append(routes, packageRoutes(t, dir)...)
	}
	return routes
}

func packageRoutes(t *testing.T, dir string) []string {
	t.Helper()
	fset := token.NewFileSet()
	var files []*ast.File
	paths, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		src, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		f, err := parser.ParseFile(fset, path, src, 0)
		if err != nil {
			t.Fatal(err)
		}
		files = append(files, f)
	}
	consts := map[string]ast.Expr{}
	for _, f := range files {
		for _, decl := range f.Decls {
			if gen, ok := decl.(*ast.GenDecl); ok && gen.Tok == token.CONST {
				for _, spec := range gen.Specs {
					vs := spec.(*ast.ValueSpec)
					for i, name := range vs.Names {
						if i < len(vs.Values) {
							consts[name.Name] = vs.Values[i]
						}
					}
				}
			}
		}
	}
	var str func(ast.Expr) (string, bool)
	str = func(e ast.Expr) (string, bool) {
		switch e := e.(type) {
		case *ast.BasicLit:
			if e.Kind == token.STRING {
				s, err := strconv.Unquote(e.Value)
				return s, err == nil
			}
		case *ast.Ident:
			if v, ok := consts[e.Name]; ok {
				return str(v)
			}
		case *ast.BinaryExpr:
			if e.Op == token.ADD {
				a, ok := str(e.X)
				b, ok2 := str(e.Y)
				return a + b, ok && ok2
			}
		case *ast.ParenExpr:
			return str(e.X)
		}
		return "", false
	}
	var routes []string
	for _, f := range files {
		ast.Inspect(f, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok || len(call.Args) != 2 {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || sel.Sel.Name != "HandleFunc" && sel.Sel.Name != "Handle" {
				return true
			}
			pattern, ok := str(call.Args[0])
			if !ok {
				t.Errorf("%s: route pattern is not a string constant", fset.Position(call.Pos()))
				return true
			}
			routes = append(routes, pattern)
			return true
		})
	}
	return routes
}

// Every owner write route either has an agent op or is excluded with a
// reason, so a new route cannot quietly leave agents behind.
func TestEveryOwnerWriteRouteHasAnAgentOpOrAReason(t *testing.T) {
	t.Parallel()
	routes := registeredRoutes(t)
	// One of this package, one built elsewhere in it, one of a feature package.
	if !slices.Contains(routes, "PATCH /api/sessions/{id}") || !slices.Contains(routes, "POST /api/sessions/{id}/chart/pin") || !slices.Contains(routes, "GET /api/search") {
		t.Fatalf("route scan missed known routes: %q", routes)
	}
	tools := map[string]bool{}
	for _, tool := range []agentapi.HostTool{createTaskTool, addProjectTool, approvalTool, sendTool, charts.Tool, publishTool, cards.Tool, uamTool} {
		tools[tool.Name] = true
	}
	seen := map[string]bool{}
	for _, route := range routes {
		seen[route] = true
		method, _, found := strings.Cut(route, " ")
		if found && (method == "GET" || method == "HEAD") {
			continue
		}
		ops, mapped := uamRouteOps[route]
		reason, excluded := uamRouteExclusions[route]
		switch {
		case mapped && excluded:
			t.Errorf("%s has an agent op and an exclusion", route)
		case !mapped && !excluded:
			t.Errorf("%s is an owner write route with neither a uam op (uamRouteOps) nor a reason in uamRouteExclusions", route)
		case excluded && strings.TrimSpace(reason) == "":
			t.Errorf("%s is excluded without a reason", route)
		}
		for _, op := range ops {
			name, isOp := strings.CutPrefix(op, "uam ")
			if isOp && uamShapes[name] == "" || !isOp && !tools[op] {
				t.Errorf("%s maps to %q, which is no uam op or host tool", route, op)
			}
		}
	}
	for route := range uamRouteOps {
		if !seen[route] {
			t.Errorf("uamRouteOps lists %s, which is not registered", route)
		}
	}
	for route := range uamRouteExclusions {
		if !seen[route] {
			t.Errorf("uamRouteExclusions lists %s, which is not registered", route)
		}
	}
}
