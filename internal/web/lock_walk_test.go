//go:build !race

package web

import (
	"cmp"
	"fmt"
	"go/ast"
	"go/build"
	"go/parser"
	"go/token"
	"go/types"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

const modulePath = "github.com/RandomCodeSpace/unified-agent-manager/"

// lockState is where a line can run: with Manager.mu held, without it, or, by
// different ways through the function, both. 0 is a line that nothing reaches.
type lockState uint8

const (
	muFree lockState = 1 << iota
	muHeld
)

// lockWalk goes through the source as it runs, and knows at each call whether
// Manager.mu is held: from the Lock to the Unlock, with defer, on each branch,
// and in all that is called there, over any number of steps and in any package
// of UAM. What a go statement starts, and a function value that is kept for
// later, begins without mu. It does not see what is behind a call through an
// interface, nor a method of a package that is neither UAM's nor Go's, and it
// takes each defer of a function as one that every way reaches.
type lockWalk struct {
	fset     *token.FileSet
	packages map[string]*types.Package
	info     *types.Info
	// decls are the functions of UAM, and values those that a variable or a field
	// can have.
	decls  map[*types.Func]*ast.FuncDecl
	values map[types.Object][]ast.Expr
	done   map[lockVisit]*lockResult
	// steps are the functions from the one that takes mu to the one at hand.
	steps []string
	held  []heldUse
}

// heldUse is a call with mu held, or a use of Manager.features: what is the full
// name of the function, or "features".
type heldUse struct {
	at, what string
	steps    []string
}

func (h heldUse) String() string {
	return fmt.Sprintf("%s: %s: %s", h.at, strings.Join(h.steps, " > "), h.what)
}

type lockVisit struct {
	fn   ast.Node
	from lockState
}

// lockResult is what a function does to its caller: mu at its end, and at its
// calls of the function values the caller gave it.
type lockResult struct {
	end    lockState
	exits  lockState
	defers []*ast.CallExpr
	params map[types.Object]lockState
	frames []*lockFrame
}

// lockFrame is a loop, a switch or a select around a line, with mu where break
// and continue leave it.
type lockFrame struct {
	label       string
	loop        bool
	left, again lockState
}

func newLockWalk() *lockWalk {
	return &lockWalk{
		fset: token.NewFileSet(), packages: map[string]*types.Package{"unsafe": types.Unsafe},
		info:  &types.Info{Types: map[ast.Expr]types.TypeAndValue{}, Defs: map[*ast.Ident]types.Object{}, Uses: map[*ast.Ident]types.Object{}, Selections: map[*ast.SelectorExpr]*types.Selection{}},
		decls: map[*types.Func]*ast.FuncDecl{}, values: map[types.Object][]ast.Expr{}, done: map[lockVisit]*lockResult{},
	}
}

// Import reads a package from its source: the go command would compile it once
// more. A package that is neither UAM's nor Go's stays empty.
func (w *lockWalk) Import(path string) (*types.Package, error) {
	if p := w.packages[path]; p != nil {
		return p, nil
	}
	here, own := strings.CutPrefix(path, modulePath)
	dir := filepath.Join("..", "..", here)
	if !own {
		dir = filepath.Join(build.Default.GOROOT, "src", path)
	}
	ctx := build.Default
	ctx.CgoEnabled = false
	found, err := ctx.ImportDir(dir, 0)
	if err != nil && !own {
		dir = filepath.Join(build.Default.GOROOT, "src", "vendor", path)
		found, err = ctx.ImportDir(dir, 0)
	}
	if err != nil {
		p := types.NewPackage(path, filepath.Base(path))
		p.MarkComplete()
		w.packages[path] = p
		return p, nil
	}
	var files []*ast.File
	for _, name := range found.GoFiles {
		file, err := parser.ParseFile(w.fset, filepath.Join(dir, name), nil, parser.SkipObjectResolution)
		if err != nil {
			return nil, err
		}
		files = append(files, file)
	}
	return w.check(path, files, own), nil
}

// check adds the package path of files, with its functions when it is UAM's.
// What an empty package leaves unknown is no error.
func (w *lockWalk) check(path string, files []*ast.File, own bool) *types.Package {
	conf := types.Config{Importer: w, IgnoreFuncBodies: !own, FakeImportC: true, Error: func(error) {}}
	info := w.info
	if !own {
		info = nil
	}
	p, _ := conf.Check(path, w.fset, files, info)
	w.packages[path] = p
	if !own || path == modulePath+"internal/log" { // The calls of the log are what counts.
		return p
	}
	for _, file := range files {
		ast.Inspect(file, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.FuncDecl:
				if fn, ok := w.info.Defs[n.Name].(*types.Func); ok && n.Body != nil {
					w.decls[fn] = n
				}
			case *ast.AssignStmt:
				w.bind(n.Lhs, n.Rhs)
			case *ast.ValueSpec:
				names := make([]ast.Expr, len(n.Names))
				for i, name := range n.Names {
					names[i] = name
				}
				w.bind(names, n.Values)
			case *ast.KeyValueExpr:
				w.bind([]ast.Expr{n.Key}, []ast.Expr{n.Value})
			}
			return true
		})
	}
	return p
}

