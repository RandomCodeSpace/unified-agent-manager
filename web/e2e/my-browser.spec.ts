// An agent uses the browser on the owner's computer (internal/web/browser): the card while a part is missing, the way on
// by itself once the browser is there, the work column and Disconnect. A second Chromium with an open port stands for
// the owner's browser behind the forwarding; it does not ask for Allow. The question of the browser's own switch is
// covered by the Go tests with a fake browser.
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { chromium } from '@playwright/test';
import { conversation, expect, send, startThread, test, threadState, toolResult } from './harness';
import { keepSettings, openSettings } from './settings-helpers';

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const mail = `<!doctype html><title>Mail</title><main><h1>Inbox</h1><p>The engineer comes at 14:30.</p>
<label>Reply <input id=t></label> <button onclick="s.textContent='Sent: '+t.value">Send</button><p id=s></p></main>`;

test('a thread asks for the browser, goes on once it is there, works in its own tab, and Disconnect ends it', async ({
  page,
  project,
  model,
  uam,
}) => {
  const site = http
    .createServer((_, res) => res.setHeader('Content-Type', 'text/html').end(mail))
    .listen(0, '127.0.0.1');
  const port = await freePort();
  const restore = await keepSettings(uam, ['my_browser', 'browser_port']);
  let owner: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await uam.api('PATCH', '/api/settings', { my_browser: true, browser_port: port });
    const call = (id: string, ...steps: { do: string; on?: string; text?: string }[]) => ({
      id,
      name: 'uam_browser',
      arguments: { steps },
    });
    const address = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    const reply = [
      { do: 'open', text: address },
      { do: 'fill', on: 'Reply', text: 'Yes' },
      { do: 'click', on: 'Send' },
    ];
    model.toolRound('answer the mail', [call('call_mail', ...reply)], 'I sent it.');
    model.toolRound('is there more', [call('call_told', { do: 'read' })], 'You disconnected it.');
    model.toolRound('look again', [call('call_again', { do: 'read' })], 'I go on without it.');
    await startThread(page, project, 'answer the mail');

    await expect(page.getByText('This thread needs your browser')).toBeVisible();
    await expect(page.getByRole('button', { name: `Copy -R ${port}:localhost:9222` })).toBeVisible();
    owner = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
    await expect(conversation(page).getByText('I sent it.', { exact: true })).toBeVisible();
    await expect(page.getByText('This thread needs your browser')).toHaveCount(0);
    expect(toolResult(model, 'call_mail')).toContain('The engineer comes at 14:30.');
    expect(toolResult(model, 'call_mail')).toContain('Sent: Yes');
    await expect(threadState(page, 'Finished')).toBeVisible();

    const section = page.getByRole('region', { name: 'Browser' });
    await expect(section.getByText('Tab: Mail')).toBeVisible();
    await section.getByRole('button', { name: 'Disconnect' }).click();
    await expect(section).toHaveCount(0);
    await owner.close();
    owner = undefined;

    // The agent hears of it before UAM asks for the browser again.
    await send(page, 'is there more');
    await expect(conversation(page).getByText('You disconnected it.', { exact: true })).toBeVisible();
    expect(toolResult(model, 'call_told')).toContain('the owner disconnected the browser');

    await send(page, 'look again');
    await page.getByRole('button', { name: 'Continue without it' }).click();
    await expect(conversation(page).getByText('I go on without it.', { exact: true })).toBeVisible();
    expect(toolResult(model, 'call_again')).toContain('the owner chose to continue without the browser');
    // The card that waited is no question that stays: connected or not, no line of it is left.
    await expect(conversation(page).getByText(/Not answered|Declined/)).toHaveCount(0);

    await openSettings(page, 'My browser');
    await expect(page.getByText(`Port ${port} does not answer`)).toBeVisible();
  } finally {
    await owner?.close();
    site.close();
    await restore();
  }
});

test('threads use the Chrome on the server, each in its own tab, and get the way for playwright-cli; Close it ends it', async ({
  page,
  project,
  model,
  uam,
}) => {
  const state = async () => (await uam.api('GET', '/api/server-browser')) as { program?: string; runs: boolean };
  test.skip(!(await state()).program, 'no Chrome or Chromium here');
  const site = http
    .createServer((_, res) => res.setHeader('Content-Type', 'text/html').end(mail))
    .listen(0, '127.0.0.1');
  const restore = await keepSettings(uam, ['server_browser']);
  try {
    await uam.api('PATCH', '/api/settings', { server_browser: true });
    const address = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    const steps = [
      { do: 'open', text: address },
      { do: 'fill', on: 'Reply', text: 'Yes' },
      { do: 'click', on: 'Send' },
    ];
    model.toolRound('try the page', [{ id: 'call_try', name: 'uam_browser', arguments: { steps } }], 'It works.');
    model.toolRound(
      'a different tool',
      [{ id: 'call_cli', name: 'uam_browser', arguments: { steps: [{ do: 'cli' }] } }],
      'It is the same.',
    );
    await startThread(page, project, 'try the page');
    await expect(conversation(page).getByText('It works.', { exact: true })).toBeVisible();
    const said = toolResult(model, 'call_try') ?? '';
    test.skip(said.includes('cannot make its sandbox'), 'Chrome has no sandbox here');
    expect(said).toContain('Sent: Yes');
    const section = page.getByRole('region', { name: 'Browser on the server' });
    await expect(section.getByText('Chrome on the server')).toBeVisible();
    await expect(section.getByText('Tab: Mail')).toBeVisible();

    await send(page, 'a different tool');
    await expect(conversation(page).getByText('It is the same.', { exact: true })).toBeVisible();
    const at = /PLAYWRIGHT_MCP_CDP_ENDPOINT=(\S+)/.exec(toolResult(model, 'call_cli') ?? '')?.[1];
    expect(await (await fetch(`${at}/json/version`)).text()).toContain('webSocketDebuggerUrl');

    await openSettings(page, 'My browser');
    await expect(page.getByText('Runs, 1 tab')).toBeVisible();
    await page.getByRole('button', { name: 'Close it' }).click();
    await expect(page.getByRole('button', { name: 'Close it' })).toHaveCount(0);
    expect((await state()).runs).toBe(false);
  } finally {
    site.close();
    await restore();
  }
});
