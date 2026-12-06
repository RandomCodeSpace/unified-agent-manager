package repodocs

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
)

// Run executes the repodocs CLI and returns a process exit code.
func Run(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		printUsage(stdout)
		return 0
	}

	cmd := args[0]
	rest := args[1:]

	var err error
	switch cmd {
	case "query":
		err = runQuery(rest, stdout)
	case "for-file":
		err = runForFile(rest, stdout)
	case "get":
		err = runGet(rest, stdout)
	case "links":
		err = runLinks(rest, stdout)
	case "list":
		err = runList(rest, stdout)
	case "new":
		err = runNew(rest, stdout)
	case "index":
		err = runIndex(rest, stdout)
	case "check":
		err = runCheck(rest, stdout)
	case "site":
		err = runSite(rest, stdout)
	default:
		err = fmt.Errorf("unknown subcommand %q (run with --help)", cmd)
	}
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "docs %s: %v\n", cmd, err)
		return 1
	}
	return 0
}

func printUsage(w io.Writer) {
	_, _ = fmt.Fprint(w, `Usage: scripts/docs <command> [flags]

Commands:
  query <terms...>   Full-text search across doc sections (BM25 ranked)
  for-file <path>    List docs and cited sections covering a code or test file
  get <id[#sec]>     Print a full doc or a single heading section
  links <id>         Show outgoing [[wikilinks]] and incoming backlinks
  list               List structured docs (filter by --kind, --topic, --status)
  new                Create a new doc with frontmatter and refresh docs/INDEX.md
  index              Print or update docs/INDEX.md (--write)
  check              Validate structure, frontmatter, links, citations, and index
  site               Build static GitHub Pages portal with Mind Map & Force Graph
`)
}

func defaultRoot() string {
	wd, err := os.Getwd()
	if err != nil {
		return "."
	}
	return wd
}

