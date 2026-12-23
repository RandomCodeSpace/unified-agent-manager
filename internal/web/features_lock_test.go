package web

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// The Manager calls no feature while it holds mu (docs/adr/0008-feature-packages.md,
// "The lock"): a feature may call the core, which takes mu. So no function
// whose name ends in Locked may use m.features, nor call a function that does.
// alert is the one exception, for the order of the notices.
func TestLockedFunctionsCallNoFeature(t *testing.T) {
	t.Parallel()
	paths, err := filepath.Glob("*.go")
	noErr(t, err)
	var files []*ast.File
	for _, path := range paths {
		if !strings.HasSuffix(path, "_test.go") {
			file, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
			noErr(t, err)
			files = append(files, file)
		}
	}
	users, wrong := featureUse(files)
	for _, w := range wrong {
		t.Error(w)
	}
	for _, name := range []string{"alert", "chartCall", "UpdateSettings", "shutdown"} {
		if !slices.Contains(users, name) {
			t.Errorf("%s does not count as a user of the features: %q", name, users)
		}
	}

	// The check itself sees a use and a call, and leaves a call for later alone.
	file, err := parser.ParseFile(token.NewFileSet(), "x.go", `package x
func (m *M) alert() { m.features.alerts.Notify() }
func (m *M) helper() { m.features.charts.Call() }
func (m *M) usesLocked() { m.features.charts.Call() }
func (m *M) callsLocked() { m.helper() }
func (m *M) defersLocked() { defer func() { m.helper() }() }
func (m *M) laterLocked() tool { go m.helper(); return tool{call: func() { m.helper() }} }
func (m *M) noticeLocked() { m.alert() }
func (m *M) free() { m.helper(); m.features.charts.Call() }`, 0)
	noErr(t, err)
	if _, wrong := featureUse([]*ast.File{file}); !slices.Equal(wrong, []string{
		"callsLocked calls helper, which uses the features", "defersLocked calls helper, which uses the features", "usesLocked uses the features",
	}) {
		t.Errorf("the check found %q", wrong)
	}
}

// featureUse is the functions of files that use the features, and what breaks
// the rule of the lock.
func featureUse(files []*ast.File) (users, wrong []string) {
	uses, calls := map[string]bool{}, map[string]map[string]bool{}
	for _, file := range files {
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Body == nil {
				continue
			}
			name := fn.Name.Name
			ast.Inspect(fn.Body, func(n ast.Node) bool {
				sel, ok := n.(*ast.SelectorExpr)
				uses[name] = uses[name] || ok && sel.Sel.Name == "features"
				return true
			})
			called := map[string]bool{}
			var visit func(n ast.Node) bool
			visit = func(n ast.Node) bool {
				switch n := n.(type) {
				case *ast.GoStmt, *ast.FuncLit:
					return false // It runs later, without the caller's lock.
				case *ast.CallExpr:
					switch f := n.Fun.(type) {
					case *ast.SelectorExpr:
						called[f.Sel.Name] = true
					case *ast.Ident:
						called[f.Name] = true
					case *ast.FuncLit: // called here
						ast.Inspect(f.Body, visit)
					}
				}
				return true
			}
			ast.Inspect(fn.Body, visit)
			calls[name] = called
		}
	}
	for _, name := range slices.Sorted(maps.Keys(calls)) {
		if uses[name] {
			users = append(users, name)
		}
		if !strings.HasSuffix(name, "Locked") {
			continue
		}
		if uses[name] {
			wrong = append(wrong, name+" uses the features")
		}
		for _, callee := range slices.Sorted(maps.Keys(calls[name])) {
			if uses[callee] && callee != "alert" {
				wrong = append(wrong, fmt.Sprintf("%s calls %s, which uses the features", name, callee))
			}
		}
	}
	return users, wrong
}
