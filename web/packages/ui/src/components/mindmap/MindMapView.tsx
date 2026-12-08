import { CalendarRange, FileText, Globe, History, Inbox as InboxIcon, Orbit, Play, Search, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  type MindMapActivityWeek,
  type MindMapInboxCard,
  type MindMapRulesResponse,
  type MindMapRunRecord,
  type MindMapStatus,
} from '../../api';
import { cn } from '../../lib/cn';
import { subscribeMindMap } from '../../lib/mindmapEvents';
import { BAR_BOX, Note, Skeleton, Spinner, VIEW_BAR, WorkingMark } from '../common';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { InboxView } from './InboxView';
import { RunNowDialog } from './RunNowDialog';
import { RulesView } from './RulesView';
import { RunsView } from './RunsView';
import { SphereView } from './SphereView';
import { TimelineView } from './TimelineView';
import { normalizeGraph, type NormalizedGraph } from './graph';
import type { MindMapFocus, MindMapResource, MindMapTab, MindMapToast } from './types';

const NAV_ITEMS: readonly { id: MindMapTab; label: string; icon: typeof Globe }[] = [
  { id: 'map', label: 'Map', icon: Globe },
  { id: 'inbox', label: 'Inbox', icon: InboxIcon },
  { id: 'rules', label: 'Rules', icon: FileText },
  { id: 'timeline', label: 'Timeline', icon: CalendarRange },
  { id: 'runs', label: 'Runs', icon: History },
];

