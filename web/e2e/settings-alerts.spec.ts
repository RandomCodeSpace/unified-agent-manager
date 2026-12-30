// Settings → Server → Alerts to a web address: a Thread's end reaches the owner's web address, and a problem there is a line on Health.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { switchTarget, expect, startThread, test, threadState } from './harness';
import { openSettings } from './settings-helpers';

const SECRET = 'pack-topic-0001';

/** A web address on this computer that keeps what it gets and answers with `status`. */
async function alertTarget() {
  const target = { url: '', host: '', status: 200, got: [] as string[], close: () => {} };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      target.got.push(body);
      res.writeHead(target.status).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  target.host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  target.url = `http://${target.host}/${SECRET}`;
  target.close = () => void server.close();
  return target;
}

const alerts = (page: Page) => page.getByRole('region', { name: 'Alerts to a web address', exact: true });

test('alerts go to a saved address of which only the host is shown; a finished Thread arrives there, and a failure is a line on Health', async ({
  page,
  uam,
  project,
  model,
}) => {
  model.on({ userMessage: 'Say hello' }, { content: 'Hello from the agent.' });
  const target = await alertTarget();
  try {
    await openSettings(page, 'Alerts to a web address');
    const on = alerts(page).getByRole('switch', { name: 'Send alerts to a web address' });
    await expect(on).not.toBeChecked();
    await expect(on).toBeDisabled();
    const address = alerts(page).getByRole('textbox', { name: 'Address' });
    await address.fill('http://ntfy.example.com/topic');
    await address.press('Enter');
    await expect(alerts(page).getByRole('alert')).toContainText('the address must start with https://');
    await address.fill(target.url);
    await address.press('Enter');
    await expect(alerts(page).getByText(target.host, { exact: true })).toBeVisible();
    await switchTarget(on).click();
    await expect(on).toBeChecked();
    await alerts(page).getByRole('button', { name: 'Send a test' }).click();
    await expect(alerts(page).getByRole('status')).toHaveText('The address took the test alert.');
    expect(JSON.parse(target.got[0])).toMatchObject({ kind: 'test', title: 'Test alert', url: `${uam.url}/` });
    // The saved address does not come back to a browser.
    await page.reload();
    await openSettings(page, 'Alerts to a web address');
    await expect(alerts(page).getByText(target.host, { exact: true })).toBeVisible();
    await expect(on).toBeChecked();
    expect(await page.content()).not.toContain(SECRET);

    const url = await startThread(page, project, 'Say hello');
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect.poll(() => target.got.length).toBe(2);
    const alert = JSON.parse(target.got[1]) as Record<string, string>;
    expect(alert).toMatchObject({ kind: 'finished', state: 'Finished', url });
    expect(Object.keys(alert).sort()).toEqual(['key', 'kind', 'state', 'title', 'url']);
    expect(target.got[1]).not.toContain('Hello from the agent');

    target.status = 403;
    await openSettings(page, 'Alerts to a web address');
    await alerts(page).getByRole('button', { name: 'Send a test' }).click();
    await expect(alerts(page).getByRole('status')).toHaveText('The address answered with error 403.');
    await openSettings(page, 'Health');
    const line = page.getByRole('list', { name: 'Checks' }).getByRole('listitem').filter({ hasText: 'Alerts' });
    await expect(line).toContainText(/was not sent\. The address answered with error 403\./, { timeout: 20_000 });
    await line.getByRole('button', { name: 'Open Alerts' }).click();
    await alerts(page).getByRole('button', { name: 'Remove' }).click();
    await expect(alerts(page).getByRole('textbox', { name: 'Address' })).toBeVisible();
    await expect(on).not.toBeChecked();
  } finally {
    await uam.api('PATCH', '/api/alerts', { url: '' });
    target.close();
  }
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('the page fits the width, and each control takes a finger', async ({ page, uam }) => {
    await uam.api('PATCH', '/api/alerts', { url: 'https://hooks.example.invalid:8443/services/pack' });
    try {
      await openSettings(page, 'Alerts to a web address');
      await expect(alerts(page).getByText('hooks.example.invalid:8443', { exact: true })).toBeVisible();
      const fits = async (count: number) => {
        const { wide, view } = await page.evaluate(() => ({
          wide: document.documentElement.scrollWidth,
          view: document.documentElement.clientWidth,
        }));
        expect(wide).toBeLessThanOrEqual(view);
        const controls = [
          ...(await alerts(page).getByRole('textbox').all()),
          // A help tip keeps its small box and reacts on 44px around it (control-access.spec.ts measures that).
          ...(await alerts(page)
            .getByRole('button', { name: /^(?!About )/ })
            .all()),
          ...(await alerts(page).getByRole('radiogroup').all()),
          ...(await alerts(page).locator('label:has(input[type="checkbox"]:not([role="switch"]))').all()),
        ];
        expect(controls.length).toBe(count);
        for (const control of controls) {
          const box = (await control.boundingBox())!;
          expect(box.height, (await control.textContent()) ?? '').toBeGreaterThanOrEqual(44);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(390);
        }
      };
      await fits(10);
      await alerts(page).getByRole('button', { name: 'Change' }).tap();
      await fits(11);
      await alerts(page).getByText('A thread finished', { exact: true }).tap();
      await expect(alerts(page).getByRole('checkbox', { name: 'A thread finished' })).not.toBeChecked();
      await alerts(page).getByRole('radio', { name: 'ntfy' }).tap();
      await expect(alerts(page).getByRole('radio', { name: 'ntfy' })).toBeChecked();
    } finally {
      await uam.api('PATCH', '/api/alerts', {
        url: '',
        format: 'json',
        notices: ['question', 'permission', 'failed', 'finished', 'ship', 'disk'],
      });
    }
  });
});
