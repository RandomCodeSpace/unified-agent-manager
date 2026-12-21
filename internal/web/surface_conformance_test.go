package web

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

type a2uiConformanceCase struct {
	Name            string                `json:"name"`
	Action          string                `json:"action"`
	ProtocolVersion string                `json:"protocolVersion"`
	Steps           []a2uiConformanceStep `json:"steps"`
}

type a2uiConformanceStep struct {
	Messages    []json.RawMessage `json:"messages"`
	ExpectError json.RawMessage   `json:"expectError"`
}

// a2uiBasicCatalogIDs are the upstream A2UI v1.0 basic catalog identifiers
// mapped onto UAM's urn:uam:catalog:v1 catalog.
var a2uiBasicCatalogIDs = map[string]bool{
	"https://a2ui.org/catalogs/basic/v1/catalog.json":                 true,
	"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json": true,
}

// a2uiValidatorKnownExceptions lists validator_v1_0.yaml cases skipped against
// UAM's surface validator: deliberate unsupported A2UI features, deliberate UAM
// divergences, and empirical spec findings marked "FINDING:".
var a2uiValidatorKnownExceptions = map[string]string{
	// Findings: spec behavior that differs from UAM's validator.
	"test_validator_1_0":                                               "FINDING: spec v1.0 allows createSurface.sendDataModel, optional catalogId, and createSurface without inline components; UAM rejects unknown field sendDataModel (internal/web/surface.go:133-140,208), requires catalogId urn:uam:catalog:v1 (internal/web/surface.go:286), and requires a root component immediately (internal/web/surface_validate.go:465)",
	"test_v10_topology_orphaned_component_error":                       "FINDING: spec v1.0 strict mode rejects unreachable orphaned components; UAM accepts them because checkSurface checks root presence, dangling refs, and cycles but not reachability from root (internal/web/surface_validate.go:465-505)",
	"test_v10_topology_plain_string_property_not_treated_as_child_ref": "FINDING: spec v1.0 strict mode rejects orphan_id when only referenced by a plain string prop; UAM accepts it because checkSurface does not reject unreachable orphaned components (internal/web/surface_validate.go:465-505)",
	"test_v10_uax31_invalid_identifier_error":                          "FINDING: spec v1.0 requires UAX #31 component IDs and rejects leading-digit ID 123invalid_id; UAM accepts ^[A-Za-z0-9_.-]{1,64}$ (broader than hyphens alone) in surfaceIDRE (internal/web/surface_validate.go:68,96,207)",
	"test_v10_component_nesting_depth_limit_exceeded_error":            "FINDING: spec v1.0 rejects component chains deeper than 50 (here 56); UAM accepts them because checkSurface bounds per-component jsonDepth (32) and renderedCount (2000) but not component-tree depth (internal/web/surface_validate.go:458-505; client truncates at MAX_DEPTH=24 in web/packages/ui/src/lib/surface.ts:243,261)",
	"test_v10_component_nesting_depth_one_past_limit_error":            "FINDING: spec v1.0 rejects a component chain of depth 51 (>50) with RecursionError; UAM accepts it because checkSurface does not enforce a component-tree depth limit (internal/web/surface_validate.go:458-505)",
	"test_v10_multi_surface_independent_roots":                         "FINDING: spec v1.0 allows multiple createSurface messages in one payload; UAM intentionally restricts each uam_surface call to one createSurface (internal/web/surface.go:277-279)",
	"test_v10_validate_at_prefixed_component_envelope_mixins":          "FINDING: spec v1.0 accepts @accessibility and @metadata mixins on components; UAM rejects them as unknown component properties because checkComponent only allows id, component, weight, and surfaceCatalog props (internal/web/surface_validate.go:32-53,228-241)",

	// Deliberate omissions: custom catalogs and external catalog files.
	"test_custom_catalog_1_0": "UAM uses fixed catalog urn:uam:catalog:v1 and does not load custom catalogs",
	"test_v10_topology_component_id_array_dangling_reference_error":         "UAM uses fixed catalog urn:uam:catalog:v1 and does not load custom catalogs",
	"test_v10_topology_component_id_array_child_reachable":                  "UAM uses fixed catalog urn:uam:catalog:v1 and does not load custom catalogs",
	"test_v10_topology_component_id_array_partial_dangling_reference_error": "UAM uses fixed catalog urn:uam:catalog:v1 and does not load custom catalogs",
	"test_v10_topology_component_id_array_circular_reference_error":         "UAM uses fixed catalog urn:uam:catalog:v1 and does not load custom catalogs",
	"test_v10_uax31_astral_plane_identifier_accepted":                       "UAM uses fixed catalog urn:uam:catalog:v1 and does not load custom catalogs",

	// Deliberate omissions: action.functionCall and @call functions (UAM refuses both).
	"test_v10_unknown_nested_function":                            "UAM deliberately refuses action.functionCall (internal/web/surface_validate.go:355)",
	"test_v10_function_argument_schema_mismatch_error":            "UAM deliberately refuses @call functions in dynamic bindings (internal/web/surface_validate.go:124-127)",
	"test_v10_nested_function_calls_within_global_depth":          "UAM deliberately refuses @call functions in dynamic bindings (internal/web/surface_validate.go:124-127)",
	"test_v10_nested_function_calls_at_global_depth_limit":        "UAM deliberately refuses @call functions in dynamic bindings (internal/web/surface_validate.go:124-127)",
	"test_v10_nested_function_calls_past_global_depth_error":      "UAM deliberately refuses @call functions in dynamic bindings (internal/web/surface_validate.go:124-127)",
	"test_v10_agent_only_function_in_binding_error":               "UAM does not load custom catalogs or support @call functions (internal/web/surface_validate.go:124-127)",
	"test_v10_agent_only_function_in_action_error":                "UAM does not load custom catalogs or support action.functionCall (internal/web/surface_validate.go:355)",
	"test_v10_agent_only_function_cross_catalog_and_nested_error": "UAM does not load external catalog files or support @call functions (internal/web/surface_validate.go:124-127)",
}

