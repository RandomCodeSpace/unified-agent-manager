package web

import (
	"fmt"
	"maps"
	"slices"
	"strings"
)

// tsToken is a token of a TypeScript file; kind is 'a' for a name, '0' for a
// number, 's' for a string, 'e' for the end, and else the character itself.
type tsToken struct {
	kind byte
	text string
	line int
}

// tsType is a type as the reader needs it: what an object holds, and which
// parts a name, a union or an intersection has.
type tsType struct {
	kind   string // "object", "name", "list", "union", "both", "text" or "other"
	name   string
	parts  []*tsType
	fields map[string]tsField
}

type tsField struct {
	optional bool
	typ      *tsType
}

// tsReader reads the type declarations of the api folder. It knows only the
// forms those files use, and stops at any other with its file and line.
type tsReader struct {
	file   string
	tokens []tsToken
	at     int
	types  map[string]*tsType
	// where is the file and line of each type.
	where map[string]string
}

func newTSReader() *tsReader {
	return &tsReader{types: map[string]*tsType{}, where: map[string]string{}}
}

type tsError struct{ error }

func (r *tsReader) fail(line int, format string, args ...any) {
	panic(tsError{fmt.Errorf("%s:%d: %s", r.file, line, fmt.Sprintf(format, args...))})
}

func (r *tsReader) read(file, src string) (err error) {
	defer func() {
		switch p := recover().(type) {
		case nil:
		case tsError:
			err = p.error
		default:
			panic(p)
		}
	}()
	r.file, r.at, r.tokens = file, 0, nil
	r.scan(strings.ReplaceAll(src, "\r\n", "\n"))
	for r.peek().kind != 'e' {
		r.declaration()
	}
	return nil
}

func (r *tsReader) scan(src string) {
	line := 1
	word := func(c byte) bool {
		return c == '_' || c == '$' || c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
	}
	for i := 0; i < len(src); {
		c, start := src[i], i
		until := func(end string, from int) {
			n := strings.Index(src[from:], end)
			if n < 0 {
				r.fail(line, "no end for %s", src[start:from])
			}
			i = from + n + len(end)
		}
		kind := c
		switch {
		case c == '\n' || c == ' ' || c == '\t':
			i++
			kind = 0
		case strings.HasPrefix(src[i:], "//"):
			until("\n", i)
			kind = 0
		case strings.HasPrefix(src[i:], "/*"):
			until("*/", i+2)
			kind = 0
		case c == '\'' || c == '"' || c == '`':
			for i++; i < len(src) && src[i] != c; i++ {
				if src[i] == '\\' {
					i++
				}
			}
			if i++; i > len(src) {
				r.fail(line, "no end for %c", c)
			}
			kind = 's'
		case word(c):
			for i < len(src) && word(src[i]) {
				i++
			}
			kind = 'a'
			if c >= '0' && c <= '9' {
				kind = '0'
			}
		default:
			i++
		}
		if kind != 0 {
			r.tokens = append(r.tokens, tsToken{kind, src[start:i], line})
		}
		line += strings.Count(src[start:i], "\n")
	}
	r.tokens = append(r.tokens, tsToken{'e', "the end of the file", line})
}

func (r *tsReader) peek() tsToken { return r.tokens[r.at] }

func (r *tsReader) next() tsToken {
	tok := r.tokens[r.at]
	if tok.kind != 'e' {
		r.at++
	}
	return tok
}

// take reads the next token when it is text.
func (r *tsReader) take(text string) bool {
	if tok := r.peek(); tok.text != text || tok.kind == 's' {
		return false
	}
	r.at++
	return true
}

func (r *tsReader) want(text string) {
	if !r.take(text) {
		r.fail(r.peek().line, "found %q where this reader knows only %q", r.peek().text, text)
	}
}

func (r *tsReader) name() string {
	tok := r.next()
	if tok.kind != 'a' {
		r.fail(tok.line, "found %q where this reader knows only a name", tok.text)
	}
	return tok.text
}

func (r *tsReader) declaration() {
	if r.take("import") {
		r.want("type")
		r.value()
		return
	}
	r.want("export")
	switch line, what := r.peek().line, r.name(); what {
	case "const":
		r.value()
	case "type":
		name := r.name()
		r.want("=")
		r.define(line, name, r.typ())
		r.want(";")
	case "interface":
		name, whole := r.name(), &tsType{kind: "both"}
		if r.take("extends") {
			for more := true; more; more = r.take(",") {
				whole.parts = append(whole.parts, r.typ())
			}
		}
		// Its own fields count before those it extends.
		whole.parts = append(whole.parts, r.object())
		r.define(line, name, whole)
	default:
		r.fail(line, "this reader does not know \"export %s\"", what)
	}
}

func (r *tsReader) define(line int, name string, typ *tsType) {
	if r.types[name] != nil {
		r.fail(line, "%s is declared twice", name)
	}
	r.types[name], r.where[name] = typ, fmt.Sprintf("%s:%d", r.file, line)
}

