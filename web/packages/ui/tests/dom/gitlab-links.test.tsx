// Each way a reply names something on the Thread's GitLab, and what the reader gets: the words, the address, and GitLab's mark.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { Markdown } from '../../src/components/common';
import { GitLabItemsContext } from '../../src/components/GitLabStrip';
import type { GitLabOrigin } from '../../src/lib/gitlabRefs';
import { withMouse } from './render';

const S = 'https://gitlab.example.com';
const own = { host: 'gitlab.example.com', path: 'shop/web/checkout', web_url: `${S}/shop/web/checkout` };
const P = `${S}/shop/web/checkout/-`;
const W = `${S}/shop/warehouse/-`;
const SHA = '8c41d2e7aa'.padEnd(40, '0');

afterEach(() => vi.restoreAllMocks());

/** The links of a reply: [words, address], with "plain" for one without GitLab's mark. */
function links(text: string, origin: GitLabOrigin = own) {
  const { container, unmount } = render(
    <GitLabItemsContext.Provider
      value={{
        sessionId: 'thread',
        origin,
        state: { supported: true, auto_investigate: false, can_investigate: false },
        update: vi.fn(),
      }}
    >
      <Markdown text={text} />
    </GitLabItemsContext.Provider>,
  );
  const found = [...container.querySelectorAll('a')].map((a) => [
    a.textContent,
    a.getAttribute('href'),
    ...(a.hasAttribute('data-gitlab-link') ? [] : ['plain']),
  ]);
  unmount();
  return found;
}

test.each<[string, string, string[][]]>([
  // Addresses in the own project.
  ['merge request', `${P}/merge_requests/12`, [['MR !12', `${P}/merge_requests/12`]]],
  ['to a comment', `See ${P}/issues/57#note_1.`, [['issue #57', `${P}/issues/57#note_1`]]],
  ['with a query', `${P}/work_items/57?tab=x`, [['Issue #57', `${P}/work_items/57?tab=x`]]],
  ['pipeline', `(${P}/pipelines/5)`, [['pipeline #5', `${P}/pipelines/5`]]],
  ['job with a line', `${P}/jobs/7#L12`, [['Job #7', `${P}/jobs/7#L12`]]],
  ['older address', `${S}/shop/web/checkout/issues/57`, [['Issue #57', `${S}/shop/web/checkout/issues/57`]]],
  [
    'in clear',
    `http://gitlab.example.com/shop/web/checkout/-/issues/57`,
    [['Issue #57', 'http://gitlab.example.com/shop/web/checkout/-/issues/57']],
  ],
  ['project', `${S}/shop/web/checkout`, [[`${S}/shop/web/checkout`, `${S}/shop/web/checkout`]]],
  ['commit', `[the fix](${P}/commit/${SHA})`, [['the fix', `${P}/commit/${SHA}`]]],
  ['branch', `[main](${P}/tree/feat/a)`, [['main', `${P}/tree/feat/a`]]],
  ['file with a line', `[a.go](${P}/blob/main/a.go#L12)`, [['a.go', `${P}/blob/main/a.go#L12`]]],
  ['release', `[v1](${P}/releases/v1.0.0)`, [['v1', `${P}/releases/v1.0.0`]]],
  ['tag', `[v1](${P}/tags/v1.0.0)`, [['v1', `${P}/tags/v1.0.0`]]],
  ['page of a merge request', `[diff](${P}/merge_requests/12/diffs)`, [['diff', `${P}/merge_requests/12/diffs`]]],
  // Addresses in another project of the same GitLab.
  ['other merge request', `${W}/merge_requests/12`, [['MR shop/warehouse!12', `${W}/merge_requests/12`]]],
  ['noun before another', `the issue ${W}/issues/57 is open`, [['issue shop/warehouse#57', `${W}/issues/57`]]],
  // Addresses elsewhere.
  [
    'another host',
    'https://git.other.example/a/b/-/issues/5',
    [['https://git.other.example/a/b/-/issues/5', 'https://git.other.example/a/b/-/issues/5', 'plain']],
  ],
  ['another port', `[x](${S}:3000/a/b)`, [['x', `${S}:3000/a/b`, 'plain']]],
  // Short names.
  [
    'short merge request',
    'Opened !12, then MR !13.',
    [
      ['!12', `${P}/merge_requests/12`],
      ['MR !13', `${P}/merge_requests/13`],
    ],
  ],
  [
    'issue, job and pipeline',
    'issue #57, job #7, pipeline #5',
    [
      ['issue #57', `${P}/issues/57`],
      ['job #7', `${P}/jobs/7`],
      ['pipeline #5', `${P}/pipelines/5`],
    ],
  ],
  ['a bare number is nobody’s', '#57', []],
  [
    'own full names',
    'shop/web/checkout!12 and shop/web/checkout#57',
    [
      ['shop/web/checkout!12', `${P}/merge_requests/12`],
      ['shop/web/checkout#57', `${P}/issues/57`],
    ],
  ],
  [
    'full name of another',
    'tools/ci!12 and shop/warehouse#57',
    [
      ['tools/ci!12', `${S}/tools/ci/-/merge_requests/12`],
      ['shop/warehouse#57', `${W}/issues/57`],
    ],
  ],
  ['a name that can be on GitHub', 'golang/go#57', []],
  ['own project', 'in shop/web/checkout', [['shop/web/checkout', `${S}/shop/web/checkout`]]],
  [
    'commits',
    `commit 8c41d2e and ${SHA}`,
    [
      ['commit 8c41d2e', `${P}/commit/8c41d2e`],
      [SHA, `${P}/commit/${SHA}`],
    ],
  ],
  // Places in a reply.
  [
    'table',
    `| A | B |\n|---|---|\n| MR !12 | ${W}/issues/57 |`,
    [
      ['MR !12', `${P}/merge_requests/12`],
      ['Issue shop/warehouse#57', `${W}/issues/57`],
    ],
  ],
  [
    'list',
    `- issue #57\n- ${P}/jobs/7`,
    [
      ['issue #57', `${P}/issues/57`],
      ['Job #7', `${P}/jobs/7`],
    ],
  ],
  ['address in code', `\`${P}/merge_requests/12\``, [['MR !12', `${P}/merge_requests/12`]]],
  ['full name in code', '`shop/warehouse#57` and `!12`', [['shop/warehouse#57', `${W}/issues/57`]]],
  ['code block', `\`\`\`\n${P}/issues/57 !12\n\`\`\``, []],
])('%s', (_, text, want) => {
  expect(links(text)).toEqual(want);
});

