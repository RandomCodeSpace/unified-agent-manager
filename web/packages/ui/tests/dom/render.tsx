// Renders the real app the way main.tsx does under `vite dev ?mock`: the in-browser fake of the
// service (src/mock/install.ts) replaces fetch, EventSource and XMLHttpRequest first.
import { choiceParts } from '../../src/lib/answer';
import { StrictMode, type ReactElement, type ReactNode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, vi } from 'vitest';
import { UamApp } from '@uam/ui';
import { SessionContext, TextRules } from '../../src/components/common';
import { GitLabItemsContext } from '../../src/components/GitLabStrip';
import { ARRIVAL_GUARD_MS } from '../../src/lib/arrivalGuard';
import { forgetFiles } from '../../src/lib/filesAway';
import type { GitLabOrigin } from '../../src/lib/gitlabRefs';
import { clearKept } from '../../src/lib/kept';
import * as data from '../../src/mock/data';
import { install } from '../../src/mock/install';
// The app loads a Thread's code on need; read here once, it is there within a tick, as it is on an idle page.
import { isBehind, onScreen } from './look';
import '../../src/components/Task';

/** Draws a text as in a Thread: with the rules for its links, tables and blocks around it. */
export const renderText = (text: ReactElement) => render(text, { wrapper: TextRules });

/** Texts of the Thread `thread`, whose project is at `origin` on a GitLab. */
export function InThread({ origin, children }: Readonly<{ origin: GitLabOrigin; children: ReactNode }>) {
  const state = { supported: true, auto_investigate: false, can_investigate: false };
  return (
    <SessionContext.Provider value="thread">
      <GitLabItemsContext.Provider value={{ sessionId: 'thread', origin, state, update: () => undefined }}>
        <TextRules>{children}</TextRules>
      </GitLabItemsContext.Provider>
    </SessionContext.Provider>
  );
}

/** Like ByText, including the original spelling inside an inline UAM mark. */
export const withUam = (expected: string | RegExp) => (_: string, el: Element | null) => {
  if (!el) return false;
  const text = Array.from(el.childNodes, (n) =>
    n.nodeType === Node.TEXT_NODE || (n instanceof Element && n.hasAttribute('data-uam-name')) ? n.textContent : '',
  )
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return typeof expected === 'string' ? text === expected : expected.test(text);
};

/** The mouse goes on from the test before: at the same point, its first click would be the second one of a double click. */
let at = 0;

/**
 * A user whose mouse has a place: each hover and each click on another control goes to a new point, as a real one does.
 * happy-dom puts everything at 0,0, where a tip and the press guard take the pointer for one that rests while the page
 * moves below it.
 */
export function withMouse<U extends ReturnType<typeof userEvent.setup>>(user: U): U {
  let moved = false;
  let on: Element | undefined;
  const click = user.click;
  const move = (target: Element) => {
    on = target;
    moved = true;
    at += 40;
    return user.pointer({ target, coords: { clientX: at, clientY: at } });
  };
  return Object.assign(user, {
    hover: move,
    unhover: () => move(document.body),
    click: async (target: Element) => {
      if (moved && target !== on) await move(target);
      await click(target);
    },
  });
}

/** A user who reads a request before the first press or key in it, as a person does: until then it takes no answer. */
function withEyes<U extends ReturnType<typeof userEvent.setup>>(user: U): U {
  let read: Element | null = null;
  const look = async (target: Element | null) => {
    const request = document.querySelector('#composer-form [data-request]');
    if (!request || request === read || !request.closest('form')!.contains(target)) return;
    read = request;
    await readIt();
  };
  const { click, dblClick, type, keyboard } = user;
  return Object.assign(user, {
    click: async (target: Element) => look(target).then(() => click(target)),
    dblClick: async (target: Element) => look(target).then(() => dblClick(target)),
    type: async (...what: Parameters<typeof type>) => look(what[0]).then(() => type(...what)),
    keyboard: async (keys: string) => look(document.activeElement).then(() => keyboard(keys)),
  });
}

