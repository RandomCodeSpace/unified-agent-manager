import { useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, taskName, type SearchResults, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { useTaskActions } from '../taskActions';
import { rowClass as baseRowClass } from '../ui/button';
import { uamText } from '../ui/uam';

/** The name matches the search shows; the status line counts the rest. */
export const SPOTLIGHT_CAP = 50;

/** Words shorter than this search names only: a prefix that short matches nearly every conversation. */
const CONVERSATION_QUERY = 3;

/**
 * The Threads whose conversation holds the search words, under the name matches: the Copilot CLI's own index, read
 * once typing pauses, and the previous read is cancelled. A Thread `listed` there is not listed again.
 */
export function ConversationHits({
  query,
  sessions,
  listed,
}: Readonly<{ query: string; sessions: SessionSummary[]; listed: ReadonlySet<string> }>) {
  const api = useApi();
  const a = useTaskActions();
  const q = query.trim();
  const [result, setResult] = useState<{ q: string; data?: SearchResults; error?: string } | null>(null);
  useEffect(() => {
    if (q.length < CONVERSATION_QUERY) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.search(q, controller.signal).then(
        (data) => setResult({ q, data }),
        (err: unknown) => {
          if (!controller.signal.aborted) setResult({ q, error: describeError(err) });
        },
      );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, q]);
  if (q.length < CONVERSATION_QUERY) return null;
  const shown = result?.q === q ? result : null;
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const found = shown?.data?.hits.filter((h) => byId.has(h.thread_id)) ?? [];
  const hits = found.filter((h) => !listed.has(h.thread_id));
  if (found.length > 0 && hits.length === 0) return null;
  let note = '';
  if (!shown) note = 'Searching conversations…';
  else if (shown.error) note = shown.error;
  else if (shown.data && !shown.data.available) note = shown.data.reason ?? '';
  else if (hits.length === 0) note = 'No conversation mentions it.';
  return (
    <section aria-label="In conversations" className="mt-4 flex flex-col gap-1">
      <h2 className="px-2 py-1 text-caption text-muted">In conversations</h2>
      {note && (
        <p role="status" className={cn('px-2 text-caption', shown?.error ? 'text-error' : 'text-muted')}>
          {note}
        </p>
      )}
      {hits.length > 0 && (
        <ul className="flex flex-col gap-1 animate-fade-in">
          {hits.map((h) => {
            const s = byId.get(h.thread_id)!;
            return (
              <li key={h.thread_id}>
                <button
                  type="button"
                  data-hit=""
                  onClick={() => a.select(s.id)}
                  className={cn(
                    baseRowClass,
                    'flex-col items-stretch gap-0.5 px-2.5 py-2 text-caption focus-visible:-outline-offset-2',
                  )}
                >
                  <span className="truncate text-ui text-ink">{uamText(taskName(s))}</span>
                  <span className="line-clamp-2 text-muted">
                    {h.snippet.map((p, i) =>
                      p.match ? (
                        <mark key={i} className="bg-transparent font-medium text-ink">
                          {p.text}
                        </mark>
                      ) : (
                        <span key={i}>{p.text}</span>
                      ),
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
