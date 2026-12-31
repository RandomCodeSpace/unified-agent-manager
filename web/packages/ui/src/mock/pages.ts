import type { Artifact } from '../api';

/** The pages that a demo thread published: one in two versions, and one more. The first was new at `at`. */
export function publishedPages(at: string): Artifact[] {
  const before = (minutes: number) => new Date(new Date(at).getTime() - minutes * 60_000).toISOString();
  return [
    {
      id: 'page-order',
      title: 'Replay order report',
      source: 'reports/replay-order',
      versions: [
        { version: 1, at: before(11), entry: 'index.html', files: 3, bytes: 20_480 },
        { version: 2, at, entry: 'index.html', files: 3, bytes: 40_960 },
      ],
    },
    {
      id: 'page-timing',
      title: 'Timing table',
      source: 'reports/timing',
      versions: [{ version: 1, at: before(4), entry: 'index.html', files: 3, bytes: 20_480 }],
    },
  ];
}