func runQuery(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("query", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	root := fs.String("root", defaultRoot(), "repository root")
	kind := fs.String("kind", "", "filter by doc kind")
	topic := fs.String("topic", "", "filter by topic")
	status := fs.String("status", "", "filter by status")
	limit := fs.Int("limit", 12, "maximum results")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() == 0 {
		return fmt.Errorf("usage: docs query [flags] <terms...>")
	}
	repo, err := Load(*root)
	if err != nil {
		return err
	}
	hits, err := repo.Query(QueryOptions{
		Query:  strings.Join(fs.Args(), " "),
		Kind:   *kind,
		Topic:  *topic,
		Status: *status,
		Limit:  *limit,
	})
	if err != nil {
		return err
	}
	if *asJSON {
		return writeJSON(stdout, hits)
	}
	if len(hits) == 0 {
		_, err = fmt.Fprintln(stdout, "No matching doc sections.")
		return err
	}
	for i, h := range hits {
		label := h.DocID
		if h.Section != "" {
			label += " :: " + h.Section
		}
		if _, err := fmt.Fprintf(stdout, "%d. %s (%s:%d-%d) [%s/%s]\n", i+1, label, h.Path, h.StartLine, h.EndLine, h.Kind, h.Status); err != nil {
			return err
		}
		if h.Snippet != "" {
			if _, err := fmt.Fprintf(stdout, "   %s\n", h.Snippet); err != nil {
				return err
			}
		} else if h.Summary != "" {
			if _, err := fmt.Fprintf(stdout, "   %s\n", h.Summary); err != nil {
				return err
			}
		}
	}
	return nil
}

func runForFile(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("for-file", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	root := fs.String("root", defaultRoot(), "repository root")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("usage: docs for-file [flags] <repo-relative-path>")
	}
	repo, err := Load(*root)
	if err != nil {
		return err
	}
	matches, err := repo.ForFile(fs.Arg(0))
	if err != nil {
		return err
	}
	if *asJSON {
		return writeJSON(stdout, matches)
	}
	if len(matches) == 0 {
		_, err = fmt.Fprintf(stdout, "No docs match %s.\n", fs.Arg(0))
		return err
	}
	for _, m := range matches {
		label := m.DocID
		if m.Section != "" {
			label += " :: " + m.Section
		}
		if _, err := fmt.Fprintf(stdout, "- %s (%s:%d-%d) [%s] — %s\n", label, m.Path, m.StartLine, m.EndLine, m.Reason, m.Summary); err != nil {
			return err
		}
	}
	return nil
}

func runGet(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("get", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	root := fs.String("root", defaultRoot(), "repository root")
	section := fs.String("section", "", "heading or anchor to extract")
	raw := fs.Bool("raw", false, "output raw markdown without header")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("usage: docs get [flags] <doc-id-or-path[#section]>")
	}
	repo, err := Load(*root)
	if err != nil {
		return err
	}
	out, err := repo.Get(fs.Arg(0), *section, *raw)
	if err != nil {
		return err
	}
	_, err = io.WriteString(stdout, out)
	return err
}

func runLinks(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("links", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	root := fs.String("root", defaultRoot(), "repository root")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("usage: docs links [flags] <doc-id-or-path>")
	}
	repo, err := Load(*root)
	if err != nil {
		return err
	}
	doc, outgoing, incoming, err := repo.DocLinks(fs.Arg(0))
	if err != nil {
		return err
	}
	if *asJSON {
		return writeJSON(stdout, map[string]any{
			"doc":      doc.Frontmatter.ID,
			"outgoing": outgoing,
			"incoming": incoming,
		})
	}
	if _, err := fmt.Fprintf(stdout, "# Links for [[%s]] (%s)\n", doc.Frontmatter.ID, doc.Path); err != nil {
		return err
	}
	if _, err := fmt.Fprintln(stdout, "\nOutgoing:"); err != nil {
		return err
	}
	if len(outgoing) == 0 {
		if _, err := fmt.Fprintln(stdout, "  (none)"); err != nil {
			return err
		}
	}
	for _, e := range outgoing {
		target := e.ToID
		if e.Section != "" {
			target += "#" + e.Section
		}
		if _, err := fmt.Fprintf(stdout, "  -> [[%s]] (%s) [line %d, %s]\n", target, e.ToPath, e.Line, e.Kind); err != nil {
			return err
		}
	}
	if _, err := fmt.Fprintln(stdout, "\nBacklinks:"); err != nil {
		return err
	}
	if len(incoming) == 0 {
		if _, err := fmt.Fprintln(stdout, "  (none)"); err != nil {
			return err
		}
	}
	for _, e := range incoming {
		target := ""
		if e.Section != "" {
			target = " #" + e.Section
		}
		if _, err := fmt.Fprintf(stdout, "  <- [[%s]] (%s:%d%s, %s)\n", e.FromID, e.FromPath, e.Line, target, e.Kind); err != nil {
			return err
		}
	}
	return nil
}

func runList(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	root := fs.String("root", defaultRoot(), "repository root")
	kind := fs.String("kind", "", "filter by doc kind")
	topic := fs.String("topic", "", "filter by topic")
	status := fs.String("status", "", "filter by status")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	repo, err := Load(*root)
	if err != nil {
		return err
	}
	var filtered []*Doc
	for _, d := range repo.Docs {
		if *kind != "" && string(d.Frontmatter.Kind) != *kind {
			continue
		}
		if *status != "" && string(d.Frontmatter.Status) != *status {
			continue
		}
		if *topic != "" && !hasTopic(d.Frontmatter.Topics, *topic) {
			continue
		}
		filtered = append(filtered, d)
	}
	sort.Slice(filtered, func(i, j int) bool { return filtered[i].Path < filtered[j].Path })
	if *asJSON {
		return writeJSON(stdout, filtered)
	}
	for _, d := range filtered {
		if _, err := fmt.Fprintf(stdout, "%-36s %-44s [%s/%s] (%d lines) %s\n",
			d.Frontmatter.ID, d.Path, d.Frontmatter.Kind, d.Frontmatter.Status, d.Lines, d.Frontmatter.Summary); err != nil {
			return err
		}
	}
	return nil
}

func hasTopic(topics []string, want string) bool {
	for _, t := range topics {
		if strings.EqualFold(t, want) {
			return true
		}
	}
	return false
}

func runNew(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("new", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	root := fs.String("root", defaultRoot(), "repository root")
	kind := fs.String("kind", "", "doc kind (design|architecture|guide|reference|adr|testing|contributing|research)")
	slug := fs.String("slug", "", "filename slug (lowercase-with-hyphens)")
	title := fs.String("title", "", "document H1 title")
	summary := fs.String("summary", "", "one-line summary")
	status := fs.String("status", string(StatusCurrent), "status (current|draft|superseded|archival)")
	topics := fs.String("topics", "", "comma-separated topic tags")
	covers := fs.String("covers", "", "comma-separated repo path globs covered by this doc")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	created, err := NewDoc(*root, NewDocOptions{
		Kind:    *kind,
		Slug:    *slug,
		Title:   *title,
		Summary: *summary,
		Status:  *status,
		Topics:  []string{*topics},
		Covers:  []string{*covers},
	})
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(stdout, "Created %s and updated docs/INDEX.md\n", created)
	return err
}

func runIndex(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("index", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	root := fs.String("root", defaultRoot(), "repository root")
	write := fs.Bool("write", false, "write docs/INDEX.md in place")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	if *write {
		if err := WriteIndex(*root); err != nil {
			return err
		}
		_, err := fmt.Fprintln(stdout, "Updated docs/INDEX.md")
		return err
	}
	repo, err := Load(*root)
	if err != nil {
		return err
	}
	_, err = io.WriteString(stdout, repo.GenerateIndex())
	return err
}

func runCheck(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("check", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	root := fs.String("root", defaultRoot(), "repository root")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	repo, err := Load(*root)
	if err != nil {
		return err
	}
	errs := repo.Check()
	if len(errs) > 0 {
		for _, e := range errs {
			_, _ = fmt.Fprintln(stdout, e)
		}
		return fmt.Errorf("%d documentation issue(s) found", len(errs))
	}
	_, err = fmt.Fprintf(stdout, "OK: %d structured docs validated.\n", len(repo.Docs))
	return err
}

func runSite(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("site", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	root := fs.String("root", defaultRoot(), "repository root")
	out := fs.String("out", "_site", "output directory for generated static site")
	base := fs.String("base", "/", "base URL path prefix (e.g. /unified-agent-manager/)")
	serve := fs.String("serve", "", "optional host:port to serve the built site locally")
	if err := parseFlags(fs, args); err != nil {
		return err
	}
	repo, err := Load(*root)
	if err != nil {
		return err
	}
	if err := repo.BuildSite(SiteOptions{
		OutDir:  *out,
		BaseURL: *base,
	}); err != nil {
		return err
	}
	if _, err := fmt.Fprintf(stdout, "Built documentation site for %d docs in %s (base %s)\n",
		len(repo.Docs), *out, normalizeBaseURL(*base)); err != nil {
		return err
	}
	if *serve != "" {
		if _, err := fmt.Fprintf(stdout, "Serving %s at http://%s\n", *out, *serve); err != nil {
			return err
		}
		return ServeSite(*out, *serve)
	}
	return nil
}

func writeJSON(w io.Writer, v any) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}

// parseFlags allows flags to appear before or after positional arguments so
// invocations like `scripts/docs get DESIGN.md --section "Sidebar"` work.
func parseFlags(fs *flag.FlagSet, args []string) error {
	boolFlags := make(map[string]bool)
	fs.VisitAll(func(f *flag.Flag) {
		type boolFlagger interface{ IsBoolFlag() bool }
		if bf, ok := f.Value.(boolFlagger); ok && bf.IsBoolFlag() {
			boolFlags[f.Name] = true
		}
	})

	var flags, positional []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			positional = append(positional, args[i+1:]...)
			break
		}
		if strings.HasPrefix(a, "-") && a != "-" {
			flags = append(flags, a)
			name := strings.TrimLeft(a, "-")
			if eq := strings.IndexByte(name, '='); eq >= 0 {
				continue
			}
			if !boolFlags[name] && i+1 < len(args) {
				i++
				flags = append(flags, args[i])
			}
			continue
		}
		positional = append(positional, a)
	}
	return fs.Parse(append(flags, positional...))
}