// bind notes the functions among values that names get.
func (w *lockWalk) bind(names, values []ast.Expr) {
	for i, name := range names {
		v, _ := w.object(name).(*types.Var)
		if v == nil || !isFunc(v) {
			continue
		}
		if len(values) > 0 {
			w.values[v] = append(w.values[v], values[min(i, len(values)-1)])
		}
	}
}

func isFunc(v *types.Var) bool {
	_, ok := v.Type().Underlying().(*types.Signature)
	return ok
}

// object is what e names: a function, a variable or a field.
func (w *lockWalk) object(e ast.Expr) types.Object {
	switch e := ast.Unparen(e).(type) {
	case *ast.Ident:
		return cmp.Or(w.info.Uses[e], w.info.Defs[e])
	case *ast.SelectorExpr:
		return w.info.Uses[e.Sel]
	case *ast.IndexExpr:
		return w.object(e.X)
	case *ast.IndexListExpr:
		return w.object(e.X)
	}
	return nil
}

// name is the full name of the function that fun calls, "" for a function value.
func (w *lockWalk) name(fun ast.Expr) string {
	if fn, ok := w.object(fun).(*types.Func); ok {
		return fn.FullName()
	}
	if sel, ok := ast.Unparen(fun).(*ast.SelectorExpr); ok { // of an empty package
		if id, ok := sel.X.(*ast.Ident); ok {
			if p, ok := w.info.Uses[id].(*types.PkgName); ok {
				return p.Imported().Path() + "." + sel.Sel.Name
			}
		}
	}
	return ""
}

func (w *lockWalk) note(at token.Pos, what string) {
	pos := w.fset.Position(at)
	w.held = append(w.held, heldUse{fmt.Sprintf("%s:%d", filepath.Base(pos.Filename), pos.Line), what, w.steps})
}

// all goes through each function of the package path and gives back what runs
// with mu held. A function whose name ends in Locked has the locks its callers
// have, so one that needs another lock is no special case. One that nothing
// calls by its name has mu.
func (w *lockWalk) all(path string) []heldUse {
	var fns []*types.Func
	for fn := range w.decls {
		if fn.Pkg().Path() == path {
			fns = append(fns, fn)
		}
	}
	slices.SortFunc(fns, func(a, b *types.Func) int { return cmp.Compare(a.Pos(), b.Pos()) })
	locked := func(fn *types.Func) bool { return strings.HasSuffix(fn.Name(), "Locked") }
	for _, fn := range fns {
		if !locked(fn) {
			w.function(w.decls[fn], muFree)
		}
		ast.Inspect(w.decls[fn].Body, func(n ast.Node) bool {
			if lit, ok := n.(*ast.FuncLit); ok {
				w.steps = []string{fn.Name()}
				w.function(lit, muFree)
			}
			return true
		})
	}
	for _, fn := range fns {
		if decl := w.decls[fn]; locked(fn) && w.done[lockVisit{decl, muFree}] == nil && w.done[lockVisit{decl, muHeld}] == nil {
			w.steps = nil
			w.function(decl, muHeld)
		}
	}
	return w.held
}

