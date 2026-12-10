// The mark on a web link: GitLab's for a host Settings → GitLab names, whatever the host is called.
import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { AppContext, GitLabMark, HostMark } from '../../src/components/common';
import { DEFAULT_SETTINGS } from '../../src/state';

const mark = (href: string, hosts: string[]) =>
  render(
    <AppContext.Provider
      value={{
        meta: null,
        metaError: null,
        loaded: true,
        dispatch: () => {},
        narrow: false,
        settings: { ...DEFAULT_SETTINGS, gitlab_hosts: hosts.map((host) => ({ host, token_present: true })) },
        usage: null,
        refreshMeta: () => {},
      }}
    >
      <HostMark href={href} />
    </AppContext.Provider>,
  ).container.innerHTML;

test('a host named in Settings → GitLab gets the GitLab mark; the same host unnamed gets the plain link mark', () => {
  const gitlab = render(<GitLabMark />).container.innerHTML;
  expect(mark('https://code.example.com/team/app', ['Code.Example.com'])).toBe(gitlab);
  expect(mark('https://code.example.com:8443/team/app', ['code.example.com'])).toBe(gitlab);
  expect(mark('https://code.example.com/team/app', [])).not.toBe(gitlab);
  expect(mark('https://github.com/org/repo', ['github.com'])).not.toBe(gitlab);
});
