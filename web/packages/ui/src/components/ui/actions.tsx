import { MenuItem, MenuSeparator, MenuSubmenu, type ItemAction } from '@nodaic/ui';
import { Fragment, type ReactElement, type ReactNode } from 'react';

/** One action, for a menu of a button, for the menu of a right-click, and for the header's menu. */
export interface ActionItem {
  key: string;
  label: string;
  icon?: ReactNode;
  onSelect?: () => void;
  /** Opens this address in a new tab, as a link: the browser's own menu can copy it. */
  href?: string;
  /** The address is a file to save under this name. */
  download?: string;
  disabled?: boolean;
  /** Why it is disabled; shown under the item so the rule is visible, not guessed. */
  reason?: string;
  /** More about the row than its words, for a pointer that rests on it and for a screen reader; nothing is drawn. */
  title?: string;
  /** A few muted words at the row's end: its keyboard shortcut, a count, why it waits. */
  hint?: string;
  /** Opens these beside it instead of an action of its own. A single one takes the row's place, none leaves no row. */
  items?: ActionItem[];
  /** Its words when it stands in the menu alone, without the submenu that names what it is about. */
  alone?: string;
  /** A second line under the label (what the action last found). */
  detail?: string;
  /** The action moves focus itself (an inline editor); the closing menu then leaves focus alone. */
  takesFocus?: boolean;
  danger?: boolean;
  warning?: boolean;
  /** Optional trailing visual (such as a status dot), placed at the row's end. */
  end?: ReactNode;
  /** Draws a separator above this item. */
  separator?: boolean;
}

/** The rows as they are drawn: a submenu of one entry is that entry, in the submenu's place, and one of none is no row. */
function drawn(items: ActionItem[]): ActionItem[] {
  let separator = false;
  return items.flatMap((item) => {
    separator ||= !!item.separator;
    if (item.items && !item.items.length) return [];
    const [only, more] = item.items ?? [];
    const row = only && !more ? { ...only, label: only.alone ?? only.label } : item;
    const out = { ...row, separator };
    separator = false;
    return [out];
  });
}

/**
 * `items` for the rows of a list, which has one menu for all of them: data, that the list asks for when somebody opens it.
 * `inRow`: the action that the row also has as a small button, while it can be done.
 */
export function menuData(items: ActionItem[], inRow?: string): ItemAction[] {
  return drawn(items).map(({ key, items: more, ...item }) => {
    const row = {
      value: key,
      label: item.label,
      icon: item.icon as ReactElement,
      group: item.separator,
      hint: item.hint,
      detail: item.detail,
      danger: item.danger,
      off: item.disabled ? (item.title ?? item.reason ?? '') : undefined,
    };
    if (more) return { ...row, items: menuData(more) };
    return { ...row, href: item.href, movesFocus: item.takesFocus, inRow: key === inRow && !item.disabled };
  });
}

/** What the action with this key does, also one of a submenu. */
export function pressOf(items: ActionItem[], key: string): (() => void) | undefined {
  for (const item of items) {
    const press = item.key === key ? item.onSelect : item.items && pressOf(item.items, key);
    if (press) return press;
  }
  return undefined;
}

/** The items of a Nodaic menu for `items`. */
export function ActionItems({ items }: Readonly<{ items: ActionItem[] }>) {
  return drawn(items).map(
    ({
      key,
      label,
      icon,
      items: more,
      onSelect,
      takesFocus,
      danger,
      warning,
      separator,
      disabled,
      reason,
      ...look
    }) => (
      <Fragment key={key}>
        {separator && <MenuSeparator />}
        {more ? (
          <MenuSubmenu label={label} icon={icon}>
            {() => <ActionItems items={more} />}
          </MenuSubmenu>
        ) : (
          <MenuItem
            icon={icon}
            title={look.title}
            hint={look.hint}
            detail={look.detail}
            end={look.end}
            tone={danger ? 'danger' : warning ? 'attention' : 'neutral'}
            movesFocus={takesFocus}
            disabled={!!disabled}
            reason={reason}
            {...(look.href
              ? { href: look.href, ...(look.download ? { download: look.download } : { target: '_blank' as const }) }
              : { onClick: () => onSelect?.() })}
          >
            {label}
          </MenuItem>
        )}
      </Fragment>
    ),
  );
}
