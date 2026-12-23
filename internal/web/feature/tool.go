package feature

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
)

// MaxCallID is the longest tool call ID uam keeps, in bytes.
const MaxCallID = 256

// DecodeToolArgs decodes a tool call's JSON object into v, refusing unknown
// arguments as the schemas do.
func DecodeToolArgs(raw json.RawMessage, v any) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		raw = json.RawMessage("{}")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return Errorf(http.StatusBadRequest, "invalid arguments: %s", strings.TrimPrefix(err.Error(), "json: "))
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return Errorf(http.StatusBadRequest, "invalid arguments: one JSON object is expected")
	}
	return nil
}

// ToolSchema is a strict JSON Schema object of the given properties.
func ToolSchema(required []string, props map[string]any) map[string]any {
	if required == nil {
		required = []string{}
	}
	return map[string]any{"type": "object", "properties": props, "required": required, "additionalProperties": false}
}

// StringProp is a text property of a tool's schema.
func StringProp(desc string) map[string]any {
	return map[string]any{"type": "string", "description": desc}
}

// EnumProp is a text property that takes one of values.
func EnumProp(desc string, values ...string) map[string]any {
	return map[string]any{"type": "string", "enum": values, "description": desc}
}

// ListProp is a list property whose items have the schema items.
func ListProp(desc string, items map[string]any) map[string]any {
	return map[string]any{"type": "array", "items": items, "description": desc}
}
