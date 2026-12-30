import { SharedMenu, useMenu } from '@nodaic/ui';
import { Step, type StepState } from '@nodaic/chat';
import {
  BookOpen,
  Brain,
  Ellipsis,
  FilePen,
  FilePlus,
  FileText,
  Files,
  FolderSearch,
  Globe,
  Image as ImageIcon,
  MessageCircleQuestion,
  Plug,
  Search,
  Signpost,
  Terminal,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { memo, useContext } from 'react';
import type { Interaction, Item } from '../../api';
import { agentIdOf, callTook, callWords, type StepIcon } from '../../lib/transcript';
import { openCall } from '../../lib/turnState';
import { FileLink } from '../common';
import { BodyNotice, useDisclosure, useItemBody } from '../Details';
import { LiveOutput } from '../LiveOutput';
import { SubagentTag, useScope } from '../Subagents';
import { Button } from '../ui/button';
import { ActionItems } from '../ui/actions';
import { UamTool } from '../ui/uam';
import { ChildCard } from './childThread';
import { StepClock, resultOf } from './row';
import { StartedThreads } from './shared';
import { NativeEdits, ToolDetails, ToolImages, toolProgress, useToolActions } from './tools';

/** Each step kind's glyph (Lucide, the app's 1.5 stroke). */
const STEP_ICONS: Record<StepIcon, LucideIcon> = {
  thought: Brain,
  skill: BookOpen,
  read: FileText,
  image: ImageIcon,
  search: Search,
  find: FolderSearch,
  fetch: Globe,
  tool: Plug,
  edit: FilePen,
  create: FilePlus,
  files: Files,
  intent: Signpost,
  command: Terminal,
  question: MessageCircleQuestion,
  subagent: Workflow,
};

/**
 * One call as a step (DESIGN.md steps): "Ran go test ./...", its result words and its time. While it runs its newest
 * output line stands under it. It opens onto its input and output, its edits by file and its images. A file that it
 * names is a link beside its button, and its menu copies what it had and got.
 */
export const ToolRow = memo(function ToolRow({
  item,
  live,
  sessionId,
  approvals,
  clock = false,
  className,
}: {
  item: Item;
  live: boolean;
  sessionId?: string;
  approvals?: Interaction[];
  /** It has a time of its own in the list: not one inside a run of the same kind. */
  clock?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useDisclosure(`tool:${item.agent_id ?? ''}:${item.id}`);
  const { item: full, body, attach, element, retry } = useItemBody(item, open);
  const menu = useMenu();
  const actions = useToolActions(item, open, () => setOpen(!open), sessionId, element);
  const started = useContext(StartedThreads).get(item.id);
  const t = item.tool;
  const running = live && openCall(t?.status);
  const agentId = agentIdOf(t);
  const agent = useScope((d) => (agentId ? d.subagents.find((s) => s.id === agentId) : undefined));
  const words = callWords(full ?? item, live, approvals, agent);
  const Icon = STEP_ICONS[words.icon];
  // A call still open after the turn ended never reported a result.
  const state: StepState = running
    ? t?.status === 'running'
      ? 'running'
      : 'waiting'
    : openCall(t?.status)
      ? 'lost'
      : words.tone === 'error'
        ? 'failed'
        : 'done';
  // The state says these words where there are no others.
  const said = words.result.length === 1 && ['no result', 'failed'].includes(words.result[0].text) ? [] : words.result;
  // "Read redraw.go": the name is the file's link.
  const name = actions.file?.split('/').pop();
  const file = name && words.label.endsWith(` ${name}`) ? actions.file : undefined;
  const tail = running && !!t?.tail?.length;
  const progress = live && toolProgress(t);
  return (
    <Step
      ref={attach}
      id={`item-${item.id}`}
      className={className}
      state={state}
      icon={<Icon aria-hidden="true" />}
      clock={clock ? !words.intent && <StepClock at={item.time} /> : undefined}
      title={
        words.agent ? (
          <>
            {words.label} · <SubagentTag id={words.agent.id} name={words.agent.name} still />
          </>
        ) : words.uam ? (
          <>
            {/* In the line, and not a box of its own: its words stand on the line of the words after it. */}
            <UamTool
              className="inline! [&>svg]:mr-1"
              name={words.uam.name}
              word={words.uam.word}
              running={state === 'running'}
            />
            {words.uam.arg && !file && ` · ${words.uam.arg}`}
          </>
        ) : file ? (
          words.label.slice(0, -name!.length).trimEnd()
        ) : (
          words.label
        )
      }
      control={file && <FileLink path={file} />}
      {...resultOf(said)}
      time={!running && callTook(item, approvals)}
      actions={
        <>
          <Button size="icon-sm" tone="neutral" aria-label={`Actions for ${actions.label}`} {...menu.button(item.id)}>
            <Ellipsis />
          </Button>
          <SharedMenu menu={menu} align="end">
            {() => <ActionItems items={actions.items} />}
          </SharedMenu>
        </>
      }
      below={
        (tail || progress || actions.copyError || started) && (
          <>
            {tail && <LiveOutput lines={t.tail!.slice(-1)} />}
            {progress}
            {actions.copyError && (
              <p role="alert" className="text-caption text-error">
                {actions.copyError}
              </p>
            )}
            {started && <ChildCard thread={started} />}
          </>
        )
      }
      open={open}
      onOpenChange={setOpen}
      detail={() => (
        <>
          <BodyNotice body={body} retry={retry} />
          {t?.edit_event_id && <NativeEdits item={item} />}
          {(item.images?.length || item.images_note) && <ToolImages item={item} sessionId={sessionId} />}
          {full && <ToolDetails item={full} />}
        </>
      )}
      {...menu.area(item.id)}
    />
  );
});
