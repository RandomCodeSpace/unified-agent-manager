// A subagent in the Conversation pane (DESIGN.md subagent view): its own address, the bar, the strip and the composer read-only.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { agentNow } from '../../src/components/transcript/liveLine';
import { PHONE } from '../../src/lib/phone';
import { openTool, renderApp, sidebar, wide } from './render';

afterEach(() => vi.restoreAllMocks());

const transcript = (name: string) => screen.findByRole('region', { name: `Transcript of ${name}` });

test('a subagent has an address: the URL opens it, and its composer stays, locked to its settings', async () => {
  const { user } = renderApp('#task=t8&agent=a1');
  await transcript('Survey templates for missing alt text and labels');
  // Its type and time at the right of the bar, Stop while it runs.
  const bar = screen.getByRole('group', { name: 'State: Running' });
  expect(within(bar).getByText('explore')).toBeTruthy();
  expect(
    within(bar).getByRole('button', { name: 'Stop subagent Survey templates for missing alt text and labels' }),
  ).toBeTruthy();
  // The real composer, read-only: no message, its model and effort locked with why, the Thread's mode inherited, no Thread Stop or Send.
  expect((document.getElementById('composer-text') as HTMLTextAreaElement).disabled).toBe(true);
  expect(
    screen
      .getByRole('button', { name: /^Model: Claude Haiku 4\.5 · Medium effort\. Set when the thread spawned it/ })
      .getAttribute('aria-disabled'),
  ).toBe('true');
  // The Thread's permissions are values in their menu, with why they cannot change.
  await user.click(screen.getByRole('button', { name: 'Permissions: Safe' }));
  const values = within(await screen.findByRole('dialog', { name: 'Permissions' }));
  expect(screen.queryByRole('menuitemradio')).toBeNull();
  expect(values.queryByRole('radio')).toBeNull();
  expect(values.getByText(/Permissions come from the thread\./)).toBeTruthy();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByRole('button', { name: 'Send. Subagents take no messages' }).getAttribute('aria-disabled')).toBe(
    'true',
  );
  expect(screen.queryByRole('button', { name: 'Stop turn' })).toBeNull();
  // Its link goes back to the thread to write.
  await user.click(screen.getByRole('button', { name: 'Write to Accessibility pass on the post template ↖' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: /^Transcript of / })).toBeNull());
  expect(window.location.hash).toBe('#task=t8');
  await waitFor(() => expect((document.getElementById('composer-text') as HTMLTextAreaElement).disabled).toBe(false));
});

test('on a phone the trail folds the levels above into "…"', async () => {
  const original = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query === PHONE
      ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
      : original(query),
  );
  const { user } = renderApp('#task=t8&agent=a6');
  await transcript('Verify store callers');
  const trail = within(screen.getByRole('navigation', { name: 'Trail' }));
  await user.click(trail.getByRole('button', { name: 'Show the levels above' }));
  expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
    'Accessibility pass on the post template',
    'Check contrast of the theme tokens',
  ]);
});

test("the count line keeps the Thread's work as in the Thread", async () => {
  renderApp('#task=t8&agent=a1');
  await transcript('Survey templates for missing alt text and labels');
  expect(screen.getByRole('button', { name: /^Agents, .*Show them$/ })).toBeTruthy();
  expect(screen.queryByRole('group', { name: 'Subagents' })).toBeNull();
  // The bar's state is its fill and name, not a tooltip over the crumbs.
  expect(screen.getByRole('group', { name: 'State: Running' }).hasAttribute('title')).toBe(false);
});

test('a subagent waiting on the owner reads as the Thread does: Needs permission, the waiting fill', async () => {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't8')!;
  task.interactions = [
    ...task.interactions,
    {
      id: 'perm-a1',
      kind: 'permission',
      title: 'Run a shell command',
      detail: 'npx html-validate templates/',
      state: 'pending',
      time: new Date().toISOString(),
      agent_id: 'a1',
      options: [{ id: 'once', label: 'Allow once' }],
    },
  ];
  vi.spyOn(data, 'seed').mockReturnValue(state);
  renderApp('#task=t8&agent=a1');
  await transcript('Survey templates for missing alt text and labels');
  const bar = screen.getByRole('group', { name: 'State: Needs permission' });
  expect(within(bar).getByText('Needs permission')).toBeTruthy();
  // Another one, with nothing waiting, keeps its own state.
  window.location.hash = '#task=t8&agent=a2';
  await transcript('Check contrast of the theme tokens');
  expect(within(screen.getByRole('group', { name: 'State: Running' })).getByText('Running')).toBeTruthy();
});

