// What every page of Settings shares: its head, its rows, and the rows that save.
import {
  AlertIcon,
  CircleCrossIcon,
  Disclosure,
  flash,
  InfoTip,
  Note as NdNote,
  ScrollArea,
  Setting,
  SettingGroup,
  Tabs,
} from '@nodaic/ui';
import { ChevronLeft, Settings as Gear } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
  type SubmitEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { Settings, SettingsPatch } from '../../api';
import type { Motion } from '../../lib/motion';
import type { Theme } from '../../lib/theme';
import { Note, Skeleton, useApp } from '../common';
import type { settingEntries } from '../SettingsNav';
import { PageHead } from '../common/PageHead';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Tip } from '../ui/tooltip';
import { useKept, useRows } from './save';

/** What the head of the open page needs from the view around it. */
export interface PageFrame {
  title: string;
  /** Back to the list, on a phone. */
  onList?: () => void;
  /** The button that closes Settings. */
  close?: ReactElement;
  /** The setting to show; a new object asks again. */
  at: { setting?: string };
}
export const PageFrameContext = createContext<PageFrame>({ title: '', at: {} });

/** What takes the focus for a setting that was asked for: the choice that is on, else the first control of its row. */
const controlOf = (row: HTMLElement) =>
  row.querySelector<HTMLElement>('[role="switch"], input[type="radio"]:checked') ??
  // The control of a row stands after its "More".
  row.querySelector<HTMLElement>('.nd-setting-control :is(input, select, textarea, button)') ??
  row.querySelector<HTMLElement>('input, select, summary, button');

/** Brings the setting `at` names into view once it is there: some parts read their data after the page opens. */
function useJump(area: RefObject<HTMLElement | null>, at: PageFrame['at']) {
  useEffect(() => {
    const box = area.current;
    if (!at.setting || !box) return;
    const key = CSS.escape(at.setting);
    const observer = new MutationObserver(locate);
    function locate() {
      const row = box?.querySelector<HTMLElement>(`[data-setting="${key}"], #${key}`);
      if (!row) return;
      observer.disconnect();
      row.scrollIntoView({ block: 'center' });
      const control = controlOf(row);
      // A group whose controls are still on their way takes the focus itself.
      if (!control && row.tabIndex < 0) row.tabIndex = -1;
      (control ?? row).focus({ preventScroll: true });
      flash(row);
    }
    observer.observe(box, { childList: true, subtree: true, attributeFilter: ['data-setting'] });
    locate();
    return () => observer.disconnect();
  }, [area, at]);
}

/**
 * One page: its head, with `tools` for the whole page, over the box that scrolls. On a phone the tools stand below the
 * head. `info` explains the page. `ready` is false while the settings are on their way. `part` is something that stands in the place of the page.
 */
export function Page({
  part,
  info,
  tools,
  ready,
  children,
}: Readonly<{ part?: string; info?: ReactNode; tools?: ReactNode; ready?: boolean; children: ReactNode }>) {
  const { title, onList, close, at } = useContext(PageFrameContext);
  const { loaded } = useApp();
  const area = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useJump(area, at);
  // A phone comes from the row of the list, which is gone. A page that its address loads needs no focus.
  useEffect(() => {
    if (!part && navigator.userActivation?.hasBeenActive !== false) back.current?.focus();
  }, [part]);
  return (
    <section ref={area} aria-label={title} className="@container/page flex min-w-0 flex-1 flex-col">
      <PageHead
        leading={
          onList && (
            <Tip label="All settings">
              <Button ref={back} size="icon-md" tone="neutral" aria-label="All settings" onClick={onList}>
                <ChevronLeft />
              </Button>
            </Tip>
          )
        }
        crumbs={[
          { id: 'settings', label: 'Settings', icon: <Gear aria-hidden="true" className="size-4" /> },
          ...(part ? [{ id: 'page', label: title }] : []),
        ]}
        title={part ?? title}
        info={info}
        close={close}
      >
        {!onList && tools && (
          <div className="flex flex-wrap items-center gap-2 @max-[40rem]/page:order-1 @max-[40rem]/page:w-full @max-[40rem]/page:pb-1">
            {tools}
          </div>
        )}
      </PageHead>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-6 pt-2.5 [scrollbar-gutter:stable] max-[820px]:px-4 max-[820px]:pt-1">
        {/* The space at the end is in the content, so that the foot of a long form stands on the lower edge. */}
        {/* With lists (PageLists), the page has the height of the window: the settings stay, and the lists scroll. */}
        <div className="flex max-w-[96rem] flex-col gap-3 pb-8 *:shrink-0 max-[820px]:pb-6 min-[821px]:has-[>[data-lists]]:h-full min-[821px]:has-[>[data-lists]]:pb-0">
          {onList && tools && <div className="flex flex-wrap items-center gap-2 pt-2">{tools}</div>}
          {loaded && ready !== false ? (
            children
          ) : (
            <Skeleton label="Loading settings…" rows={4} size="row" className="gap-3 pt-3" />
          )}
        </div>
      </div>
    </section>
  );
}

