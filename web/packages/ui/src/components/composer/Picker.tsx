import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Check, ChevronDown, Lock, X } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { type Command, type FileEntry } from '../../api';
import { cn } from '../../lib/cn';
import { commandReason } from '../../lib/composer';
import { useMedia } from '../common';
import { FileIcon } from '../FileIcon';
import { Button, rowClass } from '../ui/button';
import { PHONE } from '../ui/dialog';
import { Menu } from '../ui/menu';
import { PanelHead, PanelSection } from '../ui/panel';
import { BottomSheet } from '../ui/reader';
import { Tip } from '../ui/tooltip';
import { PHONE_PICKER, type Choice } from './shared';

/** The picker gives up width before anything after it: its value truncates down to its glyph. */
const SHRINK = 'min-w-8 shrink-99';

/**
 * One compact toolbar picker: the current value on a small ghost trigger, a radio menu to
 * change it (a bottom sheet on a phone, as the toolbar's other readers). When the value cannot be changed the trigger stays visible, disabled, and
 * says why on hover and focus, so the rule is visible instead of a missing control.
 * The value truncates when the row is short of room; the glyph, the accessible name, the tooltip and the menu still carry it.
 */
export function Picker({
  id,
  icon,
  label,
  heading,
  value,
  display,
  detail,
  spoken = display,
  choices,
  disabled,
  reason,
  hint,
  lock,
  columns,
  notice,
  footer,
  below,
  className,
  onChange,
}: Readonly<{
  id: string;
  icon: ReactNode;
  label: string;
  /** The menu's heading over the choices without a group (the provider's name); `label` when absent. */
  heading?: string;
  value: string;
  display: string;
  /** A quiet word after the value (the effort): in a short row it leaves before the value is cut. */
  detail?: string;
  /** The value and its detail in the tooltip and the accessible name. */
  spoken?: string;
  choices: Choice[];
  disabled: boolean;
  reason?: string;
  /** A second tooltip line (the model the latest turn was routed to). */
  hint?: string;
  /** Fixed for good (a subagent's): a lock in the chevron's place. */
  lock?: boolean;
  /** A head over the choices' columns (the model prices), aligned with the rows' text in the menu and the sheet. */
  columns?: ReactNode;
  /** A first row over the choices: something about the value itself, and where to change that. */
  notice?: { label: string; action: string; onSelect: () => void };
  /** A last row under the choices that opens somewhere else (the models hidden in Settings). */
  footer?: { label: string; onSelect: () => void };
  /** What stands under the choices and stays in sight while they scroll. */
  below?: (place: 'menu' | 'sheet') => ReactNode;
  className?: string;
  onChange: (value: string) => void;
}>) {
  const face = (
    <>
      {icon}
      {/* One line: the detail wraps out of sight when both do not fit, and only then is the value cut; with room for a
          letter or two alone it goes the same way, and the glyph stands for it. */}
      <span className="flex h-lh min-w-0 flex-wrap gap-x-1 overflow-hidden">
        <span className="flex h-lh min-w-0 flex-wrap overflow-hidden">
          <span aria-hidden="true" className="h-lh w-0" />
          <span className="max-w-[min(max-content,9rem)] min-w-0 grow basis-8 truncate">{display}</span>
        </span>{' '}
        {detail && <span className="shrink-0 text-muted">{detail}</span>}
      </span>
      {lock ? (
        <Lock aria-hidden="true" className="!size-3 text-faint" />
      ) : (
        <ChevronDown aria-hidden="true" className="!size-3 text-faint @max-md/toolbar:hidden" />
      )}
    </>
  );
  const item = (c: Choice) => (
    // A choice closes the menu, as it closes the phone's sheet.
    <Menu.RadioItem key={c.value} value={c.value} description={c.description} closeOnClick>
      {c.label}
    </Menu.RadioItem>
  );
  const line = (text?: string) => text && <span className="block text-on-primary/70">{text}</span>;
  // The value leads, since the trigger can be a bare glyph.
  const tip = (why?: string) => (
    <>
      {`${label}: ${spoken}`}
      {line(why)}
      {line(hint)}
    </>
  );
  const groups = [...new Set(choices.flatMap((c) => (c.group ? [c.group] : [])))];
  const ungrouped = choices.filter((c) => !c.group);
  // The heading over the choices without a group stays out when there are none, as when signed out only custom
  // models are listed; the columns then head the first group.
  const lead = ungrouped.length > 0 || groups.length === 0;
  const phone = useMedia(PHONE);
  // The phone's sheet: mounted from its opening until its exit has run.
  const [sheet, setSheet] = useState<boolean | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const radios = useRef<HTMLDivElement>(null);
  // A choice locks the picker while it saves: the same trigger stays, so the menu or sheet runs its exit and focus returns to it.
  const why = disabled ? (reason ?? `${label} cannot change now`) : undefined;
  const name = disabled ? `${label}: ${spoken}. ${reason ?? ''}${hint ? ` ${hint}.` : ''}` : `${label}: ${spoken}`;
  // A lock reads as a value, not a control turned off.
  const tone = lock
    ? 'text-body aria-disabled:cursor-default aria-disabled:opacity-100'
    : disabled
      ? 'text-muted'
      : 'text-body';
  if (phone || sheet !== null) {
    const radio = (c: Choice) => (
      <Radio.Root
        key={c.value}
        value={c.value}
        disabled={c.disabled}
        className={cn(
          rowClass,
          'group/choice min-h-11 cursor-default items-start py-1.5 focus-visible:bg-fill-hover focus-visible:-outline-offset-2 data-disabled:pointer-events-none',
        )}
      >
        <Check
          aria-hidden="true"
          strokeWidth={2.5}
          className="invisible mt-0.5 size-3.5 shrink-0 text-accent group-data-checked/choice:visible"
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-ui text-ink">{c.label}</span>
          {c.description && <span className="text-caption text-muted">{c.description}</span>}
        </span>
      </Radio.Root>
    );
    return (
      <>
        <Tip label={tip(why)}>
          <Button
            ref={trigger}
            id={id}
            size="sm"
            variant="subtle"
            aria-disabled={disabled || undefined}
            aria-label={name}
            aria-haspopup="dialog"
            aria-expanded={!!sheet}
            className={cn(SHRINK, '@max-md/toolbar:px-1.5', tone, className)}
            onClick={() => !disabled && setSheet(true)}
          >
            {face}
          </Button>
        </Tip>
        {sheet !== null && (
          <BottomSheet
            open={sheet}
            onClose={() => setSheet(false)}
            onClosed={() => setSheet(null)}
            label={label}
            initialFocus={() => radios.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? true}
            finalFocus={trigger}
          >
            <PanelHead className="pt-2 pr-2.5 pl-4">
              <div className="flex min-h-7 min-w-0 items-center gap-2 [&_svg]:size-4 [&_svg]:shrink-0">
                {icon}
                <h2 className="min-w-0 flex-1 truncate text-title text-ink">{label}</h2>
                <Button size="icon-sm" aria-label="Close" className="text-muted" onClick={() => setSheet(false)}>
                  <X />
                </Button>
              </div>
            </PanelHead>
            {notice && (
              <div className="px-2 pb-2">
                <button
                  type="button"
                  className={cn(rowClass, 'min-h-11')}
                  onClick={() => {
                    setSheet(false);
                    notice.onSelect();
                  }}
                >
                  <span className="flex-1">{notice.label}</span>
                  <span className="text-caption text-accent">{notice.action}</span>
                </button>
              </div>
            )}
            <RadioGroup
              ref={radios}
              aria-label={label}
              value={value}
              onValueChange={(v) => {
                setSheet(false);
                onChange(v as string);
              }}
              className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-1 pb-4"
            >
              {lead && (
                <PanelSection label={heading ?? label}>
                  {/* The rows' text starts past their 14px check and its 8px gap. */}
                  {columns && <div className="pb-1 pl-[22px]">{columns}</div>}
                  <div className="-mx-2 flex flex-col">{ungrouped.map(radio)}</div>
                </PanelSection>
              )}
              {groups.map((group, i) => (
                <PanelSection key={group} label={group}>
                  {!lead && i === 0 && columns && <div className="pb-1 pl-[22px]">{columns}</div>}
                  <div className="-mx-2 flex flex-col">{choices.filter((c) => c.group === group).map(radio)}</div>
                </PanelSection>
              ))}
            </RadioGroup>
            {footer && (
              <div className="-mt-2 flex flex-col px-2 pb-4">
                <button
                  type="button"
                  className={cn(rowClass, 'min-h-11 text-muted')}
                  onClick={() => {
                    setSheet(false);
                    footer.onSelect();
                  }}
                >
                  {footer.label}
                </button>
              </div>
            )}
            {below?.('sheet')}
          </BottomSheet>
        )}
      </>
    );
  }
  return (
    // Not `disabled` on the trigger: a native disabled button drops focus and its reason's tooltip.
    <Menu.Root
      modal={false}
      onOpenChange={(open, details) => {
        if (open && disabled) details.cancel();
      }}
    >
      <Tip label={tip(why)}>
        <Menu.Trigger
          render={
            <Button
              id={id}
              size="sm"
              variant="subtle"
              aria-disabled={disabled || undefined}
              aria-label={name}
              className={cn(SHRINK, '@max-md/toolbar:px-1.5', tone, className)}
            />
          }
        >
          {face}
        </Menu.Trigger>
      </Tip>
      <Menu.Content
        side="top"
        align="start"
        sideOffset={6}
        grows={!!below}
        className={cn(
          'flex flex-col overflow-hidden',
          columns ? 'min-w-80' : below ? 'min-w-64' : 'min-w-52',
          PHONE_PICKER,
        )}
      >
        <div className="-m-1 min-h-0 overflow-x-hidden overflow-y-auto p-1">
          {notice && (
            <>
              <Menu.Item onClick={notice.onSelect}>
                <span className="flex-1">{notice.label}</span>
                <span className="text-caption text-accent">{notice.action}</span>
              </Menu.Item>
              <Menu.Separator />
            </>
          )}
          <Menu.RadioGroup value={value} onValueChange={(v) => onChange(v as string)}>
            {lead && <Menu.Label>{heading ?? label}</Menu.Label>}
            {/* Lined up with a radio row's text, past its indicator (`pl-7`). */}
            {lead && columns && <div className="pr-2 pb-1 pl-7">{columns}</div>}
            {ungrouped.map(item)}
            {groups.map((group, i) => [
              (lead || i > 0) && <Menu.Separator key={`separator-${group}`} />,
              <Menu.Group key={group}>
                <Menu.Label>{group}</Menu.Label>
                {!lead && i === 0 && columns && <div className="pr-2 pb-1 pl-7">{columns}</div>}
                {choices.filter((c) => c.group === group).map(item)}
              </Menu.Group>,
            ])}
          </Menu.RadioGroup>
          {footer && (
            <>
              <Menu.Separator />
              <Menu.Item className="text-muted" onClick={footer.onSelect}>
                {footer.label}
              </Menu.Item>
            </>
          )}
        </div>
        {below?.('menu')}
      </Menu.Content>
    </Menu.Root>
  );
}

