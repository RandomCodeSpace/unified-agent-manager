// The steps of the turn that runs. They are not in the conversation: they open over the message field, on its sheet.
import { ConversationSteps, type ConversationStepsProps, type InnerEntry } from '@nodaic/chat/next';
import { markdown } from '@nodaic/chat/markdown';
import { Text, flash } from '@nodaic/ui';
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { Running } from '../../state/entries';
import { useSecond } from '../common';
import { useDisclosure } from '../Details';
import { useFusionRoute } from '../Subagents';
import { Detail } from './details';
import { useLiveSheet, type LiveDock } from './liveLine';

type StepTools = Pick<ConversationStepsProps, 'actions' | 'onAction'>;
const has = (step: InnerEntry, id: string): boolean =>
  'steps' in step && !!step.steps?.some((one) => one.id === id || has(one, id));

/** The open steps of the running turn, on the sheet of the message field (`dock`). */
export function LiveSteps({
  running,
  agentId,
  dock,
  tools,
  wanted,
  onClose,
}: Readonly<{
  running: Running;
  agentId?: string;
  dock: LiveDock;
  /** The same object for the life of the conversation. */ tools: StepTools;
  wanted: { id: string } | null;
  onClose: () => void;
}>) {
  // Apart from the details of the ended turn: those do not open by themselves when the turn ends.
  const [open, setOpen] = useDisclosure(`live:${agentId ?? ''}:${running.id}`);
  const sheet = useLiveSheet(dock);
  useLayoutEffect(() => dock.offerSteps(open, setOpen), [dock, open, setOpen]);
  const closed = useEffectEvent(onClose);
  useEffect(() => {
    if (!open) closed();
  }, [open]);
  return (
    open &&
    sheet &&
    createPortal(<RunningSteps running={running} agentId={agentId} wanted={wanted} tools={tools} />, sheet)
  );
}

function RunningSteps({
  running,
  agentId,
  tools,
  wanted,
}: Readonly<{ running: Running; agentId?: string; tools: StepTools; wanted: { id: string } | null }>) {
  const { steps, scale, head } = running.steps(useSecond());
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!wanted) return;
    const row = root.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(wanted.id)}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'nearest' });
    flash(row);
  }, [wanted]);
  const reveal = (step: InnerEntry): InnerEntry =>
    'steps' in step && wanted && has(step, wanted.id) ? { ...step, open: true, steps: step.steps?.map(reveal) } : step;
  const fusion = useFusionRoute();
  return (
    <div ref={root}>
      {!agentId && fusion && (
        <Text size="s" tone="neutral" className="pb-2" title={fusion.hint}>
          {fusion.text}
        </Text>
      )}
      {steps.length ? (
        <ConversationSteps
          steps={wanted ? steps.map(reveal) : steps}
          scale={scale}
          head={head}
          format={markdown}
          detail={(entry) => <Detail id={entry.id} />}
          {...tools}
        />
      ) : (
        <Text size="s" tone="neutral">
          No steps yet.
        </Text>
      )}
    </div>
  );
}