/** What a check box, a radio button or a switch says of itself: a native one by its state, another by `aria-checked`. */
export const checked = (el?: Element | null) =>
  el instanceof HTMLInputElement ? String(el.checked) : el?.getAttribute('aria-checked');

/** A control that cannot be used now, native or not. */
export const off = (el: Element) => el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true';

/**
 * A menu item's words, by its parts (its label, its keys, a mark at its end): each is a flex box of its own, which a
 * browser reads apart. Without a style sheet here, their text would meet.
 */
export const menuWords = (item: Element) =>
  [...item.children]
    // The label and the line under it share one box.
    .flatMap((part) => (part.children.length ? [...part.children] : [part]))
    .map((part) => part.textContent)
    .filter(Boolean)
    .join(' ');

/** The visible words of a radio button: its label's when it is a native one. */
export const wordsOf = (el: Element) => (el instanceof HTMLInputElement ? el.labels?.[0] : el)?.textContent;

/** How a screen reader names an agent's choice: its label first, then what the agent says of it. */
export const said = (choice: string) => {
  const label = choiceParts(choice).label.replaceAll('`', '');
  return new RegExp(`^${label.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: |$)`);
};

/** The words of a tab of the panel, without the count that follows them. */
export const tabLabel = (tab: Element) => {
  const name = tab.querySelector('.nd-document-tab-name');
  return (name?.querySelector('.nd-hidden') ?? name)?.textContent;
};

/** What a tip says of a control while the mouse is on it. */
export async function tipOf(user: Pick<User, 'hover' | 'unhover'>, control: Element) {
  await user.hover(control);
  const words = (await screen.findByRole('tooltip')).textContent;
  await user.unhover();
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  return words;
}

export function renderApp(hash = '', strict = false) {
  if (hash) history.replaceState(null, '', `/${hash}`);
  // As a page just loaded.
  clearKept();
  forgetFiles();
  const mock = install();
  // Under a stopped clock (clock.ts) its presses move the clock themselves.
  const setup = () =>
    withMouse(userEvent.setup({ advanceTimers: (ms) => void (vi.isFakeTimers() && vi.advanceTimersByTime(ms)) }));
  const view = render(
    strict ? (
      <StrictMode>
        <UamApp />
      </StrictMode>
    ) : (
      <UamApp />
    ),
  );
  return { user: withEyes(setup()), /** Presses before it could read what came. */ hasty: setup(), mock, ...view };
}

/** The mock with every ended Thread unread, as after a night with no page open. Call before renderApp; restoreAllMocks undoes it. */
export function seedUnread() {
  const state = data.seed();
  for (const t of state.tasks) if (['completed', 'failed', 'interrupted'].includes(t.state)) t.unread = true;
  vi.spyOn(data, 'seed').mockReturnValue(state);
}

export type User = ReturnType<typeof renderApp>['user'];

/** A Thread's row in the sidebar or the search: the button that opens it. */
export const taskRow = (id: string, root: ParentNode = document) => onScreen(`[data-key="${id}"]`, root)[0] ?? null;

/** The box of a Thread's row, with its button and the small ones beside it (Settle, the card's arrow). */
export const threadRow = (id: string, root: ParentNode = document) => {
  const box = taskRow(id, root)?.parentElement;
  if (!box) throw new Error(`no row of ${id}`);
  return box;
};

/** The small buttons of a Thread's row in the sidebar. They come with the pointer. */
async function rowTools(user: User, id: string) {
  const nav = onScreen('nav')[0]!;
  await user.hover(taskRow(id, nav)!);
  return within(threadRow(id, nav));
}
export const rowAction = async (user: User, id: string, name: string | RegExp) =>
  (await rowTools(user, id)).findByRole('button', { name });
/** The names of all of them that can be pressed. */
export const rowActions = async (user: User, id: string) =>
  (await rowTools(user, id))
    .queryAllByRole('button')
    .filter((button) => !off(button))
    .map((button) => button.getAttribute('aria-label'));

