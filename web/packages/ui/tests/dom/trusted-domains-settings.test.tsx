import { waitFor, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { describeTrustedDomain } from '../../src/components/settings/access';
import { explains, openSettings, pageList, savedSettings, toList, toPage } from './settings-page';

/** Opens Settings › Access and returns its Trusted domains. */
async function openTrustedDomains() {
  const view = await openSettings('Access');
  await toList(view.user, 'Trusted domains');
  return { ...view, section: view.page };
}

describe('Trusted domains settings', () => {
  test('describes what each domain pattern matches', () => {
    expect(describeTrustedDomain('grafana.corp.example.com')).toBe('This host only');
    expect(describeTrustedDomain('*.cdn.example.net')).toBe(
      'Any subdomain of cdn.example.net, not cdn.example.net itself',
    );
    expect(describeTrustedDomain('intranet:8443')).toBe('This host, on port 8443 only');
    expect(describeTrustedDomain('*.cdn.example.net:8443')).toBe(
      'Any subdomain of cdn.example.net, not cdn.example.net itself, on port 8443 only',
    );
  });

  test('says what is so without domains; Escape leaves a form in which nobody wrote, Cancel leaves it always', async () => {
    const { user, section } = await openTrustedDomains();
    expect(await explains(user, 'trusted-domains')).toMatch(
      /^Published pages and opened HTML files can load files from these domains, and can send data to them\./,
    );
    expect(section.getByText('No domains.')).toBeTruthy();

    const add = section.getByRole('button', { name: 'Add domain' });
    // What a domain permits is said only while the form is open.
    const permits = 'Pages can send data to this domain.';
    expect(section.queryByText(permits)).toBeNull();
    await user.click(add);
    expect(document.activeElement).toBe(section.getByRole('textbox', { name: 'Domain' }));
    expect(section.getByText(permits)).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(section.queryByRole('textbox', { name: 'Domain' })).toBeNull();
    expect(section.queryByText(permits)).toBeNull();

    await user.click(add);
    await user.type(section.getByRole('textbox', { name: 'Domain' }), 'draft.example.com');
    await user.keyboard('{Escape}');
    expect(section.getByRole<HTMLInputElement>('textbox', { name: 'Domain' }).value).toBe('draft.example.com');
    await user.click(section.getByRole('button', { name: 'Cancel' }));
    expect(section.queryByRole('textbox', { name: 'Domain' })).toBeNull();
    // Settings stays open, and nothing was added.
    expect(section.getByText('No domains.')).toBeTruthy();
  });

  test('adds domains, shows why one is refused in its form, and takes a removed one back with Undo', async () => {
    const { user, section } = await openTrustedDomains();
    for (const [typed, saved, match] of [
      ['  Grafana.Corp.Example.COM ', 'grafana.corp.example.com', 'This host only'],
      ['*.cdn.example.net', '*.cdn.example.net', 'Any subdomain of cdn.example.net, not cdn.example.net itself'],
      ['intranet:8443', 'intranet:8443', 'This host, on port 8443 only'],
    ] as const) {
      await user.click(section.getByRole('button', { name: 'Add domain' }));
      await user.type(section.getByRole('textbox', { name: 'Domain' }), typed);
      await user.click(section.getByRole('button', { name: 'Add', exact: true }));
      const item = await section.findByText(saved);
      expect(within(item.closest('li')!).getByText(match)).toBeTruthy();
    }
    expect(await explains(user, 'trusted-domains')).toMatch(/^Published pages and opened HTML files/);

    // The reason stands under the field, and the saved rows stay.
    await user.click(section.getByRole('button', { name: 'Add domain' }));
    const input = section.getByRole('textbox', { name: 'Domain' });
    await user.type(input, 'https://x.com/path');
    await user.click(section.getByRole('button', { name: 'Add', exact: true }));
    expect(
      await section.findByText(/Enter the host name only, for example x\.com\. Leave out https:\/\/ and the path\./),
    ).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(within(section.getByRole('list', { name: 'Trusted domains' })).getAllByRole('listitem')).toHaveLength(3);
    await user.click(section.getByRole('button', { name: 'Cancel' }));

    // Remove takes effect at once; the row keeps its place for a moment and offers Undo.
    await user.click(section.getByRole('button', { name: 'Remove *.cdn.example.net' }));
    await waitFor(() => expect(section.queryByRole('button', { name: 'Remove *.cdn.example.net' })).toBeNull());
    await user.click(await section.findByRole('button', { name: /^Undo/ }));
    await waitFor(() =>
      expect(section.getAllByRole('button', { name: /^Remove / }).map((b) => b.getAttribute('aria-label'))).toEqual([
        'Remove grafana.corp.example.com',
        'Remove *.cdn.example.net',
        'Remove intranet:8443',
      ]),
    );
  });

  test('a domain that is typed and not added stays while another page is open', async () => {
    const { user, section } = await openTrustedDomains();
    await user.click(section.getByRole('button', { name: 'Add domain' }));
    await user.type(section.getByRole('textbox', { name: 'Domain' }), 'draft.example.com');
    await toPage(user, 'Alerts');
    const page = await toPage(user, 'Access');
    expect(page.getByRole<HTMLInputElement>('textbox', { name: 'Domain' }).value).toBe('draft.example.com');
  });

  test('renders stored trusted domains from initial settings', async () => {
    savedSettings({ trusted_domains: ['grafana.corp.example.com', '*.cdn.example.net'] });
    const { section } = await openTrustedDomains();
    expect(section.getByText('grafana.corp.example.com')).toBeTruthy();
    expect(section.getByText('*.cdn.example.net')).toBeTruthy();
  });

  test('Find a setting finds Trusted domains by domain, trusted, allow list, CSP and intranet', async () => {
    const { user } = await openSettings();
    const list = await pageList();
    const find = list.getByRole('searchbox', { name: 'Find a setting' });

    for (const term of ['domain', 'trusted', 'allow list', 'CSP', 'intranet']) {
      await user.clear(find);
      await user.type(find, term);
      const match = await list.findByRole('option', { name: /Trusted domains/ });
      expect(match).toBeTruthy();
    }
  });
});