// value skips an import or a constant: no type stands in it.
func (r *tsReader) value() {
	for depth := 0; ; {
		switch tok := r.next(); tok.kind {
		case '(', '[', '{':
			depth++
		case ')', ']', '}':
			depth--
		case ';':
			if depth == 0 {
				return
			}
		case 'e':
			r.fail(tok.line, "a declaration has no end")
		}
	}
}

// typ reads A | B, and A & B in it.
func (r *tsReader) typ() *tsType {
	list := func(sep, kind string, part func() *tsType) *tsType {
		r.take(sep)
		first := part()
		if r.peek().text != sep {
			return first
		}
		out := &tsType{kind: kind, parts: []*tsType{first}}
		for r.take(sep) {
			out.parts = append(out.parts, part())
		}
		return out
	}
	return list("|", "union", func() *tsType { return list("&", "both", r.single) })
}

func (r *tsReader) single() *tsType {
	var out *tsType
	switch tok := r.peek(); {
	case tok.text == "{" && tok.kind != 's':
		out = r.object()
	case r.take("("):
		if r.take(")") { // () => T
			r.want("=")
			r.want(">")
			r.typ()
			return &tsType{kind: "other"}
		}
		out = r.typ()
		r.want(")")
	case r.take("import"): // import('package').T
		r.want("(")
		r.next()
		r.want(")")
		r.want(".")
		r.name()
		out = &tsType{kind: "other"}
	case tok.kind == 's':
		r.next()
		out = &tsType{kind: "text", name: strings.Trim(tok.text, "'")}
	case tok.kind == '0':
		r.next()
		out = &tsType{kind: "name", name: "number"}
	case r.take("readonly"):
		return r.single()
	case r.take("typeof"):
		r.name()
		out = &tsType{kind: "other"}
	default:
		out = &tsType{kind: "name", name: r.name()}
		if r.take("<") {
			for more := true; more; more = r.take(",") {
				out.parts = append(out.parts, r.typ())
			}
			r.want(">")
		}
	}
	for r.take("[") {
		if r.take("]") {
			out = &tsType{kind: "list", parts: []*tsType{out}}
			continue
		}
		r.typ() // T['field'] or T[number]
		r.want("]")
		out = &tsType{kind: "other"}
	}
	return out
}

func (r *tsReader) object() *tsType {
	r.want("{")
	out := &tsType{kind: "object", fields: map[string]tsField{}}
	for !r.take("}") {
		line := r.peek().line
		if r.take("[") { // [key: string]: T
			r.name()
			r.want(":")
			r.want("string")
			r.want("]")
			r.want(":")
			r.typ()
		} else {
			name := r.name()
			field := tsField{optional: r.take("?")}
			r.want(":")
			field.typ = r.typ()
			if _, ok := out.fields[name]; ok {
				r.fail(line, "%s is declared twice", name)
			}
			out.fields[name] = field
		}
		if !r.take(";") && r.peek().text != "}" {
			r.want(";")
		}
	}
	return out
}

// fields are the fields of a type, or an error for one that is no object.
func (r *tsReader) fields(typ *tsType) (map[string]tsField, error) {
	switch typ.kind {
	case "object":
		return typ.fields, nil
	case "both":
		out := map[string]tsField{}
		for _, part := range typ.parts {
			fields, err := r.fields(part)
			if err != nil {
				return nil, err
			}
			maps.Copy(out, fields)
		}
		return out, nil
	case "union":
		// One of several objects: a field that one of them lacks is optional.
		out, count := map[string]tsField{}, map[string]int{}
		for _, part := range typ.parts {
			fields, err := r.fields(part)
			if err != nil {
				return nil, err
			}
			for name, field := range fields {
				if count[name]++; count[name] > 1 {
					field.optional = field.optional || out[name].optional
					field.typ = &tsType{kind: "union", parts: []*tsType{out[name].typ, field.typ}}
				}
				out[name] = field
			}
		}
		for name, field := range out {
			field.optional = field.optional || count[name] < len(typ.parts)
			out[name] = field
		}
		return out, nil
	case "name":
		if to := r.types[typ.name]; to != nil {
			return r.fields(to)
		}
		if typ.name != "Pick" && typ.name != "Omit" && typ.name != "Partial" || len(typ.parts) == 0 {
			break
		}
		of, err := r.fields(typ.parts[0])
		if err != nil {
			return nil, err
		}
		out := map[string]tsField{}
		for name, field := range of {
			field.optional = field.optional || typ.name == "Partial"
			if typ.name == "Partial" || slices.ContainsFunc(typ.parts[1].texts(), func(s string) bool { return s == name }) == (typ.name == "Pick") {
				out[name] = field
			}
		}
		return out, nil
	}
	return nil, fmt.Errorf("a %s %s has no fields", typ.kind, typ.name)
}

