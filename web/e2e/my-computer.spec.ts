// An agent runs commands on the owner's Windows computer (internal/web/computer): the question on the composer, the list
// after Always allow, the work column, and the page in Settings with the list and the history. A small server stands for
// the script behind the tunnel; the script itself has its own test (internal/web/computer/testdata).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { conversation, expect, request, send, startThread, test, toolResult } from './harness';
import { keepSettings, openSettings } from './settings-helpers';

const KEY = '0a'.repeat(32);

test('a command waits for the owner, Always allow puts it on the list, and Settings shows the list and the history', async ({
  page,
  project,
  model,
  uam,
}) => {
  const ran: string[] = [];
  const script = http
    .createServer((req, res) => {
      const answer = (status: number, body: unknown) => res.writeHead(status).end(JSON.stringify(body));
      if (req.headers.authorization !== `Bearer ${KEY}`) return answer(401, { error: 'wrong key' });
      if (req.method === 'GET') return answer(200, { computer: 'WORK-PC', user: 'me', powershell: '5.1.26100' });
      let text = '';
      req.on('data', (part) => (text += part));
      req.on('end', () => {
        ran.push(JSON.parse(text).command);
        answer(200, { output: `ran number ${ran.length}`, exit: 0, error: '', errors: false, ended: '' });
      });
    })
    .listen(0, '127.0.0.1');
  await new Promise((done) => script.once('listening', done));
  const restore = await keepSettings(uam, ['my_computer']);
  const call = (id: string, command: string, rule?: string) => ({
    id,
    name: 'uam_powershell',
    arguments: { command, ...(rule && { rule }) },
  });
  try {
    await uam.api('PATCH', '/api/settings', { my_computer: true });
    await uam.api('PATCH', '/api/computer', { port: (script.address() as AddressInfo).port, key: KEY });
    model.toolRound('open the page', [call('call_one', 'Start-Process a:1', 'Start-Process a:*')], 'It is open.');
    model.toolRound('open the other', [call('call_two', 'Start-Process a:2')], 'That is open too.');
    model.toolRound('clean up', [call('call_three', 'Remove-Item a:2')], 'I left it there.');
    await startThread(page, project, 'open the page');

    await expect(request(page, 'Run this command on your computer?')).toBeVisible();
    // As it shows: "More below" is there only for a long command.
    await expect(page.getByRole('group', { name: 'Command', exact: true })).toHaveText('Start-Process a:1', {
      useInnerText: true,
    });
    await expect(page.getByText('Always allow adds Start-Process a:*', { exact: true })).toBeVisible();
    // No key runs a command.
    await page.keyboard.press('Enter');
    expect(ran).toEqual([]);
    await page.getByRole('button', { name: 'Always allow' }).click();
    await expect(conversation(page).getByText('It is open.', { exact: true })).toBeVisible();
    expect(toolResult(model, 'call_one')).toContain('ran number 1');

    await send(page, 'open the other');
    await expect(conversation(page).getByText('That is open too.', { exact: true })).toBeVisible();
    expect(ran).toEqual(['Start-Process a:1', 'Start-Process a:2']);
    const section = page.getByRole('region', { name: 'Your computer' });
    await expect(section.getByText('WORK-PC')).toBeVisible();
    await expect(section.getByText('2 commands in this thread')).toBeVisible();

    await send(page, 'clean up');
    await page.getByRole('button', { name: 'Do not run' }).click();
    await expect(conversation(page).getByText('I left it there.', { exact: true })).toBeVisible();
    expect(toolResult(model, 'call_three')).toContain('does not want this command');
    expect(ran).toHaveLength(2);

    await openSettings(page, 'Browser and computer');
    await expect(page.getByText(/^WORK-PC answers on port/)).toBeVisible();
    await page.getByRole('tab', { name: 'What ran' }).click();
    // Its head, and the three commands.
    const history = page.getByRole('table', { name: 'What ran' });
    await expect(history.getByRole('row')).toHaveCount(4);
    await expect(history.getByText('refused')).toBeVisible();
    await page.getByRole('tab', { name: /^Run without a question/ }).click();
    await page.getByRole('button', { name: 'Remove Start-Process a:*' }).click();
    // Its place says so and offers the way back for a moment.
    const rules = page.getByRole('list', { name: 'Commands that run without a question' });
    await expect(rules.getByText('Removed')).toBeVisible();
    await expect(rules.getByRole('button', { name: /^Undo/ })).toBeVisible();
  } finally {
    await uam.api('PATCH', '/api/computer', { port: 9223, key: '', remove_rule: { text: 'Start-Process a:*' } });
    await restore();
    script.close();
  }
});
