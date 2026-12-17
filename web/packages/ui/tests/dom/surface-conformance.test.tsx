import { describe, expect, test } from 'vitest';
import type { Surface } from '../../src/api';
import { applyMessage, get, set } from '../../src/lib/surface';
import rawDataModelCases from './fixtures/a2ui-conformance/data_model.json';
import rawDataModelPointerCases from './fixtures/a2ui-conformance/data_model_pointers.json';

type Model = Record<string, unknown>;

interface DataModelStep {
  op: string;
  path?: string;
  value?: unknown;
  expect?: unknown;
  expect_absent?: boolean;
  expect_type?: 'list' | 'object';
  expect_notified?: string[];
  expect_values?: Record<string, unknown>;
  expect_error?: { category: string; message?: string };
}

interface DataModelCase {
  name: string;
  action: string;
  initial?: Model;
  watch?: string[];
  steps: DataModelStep[];
}

interface PointerMessage {
  version?: string;
  createSurface?: Model;
  updateComponents?: Model;
  updateDataModel?: Model;
  deleteSurface?: Model;
}

interface DataModelPointerStep {
  payload: PointerMessage[];
  expectError?: { category: string; message?: string } | string;
}

interface DataModelPointerCase {
  name: string;
  action: string;
  steps: DataModelPointerStep[];
  expect?: {
    surfaces?: Record<string, { dataModel?: unknown }>;
  };
}

const UAM_CATALOG_ID = 'urn:uam:catalog:v1';

/**
 * Known exceptions for conformance/core/data_model.yaml.
 * Pure observer/reactivity cases are deliberately not implemented by lib/surface.ts.
 * Failing state/error cases are marked "FINDING:".
 */
const DATA_MODEL_KNOWN_EXCEPTIONS: Record<string, string> = {
  // Findings: spec behavior that differs from UAM's lib/surface.ts.
  test_data_model_normalizes_trailing_slash:
    'FINDING: spec normalizes trailing slashes (/foo/ == /foo); UAM splits after leading / without stripping trailing slashes so /foo/ writes key "" under foo (web/packages/ui/src/lib/surface.ts:11-17)',
  test_data_model_normalizes_empty_path_segments:
    'FINDING: spec collapses repeated/trailing slashes (//a///b// -> /a/b, /// -> /); UAM keeps empty segments in tokens() (web/packages/ui/src/lib/surface.ts:11-17)',
  test_data_model_rejects_write_through_primitive:
    'FINDING: spec raises DataError when writing through a primitive intermediate value; UAM silently replaces the primitive with {} or [] (web/packages/ui/src/lib/surface.ts:45-51,61)',
  test_data_model_rejects_write_through_list_primitive:
    'FINDING: spec raises DataError when writing through a primitive list element; UAM silently replaces the element with {} or [] (web/packages/ui/src/lib/surface.ts:45-51,61)',
  test_data_model_rejects_write_through_primitive_root:
    'FINDING: spec raises DataError when writing a child path under a primitive root and keeps the root; UAM silently replaces the primitive root with {} (web/packages/ui/src/lib/surface.ts:45-51,61)',
  test_data_model_rejects_non_numeric_list_segment:
    'FINDING: spec raises DataError on non-numeric list index write; UAM silently returns the unchanged array without throwing (web/packages/ui/src/lib/surface.ts:53-56)',
  test_data_model_rejects_non_numeric_list_segment_intermediate:
    'FINDING: spec raises DataError on non-numeric intermediate list segment; UAM silently returns the unchanged array without throwing (web/packages/ui/src/lib/surface.ts:53-56)',
  test_data_model_rejects_leading_zero_list_index:
    'FINDING: spec rejects leading-zero array indices (RFC 6901 §4) with DataError; UAM uses /^\\d+$/ which matches "01" and writes an expando property "01" onto the array without throwing (web/packages/ui/src/lib/surface.ts:55,61)',
  test_data_model_rejects_forbidden_path_segments:
    'FINDING: spec raises DataError on __proto__, constructor, and prototype segments for both get and set; UAM prevents pollution by returning undefined on get and no-oping on set without throwing (web/packages/ui/src/lib/surface.ts:28,44)',
  test_data_model_delete_absent_deep_path_is_noop:
    'FINDING: spec treats deleting an absent deep path as a no-op; UAM allocates and writes empty intermediate objects ({nonexistent:{child:{}}}) on delete (web/packages/ui/src/lib/surface.ts:45-62)',
  test_data_model_sparse_list_write_pads_with_null:
    'FINDING: spec pads sparse list writes past length with null/absent; UAM deliberately refuses sparse arrays by returning at unchanged (leaving parent key undefined when vivifying) (web/packages/ui/src/lib/surface.ts:36-37,55)',
  test_data_model_rejects_excessive_list_index:
    'FINDING: spec allows sparse list index up to 10000 and raises DataError past 10000; UAM refuses any index > length by returning the unchanged array without throwing (web/packages/ui/src/lib/surface.ts:55)',
  test_data_model_set_defensive_copy_isolates_caller_mutation:
    'FINDING: spec isolates committed data model state from subsequent mutation of the caller value; UAM stores value by reference without cloning (web/packages/ui/src/lib/surface.ts:57-61)',

  // Deliberate omissions: lib/surface.ts exposes pure get/set functions with no observer/subscription or dispose API.
  test_data_model_notifies_exact_path: 'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_notifies_ancestor: 'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_notifies_descendant: 'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_notifies_root_observer: 'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_notifies_parent_on_child_write: 'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_does_not_notify_unrelated: 'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_does_not_notify_prefix_sibling: 'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_multiple_observers_same_path: 'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_observe_absent_path: 'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_stops_notifying_after_dispose: 'UAM lib/surface.ts has no observer/subscription or dispose API',
  test_data_model_does_not_notify_unchanged_descendant: 'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_does_not_notify_same_value_rewrite: 'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_reactivity_child_deletion_notifies_parent_and_child:
    'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_reactivity_array_element_update_notifies_array: 'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_reactivity_ancestor_deletion_notifies_descendants:
    'UAM lib/surface.ts has no observer/subscription API',
  test_data_model_notifies_descendant_on_root_replacement: 'UAM lib/surface.ts has no observer/subscription API',
};

