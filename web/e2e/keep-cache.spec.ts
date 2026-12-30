// "Keep the cache while subagents work": while the main agent waits for its subagents, UAM sends a very small message
// shortly before the prompt cache expires. The details have one line for it, and the thread goes on waiting.
import type { Browser, Page } from '@playwright/test';
import { agentRow, delegate, pickMode, script, subagentAsked } from './activity-helpers';
import {
  switchTarget,
  binary,
  conversation,
  expect,
  newThread,
  openHome,
  send,
  test,
  threadState,
  toggleDetails,
  turnDetails,
  type Model,
} from './harness';
import { openSettings, threadId } from './settings-helpers';
import { ownService, type OwnService } from './shell-helpers';

// The mock is a custom model, which reports no cache expiry. The case's own service gives every call's cache this
// lifetime (UAM_E2E_CACHE_TTL), and the subagent works longer than that.
const TTL = 20;
const WORK = 35;
const SETTING = 'Keep the cache while subagents work';
const KEPT = 'answer to keep the cache';

type Detail = {
  subagents: { started_at: string; ended_at?: string }[];
  items: { id: string; kind: string; time: string; text?: string; kept_cache?: boolean }[];
  turn_timings: { user_item_id?: string; started_at: string; ended_at?: string }[];
};

/** The main agent starts a subagent that works for `WORK` seconds, and ends its turn. */
function scriptWork(model: Model) {
  delegate(
    model,
    { userMessage: 'delegate the count' },
    [
      [
        {
          id: 'call_task',
          name: 'task',
          arguments: {
            name: 'counter',
            description: 'Run counter',
            prompt: 'Count slowly',
            agent_type: 'general-purpose',
          },
        },
      ],
      'Counter is at work.',
    ],
    'counter',
    'Counter said 3.',
  );
  script(
    model,
    subagentAsked('Count slowly'),
    [
      [
        {
          id: 'call_count',
          name: 'bash',
          // Without its own wait, the call comes back while the command still runs, and the subagent ends too soon.
          arguments: { command: `sleep ${WORK}; echo 3`, description: 'Count', initial_wait: WORK + 25 },
        },
      ],
      'There are 3 files.',
    ],
    {},
    'subagent',
  );
  // The only request that is left is UAM's own message, whatever its words.
  model.on({ predicate: () => true }, { content: 'ok' }, {}, KEPT);
}

const keptBy = (model: Model) => model.served().filter((s) => s.fixture === KEPT).length;

async function startWork(browser: Browser, mockURL: string, workdir: string): Promise<OwnService> {
  const own = await ownService(browser, mockURL, workdir, binary(), { UAM_E2E_CACHE_TTL: `${TTL}s` });
  try {
    const { page } = own;
    await openHome(page);
    await openSettings(page, 'Conversation');
    const toggle = page.getByRole('switch', { name: SETTING });
    await expect(toggle).not.toBeChecked();
    await switchTarget(toggle).click();
    await expect(toggle).toBeChecked();
    await page.keyboard.press('Escape');
    await newThread(page, own.project);
    await pickMode(page, 'Allow all');
    await send(page, 'delegate the count');
    await expect(conversation(page).getByText('Counter is at work.')).toBeVisible();
    await expect(agentRow(page, 'Run counter', 'running')).toBeVisible();
    await expect(conversation(page).locator('[data-live-line]')).toHaveText(/In the background: 1 subagent\s*\d+s$/);
  } catch (err) {
    await own.stop();
    throw err;
  }
  return own;
}

/** The thread on screen, as the service has it, with the notes of a kept cache in it. */
async function thread({ page, context, url }: OwnService) {
  const res = await context.request.get(`${url}/api/sessions/${threadId(page)}`);
  const detail = (await res.json()) as Detail;
  return { ...detail, notes: detail.items.filter((i) => i.kept_cache) };
}

/** The subagent worked longer than the cache of the main agent's last request lived. */
function outlived({ subagents: [counter], turn_timings: [first] }: Detail) {
  expect(Date.parse(counter.ended_at!) - Date.parse(first.ended_at!)).toBeGreaterThan(TTL * 1000);
}

