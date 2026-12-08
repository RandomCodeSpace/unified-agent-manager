import { Check, FileText, GitCommitHorizontal, X, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type MindMapConcept, type MindMapEvidence, type MindMapRule } from '../../api';
import { cn } from '../../lib/cn';
import { Skeleton } from '../common';
import { Button } from '../ui/button';
import { agentName, fmtDate, type NormalizedGraph } from './graph';
import type { MindMapFocus } from './types';

type ConceptFocus = Extract<MindMapFocus, { concept: MindMapConcept }>;

export function ConceptPanel({
  focus,
  normalized,
  rules,
  onSelect,
  onClose,
  onToast,
  onTrack,
}: Readonly<{
  focus: MindMapFocus | null;
  normalized: NormalizedGraph;
  rules: MindMapRule[];
  onSelect: (id: string) => void;
  onClose: () => void;
  onToast: (msg: string, onAction?: () => void, actionLabel?: string) => void;
  onTrack: <T>(p: Promise<T>) => Promise<T>;
}>) {
  const scroller = useRef<HTMLElement>(null);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [focus]);

  if (!focus) return null;

  return (
    <aside
      ref={scroller}
      aria-label="Details"
      className={cn(
        'z-20 flex flex-col overflow-y-auto overflow-x-hidden overscroll-contain bg-raised text-body shadow-float animate-fade-in',
        'absolute inset-y-3 right-3 w-[min(23rem,calc(100%-1.5rem))] rounded-lg p-4',
        'max-sm:inset-x-0 max-sm:top-auto max-sm:bottom-0 max-sm:max-h-[75%] max-sm:w-full max-sm:rounded-b-none',
      )}
    >
      {'concept' in focus ? (
        <ConceptDetail
          focus={focus}
          normalized={normalized}
          rules={rules}
          onSelect={onSelect}
          onClose={onClose}
          onToast={onToast}
          onTrack={onTrack}
        />
      ) : (
        <AskResults q={focus.q} hits={focus.hits} normalized={normalized} onSelect={onSelect} onClose={onClose} />
      )}
    </aside>
  );
}

function EvidenceList({ items }: Readonly<{ items: MindMapEvidence[] }>) {
  return (
    <div className="flex flex-col gap-2">
      {items.map((e, i) => (
        <blockquote
          key={`${e.thread_id}:${e.date}:${i}`}
          className="rounded-sm bg-tint-well px-3 py-2 text-ui text-ink"
        >
          <p className="[overflow-wrap:anywhere]">“{e.quote}”</p>
          <cite className="mt-1 block text-caption not-italic text-muted">
            {[fmtDate(e.date), agentName(e.agent), e.project].filter(Boolean).join(' · ')}
          </cite>
        </blockquote>
      ))}
    </div>
  );
}

function ConceptDetail({
  focus,
  normalized,
  rules,
  onSelect,
  onClose,
  onToast,
  onTrack,
}: Readonly<{
  focus: ConceptFocus;
  normalized: NormalizedGraph;
  rules: MindMapRule[];
  onSelect: (id: string) => void;
  onClose: () => void;
  onToast: (msg: string, onAction?: () => void, actionLabel?: string) => void;
  onTrack: <T>(p: Promise<T>) => Promise<T>;
}>) {
  const api = useApi();
  const c = focus.concept;
  const theme = normalized.themeById[c.theme];
  const links = normalized.graph.links;
  const other = (kind: 'related' | 'tension') =>
    links
      .filter((l) => l.kind === kind && (l.a === c.id || l.b === c.id))
      .map((l) => (l.a === c.id ? l.b : l.a))
      .filter((id) => Boolean(normalized.byId[id]));

  const rule = rules.find((r) => r.concept_id === c.id);
  const [more, setMore] = useState<{ conceptId: string; ev?: MindMapEvidence[] } | null>(null);
  const loaded = more?.conceptId === c.id ? more : null;
  const activeId = useRef(c.id);
  useEffect(() => {
    activeId.current = c.id;
  }, [c.id]);

  const showAll = () => {
    const id = c.id;
    setMore({ conceptId: id });
    void onTrack(api.mindMapConceptEvidence(id)).then(
      (ev) => {
        if (activeId.current === id) setMore({ conceptId: id, ev });
      },
      (err: unknown) => {
        if (activeId.current === id) setMore(null);
        onToast(`Could not load evidence: ${describeError(err)}`, showAll, 'Retry');
      },
    );
  };

  const related = other('related');
  const tension = other('tension');

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted">
          {theme && (
            <span className="inline-flex items-center gap-1.5 font-medium text-ink">
              <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: theme.color }} />
              {theme.label}
            </span>
          )}
          <span>{c.kind}</span>
          <span>{c.scope === 'project' ? `project ${c.project ?? ''}`.trim() : 'global'}</span>
        </p>
        <Button
          size="icon"
          variant="subtle"
          aria-label="Close details"
          className="-mt-1 -mr-1 text-muted"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>

      <h2 className="text-display-sm text-ink [overflow-wrap:anywhere]">{c.label}</h2>

      <dl className="grid grid-cols-3 gap-2 rounded-sm bg-sunken px-3 py-2 text-center">
        <div>
          <dd className="text-title text-ink tabular-nums">{c.evidence_count}</dd>
          <dt className="text-meta text-muted">prompts</dt>
        </div>
        <div>
          <dd className="text-ui font-medium text-ink">{fmtDate(c.first_seen) || '—'}</dd>
          <dt className="text-meta text-muted">first seen</dt>
        </div>
        <div>
          <dd className="text-ui font-medium text-ink">{fmtDate(c.last_seen) || '—'}</dd>
          <dt className="text-meta text-muted">last seen</dt>
        </div>
      </dl>

      {c.evolution.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-eyebrow uppercase text-muted">How it evolved</h3>
          <ol className="flex flex-col gap-2">
            {c.evolution.map((step, i) => (
              <li key={`${step.date}:${i}`} className="flex flex-col gap-0.5 rounded-sm bg-tint-well px-3 py-2 text-ui">
                <div className="flex items-center gap-2 text-caption text-muted">
                  <time>{fmtDate(step.date)}</time>
                  {step.shift && (
                    <span className="inline-flex items-center gap-1 font-medium text-warning">
                      <GitCommitHorizontal aria-hidden="true" className="size-3.5" />
                      changed mind
                    </span>
                  )}
                </div>
                <p className="text-ink [overflow-wrap:anywhere]">{step.text}</p>
              </li>
            ))}
          </ol>
        </section>
      )}

      {(c.evidence.length > 0 || c.evidence_count > 0) && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-eyebrow uppercase text-muted">Your words</h3>
          <EvidenceList items={loaded?.ev ?? c.evidence} />
          {c.evidence_count > c.evidence.length && !loaded && (
            <Button variant="link" className="self-start" onClick={showAll}>
              Show all {c.evidence_count}
            </Button>
          )}
          {loaded && !loaded.ev && <Skeleton label="Loading your words…" rows={3} />}
        </section>
      )}

      {related.length + tension.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-eyebrow uppercase text-muted">Connected</h3>
          <div className="flex flex-wrap gap-1.5">
            {related.map((id) => (
              <Button key={id} variant="secondary" size="sm" className="max-w-full" onClick={() => onSelect(id)}>
                <span className="truncate">{normalized.byId[id].label}</span>
              </Button>
            ))}
            {tension.map((id) => (
              <Button
                key={id}
                variant="secondary"
                size="sm"
                className="max-w-full text-warning"
                onClick={() => onSelect(id)}
              >
                <Zap aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate">{normalized.byId[id].label}</span>
              </Button>
            ))}
          </div>
        </section>
      )}

      {rule && (
        <div className="flex items-center gap-2 rounded-sm bg-sunken px-3 py-2 text-caption text-ink">
          {rule.status === 'proposed' ? (
            <FileText aria-hidden="true" className="size-4 shrink-0 text-muted" />
          ) : (
            <Check aria-hidden="true" className="size-4 shrink-0 text-success" />
          )}
          <span>
            {rule.status === 'covered'
              ? 'Already in your agent rules'
              : rule.status === 'written'
                ? 'Written to agent rules'
                : 'Rule proposed'}
          </span>
        </div>
      )}
    </div>
  );
}