test("a subagent's live line splits its row's words: the verb, the command or file, a wait on the owner, UAM's own tools whole", () => {
  expect(agentNow('')).toBeNull();
  expect(agentNow('Thinking…')).toEqual({ verb: 'Thinking', tone: 'activity' });
  expect(agentNow('Reading app.go')).toEqual({ verb: 'Reading', detail: 'app.go', mono: true, tone: 'activity' });
  expect(agentNow('Running tests npm test')).toMatchObject({ verb: 'Running tests', detail: 'npm test' });
  expect(agentNow('Running uam_publish x')).toEqual({ verb: 'Running UAM Publish x', tone: 'activity' });
  expect(agentNow('Needs permission: bash')).toEqual({ verb: 'Needs permission: bash', tone: 'attention' });
});

test('Tools → Agent copies the agent ID', async () => {
  const { user } = renderApp('#task=t8&agent=a1');
  await transcript('Survey templates for missing alt text and labels');
  const tools = await openTool(user, 'Agent');
  await user.click(tools.getByRole('button', { name: 'Copy agent ID' }));
  expect(await tools.findByRole('button', { name: 'Copied' })).toBeTruthy();
  expect(await navigator.clipboard.readText()).toBe('a1');
});

// A subagent by name (DESIGN.md Transcript): its number in the reply and its name, a button that shows it.
test("a reply's whole bold name or inline-code id of one of its subagents opens it; a shared name or more words stay text", async () => {
  const state = data.seed();
  const t8 = state.tasks.find((t) => t.id === 't8')!;
  const reply = t8.items.find((i) => i.id === 'i2')!;
  reply.text +=
    '\n\n**Run the accessibility linter** stopped and **Run the accessibility linter again** waits; `a4` is done. **Verify store callers** and **Check contrast of the theme tokens** are running. Log: [**Verify store callers**](https://example.com/log).';
  // Two of the reply's subagents share a name: it names neither.
  t8.subagents!.find((s) => s.id === 'a1')!.name = 'Check contrast of the theme tokens';
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = renderApp('#task=t8');
  const turn = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-reply="i1"]');
    expect(el?.textContent).toContain('are running.');
    return el!;
  });
  const prose = turn.querySelector<HTMLElement>('[data-history-anchor="i2"]')!;
  const links = within(prose).getAllByRole('button', {
    name: /^(Run the accessibility linter|a4|Verify store callers)$/,
  });
  // The name is the words of the reply; which subagent they mean is the description.
  expect(links.map((b) => b.title)).toEqual([
    'Open the subagent Run the accessibility linter',
    'Open the subagent Check the heading order',
    'Open the subagent Verify store callers',
  ]);
  // A name inside a link stays text: no button inside a link.
  expect(
    within(turn).getByRole('link', { name: 'Verify store callers' }).querySelector('button, [role="button"]'),
  ).toBeNull();
  // Its number, for the eye alone: the same one marks it in the agents sheet.
  expect(links.map((b) => b.querySelector('[aria-hidden]')?.textContent)).toEqual(['3', '4', '5']);
  // The reply's own emphasis stays inside: bold as bold, code as code.
  expect(links[0].querySelector('strong')?.textContent).toBe('Run the accessibility linter');
  expect(links[1].querySelector('code')?.textContent).toBe('a4');
  // In prose the tag is inline text acting as a button (Nodaic's `Link`; a <button> is one box that cannot wrap).
  for (const link of links) {
    expect(link.tagName).toBe('A');
    expect(link.hasAttribute('href')).toBe(false);
    expect(link.className).not.toMatch(/\binline-flex\b/);
    expect(link.tabIndex).toBe(0);
  }
  // It opens from the keyboard as a button does.
  links[0].focus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(window.location.hash).toBe('#task=t8&agent=a3'));
});

