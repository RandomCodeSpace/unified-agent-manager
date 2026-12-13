import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { Item } from '../../src/api';
import { ToolRow } from '../../src/components/Transcript';
import { ToolText } from '../../src/components/ui/uam';

const call = (id: string, name: string, input: string): Item => ({
  id,
  kind: 'tool',
  time: '2026-12-13T10:00:00Z',
  tool: { name, status: 'completed', input },
});

test("a UAM tool's row shows the u mark and its word in the accent, with its own name as the tooltip", () => {
  const view = render(<ToolRow item={call('c1', 'uam_publish', '{"path":"report.html"}')} live={false} />);
  const label = view.container.querySelector('[data-uam-tool]')!;
  expect(label.getAttribute('data-uam-tool')).toBe('uam_publish');
  expect(label.getAttribute('title')).toBe('uam_publish');
  expect(label.classList.contains('text-accent')).toBe(true);
  expect(label.querySelector('svg circle')?.getAttribute('class')).toContain('fill-accent');
  expect(label.textContent).toBe('UAM Publish');
  const row = view.container.querySelector('button')!;
  expect(row.textContent).toContain('report.html');
  expect(row.textContent).not.toContain('uam_publish');
  // Its actions still name the tool as it is called.
  expect(view.getByRole('button', { name: 'Actions for uam_publish report.html' })).toBeTruthy();
});

test('a load of the uam skill reads UAM guide without repeating its argument; another skill and tool keep their names', () => {
  const guide = render(<ToolRow item={call('c2', 'skill', '{"skill":"uam"}')} live={false} />);
  const label = guide.container.querySelector('[data-uam-tool]')!;
  expect(label.getAttribute('title')).toBe('skill');
  expect(label.textContent).toBe('UAM guide');
  expect(guide.container.querySelector('button')!.textContent).not.toMatch(/guide.*uam/);
  guide.unmount();
  for (const [name, input, text] of [
    ['bash', '{"command":"ls"}', 'bashls'],
    ['skill', '{"skill":"docs"}', 'skilldocs'],
  ]) {
    const view = render(<ToolRow item={call(name, name, input)} live={false} />);
    expect(view.container.querySelector('[data-uam-tool]')).toBeNull();
    expect(view.container.querySelector('.text-accent')).toBeNull();
    expect(view.container.querySelector('button')!.textContent).toContain(text);
    view.unmount();
  }
});

test('a caption naming a UAM tool draws it with the mark; any other caption stays text', () => {
  const view = render(
    <p>
      <ToolText text="Needs permission: uam_send" />
    </p>,
  );
  expect(view.container.textContent).toBe('Needs permission: UAM Message thread');
  expect(view.container.querySelector('[data-uam-tool]')?.getAttribute('title')).toBe('uam_send');
  view.rerender(
    <p>
      <ToolText text="Running: bash uam_send" />
    </p>,
  );
  expect(view.container.textContent).toBe('Running: bash uam_send');
  expect(view.container.querySelector('[data-uam-tool]')).toBeNull();
});
