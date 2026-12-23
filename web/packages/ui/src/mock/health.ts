// The in-browser fake's Health page (Settings → Server → Health): a server with one broken check and two to look at.
import type { Health } from '../api';

export function mockHealth(): Health {
  return {
    checked_at: new Date().toISOString(),
    checks: [
      { name: 'UAM', state: 'ok', text: 'v0.9.0 is running.' },
      { name: 'GitHub Copilot CLI', state: 'ok', text: '1.0.130 is installed. UAM needs 1.0.127 or newer.' },
      { name: 'Node.js', state: 'ok', text: '24.1.0 is installed. The CLI needs 22 or newer.' },
      { name: 'GitHub Copilot sign-in', state: 'ok', text: 'Signed in.', detail: 'octocat' },
      { name: 'GitHub Copilot runtime', state: 'ok', text: 'Running.' },
      { name: 'Git', state: 'ok', text: '2.43.0 is installed.' },
      { name: 'GitHub CLI', state: 'ok', text: 'Not installed. No feature that is on needs it.' },
      {
        name: 'GitLab',
        state: 'broken',
        text: 'The host did not accept the sign-in or did not answer. glab is installed.',
        detail: 'gitlab.example.com',
        page: 'gitlab',
      },
      {
        name: 'Proxy and certificates',
        state: 'look',
        text: 'Set: HTTPS_PROXY, NODE_EXTRA_CA_CERTS. A start at boot does not get: NODE_EXTRA_CA_CERTS.',
        fix: 'On the server, put them as NAME=value lines in ~/.config/environment.d/uam.conf. They apply after the server restarts.',
      },
      { name: 'Boot service', state: 'ok', text: 'UAM starts at boot.' },
      {
        name: 'Disk (settings and worktrees)',
        state: 'ok',
        text: '188 GB of 512 GB free.',
        detail: '/home/user/.config/uam',
      },
      { name: 'Backup', state: 'look', text: 'There is no backup.', page: 'features' },
      { name: 'Data and log', state: 'ok', text: 'Data: 412 MB. Log: 6 MB.' },
      { name: 'Last error', state: 'ok', text: 'The log has no error.' },
    ],
  };
}

export function mockReport(): string {
  const labels = { ok: 'OK', look: 'look at this', broken: 'broken' };
  const checks = mockHealth().checks.map((c) => `  [${labels[c.state]}] ${c.name}: ${c.text}`);
  return `UAM report\n\nChecks\n${checks.join('\n')}\n`;
}