// function goes through fn, a FuncDecl or a FuncLit that is called with mu as in
// from.
func (w *lockWalk) function(fn ast.Node, from lockState) lockResult {
	out := lockResult{params: map[types.Object]lockState{}}
	for _, one := range []lockState{muFree, muHeld} {
		if from&one == 0 {
			continue
		}
		visit := lockVisit{fn, one}
		r := w.done[visit]
		if r == nil {
			r = &lockResult{end: one, params: map[types.Object]lockState{}}
			w.done[visit] = r
			var body *ast.BlockStmt
			before := w.steps
			switch fn := fn.(type) {
			case *ast.FuncDecl:
				if one == muFree {
					w.steps = nil
				}
				w.steps = append(slices.Clone(w.steps), fn.Name.Name)
				body = fn.Body
			case *ast.FuncLit:
				body = fn.Body
			}
			st := r.exits | w.block(r, body.List, one)
			st |= r.exits
			for _, call := range slices.Backward(r.defers) {
				st = w.called(r, call, st)
			}
			r.end = st
			w.steps = before
		}
		out.end |= r.end
		for p, st := range r.params {
			out.params[p] |= st
		}
	}
	return out
}

func (w *lockWalk) block(r *lockResult, list []ast.Stmt, st lockState) lockState {
	for _, s := range list {
		st = w.stmt(r, s, "", st)
	}
	return st
}

func (w *lockWalk) stmt(r *lockResult, s ast.Stmt, label string, st lockState) lockState {
	if st == 0 {
		return 0
	}
	switch s := s.(type) {
	case nil:
	case *ast.BlockStmt:
		return w.block(r, s.List, st)
	case *ast.LabeledStmt:
		return w.stmt(r, s.Stmt, s.Label.Name, st)
	case *ast.ReturnStmt:
		for _, e := range s.Results {
			st = w.expr(r, e, st)
		}
		r.exits |= st
		return 0
	case *ast.BranchStmt:
		for _, f := range slices.Backward(r.frames) {
			switch {
			case s.Label != nil && s.Label.Name != f.label, s.Tok == token.CONTINUE && !f.loop:
				continue
			case s.Tok == token.CONTINUE:
				f.again |= st
			default:
				f.left |= st
			}
			break
		}
		if s.Tok == token.FALLTHROUGH {
			return st
		}
		return 0
	case *ast.DeferStmt:
		st = w.arguments(r, s.Call, st)
		r.defers = append(r.defers, s.Call)
	case *ast.GoStmt:
		return w.arguments(r, s.Call, st)
	case *ast.IfStmt:
		st = w.stmt(r, s.Init, "", st)
		st = w.expr(r, s.Cond, st)
		if cond, ok := s.Cond.(*ast.BinaryExpr); ok && st == muFree|muHeld && cond.Op == token.NEQ && types.ExprString(cond) == "err != nil" {
			// lockSessionOp comes back with mu, or with an error.
			failed := w.block(r, s.Body.List, muFree)
			if s.Else == nil {
				return failed | muHeld
			}
			return failed | w.stmt(r, s.Else, "", muHeld)
		}
		yes := w.block(r, s.Body.List, st)
		if s.Else == nil {
			return yes | st
		}
		return yes | w.stmt(r, s.Else, "", st)
	case *ast.ForStmt:
		st = w.stmt(r, s.Init, "", st)
		return w.loop(r, label, st, s.Cond == nil, func(st lockState) lockState {
			if s.Cond != nil {
				st = w.expr(r, s.Cond, st)
			}
			return st
		}, s.Body, s.Post)
	case *ast.RangeStmt:
		st = w.expr(r, s.X, st)
		return w.loop(r, label, st, false, func(st lockState) lockState { return st }, s.Body, nil)
	case *ast.SwitchStmt:
		st = w.stmt(r, s.Init, "", st)
		if s.Tag != nil {
			st = w.expr(r, s.Tag, st)
		}
		return w.cases(r, label, s.Body, st)
	case *ast.TypeSwitchStmt:
		st = w.stmt(r, s.Init, "", st)
		return w.cases(r, label, s.Body, w.stmt(r, s.Assign, "", st))
	case *ast.SelectStmt:
		return w.cases(r, label, s.Body, st)
	default:
		return w.expr(r, s, st)
	}
	return st
}

