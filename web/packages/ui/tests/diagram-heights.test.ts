// The height each diagram was last drawn at: kept by a hash of its source, the last 200 of them.
import assert from 'node:assert/strict';
import test from 'node:test';

const store = new Map<string, string>([['uam.diagramHeights', '{"dbad":"tall"}']]);
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  },
});
const { drawnHeight, keepDrawnHeight, KEPT_HEIGHTS } = await import('../src/lib/diagramHeights.ts');
const saved = () => JSON.parse(store.get('uam.diagramHeights')!) as Record<string, unknown>;

test('a drawn height comes back for the same source, and only a hash of the source is stored', () => {
  assert.equal(drawnHeight('graph TD; Secret-->B'), undefined);
  keepDrawnHeight('graph TD; Secret-->B', 196);
  assert.equal(drawnHeight('graph TD; Secret-->B'), 196);
  assert.equal(drawnHeight('graph TD; Secret-->C'), undefined);
  assert.doesNotMatch(store.get('uam.diagramHeights')!, /Secret/);
  const writes = store.get('uam.diagramHeights');
  keepDrawnHeight('graph TD; Secret-->B', 196);
  assert.equal(store.get('uam.diagramHeights'), writes);
});

test('the oldest heights give way to new ones, and one drawn again counts as new', () => {
  keepDrawnHeight('first', 100);
  keepDrawnHeight('second', 100);
  for (let i = 0; i < KEPT_HEIGHTS - 2; i++) keepDrawnHeight(`diagram ${i}`, 150);
  keepDrawnHeight('first', 140);
  keepDrawnHeight('one more', 150);
  assert.equal(Object.keys(saved()).length, KEPT_HEIGHTS);
  assert.equal(drawnHeight('first'), 140);
  assert.equal(drawnHeight('second'), undefined);
});
