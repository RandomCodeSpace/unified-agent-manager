import { Menu, MenuFoot, MenuItem, MenuRadioGroup, MenuSeparator } from '@nodaic/ui';
import { ChevronDown, Lock } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { type Command, type FileEntry } from '../../api';
import { cn } from '../../lib/cn';
import { commandReason } from '../../lib/composer';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import type { Choice } from './shared';

const option = (c: Choice) => ({
  value: c.value,
  label: c.label,
  icon: c.icon,
  detail: c.description || undefined,
  disabled: !!c.disabled,
  reason: undefined,
});

/**
 * One compact toolbar picker: the current value on a small button, and a menu to change it. When the value cannot be
 * changed the button stays visible, disabled, and says why on hover and focus, so the rule is visible instead of a
 * missing control. It gives up width before anything after it: the value truncates down to its glyph; the accessible
 * name, the tooltip and the menu still carry it.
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
  side = 'top',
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
  /** Columns for the `cells` of the choices without a group (the model prices), and their one unit. */
  columns?: { names: readonly [string, string]; note: string };
  /** A first row over the choices: something about the value itself, and where to change that. */
  notice?: { label: string; action: string; onSelect: () => void };
  /** A last row under the choices that opens somewhere else (the models hidden in Settings). */
  footer?: { label: string; onSelect: () => void };
  /** What stands under the choices and stays in sight while they scroll. */
  below?: ReactNode;
  side?: 'top' | 'bottom';
  className?: string;
  onChange: (value: string) => void;
}>) {
  const line = (text?: string) => text && <span className="block text-muted">{text}</span>;
  const ungrouped = choices.filter((c) => !c.group);
  const groups = [...new Set(choices.flatMap((c) => (c.group ? [c.group] : [])))].map((group) => ({
    heading: group,
    of: choices.filter((c) => c.group === group),
  }));
  // The heading over the choices without a group stays out when there are none, as when signed out only custom
  // models are listed; the columns then head the first group.
  const lists = ungrouped.length || !groups.length ? [{ heading: heading ?? label, of: ungrouped }, ...groups] : groups;
  return (
    <Menu
      side={side}
      phone="sheet"
      title={label}
      className={columns ? 'sm:w-128' : below ? 'sm:w-64' : 'sm:w-52'}
      trigger={
        // The value leads, since the trigger can be a bare glyph.
        <Tip
          label={
            <>
              {`${label}: ${spoken}`}
              {line(disabled ? (reason ?? `${label} cannot change now`) : undefined)}
              {line(hint)}
            </>
          }
        >
          {/* Not `disabled`: a native disabled button drops focus and its reason's tooltip. */}
          <Button
            id={id}
            size="sm"
            variant="subtle"
            aria-disabled={disabled || undefined}
            aria-label={
              disabled ? `${label}: ${spoken}. ${reason ?? ''}${hint ? ` ${hint}.` : ''}` : `${label}: ${spoken}`
            }
            tone={disabled && !lock ? 'neutral' : undefined}
            className={cn('min-w-8 shrink-99', className)}
          >
            {icon}
            {/* One line: the detail wraps out of sight when both do not fit, and only then is the value cut; with room
                for a letter or two alone it goes the same way, and the glyph stands for it. */}
            <span className="flex h-lh min-w-0 flex-wrap gap-x-1 overflow-hidden">
              <span className="flex h-lh min-w-0 flex-wrap overflow-hidden">
                <span aria-hidden="true" className="h-lh w-0" />
                <span className="max-w-[min(max-content,9rem)] min-w-0 grow basis-8 truncate">{display}</span>
              </span>{' '}
              {detail && <span className={cn('shrink-0', !disabled && 'text-muted')}>{detail}</span>}
            </span>
            {lock ? (
              <Lock aria-hidden="true" className="!size-3 text-faint" />
            ) : (
              <ChevronDown aria-hidden="true" className="!size-3 text-faint @max-[30rem]/toolbar:hidden" />
            )}
          </Button>
        </Tip>
      }
    >
      {() => (
        <>
          {notice && (
            <>
              <MenuItem hint={notice.action} onClick={notice.onSelect}>
                {notice.label}
              </MenuItem>
              <MenuSeparator />
            </>
          )}
          {lists.map((list, i) => (
            <Fragment key={list.heading}>
              {i > 0 && <MenuSeparator />}
              {columns && i === 0 ? (
                <MenuRadioGroup
                  closeOnChoice
                  label={list.heading}
                  value={value}
                  onValueChange={onChange}
                  columns={columns.names}
                  columnsNote={columns.note}
                  options={list.of.map((c) => ({ ...option(c), cells: c.cells }))}
                />
              ) : (
                <MenuRadioGroup
                  closeOnChoice
                  label={list.heading}
                  value={value}
                  onValueChange={onChange}
                  options={list.of.map(option)}
                />
              )}
            </Fragment>
          ))}
          {/* It stays in view: the end of a long list is not where someone looks for a model that is not there. */}
          {(footer || below) && (
            <MenuFoot>
              {footer && <MenuItem onClick={footer.onSelect}>{footer.label}</MenuItem>}
              {footer && below && <MenuSeparator />}
              {below}
            </MenuFoot>
          )}
        </>
      )}
    </Menu>
  );
}

/** The row's accessible name: the command, its aliases, and why it cannot run or what it does. */
export function commandLabel(c: Command, live: boolean): string {
  const names = [c.name, ...(c.aliases ?? [])].map((name) => `/${name}`).join(', ');
  return [names, c.input_hint, c.description, commandReason(c, live)].filter(Boolean).join('. ');
}

/** `off`: it cannot run now, and the row has one colour for all of it. */
export function CommandRow({ c, off = false }: Readonly<{ c: Command; off?: boolean }>) {
  const quiet = off ? undefined : 'text-muted';
  return (
    <>
      <span className="shrink-0 text-caption font-medium">/{c.name}</span>{' '}
      {c.aliases?.length ? (
        <span className={cn('truncate text-caption', quiet)} title={c.aliases.map((name) => `/${name}`).join(', ')}>
          {c.aliases.map((name) => `/${name}`).join(', ')}
        </span>
      ) : null}{' '}
      {c.input_hint && (
        <span className={cn('min-w-0 truncate text-caption', quiet)} title={c.input_hint}>
          {c.input_hint}
        </span>
      )}{' '}
      {c.description && (
        <span className={cn('min-w-0 flex-1 truncate text-caption', quiet)} title={c.description}>
          {c.description}
        </span>
      )}
    </>
  );
}

/** The path of a file; its folder gives up its room first. */
export function FilePath({ f }: Readonly<{ f: FileEntry }>) {
  const cut = f.path.lastIndexOf('/');
  const dir = cut >= 0 ? f.path.slice(0, cut + 1) : '';
  const base = f.path.slice(cut + 1);
  return (
    <span className="flex min-w-0 text-caption">
      {dir && (
        <span className="min-w-0 truncate text-muted" title={f.path}>
          {dir}
        </span>
      )}
      <span className="shrink-0">
        {base}
        {f.type === 'directory' && '/'}
      </span>
    </span>
  );
}