/** Keeps all that the page shows from now on: the head's state, what Stop would stop, the live line without its clock, and the words. */
const watchPage = (page: Page) =>
  page.evaluate(() => {
    const seen = { states: [] as string[], lines: [] as string[], texts: [] as string[] };
    Object.assign(window, { seenOfCache: seen });
    const add = (list: string[], text: string | null | undefined) => {
      if (text && !list.includes(text)) list.push(text);
    };
    const look = () => {
      add(seen.states, document.querySelector('[role="group"][aria-label^="State: "]')?.getAttribute('aria-label'));
      add(seen.lines, document.querySelector('[data-live-line]')?.textContent?.replace(/\s*(?:\d+m )?\d+s$/, ''));
      for (const p of document.querySelectorAll('[role="log"] p')) add(seen.texts, p.textContent);
      for (const b of document.querySelectorAll('form button[aria-label^="Stop "]'))
        add(seen.states, b.getAttribute('aria-label'));
    };
    look();
    new MutationObserver(look).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-label'],
    });
  });
const seenOnPage = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { seenOfCache: { states: string[]; lines: string[]; texts: string[] } }).seenOfCache,
  );

test('while a subagent works longer than the prompt cache lives, UAM keeps it with one line in the details, and the answer comes as ever', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  test.setTimeout(180_000);
  scriptWork(model);
  const own = await startWork(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    const conv = conversation(page);
    await watchPage(page);
    await expect.poll(async () => (await thread(own)).notes.length, { timeout: TTL * 1000 }).toBeGreaterThan(0);
    expect(keptBy(model)).toBeGreaterThan(0);
    // The message went before the cache expired: counted from the end of the turn, which is after its last model call.
    const waits = await thread(own);
    expect(Date.parse(waits.notes[0].time) - Date.parse(waits.turn_timings[0].ended_at!)).toBeLessThan(TTL * 1000);
    // It is no turn of the thread, and neither UAM's message nor the answer is one of its items.
    expect(waits.turn_timings).toHaveLength(1);
    expect(waits.items.filter((i) => i.kind === 'user' || i.kind === 'assistant').map((i) => i.text)).toEqual([
      'delegate the count',
      'Counter is at work.',
    ]);

    // All that time the thread waited for its subagent: it never read finished, nor as one with a turn that runs.
    await expect(threadState(page, 'Working')).toBeVisible();
    const seen = await seenOnPage(page);
    expect(seen.states.toSorted()).toEqual(['State: Working', 'Stop thread']);
    expect(seen.lines).toEqual(['In the background: 1 subagent']);
    expect(seen.texts).toEqual(['delegate the count', 'Counter is at work.']);
    const line = conv.locator('[data-clock]').filter({ hasText: /kept the cache active/ });
    await expect(line).toHaveCount(0);
    await toggleDetails(turnDetails(page));
    await expect(line).toHaveCount(1);
    await expect(line).toBeVisible();
    await expect(line.locator('time')).toHaveAttribute('datetime', waits.notes[0].time);

    // The subagent ends, and the agent goes on as it does without the setting: one turn, with one end line.
    await expect(conv.getByText('Counter said 3.')).toBeVisible({ timeout: WORK * 1000 });
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(line).toHaveCount(1);
    await expect(conv.getByText('ok', { exact: true })).toHaveCount(0);
    await expect(conv.locator('[data-turn-end]')).toHaveCount(1);
    // The line says how often, which is how often the model was asked.
    const ended = await thread(own);
    outlived(ended);
    const times = ended.notes.length;
    expect(times).toBe(keptBy(model));
    await expect(line.getByText(/kept the cache active/)).toContainText(
      times > 1 ? `kept the cache active, ${times} times` : /kept the cache active$/,
    );

    // The search finds the answer, which Copilot has in the turn that UAM's message began.
    await expect
      .poll(async () =>
        (await own.context.request.get(`${own.url}/api/search?q=${encodeURIComponent('Counter said')}`)).json(),
      )
      .toMatchObject({ hits: [{ turn: { message: 'delegate the count' } }] });

    // It is the same after a reload.
    const text = await line.textContent();
    await page.reload();
    await expect(conv.getByText('Counter said 3.')).toBeVisible();
    await expect(line).toHaveCount(0);
    await toggleDetails(turnDetails(page));
    await expect(line).toHaveText(text!);
    await expect(conv.getByText('ok', { exact: true })).toHaveCount(0);
  } finally {
    await own.stop();
  }
});