/** One of the lists below the settings of a page. */
interface PageList {
  id: string;
  title: string;
  /** How many it has, in its tab. */
  count?: number;
  /** The settings in it that Find a setting knows. */
  settings?: readonly string[];
  /** A `ListGroup`. */
  content: ReactNode;
}

/** The place at the end of the row of tabs for the buttons of the open list; undefined for a list that stands alone. */
const ListEndContext = createContext<HTMLElement | null | undefined>(undefined);

/**
 * The lists of a page, below its settings: they take the rest of the window and scroll there, each one in a tab of its own. On
 * a phone the page scrolls as one.
 */
export function PageLists({ label, lists }: Readonly<{ label: string; lists: readonly (PageList | false)[] }>) {
  const { at } = useContext(PageFrameContext);
  const shown = lists.filter((list) => !!list);
  const [asked, setAsked] = useState<PageFrame['at'] | null>(null);
  /** The tab that was chosen, also when the page opens again. */
  const [tab, setTab] = useKept(`list ${label}`, '');
  /** The tab of the setting that was asked for, until a press. */
  const [found, setFound] = useState('');
  const [end, setEnd] = useState<HTMLElement | null>(null);
  if (at !== asked) {
    setAsked(at);
    setFound(shown.find((list) => at.setting && list.settings?.includes(at.setting))?.id ?? '');
  }
  const open = shown.find((list) => list.id === (found || tab)) ?? shown[0];
  if (!open) return null;
  return (
    <div data-lists="" className="flex min-w-0 flex-col min-[821px]:min-h-0 min-[821px]:flex-[1_0_18rem]">
      {shown.length === 1 ? (
        open.content
      ) : (
        <ListEndContext value={end}>
          <Tabs
            fill
            // The line around a row that asks or that is gone stands out of the list.
            className="[&>.nd-tab-panel]:-mx-4"
            label={label}
            value={open.id}
            onValueChange={(next) => {
              setFound('');
              setTab(next);
            }}
            end={<span ref={setEnd} className="flex flex-wrap items-center gap-2" />}
            options={shown.map(({ id, title, count, content }) => ({
              value: id,
              text: title,
              label: (
                <>
                  {title}
                  {count !== undefined && <span className="ml-1.5 font-normal text-muted tabular-nums">{count}</span>}
                </>
              ),
              content,
            }))}
          />
        </ListEndContext>
      )}
    </div>
  );
}

/** A list in `PageLists`, with the props of a `SettingGroup`. In a tab, its buttons stand at the end of the row of tabs. */
export function ListGroup({
  title,
  info,
  detail,
  aside,
  question,
  children,
  ...rest
}: Omit<ComponentProps<typeof SettingGroup>, 'title' | 'className'> & Readonly<{ title: string }>) {
  const end = useContext(ListEndContext);
  // The button that asked comes back with an answer, and takes the focus again.
  const asks = !!question;
  useEffect(() => {
    if (!asks || !end) return;
    return () => {
      requestAnimationFrame(() => {
        // Nothing has the focus, or the window around it.
        if (document.activeElement?.contains(end)) end.querySelector<HTMLElement>('.nd-button')?.focus();
      });
    };
  }, [asks, end]);
  if (end === undefined)
    return (
      <SettingGroup
        {...(rest as object)}
        title={title}
        info={info}
        detail={detail}
        aside={aside}
        question={question}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="-mx-4 min-h-0 flex-1 px-4 min-[821px]:overflow-x-hidden min-[821px]:overflow-y-auto min-[821px]:overscroll-contain min-[821px]:pb-4">
          {children}
        </div>
      </SettingGroup>
    );
  return (
    <SettingGroup
      {...(rest as object)}
      aria-label={question ? undefined : title}
      // A question has a title line, for its Cancel.
      title={question ? title : undefined}
      question={question}
      // The line of the tabs is the one above the first row.
      className="mx-4 -mt-[13px]"
    >
      {end &&
        !question &&
        createPortal(
          <>
            {detail && <span>{detail}</span>}
            {info && <InfoTip label={title}>{info}</InfoTip>}
            {aside}
          </>,
          end,
        )}
      {children}
    </SettingGroup>
  );
}