/** The row's accessible name: the command, its aliases, and why it cannot run or what it does. */
export function commandLabel(c: Command, live: boolean): string {
  const names = [c.name, ...(c.aliases ?? [])].map((name) => `/${name}`).join(', ');
  return [names, c.input_hint, c.description, commandReason(c, live)].filter(Boolean).join('. ');
}

export function CommandRow({ c }: Readonly<{ c: Command }>) {
  return (
    <>
      <span className="shrink-0 text-caption font-medium text-ink">/{c.name}</span>{' '}
      {c.aliases?.length ? (
        <span className="truncate text-caption text-muted" title={c.aliases.map((name) => `/${name}`).join(', ')}>
          {c.aliases.map((name) => `/${name}`).join(', ')}
        </span>
      ) : null}{' '}
      {c.input_hint && (
        <span className="min-w-0 truncate text-caption text-muted" title={c.input_hint}>
          {c.input_hint}
        </span>
      )}{' '}
      {c.description && (
        <span className="min-w-0 flex-1 truncate text-caption text-muted" title={c.description}>
          {c.description}
        </span>
      )}
    </>
  );
}

export function FileRow({ f }: Readonly<{ f: FileEntry }>) {
  const cut = f.path.lastIndexOf('/');
  const dir = cut >= 0 ? f.path.slice(0, cut + 1) : '';
  const base = f.path.slice(cut + 1);
  return (
    <>
      <FileIcon path={f.path} folder={f.type === 'directory'} />
      <span className="flex min-w-0 text-caption">
        {dir && (
          <span className="min-w-0 truncate text-muted" title={f.path}>
            {dir}
          </span>
        )}
        <span className="shrink-0 text-ink">
          {base}
          {f.type === 'directory' && '/'}
        </span>
      </span>
    </>
  );
}
