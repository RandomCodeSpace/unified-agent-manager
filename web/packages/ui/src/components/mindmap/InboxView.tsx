import { Check, ChevronLeft, ChevronRight, Lock, Zap } from 'lucide-react';
import { Fragment, useState } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  isStatus,
  type MindMapCardType,
  type MindMapEvidence,
  type MindMapInboxCard,
  type MindMapRunRecord,
  type MindMapSide,
} from '../../api';
import { cn } from '../../lib/cn';
import { Note, Summary } from '../common';
import { Button, rowClass } from '../ui/button';
import { Chip } from '../ui/chip';
import { Textarea } from '../ui/textarea';
import { HelpTip } from '../ui/tooltip';
import { agentName, fmtDate, promptCountLabel, type NormalizedGraph } from './graph';

const NOTE_MAX = 4000;

const CARD_TYPES: Readonly<Record<MindMapCardType, { label: string; toneClass: string }>> = {
  new: { label: 'New concept', toneClass: 'text-muted' },
  merge: { label: 'Merge?', toneClass: 'text-muted' },
  shift: { label: 'Changed mind', toneClass: 'text-warning' },
  tension: { label: 'Tension', toneClass: 'text-error' },
  promote: { label: 'Promote to rule', toneClass: 'text-warning' },
};

const FILTERS: readonly (MindMapCardType | 'all')[] = ['all', 'new', 'merge', 'shift', 'tension', 'promote'];

const NOTE_STATUS_TEXT = {
  queued: 'Queued for the next run',
  reviewed: 'Read by the last run',
} as const;

function chosenOption(c: MindMapInboxCard) {
  const id = c.answer ?? c.recommended;
  return c.options.find((o) => o.id === id) ?? c.options[0];
}