// loop goes twice through a loop: the second time as the first one left mu.
func (w *lockWalk) loop(r *lockResult, label string, st lockState, endless bool, cond func(lockState) lockState, body *ast.BlockStmt, post ast.Stmt) lockState {
	f := &lockFrame{label: label, loop: true}
	r.frames = append(r.frames, f)
	for range 2 {
		st |= cond(st)
		st |= w.stmt(r, post, "", w.block(r, body.List, st)|f.again)
	}
	r.frames = r.frames[:len(r.frames)-1]
	if endless {
		return f.left
	}
	return st | f.left
}

func (w *lockWalk) cases(r *lockResult, label string, body *ast.BlockStmt, st lockState) lockState {
	f := &lockFrame{label: label}
	r.frames = append(r.frames, f)
	var out, through lockState
	whole := false
	for _, c := range body.List {
		in, list := st, []ast.Stmt(nil)
		switch c := c.(type) {
		case *ast.CaseClause:
			whole = whole || c.List == nil
			for _, e := range c.List {
				in = w.expr(r, e, in)
			}
			list = c.Body
		case *ast.CommClause:
			whole = true // A select waits until one of them runs.
			in, list = w.stmt(r, c.Comm, "", in), c.Body
		}
		end := w.block(r, list, in|through)
		through = 0
		if n := len(list); n > 0 {
			if b, ok := list[n-1].(*ast.BranchStmt); ok && b.Tok == token.FALLTHROUGH {
				through = end
			}
		}
		out |= end
	}
	r.frames = r.frames[:len(r.frames)-1]
	if !whole {
		out |= st
	}
	return out | f.left
}

// expr goes through the calls in n, in their order.
func (w *lockWalk) expr(r *lockResult, n ast.Node, st lockState) lockState {
	ast.Inspect(n, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.FuncLit:
			return false
		case *ast.CallExpr:
			st = w.called(r, n, w.arguments(r, n, st))
			return false
		case *ast.SelectorExpr:
			if st&muHeld != 0 && w.ofManager(w.info.Uses[n.Sel], "features") {
				w.note(n.Pos(), "features")
			}
		}
		return true
	})
	return st
}

func (w *lockWalk) arguments(r *lockResult, call *ast.CallExpr, st lockState) lockState {
	st = w.expr(r, call.Fun, st)
	for _, a := range call.Args {
		st = w.expr(r, a, st)
	}
	return st
}

// called runs call with mu as in st, after its arguments.
func (w *lockWalk) called(r *lockResult, call *ast.CallExpr, st lockState) lockState {
	if st == 0 || w.info.Types[call.Fun].IsType() {
		return st
	}
	if sel, ok := ast.Unparen(call.Fun).(*ast.SelectorExpr); ok {
		switch mu := w.ofManager(w.object(sel.X), "mu"); {
		case mu && sel.Sel.Name == "Lock":
			return muHeld
		case mu && sel.Sel.Name == "Unlock":
			return muFree
		}
	}
	callee := w.object(call.Fun)
	if b, ok := callee.(*types.Builtin); ok && b.Name() == "panic" {
		return 0
	}
	if st&muHeld != 0 {
		w.note(call.Pos(), w.name(call.Fun))
	}
	fn, ok := callee.(*types.Func)
	if !ok {
		return w.value(r, call.Fun, st)
	}
	decl := w.decls[fn.Origin()]
	if decl == nil {
		if callsNow.MatchString(fn.FullName()) {
			for _, a := range call.Args {
				w.value(r, a, st)
			}
		}
		return st
	}
	res := w.function(decl, st)
	i := 0
	for _, field := range decl.Type.Params.List {
		for _, name := range field.Names {
			if in := res.params[w.info.Defs[name]]; in != 0 && i < len(call.Args) {
				w.value(r, call.Args[i], in)
			}
			i++
		}
	}
	return res.end
}

