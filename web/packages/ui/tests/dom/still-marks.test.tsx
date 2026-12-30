import { act, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { SubagentMark } from '../../src/components/Subagents';
import { applyMotion } from '../../src/lib/motion';

afterEach(() => act(() => applyMotion('system')));

test('with the motion "Minimal" the mark of a running step stands still, and it follows a change of the setting', () => {
  applyMotion('minimal');
  const { container } = render(<SubagentMark status="running" />);
  const still = () => container.querySelector('[data-step-mark]')?.getAttribute('data-nd-marks');
  expect(still()).toBe('still');
  act(() => applyMotion('on'));
  expect(still()).toBeNull();
  act(() => applyMotion('minimal'));
  expect(still()).toBe('still');
});
