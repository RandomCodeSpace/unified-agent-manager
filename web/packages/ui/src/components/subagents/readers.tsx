// What a row of the subagent sheet's list opens: a subagent's quick read or a Fusion phase's, beside the sheet or in it.
import { BodyNotice, useItemBody } from '../Details';
import { ArrowLeft } from 'lucide-react';
import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { modelName, type Fusion, type FusionPhase, type Item, type Subagent } from '../../api';
import { fusionLevel, fusionStep, phaseCaption, phaseStatus, reviews } from '../../lib/fusion';
import { cn } from '../../lib/cn';
import { formatCount } from '../../lib/cost';
import { subagentName } from '../../lib/subagents';
import { Markdown, Note, useApp } from '../common';
import { Button } from '../ui/button';
import { PanelHead } from '../ui/panel';
import { AnchoredReader } from '../ui/reader';
import { ToolText } from '../ui/uam';
import {
  NOT_STOPPING,
  STATUS_LABEL,
  SubagentMark,
  Took,
  needsYou,
  rowSummary,
  useActions,
  useScope,
} from '../Subagents';
import { StopSubagent } from './stop';

const NO_CALL: Item = { id: '', kind: 'tool', time: '' };
/** The room a reader needs left of the sheet: its 440px, its 10px offset and the 12px collision padding. */
export const READER_ROOM = 440 + 22;

/**
 * A subagent's quick read (DESIGN.md subagent sheet): its state, type, model, time and tokens, then what it
 * is doing or waits on, its result or its error, whole. "Open as conversation" shows its transcript
 * in the Conversation pane; Stop while it runs. With `sheet` it is an anchored reader left of the
 * sheet, level with its row, over the sheet's own dim; Esc, the close button or a press outside close
 * it. Without, it takes the list's place in the sheet behind a Back control (`onBack`), which Esc also
 * presses. Either way the focus goes to its heading and back to the row.
 */
