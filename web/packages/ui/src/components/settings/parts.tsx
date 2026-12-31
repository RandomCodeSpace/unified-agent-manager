// What every page of Settings shares: its head, its rows, and the rows that save.
import { AlertIcon, CircleCrossIcon, Disclosure, flash, List, ListItem, Note as NdNote, Setting } from '@nodaic/ui';
import { ChevronLeft, Settings as Gear, X } from 'lucide-react';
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
import type { Settings, SettingsPatch } from '../../api';
import type { Motion } from '../../lib/motion';
import type { Theme } from '../../lib/theme';
import { Note, Skeleton, useApp } from '../common';
import type { settingSearch } from '../SettingsNav';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Tip } from '../ui/tooltip';
import { useKept, useRows } from './save';

/** What the head of the open page needs from the view around it. */
export interface PageFrame {
  title: string;
  /** Back to the list, on a phone. */
  onList?: () => void;
  onClose: () => void;
  /** The setting to show; a new object asks again. */
  at: { setting?: string };
}
export const PageFrameContext = createContext<PageFrame>({ title: '', onClose: () => {}, at: {} });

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
 * head. `ready` is false while the settings are on their way. `part` is something that stands in the place of the page.
 */
export function Page({
  part,
  tools,
  ready,
  children,
}: Readonly<{ part?: string; tools?: ReactNode; ready?: boolean; children: ReactNode }>) {
  const { title, onList, onClose, at } = useContext(PageFrameContext);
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
      <header className="flex min-h-[3.8125rem] shrink-0 flex-wrap items-center gap-2 border-b border-hairline pr-3 pl-6 max-[820px]:min-h-14 max-[820px]:gap-1 max-[820px]:pr-2 max-[820px]:pl-1">
        {onList && (
          <Tip label="All settings">
            <Button ref={back} size="icon-md" tone="neutral" aria-label="All settings" onClick={onList}>
              <ChevronLeft />
            </Button>
          </Tip>
        )}
        <div className="min-w-0 flex-1 py-1.5 max-[820px]:py-0">
          <p className="flex h-5 items-center gap-1.5 text-meta text-muted">
            <Gear aria-hidden="true" className="size-4" />
            {part ? `Settings, ${title}` : 'Settings'}
          </p>
          <h1 className="truncate text-heading text-ink">{part ?? title}</h1>
        </div>
        {!onList && tools && (
          <div className="flex flex-wrap items-center gap-2 @max-[40rem]/page:order-1 @max-[40rem]/page:w-full @max-[40rem]/page:pb-2.5">
            {tools}
          </div>
        )}
        <CloseButton onClose={onClose} />
      </header>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-6 pt-2.5 [scrollbar-gutter:stable] max-[820px]:px-4 max-[820px]:pt-1">
        {/* The space at the end is in the content, so that the foot of a long form stands on the lower edge. */}
        <div className="flex max-w-[96rem] flex-col gap-3 pb-8 max-[820px]:pb-6">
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

export function CloseButton({ onClose }: Readonly<{ onClose: () => void }>) {
  return (
    <Tip label="Close Settings">
      <Button size="icon-md" tone="neutral" aria-label="Close Settings" onClick={onClose}>
        <X />
      </Button>
    </Tip>
  );
}

type RowQuestion = NonNullable<ComponentProps<typeof ListItem>['question']>;

type RowProps = Readonly<{
  /** Find a setting comes to it by this. */
  id: string;
  title: ReactNode;
  icon?: ReactElement;
  /** What it does, in one line. */
  help?: ReactNode;
  /** The complete rule. */
  more?: ReactNode;
  question?: ComponentProps<typeof Setting>['question'];
}>;

/** One setting with its own control, and what became of its last change. */
export function SettingRow({
  id,
  title,
  answer,
  ...row
}: RowProps & Readonly<{ answer?: ComponentProps<typeof Setting>['answer']; children: ReactNode }>) {
  const { answerOf } = useRows();
  return <Setting {...row} data-setting={id} title={title as string} answer={answer ?? answerOf(id)} />;
}

/** A setting that is on or off, saved with the press. `risk`: on, it can do harm. */
export function SwitchRow({
  id,
  title,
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
      <form
        // The area of "More" for a finger reaches over what stands below it.
        className={`flex min-w-0 items-center gap-2 max-sm:flex-wrap ${row.more ? 'pointer-coarse:mt-1.5' : ''}`}
        onSubmit={(e) => void submit(e)}
      >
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
    // Without an action the note has no area.
    <NdNote {...rest} form="area" tone={tone} title={title} icon={icon} action={action ?? <span />}>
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

/** What a row that is no `Setting` says about its last change, if the service refused it. */
export function RowAnswer({ id }: Readonly<{ id: string }>) {
  const answer = useRows().answerOf(id);
  return answer?.kind === 'refused' ? <Refusal text={answer.text} again={answer.onRetry} /> : null;
}

/** A question about a group, as a first row: its head has no place for one. The focus goes back to the button that asked. */
export function GroupQuestion({ name, ...question }: RowQuestion & Readonly<{ name: string }>) {
  const [from] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      requestAnimationFrame(() => {
        if (from instanceof HTMLElement && document.activeElement === document.body) from.focus();
      });
    },
    [from],
  );
  return (
    <List columns aria-label={name}>
      <ListItem title={name} question={question} />
    </List>
  );
}

/** The name of a branch, a file or a model that stands alone, so it needs no ground. */
export const Mono = ({ cut, ...rest }: Omit<ComponentProps<'span'>, 'className'> & Readonly<{ cut?: boolean }>) => (
  <span {...rest} className={cut ? 'max-w-80 truncate font-mono text-caption' : 'font-mono text-caption'} />
);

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
  ...rest
}: Omit<ComponentProps<typeof Disclosure>, 'summary' | 'end' | 'title'> &
  Readonly<{ title: string; holds?: ReactNode }>) => (
  <Disclosure
    {...(rest as object)}
    summary={
      <>
        {title}
        {holds && <span className="ml-2 text-caption font-normal text-muted tabular-nums">{holds}</span>}
      </>
    }
  />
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
export type AddSetting = ReturnType<typeof settingSearch>['add'];