// owner is the type that declares the field key of the type name: name itself
// or one it extends.
func (r *tsReader) owner(name, key string) string {
	typ := r.types[name]
	if typ == nil || typ.kind != "both" {
		return name
	}
	for _, part := range slices.Backward(typ.parts) {
		if fields, err := r.fields(part); err == nil && fields[key].typ != nil {
			if part.kind == "name" && r.types[part.name] != nil {
				return r.owner(part.name, key)
			}
			break
		}
	}
	return name
}

func (t *tsType) texts() []string {
	if t.kind == "text" {
		return []string{t.name}
	}
	var out []string
	for _, part := range t.parts {
		out = append(out, part.texts()...)
	}
	return out
}

// inline is the object that t writes out in place, in lists, records and
// beside null; nil when t only names types.
func (t *tsType) inline() *tsType {
	switch {
	case t.kind == "object" && len(t.fields) == 0: // string & {}
		return nil
	case t.kind == "object", t.kind == "both" && slices.ContainsFunc(t.parts, func(p *tsType) bool { return len(p.fields) > 0 }):
		return t
	case t.kind == "list", t.kind == "union", t.kind == "both", t.kind == "name":
		for _, part := range t.parts {
			if o := part.inline(); o != nil {
				return o
			}
		}
	}
	return nil
}

// kinds are what JSON has for t, each with the type of its elements if t says
// it; "" is any value. Null is not among them.
func (r *tsReader) kinds(t *tsType) map[string]*tsType {
	one := func(kind string, of *tsType) map[string]*tsType { return map[string]*tsType{kind: of} }
	switch t.kind {
	case "text":
		return one("string", nil)
	case "object":
		return one("object", nil)
	case "list":
		return one("array", t.parts[0])
	case "both":
		return r.kinds(t.parts[0])
	case "union":
		out := map[string]*tsType{}
		for _, part := range t.parts {
			maps.Copy(out, r.kinds(part))
		}
		return out
	case "name":
		if to := r.types[t.name]; to != nil {
			return r.kinds(to)
		}
		switch t.name {
		case "string", "number", "boolean":
			return one(t.name, nil)
		case "true", "false":
			return one("boolean", nil)
		case "Record":
			return one("map", t.parts[1])
		case "Pick", "Omit", "Partial":
			return one("object", nil)
		case "null", "undefined":
			return nil
		}
	}
	return one("", nil)
}

// words are the texts t is one of, and the name of the type that lists them;
// none when t also takes others.
func (r *tsReader) words(t *tsType) (name string, words []string) {
	for t.kind == "name" && r.types[t.name] != nil {
		name, t = t.name, r.types[t.name]
	}
	switch t.kind {
	case "text":
		return name, []string{t.name}
	case "union":
		for _, part := range t.parts {
			if part.null() {
				continue
			}
			of, more := r.words(part)
			if len(more) == 0 {
				return "", nil
			}
			words = append(words, more...)
			if len(t.parts) == 2 && t.null() { // T | null
				name = of
			}
		}
	}
	return name, words
}

// objects are the names of the object types that t takes, null left out.
func (r *tsReader) objects(t *tsType) (names []string) {
	switch {
	case t.kind == "union":
		for _, part := range t.parts {
			names = append(names, r.objects(part)...)
		}
	case t.kind == "name" && r.types[t.name] != nil:
		if _, ok := r.kinds(t)["object"]; ok {
			names = append(names, t.name)
		}
	}
	return names
}

// events are the forms of each event of a union of { name: 'event'; … }. For
// { name: 'event' } & Type that is Type alone.
func (r *tsReader) events(union string) map[string][]*tsType {
	out := map[string][]*tsType{}
	for _, part := range r.types[union].parts {
		switch {
		case part.kind == "object":
			fields := maps.Clone(part.fields)
			delete(fields, "name")
			for _, event := range part.fields["name"].typ.texts() {
				out[event] = append(out[event], &tsType{kind: "object", fields: fields})
			}
		case part.kind == "both": // { name: 'event' } & Type
			for _, event := range part.parts[0].fields["name"].typ.texts() {
				out[event] = append(out[event], part.parts[1:]...)
			}
		case part.name == "Extract": // Extract<Union, { name: 'event' }>
			for _, event := range part.parts[1].fields["name"].typ.texts() {
				out[event] = append(out[event], r.events(part.parts[0].name)[event]...)
			}
		}
	}
	return out
}

// nullable are the names of the fields that can be null in some type.
func (r *tsReader) nullable() map[string]bool {
	out := map[string]bool{}
	var look func(t *tsType)
	look = func(t *tsType) {
		for name, field := range t.fields {
			if field.typ.null() {
				out[name] = true
			}
			look(field.typ)
		}
		for _, part := range t.parts {
			look(part)
		}
	}
	for _, t := range r.types {
		look(t)
	}
	return out
}

func (t *tsType) null() bool {
	return t.kind == "name" && t.name == "null" || t.kind == "union" && slices.ContainsFunc(t.parts, (*tsType).null)
}
