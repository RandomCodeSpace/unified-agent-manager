// The steps of the turn that runs. They are not in the conversation: they open over the message field, on its sheet.
import { Step, StepList } from '@nodaic/chat';
import type { StepEntry } from '@nodaic/chat/next';
import { Code, Duration, IconButton, SharedMenu, Text, flash, useMenu, type ItemAction } from '@nodaic/ui';
import { Ellipsis } from 'lucide-react';
import { createContext, memo, use, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { copyText } from '../../lib/clipboard';
import { namedFile } from '../../lib/fileReferences';
import { shortMs } from '../../lib/transcript';
import type { Running } from '../../state/entries';
import { FileLink, WorkdirContext, useSecond } from '../common';
import { useDisclosure } from '../Details';
import { SubagentTag, useFusionRoute } from '../Subagents';
import { ActionItems } from '../ui/actions';
import { Detail, TalkContext } from './details';
import { useLiveSheet, type LiveDock } from './liveLine';

export interface StepTools {
  actions: (step: StepEntry) => readonly ItemAction[];
  onAction: (action: string, step: StepEntry) => void;
}
const Tools = createContext<StepTools>({ actions: () => [], onAction: () => {} });
/** The step that a jump goes to. */
const Wanted = createContext<{ id: string } | null>(null);
const has = ({ steps = [] }: StepEntry, id: string): boolean => steps.some((one) => one.id === id || has(one, id));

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
    createPortal(
      <Tools value={tools}>
        <Wanted value={wanted}>
          <RunningSteps running={running} agentId={agentId} />
        </Wanted>
      </Tools>,
      sheet,
    )
  );
}

function RunningSteps({ running, agentId }: Readonly<{ running: Running; agentId?: string }>) {
  const { steps, scale, head } = running.steps(useSecond());
  const fusion = useFusionRoute();
  return (
    <>
      {!agentId && fusion && (
        <Text size="s" tone="neutral" className="pb-2" title={fusion.hint}>
          {fusion.text}
        </Text>
      )}
      {steps.length ? (
        <StepList label="Steps" scale={scale} head={head}>
          {steps.map((step) => (
            <Row key={step.id} step={step} agentId={agentId} />
          ))}
        </StepList>
      ) : (
        <Text size="s" tone="neutral">
          No steps yet.
        </Text>
      )}
    </>
  );
}

const Row = memo(function Row({ step, agentId }: Readonly<{ step: StepEntry; agentId?: string }>) {
  const { id, action, subject, code, file, subjectOpens, quiet, state, result, tone, took, since, bar, below } = step;
  const [open, setOpen] = useDisclosure(`live-step:${agentId ?? ''}:${id}`);
  const tools = use(Tools);
  const source = use(TalkContext).source(id);
  const workdir = useContext(WorkdirContext) ?? '';
  const menu = useMenu();
  const wanted = use(Wanted);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (wanted && has(step, wanted.id)) setOpen(true);
    if (wanted?.id !== id || !row.current) return;
    row.current.scrollIntoView({ block: 'nearest' });
    flash(row.current);
    // Each new object is one jump: the steps change each second, and it must not come again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  const path = file && source?.kind === 'call' ? namedFile(source.item, workdir) : undefined;
  /** What the step is about, as a control of its own beside the button of the step. */
  const control = path ? (
    <FileLink path={path} />
  ) : (
    subjectOpens && source?.kind === 'agent' && <SubagentTag id={source.agent.id} name={subject ?? ''} />
  );
  const isPlain = quiet || !!control || !subject;
  const inner = step.steps?.map((one) => <Row key={one.id} step={one} agentId={agentId} />);
  const opens = !!step.opens || !!inner;
  const actions = tools.actions(step);
  return (
    <Step
      ref={row}
      data-id={id}
      icon={step.icon}
      state={state === 'stopped' ? 'lost' : state}
      subject={isPlain ? undefined : action}
      title={
        isPlain ? (
          <Text as="span" tone={quiet ? 'neutral' : undefined}>
            {control ? action : [action, subject].filter(Boolean).join(' ')}
          </Text>
        ) : code ? (
          <Code>{subject}</Code>
        ) : (
          <>{subject}</>
        )
      }
      control={control}
      result={result}
      tone={tone}
      at={bar?.at}
      took={bar?.took}
      barTone={bar?.tone}
      time={
        since !== undefined && (state === 'running' || state === 'waiting') ? (
          <Duration short since={since} />
        ) : took === undefined ? undefined : (
          shortMs(took)
        )
      }
      below={typeof below === 'string' && state === 'running' && !open ? <LiveTail line={below} /> : undefined}
      actions={
        actions.length > 0 && (
          <>
            <IconButton
              size="tiny"
              tone="neutral"
              label={`Actions for ${[action, subject].filter(Boolean).join(' ')}`}
              {...menu.button(id)}
            >
              <Ellipsis />
            </IconButton>
            <SharedMenu menu={menu} align="end">
              {() => (
                <ActionItems
                  items={actions.map(({ value, label, icon, group, off, href, copies }) => ({
                    key: value,
                    label,
                    icon,
                    separator: group,
                    disabled: off !== undefined,
                    reason: off,
                    href,
                    onSelect: () => (typeof copies === 'string' ? void copyText(copies) : tools.onAction(value, step)),
                  }))}
                />
              )}
            </SharedMenu>
          </>
        )
      }
      open={open && opens}
      onOpenChange={setOpen}
      detail={
        opens &&
        (() => (
          <>
            {step.opens && <Detail id={id} />}
            {inner && <StepList label="Steps">{inner}</StepList>}
          </>
        ))
      }
      {...menu.area(id)}
    />
  );
});

/** The newest line of a command that runs. */
const LiveTail = ({ line }: Readonly<{ line: string }>) => (
  <Text as="span" size="s" tone="neutral" className="block truncate font-mono">
    {line}
  </Text>
);
