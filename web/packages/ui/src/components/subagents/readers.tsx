// What a row of the subagent sheet's list opens: a subagent's quick read or a Fusion phase's, beside that row.
import { BodyNotice, useItemBody } from '../Details';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { modelName, type Fusion, type FusionPhase, type Item, type Subagent, type SubagentStatus } from '../../api';
import { fusionLevel, fusionStep, phaseCaption, phaseStatus, reviews } from '../../lib/fusion';
import { cn } from '../../lib/cn';
import { formatCount } from '../../lib/cost';
import { subagentName } from '../../lib/subagents';
import { Markdown, Note, useApp } from '../common';
import { Button } from '../ui/button';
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
/** Where a row of the sheet's list reads: beside that row. */
interface RowReader {
  row: HTMLElement;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
}

/** The state and the numbers of what a reader shows, with its time. */
const Facts = ({
  status,
  model,
  facts,
  took,
}: Readonly<{
  status?: SubagentStatus;
  model?: string;
  facts: string[];
  took?: ComponentProps<typeof Took>['subagent'] | false;
}>) => (
  <span className="flex flex-wrap items-center gap-x-1.5 tabular-nums">
    {status && <SubagentMark status={status} model={model} />}
    {facts.filter(Boolean).join(' · ')}
    {took && (
      <>
        <span aria-hidden="true">·</span>
        <Took subagent={took} />
      </>
    )}
  </span>
);

/**
 * A subagent's quick read (DESIGN.md subagent sheet): its state, type, model, time and tokens, then what it
 * is doing or waits on, its result or its error, whole. "Open as conversation" shows its transcript
 * in the Conversation pane; Stop while it runs.
 */
export function SubagentReader({
  subagent: s,
  row,
  open,
  onClose,
  onClosed,
}: Readonly<{ subagent: Subagent } & RowReader>) {
  const actions = useActions();
  const task = useScope((d) => d.task);
  const { meta } = useApp();
  const caption = useScope((d) => rowSummary(d.summaries, s, d.task.interactions)) ?? '';
  const call = useScope((d) => d.summaries.calls.get(s.parent_tool_call_id ?? ''));
  const stopping = useScope((d) => d.stops[s.id]) ?? NOT_STOPPING;
  // Opening the conversation hands the focus to its transcript, not back to the row.
  const [leaving, setLeaving] = useState(false);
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
        <Markdown size="reading" uam text={result} />
      </div>
    );
  else outcome = <Note>No result recorded.</Note>;
  return (
    <AnchoredReader
      open={open}
      anchor={row}
      title={name}
      description={
        <Facts
          status={s.status}
          model={s.model}
          facts={[
            needsYou(caption) ? caption.split(':')[0] : STATUS_LABEL[s.status],
            s.type ?? '',
            s.model ? modelName(meta, task.provider, s.model) : '',
            s.tokens ? `${formatCount(s.tokens)} tokens` : '',
          ]}
          took={!!s.started_at && s}
        />
      }
      actions={
        <>
          <StopSubagent session={task} subagent={s} stopping={stopping} onStop={() => actions.stop(s)} />
          <Button
            variant="secondary"
            onClick={() => {
              setLeaving(true);
              actions.show(s.id);
            }}
          >
            Open as conversation
          </Button>
        </>
      }
      className="sm:w-[440px]"
      finalFocus={leaving ? false : undefined}
      onClose={onClose}
      onClosed={onClosed}
    >
      <div className="[overflow-wrap:anywhere]">
        {outcome}
        {reads && body && (
          <div ref={attach}>
            <BodyNotice body={body} retry={retry} />
          </div>
        )}
      </div>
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
  open,
  onClose,
  onClosed,
}: Readonly<{ fusion: Fusion; phase: FusionPhase; turn: string } & RowReader>) {
  const actions = useActions();
  const provider = useScope((d) => d.task.provider) ?? '';
  const { meta } = useApp();
  const [leaving, setLeaving] = useState(false);
  if (!actions) return null;
  const status = phaseStatus(p);
  const step = fusionStep(p.kind);
  const name = p.model ? `${step} · ${modelName(meta, provider, p.model)}` : step;
  const units = p.nano_aiu ? `${(p.nano_aiu / 1e9).toFixed(2)} AI credits` : '';
  const facts = [
    status ? STATUS_LABEL[status] : 'Planned',
    `${fusionLevel(fusion.level)} ${step.toLowerCase()}`,
    p.effort ?? '',
    p.tokens ? `${formatCount(p.tokens)} tokens` : '',
    units,
  ];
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
  return (
    <AnchoredReader
      open={open}
      anchor={row}
      title={name}
      description={
        <Facts
          status={status}
          model={p.model}
          facts={facts}
          took={!!status && !!p.started_at && { status, started_at: p.started_at, ended_at: p.ended_at }}
        />
      }
      actions={
        turn && (
          <Button
            variant="secondary"
            onClick={() => {
              setLeaving(true);
              actions.jumpToReply(turn);
            }}
          >
            Show in conversation
          </Button>
        )
      }
      className="sm:w-[440px]"
      finalFocus={leaving ? false : undefined}
      onClose={onClose}
      onClosed={onClosed}
    >
      <div className="[overflow-wrap:anywhere]">{outcome}</div>
      {fusion.hint && <p className="text-caption text-muted">{fusion.hint}</p>}
    </AnchoredReader>
  );
}
