// Helpers for the transcript specs (transcript-*.spec.ts).
import { expect, type Locator, type Page } from '@playwright/test';
import { conversation } from './harness';

/** `stream line 001`: one line of a long scripted reply. */
export const line = (n: number) => `stream line ${String(n).padStart(3, '0')}`;

/** A reply of `count` lines, each its own paragraph. */
export const lines = (count: number) => Array.from({ length: count }, (_, i) => line(i + 1)).join('\n\n');

/** Streams one line per chunk, `latency` ms apart. */
export const perLine = (latency: number) => ({ latency, chunkSize: line(1).length + 2 });

/** How far the conversation is from its bottom, in pixels (pinned below 32, useTaskHistory.ts BOTTOM_SLACK). */
export const gap = (page: Page) =>
  conversation(page).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);

export const expectPinned = async (page: Page) => expect.poll(() => gap(page)).toBeLessThan(32);

/** The conversation's scrollTop once two reads one frame apart agree (a wheel scroll can still be moving). */
export async function settledScrollTop(page: Page): Promise<number> {
  return conversation(page).evaluate(async (el) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
    let last = -1;
    for (;;) {
      await frame();
      await frame();
      if (el.scrollTop === last) return last;
      last = el.scrollTop;
    }
  });
}

/** The topmost paragraph at least partly inside the conversation's box (messages carry no ids, so it is known by its text), and its offset from the box's top. */
export async function topItem(page: Page): Promise<{ text: string; offset: number }> {
  return conversation(page).evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    for (const p of el.querySelectorAll<HTMLElement>('p')) {
      const r = p.getBoundingClientRect();
      if (r.bottom > top + 1 && r.height > 0 && p.textContent) return { text: p.textContent, offset: r.top - top };
    }
    throw new Error('no paragraph in view');
  });
}

/** The offset from the conversation's top of the one paragraph reading `text`, or null once it left the DOM. */
export const offsetOf = (page: Page, text: string) =>
  conversation(page).evaluate((el, text) => {
    const found = [...el.querySelectorAll('p')].filter((p) => p.textContent === text);
    if (found.length > 1) throw new Error(`${found.length} paragraphs read ${text}`);
    return found.length ? found[0].getBoundingClientRect().top - el.getBoundingClientRect().top : null;
  }, text);

/**
 * Each match of `pattern` in the conversation, read from its start to its end: only the parts near the view are in the
 * page. A match that comes twice is in the answer twice.
 */
export const readThrough = (page: Page, pattern: RegExp) =>
  conversation(page).evaluate(async (el, source) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
    const found: string[] = [];
    /** The parts for this place are drawn: on a busy computer, some frames after the scroll. */
    const isDrawn = () => {
      const view = el.getBoundingClientRect();
      return Array.from(el.querySelectorAll('.nd-talk-list > *'), (part) => part.getBoundingClientRect()).some(
        (part) => part.top < view.bottom && part.bottom > view.top,
      );
    };
    el.scrollTop = 0;
    for (;;) {
      await frame();
      await frame();
      for (let i = 0; i < 100 && !isDrawn(); i++) await frame();
      const here = Array.from((el.textContent ?? '').matchAll(new RegExp(source, 'g')), ([match]) => match);
      // The page can hold less under the view than one step before. What both have must be the same, in the same order.
      const known = here.findLastIndex((match) => found.includes(match)) + 1;
      if (found.length && !known) throw new Error(`nothing joins ${found.at(-1)} and ${here[0]}`);
      const end = found.lastIndexOf(here[known - 1]) + 1;
      const both = Math.min(known, end);
      const older = here.slice(0, known - both);
      if (
        found.slice(end - both, end).join() !== here.slice(known - both, known).join() ||
        older.some((match) => found.includes(match))
      )
        throw new Error(`not in one order at ${here[known - 1]}`);
      found.push(...here.slice(known));
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 1) return found;
      el.scrollTop += el.clientHeight / 2;
    }
  }, pattern.source);

/** Scrolls until `target` is in the page and in view: only the parts near the view are in the page. */
export async function bring(page: Page, target: Locator) {
  const view = conversation(page);
  if (!(await target.count())) await view.evaluate((el) => (el.scrollTop = 0));
  for (let i = 0; i < 100; i++) {
    await settledScrollTop(page);
    if (await target.count()) break;
    await view.evaluate((el) => (el.scrollTop += el.clientHeight / 2));
  }
  // The list can draw it again while it comes into view.
  await expect(() => target.first().scrollIntoViewIfNeeded({ timeout: 2_000 })).toPass();
}

/** The number of the newest `stream line` in the page. */
export const newestLine = (page: Page) =>
  conversation(page).evaluate((el) =>
    Number(Array.from((el.textContent ?? '').matchAll(/stream line (\d{3})/g), ([, n]) => n).at(-1) ?? 0),
  );

/** The end of the conversation whose messages are not all loaded. */
export const openEnd = (conv: Locator) => conv.locator('.nd-talk-side');
/** It says that its page is on the way. */
export const loadingPage = (conv: Locator) => openEnd(conv).getByRole('img', { name: 'Loading' });

/** Waits two animation frames: layout effects and the frame after them have run. */
export const frames = (page: Page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));

/** The open Thread's id, from the URL. */
export const threadId = (page: Page) => /#task=([0-9a-f-]{36})$/.exec(page.url())![1];

/** Collects uncaught page errors; assert the list is empty at the end. */
export function pageErrors(page: Page): Error[] {
  const errors: Error[] = [];
  page.on('pageerror', (e) => errors.push(e));
  return errors;
}

type Api = (method: string, route: string, body?: unknown) => Promise<unknown>;

/** Puts the open Thread in Yolo mode, which also allows any request already waiting. */
export const yolo = (page: Page, api: Api) => api('PATCH', `/api/sessions/${threadId(page)}`, { mode: 'yolo' });
