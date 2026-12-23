package web

import (
	"cmp"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"reflect"
	"slices"
	"strconv"
	"strings"
)

// goType is a type as a file has it, and the package its names are of.
type goType struct {
	pkg string
	ast.Expr
}

// goConst is a string constant. Those of one const (…) have the same block.
type goConst struct {
	pkg, name, typ, text string
	block                *ast.GenDecl
}

// goSide is what TestTypeScriptFields needs of some Go packages.
type goSide struct {
	types  map[string]goType // by "package.Name"
	consts []goConst
	// events are what broadcastLocked and the detail stream send, by event.
	events map[string][]goType
	texts  map[string]bool // every string in the code
}

// goField is a struct's field in its JSON form.
type goField struct {
	canOmit, canNull bool
	depth            int
	typ              goType
}

func newGoSide() *goSide {
	return &goSide{types: map[string]goType{}, events: map[string][]goType{}, texts: map[string]bool{}}
}

func (g *goSide) read(file string, src any) error {
	f, err := parser.ParseFile(token.NewFileSet(), file, src, parser.SkipObjectResolution)
	if err != nil {
		return err
	}
	pkg := f.Name.Name
	for _, decl := range f.Decls {
		gen, ok := decl.(*ast.GenDecl)
		if !ok {
			continue
		}
		for _, spec := range gen.Specs {
			switch spec := spec.(type) {
			case *ast.TypeSpec:
				g.types[pkg+"."+spec.Name.Name] = goType{pkg, spec.Type}
			case *ast.ValueSpec:
				for i, value := range spec.Values {
					if text, ok := goText(value); ok && gen.Tok == token.CONST {
						g.consts = append(g.consts, goConst{pkg, spec.Names[i].Name, goType{pkg, spec.Type}.name(), text, gen})
					}
				}
			}
		}
	}
	ast.Inspect(f, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.BasicLit:
			g.note(n)
		case *ast.CallExpr:
			g.broadcast(pkg, n)
		case *ast.CompositeLit: // initialDetailFrame{"event", struct{…}, …}
			if (goType{pkg, n.Type}).name() == "web.initialDetailFrame" && len(n.Elts) > 1 {
				g.event(pkg, n.Elts[0], n.Elts[1])
			}
		}
		return true
	})
	return nil
}

// readTexts reads only the strings of a file.
func (g *goSide) readTexts(file string, src any) error {
	f, err := parser.ParseFile(token.NewFileSet(), file, src, parser.SkipObjectResolution)
	if err == nil {
		ast.Inspect(f, func(n ast.Node) bool {
			if lit, ok := n.(*ast.BasicLit); ok {
				g.note(lit)
			}
			return true
		})
	}
	return err
}

func (g *goSide) note(lit *ast.BasicLit) {
	if text, ok := goText(lit); ok {
		g.texts[text] = true
	}
}

// broadcast reads broadcastLocked("event", …, func(seq uint64) any { return T{…} }).
func (g *goSide) broadcast(pkg string, call *ast.CallExpr) {
	fun, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || !strings.HasPrefix(fun.Sel.Name, "broadcast") {
		return
	}
	if payload, ok := call.Args[len(call.Args)-1].(*ast.FuncLit); ok {
		ast.Inspect(payload.Body, func(n ast.Node) bool {
			if ret, ok := n.(*ast.ReturnStmt); ok {
				g.event(pkg, call.Args[0], ret.Results[0])
			}
			return true
		})
	}
}

func (g *goSide) event(pkg string, name, payload ast.Expr) {
	event, named := goText(name)
	if lit, ok := payload.(*ast.CompositeLit); ok && named {
		g.events[event] = append(g.events[event], goType{pkg, lit.Type})
	}
}

func goText(e ast.Expr) (string, bool) {
	lit, ok := e.(*ast.BasicLit)
	if !ok || lit.Kind != token.STRING {
		return "", false
	}
	text, err := strconv.Unquote(lit.Value)
	return text, err == nil
}

// name is the "package.Name" of t, or of what t points to; "" for a type
// written out in place.
func (t goType) name() string {
	switch e := t.Expr.(type) {
	case *ast.StarExpr:
		return goType{t.pkg, e.X}.name()
	case *ast.Ident:
		return t.pkg + "." + e.Name
	case *ast.SelectorExpr:
		return fmt.Sprint(e.X) + "." + e.Sel.Name
	}
	return ""
}

