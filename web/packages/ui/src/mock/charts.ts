// Development-only: the chart routes of the in-browser mock service (see install.ts). One Task,
// t-chart, drew four charts with uam_chart.

import type { Chart } from '../api';

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const days = Array.from({ length: 30 }, (_, i) => `09-${String(i + 1).padStart(2, '0')}`);
const commits = [3, 5, 2, 0, 0, 7, 4, 6, 3, 2, 0, 1, 8, 5, 4, 3, 6, 0, 0, 9, 4, 5, 3, 2, 6, 0, 1, 4, 7, 5];

export const MOCK_CHARTS: Record<string, Chart> = {
  'call-chart-1': {
    title: 'Commits per day, September',
    kind: 'line',
    x_label: 'Day',
    y_label: 'Commits',
    command:
      'git log --since=2026-09-01 --until=2026-10-01 --date=format:%m-%d --format=%ad | sort | uniq -c | awk \'BEGIN{print "day,commits"}{print $2","$1}\'',
    format: 'csv',
    x: 'day',
    y: ['commits'],
    labels: days,
    series: [{ name: 'commits', values: commits }],
    at: ago(12),
  },
  'call-chart-2': {
    title: 'Lines of code per file type',
    kind: 'bar',
    x_label: 'File type',
    y_label: 'Lines',
    command: "git ls-files | sed -n 's/.*\\.//p' | sort | uniq -c",
    format: 'csv',
    x: 'type',
    y: ['lines'],
    labels: ['go', 'tsx', 'ts', 'md', 'css', 'yml'],
    series: [{ name: 'lines', values: [41280, 18950, 9120, 4310, 1180, 640] }],
    at: ago(11),
  },
  'call-chart-3': {
    title: 'Changes per week, by area',
    kind: 'line',
    x_label: 'Week',
    y_label: 'Lines changed',
    format: 'csv',
    x: 'week',
    y: ['web', 'go', 'docs', 'tests'],
    labels: ['W31', 'W32', 'W33', 'W34', 'W35', 'W36', 'W37', 'W38', 'W39', 'W40'],
    series: [
      { name: 'web', values: [1820, 2410, 1960, 3120, 2780, 3540, 2990, 4210, 3870, 4460] },
      { name: 'go', values: [2650, 2210, 2980, 2540, 3310, 2870, 3620, 3150, 2760, 3380] },
      { name: 'docs', values: [420, 610, 380, 920, 540, 1180, 760, 640, 1320, 890] },
      { name: 'tests', values: [1240, 1580, 1310, 1960, 1720, 2140, 1880, 2510, 2290, 2730] },
    ],
    at: ago(10),
  },
  'call-chart-4': {
    title: 'CI runs per week, with failures and retries',
    kind: 'bar',
    x_label: 'Week',
    y_label: 'Runs',
    format: 'csv',
    x: 'week',
    y: ['runs', 'failed', 'retried'],
    labels: ['W33', 'W34', 'W35', 'W36', 'W37', 'W38', 'W39', 'W40'],
    series: [
      { name: 'runs', values: [184, 212, 197, 248, 231, 266, 289, 254] },
      { name: 'failed', values: [22, 31, 18, 40, 27, 35, 24, 19] },
      { name: 'retried', values: [41, 52, 37, 66, 49, 58, 45, 38] },
    ],
    at: ago(10),
  },
};

export function chartRoute(method: string, url: URL): Response | null {
  if (method !== 'GET' || !/^\/api\/sessions\/[^/]+\/chart$/.test(url.pathname)) return null;
  const chart = MOCK_CHARTS[url.searchParams.get('call') ?? ''];
  return new Response(JSON.stringify(chart ?? { error: 'chart not found' }), {
    status: chart ? 200 : 404,
    headers: { 'Content-Type': 'application/json' },
  });
}
