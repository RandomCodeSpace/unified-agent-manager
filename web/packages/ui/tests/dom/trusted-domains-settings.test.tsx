import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { describeTrustedDomain } from '../../src/components/settings/uam';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

/** Opens Settings › UAM and access and returns its Trusted domains section. */
async function openTrustedDomains() {
  const view = renderApp('#settings');
  await view.user.click(await screen.findByRole('button', { name: 'UAM and access', exact: true }));
  const region = await screen.findByRole('region', { name: 'Trusted domains' });
  return { ...view, region, section: within(region) };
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

  test('shows empty state, opens inline form and cancels with Escape', async () => {
    const { user, section } = await openTrustedDomains();
    expect(
      section.getByText(
        'Pages that agents make (published pages, opened HTML files and diagrams) can load images, fonts, scripts and data from these domains, and can send data to them. With no domains, those pages load only their own files.',
      ),
    ).toBeTruthy();
    expect(section.getByText('No trusted domains.')).toBeTruthy();
    expect(section.queryByText(/Applies to published pages/)).toBeNull();

    await user.click(section.getByRole('button', { name: 'Add domain' }));
    const input = section.getByRole('textbox', { name: 'Domain' });
    expect(document.activeElement).toBe(input);

    await user.type(input, 'draft.example.com');
    await user.keyboard('{Escape}');
    expect(section.queryByRole('textbox', { name: 'Domain' })).toBeNull();
    // Settings stays open and empty state stays untouched.
    expect(section.getByText('No trusted domains.')).toBeTruthy();
  });

  test('adds domains, shows server validation errors without changing saved rows, and removes without confirm', async () => {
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

    expect(
      section.getByText(
        'Applies to published pages, opened HTML files and diagrams. A page already open uses a change after you reopen it.',
      ),
    ).toBeTruthy();

    // Invalid input shows the server's error under the input and leaves saved rows untouched.
    await user.click(section.getByRole('button', { name: 'Add domain' }));
    const input = section.getByRole('textbox', { name: 'Domain' });
    await user.type(input, 'https://x.com/path');
    await user.click(section.getByRole('button', { name: 'Add', exact: true }));

    const alert = await section.findByRole('alert');
    expect(alert.textContent).toContain(
      'Enter the host name only, for example x.com. Leave out https:// and the path.',
    );
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(section.getAllByRole('listitem')).toHaveLength(3);

    await user.click(section.getByRole('button', { name: 'Cancel' }));
    expect(section.queryByRole('textbox', { name: 'Domain' })).toBeNull();

    // Remove takes effect immediately with no confirm dialog and names the removed domain.
    await user.click(section.getByRole('button', { name: 'Remove intranet:8443' }));
    await waitFor(() => expect(section.queryByText('intranet:8443')).toBeNull());
    expect(section.getAllByRole('listitem')).toHaveLength(2);
    expect(section.getByRole('status').textContent).toBe(
      'Removed intranet:8443. A page already open can still reach it until you reopen the page.',
    );
  });

  test('renders stored trusted domains from initial settings', async () => {
    const state = data.seed();
    state.settings.trusted_domains = ['grafana.corp.example.com', '*.cdn.example.net'];
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());

    const { section } = await openTrustedDomains();
    expect(section.getByText('grafana.corp.example.com')).toBeTruthy();
    expect(section.getByText('*.cdn.example.net')).toBeTruthy();
  });

  test('Find a setting finds Trusted domains by domain, trusted, allow list, CSP and intranet', async () => {
    const { user } = renderApp('#settings');
    const find = await screen.findByRole('searchbox', { name: 'Find a setting' });
    const rail = within(find.closest('nav')!);

    for (const term of ['domain', 'trusted', 'allow list', 'CSP', 'intranet']) {
      await user.clear(find);
      await user.type(find, term);
      const match = await rail.findByRole('option', { name: /Trusted domains/ });
      expect(match).toBeTruthy();
    }
  });
});
