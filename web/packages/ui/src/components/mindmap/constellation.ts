import type { MindMapConcept, MindMapGraph, MindMapTheme } from '../../api';

// The map's layout: one round cluster per theme, laid out in rows, with each
// theme's concepts on a sunflower spiral, heaviest in the middle. Pure
// geometry, computed once per graph; nothing here animates.

export interface Star {
  concept: MindMapConcept;
  x: number;
  y: number;
  r: number;
  /** The label sits on the side away from the cluster's centre. */
  labelAbove: boolean;
  /** One of its theme's three heaviest: named even when nothing is selected. */
  named: boolean;
}

export interface Cluster {
  theme: MindMapTheme;
  x: number;
  y: number;
  r: number;
}

export interface Constellation {
  width: number;
  height: number;
  clusters: Cluster[];
  stars: Record<string, Star>;
}

const GOLDEN_ANGLE = 2.39996;
const MIN_STEP = 52;
/** Room around a cluster's outermost stars for their labels and the theme's name. */
const LABEL_ROOM = 60;
const CLUSTER_GAP = 16;

const starRadius = (weight: number) => 4 + 3.2 * Math.sqrt(Math.max(0, weight));

/** A star's label on the map: at most two short lines, the second cut with an ellipsis. The full text stays in the details. */
export function wrapLabel(label: string, max = 22): string[] {
  const words = label.trim().split(/\s+/);
  const lines = [''];
  for (const word of words) {
    const line = lines[lines.length - 1];
    if (!line) lines[lines.length - 1] = word;
    else if (line.length + 1 + word.length <= max) lines[lines.length - 1] = `${line} ${word}`;
    else lines.push(word);
  }
  const clip = (line: string) => `${line.slice(0, max - 1).trimEnd()}…`;
  const fit = (line: string) => (line.length > max ? clip(line) : line);
  if (lines.length <= 2) return lines.map(fit);
  // More text than two lines hold: the second line runs on and is cut.
  return [fit(lines[0]), clip(`${lines[1]} ${lines[2]}`)];
}

export function layoutConstellation(graph: MindMapGraph): Constellation {
  const groups = graph.themes
    .map((theme) => {
      const list = graph.concepts
        .filter((c) => c.theme === theme.id)
        .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
      if (!list.length) return null;
      const r0 = starRadius(list[0].weight);
      // The two heaviest sit closest together, so they set the spiral's pitch.
      const step = Math.max(MIN_STEP, r0 + (list[1] ? starRadius(list[1].weight) : 0) + 8);
      return { theme, list, step, r: step * Math.sqrt(list.length - 1) + r0 + LABEL_ROOM };
    })
    .filter((g) => g !== null);
  if (!groups.length) return { width: 1, height: 1, clusters: [], stars: {} };

  // A grid: each column is as wide as its largest cluster and each row as tall, so nothing overlaps.
  const rows = Math.max(1, Math.round(Math.sqrt(groups.length / 1.6)));
  const cols = Math.ceil(groups.length / rows);
  const colW = Array.from({ length: cols }, () => 0);
  const rowH = Array.from({ length: rows }, () => 0);
  groups.forEach((g, n) => {
    const size = 2 * g.r + CLUSTER_GAP;
    colW[n % cols] = Math.max(colW[n % cols], size);
    rowH[Math.floor(n / cols)] = Math.max(rowH[Math.floor(n / cols)], size);
  });
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const width = sum(colW);
  const clusters: Cluster[] = [];
  const stars: Record<string, Star> = {};
  groups.forEach((g, n) => {
    const col = n % cols;
    const row = Math.floor(n / cols);
    // A short last row is centred.
    const inRow = Math.min(cols, groups.length - row * cols);
    const x = (width - sum(colW.slice(0, inRow))) / 2 + sum(colW.slice(0, col)) + colW[col] / 2;
    const y = sum(rowH.slice(0, row)) + rowH[row] / 2;
    clusters.push({ theme: g.theme, x, y, r: g.r });
    g.list.forEach((concept, i) => {
      const d = g.step * Math.sqrt(i);
      const a = i * GOLDEN_ANGLE + 0.6;
      const sy = y + Math.sin(a) * d;
      stars[concept.id] = {
        concept,
        x: x + Math.cos(a) * d,
        y: sy,
        r: starRadius(concept.weight),
        labelAbove: sy <= y,
        named: i < 3,
      };
    });
  });
  return { width, height: sum(rowH), clusters, stars };
}