// value runs the function that e is, when the source tells which.
func (w *lockWalk) value(r *lockResult, e ast.Expr, st lockState) lockState {
	e = ast.Unparen(e)
	if lit, ok := e.(*ast.FuncLit); ok {
		res := w.function(lit, st)
		for p, st := range res.params {
			r.params[p] |= st
		}
		return res.end
	}
	if call, ok := e.(*ast.CallExpr); ok {
		// The function that another one gave back.
		if fn, ok := w.object(call.Fun).(*types.Func); ok && w.decls[fn.Origin()] != nil {
			end := lockState(0)
			ast.Inspect(w.decls[fn.Origin()].Body, func(n ast.Node) bool {
				if ret, ok := n.(*ast.ReturnStmt); ok {
					for _, e := range ret.Results {
						if lit, ok := e.(*ast.FuncLit); ok {
							end |= w.function(lit, st).end
						}
					}
				}
				_, lit := n.(*ast.FuncLit)
				return !lit
			})
			return cmp.Or(end, st)
		}
	}
	switch o := w.object(e).(type) {
	case *types.Func:
		if decl := w.decls[o.Origin()]; decl != nil {
			return w.function(decl, st).end
		}
		if st&muHeld != 0 {
			w.note(e.Pos(), o.FullName())
		}
	case *types.Var:
		if len(w.values[o]) == 0 {
			r.params[o] |= st
			return st
		}
		var end lockState
		for _, v := range w.values[o] {
			if x := w.object(v); x != nil && x == types.Object(o) {
				continue
			}
			end |= w.value(r, v, st)
		}
		return cmp.Or(end, st)
	}
	return st
}

// callsNow are the functions of Go that call a function they are given at once.
var callsNow = regexp.MustCompile(`^((slices|maps|sort|strings|bytes)\.|\(\*sync\.(Once\)\.Do|Map\)\.Range)$)`)

// ofManager reports whether o is the field name of Manager.
func (w *lockWalk) ofManager(o types.Object, name string) bool {
	v, ok := o.(*types.Var)
	if !ok || !v.IsField() || v.Name() != name {
		return false
	}
	m := v.Pkg().Scope().Lookup("Manager")
	if m == nil {
		return false
	}
	field, _, _ := types.LookupFieldOrMethod(m.Type(), true, v.Pkg(), name)
	return field == o
}