// origin is the name of t, or of the type that its name stands for.
func (g *goSide) origin(t goType) string {
	name := t.name()
	for to := g.types[name].name(); to != ""; to = g.types[name].name() {
		name = to
	}
	return name
}

// kind is what JSON has for t, "" when that is not known here. of is the type
// of the elements of an array or a map.
func (g *goSide) kind(t goType) (kind string, of goType) {
	switch e := t.Expr.(type) {
	case *ast.StarExpr:
		return g.kind(goType{t.pkg, e.X})
	case *ast.StructType:
		return "object", of
	case *ast.MapType:
		return "map", goType{t.pkg, e.Value}
	case *ast.ArrayType:
		return "array", goType{t.pkg, e.Elt}
	case *ast.Ident:
		switch e.Name {
		case "string":
			return "string", of
		case "bool":
			return "boolean", of
		case "int", "int32", "int64", "uint32", "uint64", "float64":
			return "number", of
		}
	}
	if t.name() == "time.Time" {
		return "string", of
	}
	if to, ok := g.types[t.name()]; ok {
		return g.kind(to)
	}
	return "", of
}

// behind is the struct behind the pointers, lists, maps and names of t.
func (g *goSide) behind(t goType) (goType, bool) {
	switch e := t.Expr.(type) {
	case nil:
		return t, false
	case *ast.StructType:
		return t, true
	case *ast.StarExpr:
		return g.behind(goType{t.pkg, e.X})
	case *ast.ArrayType:
		return g.behind(goType{t.pkg, e.Elt})
	case *ast.MapType:
		return g.behind(goType{t.pkg, e.Value})
	}
	return g.behind(g.types[t.name()])
}

// fields are the JSON fields of a struct with those of the structs it embeds,
// as encoding/json finds them: of two with one name, the less deep counts.
func (g *goSide) fields(t goType) (map[string]goField, error) {
	st, ok := g.behind(t)
	if !ok {
		return nil, fmt.Errorf("%s is no struct of the packages read", cmp.Or(t.name(), "a type"))
	}
	out := map[string]goField{}
	add := func(key string, f goField) {
		if old, ok := out[key]; !ok || f.depth < old.depth {
			out[key] = f
		}
	}
	for _, field := range st.Expr.(*ast.StructType).Fields.List {
		tag := ""
		if field.Tag != nil {
			s, err := strconv.Unquote(field.Tag.Value)
			if err != nil {
				return nil, err
			}
			tag = reflect.StructTag(s).Get("json")
		}
		if tag == "-" {
			continue
		}
		key, options, _ := strings.Cut(tag, ",")
		if len(field.Names) == 0 && key == "" {
			inner, err := g.fields(goType{st.pkg, field.Type})
			if err != nil {
				return nil, err
			}
			for key, f := range inner {
				f.depth++
				add(key, f)
			}
			continue
		}
		_, pointer := field.Type.(*ast.StarExpr)
		f := goField{canOmit: strings.Contains(options, "omit"), canNull: pointer, typ: goType{st.pkg, field.Type}}
		for _, name := range field.Names {
			if name.IsExported() {
				add(cmp.Or(key, name.Name), f)
			}
		}
	}
	return out, nil
}

// textsOf are the texts of the constants of type typ.
func (g *goSide) textsOf(typ string) (out []string) {
	for _, c := range g.consts {
		if typ != "" && c.typ == typ {
			out = append(out, c.text)
		}
	}
	return out
}

// textsNamed are the texts of the constants names, or for one name of all in
// its const (…).
func (g *goSide) textsNamed(names []string) (out []string) {
	var block *ast.GenDecl
	for _, c := range g.consts {
		if len(names) == 1 && c.pkg+"."+c.name == names[0] {
			block = c.block
		}
	}
	for _, c := range g.consts {
		if c.block == block || len(names) > 1 && slices.Contains(names, c.pkg+"."+c.name) {
			out = append(out, c.text)
		}
	}
	return out
}

// block names the first constant of a const (…) that has all words.
func (g *goSide) block(words []string) string {
	first, has := map[*ast.GenDecl]string{}, map[*ast.GenDecl]int{}
	for _, c := range g.consts {
		if slices.Contains(words, c.text) {
			first[c.block] = cmp.Or(first[c.block], c.pkg+"."+c.name)
			if has[c.block]++; has[c.block] == len(words) {
				return first[c.block]
			}
		}
	}
	return ""
}
