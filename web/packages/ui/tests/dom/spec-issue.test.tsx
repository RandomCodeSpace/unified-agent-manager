// From issue (rsg f2 A): a first Spec Kit or OpenSpec step started from a GitLab issue. The row's button and field,
// the issue in the composer, the sent turn and the Thread's record, the setup dialog's field and the Settings switch,
// driven through the mock (src/mock/spec.ts; `issues=1` signs glab in).
import { render, screen, waitFor, within } from '@testing-library/react';
import { UamApp } from '@uam/ui';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { composer, fill, log, renderApp, wide } from './render';

afterEach(() => vi.restoreAllMocks());

async function openSpec(hash: string, scenario: string, query = '&issues=1') {
  history.replaceState(null, '', `/?spec=${scenario}${query}${hash}`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  return rendered;
}

const row = async (name: 'Spec tools' | 'Spec steps') => within(await screen.findByRole('group', { name }));
const prompts = (mock: ReturnType<typeof renderApp>['mock']) =>
  mock.received.filter((r) => r.route === 'prompt').map((r) => String(r.body.text));
const URL_128 = 'https://git.corp.example/finance/ledger-app/-/issues/128';

/** Takes the offer on Thread t3 and waits for the first step's row. */
async function startRow(query?: string) {
  const rendered = await openSpec('#task=t3', 'offer', query);
  await rendered.user.click((await row('Spec tools')).getByRole('button', { name: 'Use Spec Kit' }));
  return { ...rendered, steps: await row('Spec steps') };
}

/** Opens the field and reads `ref`. */
async function read(user: ReturnType<typeof renderApp>['user'], ref: string) {
  const steps = await row('Spec steps');
  if (!steps.queryByRole('textbox', { name: 'GitLab issue number or address' }))
    await user.click(await steps.findByRole('button', { name: 'From issue' }));
  const field = steps.getByRole('textbox', { name: 'GitLab issue number or address' });
  await user.clear(field);
  await user.type(field, ref);
  await user.click(steps.getByRole('button', { name: 'Read issue' }));
}

describe('From issue on the first step', () => {
  test('the issue goes into the turn as quoted data with the notes; the Thread keeps "From issue #128"', async () => {
    // The issue is a row of the work column, beside the conversation on a wide screen.
    wide();
    const record = vi.spyOn(api, 'specAction');
    const { user, mock, steps } = await startRow();
    await user.click(await steps.findByRole('button', { name: 'From issue' }));
    expect((await row('Spec steps')).getByText(/· from a GitLab issue/)).toBeTruthy();

    // Errors show in the row, as SpecRow's do.
    await read(user, '#1280');
    expect((await row('Spec steps')).getByRole('alert').textContent).toBe('No issue #1280 in finance/ledger-app.');
    await read(user, '#77');
    expect((await row('Spec steps')).getByRole('alert').textContent).toBe(
      'The glab account for git.corp.example cannot see issue #77.',
    );
    await read(user, 'https://git.corp.example/finance/other/-/issues/1');
    expect((await row('Spec steps')).getByRole('alert').textContent).toMatch(
      /^That issue is not in finance\/ledger-app/,
    );

    await read(user, URL_128);
    const card = within(await screen.findByRole('region', { name: 'GitLab issue #128' }));
    expect(card.getByText('Export the monthly report as CSV')).toBeTruthy();
    expect(card.getByText('Open')).toBeTruthy();
    expect(card.getByText('reports')).toBeTruthy();
    expect(card.getByText(/date range, a column picker/)).toBeTruthy();
    expect(card.queryByText(/This issue is closed/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    await fill(user, composer(), 'Keep it to one CSV file.');
    await user.click((await row('Spec steps')).getByRole('button', { name: 'Run Specify with #128' }));
    await waitFor(() => expect(prompts(mock)).toHaveLength(1));
    const [turn] = prompts(mock);
    expect(turn.startsWith('/speckit-specify Start from GitLab issue #128, quoted below.')).toBe(true);
    expect(turn).toContain(`## GitLab issue #128\n${URL_128}\nState: open`);
    expect(turn).toContain('> Title: Export the monthly report as CSV');
    expect(turn.endsWith('Notes from the owner:\nKeep it to one CSV file.')).toBe(true);
    await waitFor(() =>
      expect(record).toHaveBeenCalledWith('t3', { action: 'issue', issue: { iid: 128, url: URL_128 } }),
    );

    // The bubble: the step's badge, "From issue #128" and what went in; the header keeps the link.
    expect(
      await log().findByText(/Issue #128 title, labels and description went in as quoted data, then your notes/),
    ).toBeTruthy();
    await waitFor(() => {
      const found = screen.getAllByRole('link', { name: 'From GitLab issue #128, opens on GitLab' });
      expect(found.length).toBeGreaterThanOrEqual(2);
    });
    const links = screen.getAllByRole('link', { name: 'From GitLab issue #128, opens on GitLab' });
    expect(links.every((a) => a.getAttribute('href') === URL_128)).toBe(true);
    expect(screen.queryByRole('region', { name: 'GitLab issue #128' })).toBeNull();
  }, 30_000);

  test('a closed issue warns and still starts; the X takes it off', async () => {
    const { user } = await startRow();
    await read(user, '#130');
    const card = within(await screen.findByRole('region', { name: 'GitLab issue #130' }));
    expect(card.getByText('Closed')).toBeTruthy();
    expect(card.getByText('This issue is closed. You can still start from it.')).toBeTruthy();
    expect((await row('Spec steps')).getByRole('button', { name: 'Run Specify with #130' })).toBeTruthy();
    await user.click(card.getByRole('button', { name: 'Remove issue #130' }));
    expect(screen.queryByRole('region', { name: 'GitLab issue #130' })).toBeNull();
    expect((await row('Spec steps')).getByRole('button', { name: 'Run Specify' })).toBeTruthy();
  });

  test('glab signed out: no From issue and no reason', async () => {
    const status = vi.spyOn(api, 'specIssueStatus').mockResolvedValue({ available: false });
    const { steps } = await startRow();
    await waitFor(() => expect(status).toHaveBeenCalledWith('p1', expect.anything()));
    expect(steps.queryByRole('button', { name: 'From issue' })).toBeNull();
    expect(steps.queryByText(/glab/)).toBeNull();
  });

  test('the switch off: glab is not asked and nothing shows', async () => {
    const status = vi.spyOn(api, 'specIssueStatus');
    const { steps } = await startRow('');
    expect(steps.getByRole('button', { name: 'Run Specify' })).toBeTruthy();
    expect(steps.queryByRole('button', { name: 'From issue' })).toBeNull();
    expect(status).not.toHaveBeenCalled();
  });

  test('a draft sends the issue turn as its first message and records the issue on the new Thread', async () => {
    const record = vi.spyOn(api, 'specAction');
    const { user, mock } = await openSpec('#new=p1', 'offer');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Use Spec Kit' }));
    await waitFor(() => expect(composer().placeholder).toBe('Describe the feature, or start from a GitLab issue'));
    await read(user, '128');
    await screen.findByRole('region', { name: 'GitLab issue #128' });
    expect(composer().placeholder).toBe('Add notes for Specify (optional)');
    await user.click((await row('Spec steps')).getByRole('button', { name: 'Run Specify with #128' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    const id = window.location.hash.slice('#task='.length);
    expect(prompts(mock)[0]).toMatch(/^\/speckit-specify Start from GitLab issue #128, quoted below\./);
    expect(prompts(mock)[0]).not.toContain('Notes from the owner');
    expect(mock.received.find((r) => r.route === 'prompt')!.body.spec_step).toBe(true);
    await waitFor(() =>
      expect(record).toHaveBeenCalledWith(id, { action: 'issue', issue: { iid: 128, url: URL_128 } }),
    );
    expect(record).toHaveBeenCalledWith(id, { action: 'accept' });
  });
});

describe('From issue with step agents', () => {
  test('Specify with an issue goes as a step: the mapped agent line follows it', async () => {
    const { user, mock } = await startRow();
    await api.updateWebSettings({ sdd_step_agents: true, sdd_step_agent_map: { 'speckit.specify': 'reviewer' } });
    await read(user, '#128');
    await screen.findByRole('region', { name: 'GitLab issue #128' });
    await fill(user, composer(), 'Keep it to one CSV file.');
    await user.click((await row('Spec steps')).getByRole('button', { name: 'Run Specify with #128' }));
    await waitFor(() => expect(prompts(mock)).toHaveLength(1));
    const sent = mock.received.filter((r) => r.route === 'prompt').at(-1)!.body;
    expect(sent.spec_step).toBe(true);
    expect(String(sent.text)).toMatch(/^\/speckit-specify Start from GitLab issue #128/);
    // The bubble keeps the issue's chip and notes, and shows the agent line under them, not inside the notes.
    expect(
      await log().findByText(/went in as quoted data, then your notes: "Keep it to one CSV file\."$/),
    ).toBeTruthy();
    const line = (_: string, el: Element | null) =>
      el?.tagName === 'SPAN' && el.textContent === 'Use the reviewer agent for this step.';
    expect(await log().findAllByText(line)).not.toHaveLength(0);
  }, 30_000);
});

describe('From issue in the setup dialog', () => {
  test('Constitution still runs first; the issue waits on the new Thread and goes with Specify', async () => {
    // The issue is a row of the work column, beside the conversation on a wide screen.
    wide();
    const record = vi.spyOn(api, 'specAction');
    const { user, mock } = await openSpec('#new=p1', 'setup');
    await user.click(await screen.findByRole('button', { name: 'Set up Spec Kit…' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'From a GitLab issue' }));
    await user.type(dialog.getByRole('textbox', { name: 'GitLab issue number or address' }), '#128');
    await user.click(dialog.getByRole('button', { name: 'Read issue' }));
    await dialog.findByRole('region', { name: 'GitLab issue #128' });
    // The step the owner set up stays first, with its own text; the issue is not its input.
    expect(dialog.getByText('Spec Kit · Constitution')).toBeTruthy();
    expect(dialog.queryByText('Spec Kit · Specify')).toBeNull();
    expect(dialog.getByText('Issue #128 goes with Specify, after Constitution')).toBeTruthy();
    expect(dialog.getByText(/^Sends \/speckit-constitution /)).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    const id = window.location.hash.slice('#task='.length);
    expect(prompts(mock)).toHaveLength(1);
    expect(prompts(mock)[0]).toMatch(/^\/speckit-constitution(\s|$)/);
    expect(prompts(mock)[0]).not.toContain('GitLab issue');
    await waitFor(() =>
      expect(record).toHaveBeenCalledWith(id, { action: 'issue', issue: { iid: 128, url: URL_128 } }),
    );
    // The new Thread keeps "From issue #128" before Specify ran.
    expect(await screen.findByRole('link', { name: 'From GitLab issue #128, opens on GitLab' })).toBeTruthy();
  }, 30_000);

  test('a Thread whose record names an issue shows it at Specify, and Run Specify with #128 sends it', async () => {
    // After Constitution: the record keeps #128 and the next step is Specify, waiting.
    const spec = api.spec.bind(api);
    vi.spyOn(api, 'spec').mockImplementation(async (id, signal) => {
      const st = await spec(id, signal);
      return {
        ...st,
        ...(st.thread && { thread: { ...st.thread, issue: { iid: 128, url: URL_128 } } }),
        ...(st.feature && { feature: { ...st.feature, running: false } }),
      };
    });
    const { user, mock } = await openSpec('#task=t3', 'specify');
    const card = within(await screen.findByRole('region', { name: 'GitLab issue #128' }, { timeout: 8000 }));
    expect(card.getByText('Export the monthly report as CSV')).toBeTruthy();
    await user.click((await row('Spec steps')).getByRole('button', { name: /with #128$/ }));
    await waitFor(() => expect(prompts(mock)).toHaveLength(1));
    expect(prompts(mock)[0]).toMatch(/^\/speckit-specify Start from GitLab issue #128, quoted below\./);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'GitLab issue #128' })).toBeNull());
  }, 30_000);
});

/** Thread t3 at Specify, waiting, with #128 recorded before Specify ran, as after a setup's Constitution; then a reload. */
async function recordedAtSpecify() {
  const spec = api.spec.bind(api);
  vi.spyOn(api, 'spec').mockImplementation(async (id, signal) => {
    const st = await spec(id, signal);
    return st.feature ? { ...st, feature: { ...st.feature, running: false } } : st;
  });
  const rendered = await openSpec('#task=t3', 'specify');
  await api.specAction('t3', { action: 'issue', issue: { iid: 128, url: URL_128 } });
  const reload = async () => {
    rendered.unmount();
    render(<UamApp />);
    await waitFor(() => expect(composer()?.disabled).toBe(false));
    return row('Spec steps');
  };
  await reload();
  await screen.findByRole('region', { name: 'GitLab issue #128' }, { timeout: 8000 });
  return { ...rendered, reload };
}

describe('X on a recorded issue', () => {
  test('takes the record off: a reload neither shows the issue nor sends it', async () => {
    const action = vi.spyOn(api, 'specAction');
    const { user, mock, reload } = await recordedAtSpecify();
    await user.click(screen.getByRole('button', { name: 'Remove issue #128' }));
    await waitFor(() => expect(action).toHaveBeenCalledWith('t3', { action: 'clear_issue' }));
    expect(screen.queryByRole('region', { name: 'GitLab issue #128' })).toBeNull();

    const steps = await reload();
    expect(await steps.findByRole('button', { name: 'From issue' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'GitLab issue #128' })).toBeNull();
    await user.click(steps.getByRole('button', { name: 'Run Specify' }));
    await waitFor(() => expect(prompts(mock)).toHaveLength(1));
    expect(prompts(mock)[0]).not.toContain('GitLab issue');
  }, 30_000);

  test('then Specify: the header and the step show no "From issue"', async () => {
    // The issue is a row of the work column, beside the conversation on a wide screen.
    wide();
    const { user, mock } = await recordedAtSpecify();
    expect(screen.getAllByRole('link', { name: 'From GitLab issue #128, opens on GitLab' }).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Remove issue #128' }));
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'From GitLab issue #128, opens on GitLab' })).toBeNull(),
    );
    await user.click((await row('Spec steps')).getByRole('button', { name: 'Run Specify' }));
    await waitFor(() => expect(prompts(mock)).toHaveLength(1));
    expect(prompts(mock)[0]).toBe('/speckit-specify');
    expect(screen.queryByRole('link', { name: /From GitLab issue/ })).toBeNull();
  }, 30_000);
});

describe('Settings → SDD', () => {
  test('Start specs from GitLab issues is off by default and saves', async () => {
    const save = vi.spyOn(api, 'updateWebSettings');
    history.replaceState(null, '', '/?spec=setup-org#settings');
    onTestFinished(() => history.replaceState(null, '', '/'));
    const { user } = renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Settings' }, { timeout: 15_000 });
    await user.click(await screen.findByRole('button', { name: 'SDD', exact: true }));
    const toggle = await screen.findByRole('switch', { name: 'Start specs from GitLab issues' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/never lists or searches issues/)).toBeTruthy();
    await user.click(toggle);
    await waitFor(() => expect(save).toHaveBeenCalledWith({ sdd_gitlab_issues: true }));
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
  }, 30_000);
});