/** The sidebar landmark once the first snapshot has listed the Projects. */
export async function sidebar() {
  // Home has a list of its own, so while the page finds out what it shows, one can take the place of the other.
  return waitFor(() => {
    const [el] = onScreen('nav[aria-label="Threads"]');
    expect(el).toBeDefined();
    const aside = within(el!);
    aside.getByRole('button', { name: /^Fix re-attach redraw regression/ });
    return aside;
  });
}

/** The one that is not behind a window. */
export const inFront = (role: string, name: string | RegExp) => {
  const [found, ...more] = screen.getAllByRole(role, { name }).filter((el) => !isBehind(el));
  if (!found || more.length) throw new Error(`${more.length + (found ? 1 : 0)} of ${role} ${name} in front`);
  return found;
};

/** Opens Home from the line above the list, and returns the page. */
export async function openHome(user: User) {
  await user.click((await sidebar()).getByRole('button', { name: 'Home' }));
  await waitFor(() => expect(onScreen('nav[data-view][aria-label="Threads"]')).toHaveLength(1));
  return sidebar();
}

/** Goes to the search: from another view it opens over it; on Home its field is always there. Its results are the list of `page`. */
export async function openSearch(user: User) {
  const side = await sidebar();
  await user.click(side.queryByRole('searchbox') ?? side.getByRole('button', { name: 'Search threads' }));
  const box = await screen.findByRole('searchbox', { name: 'Search threads' });
  return { box, page: within(box.closest<HTMLElement>('nav')!) };
}

/** The rows of one section of the list on Home, for example "In conversations" of a search. */
export function sectionRows(name: string) {
  const items = onScreen('nav[data-view][aria-label="Threads"] .nd-items-list > li');
  const from = items.findIndex(
    (li) => li.matches('.nd-items-head') && li.querySelector('.nd-items-title')?.firstChild?.textContent === name,
  );
  if (from < 0) return [];
  const to = items.findIndex((li, i) => i > from && li.matches('.nd-items-head'));
  return items.slice(from + 1, to < 0 ? undefined : to).map((li) => li.querySelector<HTMLElement>('[data-key]')!);
}

/** The projects of the list, with what stands beside each: from the menu above the title of Home. */
export async function openProjects(user: User) {
  const button = (await openHome(user)).getByRole('button', { name: /^Projects: / });
  await user.click(button);
  return within(await screen.findByRole('dialog', { name: 'Projects' }));
}

/** Renders the app on one Task and waits until its conversation and its message field, or the form of a request in the place of that, are on screen. */
export async function openTask(id: string) {
  const rendered = renderApp(`#task=${id}`);
  await waitFor(() => expect(document.querySelector('section[aria-label="Conversation"]')).not.toBeNull());
  await waitFor(() =>
    expect(composer() ? !composer().disabled : !!document.querySelector('[data-request]')).toBe(true),
  );
  return rendered;
}

/**
 * A desktop wide enough for the work column beside the conversation (and side panels in its place); the default
 * 1024px window shows the count line and opens the column as a sheet. setup.ts restores the default after each test.
 */
export function wide(width = 1440, height = 900) {
  // happy-dom keeps a width a test once set on `window` over its viewport's, so both are set.
  Object.assign(window, { innerWidth: width, innerHeight: height });
  (
    window as unknown as { happyDOM: { setViewport: (v: { width: number; height: number }) => void } }
  ).happyDOM.setViewport({
    width,
    height,
  });
}

/** The work column beside the conversation (`wide`), or its sheet once the count line opened it. */
export const workColumn = () =>
  within(
    document.querySelector<HTMLElement>('[data-work-column]') ??
      (() => {
        throw new Error('no work column on screen');
      })(),
  );

/** What the button of each section says in the count line: how many, of what, then what the press does. The live head has the todos while a turn runs. */
export const COUNT = {
  todos: /^(Todos: \d+ of \d+|\d+ of \d+ todos\. Show them)$/,
  agents: /^\d+ agents?\b.*\. Show them$/,
  threads: /^\d+ threads?\b.*\. Show them$/,
  commands: /^\d+ commands?\b.*\. Show them$/,
  changes: /^\d+ files?\b.*\. Show them$/,
  links: /^Links\. Show them$/,
};
const anyCount = (label: string) => Object.values(COUNT).some((count) => count.test(label));

