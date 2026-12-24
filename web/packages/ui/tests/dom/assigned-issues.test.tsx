// The issues of a GitLab Project on the new thread page: the ones assigned to the account in all projects, the
// repository's, and the one that a link names. Driven through the mock (src/mock/issues.ts); notes-site is on GitLab.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as data from '../../src/mock/data';
import { composer, fill, pickInSubmenu, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

async function openPage(project = 'p3', seed = data.seed()) {
  vi.spyOn(data, 'seed').mockReturnValue(seed);
  history.replaceState(null, '', `/?openissues=1#new=${project}`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  return rendered;
}

const LINK = 'https://gitlab.example.com/shop/warehouse/-/issues/57';
const list = async () => within(await screen.findByRole('region', { name: 'Issues' }));
const box = async (name: RegExp) => (await list()).findByRole('checkbox', { name });
const field = async () =>
  (await list()).getByRole<HTMLInputElement>('searchbox', { name: 'Find, or paste an issue link' });
const boxes = () => screen.queryAllByRole('checkbox').map((b) => b.getAttribute('aria-label'));
const isTicked = (b: HTMLElement) => b.getAttribute('aria-checked') === 'true';

describe('the two lists', () => {
  test('Assigned to me is first and names each issue’s own project; a list is read only when it shows', async () => {
    const read = vi.spyOn(api, 'openIssues');
    const { user } = await openPage();
    await box(/^shop\/checkout#214 Show the delivery date/);
    const issues = await list();
    const which = within(issues.getByRole('radiogroup', { name: 'Which issues' }));
    expect(isTicked(which.getByRole('radio', { name: 'Assigned to me' }))).toBe(true);
    expect(issues.getAllByRole('listitem')).toHaveLength(9);
    // Groups in groups: the end of the path tells the projects apart, and the whole of it is the title.
    expect(issues.getByText('…/identity/accounts').getAttribute('title')).toBe('platform/identity/accounts');
    expect(issues.getAllByRole('link', { name: '#214' })[0].getAttribute('href')).toBe(
      'https://gitlab.example.com/shop/checkout/-/issues/214',
    );
    expect(read.mock.calls.map(([id, , assigned]) => [id, assigned])).toEqual([['p3', true]]);

    await user.click(which.getByRole('radio', { name: 'This project' }));
    await box(/^#12 Broken links on the archive page/);
    expect(boxes()).toEqual(['#12 Broken links on the archive page', '#9 Add a feed']);
    expect(read.mock.calls.map(([id, , assigned]) => [id, assigned])).toEqual([
      ['p3', true],
      ['p3', false],
    ]);
  });

  test('a Project without a known address shows nothing of GitLab until the service answers', async () => {
    const seed = data.seed();
    delete seed.projects.find((p) => p.id === 'p3')?.web_url;
    let answer: (a: Awaited<ReturnType<typeof api.openIssues>>) => void = () => {};
    vi.spyOn(api, 'openIssues').mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await openPage('p3', seed);
    const issues = within(await screen.findByRole('region', { name: 'Open issues' }));
    expect(issues.queryByRole('radiogroup')).toBeNull();
    expect(issues.queryByRole('searchbox')).toBeNull();
    answer({ host: 'gitlab', issues: [] });
    expect((await list()).getByRole('radiogroup', { name: 'Which issues' })).toBeTruthy();
  });

  test('a GitHub Project has its one list as before', async () => {
    await openPage('p1');
    const issues = within(await screen.findByRole('region', { name: 'Open issues' }));
    await issues.findByRole('checkbox', { name: /^#412 / });
    expect(issues.queryByRole('radiogroup')).toBeNull();
    expect(issues.getByRole('searchbox', { name: 'Find an issue' })).toBeTruthy();
  });

  test('says that nothing is assigned, and why a list was not read while the other one can be', async () => {
    const read = vi.spyOn(api, 'openIssues').mockResolvedValueOnce({ host: 'gitlab', issues: [] });
    const empty = await openPage();
    expect(await screen.findByText('No open issue is assigned to you.')).toBeTruthy();
    empty.unmount();
    read.mockRejectedValueOnce(new Error('GitLab could not be reached.'));
    const { user } = await openPage();
    expect(await screen.findByText('GitLab could not be reached.')).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'This project' }));
    await box(/^#12 /);
    await user.click(screen.getByRole('radio', { name: 'Assigned to me' }));
    await box(/^shop\/checkout#214 /);
    expect(screen.queryByText('GitLab could not be reached.')).toBeNull();
  });
});

describe('an issue of another project', () => {
  test('the same number in two projects is two issues, from the tick to the Thread', async () => {
    const read = vi.spyOn(api, 'readIssue');
    const create = vi.spyOn(api, 'createSession');
    const { user, mock } = await openPage();
    await user.click(await box(/^shop\/checkout#12 /));
    expect(isTicked(await box(/^web\/notes-site#12 /))).toBe(false);
    expect(screen.getByText('#12 is from shop/checkout. The work happens in notes-site.')).toBeTruthy();
    await fill(user, composer(), 'Do this story.');
    await user.click(screen.getByRole('button', { name: 'Start thread' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: /^Refund an order in two steps \(shop\/checkout#12\)/ }),
    ).toBeTruthy();
    expect(read.mock.calls[0]).toEqual(['p3', 12, 'Do this story.', 'shop/checkout']);
    expect(create.mock.calls[0][0].issue).toEqual({
      iid: 12,
      url: 'https://gitlab.example.com/shop/checkout/-/issues/12',
      project: 'shop/checkout',
    });
    await waitFor(() => expect(mock.received.filter((r) => r.route === 'prompt')).toHaveLength(1));
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await pickInSubmenu(user, 'Open on the web', 'Issue shop/checkout#12');
    expect(opened.mock.calls[0][0]).toBe('https://gitlab.example.com/shop/checkout/-/issues/12');

    // The list marks that one alone.
    window.location.hash = '#new=p3';
    const issues = await list();
    expect(await issues.findByRole('button', { name: 'In a thread, open shop/checkout#12' })).toBeTruthy();
    expect(issues.getAllByRole('button', { name: /^In a thread/ })).toHaveLength(1);
    expect(await box(/^web\/notes-site#12 /)).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /^shop\/checkout#12 / })).toBeNull();
  });

  test('several say where the work happens, and a tick that the page does not show is named', async () => {
    const { user } = await openPage();
    await user.click(await box(/^shop\/checkout#214 /));
    await user.click(await box(/^planning\/product#1031 /));
    expect(screen.getByText(/The stories are from other projects; the work happens in notes-site\./)).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'This project' }));
    await user.click(await box(/^#9 /));
    expect(screen.getByText(/Some stories are from other projects; the work happens in notes-site\./)).toBeTruthy();
    expect(screen.getByText(/Also ticked: shop\/checkout#214, planning\/product#1031\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start 3 threads' })).toBeTruthy();
  });
});

describe('the field', () => {
  test('words find in the list, by the project too', async () => {
    const find = vi.spyOn(api, 'findIssue');
    const { user } = await openPage();
    await box(/^shop\/checkout#214 /);
    await user.type(await field(), 'planning');
    expect(boxes()).toEqual([
      'planning/product#1031 As a reader, I want to save a post for later',
      'planning/product#1007 As a reader, I want to export my saved posts',
    ]);
    await user.clear(await field());
    await user.type(await field(), 'zzz');
    expect(screen.getByText('No issue matches “zzz”.')).toBeTruthy();
    expect(find).not.toHaveBeenCalled();
  });

  test('a link shows its issue ticked, for as long as the field names it', async () => {
    const find = vi.spyOn(api, 'findIssue');
    const { user } = await openPage();
    await user.click(await box(/^web\/notes-site#9 /));
    await user.click(await field());
    await user.paste(LINK);
    expect(isTicked(await box(/^shop\/warehouse#57 Print the packing list/))).toBe(true);
    expect(boxes()).toHaveLength(1);
    expect(screen.getByText('Found from the link. It is not assigned to you.').getAttribute('role')).toBe('status');
    expect(screen.getByText(/Also ticked: #9\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start 2 threads' })).toBeTruthy();
    expect(find.mock.calls.map(([id, ref]) => [id, ref])).toEqual([['p3', LINK]]);

    await user.clear(await field());
    expect(isTicked(await box(/^web\/notes-site#9 /))).toBe(true);
    expect(screen.getByRole('button', { name: 'Start thread' })).toBeTruthy();
    expect(screen.queryByText(/Also ticked/)).toBeNull();
    // One that the owner ticked stays so after the field named it.
    await user.type(await field(), 'web/notes-site#9');
    await waitFor(() => expect(boxes()).toEqual(['web/notes-site#9 Add a feed']));
    await user.clear(await field());
    expect(isTicked(await box(/^web\/notes-site#9 /))).toBe(true);
  });

  test('a message sent before the issue shows waits for it, and is not sent without it', async () => {
    const create = vi.spyOn(api, 'createSession');
    let answer: () => void = () => {};
    vi.spyOn(api, 'findIssue').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () =>
            resolve({ issue: { number: 57, title: 'Packing', url: LINK, project: 'shop/warehouse', other: true } });
        }),
    );
    const { user } = await openPage();
    await box(/^shop\/checkout#214 /);
    await fill(user, composer(), 'Do this story.');
    await user.click(await field());
    await user.paste(LINK);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/UAM still reads the issue\. Send again when it shows\./)).toBeTruthy();
    expect(composer().value).toBe('Do this story.');
    expect(create).not.toHaveBeenCalled();
    await waitFor(() => expect(api.findIssue).toHaveBeenCalled());
    answer();
    expect(isTicked(await box(/^shop\/warehouse#57 /))).toBe(true);
    expect(screen.getByRole('button', { name: 'Start thread' })).toBeTruthy();
  });

  test('is read once, when the typing ends, and can be unticked', async () => {
    const find = vi.spyOn(api, 'findIssue');
    const { user } = await openPage();
    await box(/^shop\/checkout#214 /);
    const input = await field();
    for (const value of ['shop/warehouse#5', 'shop/warehouse#57']) fireEvent.change(input, { target: { value } });
    const found = await box(/^shop\/warehouse#57 /);
    expect(find.mock.calls.map(([, ref]) => ref)).toEqual(['shop/warehouse#57']);
    expect(screen.getByText('It is not assigned to you.')).toBeTruthy();
    await user.click(found);
    expect(isTicked(found)).toBe(false);
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
  });

  test('is read again when the same text comes again, and the old answer does not show meanwhile', async () => {
    const find = vi.spyOn(api, 'findIssue').mockRejectedValueOnce(new Error('GitLab did not answer.'));
    const { user } = await openPage();
    await box(/^shop\/checkout#214 /);
    await user.click(await field());
    await user.paste(LINK);
    await screen.findByText('GitLab did not answer.');
    await user.clear(await field());
    await user.paste(LINK);
    expect(screen.queryByText('GitLab did not answer.')).toBeNull();
    expect(screen.getByText('Reading the issue…')).toBeTruthy();
    await box(/^shop\/warehouse#57 /);
    expect(find).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['https://git.other.example/a/b/-/issues/3', /The link is to git\.other\.example, but this Project is on gitlab/],
    ['https://gitlab.example.com/shop/warehouse/-/merge_requests/57', /This is not the link of an issue\./],
    ['shop/warehouse#50', /shop\/warehouse#50 is closed\./],
    ['#404', /GitLab shows no issue #404 to this account\./],
  ])('%s gets one sentence and no row', async (ref, words) => {
    const { user } = await openPage();
    await box(/^shop\/checkout#214 /);
    await user.click(await field());
    await user.paste(ref);
    expect(await screen.findByText(words)).toBeTruthy();
    expect(boxes()).toEqual([]);
    expect(screen.queryByText(/No issue matches/)).toBeNull();
  });
});