func substituteA2UIBasicCatalogID(t *testing.T, raw json.RawMessage) json.RawMessage {
	t.Helper()
	var msg map[string]any
	if err := json.Unmarshal(raw, &msg); err != nil {
		return raw
	}
	cs, ok := msg["createSurface"].(map[string]any)
	if !ok {
		return raw
	}
	id, ok := cs["catalogId"].(string)
	if !ok || !a2uiBasicCatalogIDs[id] {
		return raw
	}
	cs["catalogId"] = surfaceCatalogID
	out, err := json.Marshal(msg)
	if err != nil {
		t.Fatalf("marshal substituted message: %v", err)
	}
	return out
}

func cloneThreadSurfaces(t *testing.T, src *threadSurfaces) *threadSurfaces {
	t.Helper()
	data, err := json.Marshal(src)
	if err != nil {
		t.Fatalf("marshal threadSurfaces: %v", err)
	}
	var dst threadSurfaces
	if err := json.Unmarshal(data, &dst); err != nil {
		t.Fatalf("unmarshal threadSurfaces: %v", err)
	}
	return &dst
}

func TestA2UIConformanceValidator(t *testing.T) {
	t.Parallel()

	rawSuite, err := os.ReadFile(filepath.Join("testdata", "a2ui-conformance", "validator_v1_0.json"))
	if err != nil {
		t.Fatalf("read validator_v1_0.json: %v", err)
	}
	var cases []a2uiConformanceCase
	if err := json.Unmarshal(rawSuite, &cases); err != nil {
		t.Fatalf("unmarshal validator_v1_0.json: %v", err)
	}
	if len(cases) == 0 {
		t.Fatal("validator_v1_0.json contains no cases")
	}

	seen := make(map[string]bool, len(cases))
	for _, tc := range cases {
		if tc.Name == "" {
			t.Fatal("conformance case has empty name")
		}
		if tc.Action != "validate" {
			t.Fatalf("case %q: unexpected action %q", tc.Name, tc.Action)
		}
		if tc.ProtocolVersion != "1.0" {
			t.Fatalf("case %q: unexpected protocolVersion %q", tc.Name, tc.ProtocolVersion)
		}
		seen[tc.Name] = true
	}
	for name := range a2uiValidatorKnownExceptions {
		if !seen[name] {
			t.Fatalf("known exception %q does not match any case in validator_v1_0.json", name)
		}
	}

	for _, tc := range cases {
		t.Run(tc.Name, func(t *testing.T) {
			t.Parallel()
			if reason, ok := a2uiValidatorKnownExceptions[tc.Name]; ok {
				t.Skip(reason)
			}

			state := &threadSurfaces{}
			for stepIdx, step := range tc.Steps {
				msgs := make([]json.RawMessage, len(step.Messages))
				for i, m := range step.Messages {
					msgs[i] = substituteA2UIBasicCatalogID(t, m)
				}
				payload, err := json.Marshal(struct {
					Messages []json.RawMessage `json:"messages"`
				}{Messages: msgs})
				if err != nil {
					t.Fatalf("step %d: marshal call payload: %v", stepIdx+1, err)
				}

				candidate := cloneThreadSurfaces(t, state)
				_, _, applyErr := applySurfaceArgs(candidate, fmt.Sprintf("conformance-%d", stepIdx+1), payload)
				wantErr := len(step.ExpectError) > 0 && string(step.ExpectError) != "null"
				if wantErr {
					if applyErr == nil {
						t.Fatalf("step %d: expected rejection (%s), got acceptance", stepIdx+1, string(step.ExpectError))
					}
					continue
				}
				if applyErr != nil {
					t.Fatalf("step %d: expected acceptance, got error: %v", stepIdx+1, applyErr)
				}
				state = candidate
			}
		})
	}
}

