import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { Markdown } from '../../src/components/common';
import { renderText } from './render';
import { ascending, choose, ready } from './table';

const body = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.children].map((cell) => cell.textContent));

test('a csv fence renders as the sortable table, and Show CSV gives the fence as written', async () => {
  const user = userEvent.setup();
  const csv = 'package,requests\nrouter,"48,210"\n"auth, core",864\n';
  renderText(<Markdown text={`Rows:\n\n\`\`\`csv\n${csv}\`\`\`\n`} />);
  await ready();
  expect(screen.getByRole('table', { name: 'Table: package, requests' })).toBeTruthy();
  expect(body()).toEqual([
    ['router', '48,210'],
    ['auth, core', '864'],
  ]);
  expect(document.querySelector('pre')).toBeNull();
  // The figures sort as numbers, not text.
  await choose(user, 'requests', ascending);
  expect(body().map((row) => row[0])).toEqual(['auth, core', 'router']);

  await user.click(screen.getByRole('button', { name: 'Show CSV' }));
  expect(screen.queryByRole('table')).toBeNull();
  // As written; the line break before the closing fence is not a line of it.
  expect(document.querySelector('pre')?.textContent).toBe(csv.trimEnd());
  await user.click(screen.getByRole('button', { name: 'Show table' }));
  expect(screen.getByRole('table')).toBeTruthy();
});

test('a tsv fence and a json array of flat objects render as tables; the json stays one press away', async () => {
  const user = userEvent.setup();
  const json = '[{"name":"a","n":1,"ok":true},{"name":"b","n":null,"ok":false}]';
  const view = renderText(<Markdown text={'```tsv\nname\tn\na\t1\n```'} />);
  expect(body()).toEqual([['a', '1']]);
  view.unmount();
  renderText(<Markdown text={`\`\`\`json\n${json}\n\`\`\``} />);
  expect(body()).toEqual([
    ['a', '1', 'true'],
    ['b', '—', 'false'],
  ]);
  await user.click(screen.getByRole('button', { name: 'Show JSON' }));
  expect(document.querySelector('pre')?.textContent).toBe(json);
});

test.each([
  ['ragged csv', '```csv\na,b\n1,2,3\n```'],
  ['an unclosed quote', '```csv\na,b\n"1,2\n```'],
  ['a json object', '```json\n{"a":1}\n```'],
  ['json objects with different keys', '```json\n[{"a":1},{"b":2}]\n```'],
  ['invalid json', '```json\n[{"a":1},\n```'],
])('%s stays a plain code block', (_, text) => {
  renderText(<Markdown text={text} />);
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Show / })).toBeNull();
  expect(document.querySelector('pre')?.textContent).toBe(text.split('\n').slice(1, -1).join('\n'));
  expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy();
});

test('a csv fence still streaming is a code block until the fence is complete', () => {
  const open = '```csv\na,b\n1,2\n';
  const view = renderText(<Markdown text={open} streaming />);
  expect(screen.queryByRole('table')).toBeNull();
  expect(document.querySelector('pre')?.textContent).toBe('a,b\n1,2');
  view.rerender(<Markdown text={`${open}\`\`\`\n`} streaming />);
  expect(body()).toEqual([['1', '2']]);
});

test('a table in uppercase and a GitLab suggestion with line counts use their usual blocks', async () => {
  renderText(<Markdown text={'```CSV\nfrom,to\na,b\nc,d\n```\n\n```suggestion:-0+0\nreturn 1;\n```'} />);
  await ready();
  expect(screen.getByRole('table', { name: 'Table: from, to' })).toBeTruthy();
  expect(screen.getByText('Suggested change')).toBeTruthy();
  expect(document.querySelector('pre')?.textContent).toBe('return 1;');
});