test("a todo row's subagent is a button that shows it", async () => {
  wide();
  const { user } = renderApp('#task=t8');
  await user.click(
    await screen.findByRole('button', { name: /^Check contrast of the theme tokens.*Show its detail$/ }),
  );
  const reader = await screen.findByRole('dialog', { name: 'Todos' });
  await within(reader).findByRole('region', { name: /^Turn 4/ });
  await user.click(within(reader).getByRole('button', { name: 'Run the accessibility linter' }));
  await waitFor(() => expect(window.location.hash).toBe('#task=t8&agent=a3'));
});

test('Esc leaves the subagent after Settings opened and closed over it, with focus back in the sidebar', async () => {
  const { user } = renderApp('#task=t8&agent=a1');
  await transcript('Survey templates for missing alt text and labels');
  const settings = (await sidebar()).getByRole('button', { name: 'Settings', exact: true });
  await user.click(settings);
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Settings' })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(settings));
  await transcript('Survey templates for missing alt text and labels');
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('region', { name: /^Transcript of / })).toBeNull());
  expect(window.location.hash).toBe('#task=t8');
});

test("another Thread leaves the subagent: coming back shows the thread's conversation with its composer", async () => {
  const { user } = renderApp('#task=t8&agent=a1');
  await transcript('Survey templates for missing alt text and labels');
  const nav = await sidebar();
  await user.click(nav.getByRole('button', { name: /Fix re-attach redraw regression/ }));
  await waitFor(() => expect(window.location.hash).toBe('#task=t1'));
  await user.click(nav.getByRole('button', { name: /Accessibility pass on the post template/ }));
  await waitFor(() => expect(window.location.hash).toBe('#task=t8'));
  await waitFor(() => expect((document.getElementById('composer-text') as HTMLTextAreaElement).disabled).toBe(false));
  expect(screen.queryByRole('region', { name: /^Transcript of / })).toBeNull();
});

test("a click on the Thread's own row keeps its subagent, and Back from another Thread shows it again", async () => {
  const { user } = renderApp('#task=t8&agent=a1');
  await transcript('Survey templates for missing alt text and labels');
  const nav = await sidebar();
  await user.click(nav.getByRole('button', { name: /Accessibility pass on the post template/ }));
  expect(window.location.hash).toBe('#task=t8&agent=a1');
  expect(await transcript('Survey templates for missing alt text and labels')).toBeTruthy();
  await user.click(nav.getByRole('button', { name: /Fix re-attach redraw regression/ }));
  await waitFor(() => expect(window.location.hash).toBe('#task=t1'));
  window.history.back();
  await waitFor(() => expect(window.location.hash).toBe('#task=t8&agent=a1'));
  expect(await transcript('Survey templates for missing alt text and labels')).toBeTruthy();
});

// An inline side panel (ui/side-panel.tsx) is an <aside> that closes on Esc without taking the key from the window.
test('Esc inside a side panel keeps the subagent open', async () => {
  const { user } = renderApp('#task=t8&agent=a1');
  await transcript('Survey templates for missing alt text and labels');
  const panel = document.body.appendChild(document.createElement('aside'));
  onTestFinished(() => panel.remove());
  panel.appendChild(document.createElement('button')).focus();
  await user.keyboard('{Escape}');
  expect(
    screen.getByRole('region', { name: 'Transcript of Survey templates for missing alt text and labels' }),
  ).toBeTruthy();
  expect(window.location.hash).toBe('#task=t8&agent=a1');
});

test('Esc in the sidebar laid over the content closes the sidebar and keeps the subagent open', async () => {
  const before = window.innerWidth;
  onTestFinished(() => {
    window.innerWidth = before;
  });
  window.innerWidth = 700;
  const { user } = renderApp('#task=t8&agent=a1');
  await transcript('Survey templates for missing alt text and labels');
  await user.click(screen.getByRole('button', { name: /^Show sidebar/ }));
  // At this width Nodaic's Workspace lays the sidebar over the content.
  const side = document.querySelector<HTMLElement>('.nd-workspace-side')!;
  await waitFor(() => expect(side.hasAttribute('data-open')).toBe(true));
  expect(side.getAttribute('data-place')).toBe('over');
  within(side.querySelector<HTMLElement>('.nd-workspace-sidebar')!).getByRole('button', { name: 'New thread' }).focus();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(side.hasAttribute('data-open')).toBe(false));
  expect(
    screen.getByRole('region', { name: 'Transcript of Survey templates for missing alt text and labels' }),
  ).toBeTruthy();
  expect(window.location.hash).toBe('#task=t8&agent=a1');
});