// a2uiDataModelFixture is data_model.json, shared with the web data model test
// (web/packages/ui/tests/dom/surface-conformance.test.tsx): the server applies
// an agent's updateDataModel with setPointer, the browser applies the user's
// own edits with lib/surface.ts, so the suite runs against both.
var a2uiDataModelFixture = filepath.Join("..", "..", "web", "packages", "ui", "tests", "dom", "fixtures", "a2ui-conformance", "data_model.json")

type a2uiDataModelCase struct {
	Name    string              `json:"name"`
	Action  string              `json:"action"`
	Initial json.RawMessage     `json:"initial"`
	Steps   []a2uiDataModelStep `json:"steps"`
}

type a2uiDataModelStep struct {
	Op           string                     `json:"op"`
	Path         string                     `json:"path"`
	Value        json.RawMessage            `json:"value"`
	Expect       json.RawMessage            `json:"expect"`
	ExpectAbsent bool                       `json:"expect_absent"`
	ExpectType   string                     `json:"expect_type"`
	ExpectValues map[string]json.RawMessage `json:"expect_values"`
	ExpectError  json.RawMessage            `json:"expect_error"`
}

// a2uiServerDataModelKnownExceptions lists data_model.yaml cases skipped
// against the server's getPointer and setPointer.
var a2uiServerDataModelKnownExceptions = map[string]string{
	// Findings: spec behavior that differs from the server's pointer code.
	"test_data_model_list_set_and_get":                       "FINDING: spec creates a list for a numeric token under a missing parent (/list/0). The server creates an object {\"0\": ...} (setPointer's nil case, surface_validate.go:766-770); lib/surface.ts creates a list, so server and browser disagree",
	"test_data_model_list_append":                            "FINDING: spec creates a list for /list/0 then appends /list/1. The server creates an object {\"0\", \"1\"} (surface_validate.go:766-770)",
	"test_data_model_creates_nested_structures":              "FINDING: spec creates a list for a numeric token in a new nested path (/a/b/0/c). The server creates an object (surface_validate.go:766-770)",
	"test_data_model_sparse_list_write_pads_with_null":       "FINDING: spec creates a list and pads a sparse write with null. The server creates an object {\"1\": ...} under a missing parent (surface_validate.go:766-770) and refuses an index past an existing list's length (surface_validate.go:728)",
	"test_data_model_rejects_excessive_list_index":           "FINDING: spec allows list indexes up to 10000 (padding) and errors past it. The server errors on any index past the list's length (pointerIndex, surface_validate.go:664-673, 728)",
	"test_data_model_delete_out_of_range_list_index_is_noop": "FINDING: spec treats deleting an index past a list's end as a no-op. The server returns an error (surface_validate.go:728)",
	"test_data_model_normalizes_trailing_slash":              "FINDING: spec normalizes /foo/ to /foo. The server keeps the empty last token and writes key \"\" under foo (pointerTokens, surface_validate.go:677-687)",
	"test_data_model_normalizes_empty_path_segments":         "FINDING: spec collapses empty segments (//a///b// is /a/b). The server keeps them as \"\" keys (pointerTokens, surface_validate.go:677-687)",
	"test_data_model_rejects_forbidden_path_segments":        "FINDING: spec errors on __proto__, constructor and prototype segments. The server stores them as plain keys (Go maps have no prototype; setPointer, surface_validate.go:713); the browser's lib/surface.ts ignores them",

	// The server keeps no observers: the page re-reads the surface it is sent.
	"test_data_model_notifies_exact_path":                                 "the server data model has no observers",
	"test_data_model_notifies_ancestor":                                   "the server data model has no observers",
	"test_data_model_notifies_descendant":                                 "the server data model has no observers",
	"test_data_model_notifies_root_observer":                              "the server data model has no observers",
	"test_data_model_notifies_parent_on_child_write":                      "the server data model has no observers",
	"test_data_model_does_not_notify_unrelated":                           "the server data model has no observers",
	"test_data_model_does_not_notify_prefix_sibling":                      "the server data model has no observers",
	"test_data_model_multiple_observers_same_path":                        "the server data model has no observers",
	"test_data_model_observe_absent_path":                                 "the server data model has no observers",
	"test_data_model_stops_notifying_after_dispose":                       "the server data model has no observers",
	"test_data_model_does_not_notify_unchanged_descendant":                "the server data model has no observers",
	"test_data_model_does_not_notify_same_value_rewrite":                  "the server data model has no observers",
	"test_data_model_reactivity_child_deletion_notifies_parent_and_child": "the server data model has no observers",
	"test_data_model_reactivity_array_element_update_notifies_array":      "the server data model has no observers",
	"test_data_model_reactivity_ancestor_deletion_notifies_descendants":   "the server data model has no observers",
	"test_data_model_notifies_descendant_on_root_replacement":             "the server data model has no observers",
	"test_data_model_set_defensive_copy_isolates_caller_mutation":         "the server decodes every value fresh from the agent's JSON; no caller keeps a reference to mutate",
}

