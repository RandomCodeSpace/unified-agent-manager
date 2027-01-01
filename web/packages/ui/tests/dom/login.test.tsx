import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, ApiError } from '../../src/api';
import { computerName, Login } from '../../src/components/Login';
import { about } from './about';

afterEach(() => vi.restoreAllMocks());

test.each([
  [
    401,
    'invalid access token',
    'This is not the token of the computer of UAM. Run uam web there again and copy the token that it prints.',
  ],
  [429, 'too many sign-in attempts; try again later', 'Too many sign-in attempts. Wait a few minutes, then try again.'],
  [500, 'internal error', 'internal error'],
])('a %i sign-in says why', async (status, message, shown) => {
  vi.spyOn(api, 'login').mockRejectedValue(new ApiError(status, message));
  const signedIn = vi.fn();
  render(
    <ApiContext.Provider value={api}>
      <Login onLoggedIn={signedIn} />
    </ApiContext.Provider>,
  );
  await userEvent.type(screen.getByLabelText('Access token', { selector: 'input' }), 'some-token');
  await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect((await screen.findByRole('alert')).textContent).toBe(shown);
  expect(signedIn).not.toHaveBeenCalled();
});

test('says where to sign in, and the button works before anything is typed', async () => {
  const login = vi.spyOn(api, 'login').mockResolvedValue(undefined as never);
  const signedIn = vi.fn();
  render(<Login onLoggedIn={signedIn} />);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sign in to UAM');
  const field = screen.getByLabelText('Access token', { selector: 'input' });
  expect(document.activeElement).toBe(field);
  const button = screen.getByRole('button', { name: 'Sign in' });
  await userEvent.click(button);
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Type or paste the access token. To see it, run uam web on the computer of UAM.',
  );
  expect(document.activeElement).toBe(field);
  expect(login).not.toHaveBeenCalled();
  await userEvent.type(field, 'some-token');
  expect(screen.queryByRole('alert')).toBeNull();
  await userEvent.click(button);
  expect(login).toHaveBeenCalledWith('some-token');
  expect(signedIn).toHaveBeenCalledTimes(1);
  // How to get the token is behind the mark at the name of the field, and no line on the page.
  expect(screen.getByText(/It prints the token/).closest('[hidden]')).toBeTruthy();
  expect(await about(userEvent.setup(), 'Access token')).toBe(
    'To see it, run uam web on the computer of UAM. It prints the token, also when UAM runs already.',
  );
});

test('the eye in the field shows the token', async () => {
  render(<Login onLoggedIn={vi.fn()} />);
  const field = screen.getByLabelText<HTMLInputElement>('Access token', { selector: 'input' });
  expect(field.type).toBe('password');
  await userEvent.click(screen.getByRole('button', { name: 'Show the token' }));
  expect(field.type).toBe('text');
});

test.each([
  ['localhost', undefined],
  ['127.0.0.1', undefined],
  ['[::1]', undefined],
  ['desk.example.com', 'desk.example.com'],
])('the address %s names the computer %s', (host, name) => expect(computerName(host)).toBe(name));

// Sign in (docs/guide/getting-started.md, "5. Open UAM and sign in"): the guide tells a blocked owner what the page says.
test('the guide gives the same advice as the page after too many attempts', () => {
  const guide = readFileSync(join(import.meta.dirname, '../../../../../docs/guide/getting-started.md'), 'utf8');
  expect(guide.replace(/\s+/g, ' ')).toContain('Wait a few minutes, then try again.');
});