// A number alone is an item of the own project, but not when the text right beside it names another one.
test.each([
  'issue #57 in shop/warehouse is open',
  'issue #57 of the project `other/list`',
  'MR !12 in repo web/api',
  'issue #57 (shop/warehouse)',
  '**Issue #57** in shop/warehouse',
  'issue #56 and issue #57 in shop/warehouse',
  'shop/warehouse: issue #57',
  "shop/warehouse's issue #57",
  'shop/warehouse MR !12',
  'project other/list pipeline #5',
])('about another project: %s', (text) => {
  expect(links(text)).toEqual([]);
});

test('an address of another project says whose number it is', () => {
  const there = [`shop/warehouse#57`, `${W}/issues/57`];
  expect(links(`issue #57 (${W}/issues/57)`)).toEqual([['issue shop/warehouse#57', `${W}/issues/57`]]);
  expect(links(`See shop/warehouse#57. Issue #57 is open.`)).toEqual([there]);
  expect(links(`issue #57 in [the warehouse](${S}/shop/warehouse)`)).toEqual([
    ['the warehouse', `${S}/shop/warehouse`],
  ]);
  expect(links('issue #57 in [o/r](https://github.com/o/r)')).toEqual([['o/r', 'https://github.com/o/r', 'plain']]);
  expect(links(`MR !12: \`${W}/merge_requests/12\``)).toEqual([['MR shop/warehouse!12', `${W}/merge_requests/12`]]);
  expect(links('shop/web/checkout#57 is open. I closed issue #57 in shop/warehouse.')).toEqual([
    ['shop/web/checkout#57', `${P}/issues/57`],
  ]);
});