/**
 * Known exceptions for conformance/core/data_model_pointers.yaml.
 * Failing cases are marked "FINDING:".
 */
const DATA_MODEL_POINTERS_KNOWN_EXCEPTIONS: Record<string, string> = {
  test_pointer_reject_leading_zero_array_index:
    'FINDING: spec raises DataError on leading-zero array index (/items/01); UAM applyMessage/set matches /^\\d+$/ and writes expando property "01" onto the array without throwing (web/packages/ui/src/lib/surface.ts:55,61,218-219)',
  test_pointer_reject_write_through_primitive:
    'FINDING: spec raises DataError when writing nested path through a primitive (/user/name/first); UAM applyMessage/set silently overwrites the string with nested objects without throwing (web/packages/ui/src/lib/surface.ts:45-51,61,218-219)',
  test_pointer_reject_non_numeric_array_segment:
    'FINDING: spec raises DataError on non-numeric array segment (/items/invalidKey); UAM applyMessage/set silently returns the unchanged array without throwing (web/packages/ui/src/lib/surface.ts:53-56,218-219)',
};

function assertKnownExceptionsValid(cases: { name: string }[], exceptions: Record<string, string>, suite: string) {
  if (cases.length === 0) throw new Error(`${suite} contains no cases`);
  const names = new Set(cases.map((c) => c.name));
  for (const key of Object.keys(exceptions)) {
    if (!names.has(key)) throw new Error(`known exception ${key} does not match any case in ${suite}`);
  }
}