export function MindMapView({
  leading,
  onOpenTask,
  onClose,
}: Readonly<{
  leading?: ReactNode;
  onOpenTask: (threadId: string) => void;
  onClose: () => void;
}>) {
  const api = useApi();
  const [tab, setTab] = useState<MindMapTab>('map');
  const [normalized, setNormalized] = useState<NormalizedGraph | null>(null);
  const [graphError, setGraphError] = useState<string | null>(null);
  const [status, setStatus] = useState<MindMapStatus | null>(null);
  const [cards, setCards] = useState<MindMapInboxCard[]>([]);
  const [rulesData, setRulesData] = useState<MindMapRulesResponse>({ rules: [], targets: [] });
  const [runs, setRuns] = useState<MindMapRunRecord[]>([]);
  const [activity, setActivity] = useState<MindMapActivityWeek[]>([]);

  const [pending, setPending] = useState<ReadonlySet<MindMapResource>>(
    () => new Set<MindMapResource>(['inbox', 'rules', 'runs', 'activity']),
  );
  const [loaded, setLoaded] = useState<ReadonlySet<MindMapResource>>(() => new Set());
  const [failed, setFailed] = useState<Partial<Record<MindMapResource, string>>>({});
  const loadedRef = useRef<Set<MindMapResource>>(new Set());
  const retryResource = useRef<(res: MindMapResource) => void>(() => {});

  const [focus, setFocus] = useState<MindMapFocus | null>(null);
  const [askText, setAskText] = useState('');
  const [asking, setAsking] = useState(false);
  const [working, setWorking] = useState(0);
  const [runDialogOpen, setRunDialogOpen] = useState(false);

  const [toast, setToast] = useState<MindMapToast | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      window.clearTimeout(toastTimer.current);
    };
  }, []);

  const showToast = useCallback((msg: string, onAction?: () => void, actionLabel = 'Undo') => {
    setToast({ msg, onAction, actionLabel });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), onAction ? 7000 : 3200);
  }, []);

  const hideToast = useCallback(() => {
    window.clearTimeout(toastTimer.current);
    setToast(null);
  }, []);

  const track = useCallback(async <T,>(p: Promise<T>): Promise<T> => {
    setWorking((w) => w + 1);
    try {
      return await p;
    } finally {
      if (aliveRef.current) setWorking((w) => Math.max(0, w - 1));
    }
  }, []);

  const setPendingFlag = useCallback((res: MindMapResource, on: boolean) => {
    setPending((prev) => {
      const next = new Set(prev);
      if (on) next.add(res);
      else next.delete(res);
      return next;
    });
  }, []);

  const fetchResource = useCallback(
    async (res: MindMapResource): Promise<boolean> => {
      setPendingFlag(res, true);
      setFailed((prev) => ({ ...prev, [res]: undefined }));
      try {
        if (res === 'inbox') {
          const data = await api.mindMapInbox();
          if (aliveRef.current) setCards(data);
        } else if (res === 'rules') {
          const data = await api.mindMapRules();
          if (aliveRef.current) setRulesData(data);
        } else if (res === 'runs') {
          const data = await api.mindMapRuns();
          if (aliveRef.current) setRuns(data);
        } else {
          const data = await api.mindMapActivity();
          if (aliveRef.current) setActivity(data);
        }
        loadedRef.current.add(res);
        setLoaded((prev) => {
          if (prev.has(res)) return prev;
          const next = new Set(prev);
          next.add(res);
          return next;
        });
        return true;
      } catch (err) {
        if (!aliveRef.current) return false;
        const msg = describeError(err);
        if (loadedRef.current.has(res)) {
          showToast(`Could not refresh ${res}: ${msg}`, () => retryResource.current(res), 'Retry');
        } else {
          setFailed((prev) => ({ ...prev, [res]: msg }));
        }
        return false;
      } finally {
        if (aliveRef.current) setPendingFlag(res, false);
      }
    },
    [api, setPendingFlag, showToast],
  );

  useEffect(() => {
    retryResource.current = (res) => {
      void fetchResource(res);
    };
  }, [fetchResource]);

  const loadAll = useCallback(() => {
    void api
      .mindMapStatus()
      .then((s) => {
        if (aliveRef.current) setStatus(s);
      })
      .catch(() => {
        /* Status unavailable is handled gracefully when missing. */
      });

    void api
      .mindMapGraph()
      .then((wire) => {
        if (!aliveRef.current) return;
        setNormalized(normalizeGraph(wire));
        setGraphError(null);
      })
      .catch((err) => {
        if (!aliveRef.current) return;
        setGraphError(describeError(err));
      });

    (['inbox', 'rules', 'runs', 'activity'] as const).forEach((r) => {
      void fetchResource(r);
    });
  }, [api, fetchResource]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Refetch whenever the server pushes a `mindmap` event on UAM's event stream.
  useEffect(() => subscribeMindMap(() => loadAll()), [loadAll]);

  const openConcept = useCallback(
    (id: string) => {
      const c = normalized?.byId[id];
      if (!c) return;
      setTab('map');
      setFocus({ concept: c });
    },
    [normalized],
  );

  const selectConcept = useCallback(
    (id: string) => {
      const c = normalized?.byId[id];
      setFocus(c ? { concept: c } : null);
    },
    [normalized],
  );

  async function submitAsk(e: FormEvent) {
    e.preventDefault();
    const q = askText.trim();
    if (!q || asking || !normalized) return;
    setTab('map');
    setAsking(true);
    try {
      const { results } = await track(api.askMindMap(q));
      const hits = results
        .slice()
        .sort((a, b) => a.rank - b.rank)
        .map((r) => normalized.byId[r.concept_id])
        .filter((c): c is NonNullable<typeof c> => Boolean(c));
      setFocus({ q, hits });
    } catch (err) {
      showToast(`Ask failed: ${describeError(err)}`);
    } finally {
      if (aliveRef.current) setAsking(false);
    }
  }

  const unansweredInbox = useMemo(() => cards.filter((c) => !c.answer && !c.locked).length, [cards]);
  const unavailable = status !== null && !status.available;
  const runDisabled = status === null || unavailable;
  const runTip = unavailable
    ? status.reason || 'Mind map runs are currently unavailable.'
    : status === null
      ? 'Checking mind map status…'
      : 'Start a mind map run';

  const gate = (res: MindMapResource, label: string, content: ReactNode) => {
    const err = failed[res];
    if (err && !loaded.has(res)) {
      return (
        <div className="flex flex-col items-start gap-2 p-4 md:p-6">
          <Note tone="error" role="alert">
            Could not load {label}: {err}
          </Note>
          <Button variant="secondary" onClick={() => void fetchResource(res)}>
            Retry
          </Button>
        </div>
      );
    }
    if (pending.has(res) && !loaded.has(res)) {
      return (
        <div className="p-4 md:p-6" aria-busy="true">
          <div className="rounded-lg bg-raised p-5 shadow-raised">
            <Skeleton label={`Loading ${label}…`} rows={4} />
          </div>
        </div>
      );
    }
    return content;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-canvas animate-rise">
      <header className={VIEW_BAR}>
        <div className={BAR_BOX}>
          {leading}
          <Orbit aria-hidden="true" className="size-4 shrink-0 text-muted max-sm:hidden" />
          <h1 className="shrink-0 text-title text-ink">Mind map</h1>
          {(pending.size > 0 || working > 0) && <Spinner className="ml-1 size-3.5 text-muted" />}
          <span className="flex-1" />
          {status?.run?.thread_id && (
            <Button
              variant="ghost"
              size="sm"
              className="max-sm:hidden"
              onClick={() => onOpenTask(status.run!.thread_id)}
            >
              <WorkingMark />
              Open run
            </Button>
          )}
          <Tip label={runTip}>
            <span className="inline-flex">
              <Button variant="secondary" size="sm" disabled={runDisabled} onClick={() => setRunDialogOpen(true)}>
                <Play />
                Run now
              </Button>
            </span>
          </Tip>
          <Tip label="Close mind map">
            <Button size="icon-md" aria-label="Close mind map" className="text-muted" onClick={onClose}>
              <X />
            </Button>
          </Tip>
        </div>
      </header>

      {/* Section tabs and Ask input — neutral chrome, wraps cleanly at 390px with no horizontal scroll. */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 bg-canvas px-3 py-2 md:px-4">
        <nav
          aria-label="Mind map views"
          className="flex min-w-0 flex-wrap items-center gap-1 max-sm:w-full max-sm:justify-between"
        >
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setTab(id)}
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-sm px-2.5 text-ui font-medium transition-colors pointer-coarse:min-h-11 max-sm:px-2 max-sm:text-caption',
                  active ? 'bg-fill text-ink shadow-highlight-tonal' : 'text-muted hover:bg-fill-hover hover:text-ink',
                )}
              >
                <Icon aria-hidden="true" className="size-3.5 shrink-0 max-sm:hidden" />
                <span>{label}</span>
                {id === 'inbox' && unansweredInbox > 0 && (
                  <span
                    aria-label={`${unansweredInbox} to review`}
                    className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-fill-strong px-1 text-meta font-semibold tabular-nums text-ink"
                  >
                    {unansweredInbox}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <form
          role="search"
          aria-busy={asking || undefined}
          onSubmit={(e) => void submitAsk(e)}
          className="ml-auto flex h-8 w-full min-w-0 items-center gap-1.5 rounded-sm bg-fill px-2.5 shadow-well focus-within:bg-raised focus-within:outline-2 focus-within:outline-focus sm:w-60 pointer-coarse:min-h-11"
        >
          {asking ? (
            <Spinner className="size-3.5 shrink-0 text-muted" />
          ) : (
            <Search aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
          )}
          <input
            type="search"
            aria-label="Ask the map"
            placeholder="Ask the map"
            autoComplete="off"
            enterKeyHint="search"
            value={askText}
            onChange={(e) => setAskText(e.currentTarget.value)}
            className="min-w-0 flex-1 bg-transparent text-ui text-ink outline-none placeholder:text-muted"
          />
        </form>
      </div>

      {unavailable && (
        <div className="shrink-0 bg-warning-wash px-4 py-1.5 text-caption text-warning" role="status">
          {status.reason || 'Mind map runs are currently unavailable.'}
        </div>
      )}
      <div className="fade-rule mx-3" aria-hidden="true" />

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {graphError && !normalized ? (
          <div className="flex flex-col items-start gap-2 p-4 md:p-6">
            <Note tone="error" role="alert">
              Could not load your mind map: {graphError}
            </Note>
            <Button variant="secondary" onClick={loadAll}>
              Retry
            </Button>
          </div>
        ) : !normalized ? (
          <div className="p-4 md:p-6" aria-busy="true">
            <div className="rounded-lg bg-raised p-5 shadow-raised">
              <Skeleton label="Loading your mind map…" rows={4} />
            </div>
          </div>
        ) : (
          <>
            <section aria-label="Map" className={cn('min-h-0 flex-1 flex-col', tab === 'map' ? 'flex' : 'hidden')}>
              <SphereView
                normalized={normalized}
                active={tab === 'map'}
                focus={focus}
                rules={rulesData.rules}
                onFocus={setFocus}
                onSelectConcept={selectConcept}
                onClosePanel={() => setFocus(null)}
                onToast={showToast}
                onTrack={track}
              />
            </section>

            {tab === 'inbox' && (
              <section aria-label="Inbox" className="flex min-h-0 flex-1 flex-col">
                {gate(
                  'inbox',
                  'inbox',
                  <InboxView
                    cards={cards}
                    runs={runs}
                    normalized={normalized}
                    onCardsChange={setCards}
                    onRefreshInbox={() => fetchResource('inbox')}
                    onOpenConcept={openConcept}
                    onToast={showToast}
                  />,
                )}
              </section>
            )}

            {tab === 'rules' && (
              <section aria-label="Rules" className="flex min-h-0 flex-1 flex-col">
                {gate(
                  'rules',
                  'rules',
                  <RulesView
                    data={rulesData}
                    normalized={normalized}
                    onRefreshRules={() => fetchResource('rules')}
                    onToast={showToast}
                  />,
                )}
              </section>
            )}

            {tab === 'timeline' && (
              <section aria-label="Timeline" className="flex min-h-0 flex-1 flex-col">
                {gate(
                  'activity',
                  'timeline',
                  <TimelineView normalized={normalized} activity={activity} onOpenConcept={openConcept} />,
                )}
              </section>
            )}

            {tab === 'runs' && (
              <section aria-label="Runs" className="flex min-h-0 flex-1 flex-col">
                {gate('runs', 'runs', <RunsView status={status} runs={runs} onOpenTask={onOpenTask} />)}
              </section>
            )}
          </>
        )}

        {toast && (
          <output className="absolute bottom-4 left-1/2 z-30 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-md bg-raised px-3.5 py-2 text-caption text-ink shadow-float animate-fade-in">
            <span className="[overflow-wrap:anywhere]">{toast.msg}</span>
            {toast.onAction && (
              <Button
                variant="secondary"
                size="xs"
                onClick={() => {
                  const fn = toast.onAction;
                  hideToast();
                  fn?.();
                }}
              >
                {toast.actionLabel ?? 'Undo'}
              </Button>
            )}
          </output>
        )}
      </div>

      <RunNowDialog open={runDialogOpen} onClose={() => setRunDialogOpen(false)} onStarted={onOpenTask} />
    </div>
  );
}
