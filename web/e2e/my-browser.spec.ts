// The browsers for agents (internal/web/browser). The owner's one: the request while the browser asks for Allow, both ways
// out of it, and Disconnect in Settings; a stub stands for playwright-cli, and a port that answers as such a browser does
// for Edge. The one on the server: the agent's own shell reads and clicks a page with the real playwright-cli, where
// the machine has it.
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pickMode } from './composer-helpers';
import {
  conversation,
  expect,
  newThread,
  openHome,
  request,
  send,
  startThread,
  test,
  toolResult,
  explained,
} from './harness';
import { keepSettings, openSettings } from './settings-helpers';
import { threadId } from './transcript-helpers';
import { bash } from './workspace-helpers';

const STUB = `#!/bin/sh
case "$*" in
--version) echo 0.1.26 ;;
*attach*) trap 'exit 0' TERM; until [ -e "$HOME/allow" ]; do sleep 0.1; done; echo "$1" > "$HOME/session" ;;
esac
`;

const listen = (server: http.Server) =>
  new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });

const browserCall = (id: string, args: { browser?: 'owner' } = {}) => ({ id, name: 'uam_browser', arguments: args });

test('a thread waits for Allow, goes on without the browser or with it, and Disconnect ends it', async ({
  page,
  project,
  model,
  uam,
}) => {
  const stub = path.join(uam.home, '.local/bin/playwright-cli');
  fs.mkdirSync(path.dirname(stub), { recursive: true });
  fs.writeFileSync(stub, STUB, { mode: 0o700 });
  const edge = http.createServer((_, res) => res.writeHead(404).end());
  const restore = await keepSettings(uam, ['my_browser', 'browser_port']);
  try {
    await uam.api('PATCH', '/api/settings', { my_browser: true, browser_port: await listen(edge) });
    model.toolRound('answer the mail', [browserCall('call_without', { browser: 'owner' })], 'I go on without it.');
    model.toolRound('try it now', [browserCall('call_with', { browser: 'owner' })], 'I have the browser.');
    await startThread(page, project, 'answer the mail');
    const asked = request(page, 'Your browser: This thread needs your browser');
    await expect(asked).toBeVisible();
    await expect(page.getByRole('main').getByText(/^Press Allow in Edge or Chrome/)).toBeVisible();
    await page.getByRole('button', { name: 'Continue without it' }).click();
    await expect(conversation(page).getByText('I go on without it.', { exact: true })).toBeVisible();
    expect(toolResult(model, 'call_without')).toContain('the owner chose to continue without the browser');
    // The request that waited is no question that stays.
    await expect(conversation(page).getByText(/Not answered|Declined/)).toHaveCount(0);

    await send(page, 'try it now');
    await expect(asked).toBeVisible();
    fs.writeFileSync(path.join(uam.home, 'allow'), '');
    await expect(conversation(page).getByText('I have the browser.', { exact: true })).toBeVisible();
    await expect(asked).toHaveCount(0);
    const session = `-s=uam-${threadId(page).slice(0, 8)}-owner`;
    expect(toolResult(model, 'call_with')).toContain(`playwright-cli ${session} <command>`);
    expect(fs.readFileSync(path.join(uam.home, 'session'), 'utf8')).toBe(`${session}\n`);

    await openSettings(page, 'Browser and computer');
    const mine = page.getByRole('group', { name: 'My browser' });
    expect(await explained(page, '', page.locator('[data-setting="server-browser"]'))).toContain(
      'playwright-cli 0.1.26',
    );
    await expect(mine.getByText('The browser asks you for each thread')).toBeVisible();
    await expect(mine.getByText('1 thread uses it now.')).toBeVisible();
    await mine.getByRole('button', { name: 'Disconnect…' }).click();
    // The question says who loses it.
    await expect(mine.getByText('1 thread loses the browser at once.')).toBeVisible();
    await mine.getByRole('button', { name: 'Disconnect the browser' }).click();
    await expect(mine.getByText('1 thread uses it now.')).toHaveCount(0);
  } finally {
    edge.close();
    fs.rmSync(stub);
    await restore();
  }
});

test('an agent uses the Chrome on the server with playwright-cli in its shell, and Close it ends it', async ({
  page,
  project,
  model,
  uam,
}) => {
  const state = async () =>
    (await uam.api('GET', '/api/browser')) as {
      cli: { state: string };
      server: { program?: string; runs: boolean; problem?: string };
    };
  const has = await state();
  test.skip(has.cli.state !== 'ready' || !has.server.program, 'needs playwright-cli and Chrome');
  const site = http.createServer((_, res) =>
    res
      .setHeader('Content-Type', 'text/html')
      .end(
        `<title>Mail</title><input id=t> <button onclick="s.textContent='Sent: '+t.value">Send</button><p id=s></p>`,
      ),
  );
  try {
    const address = `http://127.0.0.1:${await listen(site)}/`;
    model.toolRound('try the page', [browserCall('call_ready')], 'It is ready.');
    await openHome(page);
    await newThread(page, project);
    await pickMode(page, 'Allow all');
    await send(page, 'try the page');
    await expect(conversation(page).getByText('It is ready.', { exact: true })).toBeVisible();
    test.skip((await state()).server.problem === 'sandbox', 'Chrome has no sandbox here');
    const cli = `playwright-cli -s=uam-${threadId(page).slice(0, 8)}`;
    expect(toolResult(model, 'call_ready')).toContain(`${cli} <command>`);
    const steps = [`goto ${address}`, "fill '#t' Yes", 'click button', 'find Sent'].map((s) => `${cli} ${s}`);
    model.toolRound('send it', [bash('call_send', steps.join(' && '))], 'I sent it.');
    await send(page, 'send it');
    await expect(conversation(page).getByText('I sent it.', { exact: true })).toBeVisible();
    expect(toolResult(model, 'call_send')).toContain('Sent: Yes');

    // The page is there while the owner's browser or computer is on.
    await uam.api('PATCH', '/api/settings', { my_computer: true });
    await openSettings(page, 'Browser and computer');
    const server = page.getByRole('group', { name: 'Browser on the server' });
    await expect(server.getByText('1 thread uses it now.')).toBeVisible();
    const close = server.getByRole('button', { name: 'Close Chrome…' });
    await close.click();
    await expect(server.getByText('1 thread loses its tab.')).toBeVisible();
    await server.getByRole('button', { name: 'Close Chrome', exact: true }).click();
    await expect(close).toHaveCount(0);
    expect((await state()).server.runs).toBe(false);
  } finally {
    await uam.api('PATCH', '/api/settings', { my_computer: false });
    site.close();
  }
});