export function SubagentReader({
  subagent: s,
  row,
  sheet,
  open,
  onClose,
  onClosed,
  onBack,
}: Readonly<{
  subagent: Subagent;
  row: HTMLElement;
  sheet: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
  onBack: () => void;
}>) {
  const actions = useActions();
  const task = useScope((d) => d.task);
  const { meta } = useApp();
  const caption = useScope((d) => rowSummary(d.summaries, s, d.task.interactions)) ?? '';
  const call = useScope((d) => d.summaries.calls.get(s.parent_tool_call_id ?? ''));
  const stopping = useScope((d) => d.stops[s.id]) ?? NOT_STOPPING;
  const heading = useRef<HTMLHeadingElement>(null);
  // Opening the conversation hands the focus to its transcript, not back to the row.
  const leaving = useRef(false);
  const finished = s.status === 'completed' || s.status === 'idle';
  // A background launch's call only acknowledges the launch, so its body is not read.
  const reads = open && finished && !s.background && !!call;
  const { item, body, attach, retry } = useItemBody(call ?? NO_CALL, reads);
  if (!actions || !task) return null;
  const name = subagentName(s);
  const result = (reads && item?.tool?.output) || s.result_summary || (finished ? caption : '');
  let outcome: ReactNode;
  if (s.status === 'failed') outcome = <p className="text-ui text-error">{s.error || 'Failed.'}</p>;
  else if (s.status === 'cancelled') outcome = <Note>{s.error || 'Stopped before it finished.'}</Note>;
  else if (s.status === 'running')
    outcome = (
      <p className={cn('text-ui', needsYou(caption) ? 'text-warning' : 'text-body')}>
        <ToolText text={caption || 'Working…'} running={caption.startsWith('Running ')} />
      </p>
    );
  else if (result)
    outcome = (
      <div className="text-ui text-body">
        <Markdown uam text={result} />
      </div>
    );
  else outcome = <Note>No result recorded.</Note>;
  const facts = [
    needsYou(caption) ? caption.split(':')[0] : STATUS_LABEL[s.status],
    s.type,
    s.model ? modelName(meta, task.provider, s.model) : '',
    s.tokens ? `${formatCount(s.tokens)} tokens` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const content = (close: ReactNode, lead?: ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHead className={cn('gap-1 pt-2 pr-3 pb-2', lead ? 'pl-2' : 'pl-4')}>
        <div className="flex min-h-7 min-w-0 items-center gap-2">
          {lead}
          <span className="flex size-4 shrink-0 items-center justify-center">
            <SubagentMark status={s.status} />
          </span>
          <h2 ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-title text-ink outline-hidden">
            {name}
          </h2>
          {close}
        </div>
        <p
          className={cn('flex items-center gap-1 text-caption tabular-nums text-muted', lead ? 'pl-[3.75rem]' : 'pl-6')}
        >
          {facts}
          {s.started_at && (
            <>
              <span aria-hidden="true">·</span>
              <Took subagent={s} className="text-caption" />
            </>
          )}
        </p>
      </PanelHead>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1 pb-3 [overflow-wrap:anywhere]">
        {outcome}
        {reads && body && (
          <div ref={attach}>
            <BodyNotice body={body} retry={retry} />
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-hairline px-4 py-3">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            leaving.current = true;
            actions.show(s.id);
          }}
        >
          Open as conversation
        </Button>
        <span className="flex-1" />
        <StopSubagent session={task} subagent={s} stopping={stopping} onStop={() => actions.stop(s)} />
      </div>
    </div>
  );
  return (
    <ListReader
      label={name}
      row={row}
      sheet={sheet}
      open={open}
      heading={heading}
      leaving={leaving}
      onClose={onClose}
      onClosed={onClosed}
      onBack={onBack}
    >
      {content}
    </ListReader>
  );
}

/** The least height a list row's reader keeps beside the sheet, in px. */
const READER_MIN = 320;

/**
 * Where a row of the sheet's list reads (SubagentReader, FusionPhaseReader): beside the sheet, level with
 * the row and flush with the sheet's left edge, never over the list; with no `sheet` (no room beside it, or
 * a phone) in the list's place, with a way back to the list that Esc presses from anywhere inside.
 */
function ListReader({
  label,
  row,
  sheet,
  open,
  heading,
  leaving,
  onClose,
  onClosed,
  onBack,
  children,
}: Readonly<{
  label: string;
  row: HTMLElement;
  sheet: HTMLElement | null;
  open: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  /** Set when a press leaves for the conversation: the focus goes there, not back to the row. */
  leaving: RefObject<boolean>;
  onClose: () => void;
  onClosed: () => void;
  onBack: () => void;
  children: (close: ReactNode, lead?: ReactNode) => ReactNode;
}>) {
  const id = useId();
  useLayoutEffect(() => {
    if (!sheet) heading.current?.focus();
  }, [sheet, heading]);
  if (!sheet) {
    const backButton = (
      <Button
        size="icon-sm"
        aria-label="Back to the list"
        // For a finger its hit area goes over the state's mark: the screen's edge is near on the other side.
        className="shrink-0 text-muted pointer-coarse:z-[1] pointer-coarse:after:-right-3.5"
        onClick={onBack}
      >
        <ArrowLeft />
      </Button>
    );
    return (
      // In the sheet, Esc goes back to the list rather than closing the sheet.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Esc presses Back from anywhere inside.
      <section
        aria-label={label}
        className="flex min-h-0 flex-1 animate-fade-in flex-col"
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          e.preventDefault();
          onBack();
        }}
      >
        {children(null, backButton)}
      </section>
    );
  }
  // Level with the row, ending where the sheet ends (rising when the row is near its foot), so it never hangs over the composer.
  const anchor = {
    getBoundingClientRect: () => {
      const edge = sheet.getBoundingClientRect();
      const top = Math.min(row.getBoundingClientRect().top, edge.bottom - READER_MIN);
      return DOMRect.fromRect({ x: edge.left, y: top, width: edge.width, height: edge.bottom - top });
    },
  };
  return (
    <AnchoredReader
      id={id}
      open={open}
      sheet={false}
      anchor={anchor}
      side="left"
      label={label}
      className="max-h-(--anchor-height) w-[440px]"
      backdrop={false}
      initialFocus={heading}
      finalFocus={() => (leaving.current || !row.isConnected ? false : row)}
      onClose={onClose}
      onClosed={onClosed}
    >
      {(close) => children(close)}
    </AnchoredReader>
  );
}

