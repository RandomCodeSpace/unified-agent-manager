import { FileText, Sparkles, Undo2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, routeMissing, type SpecSuggestion, type SpecSuggestions } from '../../api';
import { cn } from '../../lib/cn';
import { Button } from '../ui/button';

/** A suggestion's key, as its `data-suggestion` names it. */
export const suggestionKey = (e: Pick<SpecSuggestion, 'source' | 'id'>) => `${e.source}:${e.id}`;

/** When the suggestions were checked: "Checked today after the catalog changed", or the day. */
export function checkedText(at?: string) {
  if (!at) return '';
  const day = new Date(at);
  const today = day.toDateString() === new Date().toDateString();
  return `Checked ${today ? 'today' : day.toLocaleDateString([], { month: 'short', day: 'numeric' })} after the catalog changed`;
}

/**
 * The Spec Kit extensions suggested for Project `projectId`, read while `on`. "Not useful" hides a row at once and turns
 * it into an undo line until the view closes; Undo and `reload` read the list again (the service keeps the ranking, so
 * no Utility call runs).
 */
export function useSuggestions(projectId: string | undefined, on: boolean) {
  const api = useApi();
  const [reload, setReload] = useState({ n: 0, refresh: false });
  const [got, setGot] = useState<{
    project: string;
    n: number;
    data: SpecSuggestions | null;
    error: string;
    missing: boolean;
  } | null>(null);
  const [hidden, setHidden] = useState<{ project: string; keys: string[] }>({ project: '', keys: [] });
  const [actionError, setActionError] = useState('');
  useEffect(() => {
    if (!projectId || !on) return;
    const controller = new AbortController();
    api.specSuggestions(projectId, reload.refresh, controller.signal).then(
      (data) => setGot({ project: projectId, n: reload.n, data, error: '', missing: false }),
      (e: unknown) => {
        if (controller.signal.aborted) return;
        setGot((cur) => ({
          project: projectId,
          n: reload.n,
          // A failed read again keeps the list it had.
          data: cur?.project === projectId ? cur.data : null,
          error: routeMissing(e) ? '' : describeError(e),
          missing: routeMissing(e),
        }));
      },
    );
    return () => controller.abort();
  }, [api, projectId, on, reload]);
  const mine = on && projectId && got?.project === projectId ? got : null;
  const keys = hidden.project === projectId ? hidden.keys : [];
  const setKeys = (change: (keys: string[]) => string[]) =>
    setHidden((h) => ({ project: projectId ?? '', keys: change(h.project === projectId ? h.keys : []) }));
  return {
    data: mine?.data && mine.data.on ? mine.data : null,
    loading: !!on && !!projectId && !mine?.missing && (!mine || mine.n !== reload.n),
    error: mine?.error ?? '',
    actionError,
    /** The keys marked "Not useful" in this view, shown as undo lines. */
    hidden: keys,
    reload: (refresh = false) => setReload((r) => ({ n: r.n + 1, refresh })),
    dismiss(row: SpecSuggestion) {
      if (!projectId) return;
      const key = suggestionKey(row);
      setActionError('');
      setKeys((k) => [...k.filter((x) => x !== key), key]);
      api.changeSpecSuggestion(projectId, { action: 'dismiss', id: row.id, source: row.source }).catch((e: unknown) => {
        setKeys((k) => k.filter((x) => x !== key));
        setActionError(`Could not mark ${row.name} not useful: ${describeError(e)}`);
      });
    },
    undo(row: SpecSuggestion) {
      if (!projectId) return;
      const key = suggestionKey(row);
      setActionError('');
      api.changeSpecSuggestion(projectId, { action: 'undo', id: row.id, source: row.source }).then(
        () => {
          setKeys((k) => k.filter((x) => x !== key));
          setReload((r) => ({ n: r.n + 1, refresh: false }));
        },
        (e: unknown) => setActionError(`Could not suggest ${row.name} again: ${describeError(e)}`),
      );
    },
  };
}

export type SuggestionsControl = ReturnType<typeof useSuggestions>;

/**
 * The rows to show: the suggestions in order, each one marked "Not useful" here as an undo line in its place, and after
 * a read again the ones dismissed here at the end, still as undo lines.
 */
