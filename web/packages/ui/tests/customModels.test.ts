import assert from 'node:assert/strict';
import test from 'node:test';
import { customProviders, matchingIds, storedModels, withProvider } from '../src/lib/customModels.ts';

const conn = { base_url: 'https://ollama.com/v1', api_key_env: 'UAM_BYOM_OLLAMA' };
const list = [
  { name: 'ollama', ...conn, model_id: 'gpt-oss:20b', display_name: 'GPT-OSS', key_present: true },
  {
    name: 'router',
    base_url: 'https://openrouter.ai/api/v1',
    api_key_env: 'UAM_BYOM_ROUTER',
    model_id: 'x/y',
    key_present: false,
  },
  { name: 'ollama', ...conn, model_id: 'qwen3.5:397b', key_present: true },
];

test('providers group their models in first-seen order', () => {
  const groups = customProviders(list);
  assert.deepEqual(
    groups.map((g) => [g.name, g.models.map((m) => m.model_id), g.key_present]),
    [
      ['ollama', ['gpt-oss:20b', 'qwen3.5:397b'], true],
      ['router', ['x/y'], false],
    ],
  );
});

test('saving a provider replaces its models in place and keeps display names', () => {
  const next = withProvider(list, 'ollama', { name: 'ollama', ...conn }, ['gpt-oss:20b', 'kimi-k2:1t', 'kimi-k2:1t']);
  assert.deepEqual(
    next.map((m) => `${m.name}/${m.model_id}`),
    ['ollama/gpt-oss:20b', 'ollama/kimi-k2:1t', 'router/x/y'],
  );
  assert.equal(next[0].display_name, 'GPT-OSS');
  assert.equal(next[1].display_name, 'kimi-k2:1t');
  assert.ok(next.every((m) => !('key_present' in m)));
});

test('replacing an interleaved provider keeps its first position and surrounding providers', () => {
  const models = [
    list[1],
    list[0],
    { name: 'local', base_url: 'http://localhost/v1', api_key_env: 'LOCAL', model_id: 'm' },
    list[2],
  ];
  const before = structuredClone(models);
  const next = withProvider(models, 'ollama', { name: 'renamed', ...conn }, ['qwen3.5:397b']);
  assert.deepEqual(
    next.map((m) => `${m.name}/${m.model_id}`),
    ['router/x/y', 'renamed/qwen3.5:397b', 'local/m'],
  );
  assert.deepEqual(models, before);
});

test('a new provider is appended; no models removes a provider', () => {
  assert.deepEqual(
    withProvider(list, undefined, { name: 'local', base_url: 'http://127.0.0.1:1/v1', api_key_env: 'UAM_BYOM_L' }, [
      'm',
    ]).map((m) => m.name),
    ['ollama', 'router', 'ollama', 'local'],
  );
  assert.deepEqual(
    withProvider(list, 'ollama', { name: 'ollama', ...conn }, []).map((m) => m.name),
    ['router'],
  );
  assert.deepEqual(storedModels(list).length, 3);
});

test('the checklist search matches IDs case-insensitively', () => {
  assert.deepEqual(matchingIds(['gpt-oss:20b', 'Qwen3.5:397b', 'kimi'], ' QWEN '), ['Qwen3.5:397b']);
  assert.deepEqual(matchingIds(['a', 'b'], ''), ['a', 'b']);
});

test('efforts stay with one chat model and follow the selected API', () => {
  const provider = { name: 'ollama', ...conn, wire_api: 'responses' as const };
  const ids = ['one', 'two'];
  const efforts = new Map([['one', ['high', 'none']]]);
  const enabled = withProvider([], undefined, provider, ids, [], new Map(), efforts);
  assert.deepEqual(
    enabled.map((m) => m.efforts),
    [['none', 'high'], undefined],
  );
  assert.deepEqual(withProvider(enabled, 'ollama', provider, ['one'])[0].efforts, ['none', 'high']);
  assert.deepEqual(withProvider(enabled, 'ollama', { ...provider, wire_api: 'completions' }, ids)[0].efforts, ['high']);
  const roles = new Map([['one', { role: 'decision' as const, system_one: true }]]);
  assert.equal(withProvider(enabled, 'ollama', provider, ids, [], roles)[0].efforts, undefined);
});

test('vision is opt-in per model and survives edits and removal of other models', () => {
  const provider = { name: 'ollama', ...conn };
  const ids = ['gpt-oss:20b', 'qwen3.5:397b'];
  const enabled = withProvider(list, 'ollama', provider, ids, ['qwen3.5:397b']);
  assert.equal(enabled[0].vision ?? false, false);
  assert.equal(enabled[1].vision, true);
  assert.deepEqual(enabled[2], storedModels(list)[1]);
  const kept = withProvider(enabled, 'ollama', provider, ['qwen3.5:397b']);
  assert.equal(kept[0].vision, true);
  assert.equal(withProvider(kept, 'ollama', provider, ['qwen3.5:397b'], [])[0].vision ?? false, false);
  assert.equal(withProvider(list, undefined, { ...provider, name: 'new' }, ['m'])[3].vision ?? false, false);
});
