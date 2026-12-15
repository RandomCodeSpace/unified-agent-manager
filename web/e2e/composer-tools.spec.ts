// The composer's Tools panel: its tabs, the context bar, the Thread's budget, its custom agent and loaded skills, and output styles.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { after, delegate, script, subagentAsked } from './activity-helpers';
import { systemText } from './composer-helpers';
import {
  conversation,
  expect,
  newThread,
  openHome,
  searchableTools,
  send,
  startThread,
  test,
  threadState,
  toolResult,
} from './harness';
import { mockMcpServer, openSettings, readSettings } from './settings-helpers';
import { ownService } from './shell-helpers';

const toolsButton = (page: Page) => page.getByRole('button', { name: /^Tools/ });
const panel = (page: Page) => page.getByRole('dialog', { name: 'Tools' });

/** Opens Tools on the tab named `tab`. */
async function openTools(page: Page, tab: string) {
  await toolsButton(page).click();
  await panel(page).getByRole('tab', { name: tab, exact: true }).click();
  await expect(panel(page).getByRole('tabpanel', { name: tab })).toBeVisible();
}

async function closeTools(page: Page) {
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
}

const writeAgent = (dir: string) => {
  fs.mkdirSync(path.join(dir, '.github/agents'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.github/agents/reviewer.agent.md'),
    '---\nname: reviewer\ndescription: Reviews the fixture.\n---\nYou review the fixture and nothing else.\n',
  );
};

test('Tools opens one panel of tabs that the arrow keys switch and Esc closes; the context bar, its share and the Context tab follow the usage', async ({
  page,
  project,
  model,
  workdir,
}) => {
  writeAgent(workdir);
  model.reply('small start', 'Ready.');
  model.reply('grow the context', 'Grown.');
  await startThread(page, project, 'small start');
  await expect(threadState(page, 'Finished')).toBeVisible();

  // The bar is the button's drawing of the share its name states, with the share in words beside it; the mark stands at the
  // compaction threshold (80%). No ring: the Working mark is the only one.
  const button = toolsButton(page);
  const share = async () => {
    const name = (await button.getAttribute('aria-label')) ?? '';
    const m = /^Tools\. Context ([\d.]+K?) of 128K tokens · (\d+)%$/.exec(name);
    expect(m, name).not.toBeNull();
    return { used: m![1], percent: Number(m![2]) };
  };
  const mark = button.locator('[data-compact-mark]');
  const barFill = async () =>
    Number(
      /width: ([\d.]+)%/.exec(
        (await mark.locator('xpath=preceding-sibling::span[1]').getAttribute('style')) ?? '',
      )?.[1],
    );
  await expect(button).toHaveAccessibleName(/^Tools\. Context .* of 128K tokens · \d+%$/);
  const before = await share();
  expect(before.percent).toBeGreaterThan(0);
  expect(Math.abs((await barFill()) - before.percent)).toBeLessThanOrEqual(1);
  await expect(button).toContainText(`${before.percent}%`);
  await expect(mark).toHaveAttribute('style', /left: 80%/);
  await expect(button.locator('circle')).toHaveCount(0);

  await button.click();
  const tools = panel(page);
  const tabs = tools.getByRole('tablist', { name: 'Tool' }).getByRole('tab');
  await expect(tabs).toHaveText(['Context', 'Usage', 'Agent', 'Style', 'Folders']);
  await expect(tools.getByRole('tab', { name: 'Context' })).toHaveAttribute('aria-selected', 'true');
  await expect(tools.getByRole('tab', { name: 'Context' })).toBeFocused();
  const context = tools.getByRole('tabpanel', { name: 'Context' });
  // The tab counts the conversation afresh, so its total can differ a little from the bar's last report.
  const total = async () => Number(/([\d.]+)K of 128K tokens/.exec(await context.innerText())?.[1]);
  await expect(context).toContainText(/[\d.]+K of 128K tokens/);
  const totalBefore = await total();
  expect(Math.abs((totalBefore / 128) * 100 - before.percent)).toBeLessThan(2);
  await expect(context).toContainText('Counted for Mock');
  await expect(context).toContainText('Compacts at 102.4K tokens');
  await expect(context).toContainText(/Latest prompt: [\d,]+ tokens/);
  /** The token count beside `term` in the Context tab's list. */
  const count = async (term: string) =>
    Number(
      (
        await context.getByRole('term').filter({ hasText: term }).locator('xpath=following-sibling::dd[1]').innerText()
      ).replace(/[^\d]/g, ''),
    );
  expect(await count('System and instructions')).toBeGreaterThan(0);
  expect(await count('Tool definitions')).toBeGreaterThan(0);
  const messages = await count('Messages');
  expect(messages).toBeGreaterThan(0);

  for (const name of ['Usage', 'Agent', 'Style', 'Folders', 'Context']) {
    await page.keyboard.press('ArrowRight');
    await expect(tools.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(tools.getByRole('tabpanel', { name })).toBeVisible();
    await expect(tools.getByRole('tabpanel')).toHaveCount(1);
  }
  await page.keyboard.press('ArrowLeft');
  await expect(tools.getByRole('tab', { name: 'Folders', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(tools.getByRole('textbox', { name: 'Additional folder' })).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(tools.getByRole('tab', { name: 'Style', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(tools).toBeHidden();
  await expect(button).toBeFocused();

  // A long message fills the context: the bar, the button's name and the tab's counts all move with it.
  await send(page, `grow the context ${'lorem ipsum dolor sit amet '.repeat(1500)}`);
  await expect(conversation(page).getByText('Grown.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect.poll(async () => (await share()).percent).toBeGreaterThan(before.percent + 3);
  const after = await share();
  expect(Math.abs((await barFill()) - after.percent)).toBeLessThanOrEqual(1);
  await expect(button).toContainText(`${after.percent}%`);
  await button.click();
  // It opens on the tab last shown.
  await expect(tools.getByRole('tab', { name: 'Style', exact: true })).toHaveAttribute('aria-selected', 'true');
  await tools.getByRole('tab', { name: 'Context', exact: true }).click();
  await expect.poll(total).toBeGreaterThan(totalBefore + 3);
  await expect.poll(() => count('Messages')).toBeGreaterThan(messages + 3000);
  await closeTools(page);
});

test('MCP tools are loaded on demand, not sent with every call; a server set to Always loaded is; the Context tab lists both and the instruction files', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  const instructions = `# Fixture rules\n\n${'Keep the fixture tidy. '.repeat(40)}\n`;
  fs.writeFileSync(path.join(workdir, 'AGENTS.md'), instructions);
  const mcp = await mockMcpServer([
    { name: 'pack_echo', description: 'Echoes the pack.' },
    { name: 'pack_manual', description: 'Explains the pack at length. '.repeat(60) },
  ]);
  const pinned = await mockMcpServer([
    { name: 'pin_short', description: 'Pins the pack.' },
    { name: 'pin_long', description: 'Pins the pack at length. '.repeat(60) },
  ]);
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const copilotHome = path.join(own.root, 'home', '.copilot');
    fs.mkdirSync(copilotHome, { recursive: true });
    fs.writeFileSync(
      path.join(copilotHome, 'mcp-config.json'),
      JSON.stringify({
        mcpServers: {
          packtools: { type: 'http', url: mcp.url, tools: ['*'] },
          pintools: { type: 'http', url: pinned.url, tools: ['*'], deferTools: 'never' },
        },
      }),
    );
    model.reply('prefix please', 'Ready.');
    // The model searches for a tool it was only told the name of; the request that carries the result is the next one.
    model.toolRound(
      'find the echo tool',
      [{ id: 'call_search', name: 'tool_search_tool', arguments: { query: 'pack_echo' } }],
      'Found.',
    );
    const { page } = own;
    await openHome(page);
    await newThread(page, own.project);
    await send(page, 'prefix please');
    await expect(conversation(page).getByText('Ready.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();

    await openTools(page, 'Context');
    const context = panel(page).getByRole('tabpanel', { name: 'Context' });
    const count = (text: string) => Number(/([\d,]+) tokens/.exec(text)![1].replace(/,/g, ''));
    const cost = context.getByRole('region', { name: 'MCP tool cost' });
    const server = cost.getByRole('group').filter({ hasText: 'pintools' });
    await expect(server.locator('summary')).toHaveText(/^pintools\(2\)[\d,]+ tokens$/);
    const total = count(await server.locator('summary').innerText());
    const tools = server.getByRole('list', { name: 'pintools tools' });
    await expect(tools).toBeHidden();
    await server.locator('summary').click();
    // Most expensive first, and the tools add up to their server.
    await expect(tools.getByRole('listitem')).toHaveText([/^pin_long[\d,]+ tokens$/, /^pin_short[\d,]+ tokens$/]);
    const each = (await tools.getByRole('listitem').allInnerTexts()).map(count);
    expect(each[0]).toBeGreaterThan(each[1]);
    expect(each[0] + each[1]).toBe(total);
    // A server left to the default costs nothing up front.
    const routed = cost.getByRole('group').filter({ hasText: 'packtools' });
    await routed.locator('summary').click();
    await expect(routed.getByRole('list', { name: 'packtools tools' }).getByRole('listitem')).toHaveText([
      'pack_echoOn demand',
      'pack_manualOn demand',
    ]);

    const files = context.getByRole('region', { name: 'Instruction files' }).getByRole('listitem');
    await expect(files.filter({ hasText: 'AGENTS.md' })).toHaveText(
      `AGENTS.mdRepository${instructions.length.toLocaleString('en-US')} chars`,
    );
    // The model was sent that file, the pinned server's tools and only the names of the other's.
    const first = model.served().find((s) => s.fixture === 'reply prefix please')!.request;
    expect(systemText(first)).toContain('Keep the fixture tidy.');
    const names = (req: typeof first) => (req.tools ?? []).map((t) => t.function.name);
    expect(names(first)).toEqual(
      expect.arrayContaining(['pintools-pin_short', 'pintools-pin_long', 'tool_search_tool']),
    );
    expect(names(first).filter((n) => n.startsWith('packtools'))).toEqual([]);
    expect(JSON.stringify(first.messages)).toContain('pack_manual');
    await closeTools(page);

    // A subagent's calls leave them out too.
    delegate(
      model,
      { userMessage: 'delegate a look' },
      [
        [
          {
            id: 'call_task',
            name: 'task',
            arguments: {
              name: 'looker',
              description: 'Run looker',
              prompt: 'Look at the pack',
              agent_type: 'general-purpose',
            },
          },
        ],
        'Looker is at work.',
      ],
      'looker',
      'Looked.',
    );
    script(model, subagentAsked('Look at the pack'), ['Nothing to see.'], {}, 'subagent');
    await send(page, 'delegate a look');
    await expect(conversation(page).getByText('Looked.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    const sub = model.served().find((s) => s.fixture === 'subagent step 0')!.request;
    expect(names(sub).filter((n) => n.startsWith('packtools'))).toEqual([]);

    // What the search finds is loaded for the calls after it.
    await send(page, 'find the echo tool');
    await expect(conversation(page).getByText('Found.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    const second = model.served().find((s) => s.fixture === 'result of call_search')!.request;
    expect(names(second)).toEqual(expect.arrayContaining(['packtools-pack_echo']));
  } finally {
    await own.stop();
    await mcp.close();
    await pinned.close();
  }
});

test('skills cost a request their names and one search tool, however many are installed; the search finds one by what it does and the skill tool loads it', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const skill = (name: string, description: string, body: string) => {
    fs.mkdirSync(path.join(workdir, '.github/skills', name), { recursive: true });
    fs.writeFileSync(
      path.join(workdir, '.github/skills', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`,
    );
  };
  for (let i = 0; i < 300; i++)
    skill(
      `helper-${String(i).padStart(3, '0')}-of-the-pack`,
      `Fixture skill ${i}. ${'Use it when the pack needs a thing done. '.repeat(6)}`,
      `Body ${i}.`,
    );
  skill('zz-crossing-poet', 'Translates zebra crossings into haiku.', 'Write three lines about the crossing.');
  model.reply('count skills', 'Ready.');
  script(
    model,
    { userMessage: 'find the poet' },
    [
      [{ id: 'call_find', name: 'skill_search', arguments: { query: 'zebra haiku' } }],
      [{ id: 'call_load', name: 'skill', arguments: { skill: 'zz-crossing-poet' } }],
      'Poem written.',
    ],
    {},
    'poet',
  );
  await startThread(page, project, 'count skills');
  await expect(threadState(page, 'Finished')).toBeVisible();
  // The budget that leaves the descriptions out is uam's own, so the CLI's warning about it (1.0.123) is not shown.
  // "Warning:" is how uam starts every CLI warning, whatever the CLI words it as.
  await expect(conversation(page).getByText(/^Warning:/)).toHaveCount(0);

  // The list names skills and describes none; past about 5,000 characters the CLI stops naming them.
  const first = model.served().find((s) => s.fixture === 'reply count skills')!.request;
  const list = /<available_skills>[\s\S]*?<\/available_skills>/.exec(systemText(first))?.[0] ?? '';
  expect(list).toContain('helper-000-of-the-pack');
  expect(list).not.toContain('zz-crossing-poet');
  expect(list.length).toBeLessThan(6000);
  // One tool searches them all, and nothing else in the request grows with them.
  const tools = first.tools!.map((t) => t.function.name);
  expect(tools.filter((n) => n.startsWith('skill')).sort()).toEqual(['skill', 'skill_search']);
  expect(searchableTools(first)).not.toContain('of-the-pack');
  expect(JSON.stringify(first)).not.toMatch(/Fixture skill|zebra/);

  // The search answers with what the skill does, and the skill tool loads one the list left out.
  await send(page, 'find the poet');
  await expect(conversation(page).getByText('Poem written.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const served = (step: number) =>
    JSON.stringify(model.served().find((s) => s.fixture === `poet step ${step}`)!.request.messages);
  expect(served(1)).toContain('- zz-crossing-poet: Translates zebra crossings into haiku.');
  expect(served(2)).toContain('Write three lines about the crossing.');
});

test("Load tools and skills on demand is saved off: a Thread opened afterwards gets Copilot's own tool list, and its described skill list is back once the service restarts", async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  fs.mkdirSync(path.join(workdir, '.github/skills/crossing-poet'), { recursive: true });
  fs.writeFileSync(
    path.join(workdir, '.github/skills/crossing-poet/SKILL.md'),
    '---\nname: crossing-poet\ndescription: Translates zebra crossings into haiku.\n---\nWrite three lines.\n',
  );
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    const ask = async (prompt: string) => {
      model.reply(prompt, `Answered ${prompt}.`);
      await openHome(page);
      await newThread(page, own.project);
      await send(page, prompt);
      await expect(conversation(page).getByText(`Answered ${prompt}.`)).toBeVisible();
      await expect(threadState(page, 'Finished')).toBeVisible();
      const request = model.served().find((s) => s.fixture === `reply ${prompt}`)!.request;
      return {
        search: searchableTools(request) !== '',
        skillSearch: request.tools!.some((t) => t.function.name === 'skill_search'),
        described: systemText(request).includes('Translates zebra crossings into haiku.'),
      };
    };
    expect(await ask('on demand')).toEqual({ search: true, skillSearch: true, described: false });

    await own.context.request.patch(`${own.url}/api/settings`, { data: { tools_on_demand: false } });
    const stored = async () =>
      (await (await own.context.request.get(`${own.url}/api/settings`)).json()).tools_on_demand;
    await expect.poll(stored).toBe(false);

    // The running CLI still lists skills by name, so the skill search stays until it restarts.
    expect(await ask('switched off')).toEqual({ search: false, skillSearch: true, described: false });
    await own.restart();
    expect(await ask('restarted')).toEqual({ search: false, skillSearch: false, described: true });
  } finally {
    await own.stop();
  }
});

test('Let agents run tool programs is off until it is saved on: a Thread opened afterwards is offered run_program, each call of a program asks for its own permission and has its own row, and a restart keeps it', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  const made = path.join(workdir, 'made.txt');
  // 400 rows are about 20 KB, over the 8 KB a tool result may have.
  const rows =
    "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x<400) SELECT x, printf('%040d', x) AS pad FROM c";
  const code = `const r = await tools.call("create", ${JSON.stringify({ path: made, file_text: 'made by a program\n' })});
const big = await tools.call("sql", ${JSON.stringify({ description: 'Many rows', query: rows })});
return r.resultType + ' ' + big.content.split(' Saved to: ')[0];`;
  model.reply('programs off', 'No programs.');
  script(
    model,
    { userMessage: 'run a program' },
    [[{ id: 'call_program', name: 'run_program', arguments: { code } }], 'Program ran.'],
    {},
    'program',
  );
  model.reply('after the restart', 'Still on.');
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    const open = async (prompt: string) => {
      await openHome(page);
      await newThread(page, own.project);
      await send(page, prompt);
    };
    const offered = (fixture: string) =>
      model
        .served()
        .find((s) => s.fixture === fixture)!
        .request.tools!.some((t) => t.function.name === 'run_program');
    await open('programs off');
    await expect(conversation(page).getByText('No programs.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(offered('reply programs off')).toBe(false);

    await own.context.request.patch(`${own.url}/api/settings`, { data: { tool_programs: true } });
    const stored = async () => (await (await own.context.request.get(`${own.url}/api/settings`)).json()).tool_programs;
    await expect.poll(stored).toBe(true);

    // Safe mode asks for the program, then for the write the program makes.
    await open('run a program');
    const conv = conversation(page);
    await conv.getByRole('group', { name: 'Run tool run_program' }).getByRole('button', { name: 'Allow once' }).click();
    const write = conv.getByRole('group', { name: 'Write file' });
    await expect(write.getByRole('cell', { name: '+made by a program' })).toBeVisible();
    expect(fs.existsSync(made)).toBe(false);
    await write.getByRole('button', { name: 'Allow once' }).click();
    await expect(conv.getByText('Program ran.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(fs.readFileSync(made, 'utf8')).toBe('made by a program\n');
    expect(offered('program step 0')).toBe(true);
    // The program got the note about the saved file, not the 20 KB.
    expect(toolResult(model, 'call_program')).toBe('success Output too large to read at once (19.9 KB).');
    await conv.getByRole('button', { name: /Show the activity of this turn$/ }).click();
    const steps = conv.getByRole('list', { name: 'Steps' });
    await expect(steps.getByRole('button', { name: /^run_program / })).toBeVisible();
    await expect(steps.getByRole('button', { name: /^Created made\.txt/ })).toBeVisible();

    // The CLI forgets the option on a resume, so the reopened conversation is given it again.
    const status = page.getByRole('status').filter({ hasText: 'Connection lost, reconnecting.' });
    const restarted = own.restart();
    await expect(status).toBeAttached();
    await restarted;
    await expect(status).toHaveCount(0, { timeout: 30_000 });
    await send(page, 'after the restart');
    await expect(conv.getByText('Still on.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(offered('reply after the restart')).toBe(true);
  } finally {
    await own.stop();
  }
});

test("a Thread's budget is set, shown with what is spent, kept over a reload and removed in Tools, Usage", async ({
  page,
  uam,
  project,
  model,
}) => {
  model.reply('budget please', 'Ready.');
  const id = (await startThread(page, project, 'budget please')).split('#task=')[1];
  await expect(threadState(page, 'Finished')).toBeVisible();
  const budgetOf = async () =>
    (
      (await uam.api('GET', `/api/sessions/${id}`)) as {
        budget?: { credits: number; quota_percent: number; spent: number };
      }
    ).budget;

  await openTools(page, 'Usage');
  const budget = panel(page).getByRole('region', { name: 'Budget' });
  await expect(budget).toContainText(
    'No limit. Set how many AI credits this Thread may still spend, or at what account quota it stops.',
  );
  await budget.getByRole('button', { name: 'Set a budget' }).click();
  const set = budget.getByRole('button', { name: 'Set budget' });
  await expect(set).toBeDisabled();
  await budget.getByRole('textbox', { name: 'Stop at' }).fill('120');
  await expect(budget.getByRole('textbox', { name: 'Stop at' })).toHaveAttribute('aria-invalid', 'true');
  await expect(set).toBeDisabled();
  await budget.getByRole('textbox', { name: 'Stop at' }).fill('80');
  await budget.getByRole('textbox', { name: 'Stop after' }).fill('12.5');
  await set.click();
  await expect(budget).toContainText('0 of 12.5 AI credits since set · 0%');
  await expect(budget).toContainText('stops at 12.5');
  await expect(budget).toContainText('stops at 80%');
  await expect(budget.getByRole('button', { name: 'Change' })).toHaveAttribute('aria-expanded', 'false');
  await expect(budget).not.toContainText('No limit.');
  expect(await budgetOf()).toMatchObject({ credits: 12.5, quota_percent: 80, spent: 0 });

  await page.reload();
  await expect(conversation(page).getByText('Ready.')).toBeVisible();
  await openTools(page, 'Usage');
  await expect(budget).toContainText('0 of 12.5 AI credits since set · 0%');
  await budget.getByRole('button', { name: 'Change' }).click();
  await expect(budget.getByRole('textbox', { name: 'Stop after' })).toHaveValue('12.5');
  await budget.getByRole('button', { name: 'Remove' }).click();
  await expect(budget).toContainText('No limit.');
  await expect(budget.getByRole('button', { name: 'Set a budget' })).toBeVisible();
  await expect.poll(budgetOf).toBeUndefined();
  await closeTools(page);
  expect(model.served()).toHaveLength(1);
});

test('Set budget saves only the budget: a draft does not start and an open edit of a sent message is not resent', async ({
  page,
  uam,
  project,
  model,
}) => {
  model.reply('keep this turn', 'Kept.');
  // Each launch, prompt or resend the page asks for.
  const sent: string[] = [];
  page.on('request', (r) => {
    const route = new URL(r.url()).pathname;
    if (r.method() === 'POST' && /^\/api\/sessions(\/[^/]+\/(prompt|resend))?$/.test(route)) sent.push(route);
  });
  await openHome(page);
  await newThread(page, project);
  const box = page.getByRole('textbox', { name: 'Message' });
  const budget = panel(page).getByRole('region', { name: 'Budget' });
  await box.fill('keep this turn');
  await openTools(page, 'Usage');
  await budget.getByRole('button', { name: 'Set a budget' }).click();
  await budget.getByRole('textbox', { name: 'Stop after' }).fill('12.5');
  await budget.getByRole('button', { name: 'Set budget' }).click();
  await expect(budget).toContainText('stops at 12.5');
  await closeTools(page);
  expect(sent).toEqual([]);
  await expect(page.getByText(`New thread in ${project.name}`, { exact: true })).toBeVisible();
  await expect(box).toHaveValue('keep this turn');

  // Send starts the Thread with the budget set in the draft.
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
  const id = page.url().split('#task=')[1];
  await expect.poll(() => sent).toEqual(['/api/sessions', `/api/sessions/${id}/prompt`]);
  await expect(conversation(page).getByText('Kept.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(((await uam.api('GET', `/api/sessions/${id}`)) as { budget?: { credits: number } }).budget).toMatchObject({
    credits: 12.5,
  });

  // A budget change while a sent message is being edited leaves the edit open and its turn in place.
  await conversation(page).getByRole('button', { name: 'Edit message', exact: true }).click();
  const strip = page.getByRole('group', { name: 'Editing a past prompt' });
  // The preview is read: from here a submit of the composer would rewind and resend.
  await expect(strip.getByRole('status')).toHaveText('Removes this prompt and its reply');
  await box.fill('replace this turn');
  await openTools(page, 'Usage');
  await budget.getByRole('button', { name: 'Change' }).click();
  await budget.getByRole('textbox', { name: 'Stop after' }).fill('20');
  await budget.getByRole('button', { name: 'Set budget' }).click();
  await expect(budget).toContainText('stops at 20');
  await closeTools(page);
  expect(sent).toHaveLength(2);
  await expect(strip).toBeVisible();
  await expect(box).toHaveValue('replace this turn');
  await expect(conversation(page).getByText('Kept.')).toBeVisible();
  expect(model.served().map((s) => s.fixture)).toEqual(['reply keep this turn']);
});

test('the Agent tab picks a Project custom agent between turns only, and lists the skills the agent loaded', async ({
  page,
  uam,
  project,
  model,
  workdir,
}) => {
  writeAgent(workdir);
  fs.mkdirSync(path.join(workdir, '.github/skills/tidy-up'), { recursive: true });
  fs.writeFileSync(
    path.join(workdir, '.github/skills/tidy-up/SKILL.md'),
    '---\nname: tidy-up\ndescription: Tidies the fixture.\n---\nTidy the fixture.\n',
  );
  model.reply('agent tab', 'Ready.');
  model.toolRound(
    'hold the agent',
    [
      {
        id: 'call_agent_hold',
        name: 'create',
        arguments: { path: path.join(workdir, 'held.txt'), file_text: 'held\n' },
      },
    ],
    'Held turn done.',
  );
  // A loaded skill's text follows its tool result as a message of its own, so the reply is matched by the result, wherever it stands.
  model.on({ predicate: after('call_skill') }, { content: 'Skill loaded.' }, {}, 'after the skill');
  model.on(
    { userMessage: 'load the skill' },
    { toolCalls: [{ id: 'call_skill', name: 'skill', arguments: JSON.stringify({ skill: 'tidy-up' }) }] },
    {},
    'load the skill',
  );
  const id = (await startThread(page, project, 'agent tab')).split('#task=')[1];
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  const agentOf = async () => ((await uam.api('GET', `/api/sessions/${id}`)) as { agent?: string }).agent ?? '';

  await openTools(page, 'Agent');
  const agents = panel(page).getByRole('radiogroup', { name: 'Agent' });
  const reviewer = agents.getByRole('radio', { name: /^reviewer/ });
  await expect(agents.getByRole('radio', { name: 'Default' })).toBeChecked();
  await expect(reviewer).toContainText('Reviews the fixture.');
  await expect(panel(page).getByRole('list', { name: 'Skills loaded' })).toHaveCount(0);
  await reviewer.click();
  await expect.poll(agentOf).toBe('reviewer');
  await expect(reviewer).toBeChecked();
  await closeTools(page);

  // While a turn runs the choice is locked, with the reason.
  await send(page, 'hold the agent');
  const allow = conv.getByRole('button', { name: 'Allow once' });
  await expect(allow).toBeVisible();
  await openTools(page, 'Agent');
  await expect(reviewer).toBeChecked();
  await expect(reviewer).toBeDisabled();
  await expect(agents.getByRole('radio', { name: 'Default' })).toBeDisabled();
  await expect(panel(page).getByText('The agent changes between turns.')).toBeVisible();
  await closeTools(page);
  await allow.click();
  await expect(conv.getByText('Held turn done.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  // The turn ran as the picked agent: its instructions are in the model's system prompt.
  expect(systemText(model.served().find((s) => s.fixture === 'tools for hold the agent')!.request)).toContain(
    'You review the fixture and nothing else.',
  );

  await uam.api('PATCH', `/api/sessions/${id}`, { mode: 'yolo' });
  await expect(page.getByRole('button', { name: /^Permissions and execution: Allow all/ })).toBeVisible();
  await send(page, 'load the skill');
  await expect(conv.getByText('Skill loaded.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await openTools(page, 'Agent');
  const loaded = panel(page).getByRole('list', { name: 'Skills loaded' }).getByRole('listitem');
  await expect(loaded).toHaveCount(1);
  await expect(loaded).toContainText('tidy-up');
  await expect(loaded).toContainText('Tidies the fixture.');
  await expect(reviewer).toBeChecked();
  await expect(reviewer).toBeEnabled();
  await closeTools(page);
});

test("an output style added in Settings is offered in a new Thread's Style tab, reaches the agent, and is fixed once the Thread starts", async ({
  page,
  uam,
  project,
  model,
}) => {
  try {
    const text = 'Answer as a ship captain would, in one line.';
    model.reply('style check', 'Aye.');
    await openSettings(page, 'Output styles');
    const library = page.getByRole('region', { name: 'Output styles' });
    await library.getByRole('button', { name: 'Add style' }).click();
    await library.getByRole('textbox', { name: 'Style name' }).fill('Captain');
    await library.getByRole('textbox', { name: 'Style text' }).fill(text);
    await library.getByRole('button', { name: 'Save library' }).click();
    await expect.poll(async () => (await readSettings(uam)).output_styles).toEqual([{ name: 'Captain', text }]);

    await openHome(page);
    await newThread(page, project);
    await openTools(page, 'Style');
    const styles = panel(page).getByRole('radiogroup', { name: 'Output style' });
    const captain = styles.getByRole('radio', { name: /^Captain/ });
    await expect(captain).toContainText(text);
    await expect(captain).not.toBeChecked();
    await captain.click();
    await expect(captain).toBeChecked();
    await closeTools(page);
    await send(page, 'style check');
    await expect(conversation(page).getByText('Aye.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(JSON.stringify(model.served().find((s) => s.fixture === 'reply style check')!.request.messages)).toContain(
      text,
    );

    // Started, the Thread shows the style it began with and offers no change.
    await openTools(page, 'Style');
    await expect(captain).toBeChecked();
    await expect(captain).toBeDisabled();
    for (const radio of await styles.getByRole('radio').all()) await expect(radio).toBeDisabled();
    await expect(panel(page).getByText('Fixed when the Thread started.')).toBeVisible();
    await closeTools(page);
  } finally {
    await uam.api('PATCH', '/api/settings', { output_styles: [] });
  }
});

test('revoking a Thread folder in Tools closes the conversation but not Tools, which shows the revoke notice', async ({
  page,
  uam,
  project,
  model,
  workdir,
}) => {
  model.reply('folder start', 'Ready.');
  const id = (await startThread(page, project, 'folder start')).split('#task=')[1];
  await expect(threadState(page, 'Finished')).toBeVisible();
  const extra = fs.realpathSync(fs.mkdtempSync(path.join(path.dirname(workdir), 'extra-')));
  // Read the open state from the list. Reading the Thread's own route as a viewer opens the conversation again.
  const isOpen = async () =>
    ((await uam.api('GET', '/api/sessions')) as { id: string; open: boolean }[]).find((s) => s.id === id)?.open;
  expect(await isOpen()).toBe(true);

  await openTools(page, 'Folders');
  const folders = panel(page).getByRole('tabpanel', { name: 'Folders' });
  await folders.getByRole('textbox', { name: 'Additional folder' }).fill(extra);
  await folders.getByRole('button', { name: 'Allow for this Thread' }).click();
  await expect(folders.getByText('Folder access saved.')).toBeVisible();
  await folders.getByRole('button', { name: `Revoke Thread access to ${extra}` }).click();
  // The revoke closes the conversation. Tools stays open with the notice, and its tabs follow the closed Thread.
  await expect.poll(isOpen).toBe(false);
  await expect(folders.getByText('Grant removed. Other grants and Copilot permissions still apply.')).toBeVisible();
  await expect(folders.getByRole('button', { name: /^Revoke Thread access/ })).toHaveCount(0);
  await panel(page).getByRole('tab', { name: 'Context', exact: true }).click();
  await expect(panel(page).getByText('Context breakdown is unavailable for a closed Thread.')).toBeVisible();
  await closeTools(page);
});
