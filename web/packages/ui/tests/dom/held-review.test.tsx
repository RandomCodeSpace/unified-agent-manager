import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { Interaction } from '../../src/api';
import { DecidedRow } from '../../src/components/interactions/parts';

// Allow all no longer holds requests for a review; a conversation recorded while it did still shows them.
test('a held request a reviewer approved reads as reviewed', () => {
  const ix: Interaction = {
    id: 'p',
    kind: 'permission',
    title: 'Run command',
    detail: 'eval "$BUILD"',
    state: 'answered',
    resolution: 'allowed (reviewed)',
    time: '2026-12-04T00:00:00Z',
  };
  render(<DecidedRow interaction={ix} />);
  expect(screen.getByText('reviewed')).toBeTruthy();
});