/**
 * Opens Changes from the work column's head (`name`): the column beside the conversation when `wide`, else the
 * column's sheet that the count line opens.
 */
export async function openChanges(user: User, name: RegExp = /^Changes .*Show them$/) {
  const first = await screen.findByRole('button', {
    name: (label) => name.test(label) || COUNT.changes.test(label),
  });
  await user.click(first);
  // The count line's opened the column's sheet: its head is there now.
  if (first.id === 'changes-link') await user.click(await screen.findByRole('button', { name }));
}

/** Picks `item` in the Thread's actions menu, which also reaches Changes, and the pages that no work column holds. */
export async function openFromMenu(user: User, item: string | RegExp) {
  // The counts in it come with their answers.
  await user.click(await (await openMenu(user, 'Thread actions')).findByRole('menuitem', { name: item }));
}

/** Opens the work column's sheet from the count line at `section` (the default 1024px window cannot show it beside the conversation). */
export async function openWork(user: User, section?: keyof typeof COUNT) {
  await user.click((await screen.findAllByRole('button', { name: section ? COUNT[section] : anyCount }))[0]);
  return within(await waitFor(() => document.querySelector<HTMLElement>('[data-work-column]')!));
}

/** Opens a row of the work column beside the conversation; a panel that holds its place gives way to the column first. */
export async function openFromColumn(user: User, name: string | RegExp) {
  const column = await screen.findByRole('button', { name: 'Work column' });
  if (column.getAttribute('aria-expanded') !== 'true') await user.click(column);
  await user.click(workColumn().getByRole('button', { name }));
}

/** Opens a changed file whole in the viewer, from the menu at its head in Changes. */
export async function openWhole(user: User, path: string) {
  await user.click((await openMenu(user, `Actions for ${path}`)).getByRole('menuitem', { name: 'Open file' }));
}

/** The composer's message box (a combobox while the `/`, `$` or `@` picker is open). */
export const composer = () => {
  const field = document.getElementById('composer-text') as HTMLTextAreaElement;
  // It keeps the draft while something else has its place, and nobody sees it.
  return field?.checkVisibility() ? field : (null as unknown as HTMLTextAreaElement);
};

/** A request that just came takes no answer: waits until it does. */
export const readIt = () =>
  act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(ARRIVAL_GUARD_MS);
    else await new Promise<void>((resolve) => setTimeout(resolve, ARRIVAL_GUARD_MS));
  });

/** The transcript's log region. */
export const log = () =>
  within(
    document.querySelector<HTMLElement>('section[aria-label="Conversation"]') ??
      screen.getByRole('region', { name: 'Conversation' }),
  );

/** What the head of each section that has a page says that it does. */
const PAGE_HEAD = {
  Agents: /(Show every agent|Show the Fusion steps)$/,
  Commands: /Show every command$/,
  Todos: /^(Todos|Plan) .*Show every todo$/,
};

/** Opens a page of the work column from the head of its section and returns it. In a narrow window the count line opens the column first. */
export async function openPage(user: User, name: keyof typeof PAGE_HEAD) {
  const [head, counted] = [PAGE_HEAD[name], COUNT[name.toLowerCase() as keyof typeof COUNT]];
  await screen.findAllByRole('button', { name: (label) => head.test(label) || counted.test(label) });
  if (!screen.queryByRole('button', { name: head })) await user.click(screen.getByRole('button', { name: counted }));
  await user.click(await screen.findByRole('button', { name: head }));
  // The code of the pages comes with the first one.
  return waitFor(() => {
    const page = screen.getByRole('region', { name });
    expect(page.textContent).not.toContain('Loading the page');
    return within(page);
  });
}

/** Opens a menu from its trigger and returns the menu. */
export async function openMenu(user: User, trigger: string | RegExp) {
  const button = await screen.findByRole('button', { name: trigger });
  // A menu that just closed finishes its exit first; a press during it would not reopen it.
  await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  await user.click(button);
  const el = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="menu"]');
    expect(found).not.toBeNull();
    return found!;
  });
  return within(el);
}

