// The steps of the Fusion turns on the page Agents: the model, what it did or found, and its time. A press opens the step
// in its place.

import { InfoTip, Row, RowList, StateIcon, Text } from '@nodaic/ui';
import { Diamond } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useApi } from '../../ApiContext';
import { modelName, type Fusion, type FusionPhase } from '../../api';
import { formatCount } from '../../lib/cost';
import { fusionLevel, fusionStep, phaseCaption, phaseStatus, reviews } from '../../lib/fusion';
import { indexGroups } from '../../lib/subagents';
import { Markdown, useApp } from '../common';
import { STATUS_WORD, SubagentMark, useActions, useScope } from '../Subagents';
import { Button } from '../ui/button';
import { PageLine } from './ColumnPage';
import { MessageGroup } from './MessageGroup';
import { Fold, RIGHT, ROW, useOpened, RowContent } from './parts';
import { Elapsed } from './runs';

const NONE: readonly Fusion[] = [];
const fusionKey = (f: Fusion) => f.id ?? f.started_at ?? '';

export function FusionSteps() {
  const api = useApi();
  const taskId = useScope((d) => d.task.id);
  const live = useScope((d) => d.fusion);
  const outline = useScope((d) => d.outline);
  const messages = useScope((d) => d.messages);
  // The recorded turns, read again when the live one ends: it is recorded then.
  const [recorded, setRecorded] = useState(NONE);
  const liveId = live?.id;
  useEffect(() => {
    if (!taskId) return;
    const stop = new AbortController();
    api.fusionTurns(taskId, stop.signal).then(
      (r) => r.turns.length && setRecorded(r.turns),
      () => {},
    );
    return () => stop.abort();
  }, [api, taskId, liveId]);
  const turns = useMemo(() => {
    const fusions = [...recorded.filter((f) => f.id !== liveId), ...(live ? [live] : [])];
    return fusions.length && outline && messages ? indexGroups(outline, messages, [], undefined, { fusions }) : [];
  }, [recorded, live, liveId, outline, messages]);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  const [opened, onOpen] = useOpened();
  if (!turns.length) return null;
  const models = new Set(turns.flatMap((g) => g.fusions.flatMap((f) => f.phases.map((p) => p.model).filter(Boolean))))
    .size;
  return (
    <section aria-label="Fusion steps" className="flex flex-col pt-2">
      <PageLine className="-mx-4.5 mb-1" />
      <h3>
        <Row
          size="small"
          look="strong"
          className={ROW}
          end={<span className={RIGHT}>{`${models} ${models === 1 ? 'model' : 'models'}`}</span>}
        >
          Fusion steps
        </Row>
      </h3>
      {turns.map((g, at) => {
        const steps = g.fusions.flatMap((f) => f.phases.map((phase, i) => ({ f, phase, id: `${fusionKey(f)} ${i}` })));
        const rows = (
          <RowList label="Fusion steps">
            {steps.map(({ f, phase, id }) => (
              <StepRow key={id} f={f} p={phase} turn={g.key} open={opened === id} onOpen={(open) => onOpen(id, open)} />
            ))}
          </RowList>
        );
        if (turns.length === 1) return <div key={g.key}>{rows}</div>;
        return (
          <MessageGroup key={g.key} id={g.key} text={g.text} time={g.time}>
            {at === 0 ? (
              rows
            ) : (
              <Fold
                label={`${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`}
                open={unfolded.has(g.key)}
                onOpen={(open) =>
                  setUnfolded((was) => new Set(open ? [...was, g.key] : [...was].filter((k) => k !== g.key)))
                }
              >
                {rows}
              </Fold>
            )}
          </MessageGroup>
        );
      })}
    </section>
  );
}

function StepRow({
  f,
  p,
  turn,
  open,
  onOpen,
}: Readonly<{ f: Fusion; p: FusionPhase; turn: string; open: boolean; onOpen: (open: boolean) => void }>) {
  const { meta } = useApp();
  const provider = useScope((d) => d.task.provider) ?? '';
  const status = phaseStatus(p);
  const step = fusionStep(p.kind);
  const caption = phaseCaption(p);
  return (
    <Row
      size="small"
      look={status ? undefined : 'quiet'}
      tone={status === 'failed' && !open ? 'danger' : undefined}
      className={ROW}
      mark={
        status ? (
          <SubagentMark status={status} model={p.model} />
        ) : (
          <StateIcon tone="neutral" icon={<Diamond aria-hidden="true" className="size-3.5 text-faint" />} />
        )
      }
      detail={
        <span className={status === 'failed' ? 'text-error' : undefined}>
          {caption === 'Finished' ? step : `${step}: ${caption}`}
        </span>
      }
      end={
        <>
          {status && <Elapsed start={p.started_at} end={p.ended_at} running={status === 'running'} />}
          <span className="sr-only">, {status ? STATUS_WORD[status] : 'planned'}</span>
        </>
      }
      foldPlace="none"
      expanded={open}
      onExpandedChange={onOpen}
      contentOf={() => <StepContent f={f} p={p} turn={turn} />}
    >
      {p.model ? modelName(meta, provider, p.model) : step}{' '}
    </Row>
  );
}

function StepContent({ f, p, turn }: Readonly<{ f: Fusion; p: FusionPhase; turn: string }>) {
  const actions = useActions();
  const facts = [
    `${fusionLevel(f.level)} ${fusionStep(p.kind).toLowerCase()}`,
    p.effort && `${p.effort} effort`,
    p.tokens && `${formatCount(p.tokens)} tokens`,
    p.nano_aiu && `${(p.nano_aiu / 1e9).toFixed(2)} AI credits`,
  ].filter(Boolean);
  return (
    <RowContent>
      {reviews(p) && p.note && <Markdown text={p.note} />}
      {p.defect && (
        <Text as="p" size="s">
          <span className="font-medium">Defect: </span>
          {p.defect}
        </Text>
      )}
      <Text as="p" size="xs" tone="neutral" className="flex items-center gap-1">
        {facts.join(', ')}
        {p.status !== 'planned' && !reviews(p) && (
          <InfoTip label="this step">Its thinking, messages and steps are in the conversation.</InfoTip>
        )}
      </Text>
      {f.hint && (
        <Text as="p" size="xs" tone="neutral">
          {f.hint}
        </Text>
      )}
      {turn && actions && (
        <Button size="sm" variant="secondary" className="self-start" onClick={() => actions.jumpToReply(turn)}>
          Show in the conversation
        </Button>
      )}
    </RowContent>
  );
}