/**
 * A Fusion phase's reader (DESIGN.md subagent sheet), beside the list like a subagent's: its state, the
 * phase and model, the route's level and how long, how many tokens and AI credits it took; then a
 * reviewer's verdict, feedback and the defect it found, or that a working phase's thinking, messages and
 * steps are the conversation's; "Show in conversation" jumps to its turn (`turn`, the group's key).
 */
export function FusionPhaseReader({
  fusion,
  phase: p,
  turn,
  row,
  sheet,
  open,
  onClose,
  onClosed,
  onBack,
}: Readonly<{
  fusion: Fusion;
  phase: FusionPhase;
  turn: string;
  row: HTMLElement;
  sheet: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
  onBack: () => void;
}>) {
  const actions = useActions();
  const provider = useScope((d) => d.task.provider) ?? '';
  const { meta } = useApp();
  const heading = useRef<HTMLHeadingElement>(null);
  const leaving = useRef(false);
  if (!actions) return null;
  const status = phaseStatus(p);
  const step = fusionStep(p.kind);
  const name = p.model ? `${step} · ${modelName(meta, provider, p.model)}` : step;
  const units = p.nano_aiu ? `${(p.nano_aiu / 1e9).toFixed(2)} AI credits` : '';
  const facts = [
    status ? STATUS_LABEL[status] : 'Planned',
    `${fusionLevel(fusion.level)} ${step.toLowerCase()}`,
    p.effort,
    p.tokens ? `${formatCount(p.tokens)} tokens` : '',
    units,
  ]
    .filter(Boolean)
    .join(' · ');
  let outcome: ReactNode;
  if (p.status === 'failed') outcome = <p className="text-ui text-error">{p.note || 'Failed.'}</p>;
  else if (!status) outcome = <Note>{phaseCaption(p)}.</Note>;
  else if (!reviews(p)) outcome = <Note>Its thinking, messages and steps are the conversation's.</Note>;
  else if (p.status === 'running') outcome = <p className="text-ui text-body">Reviewing the draft…</p>;
  else
    outcome = (
      <div className="flex flex-col gap-2 text-ui text-body">
        <p className="font-medium text-ink">{phaseCaption({ ...p, note: undefined })}</p>
        {p.note && <Markdown uam text={p.note} />}
        {p.defect && (
          <p>
            <span className="font-medium text-ink">Defect: </span>
            {p.defect}
          </p>
        )}
      </div>
    );
  const content = (close: ReactNode, lead?: ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHead className={cn('gap-1 pt-2 pr-3 pb-2', lead ? 'pl-2' : 'pl-4')}>
        <div className="flex min-h-7 min-w-0 items-center gap-2">
          {lead}
          <span className="flex size-4 shrink-0 items-center justify-center">
            {status && <SubagentMark status={status} />}
          </span>
          <h2 ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-title text-ink outline-hidden">
            {name}
          </h2>
          {close}
        </div>
        <p
          className={cn('flex items-center gap-1 text-caption tabular-nums text-muted', lead ? 'pl-[3.75rem]' : 'pl-6')}
        >
          {facts}
          {status && p.started_at && (
            <>
              <span aria-hidden="true">·</span>
              <Took subagent={{ status, started_at: p.started_at, ended_at: p.ended_at }} className="text-caption" />
            </>
          )}
        </p>
      </PanelHead>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1 pb-3 [overflow-wrap:anywhere]">
        {outcome}
        {fusion.hint && <p className="pt-3 text-caption text-muted">{fusion.hint}</p>}
      </div>
      {turn && (
        <div className="flex shrink-0 items-center gap-2 px-4 pb-3">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              leaving.current = true;
              actions.jumpToReply(turn);
            }}
          >
            Show in conversation
          </Button>
        </div>
      )}
    </div>
  );
  return (
    <ListReader
      label={name}
      row={row}
      sheet={sheet}
      open={open}
      heading={heading}
      leaving={leaving}
      onClose={onClose}
      onClosed={onClosed}
      onBack={onBack}
    >
      {content}
    </ListReader>
  );
}