/**
 * Opens the submenu that `row` of the open menu leads to, with the arrow key, and returns it: without a layout the
 * pointer that leaves the row on its way into the submenu closes it here. The browser cases use the mouse.
 */
export async function openSubmenu(user: User, row: string) {
  const menus = () => [...document.querySelectorAll<HTMLElement>('[role="menu"]')];
  const trigger = within(menus()[0]).getByRole('menuitem', { name: row });
  act(() => trigger.focus());
  await user.keyboard('{ArrowRight}');
  const menu = await waitFor(() => {
    expect(menus()).toHaveLength(2);
    expect(menus()[1].contains(document.activeElement)).toBe(true);
    return menus()[1];
  });
  return within(menu);
}

/**
 * Presses Enter on a row that is a link (an address that opens in a new tab), and says where the browser would go.
 */
export async function follow(user: User, link: HTMLElement) {
  let went: { href: string | null; target: string | null; rel: string | null } | undefined;
  const keep = (event: Event) => {
    const anchor = (event.target as Element).closest('a');
    if (!anchor) return;
    went = {
      href: anchor.getAttribute('href'),
      target: anchor.getAttribute('target'),
      rel: anchor.getAttribute('rel'),
    };
    event.preventDefault();
  };
  window.addEventListener('click', keep);
  act(() => link.focus());
  await user.keyboard('{Enter}');
  window.removeEventListener('click', keep);
  return went;
}

/** Picks `item` in the submenu `row` of the Thread's actions menu, and waits until it has run: once the menus are gone. */
export async function pickInSubmenu(user: User, row: string, item: string | RegExp) {
  await openMenu(user, 'Thread actions');
  const entry = (await openSubmenu(user, row)).getByRole('menuitem', { name: item });
  let went: Awaited<ReturnType<typeof follow>>;
  if (entry instanceof HTMLAnchorElement) went = await follow(user, entry);
  else {
    act(() => entry.focus());
    await user.keyboard('{Enter}');
  }
  await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  return went;
}

/** Starts the open Thread's rename from its header and presses Suggest a title at the field's end. */
export async function suggestTitle(user: User) {
  await user.click(await screen.findByRole('button', { name: 'Rename thread' }));
  await user.click(await screen.findByRole('button', { name: 'Suggest a title' }));
}

/** Opens the page of the Project `name` over the view that is open, from the search. */
export async function editProject(user: User, name: string) {
  const { box, page } = await openSearch(user);
  await user.type(box, name);
  await user.click(await page.findByRole('button', { name: `Settings: ${name}` }));
  return within(await screen.findByRole('region', { name: 'Edit project' }));
}

/** The page that adds a Project. */
export const addPage = async () => within(await screen.findByRole('region', { name: 'Add a project' }));

/** Picks a radio item in a menu (radio items keep the menu open), then closes the menu with Escape. */
export async function choose(user: User, trigger: string | RegExp, item: string | RegExp) {
  const menu = await openMenu(user, trigger);
  await user.click(await menu.findByRole('menuitemradio', { name: item }));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
}

/**
 * The composer's one button for the model, its effort and the permissions, as soon as it says `name`. Without a style
 * sheet each of its parts is a word of its own, so the comma would stand apart.
 */
export const modelButton = (name: string | RegExp = /, Permissions: /) =>
  screen.findByRole('button', {
    name: (said, el) => {
      const words = said.replaceAll(' ,', ',');
      return el.id === 'composer-model' && (typeof name === 'string' ? words === name : name.test(words));
    },
  });

/** Opens the menu of the model and the permissions; it stays open for more than one choice. */
export async function openModels(user: User) {
  await user.click(await modelButton());
  return within(await screen.findByRole('dialog', { name: 'Model and permissions' }));
}
export async function closeModels(user: User) {
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Model and permissions' })).toBeNull());
}
/** Chooses in the open menu: a model or an effort by its option, a permission by its radio. */
export async function chooseModel(user: User, name: string | RegExp) {
  await user.click(await (await openModels(user)).findByRole('option', { name }));
  await closeModels(user);
}
export async function choosePermission(user: User, name: string) {
  await user.click((await openModels(user)).getByRole('radio', { name }));
  await closeModels(user);
}

