package spectools

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"maps"
	"path"
	"slices"
	"strings"
	"unicode"
)

// The kinds of Project facts suggestions match extensions against.
const (
	FactRemote   = "git host"
	FactCI       = "CI files"
	FactIssues   = "issue templates"
	FactLanguage = "languages"
	FactAPI      = "API files"
	FactThreads  = "past threads"
)

// A Fact is one thing UAM read about a Project without a model: Label
// names it as the owner sees it (a path, "Go 41%"), Terms are the words in
// an extension's metadata it matches.
type Fact struct {
	Kind  string   `json:"kind"`
	Label string   `json:"fact"`
	Terms []string `json:"-"`
}

// The bounds of the language scan: files counted, folders entered, depth
// below the Project folder. A language is a fact from minLanguageShare
// percent of the source files counted; at most maxLanguages are.
const (
	maxScanFiles     = 4000
	maxScanDirs      = 400
	maxScanDepth     = 8
	minLanguageShare = 10
	maxLanguages     = 3
)

// languages names the languages of source file extensions, with the words
// an extension's metadata uses for them.
var languages = map[string]struct {
	name  string
	terms []string
}{
	".go":    {"Go", []string{"go", "golang"}},
	".py":    {"Python", []string{"python"}},
	".ts":    {"TypeScript", []string{"typescript"}},
	".tsx":   {"TypeScript", []string{"typescript"}},
	".js":    {"JavaScript", []string{"javascript", "node"}},
	".jsx":   {"JavaScript", []string{"javascript", "node"}},
	".java":  {"Java", []string{"java"}},
	".kt":    {"Kotlin", []string{"kotlin"}},
	".rs":    {"Rust", []string{"rust"}},
	".rb":    {"Ruby", []string{"ruby"}},
	".cs":    {"C#", []string{"csharp", "dotnet"}},
	".php":   {"PHP", []string{"php"}},
	".swift": {"Swift", []string{"swift"}},
}

// skipDirs are folders of generated or third-party files the scan skips;
// it skips folders starting with a dot too.
var skipDirs = map[string]bool{"node_modules": true, "vendor": true, "dist": true, "build": true, "target": true, "third_party": true}

// apiNames are the file names of API descriptions, without extension.
var apiNames = map[string]bool{"openapi": true, "swagger": true}

// ProjectFacts reads the facts in the Project folder dir: its CI files,
// issue templates, main languages by file extension and API description
// files. It reads names only, never file contents, and never leaves dir.
func ProjectFacts(dir string) []Fact {
	t := openTree(dir)
	defer t.close()
	if t == nil {
		return nil
	}
	var out []Fact
	if t.isDir(".github/workflows") {
		out = append(out, Fact{FactCI, ".github/workflows", []string{"ci", "actions", "pipeline", "pipelines"}})
	}
	if t.isFile(".gitlab-ci.yml") {
		out = append(out, Fact{FactCI, ".gitlab-ci.yml", []string{"ci", "gitlab", "pipeline", "pipelines"}})
	}
	issueTerms := []string{"issue", "issues", "bug", "bugs", "triage"}
	for _, p := range []string{".github/ISSUE_TEMPLATE", ".gitlab/issue_templates"} {
		if t.isDir(p) {
			out = append(out, Fact{FactIssues, p, issueTerms})
		}
	}
	if t.isFile(".github/ISSUE_TEMPLATE.md") && !t.isDir(".github/ISSUE_TEMPLATE") {
		out = append(out, Fact{FactIssues, ".github/ISSUE_TEMPLATE.md", issueTerms})
	}
	return append(out, t.scanFacts()...)
}

// scanFacts counts source files by language and finds API description
// files, within the scan's bounds.
func (t *tree) scanFacts() []Fact {
	counts := map[string]int{}
	total, files, dirs := 0, 0, 0
	var api []string
	var walk func(dir string, depth int)
	walk = func(dir string, depth int) {
		entries := t.list(dir)
		slices.SortFunc(entries, func(a, b fs.DirEntry) int { return cmp.Compare(a.Name(), b.Name()) })
		for _, e := range entries {
			name, p := e.Name(), path.Join(dir, e.Name())
			switch {
			case e.Type().IsDir():
				if depth < maxScanDepth && dirs < maxScanDirs && !strings.HasPrefix(name, ".") && !skipDirs[name] {
					dirs++
					walk(p, depth+1)
				}
			case e.Type().IsRegular() && files < maxScanFiles:
				files++
				ext := strings.ToLower(path.Ext(name))
				if lang, ok := languages[ext]; ok {
					counts[lang.name]++
					total++
				}
				base := strings.ToLower(strings.TrimSuffix(name, path.Ext(name)))
				if apiNames[base] && (ext == ".yaml" || ext == ".yml" || ext == ".json") && len(api) < 3 {
					api = append(api, p)
				}
			}
		}
	}
	walk(".", 0)
	var out []Fact
	if total > 0 {
		names := slices.Collect(maps.Keys(counts))
		slices.SortFunc(names, func(a, b string) int { return cmp.Or(cmp.Compare(counts[b], counts[a]), cmp.Compare(a, b)) })
		for _, name := range names {
			share := counts[name] * 100 / total
			if share < minLanguageShare || len(out) == maxLanguages {
				break
			}
			out = append(out, Fact{FactLanguage, fmt.Sprintf("%s %d%%", name, share), languageTerms(name)})
		}
	}
	for _, p := range api {
		out = append(out, Fact{FactAPI, p, []string{"openapi", "swagger", "api"}})
	}
	return out
}

func languageTerms(name string) []string {
	for _, lang := range languages {
		if lang.name == name {
			return lang.terms
		}
	}
	return nil
}

