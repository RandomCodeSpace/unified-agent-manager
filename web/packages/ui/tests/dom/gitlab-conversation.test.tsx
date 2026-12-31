// GitLab in the conversation (docs/guide/git-and-gitlab.md, "GitLab links and pipelines"): a turn's item chips in its outcome bar, and the links a reply's prose makes.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { expect, test, vi } from 'vitest';
import type { GitLabPipelineState, Item } from '../../src/api';
import { Markdown } from '../../src/components/common';
import { GitLabItemsContext, TurnStrip } from '../../src/components/GitLabStrip';
import { InThread } from './render';

const P = 'https://gitlab.example.com/group/repo/-';
const origin = { host: 'gitlab.example.com', path: 'group/repo' };
const state: GitLabPipelineState = {
  supported: true,
  auto_investigate: false,
  can_investigate: false,
  origin,
  pipeline: { id: 91, status: 'failed', sha: 'a'.repeat(40), ref: 'demo', web_url: `${P}/pipelines/91` },
  jobs: [
    { id: 8, name: 'integration', stage: 'test', status: 'pending', allow_failure: false, web_url: `${P}/jobs/8` },
    { id: 7, name: 'unit', stage: 'test', status: 'running', allow_failure: false, web_url: `${P}/jobs/7` },
  ],
};

function GitLab({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <GitLabItemsContext.Provider value={{ sessionId: 'thread', origin, state, update: vi.fn() }}>
      {children}
    </GitLabItemsContext.Provider>
  );
}

function strip(text: string) {
  const reply = { id: 'r1', kind: 'assistant', time: '2026-12-01T10:00:00Z', text } as Item;
  render(
    <GitLab>
      <TurnStrip items={[reply]} />
    </GitLab>,
  );
  return within(screen.getByRole('group', { name: 'GitLab items in this turn' }));
}

test("a chip says the state the Thread's tracked pipeline and its jobs have; any other item has none", () => {
  const chips = strip(`pipeline #91 failed in ${P}/jobs/7; ${P}/jobs/8; pipeline #92 is another branch's.`);
  expect(chips.getByRole('link', { name: 'Pipeline #91 Failed' })).toBeTruthy();
  expect(chips.getByRole('link', { name: 'Job #7 Running' })).toBeTruthy();
  expect(chips.getByRole('link', { name: 'Job #8 Pending' }).getAttribute('href')).toBe(`${P}/jobs/8`);
  expect(chips.getByRole('link', { name: 'Pipeline #92' })).toBeTruthy();
});

test('a turn with many items shows six and "+N more", which opens the rest and folds them again', async () => {
  const user = userEvent.setup();
  const chips = strip(Array.from({ length: 10 }, (_, i) => `MR !${i + 1}`).join(', '));
  expect(chips.getAllByRole('link')).toHaveLength(6);
  await user.click(chips.getByRole('button', { name: '+4 more' }));
  expect(chips.getAllByRole('link')).toHaveLength(10);
  const fewer = chips.getByRole('button', { name: 'Show fewer' });
  expect(fewer.getAttribute('aria-expanded')).toBe('true');
  await user.click(fewer);
  expect(chips.getAllByRole('link')).toHaveLength(6);
});

test('one item over the cap shows too: nothing hides behind "+1 more"', () => {
  const chips = strip(Array.from({ length: 7 }, (_, i) => `MR !${i + 1}`).join(', '));
  expect(chips.getAllByRole('link')).toHaveLength(7);
  expect(chips.queryByRole('button')).toBeNull();
});

test("a link in a text has GitLab's mark, and the words around it stay as written", () => {
  render(
    <InThread origin={origin}>
      <Markdown text={`See merge request !72 and the job ${P}/jobs/7 for the trace.`} />
    </InThread>,
  );
  for (const [name, address] of [
    ['merge request !72', `${P}/merge_requests/72`],
    ['#7', `${P}/jobs/7`],
  ]) {
    const link = screen.getByRole('link', { name });
    expect(link.getAttribute('href')).toBe(address);
    expect(link.querySelector('svg')).toBeTruthy();
    // The mark and a short name stay in one line.
    expect(link.classList.contains('nd-markdown-line')).toBe(true);
  }
  expect(document.body.textContent).toContain('See merge request !72 and the job #7 for the trace.');
});

test('a long address in a GitLab link wraps as text does', () => {
  const url = 'https://gitlab.example.com/group/repo';
  render(
    <InThread origin={origin}>
      <Markdown text={`Project: ${url}`} />
    </InThread>,
  );
  expect(screen.getByRole('link', { name: url }).classList.contains('nd-markdown-line')).toBe(false);
});