type Answer = NonNullable<ComponentProps<typeof Setting>['answer']>;
/** What a row or the head of a group asks before a loss. */
export type RowQuestion = NonNullable<ComponentProps<typeof Setting>['question']>;

type RowProps = Readonly<{
  /** Find a setting comes to it by this. */
  id: string;
  title: ReactNode;
  icon?: ReactElement;
  /** What it does, in one line: behind the info icon after its name. */
  help?: ReactNode;
  /** The complete rule, after `help`. */
  more?: ReactNode;
  /** What is so now, always in view: why it is off, what is saved, an error. */
  fact?: ReactNode;
  question?: ComponentProps<typeof Setting>['question'];
  /** In a group with two columns, it takes both. */
  full?: boolean;
}>;

/** An explanation is one press away, so that the page is a list of names and controls. */
const info = (help: ReactNode, more: ReactNode) =>
  help && more ? (
    <>
      {help} {more}
    </>
  ) : (
    help || more
  );

/** One setting with its own control, and what became of its last change. */
export function SettingRow({
  id,
  title,
  help,
  more,
  fact,
  answer,
  ...row
}: RowProps & Readonly<{ answer?: ComponentProps<typeof Setting>['answer']; children: ReactNode }>) {
  const { answerOf } = useRows();
  return (
    <Setting
      {...row}
      data-setting={id}
      title={title as string}
      info={info(help, more)}
      help={fact}
      answer={answer ?? answerOf(id)}
    />
  );
}

/** A setting that is on or off, saved with the press. `risk`: on, it can do harm. */
export function SwitchRow({
  id,
  title,
  help,
  more,
  fact,
  on,
  risk = false,
  disabled,
  patch,
  ...row
}: RowProps &
  Readonly<{
    on: boolean;
    risk?: boolean;
    disabled?: boolean;
    /** What the service saves, or what a press does. */
    patch: (on: boolean) => SettingsPatch | void;
  }>) {
  const { answerOf, save } = useRows();
  return (
    <Setting
      {...row}
      data-setting={id}
      title={title as string}
      info={info(help, more)}
      help={fact}
      answer={answerOf(id)}
      risk={risk && on}
      checked={on}
      disabled={disabled}
      onCheckedChange={(next) => {
        const change = patch(next);
        if (change) void save(id, change);
      }}
    />
  );
}

/**
 * A text or a number that is saved with Save or Enter. What is typed stays until then, also while the page is closed, and
 * after a refusal. `beside` is another button of the field.
 */
export function TextRow({
  id,
  value,
  onSave,
  width = 'w-60',
  type = 'text',
  valid = () => true,
  beside,
  field,
  ...row
}: RowProps &
  Readonly<{
    value: string;
    onSave: (value: string) => Promise<boolean>;
    width?: string;
    type?: 'text' | 'number';
    valid?: (value: string) => boolean;
    beside?: ReactNode;
    field?: Partial<ComponentProps<typeof Input>>;
  }>) {
  const { answerOf, waits } = useRows();
  // `unread`: the field holds text that is no number, which it reports as empty; that is never "no value".
  const [draft, setDraft] = useKept<{ text: string; unread?: boolean } | null>(`row ${id}`, null);
  const text = draft?.text ?? value;
  const ok = !draft?.unread && valid(text.trim());
  const busy = waits(id);
  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!busy && ok && text.trim() !== value && (await onSave(text.trim()))) setDraft(null);
  }
  return (
    <SettingRow {...row} id={id}>
      <form className="flex min-w-0 items-center gap-2 max-sm:flex-wrap" onSubmit={(e) => void submit(e)}>
        <Input
          {...(field as object)}
          className={`${width} max-w-full min-w-0`}
          spellCheck={false}
          autoComplete="off"
          {...(type === 'number' ? { type, inputMode: 'numeric' as const, step: 1 } : {})}
          value={text}
          readOnly={busy}
          aria-invalid={!ok || answerOf(id)?.kind === 'refused' || undefined}
          onChange={(e) => {
            const next = { text: e.target.value, unread: e.target.validity?.badInput };
            setDraft(next.text === value && !next.unread ? null : next);
          }}
        />
        {/* Not `disabled`: after a save that would take the focus from it. */}
        <Button type="submit" variant="secondary" aria-disabled={busy || !ok || text.trim() === value || undefined}>
          Save
        </Button>
        {beside}
      </form>
    </SettingRow>
  );
}