function mutateInputAt(target: unknown, path: string, value: unknown) {
  if (!target || typeof target !== 'object') {
    throw new Error('mutate_input requires an object or array from the previous set step');
  }
  const segments = path
    .replace(/^\//, '')
    .split('/')
    .map((t) => t.replaceAll('~1', '/').replaceAll('~0', '~'));
  let cur: unknown = target;
  for (let i = 0; i < segments.length - 1; i++) {
    cur = (cur as Model)[segments[i]];
  }
  (cur as Model)[segments[segments.length - 1]] = value;
}

function runDataModelCase(tc: DataModelCase) {
  if (tc.action !== 'data_model') throw new Error(`unexpected action ${tc.action} in ${tc.name}`);
  let model: Model = tc.initial ? structuredClone(tc.initial) : {};
  let lastSetInput: unknown;

  for (const [stepIdx, step] of tc.steps.entries()) {
    const stepLabel = `step ${stepIdx + 1} (${step.op} ${step.path ?? ''})`;
    let caught: unknown = null;
    let didThrow = false;
    let got: unknown;

    try {
      switch (step.op) {
        case 'get':
          got = get(model, step.path ?? '');
          break;
        case 'set': {
          const input = structuredClone(step.value);
          lastSetInput = input;
          model = set(model, step.path ?? '', input);
          break;
        }
        case 'delete':
          model = set(model, step.path ?? '', null);
          break;
        case 'mutate_input':
          mutateInputAt(lastSetInput, step.path ?? '', structuredClone(step.value));
          break;
        default:
          throw new Error(`unsupported op ${step.op} in ${tc.name} ${stepLabel}`);
      }
    } catch (err) {
      didThrow = true;
      caught = err;
    }

    if (step.expect_error) {
      expect(didThrow, `${stepLabel}: expected ${step.expect_error.category}, got no error`).toBe(true);
      continue;
    }
    if (didThrow) {
      throw new Error(`${stepLabel}: unexpected error: ${String(caught)}`);
    }

    if (step.op === 'get') {
      if (step.expect_absent) {
        expect(got, `${stepLabel}: expected absent`).toBeUndefined();
      } else if (step.expect_type === 'list') {
        expect(Array.isArray(got), `${stepLabel}: expected list`).toBe(true);
      } else if (step.expect_type === 'object') {
        expect(got !== null && typeof got === 'object' && !Array.isArray(got), `${stepLabel}: expected object`).toBe(
          true,
        );
      } else if ('expect' in step) {
        expect(got, stepLabel).toEqual(step.expect);
      }
    }

    if (step.expect_values) {
      for (const [watchPath, expected] of Object.entries(step.expect_values)) {
        expect(get(model, watchPath), `${stepLabel}: watched value at ${watchPath}`).toEqual(expected);
      }
    }
  }
}

function substituteBasicCatalogId(message: PointerMessage): PointerMessage {
  const cloned = structuredClone(message);
  if (cloned.createSurface && cloned.createSurface.catalogId === 'basic') {
    cloned.createSurface.catalogId = UAM_CATALOG_ID;
  }
  return cloned;
}

function messageSurfaceId(message: PointerMessage): string {
  const body = message.createSurface ?? message.updateComponents ?? message.updateDataModel ?? message.deleteSurface;
  return String(body?.surfaceId ?? '');
}

function runDataModelPointerCase(tc: DataModelPointerCase) {
  if (tc.action !== 'validate') throw new Error(`unexpected action ${tc.action} in ${tc.name}`);
  const surfaces = new Map<string, Surface>();

  for (const [stepIdx, step] of tc.steps.entries()) {
    const stepLabel = `step ${stepIdx + 1}`;
    const candidate = new Map<string, Surface>(
      Array.from(surfaces.entries(), ([id, surface]) => [id, structuredClone(surface)]),
    );
    let didThrow = false;
    let caught: unknown = null;

    try {
      for (const rawMsg of step.payload) {
        const msg = substituteBasicCatalogId(rawMsg);
        const sid = messageSurfaceId(msg);
        const next = applyMessage(candidate.get(sid) ?? null, msg, `conformance-${stepIdx + 1}`);
        if (next) candidate.set(next.surface_id, next);
      }
    } catch (err) {
      didThrow = true;
      caught = err;
    }

    if (step.expectError) {
      expect(didThrow, `${stepLabel}: expected rejection, got no error`).toBe(true);
      continue;
    }
    if (didThrow) {
      throw new Error(`${stepLabel}: unexpected error: ${String(caught)}`);
    }

    surfaces.clear();
    for (const [id, surface] of candidate.entries()) surfaces.set(id, surface);
  }

  if (tc.expect?.surfaces) {
    for (const [surfaceId, expected] of Object.entries(tc.expect.surfaces)) {
      const surface = surfaces.get(surfaceId);
      expect(surface, `expected surface ${surfaceId}`).toBeDefined();
      if ('dataModel' in expected) {
        expect(surface?.data_model, `surface ${surfaceId} dataModel`).toEqual(expected.dataModel);
      }
    }
  }
}

const dataModelCases = rawDataModelCases as DataModelCase[];
const dataModelPointerCases = rawDataModelPointerCases as DataModelPointerCase[];

assertKnownExceptionsValid(dataModelCases, DATA_MODEL_KNOWN_EXCEPTIONS, 'data_model.json');
assertKnownExceptionsValid(dataModelPointerCases, DATA_MODEL_POINTERS_KNOWN_EXCEPTIONS, 'data_model_pointers.json');

describe('A2UI data_model conformance', () => {
  for (const tc of dataModelCases) {
    if (tc.name in DATA_MODEL_KNOWN_EXCEPTIONS) {
      test.skip(tc.name, () => {});
      continue;
    }
    test(tc.name, () => runDataModelCase(tc));
  }
});

describe('A2UI data_model_pointers conformance', () => {
  for (const tc of dataModelPointerCases) {
    if (tc.name in DATA_MODEL_POINTERS_KNOWN_EXCEPTIONS) {
      test.skip(tc.name, () => {});
      continue;
    }
    test(tc.name, () => runDataModelPointerCase(tc));
  }
});
