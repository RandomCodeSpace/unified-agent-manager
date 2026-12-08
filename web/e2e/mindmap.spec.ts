// The Mind map's Map tab: the Focus view on a real page. The graph is answered from a fixture, so no run is
// started and nothing is read from a mind map database; every other request reaches the service.
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './harness';

const concept = (id: string, label: string, theme: string, kind: string, weight: number, first_seen: string) => ({
  id,
  label,
  theme,
  kind,
  scope: 'global',
  weight,
  first_seen,
  last_seen: '2026-10-20',
  evidence_count: 3,
  evolution: null,
  evidence: null,
});

const FOCUS = 'Ship in small steps';
const BASE = 'Name the non-goals first';
const LATER = 'Review every change before it merges, even the ones that look too small to matter';
const RIVAL = 'Batch risky changes together';

const GRAPH = {
  themes: [
    { id: 'work', label: 'How I work' },
    { id: 'questions', label: 'Open questions' },
  ],
  concepts: [
    concept('later', LATER, 'work', 'heuristic', 2, '2026-09-20'),
    concept('focus', FOCUS, 'work', 'principle', 5, '2026-09-10'),
    concept('base', BASE, 'work', 'preference', 3, '2026-09-01'),
    concept('rival', RIVAL, 'work', 'decision', 2, '2026-09-05'),
    concept('alone', 'Is a nightly build worth its cost?', 'questions', 'question', 1, '2026-10-01'),
  ],
  // Stored without a direction: the view derives it from the dates.
  links: [
    { a: 'focus', b: 'base', kind: 'related' },
    { a: 'later', b: 'focus', kind: 'related' },
    { a: 'focus', b: 'rival', kind: 'tension' },
  ],
  range: { start: '2026-09-01', end: '2026-10-20' },
};

const map = (page: Page) => page.getByRole('region', { name: 'Map' });
const group = (page: Page, name: string) => map(page).getByRole('group', { name, exact: true });
const box = async (target: Locator) => (await target.boundingBox())!;
const style = (target: Locator, property: string) =>
  target.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property);

test('the Map puts the heaviest concept in focus between what it builds on and leads to, with its tension dashed below; a neighbour moves the focus and the trail leads back', async ({
  page,
}) => {
  await page.route('**/api/mindmap/graph', (route) => route.fulfill({ json: GRAPH }));
  await page.goto('/#mindmap');
  await expect(page.getByRole('heading', { level: 1, name: 'Mind map' })).toBeVisible();

  const centre = group(page, 'In focus').getByRole('button');
  await expect(centre).toContainText(FOCUS);
  const on = group(page, 'Builds on').getByRole('button');
  const to = group(page, 'Leads to').getByRole('button');
  const tension = group(page, 'In tension with').getByRole('button');
  await expect(on).toContainText(BASE);
  await expect(to).toContainText(LATER);
  await expect(tension).toContainText(RIVAL);
  await expect(page.getByRole('complementary', { name: 'Details' })).toBeHidden();

  // Wide: earlier concept on the left, later one on the right, the tension below. With the sidebar open (it opens
  // by itself once the pack has Threads) a 1280px window leaves the map too narrow for columns, so it is closed.
  const hide = page.getByRole('button', { name: 'Hide sidebar' });
  if (await hide.isVisible()) await hide.click();
  await expect(hide).toBeHidden();
  let [c, l, r, t] = [await box(centre), await box(on), await box(to), await box(tension)];
  expect(l.x + l.width).toBeLessThan(c.x);
  expect(r.x).toBeGreaterThan(c.x + c.width);
  expect(t.y).toBeGreaterThan(c.y + c.height);
  // The connectors meet: out of the earlier card to the rail, and from the rail into the focus.
  const [out, into] = [
    await box(group(page, 'Builds on').locator('.mm-out')),
    await box(group(page, 'In focus').locator('.mm-in')),
  ];
  expect(Math.abs(out.x - (l.x + l.width))).toBeLessThan(2);
  expect(Math.abs(out.x + out.width - into.x)).toBeLessThan(2);
  expect(Math.abs(into.x + into.width - c.x)).toBeLessThan(2);
  // A tension differs by its dashes, not only by its tone.
  expect(await style(tension, 'border-top-style')).toBe('dashed');
  expect(await style(group(page, 'In tension with').locator('.mm-ten'), 'border-left-style')).toBe('dashed');
  expect(await style(to, 'border-top-style')).toBe('solid');
  // A long label wraps inside its card.
  const label = await box(to.getByText(LATER));
  expect(label.height).toBeGreaterThan(30);
  expect(label.x + label.width).toBeLessThanOrEqual(r.x + r.width);

  await to.click();
  await expect(centre).toContainText(LATER);
  await expect(on).toContainText(FOCUS);
  const details = page.getByRole('complementary', { name: 'Details' });
  await expect(details.getByRole('heading', { name: LATER })).toBeVisible();
  const trail = map(page).getByRole('navigation', { name: 'Trail' });
  await trail.getByRole('button', { name: FOCUS }).click();
  await expect(centre).toContainText(FOCUS);
  await expect(trail.getByRole('button', { name: LATER })).toBeVisible();

  // The index moves the focus too.
  await map(page)
    .getByRole('region', { name: 'All concepts' })
    .getByRole('button', { name: /^Is a nightly build worth its cost\?/ })
    .click();
  await expect(centre).toContainText('Is a nightly build worth its cost?');
  await expect(map(page).getByText('Nothing yet.')).toHaveCount(2);
  await trail.getByRole('button', { name: FOCUS }).click();
  await details.getByRole('button', { name: 'Close details' }).click();
  await expect(centre).toContainText(FOCUS);

  // Phone width: the groups stack in the same order and nothing runs off the side.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await box(on)).y + (await box(on)).height).toBeLessThanOrEqual((await box(centre)).y);
  [c, l, r, t] = [await box(centre), await box(on), await box(to), await box(tension)];
  expect(r.y).toBeGreaterThanOrEqual(c.y + c.height);
  expect(t.y).toBeGreaterThanOrEqual(r.y + r.height);
  for (const b of [c, l, r, t]) expect(b.x + b.width).toBeLessThanOrEqual(390);
  expect(await map(page).evaluate((el) => el.querySelector('.mm-focus')!.scrollWidth <= el.clientWidth)).toBe(true);
});

test('with nothing mapped yet the Map says so', async ({ page }) => {
  await page.goto('/#mindmap');
  await expect(map(page).getByRole('heading', { name: 'No concepts on the map yet' })).toBeVisible();
});
