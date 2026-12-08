import assert from 'node:assert/strict';
import test from 'node:test';
import { layoutConstellation, wrapLabel } from '../src/components/mindmap/constellation.ts';

// `sizes` gives each theme's concept count; `weight` picks a concept's weight from its index.
function graph(sizes, weight = (i) => 1 + (i % 7)) {
  const themes = sizes.map((_, t) => ({ id: `t${t}`, label: `Theme ${t}`, color: '#888888' }));
  const concepts = sizes.flatMap((n, t) =>
    Array.from({ length: n }, (_, i) => ({
      id: `t${t}-c${i}`,
      label: `Concept ${i}`,
      theme: `t${t}`,
      weight: weight(i),
    })),
  );
  return { themes, concepts, links: [] };
}

test('every concept gets a place inside its own cluster, and nothing overlaps', () => {
  for (const sizes of [[1], [6, 6, 5, 5, 5], [40, 3, 1, 12, 7, 2], [9, 9, 9, 9, 9, 9, 9, 9]]) {
    for (const weight of [undefined, () => 50]) {
      const g = graph(sizes, weight);
      const layout = layoutConstellation(g);
      const stars = Object.values(layout.stars);
      assert.equal(stars.length, g.concepts.length);
      for (const s of stars) {
        const c = layout.clusters.find((x) => x.theme.id === s.concept.theme);
        assert.ok(Math.hypot(s.x - c.x, s.y - c.y) + s.r <= c.r, `${s.concept.id} sits inside its cluster`);
      }
      for (const c of layout.clusters) {
        assert.ok(c.x - c.r >= 0 && c.x + c.r <= layout.width && c.y - c.r >= 0 && c.y + c.r <= layout.height);
        for (const d of layout.clusters) {
          if (c !== d) assert.ok(Math.hypot(c.x - d.x, c.y - d.y) >= c.r + d.r, 'clusters keep apart');
        }
      }
      for (const a of stars) {
        for (const b of stars) {
          if (a !== b)
            assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r, `${a.concept.id} clear of ${b.concept.id}`);
        }
      }
    }
  }
});

test('the heaviest concept sits in the middle and each theme names its three heaviest', () => {
  const layout = layoutConstellation(graph([6], (i) => [3, 9, 1, 7, 5, 2][i]));
  const [cluster] = layout.clusters;
  const heaviest = layout.stars['t0-c1'];
  assert.deepEqual([heaviest.x, heaviest.y], [cluster.x, cluster.y]);
  const named = Object.values(layout.stars)
    .filter((s) => s.named)
    .map((s) => s.concept.id)
    .sort();
  assert.deepEqual(named, ['t0-c1', 't0-c3', 't0-c4']);
});

test('a theme with no concepts takes no room, and an empty graph lays out to nothing', () => {
  assert.equal(layoutConstellation(graph([4, 0, 4])).clusters.length, 2);
  assert.deepEqual(layoutConstellation(graph([])).clusters, []);
});

test('the same graph always lays out the same way', () => {
  assert.deepEqual(layoutConstellation(graph([5, 8, 3])), layoutConstellation(graph([5, 8, 3])));
});

test('a label wraps to at most two short lines and says when it was cut', () => {
  assert.deepEqual(wrapLabel('Fail closed'), ['Fail closed']);
  assert.deepEqual(wrapLabel('Keep pull requests small and focused'), ['Keep pull requests', 'small and focused']);
  const cut = wrapLabel('Test observable behavior over implementation details');
  assert.equal(cut.length, 2);
  assert.ok(cut[1].endsWith('…'));
  assert.ok(cut.every((line) => line.length <= 22));
  assert.deepEqual(wrapLabel('Supercalifragilisticexpialidocious'), ['Supercalifragilisticex'.slice(0, 21) + '…']);
});
