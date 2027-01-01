// Helpers of the control-access cases: how large a control reacts, and what forced colours leave of its edge.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { Locator, Page } from '@playwright/test';

/**
 * The px a control reacts on along each axis through a point of it, what ends that area on each side, and the control
 * whose invisible hit area takes the taps on a part of this one that shows ('' for none).
 */
export type Reaction = { name: string; width: number; height: number; next: string; taken: string };

const CONTROLS =
  'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="combobox"], [role="menuitem"], [role="menuitemradio"], [role="option"]';

/**
 * Every visible control under `root` with its reaction area, the invisible hit area and the label around it included.
 * A control scrolls into view first, as a finger would bring it there.
 */
export const reactions = (root: Locator): Promise<Reaction[]> =>
  root.evaluate((el, selector) => {
    const words = (c: Element | null) =>
      c
        ? `${c.getAttribute('role') ?? c.tagName.toLowerCase()} "${(c.getAttribute('aria-label') ?? c.textContent ?? '').trim().slice(0, 60)}"`
        : 'the edge';
    const found: Reaction[] = [];
    for (const c of el.querySelectorAll<HTMLElement>(selector)) {
      if (!c.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      // The skip link and the close button of a sheet of choices are clipped to one pixel until they receive the focus of
      // the keyboard, and so is what only a screen reader has.
      if (
        c.closest(
          '[inert], [aria-hidden="true"], .sr-only, .nd-hidden, .nd-skip-link:not(:focus), .nd-cm-close:not(:focus)',
        ) ||
        c.matches(':disabled, [data-disabled], [aria-disabled="true"]')
      )
        continue;
      // The buttons of a message wait for a long press. Until then nothing of them shows, and only the Tab key reaches them.
      const bar = c.closest('.nd-late');
      if (bar && getComputedStyle(bar).visibility === 'hidden') continue;
      if (c.matches('.nd-talk-more:not([data-shown])')) continue;
      c.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const r = c.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const own = (x: number, y: number) => {
        const t = document.elementFromPoint(x, y);
        return !!t && (c.contains(t) || [...((c as HTMLInputElement).labels ?? [])].some((label) => label.contains(t)));
      };
      // Another button may lie on a part of the control: it is measured from the first of these points that is its own.
      const at = [0.5, 0.25, 0.1, 0.75, 0.9]
        .map((f) => ({ x: r.left + r.width * f, y: r.top + r.height / 2 }))
        .find((p) => own(p.x, p.y));
      const ends: string[] = [];
      const reach = (dx: number, dy: number) => {
        let n = 0;
        while (at && n < 60 && own(at.x + dx * (n + 1), at.y + dy * (n + 1))) n++;
        if (at && n < 60) ends.push(words(document.elementFromPoint(at.x + dx * (n + 1), at.y + dy * (n + 1))));
        return n;
      };
      const inset = 2;
      const thief = [
        [r.left + inset, r.top + r.height / 2],
        [r.right - inset, r.top + r.height / 2],
        [r.left + r.width / 2, r.top + inset],
        [r.left + r.width / 2, r.bottom - inset],
      ]
        .map(([x, y]) => {
          const other = document.elementFromPoint(x, y)?.closest(selector);
          if (!other || other.contains(c) || c.contains(other)) return null;
          const o = other.getBoundingClientRect();
          // One drawn on this control (the files on a turn's line) is a part of it that has its own action.
          const on = (px: number, py: number, box: DOMRect) =>
            px >= box.left && px <= box.right && py >= box.top && py <= box.bottom;
          return on(x, y, o) || on(o.left + o.width / 2, o.top + o.height / 2, r) ? null : other;
        })
        .find(Boolean);
      found.push({
        taken: thief ? words(thief) : '',
        name: words(c),
        width: at ? reach(-1, 0) + reach(1, 0) + 1 : 0,
        height: at ? reach(0, -1) + reach(0, 1) + 1 : 0,
        next: ends.join(' | '),
      });
    }
    return found;
  }, CONTROLS);

/**
 * What draws an edge around each control under `root` whose look is a fill or a shadow, once forced colours have
 * taken both away: '' for none, or one in the colour of the page. Call it with forced colours off; it turns them on
 * and off again.
 */
export async function forcedEdges(page: Page, root: Locator): Promise<{ name: string; edge: string }[]> {
  const filled = await root.evaluateHandle((el, selector) => {
    const drawn = (c: Element) => {
      const s = getComputedStyle(c);
      return s.boxShadow !== 'none' || !/^rgba\(.*, 0\)$/.test(s.backgroundColor);
    };
    return [...el.querySelectorAll<HTMLElement>(`${selector}, [role="radiogroup"], [data-badge]`)].filter(
      (c) =>
        c.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
        !c.closest('.sr-only, .nd-skip-link:not(:focus)') &&
        drawn(c),
    );
  }, CONTROLS);
  await page.emulateMedia({ forcedColors: 'active' });
  const edges = await filled.evaluate((controls) => {
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.color = 'Canvas';
    const canvas = getComputedStyle(probe).color;
    probe.remove();
    return controls.map((c) => {
      const s = getComputedStyle(c);
      const line = (style: string, width: string, color: string) =>
        style !== 'none' && parseFloat(width) >= 1 && color !== canvas ? `${width} ${style} ${color}` : '';
      return {
        name: `${c.getAttribute('role') ?? c.tagName.toLowerCase()} "${(c.getAttribute('aria-label') ?? c.textContent ?? '').trim().slice(0, 60)}"`,
        edge:
          line(s.outlineStyle, s.outlineWidth, s.outlineColor) ||
          line(s.borderTopStyle, s.borderTopWidth, s.borderTopColor),
      };
    });
  });
  await page.emulateMedia({ forcedColors: 'none' });
  await filled.dispose();
  return edges;
}

const AXE = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

/**
 * What axe-core finds at serious or critical level, each as "rule: element", with two rules it leaves out: a control's
 * name has the words it shows, and the page's content is in a landmark or a dialog. An open menu or list is no page
 * content: it takes the focus, and a landmark around it would only be read before each one. Base UI's own focus guards
 * are hidden and focusable on purpose.
 */
export async function axeFaults(page: Page): Promise<string[]> {
  await page.evaluate(AXE);
  return page.evaluate(async () => {
    type Found = { id: string; impact: string; nodes: { element: Element; html: string; failureSummary?: string }[] };
    const { axe } = window as unknown as { axe: { run: (...args: unknown[]) => Promise<{ violations: Found[] }> } };
    const { violations } = await axe.run(
      { exclude: ['[data-base-ui-focus-guard]'] },
      {
        resultTypes: ['violations'],
        rules: { 'label-content-name-mismatch': { enabled: true } },
        elementRef: true,
      },
    );
    return violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical' || v.id === 'region')
      .flatMap((v) =>
        v.nodes
          .filter((n) => {
            // A popup's placing box holds the menu or list alone, and axe-core names that box.
            const popup = '[role="menu"], [role="listbox"]';
            const holds = n.element.childNodes.length === 1 && n.element.firstElementChild?.matches(popup);
            return v.id !== 'region' || !(holds || n.element.closest(popup));
          })
          .map((n) => `${v.id}: ${n.html.slice(0, 200)} (${n.failureSummary ?? ''})`),
      );
  });
}
