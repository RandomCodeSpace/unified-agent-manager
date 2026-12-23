import type { KeyboardEvent } from 'react';

export const NAV = '[data-nav]:not([disabled])';

/** The list's rows on screen: a closed shelf's rows are inert. */
export const navRows = (root: Element) =>
  Array.from(root.querySelectorAll<HTMLElement>(NAV)).filter(
    (el) => el.offsetParent !== null && !el.closest('[inert]'),
  );

/**
 * The list is one tab stop (roving `tabIndex`). Arrow keys move between the Task and shelf rows on screen (a
 * closed shelf's rows are inert), Home/End jump; Right reaches a row's Settle and Left comes back.
 */
export function onListKeyDown(e: KeyboardEvent<HTMLElement>) {
  const target = e.target as HTMLElement;
  if (target.tagName === 'INPUT') return;
  const rows = navRows(e.currentTarget);
  // From a row's hover action (Settle), move relative to that row.
  const current =
    target.closest('[data-task-row]')?.querySelector<HTMLElement>('[data-nav]') ??
    target.closest<HTMLElement>('[data-nav]') ??
    target.closest('[data-branch]')?.querySelector<HTMLElement>('[data-nav]');
  // Not from a row: "3 can settle" and the list it opens, whose keys come here too, are no part of the list's arrows.
  if (!current || !e.currentTarget.contains(target)) return;
  const i = rows.indexOf(current);
  const focus = (n: number) => {
    rows[Math.max(0, Math.min(rows.length - 1, n))]?.focus();
    e.preventDefault();
  };
  // A disclosure is a sibling of its row. Keep the row's existing horizontal actions.
  const branch = current?.closest('[data-branch]');
  const parentRow = branch?.querySelector<HTMLElement>(NAV);
  const fold = branch?.querySelector<HTMLButtonElement>('[data-fold]');
  if (fold && (target === current || target === fold)) {
    if (e.key === 'ArrowLeft' && current !== parentRow) {
      parentRow?.focus();
      return e.preventDefault();
    }
    if (
      current === parentRow &&
      (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
      fold.getAttribute('aria-expanded') === String(e.key === 'ArrowLeft')
    ) {
      fold.click();
      current?.focus();
      return e.preventDefault();
    }
  }
  // Right and Left step through the row's own actions: Settle, then the +N of the models it used.
  const rowActions = [
    ...(target.closest('[data-task-row]')?.querySelectorAll<HTMLElement>('[data-settle], [data-more]') ?? []),
  ];
  switch (e.key) {
    case 'ArrowDown':
      return focus(i + 1);
    case 'ArrowUp':
      return focus(i - 1);
    case 'Home':
      return focus(0);
    case 'End':
      return focus(rows.length - 1);
    case 'ArrowRight': {
      const next = rowActions[rowActions.indexOf(target) + 1];
      if (!next) return;
      next.focus();
      return e.preventDefault();
    }
    case 'ArrowLeft': {
      const at = rowActions.indexOf(target);
      if (at > 0) {
        rowActions[at - 1].focus();
        e.preventDefault();
      } else if (at === 0) focus(i);
    }
  }
}