/** A whole number from `min`; an empty field is null, which `empty` names. */
export function NumberRow({
  value,
  empty,
  onSave,
  min = 0,
  max,
  ...row
}: Omit<ComponentProps<typeof TextRow>, 'value' | 'onSave' | 'type' | 'valid' | 'width' | 'field'> &
  Readonly<{
    value: number | null;
    empty: string;
    onSave: (value: number | null) => Promise<boolean>;
    min?: number;
    max?: number;
  }>) {
  return (
    <TextRow
      {...row}
      type="number"
      width="w-24"
      field={{ min, max, placeholder: empty }}
      value={value === null ? '' : String(value)}
      valid={(text) => {
        const n = Number(text);
        return text === '' || (Number.isInteger(n) && n >= min && (max === undefined || n <= max));
      }}
      onSave={(text) => onSave(text === '' ? null : Number(text))}
    />
  );
}

/** The model catalog did not load: the reason and a retry; nothing while it is here or on its way. */
export function CatalogError() {
  const { metaError, refreshMeta } = useApp();
  if (!metaError) return null;
  return (
    <Fault
      tone="danger"
      title="The model catalog did not load"
      action={
        <Button size="sm" variant="secondary" onClick={refreshMeta}>
          Try again
        </Button>
      }
    >
      {metaError}
    </Fault>
  );
}

/** What is wrong, what still works, and the one step that helps, as an area of its colour. */
export function Fault({
  tone,
  title,
  action,
  children,
  ...rest
}: Readonly<{
  tone: 'danger' | 'warning' | 'neutral';
  title: string;
  action?: ReactNode;
  children?: ReactNode;
  role?: 'alert' | 'status';
}>) {
  const icon = { danger: <CircleCrossIcon />, warning: <AlertIcon />, neutral: undefined }[tone];
  return (
    <NdNote {...rest} form="area" tone={tone} title={title} icon={icon} action={action}>
      {children}
    </NdNote>
  );
}

/** Why something was refused, at its row, with the way to try once more. */
export function Refusal({ text, again }: Readonly<{ text: string; again?: () => void }>) {
  return (
    <Note tone="error" role="alert">
      {text}{' '}
      {again && (
        <Button size="xs" variant="secondary" onClick={again}>
          Try again
        </Button>
      )}
    </Note>
  );
}

/** What a form or a group says about its last change, if the service refused it. A row of a list has `answer` for it. */
export function RowAnswer({ id }: Readonly<{ id: string }>) {
  const answer = useRows().answerOf(id);
  return answer?.kind === 'refused' ? <Refusal text={answer.text} again={answer.onRetry} /> : null;
}

/** For a row that has its own words for what was done: only the reason of a refusal. */
export const ifRefused = (answer: Answer | null) => (answer?.kind === 'refused' ? answer : undefined);

/** A sentence about a list or a group, where a row would stand. */
export const Said = (props: ComponentProps<typeof Note>) => (
  <div className="py-2">
    <Note {...props} />
  </div>
);

/** One closed line: more of the same, one press away, with what it holds in words. */
export const ClosedLine = ({
  title,
  holds,
  scrolls,
  children,
  ...rest
}: Omit<ComponentProps<typeof Disclosure>, 'summary' | 'end' | 'title'> &
  Readonly<{
    title: string;
    holds?: ReactNode;
    /** It can be long: it scrolls in an area of its own, and on a phone with the page. */
    scrolls?: boolean;
  }>) => (
  <Disclosure
    {...(rest as object)}
    summary={
      <>
        {title}
        {holds && <span className="ml-2 text-caption font-normal text-muted tabular-nums">{holds}</span>}
      </>
    }
  >
    {scrolls ? (
      <ScrollArea label={title} fade className="max-h-96 overflow-x-hidden max-[820px]:max-h-none">
        {/* The ghost buttons at the end of a row stand out of it. */}
        <div className="pr-3">{children}</div>
      </ScrollArea>
    ) : (
      children
    )}
  </Disclosure>
);

export type Catalog = ReturnType<typeof useApp>['meta'];

/** "2 of 4 on": a group of switches in words. */
export const onCount = (switches: readonly unknown[]) => `${switches.filter(Boolean).length} of ${switches.length} on`;

/** What Find a setting reads beside the pages' own words: each page adds its settings from it (`search…`). */
export interface SearchSources {
  settings: Settings;
  meta: Catalog;
  theme: Theme;
  motion: Motion;
  /** This browser can log out: the service asks for an access token. */
  access: boolean;
}
export type AddSetting = ReturnType<typeof settingEntries>['add'];
