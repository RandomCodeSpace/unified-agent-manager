import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { RadioGroup } from '@nodaic/ui';
import { Checkbox } from '../../src/components/ui/checkbox';
import { Textarea } from '../../src/components/ui/textarea';
import { checked } from './render';

const styles = readFileSync(createRequire(import.meta.url).resolve('@nodaic/ui/styles.css'), 'utf8');

test('a textarea is the input well without a height, three rows unless told otherwise', async () => {
  const onChange = vi.fn();
  render(
    <>
      <Textarea aria-label="Notes" onChange={onChange} />
      <Textarea aria-label="Long" rows={6} />
    </>,
  );
  const notes = screen.getByRole('textbox', { name: 'Notes' });
  expect(notes.getAttribute('rows')).toBe('3');
  // Its class in the design system lets the reader pull it taller.
  expect(styles).toMatch(/\.nd-textarea\s*\{[^}]*resize:\s*vertical/);
  expect(notes.classList.contains('nd-textarea')).toBe(true);
  expect(notes.className).not.toMatch(/\bh-(7|8|9)\b/);
  expect(screen.getByRole('textbox', { name: 'Long' }).getAttribute('rows')).toBe('6');
  await userEvent.type(notes, 'hi');
  expect(onChange).toHaveBeenCalledTimes(2);
});

test('a checkbox toggles from a click and from the keyboard, and a disabled one does not', async () => {
  const onCheckedChange = vi.fn();
  render(
    <>
      <Checkbox aria-label="Include tests" onCheckedChange={onCheckedChange} />
      <Checkbox aria-label="Locked" disabled />
    </>,
  );
  const box = screen.getByRole('checkbox', { name: 'Include tests' });
  expect(checked(box)).toBe('false');
  await userEvent.click(box);
  expect(checked(box)).toBe('true');
  expect(onCheckedChange).toHaveBeenLastCalledWith(true);
  box.focus();
  await userEvent.keyboard(' ');
  expect(checked(box)).toBe('false');
  const locked = screen.getByRole('checkbox', { name: 'Locked' });
  await userEvent.click(locked);
  expect(checked(locked)).toBe('false');
});

test('a radio group keeps exactly one choice', async () => {
  const onValueChange = vi.fn();
  render(
    <RadioGroup
      aria-label="Install"
      defaultValue="dev"
      onValueChange={onValueChange}
      options={[
        { value: 'dev', label: 'Dev dependency' },
        { value: 'npx', label: 'Run with npx' },
      ]}
    />,
  );
  const dev = screen.getByRole('radio', { name: 'Dev dependency' });
  const npx = screen.getByRole('radio', { name: 'Run with npx' });
  expect(checked(dev)).toBe('true');
  await userEvent.click(npx);
  expect(checked(npx)).toBe('true');
  expect(checked(dev)).toBe('false');
  expect(onValueChange).toHaveBeenLastCalledWith('npx');
});
