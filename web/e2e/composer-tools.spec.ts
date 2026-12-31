// The two pages that the message field opens: the context, the Thread's budget, its custom agent and loaded skills, its style and folders.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { after, delegate, script, subagentAsked } from './activity-helpers';
import {
  closePage,
  contextRing,
  modelButton,
  openSetup,
  openUsage,
  ownForm,
  permits,
  setupPage,
  systemText,
  usagePage,
} from './composer-helpers';
import {
  conversation,
  expect,
  newThread,
  newThreadPage,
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

/** The control of a new Thread for its agent, style, skills and budget, and its menu. */
const startAgent = (page: Page) => page.getByRole('button', { name: /^Agent: / });
const startMenu = (page: Page) => page.getByRole('dialog', { name: 'Agent, style, skills and budget' });

const writeAgent = (dir: string) => {
  fs.mkdirSync(path.join(dir, '.github/agents'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.github/agents/reviewer.agent.md'),
    '---\nname: reviewer\ndescription: Reviews the fixture.\n---\nYou review the fixture and nothing else.\n',
  );
};

test('the context ring opens its page in the work column and Escape goes back to it; the ring and the page follow the usage', async ({
  page,
  project,
  model,
}) => {
  model.reply('small start', 'Ready.');
  model.reply('grow the context', 'Grown.');
  await startThread(page, project, 'small start');
  await expect(threadState(page, 'Finished')).toBeVisible();

  const button = contextRing(page);
  const share = async () => {
    const name = (await button.getAttribute('aria-label')) ?? '';
    const m = /^Context (\d+)% used\. Context and usage$/.exec(name);
    expect(m, name).not.toBeNull();
    await expect(button).toHaveText(`${m![1]}%`);
    return Number(m![1]);
  };
  const before = await share();
  expect(before).toBeGreaterThan(0);
  // The button of the model menu says nothing of the context.
  await expect(modelButton(page)).toHaveAccessibleName(permits('Safe'));

  const context = (await openUsage(page)).getByRole('region', { name: 'Context', exact: true });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // The page counts the conversation afresh, so its total can differ a little from the ring's last report.
  const total = async () => Number(/([\d.]+)K of 128K tokens/.exec(await context.innerText())?.[1]);
  await expect(context).toContainText(/[\d.]+K of 128K tokens/);
  const totalBefore = await total();
  expect(Math.abs((totalBefore / 128) * 100 - before)).toBeLessThan(2);
  await expect(context).toContainText(/Compacts at 102\.4K\. Latest prompt [\d.,]+K?/);
  /** The exact tokens beside `part`: a short number has them in its title. */
  const count = async (part: string) => {
    const value = context.locator('dl > *').filter({ hasText: part }).locator('dd');
    const exact = value.locator('[title]');
    const text = (await exact.count()) ? await exact.first().getAttribute('title') : await value.innerText();
    return Number(text!.replace(/[^\d]/g, ''));
  };
  for (const part of ['System prompt', 'System tools', 'Messages']) {
    await expect(context.locator('dl > *').filter({ hasText: part })).toBeVisible();
    expect(await count(part)).toBeGreaterThan(0);
  }
  const messages = await count('Messages');
  await context.getByRole('button', { name: 'Context in detail' }).click();
  await expect(context.locator('dl > *').filter({ hasText: 'Counted for' })).toContainText('Mock');
  await page.keyboard.press('Escape');
  await expect(usagePage(page)).toHaveCount(0);
  await expect(button).toBeFocused();

  // A long message fills the context: the ring and the page that is open move with it.
  await openUsage(page);
  await send(page, `grow the context ${'lorem ipsum dolor sit amet '.repeat(1500)}`);
  await expect(conversation(page).getByText('Grown.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect.poll(share).toBeGreaterThan(before + 3);
  await expect.poll(total).toBeGreaterThan(totalBefore + 3);
  await expect.poll(() => count('Messages')).toBeGreaterThan(messages + 3000);
});

test('MCP tools are loaded on demand, not sent with every call; a server set to Always loaded is; the page of the context lists both and the instruction files', async ({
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

    const context = (await openUsage(page)).getByRole('region', { name: 'Context', exact: true });
    await context.getByRole('button', { name: 'Context in detail' }).click();
    await context.getByRole('button', { name: 'MCP tools and instruction files' }).click();
    const count = (text: string) => Number(/([\d,]+) tokens/.exec(text)![1].replace(/,/g, ''));
    const cost = context.getByRole('region', { name: 'MCP tool cost' });
    const serverRow = cost.getByRole('button', { name: /^pintools/ });
    await expect(serverRow).toHaveText(/^\s*pintools\s*\(2\)\s*[\d,]+ tokens\s*$/);
    const total = count(await serverRow.innerText());
    const tools = cost.getByRole('list', { name: 'pintools tools' });
    await expect(tools).toBeHidden();
    await serverRow.click();
    // Most expensive first, and the tools add up to their server.
    await expect(tools.getByRole('listitem')).toHaveText([/^pin_long[\d,]+ tokens$/, /^pin_short[\d,]+ tokens$/]);
    const each = (await tools.getByRole('listitem').allInnerTexts()).map(count);
    expect(each[0]).toBeGreaterThan(each[1]);
    expect(each[0] + each[1]).toBe(total);
    // A server left to the default costs nothing up front.
    await cost.getByRole('button', { name: /^packtools/ }).click();
    await expect(cost.getByRole('list', { name: 'packtools tools' }).getByRole('listitem')).toHaveText([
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
    await closePage(page);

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

test("UAM's rarely used tools stay out of a request until the agent looks one up; it finds each by what it does and can then use it", async ({
  page,
  project,
  model,
  workdir,
}) => {
  const rare = ['uam_add_project', 'uam_chart', 'uam_create_task', 'uam_publish'];
  fs.writeFileSync(path.join(workdir, 'page.html'), '<!doctype html><title>Pack page</title><p>Hello</p>');
  const search = (id: string, query: string) => ({ id, name: 'tool_search_tool', arguments: { query } });
  script(
    model,
    { userMessage: 'use the rare tools' },
    [
      [
        search('find_project', 'register a folder as a project'),
        search('find_thread', 'start a new thread'),
        search('find_publish', 'publish an html page'),
        search('find_chart', 'draw an interactive chart'),
      ],
      [
        { id: 'use_project', name: 'uam_add_project', arguments: { path: workdir } },
        { id: 'use_publish', name: 'uam_publish', arguments: { path: 'page.html', title: 'Pack page' } },
      ],
      'Used them.',
    ],
    {},
    'rare',
  );
  await startThread(page, project, 'use the rare tools');
  await page.getByRole('radio', { name: 'Add project' }).click();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Used them.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const request = (step: number) => model.served().find((s) => s.fixture === `rare step ${step}`)!.request;
  const offered = (step: number) =>
    request(step)
      .tools!.map((t) => t.function.name)
      .filter((name) => rare.includes(name))
      .sort();
  // The first request only names them; the tools used in most Threads are there.
  expect(offered(0)).toEqual([]);
  for (const name of rare) expect(searchableTools(request(0))).toContain(name);
  expect(request(0).tools!.map((t) => t.function.name)).toEqual(
    expect.arrayContaining(['uam', 'uam_request_approval']),
  );
  expect(offered(1)).toEqual(rare);
  expect(toolResult(model, 'use_project')).toContain(project.id);
  await expect(conversation(page).getByText('Pack page').first()).toBeVisible();
});

test("a Thread's budget is set, shown with what is spent, kept over a reload and removed on the page Context and usage", async ({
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

  await openUsage(page);
  const budget = usagePage(page).getByRole('region', { name: 'Budget' });
  await expect(budget.getByText('No limit', { exact: true })).toBeVisible();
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
  await expect(budget.getByRole('button', { name: 'Change' })).toBeFocused();
  await expect(budget).not.toContainText('No limit');
  expect(await budgetOf()).toMatchObject({ credits: 12.5, quota_percent: 80, spent: 0 });

  await page.reload();
  await expect(conversation(page).getByText('Ready.')).toBeVisible();
  await openUsage(page);
  await expect(budget).toContainText('0 of 12.5 AI credits since set · 0%');
  await budget.getByRole('button', { name: 'Change' }).click();
  await expect(budget.getByRole('textbox', { name: 'Stop after' })).toHaveValue('12.5');
  await budget.getByRole('button', { name: 'Remove' }).click();
  await expect(budget).toContainText('No limit');
  await expect(budget.getByRole('button', { name: 'Set a budget' })).toBeVisible();
  await expect.poll(budgetOf).toBeUndefined();
  await closePage(page);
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
  const budget = startMenu(page).getByRole('region', { name: 'Budget' });
  await box.fill('keep this turn');
  await startAgent(page).click();
  await budget.getByRole('button', { name: 'Set a budget' }).click();
  await budget.getByRole('textbox', { name: 'Stop after' }).fill('12.5');
  await budget.getByRole('button', { name: 'Set budget' }).click();
  await expect(budget).toContainText('stops at 12.5');
  await page.keyboard.press('Escape');
  await expect(startMenu(page)).toBeHidden();
  await expect(startAgent(page)).toHaveAccessibleName('Agent: Default agent, with a budget');
  expect(sent).toEqual([]);
  await expect(newThreadPage(page, project)).toBeVisible();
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
  await conversation(page).getByRole('article', { name: 'Your message' }).filter({ hasText: 'keep this turn' }).hover();
  await conversation(page).getByRole('button', { name: 'Edit message', exact: true }).click();
  const form = ownForm(page, 'Edit');
  // What goes away is read: from here a submit of the composer would rewind and resend.
  await expect(form.getByRole('button', { name: 'Rewind 1 message, then send' })).toBeVisible();
  await box.fill('replace this turn');
  // The form has the page in the menu of its foot.
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Context and usage' }).click();
  const own = usagePage(page).getByRole('region', { name: 'Budget' });
  await own.getByRole('button', { name: 'Change' }).click();
  await own.getByRole('textbox', { name: 'Stop after' }).fill('20');
  await own.getByRole('button', { name: 'Set budget' }).click();
  await expect(own).toContainText('stops at 20');
  await closePage(page);
  expect(sent).toHaveLength(2);
  await expect(form).toBeVisible();
  await expect(box).toHaveValue('replace this turn');
  await expect(conversation(page).getByText('Kept.')).toBeVisible();
  expect(model.served().map((s) => s.fixture)).toEqual(['reply keep this turn']);
});

test('the page Agent and MCP servers picks a Project custom agent between turns only, and lists the skills the agent loaded', async ({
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

  await openSetup(page);
  const agents = setupPage(page).getByRole('radiogroup', { name: 'Agent' });
  const reviewer = agents.getByRole('radio', { name: /^reviewer/ });
  await expect(agents.getByRole('radio', { name: 'Default' })).toBeChecked();
  await expect(reviewer).toHaveAccessibleName(/Reviews the fixture\./);
  const loadedSkills = setupPage(page).getByRole('button', { name: /^Skills loaded/ });
  await expect(loadedSkills).toHaveCount(0);
  await reviewer.click();
  await expect.poll(agentOf).toBe('reviewer');
  await expect(reviewer).toBeChecked();
  await closePage(page);

  // While a turn runs the choice is locked, with the reason.
  await send(page, 'hold the agent');
  const allow = page.getByRole('button', { name: 'Allow once' });
  await expect(allow).toBeVisible();
  // A permission that waits has the page in its menu.
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Agent and MCP servers' }).click();
  await expect(reviewer).toBeChecked();
  await expect(reviewer).toBeDisabled();
  await expect(agents.getByRole('radio', { name: 'Default' })).toBeDisabled();
  await expect(setupPage(page).getByText('The agent changes between turns.')).toBeVisible();
  await closePage(page);
  await allow.click();
  await expect(conv.getByText('Held turn done.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  // The turn ran as the picked agent: its instructions are in the model's system prompt.
  expect(systemText(model.served().find((s) => s.fixture === 'tools for hold the agent')!.request)).toContain(
    'You review the fixture and nothing else.',
  );

  await uam.api('PATCH', `/api/sessions/${id}`, { mode: 'yolo' });
  await expect(modelButton(page)).toHaveAccessibleName(permits('Allow all'));
  await send(page, 'load the skill');
  await expect(conv.getByText('Skill loaded.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await openSetup(page);
  await loadedSkills.click();
  const loaded = setupPage(page).getByRole('list', { name: 'Skills loaded' }).getByRole('listitem');
  await expect(loaded).toHaveCount(1);
  await expect(loaded).toContainText('tidy-up');
  await expect(loaded).toContainText('Tidies the fixture.');
  await expect(reviewer).toBeChecked();
  await expect(reviewer).toBeEnabled();
  await closePage(page);
});

test('an output style added in Settings is offered to a new Thread, reaches the agent, and is fixed once the Thread starts', async ({
  page,
  uam,
  project,
  model,
}) => {
  try {
    const text = 'Answer as a ship captain would, in one line.';
    model.reply('style check', 'Aye.');
    await openSettings(page, 'New threads');
    const library = page.getByRole('group', { name: 'Output styles' });
    await library.getByRole('button', { name: 'Add style' }).click();
    await library.getByRole('textbox', { name: 'Style name' }).fill('Captain');
    await library.getByRole('textbox', { name: 'Style text' }).fill(text);
    await library.getByRole('button', { name: 'Save style' }).click();
    await expect.poll(async () => (await readSettings(uam)).output_styles).toEqual([{ name: 'Captain', text }]);

    await openHome(page);
    await newThread(page, project);
    await startAgent(page).click();
    const styles = page.getByRole('radiogroup', { name: 'Output style' });
    const captain = styles.getByRole('radio', { name: /^Captain/ });
    await expect(captain).toHaveAccessibleName(`Captain ${text}`);
    await expect(captain).not.toBeChecked();
    await captain.click();
    await expect(captain).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(startAgent(page)).toHaveAccessibleName('Agent: Default agent, Captain');
    await send(page, 'style check');
    await expect(conversation(page).getByText('Aye.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(JSON.stringify(model.served().find((s) => s.fixture === 'reply style check')!.request.messages)).toContain(
      text,
    );

    // Started, the Thread shows the style it began with and offers no change.
    const setup = await openSetup(page);
    await expect(setup.locator('dl > *').filter({ hasText: 'Style of the answers' })).toContainText('Captain');
    await expect(styles).toHaveCount(0);
    await expect(setup.getByText('The style stays as it was when the thread started.')).toBeVisible();
    await closePage(page);
  } finally {
    await uam.api('PATCH', '/api/settings', { output_styles: [] });
  }
});

test('revoking a Thread folder closes the conversation but not its page, which shows the notice', async ({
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

  const folders = await openSetup(page);
  await folders.getByRole('button', { name: 'Folders', exact: true }).click();
  await folders.getByRole('textbox', { name: 'Additional folder' }).fill(extra);
  await folders.getByRole('button', { name: 'Allow for this thread' }).click();
  await expect(folders.getByText('Folder access saved.')).toBeVisible();
  await folders.getByRole('button', { name: `Revoke thread access to ${extra}` }).click();
  // The revoke closes the conversation. The page stays with the notice, and its other parts follow the closed Thread.
  await expect.poll(isOpen).toBe(false);
  await expect(folders.getByText('Grant removed. Other grants and Copilot permissions still apply.')).toBeVisible();
  await expect(folders.getByRole('button', { name: /^Revoke thread access/ })).toHaveCount(0);
  await expect(folders.getByRole('button', { name: 'Close conversation…' })).toHaveCount(0);
  await closePage(page);
  await openUsage(page);
  await expect(usagePage(page).getByText('The parts are not available for a closed conversation.')).toBeVisible();
});
