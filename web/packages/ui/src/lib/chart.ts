/** Charts an agent draws with `uam_chart` (docs/guide/agents-and-automation.md "Charts"): what Nodaic's charts do not do. */
import type { Chart } from '../api';

/** The rows as CSV, x first: what Copy CSV puts on the clipboard. */
export function chartCsv(chart: Pick<Chart, 'x' | 'labels' | 'series'>): string {
  const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const head = [chart.x, ...chart.series.map((s) => s.name)].map(cell).join(',');
  const rows = chart.labels.map((label, i) => [cell(label), ...chart.series.map((s) => String(s.values[i]))].join(','));
  return [head, ...rows].join('\n') + '\n';
}

// Keep the saved precision in the table and tooltip. Tiny values must never read as zero.
const exact = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 17 });
export const formatCell = (v: number) =>
  (Math.abs(v) > 0 && Math.abs(v) < 1e-6) || Math.abs(v) >= 1e21 ? String(v) : exact.format(v);