func decodeConformanceValue(t *testing.T, raw json.RawMessage) any {
	t.Helper()
	if len(raw) == 0 {
		return nil
	}
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatalf("decode %s: %v", raw, err)
	}
	return v
}

// cloneConformanceValue deep-copies a JSON value, as the server's all-or-none
// apply leaves the stored model untouched when a write fails.
func cloneConformanceValue(t *testing.T, v any) any {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal model: %v", err)
	}
	return decodeConformanceValue(t, data)
}

// serverSetPointer is updateDataModel's write: the path check, then setPointer.
func serverSetPointer(model any, path string, value any) (any, error) {
	if path != "" && !validPointer(path, false) {
		return nil, fmt.Errorf("%q is not a JSON Pointer", path)
	}
	return setPointer(model, path, value)
}

func TestA2UIConformanceServerDataModel(t *testing.T) {
	t.Parallel()

	raw, err := os.ReadFile(a2uiDataModelFixture)
	if err != nil {
		t.Fatalf("read data_model.json: %v", err)
	}
	var cases []a2uiDataModelCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatalf("unmarshal data_model.json: %v", err)
	}
	seen := make(map[string]bool, len(cases))
	for _, tc := range cases {
		seen[tc.Name] = true
	}
	for name := range a2uiServerDataModelKnownExceptions {
		if !seen[name] {
			t.Fatalf("known exception %q does not match any case in data_model.json", name)
		}
	}

	for _, tc := range cases {
		t.Run(tc.Name, func(t *testing.T) {
			t.Parallel()
			if reason, ok := a2uiServerDataModelKnownExceptions[tc.Name]; ok {
				t.Skip(reason)
			}
			if tc.Action != "data_model" {
				t.Fatalf("unexpected action %q", tc.Action)
			}
			model := decodeConformanceValue(t, tc.Initial)
			if model == nil {
				model = map[string]any{}
			}
			for i, step := range tc.Steps {
				label := fmt.Sprintf("step %d (%s %s)", i+1, step.Op, step.Path)
				var got any
				var stepErr error
				switch step.Op {
				case "get":
					got = getPointer(model, step.Path)
				case "set", "delete":
					value := decodeConformanceValue(t, step.Value)
					if step.Op == "delete" {
						value = nil
					}
					next, err := serverSetPointer(cloneConformanceValue(t, model), step.Path, value)
					if err == nil {
						model = next
					}
					stepErr = err
				default:
					t.Fatalf("%s: unsupported op", label)
				}
				if len(step.ExpectError) > 0 && string(step.ExpectError) != "null" {
					if stepErr == nil && step.Op != "get" {
						t.Fatalf("%s: expected %s, got no error", label, step.ExpectError)
					}
					if step.Op == "get" {
						t.Fatalf("%s: expected %s; the server's get cannot fail", label, step.ExpectError)
					}
					continue
				}
				if stepErr != nil {
					t.Fatalf("%s: unexpected error: %v", label, stepErr)
				}
				if step.Op == "get" {
					switch {
					case step.ExpectAbsent:
						if got != nil {
							t.Fatalf("%s: expected absent, got %#v", label, got)
						}
					case step.ExpectType == "list":
						if _, ok := got.([]any); !ok {
							t.Fatalf("%s: expected a list, got %#v", label, got)
						}
					case step.ExpectType == "object":
						if _, ok := got.(map[string]any); !ok {
							t.Fatalf("%s: expected an object, got %#v", label, got)
						}
					case len(step.Expect) > 0:
						if want := decodeConformanceValue(t, step.Expect); !reflect.DeepEqual(got, want) {
							t.Fatalf("%s: got %#v, want %#v", label, got, want)
						}
					}
				}
				for path, rawWant := range step.ExpectValues {
					if got, want := getPointer(model, path), decodeConformanceValue(t, rawWant); !reflect.DeepEqual(got, want) {
						t.Fatalf("%s: value at %s = %#v, want %#v", label, path, got, want)
					}
				}
			}
		})
	}
}