test.each([
  ['issue #57 in shop/web/checkout', 2],
  ['Closed issue #57 in src/app/list.ts', 1],
  ['I fixed issue #57 in `ui/Dockerfile`.', 1],
  ['MR !12 closes shop/warehouse#12. The pipeline #12 passed.', 3],
  ['MR !12 from feat/login into main', 1],
  ['MR !12 (fix/login) is open', 1],
  ['The CI/CD pipeline #5 failed', 1],
  ['MR !12 closes shop/warehouse#57', 2],
  [`MR !12 closes ${W}/issues/57`, 2],
  ['Read shop/warehouse. Then issue #57 was open.', 1],
  ['I read shop/warehouse. Issue #57 was open.', 1],
  ['- shop/warehouse#57\n- issue #57', 2],
])('still about the own project: %s', (text, count) => {
  expect(links(text)).toHaveLength(count);
  expect(links(text).some(([, href]) => href?.startsWith(`${P}/`))).toBe(true);
});

test('a GitLab with a port, in clear and below a folder keeps all of it', () => {
  const at = 'http://localhost:8080/gitlab';
  const local = { host: 'localhost', path: 'shop/web', web_url: `${at}/shop/web` };
  expect(links(`MR !12, tools/ci!3, ${at}/shop/web/-/jobs/7 and ${at}/tools/ci/-/issues/4`, local)).toEqual([
    ['MR !12', `${at}/shop/web/-/merge_requests/12`],
    ['tools/ci!3', `${at}/tools/ci/-/merge_requests/3`],
    ['job #7', `${at}/shop/web/-/jobs/7`],
    ['issue tools/ci#4', `${at}/tools/ci/-/issues/4`],
  ]);
  // Another program on this computer is not GitLab.
  expect(links('[app](http://localhost:3000/a/b)', local)).toEqual([['app', 'http://localhost:3000/a/b', 'plain']]);
});

test('a picture that links to GitLab stays a picture, in that link alone', () => {
  const { container } = render(
    <GitLabItemsContext.Provider
      value={{
        sessionId: 'thread',
        origin: own,
        state: { supported: true, auto_investigate: false, can_investigate: false },
        update: vi.fn(),
      }}
    >
      <Markdown text={`[![build](${P}/badges/main/pipeline.svg)](${P}/pipelines/5)`} />
    </GitLabItemsContext.Provider>,
  );
  expect([...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([`${P}/pipelines/5`]);
  expect(container.querySelector('a img')?.getAttribute('alt')).toBe('build');
});

const item = (text: string) =>
  render(
    <GitLabItemsContext.Provider
      value={{
        sessionId: 'thread',
        origin: own,
        state: { supported: true, auto_investigate: false, can_investigate: false },
        update: vi.fn(),
      }}
    >
      <Markdown text={text} />
    </GitLabItemsContext.Provider>,
  );

test('GitLab is asked for the state of an item when somebody points at its link, not before', async () => {
  const read = vi.spyOn(api, 'gitlabItem').mockResolvedValue({ state: 'opened', draft: true, title: 'Print the list' });
  const user = withMouse(userEvent.setup());
  item(`Opened shop/warehouse!12 for the epic ${S}/groups/shop/web/-/epics/3. See [the project](${P}/issues).`);
  expect(read).not.toHaveBeenCalled();
  await user.hover(screen.getByRole('link', { name: 'shop/warehouse!12' }));
  const tip = await screen.findByRole('tooltip');
  await waitFor(() => expect(tip.textContent).toBe('Merge request shop/warehouse!12 · DraftPrint the list'));
  expect(read.mock.calls.map((call) => call.slice(0, 4))).toEqual([['thread', 'mr', 12, 'shop/warehouse']]);
  // By keyboard, and an epic is in its group.
  read.mockRejectedValue(new Error('GitLab could not be reached.'));
  await user.tab();
  await user.tab();
  await waitFor(() => expect(screen.getByRole('tooltip').textContent).toBe('Epic &3GitLab could not be reached.'));
  expect(read.mock.calls.at(-1)?.slice(0, 4)).toEqual(['thread', 'epic', 3, 'shop/web']);
  // What is no item has its address.
  expect(screen.getByRole('link', { name: 'the project' }).getAttribute('title')).toBe(`${P}/issues`);
});