// RemoteFact is the fact of the Project's git remote host: GitHub or
// GitLab, false for another host. gitlab marks a host the owner set up as
// GitLab. Hosts other than github.com and gitlab.com are not named.
func RemoteFact(host string, gitlab bool) (Fact, bool) {
	host = strings.ToLower(host)
	switch {
	case host == "github.com" || host == "gitlab.com":
		return Fact{FactRemote, host + " remote", []string{strings.TrimSuffix(host, ".com")}}, true
	case gitlab || strings.Contains(host, "gitlab"):
		return Fact{FactRemote, "GitLab remote", []string{"gitlab"}}, true
	case strings.Contains(host, "github"):
		return Fact{FactRemote, "GitHub remote", []string{"github"}}, true
	}
	return Fact{}, false
}

// threadKinds are the kinds of work a Thread's title says it did, with the
// words of its title that say so and the terms of extensions for that work.
var threadKinds = []struct {
	did   string
	words []string
	terms []string
}{
	{"fixed bugs", []string{"fix", "fixes", "fixed", "bug", "bugs", "crash", "regression"}, []string{"bug", "bugs", "triage", "fix"}},
	{"worked on tests", []string{"test", "tests", "testing", "coverage", "flaky"}, []string{"test", "tests", "testing", "coverage", "qa"}},
	{"worked on docs", []string{"doc", "docs", "documentation", "readme"}, []string{"doc", "docs", "documentation"}},
	{"worked on security", []string{"security", "vulnerability", "cve", "auth"}, []string{"security", "threat", "vulnerability"}},
	{"worked on releases", []string{"release", "releases", "changelog"}, []string{"release", "releases", "changelog"}},
}

// minThreadKind is how many Threads must have done a kind of work for it
// to be a fact.
const minThreadKind = 2

// ThreadFacts are the kinds of work at least minThreadKind of titles, the
// titles of a Project's latest Threads, say they did. Only the counts go in
// the facts, never the titles.
func ThreadFacts(titles []string) []Fact {
	var out []Fact
	for _, kind := range threadKinds {
		n := 0
		for _, title := range titles {
			if slices.ContainsFunc(words(title), func(w string) bool { return slices.Contains(kind.words, w) }) {
				n++
			}
		}
		if n >= minThreadKind {
			out = append(out, Fact{FactThreads, fmt.Sprintf("%d of the last %d threads %s", n, len(titles), kind.did), kind.terms})
		}
	}
	return out
}

// words splits text into lower-case words of letters and digits.
func words(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
}

// A Match is an extension the Project's facts match: Facts are the labels
// of the facts that matched it, Kinds their kinds, in fact order.
type Match struct {
	Extension
	Facts []string
	Kinds []string
}

// MatchExtensions returns the installable extensions not in installed
// (ids) whose id, name, category, description, command or hook names hold
// a term of a fact: the ones more facts match first, then by name.
func MatchExtensions(exts []Extension, facts []Fact, installed []string) []Match {
	var out []Match
	for _, e := range exts {
		if !e.Installable || slices.Contains(installed, e.ID) {
			continue
		}
		have := words(strings.Join([]string{e.ID, e.Name, e.Category, e.Description, e.Provides}, " "))
		m := Match{Extension: e}
		for _, f := range facts {
			if slices.ContainsFunc(f.Terms, func(term string) bool { return slices.Contains(have, term) }) {
				m.Facts = append(m.Facts, f.Label)
				if !slices.Contains(m.Kinds, f.Kind) {
					m.Kinds = append(m.Kinds, f.Kind)
				}
			}
		}
		if len(m.Facts) > 0 {
			out = append(out, m)
		}
	}
	slices.SortStableFunc(out, func(a, b Match) int {
		return cmp.Or(cmp.Compare(len(b.Facts), len(a.Facts)), byName(a.Extension, b.Extension))
	})
	return out
}

// RuleReason says, without a model, why the facts of kinds match.
func RuleReason(kinds []string) string {
	switch len(kinds) {
	case 0:
		return ""
	case 1:
		return "Matches this Project's " + kinds[0] + "."
	}
	return "Matches this Project's " + strings.Join(kinds[:len(kinds)-1], ", ") + " and " + kinds[len(kinds)-1] + "."
}

// SourceHashes hashes the content of exts by source (CatalogHash of each
// source's entries).
func SourceHashes(exts []Extension) map[string]string {
	by := map[string][]Extension{}
	for _, e := range exts {
		by[e.Source] = append(by[e.Source], e)
	}
	out := make(map[string]string, len(by))
	for source, list := range by {
		out[source] = CatalogHash(list)
	}
	return out
}

// CombinedHash is one hash of the hashes of every source.
func CombinedHash(sources map[string]string) string {
	h := sha256.New()
	for _, source := range slices.Sorted(maps.Keys(sources)) {
		b, _ := json.Marshal([2]string{source, sources[source]})
		h.Write(b)
	}
	return hex.EncodeToString(h.Sum(nil)[:16])
}

// CatalogHash is a hash of the content of exts, the extensions a Project
// can install: a change to any entry's metadata, or an entry coming or
// going, changes it.
func CatalogHash(exts []Extension) string {
	type content struct {
		ID, Name, Version, Description, Category, Effect, Source, Provides string
		Installable                                                        bool
		Commands, Hooks                                                    int
	}
	list := make([]content, 0, len(exts))
	for _, e := range exts {
		list = append(list, content{e.ID, e.Name, e.Version, e.Description, e.Category, e.Effect, e.Source, e.Provides, e.Installable, e.Commands, e.Hooks})
	}
	b, _ := json.Marshal(list)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:16])
}
