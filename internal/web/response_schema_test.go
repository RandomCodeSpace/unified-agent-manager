package web

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/ship"
)

// responseSchemas are the schemas that UAM gives a Utility model for its
// answer, by the name of the variable.
var responseSchemas = map[string]map[string]any{
	"memorySchema":         memorySchema,
	"ship.ReviewSchema":    ship.ReviewSchema,
	"suggestRepliesSchema": suggestRepliesSchema,
}

// claudePatternRE finds what a pattern may not have: a reference back, a word
// boundary, a look ahead or behind.
var claudePatternRE = regexp.MustCompile(`\\[1-9bB]|\(\?<?[=!]`)

// claudeRefuses lists what the Claude models do not take in schema, found at
// path. One such keyword costs the whole call (HTTP 400), and any model can be
// the Utility model. Allowed is what a schema here needs and the documentation
// of their structured outputs lists as supported (JSON Schema limitations). A
// limit on a length is taken but not kept, so it is refused too: the code that
// reads the answer has to count.
func claudeRefuses(path string, schema map[string]any) []string {
	var out []string
	for key, value := range schema {
		at := path + "." + key
		switch key {
		case "type", "description", "enum", "const", "default", "required":
		case "additionalProperties":
			if value != false {
				out = append(out, at)
			}
		case "minItems":
			if value != 0 && value != 1 {
				out = append(out, at)
			}
		case "pattern":
			if claudePatternRE.MatchString(fmt.Sprint(value)) {
				out = append(out, at)
			}
		case "items":
			out = append(out, claudeRefuses(at, value.(map[string]any))...)
		case "properties":
			for name, property := range value.(map[string]any) {
				out = append(out, claudeRefuses(at+"."+name, property.(map[string]any))...)
			}
		default:
			out = append(out, at)
		}
	}
	if _, ok := schema["additionalProperties"]; !ok && schema["type"] == "object" {
		out = append(out, path+" has no additionalProperties")
	}
	slices.Sort(out)
	return out
}

func TestResponseSchemasFitClaudeModels(t *testing.T) {
	t.Parallel()
	for name, schema := range responseSchemas {
		if refused := claudeRefuses(name, schema); len(refused) > 0 {
			t.Errorf("Claude models refuse %v", refused)
		}
	}
	// A schema that the code sends and this test does not know is not checked.
	sent := regexp.MustCompile(`ResponseSchema:\s*([\w.]+)`)
	found := map[string]bool{}
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		source, err := os.ReadFile(path)
		for _, m := range sent.FindAllStringSubmatch(string(source), -1) {
			found[m[1]] = true
			if responseSchemas[m[1]] == nil {
				t.Errorf("%s sends %s: add it to responseSchemas", path, m[1])
			}
		}
		return err
	})
	if err != nil || len(found) != len(responseSchemas) {
		t.Errorf("found the schemas %v, %v", found, err)
	}
}

func TestClaudeRefuses(t *testing.T) {
	t.Parallel()
	text := map[string]any{"type": "string"}
	for keyword, value := range map[string]any{
		"maxItems": 5, "minItems": 2, "uniqueItems": true, "contains": text,
		"minimum": 1, "maximum": 9, "exclusiveMinimum": 0, "multipleOf": 2,
		"minLength": 1, "maxLength": 9, "pattern": `^(?!x)\w+$`,
		"oneOf": []any{text}, "not": text, "nullable": true,
	} {
		schema := toolSchema(nil, map[string]any{"list": map[string]any{"type": "array", "items": map[string]any{"type": "string", keyword: value}}})
		if got := claudeRefuses("s", schema); !slices.Equal(got, []string{"s.properties.list.items." + keyword}) {
			t.Errorf("%s: refused %v", keyword, got)
		}
	}
	// The name of a property is no keyword.
	fits := toolSchema([]string{"maxItems"}, map[string]any{"maxItems": map[string]any{"type": "array", "minItems": 1, "items": map[string]any{"type": "string", "pattern": `^\d+$`}}})
	if got := claudeRefuses("s", fits); len(got) > 0 {
		t.Errorf("refused %v of a schema that fits", got)
	}
	if got := claudeRefuses("s", map[string]any{"type": "object"}); len(got) != 1 {
		t.Errorf("an object open to any property: refused %v", got)
	}
}