export function shownRows(data: SpecSuggestions, hidden: string[]) {
  const rows = data.suggestions.map((row) => ({ row, undo: hidden.includes(suggestionKey(row)) }));
  const later = data.dismissed.filter((row) => hidden.includes(suggestionKey(row))).map((row) => ({ row, undo: true }));
  return [...rows, ...later];
}

/** Dismissed for the Project, here or before: the ones "N dismissed · Show" counts and lists. */
export function dismissedRows(data: SpecSuggestions, hidden: string[]) {
  const here = data.suggestions.filter((row) => hidden.includes(suggestionKey(row)));
  const before = data.dismissed.filter((row) => !here.some((h) => suggestionKey(h) === suggestionKey(row)));
  return [...before, ...here];
}

/** "Bug Triage Workflow won't be suggested for ledger-app again." with Undo, in a dismissed row's place. */
export function UndoLine({
  row,
  project,
  onUndo,
}: Readonly<{ row: SpecSuggestion; project: string; onUndo: () => void }>) {
  return (
    <li
      aria-label={`${row.name}, not useful`}
      data-suggestion={suggestionKey(row)}
      className="flex items-start gap-2 py-2.5 text-caption text-muted"
    >
      <X aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="font-medium text-body">{row.name}</span> won&rsquo;t be suggested for {project} again.
      </span>
      <Button variant="link" className="shrink-0" aria-label={`Undo: suggest ${row.name} again`} onClick={onUndo}>
        <Undo2 />
        Undo
      </Button>
    </li>
  );
}

/** Where a row's reason comes from: the Project's facts (with the matched files unless `short`) or the Utility model. */
function Source({ row, short }: Readonly<{ row: SpecSuggestion; short: boolean }>) {
  if (row.by === 'utility')
    return (
      <p className="flex items-center gap-1.5 text-caption text-muted">
        <Sparkles aria-hidden="true" className="size-3.5 shrink-0" />
        Reason by the Utility model
      </p>
    );
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-muted">
      <FileText aria-hidden="true" className="size-3.5 shrink-0" />
      From Project facts
      {!short &&
        row.facts.map((f) => (
          <span key={f} className="contents">
            <span aria-hidden="true">·</span>
            <code className="font-mono text-code-sm break-all text-body">{f}</code>
          </span>
        ))}
    </p>
  );
}

/**
 * One suggestion with Install and "Not useful". `short` is the Feature panel's: the buttons under the reason and the
 * source without its files.
 */
export function SuggestionRow({
  row,
  short = false,
  busy,
  onInstall,
  onDismiss,
}: Readonly<{
  row: SpecSuggestion;
  short?: boolean;
  busy: boolean;
  onInstall: () => void;
  onDismiss: () => void;
}>) {
  const buttons = (
    <div className={cn('flex shrink-0 items-center gap-1', !short && 'ml-auto')}>
      <Button size="sm" variant="ink" aria-label={`Install ${row.name}`} disabled={busy} onClick={onInstall}>
        Install
      </Button>
      <Button size="sm" variant="ghost" aria-label={`${row.name} is not useful`} onClick={onDismiss}>
        Not useful
      </Button>
    </div>
  );
  return (
    <li
      aria-label={row.name}
      data-suggestion={suggestionKey(row)}
      className="flex flex-wrap items-start gap-x-3 gap-y-2 py-2.5 first:pt-0 last:pb-0"
    >
      <span
        aria-hidden="true"
        className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-fill text-ui font-semibold text-body"
      >
        {row.name.charAt(0).toUpperCase()}
      </span>
      <div className={cn('flex min-w-0 flex-1 flex-col gap-1', !short && 'basis-56')}>
        <p className="flex flex-wrap items-baseline gap-x-1.5 text-ui font-semibold text-ink">
          {row.name}
          {!short && (
            <span className="text-caption font-normal text-muted">
              {[row.version, row.author].filter(Boolean).join(' · ')}
            </span>
          )}
        </p>
        <p className="text-ui text-body">{row.reason}</p>
        <Source row={row} short={short} />
        {short && <div className="mt-1">{buttons}</div>}
      </div>
      {!short && buttons}
    </li>
  );
}
