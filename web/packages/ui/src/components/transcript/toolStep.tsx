import { Code, SharedMenu, Text, useMenu } from '@nodaic/ui';
import { Step } from '@nodaic/chat';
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
import { memo, useContext, type ReactNode } from 'react';
import type { Interaction, Item } from '../../api';
import {
  agentIdOf,
  callState,
  callWords,
  saidResult,
  waitedWords,
  workOf,
  type StepIcon,
  type StepWords,
} from '../../lib/transcript';
import { openCall } from '../../lib/turnState';
import { FileLink } from '../common';
import { BodyNotice, useDisclosure, useItemBody } from '../Details';
import { LiveOutput } from '../LiveOutput';
import { SubagentTag, useScope } from '../Subagents';
import { Button } from '../ui/button';
import { ActionItems } from '../ui/actions';
import { UamTool } from '../ui/uam';
import { ChildCard } from './childThread';
import { StepTime, resultOf, useStepPlace } from './row';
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

/** Their label is a sentence or a title, not something that was done with a thing. */
const IN_WORDS: readonly StepIcon[] = ['question', 'intent', 'subagent'];
/** What they were done with is a command, a pattern, a path or an address. */
const WITH_CODE: readonly StepIcon[] = ['command', 'search', 'find', 'fetch', 'read', 'image', 'edit', 'create'];

/** "Ran go test ./..." as what was done, which the eye finds first, and with what. `file`: its name is a link beside it. */
function titleOf(words: StepWords, running: boolean, file?: string): { subject?: ReactNode; title: ReactNode } {
  const { label, icon, agent, uam, intent } = words;
  if (intent)
    return {
      title: (
        <Text as="span" tone="neutral">
          {label}
        </Text>
      ),
    };
  if (agent) return { subject: label, title: <SubagentTag id={agent.id} name={agent.name} still /> };
  if (uam)
    return {
      // In the line, and not a box of its own: its words stand on the line of the words after it.
      subject: <UamTool className="inline! [&>svg]:mr-1" name={uam.name} word={uam.word} running={running} />,
      title: file ? null : uam.arg || null,
    };
  if (IN_WORDS.includes(icon)) return { title: label };
  const said = file ? label.slice(0, -file.split('/').pop()!.length).trimEnd() : label;
  const at = said.indexOf(' ');
  if (at < 0) return { subject: said, title: null };
  const what = said.slice(at + 1).replace(/^· /, '');
  // A pattern without its quotation marks: as code it needs none. "The web for “x”" are words.
  const pattern = /^“(.*)”$/s.exec(what)?.[1];
  const code = icon === 'search' ? pattern : WITH_CODE.includes(icon) && what;
  return { subject: said.slice(0, at), title: code ? <Code>{code}</Code> : what };
}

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
  placed = false,
  className,
}: {
  item: Item;
  live: boolean;
  sessionId?: string;
  approvals?: Interaction[];
  /** It has a place of its own in the time of the list, by a clock or a bar. */
  placed?: boolean;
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
  const state = callState(item, live, words);
  const edits = words.icon === 'edit' || words.icon === 'create';
  // "Read redraw.go": the name is the file's link.
  const name = actions.file?.split('/').pop();
  const file = name && words.label.endsWith(` ${name}`) ? actions.file : undefined;
  const tail = running && !!t?.tail?.length;
  const progress = live && toolProgress(t);
  const placeOf = useStepPlace();
  const { work, waited } = workOf(item, approvals);
  const waitedFor = work.to !== undefined && waitedWords(waited);
  const result = [...saidResult(words), ...(waitedFor ? [{ text: waitedFor, tone: 'muted' as const }] : [])];
  return (
    <Step
      ref={attach}
      id={`item-${item.id}`}
      className={className}
      state={state}
      icon={<Icon aria-hidden="true" />}
      {...(placed && placeOf(item.time, { ...work, state }, edits && state === 'done' ? 'success' : undefined))}
      {...titleOf(words, state === 'running', file)}
      control={file && <FileLink path={file} />}
      {...resultOf(result)}
      time={
        <StepTime
          start={item.time}
          ms={work.took}
          since={running ? new Date(Date.parse(item.time) + waited).toISOString() : undefined}
        />
      }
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