/** Focuses a field and pastes plain text into it when individual keystrokes are not under test. */
export async function fill(user: User, el: HTMLElement, text: string) {
  await user.click(el);
  await user.paste(text);
}

/** Opens a page of the conversation from the buttons on the composer's row, and returns it. */
async function openFromField(user: User, id: string, name: string) {
  await user.click(await waitFor(() => document.getElementById(id)!));
  // The code of the pages comes with the first one.
  return waitFor(() => {
    const page = screen.getByRole('region', { name });
    expect(page.textContent).not.toContain('Loading the page');
    return within(page);
  });
}
/** "Context and usage", from the ring. */
export const openUsage = (user: User) => openFromField(user, 'composer-context', 'Context and usage');
/** "Agent and MCP servers", from "…". */
export const openSetup = (user: User) => openFromField(user, 'composer-setup', 'Agent and MCP servers');

/** Closes the conversation from the page "Agent and MCP servers", and confirms. */
export async function closeConversation(user: User) {
  await user.click((await openSetup(user)).getByRole('button', { name: 'Close conversation…' }));
  const confirm = await screen.findByRole('alertdialog', { name: 'Close this conversation?' });
  await user.click(within(confirm).getByRole('button', { name: 'Close conversation' }));
  await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
}

/** Opens the menu of a new Thread's agent, style, skills and budget. */
export async function openStartAgent(user: User) {
  await user.click(screen.getByRole('button', { name: /^Agent: / }));
  return within(await screen.findByRole('dialog', { name: 'Agent, style, skills and budget' }));
}

/** Saves a budget of `credits` AI credits from the form in `from`, else on the page "Context and usage"; returns the Budget region. */
export async function setBudget(user: User, credits: string, from?: ReturnType<typeof within>) {
  const panel = from ?? (await openUsage(user));
  const budget = within(panel.getByRole('region', { name: 'Budget' }));
  await user.click(budget.getByRole('button', { name: 'Set a budget' }));
  await user.type(budget.getByLabelText('Stop after'), credits);
  await user.click(budget.getByRole('button', { name: 'Set budget' }));
  return budget;
}

/** Picks an option of a native select by its name, as the browser's own list does. */
export const pickOption = (user: ReturnType<typeof userEvent.setup>, select: HTMLElement, name: string | RegExp) =>
  user.selectOptions(select, within(select).getByRole('option', { name }));
/** The words of the option that a native select shows. */
export const shown = (select: HTMLElement) => (select as HTMLSelectElement).selectedOptions[0]?.textContent ?? '';
/** The words of the options that a native select offers. */
export const offered = (select: HTMLElement) =>
  within(select)
    .queryAllByRole('option')
    .map((o) => o.textContent);

/** The live line of the Thread: it stands over the message field, outside the conversation. */
export const liveLines = () => [...document.querySelectorAll<HTMLElement>('[data-live-line], .nd-live')];
/** Its button, which opens the steps so far at the end of the conversation. */
export const stepsSoFar = (timeout = 4000) =>
  waitFor(
    () => {
      const line = liveLines().flatMap((live) => within(live).queryAllByRole('button', { expanded: false }))[0];
      expect(line).toBeTruthy();
      return line;
    },
    { timeout },
  );

/** The Project of the page of a new Thread, null while another page shows: a Thread that just started has the same title. */
export function newThreadIn(): string | null {
  if (!screen.queryByRole('region', { name: 'Project' })) return null;
  const title = [...document.querySelectorAll('h1')].find((h) => h.textContent === 'New thread');
  return title?.previousElementSibling?.textContent ?? null;
}
/** Waits for the page of a new Thread in `project`. */
export const findNewThread = (project: string) => waitFor(() => expect(newThreadIn()).toBe(project), { timeout: 4000 });
/** A row of the projects on the page of a new Thread. */
export const projectRow = async (name: RegExp) =>
  within(await screen.findByRole('region', { name: 'Project' })).getByRole('button', { name });