// The walk knows the ways that Go code can go with the lock, and what comes
// after it.
func TestLockWalk(t *testing.T) {
	t.Parallel()
	const head = `package x
import ("os"; "slices"; "sync")
type notices struct{}
func (notices) Notify() {}
type M struct{}
type Manager struct { mu sync.Mutex; other sync.Mutex; features struct{ alerts notices }; hook func(); all []int; file *os.File }
func (m *Manager) one() { m.two() }
func (m *Manager) two() { os.Remove("a") }
func (m *Manager) lock() error { m.mu.Lock(); if m.all == nil { m.mu.Unlock(); return os.ErrInvalid }; return nil }
func (m *Manager) with(do func()) { m.mu.Lock(); do(); m.mu.Unlock() }
func (m *Manager) later(do func()) { m.mu.Lock(); go do(); m.hook = do; m.mu.Unlock() }
func (m *Manager) undo() func() { return func() { m.two() } }
`
	const found, none = "os.Remove", ""
	read := newLockWalk()
	for _, path := range []string{"os", "slices", "sync"} {
		_, err := read.Import(path)
		noErr(t, err)
	}
	for body, want := range map[string]string{
		`func (m *Manager) a() { m.mu.Lock(); m.one(); m.mu.Unlock() }`:                                                       found,
		`func (m *Manager) a() { m.mu.Lock(); m.mu.Unlock(); m.one() }`:                                                       none,
		`func (m *Manager) a() { m.other.Lock(); m.one(); m.other.Unlock() }`:                                                 none,
		`func (m *Manager) a() { m.mu.Lock(); defer m.mu.Unlock(); m.one() }`:                                                 found,
		`func (m *Manager) a() { m.mu.Lock(); defer m.mu.Unlock(); defer m.one() }`:                                           found,
		`func (m *Manager) a() { defer m.one(); m.mu.Lock(); defer m.mu.Unlock() }`:                                           none,
		`func (m *Manager) a() { m.mu.Lock(); if m.all == nil { m.mu.Unlock(); m.one(); return }; m.mu.Unlock() }`:            none,
		`func (m *Manager) a() { m.mu.Lock(); if m.all == nil { m.mu.Unlock() }; m.one() }`:                                   found,
		`func (m *Manager) a() { for range m.all { m.one(); m.mu.Lock() } }`:                                                  found,
		`func (m *Manager) a() { for { m.mu.Lock(); if m.all == nil { break }; m.mu.Unlock() }; m.one() }`:                    found,
		`func (m *Manager) a() { for { m.mu.Lock(); m.mu.Unlock(); if m.all == nil { break } }; m.one() }`:                    none,
		`func (m *Manager) a() { m.mu.Lock(); switch { case m.all == nil: m.mu.Unlock(); default: m.mu.Unlock() }; m.one() }`: none,
		`func (m *Manager) a() { m.mu.Lock(); switch { case m.all == nil: m.mu.Unlock() }; m.one() }`:                         found,
		`func (m *Manager) a() { if err := m.lock(); err != nil { m.one(); return }; m.mu.Unlock() }`:                         none,
		`func (m *Manager) a() { if err := m.lock(); err != nil { return }; m.one(); m.mu.Unlock() }`:                         found,
		`func (m *Manager) a() { if err := m.lock(); err != nil { return } else { m.one() }; m.mu.Unlock() }`:                 found,
		`func (m *Manager) a() { m.mu.Lock(); go m.one(); m.mu.Unlock() }`:                                                    none,
		`func (m *Manager) a() { go func() { m.mu.Lock(); defer m.mu.Unlock(); m.one() }() }`:                                 found,
		`func (m *Manager) a() { m.with(func() { m.one() }) }`:                                                                found,
		`func (m *Manager) a() { m.with(m.one) }`:                                                                             found,
		`func (m *Manager) a() { m.later(func() { m.one() }) }`:                                                               none,
		`func (m *Manager) a() { m.mu.Lock(); slices.SortFunc(m.all, func(a, b int) int { m.one(); return a - b }) }`:         found,
		`func (m *Manager) a() { do := func() { m.one() }; m.mu.Lock(); do(); m.mu.Unlock() }`:                                found,
		`func (m *Manager) a() { do := m.undo(); m.mu.Lock(); do(); m.mu.Unlock() }`:                                          found,
		`func (m *Manager) a() { m.hook = m.one; m.mu.Lock(); m.hook(); m.mu.Unlock() }`:                                      found,
		`func (m *Manager) aLocked() { m.one() }`:                                                                             found,
		`func (m *Manager) aLocked() { m.one() }; func (m *Manager) b() { m.other.Lock(); m.aLocked(); m.other.Unlock() }`:    none,
		`func (m *Manager) aLocked() { m.file.Sync() }`:                                                                       "(*os.File).Sync",
		`func (m *Manager) aLocked() { m.file.Close(); os.Getenv("A") }`:                                                      none,
		`func (m *Manager) aLocked() { m.b() }; func (m *Manager) b() { m.features.alerts.Notify() }`:                         "features",
		`func (m *Manager) aLocked() { m.alert() }; func (m *Manager) alert() { m.features.alerts.Notify() }`:                 none,
		`func (m *Manager) a() { m.features.alerts.Notify() }`:                                                                none,
	} {
		w := newLockWalk()
		w.packages = maps.Clone(read.packages)
		file, err := parser.ParseFile(w.fset, "x.go", head+body, parser.SkipObjectResolution)
		noErr(t, err)
		w.check("x", []*ast.File{file}, true)
		got := none
		for _, h := range w.all("x") {
			if h.slow() || h.usesFeature() {
				got = h.what
			}
		}
		if got != want {
			t.Errorf("%s\nfound %q, want %q", body, got, want)
		}
	}
}