function AskResults({
  q,
  hits,
  normalized,
  onSelect,
  onClose,
}: Readonly<{
  q: string;
  hits: MindMapConcept[];
  normalized: NormalizedGraph;
  onSelect: (id: string) => void;
  onClose: () => void;
}>) {
  const ids = new Set(hits.map((h) => h.id));
  const tensions = normalized.graph.links.filter(
    (l) => l.kind === 'tension' && (ids.has(l.a) || ids.has(l.b)) && normalized.byId[l.a] && normalized.byId[l.b],
  );

  const renderGroup = (title: string, items: MindMapConcept[]) =>
    items.length > 0 && (
      <section className="flex flex-col gap-1">
        <h3 className="text-eyebrow uppercase text-muted">{title}</h3>
        <div className="flex flex-col gap-1">
          {items.map((c) => {
            const theme = normalized.themeById[c.theme];
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelect(c.id)}
                className="flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-ui text-ink hover:bg-fill-hover active:bg-fill-strong pointer-coarse:min-h-11"
              >
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: theme?.color ?? '#8f9bb6' }}
                />
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
                <span className="shrink-0 text-caption tabular-nums text-muted">{c.evidence_count}</span>
              </button>
            );
          })}
        </div>
      </section>
    );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-caption text-muted">Ask the map</p>
        <Button
          size="icon"
          variant="subtle"
          aria-label="Close details"
          className="-mt-1 -mr-1 text-muted"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <h2 className="text-display-sm text-ink [overflow-wrap:anywhere]">“{q}”</h2>
      {hits.length > 0 ? (
        <>
          <p className="text-caption text-muted">
            {hits.length} concept{hits.length === 1 ? '' : 's'}, strongest first
          </p>
          {renderGroup(
            'What you believe',
            hits.filter((c) => ['principle', 'heuristic', 'preference'].includes(c.kind)),
          )}
          {renderGroup(
            'Decisions & shifts',
            hits.filter((c) => c.kind === 'decision' || c.evolution.some((e) => e.shift)),
          )}
          {renderGroup(
            'Constraints you work under',
            hits.filter((c) => c.kind === 'constraint'),
          )}
          {renderGroup(
            'Open questions & ideas',
            hits.filter((c) => ['question', 'idea', 'goal'].includes(c.kind)),
          )}
          {tensions.length > 0 && (
            <section className="flex flex-col gap-1">
              <h3 className="text-eyebrow uppercase text-muted">Tensions to weigh</h3>
              {tensions.map((l) => (
                <div
                  key={`${l.a}:${l.b}`}
                  className="flex items-start gap-1.5 rounded-sm bg-tint-well px-2.5 py-2 text-caption text-ink"
                >
                  <Zap aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-warning" />
                  <span>
                    {normalized.byId[l.a].label} <span className="text-muted">vs</span> {normalized.byId[l.b].label}
                  </span>
                </div>
              ))}
            </section>
          )}
        </>
      ) : (
        <p className="text-ui text-muted">Nothing on the map matches yet.</p>
      )}
    </div>
  );
}
