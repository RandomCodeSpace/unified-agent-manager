package web

import (
	"bytes"
	"embed"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
)

// builtinSkills are the skills uam gives every Task, each skills/<name>/SKILL.md.
//
//go:embed skills
var builtinSkills embed.FS

// installSkills writes the built-in skills under dir, rewriting a file only
// when its content differs, so the provider can load them from disk.
func installSkills(dir string) error {
	return fs.WalkDir(builtinSkills, "skills", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := builtinSkills.ReadFile(name)
		if err != nil {
			return err
		}
		if name == "skills/uam/references/surfaces.md" {
			data = bytes.ReplaceAll(data, []byte("{{components}}"), []byte(surfaceComponentHelp()))
		}
		rel, err := filepath.Rel("skills", filepath.FromSlash(name))
		if err != nil {
			return err
		}
		target := filepath.Join(dir, rel)
		if old, err := os.ReadFile(target); err == nil && bytes.Equal(old, data) { // #nosec G304 -- uam's own state directory and an embedded skill name.
			return nil
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			return fmt.Errorf("install skill %s: %w", path.Dir(name), err)
		}
		if err := atomicfile.Write(target, ".skill-*", data); err != nil {
			return fmt.Errorf("install skill %s: %w", path.Dir(name), err)
		}
		return nil
	})
}

// Generate the installed reference from the same catalog that validates cards.
func surfaceComponentHelp() string {
	var b strings.Builder
	for _, name := range slices.Sorted(maps.Keys(surfaceCatalog)) {
		spec := surfaceCatalog[name]
		b.WriteString("- " + name)
		for i, prop := range spec.props {
			b.WriteString(" " + prop)
			if i >= spec.req {
				b.WriteByte('?')
			}
			if values := surfaceEnums[name+"."+prop]; len(values) > 0 {
				b.WriteString("=" + strings.Join(values, "|"))
			}
		}
		b.WriteByte('\n')
	}
	return b.String()
}