export function InboxView({
  cards,
  runs,
  normalized,
  onCardsChange,
  onRefreshInbox,
  onOpenConcept,
  onToast,
}: Readonly<{
  cards: MindMapInboxCard[];
  runs: MindMapRunRecord[];
  normalized: NormalizedGraph;
  onCardsChange: (updater: (prev: MindMapInboxCard[]) => MindMapInboxCard[]) => void;
  onRefreshInbox: () => Promise<boolean>;
  onOpenConcept: (id: string) => void;
  onToast: (msg: string, onAction?: () => void, actionLabel?: string) => void;
}>) {
  const api = useApi();
  const [filter, setFilter] = useState<MindMapCardType | 'all'>('all');
  const [cur, setCur] = useState(0);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [mobileDetail, setMobileDetail] = useState(false);

  const visible = cards.filter((c) => filter === 'all' || c.type === filter);
  const at = Math.min(cur, Math.max(0, visible.length - 1));
  const selected = visible[at];
  const showMobileDetail = mobileDetail && visible.length > 0;

  const setAnswers = (ids: string[], getAnswer: (c: MindMapInboxCard) => string | undefined) => {
    const idSet = new Set(ids);
    onCardsChange((prev) => prev.map((c) => (idSet.has(c.id) ? { ...c, answer: getAnswer(c) } : c)));
  };

  async function saveAnswer(c: MindMapInboxCard, optionId: string, localAnswer: string | undefined): Promise<boolean> {
    const prev = c.answer;
    setAnswers([c.id], () => localAnswer);
    setSavingId(c.id);
    let ok = true;
    try {
      await api.answerMindMapCard(c.id, optionId);
    } catch (err) {
      ok = false;
      setAnswers([c.id], () => prev);
      if (isStatus(err, 409)) {
        onToast('This card was locked by a later run.');
        await onRefreshInbox();
      } else {
        onToast(`Answer not saved: ${describeError(err)}`, () => void saveAnswer(c, optionId, localAnswer), 'Retry');
      }
    } finally {
      setSavingId(null);
    }
    return ok;
  }

  async function answerCard(c: MindMapInboxCard, optionId: string) {
    if (c.locked || savingId || !c.options.some((o) => o.id === optionId)) return;
    const prev = c.answer;
    if (!(await saveAnswer(c, optionId, optionId))) return;
    const label = c.options.find((o) => o.id === optionId)?.label ?? optionId;
    onToast(
      optionId === c.recommended ? 'Kept the recommendation' : `Changed to “${label}”`,
      () => void saveAnswer({ ...c, answer: optionId }, prev ?? c.recommended, prev),
      'Undo',
    );
  }

  async function acceptShown() {
    const openIds = visible.filter((c) => !c.answer && !c.locked).map((c) => c.id);
    if (!openIds.length || accepting) return;

    const run = async (undo: boolean) => {
      setAccepting(true);
      setAnswers(openIds, (c) => (undo ? undefined : c.recommended));
      try {
        await api.acceptMindMapCards(openIds, undo);
        onToast(
          undo ? 'Undone' : `Accepted ${openIds.length} recommendation${openIds.length === 1 ? '' : 's'}`,
          undo ? undefined : () => void run(true),
          'Undo',
        );
      } catch (err) {
        setAnswers(openIds, (c) => (undo ? c.recommended : undefined));
        onToast(`${undo ? 'Undo' : 'Accept'} not saved: ${describeError(err)}`, () => void run(undo), 'Retry');
      } finally {
        setAccepting(false);
      }
    };
    await run(false);
  }

  const unansweredCount = (t: MindMapCardType | 'all') =>
    cards.filter((x) => (t === 'all' || x.type === t) && !x.answer && !x.locked).length;
  const openInFilter = unansweredCount(filter);
  const autoApplied = runs[0]?.auto_applied;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-[minmax(16rem,21rem)_minmax(0,1fr)]">
      <aside aria-label="Cards" className={cn('flex min-h-0 flex-col bg-rail/60', showMobileDetail && 'max-md:hidden')}>
        {(openInFilter > 0 || accepting) && (
          <div className="flex items-center gap-1.5 px-3 pt-3 pb-2">
            <Button
              variant="secondary"
              size="sm"
              className="min-w-0 flex-1"
              loading={accepting}
              onClick={() => void acceptShown()}
            >
              <span className="truncate">
                Accept {openInFilter} shown recommendation{openInFilter === 1 ? '' : 's'}
              </span>
            </Button>
            <HelpTip label="Recommendations">
              Every card is already applied with its recommendation. Answer only what you disagree with. Unanswered
              cards lock in at your next run.
            </HelpTip>
          </div>
        )}

        <div role="group" aria-label="Filter by type" className="flex flex-wrap gap-1 px-3 py-2">
          {FILTERS.map((t) => {
            const count = unansweredCount(t);
            const active = filter === t;
            return (
              <button
                key={t}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setFilter(t);
                  setCur(0);
                }}
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-sm px-2 text-caption font-medium transition-colors pointer-coarse:min-h-11',
                  active ? 'bg-fill-strong text-ink' : 'text-muted hover:bg-fill-hover hover:text-ink',
                )}
              >
                <span>{t === 'all' ? 'All' : CARD_TYPES[t].label}</span>
                <span className="text-meta tabular-nums text-muted">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="fade-rule mx-3" aria-hidden="true" />

        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain p-2">
          {visible.length > 0 ? (
            <div className="flex flex-col gap-0.5">
              {visible.map((x, i) => {
                const chosen = chosenOption(x);
                const active = i === at;
                return (
                  <button
                    key={x.id}
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => {
                      setCur(i);
                      setMobileDetail(true);
                    }}
                    className={cn(
                      rowClass,
                      'flex-col items-stretch gap-0.5 px-2.5 py-2 pointer-coarse:min-h-11',
                      x.answer && !active && 'text-muted',
                    )}
                  >
                    <span className="flex items-center gap-1.5 text-meta">
                      <span className={cn('font-medium', CARD_TYPES[x.type].toneClass)}>
                        {CARD_TYPES[x.type].label}
                      </span>
                      {x.locked && (
                        <span className="inline-flex items-center gap-0.5 text-muted">
                          <Lock aria-hidden="true" className="size-3" />
                          Locked
                        </span>
                      )}
                    </span>
                    <span className="line-clamp-2 text-ui text-ink">{x.statement}</span>
                    {chosen && (
                      <span className="flex items-center gap-1 text-caption text-muted">
                        {x.answer ? (
                          <>
                            <Check aria-hidden="true" className="size-3 shrink-0 text-success" />
                            <span className="truncate">You: {chosen.label}</span>
                          </>
                        ) : (
                          <span className="truncate">Auto: {chosen.label}</span>
                        )}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="px-2 py-6 text-center text-caption text-muted">Nothing here.</p>
          )}
          {autoApplied ? (
            <p className="mt-3 px-2 text-caption text-muted">
              {autoApplied} prompt{autoApplied === 1 ? '' : 's'} matched existing concepts last run
            </p>
          ) : null}
        </div>
      </aside>

      <section
        aria-label="Selected card"
        className={cn('flex min-h-0 flex-1 flex-col bg-canvas', !showMobileDetail && 'max-md:hidden')}
      >
        <div className="flex h-10 shrink-0 items-center gap-1.5 px-3">
          <Button variant="ghost" size="sm" className="md:hidden" onClick={() => setMobileDetail(false)}>
            <ChevronLeft />
            Cards
          </Button>
          <span className="text-caption tabular-nums text-muted">
            {visible.length ? `${at + 1} of ${visible.length}` : ''}
          </span>
          <span className="flex-1" />
          <Button
            size="icon"
            variant="ghost"
            aria-label="Previous card"
            disabled={at <= 0}
            onClick={() => setCur((i) => Math.max(0, i - 1))}
          >
            <ChevronLeft />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label="Next card"
            disabled={at >= visible.length - 1}
            onClick={() => setCur((i) => Math.min(visible.length - 1, i + 1))}
          >
            <ChevronRight />
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain p-4 md:p-6">
          {selected ? (
            <CardDetail
              card={selected}
              normalized={normalized}
              saving={savingId === selected.id}
              onAnswer={(optionId) => void answerCard(selected, optionId)}
              onOpenConcept={onOpenConcept}
              onRefreshInbox={onRefreshInbox}
              onToast={onToast}
            />
          ) : (
            <div className="flex h-full items-center justify-center py-12">
              <p className="text-ui text-muted">Nothing to review.</p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

function ConceptBox({
  id,
  sim,
  normalized,
  onOpen,
}: Readonly<{ id: string; sim?: number; normalized: NormalizedGraph; onOpen: (id: string) => void }>) {
  const c = normalized.byId[id];
  if (!c) return null;
  const th = normalized.themeById[c.theme];
  return (
    <button
      type="button"
      onClick={() => onOpen(id)}
      className="flex w-full min-w-0 items-center justify-between gap-3 rounded-md bg-tint-well px-3 py-2.5 text-left hover:bg-tint-hover pointer-coarse:min-h-11"
    >
      <span className="flex min-w-0 items-start gap-2">
        <span
          aria-hidden="true"
          className="mt-1.5 size-2 shrink-0 rounded-full"
          style={{ backgroundColor: th?.color ?? '#8f9bb6' }}
        />
        <span className="flex min-w-0 flex-col">
          <span className="text-ui font-medium text-ink [overflow-wrap:anywhere]">{c.label}</span>
          <span className="text-caption text-muted">
            {[th?.label, promptCountLabel(c.evidence_count)].filter(Boolean).join(' · ')}
          </span>
        </span>
      </span>
      {sim !== undefined && (
        <span className="shrink-0 text-caption tabular-nums text-muted">{Math.round(sim * 100)}% similar</span>
      )}
    </button>
  );
}

function SideBox({
  side,
  normalized,
  onOpen,
}: Readonly<{ side: MindMapSide; normalized: NormalizedGraph; onOpen: (id: string) => void }>) {
  const c = normalized.byId[side.concept_id];
  const th = c ? normalized.themeById[c.theme] : undefined;
  return (
    <button
      type="button"
      disabled={!c}
      onClick={() => onOpen(side.concept_id)}
      className="flex w-full min-w-0 items-start gap-2 rounded-md bg-tint-well px-3 py-2.5 text-left hover:enabled:bg-tint-hover disabled:opacity-70 pointer-coarse:min-h-11"
    >
      <span
        aria-hidden="true"
        className="mt-1.5 size-2 shrink-0 rounded-full"
        style={{ backgroundColor: th?.color ?? '#8f9bb6' }}
      />
      <span className="flex min-w-0 flex-col">
        <span className="text-ui font-medium text-ink [overflow-wrap:anywhere]">{side.label}</span>
        <span className="text-caption text-muted">{promptCountLabel(side.evidence_count)}</span>
      </span>
    </button>
  );
}

function QuoteList({ items }: Readonly<{ items: MindMapEvidence[] }>) {
  return (
    <ul className="flex flex-col gap-1.5">
      {items.map((e, i) => (
        <li key={`${e.thread_id}:${e.date}:${i}`} className="rounded-sm bg-tint-well px-3 py-2 text-caption text-ink">
          <p className="[overflow-wrap:anywhere]">“{e.quote}”</p>
          <cite className="mt-0.5 block not-italic text-muted">
            {[fmtDate(e.date), agentName(e.agent), e.project].filter(Boolean).join(' · ')}
          </cite>
        </li>
      ))}
    </ul>
  );
}

function MemoryAid({ card }: Readonly<{ card: MindMapInboxCard }>) {
  const groups: [string, MindMapEvidence[]][] = [
    ['This thought', [card.evidence]],
    ...[card.previous, ...(card.sides ?? [])]
      .filter((s): s is MindMapSide => Boolean(s && s.evidence.length > 0))
      .map((s): [string, MindMapEvidence[]] => [s.label, s.evidence]),
  ];
  return (
    <details className="rounded-md bg-raised p-2 shadow-raised">
      <Summary className="text-caption font-medium text-muted">Your prompts, as a memory aid</Summary>
      <div className="mt-2 flex flex-col gap-3 px-2 pb-1">
        {card.context && (
          <p className="text-caption text-body [overflow-wrap:anywhere]">
            <strong className="font-medium text-ink">The agent had said:</strong> {card.context}
          </p>
        )}
        {groups.map(([title, ev], idx) => (
          <div key={`${title}:${idx}`} className="flex flex-col gap-1">
            <h4 className="text-meta font-medium text-muted">{title}</h4>
            <QuoteList items={ev} />
          </div>
        ))}
      </div>
    </details>
  );
}

function CardNote({
  card,
  onRefreshInbox,
  onToast,
}: Readonly<{
  card: MindMapInboxCard;
  onRefreshInbox: () => Promise<boolean>;
  onToast: (msg: string, onAction?: () => void, actionLabel?: string) => void;
}>) {
  const api = useApi();
  const saved = card.note ?? '';
  const [text, setText] = useState(saved);
  const [busy, setBusy] = useState(false);
  const dirty = text.trim() !== saved;
  const len = text.length;
  const inputId = `mindmap-note-${card.id}`;

  async function save() {
    if (busy || !dirty || card.locked) return;
    setBusy(true);
    try {
      await api.saveMindMapNote(card.id, text);
      onToast(text.trim() ? 'Note saved' : 'Note cleared');
      await onRefreshInbox();
    } catch (err) {
      onToast(`Note not saved: ${describeError(err)}`, () => void save(), 'Retry');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="text-caption font-medium text-muted">
          What you actually think
        </label>
        {len > 0 && (
          <span className={cn('text-meta tabular-nums', len >= NOTE_MAX ? 'text-warning' : 'text-muted')}>
            {len} / {NOTE_MAX}
          </span>
        )}
      </div>
      <Textarea
        id={inputId}
        rows={3}
        maxLength={NOTE_MAX}
        disabled={busy || !!card.locked}
        placeholder="Read by your next run"
        value={text}
        onChange={(e) => setText(e.currentTarget.value.slice(0, NOTE_MAX))}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span role="status" className="text-caption text-muted">
          {dirty ? 'Not saved yet' : card.note_status ? NOTE_STATUS_TEXT[card.note_status] : ''}
        </span>
        <Button
          variant="secondary"
          size="sm"
          loading={busy}
          disabled={!dirty || !!card.locked}
          onClick={() => void save()}
        >
          Save note
        </Button>
      </div>
    </div>
  );
}

function CardDetail({
  card,
  normalized,
  saving,
  onAnswer,
  onOpenConcept,
  onRefreshInbox,
  onToast,
}: Readonly<{
  card: MindMapInboxCard;
  normalized: NormalizedGraph;
  saving: boolean;
  onAnswer: (optionId: string) => void;
  onOpenConcept: (id: string) => void;
  onRefreshInbox: () => Promise<boolean>;
  onToast: (msg: string, onAction?: () => void, actionLabel?: string) => void;
}>) {
  const typeMeta = CARD_TYPES[card.type];
  const sug = card.suggested ? normalized.byId[card.suggested.concept_id] : undefined;
  const account = card.type === 'shift' || card.type === 'tension';
  const pick = card.answer ?? card.recommended;

  let relationBlock: React.ReactNode = null;
  if ((card.type === 'merge' || card.type === 'new') && sug && card.suggested) {
    relationBlock = (
      <div className="flex flex-col gap-1.5">
        <h3 className="text-eyebrow uppercase text-muted">
          {card.type === 'merge' ? 'Closest concept' : 'Nearest concept'}
        </h3>
        <ConceptBox id={sug.id} sim={card.suggested.similarity} normalized={normalized} onOpen={onOpenConcept} />
      </div>
    );
  } else if (card.type === 'shift') {
    const p = card.previous;
    const known = p ? normalized.byId[p.concept_id] : undefined;
    const span = p
      ? [
          ...new Set(
            [known ? known.first_seen : p.evidence.at(-1)?.date, p.evidence[0]?.date]
              .map((d) => fmtDate(d))
              .filter(Boolean),
          ),
        ].join(' – ')
      : '';
    relationBlock = (
      <div className="grid gap-2 sm:grid-cols-2">
        {p && (
          <div className="flex flex-col gap-1 rounded-md bg-tint-well p-3">
            <h3 className="text-eyebrow uppercase text-muted">Before{span ? ` · ${span}` : ''}</h3>
            <p className="text-ui text-ink [overflow-wrap:anywhere]">{p.label}</p>
            <span className="text-caption text-muted">{promptCountLabel(p.evidence_count)}</span>
          </div>
        )}
        <div className="flex flex-col gap-1 rounded-md bg-raised p-3 shadow-raised">
          <h3 className="text-eyebrow uppercase text-muted">Now · {fmtDate(card.evidence.date)}</h3>
          <p className="text-ui font-medium text-ink [overflow-wrap:anywhere]">{card.statement}</p>
        </div>
      </div>
    );
  } else if (card.type === 'tension' && card.sides && card.sides.length > 0) {
    relationBlock = (
      <div className="flex flex-col gap-1.5">
        <h3 className="text-eyebrow uppercase text-muted">Pulls against each other</h3>
        <div className="flex flex-col gap-2">
          {card.sides.map((s, i) => (
            <Fragment key={`${s.concept_id}:${i}`}>
              {i > 0 && (
                <div className="flex items-center justify-center text-muted" aria-hidden="true">
                  <Zap className="size-3.5 text-error" />
                </div>
              )}
              <SideBox side={s} normalized={normalized} onOpen={onOpenConcept} />
            </Fragment>
          ))}
        </div>
      </div>
    );
  } else if (card.type === 'promote' && sug) {
    relationBlock = (
      <div className="flex flex-col gap-1.5">
        <h3 className="text-eyebrow uppercase text-muted">Seen {sug.evidence_count} times</h3>
        <ConceptBox id={sug.id} normalized={normalized} onOpen={onOpenConcept} />
      </div>
    );
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.25fr)_minmax(18rem,1fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted">
          <span className={cn('font-medium', typeMeta.toneClass)}>{typeMeta.label}</span>
          <span>{card.kind}</span>
          <span>{agentName(card.evidence.agent)}</span>
          <span>{fmtDate(card.evidence.date)}</span>
          {card.evidence.project && <span>{card.evidence.project}</span>}
          {card.locked && (
            <Chip fill="outline">
              <Lock aria-hidden="true" className="size-3" />
              Locked
            </Chip>
          )}
        </div>

        {account && card.explanation ? (
          <p className="text-chat text-ink [overflow-wrap:anywhere]">{card.explanation.what_happened}</p>
        ) : (
          <h2 className="text-display-sm text-ink [overflow-wrap:anywhere]">{card.statement}</h2>
        )}

        {account && !card.explanation && (
          <p className="text-caption text-muted">Your next run will write a plain account of what happened here.</p>
        )}

        {!account && (
          <dl className="flex flex-col gap-2 rounded-lg bg-raised p-4 shadow-raised">
            {card.context && (
              <>
                <dt className="text-eyebrow uppercase text-muted">Agent</dt>
                <dd className="text-ui text-body [overflow-wrap:anywhere]">{card.context}</dd>
              </>
            )}
            <dt className="text-eyebrow uppercase text-muted">You</dt>
            <dd className="text-chat text-ink [overflow-wrap:anywhere]">“{card.evidence.quote}”</dd>
          </dl>
        )}

        {relationBlock}

        {account && <MemoryAid card={card} />}
      </div>

      <div className="flex min-w-0 flex-col gap-4 rounded-lg bg-raised p-4 shadow-raised self-start">
        <div className="flex items-center gap-1.5">
          <h3 className="text-eyebrow uppercase text-muted">
            {card.locked ? 'Locked' : card.answer ? 'Your answer' : 'Applied'}
          </h3>
          {card.options.some((o) => o.detail) && (
            <HelpTip label="Answer options">
              <span className="flex flex-col gap-1">
                {card.options
                  .filter((o) => o.detail)
                  .map((o) => (
                    <span key={o.id} className="block">
                      <strong className="font-medium">{o.label}:</strong> {o.detail}
                    </span>
                  ))}
              </span>
            </HelpTip>
          )}
        </div>

        {card.locked && <Note tone="warn">Locked by a later run. Answers can no longer be changed.</Note>}

        {account && card.explanation && (
          <p className="text-title text-ink [overflow-wrap:anywhere]">{card.explanation.decide}</p>
        )}

        <div role="radiogroup" aria-label="Answer" className="flex flex-col gap-1.5">
          {card.options.map((o) => {
            const selected = o.id === pick;
            const recommended = o.id === card.recommended;
            return (
              <button
                key={o.id}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-busy={saving && selected ? true : undefined}
                disabled={saving || !!card.locked}
                onClick={() => onAnswer(o.id)}
                className={cn(
                  'flex w-full min-w-0 items-center gap-2.5 rounded-sm px-3 py-2.5 text-left text-ui transition-colors pointer-coarse:min-h-11',
                  selected
                    ? 'bg-fill text-ink shadow-highlight-tonal'
                    : 'bg-tint-well text-body hover:enabled:bg-fill-hover',
                  'disabled:cursor-not-allowed disabled:opacity-55',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex size-4 shrink-0 items-center justify-center rounded-full shadow-[inset_0_0_0_1.5px_var(--color-track)]',
                    selected && 'bg-accent-fill shadow-highlight',
                  )}
                >
                  {selected && <span className="size-1.5 rounded-full bg-on-accent-fill" />}
                </span>
                <span className="min-w-0 flex-1 font-medium text-ink [overflow-wrap:anywhere]">{o.label}</span>
                {recommended && (
                  <span className="shrink-0 text-meta tabular-nums text-muted">
                    Recommended · {Math.round(card.confidence * 100)}%
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="fade-rule" aria-hidden="true" />

        <CardNote
          key={`${card.id}\n${card.note ?? ''}`}
          card={card}
          onRefreshInbox={onRefreshInbox}
          onToast={onToast}
        />
      </div>
    </div>
  );
}
