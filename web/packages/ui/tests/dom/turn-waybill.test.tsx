import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import type { Item, TurnTiming } from '../../src/api';
import { Transcript } from '../../src/components/Transcript';

const at = (s: number) => `2026-10-09T12:00:${String(s).padStart(2, '0')}Z`;
const items: Item[] = [
  { id: 'owner', kind: 'user', text: 'Fix it', time: at(0) },
  { id: 'answer', kind: 'assistant', text: 'Fixed.', time: at(5) },
];
const luna: TurnTiming = {
  id: 'luna',
  user_item_id: 'owner',
  started_at: at(0),
  ended_at: at(54),
  paused_ms: 6000,
  state: 'completed',
  model: 'gpt-6-luna',
  input_tokens: 128412,
  cache_read_tokens: 116894,
  output_tokens: 1214,
  calls: 3,
  generation_ms: 31200,
  nano_aiu: 421_500_000,
  premium_cost: 1,
};
const flash: TurnTiming = {
  id: 'flash',
  user_item_id: 'owner',
  started_at: at(0),
  ended_at: at(6),
  state: 'completed',
  model: 'ollama/deepseek-v4.1-flash',
  input_tokens: 16838,
  cache_read_tokens: 8514,
  output_tokens: 61,
  calls: 1,
  generation_ms: 1825,
};

const show = (timing: TurnTiming, ...followUps: TurnTiming[]) =>
  render(
    <Transcript
      sessionId="task"
      items={items}
      turnTimings={[timing, ...followUps]}
      interactions={[]}
      subagents={[]}
      live={false}
      working={false}
      provider="copilot"
      workdir="/w"
    />,
  );
const sections = (list: HTMLElement) =>
  Object.fromEntries(
    [...list.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]),
  );
const waybill = () => screen.findByLabelText("This turn's waybill");

test("the end line's time opens the turn's details, which hold its waybill; nothing is a dialog", async () => {
  const user = userEvent.setup();
  show(luna);
  // The line says the time alone, without "Took"; the owner's wait is in the details' time split.
  const button = screen.getByRole('button', { name: /^48s ?\. Show this turn's details$/ });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(button.closest('[data-history-anchor^="turn-head-"]')).toBeTruthy();
  // The line is the turn's last row, under the reply, not inside it.
  expect(button.closest('[data-history-anchor="answer"]')).toBeNull();
  expect(screen.queryByLabelText("This turn's waybill")).toBeNull();
  await user.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText(/^Model 31s · waiting on you 6s · ended /)).toBeTruthy();
  expect(await waybill()).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('a priced turn opens and closes by keyboard: weight, carrier, postage with its premium multiplier sum, route with paused time', async () => {
  const user = userEvent.setup();
  show(luna);
  const button = screen.getByRole('button', { name: /^48s ?\. (?:Show|Hide) this turn's details$/ });
  button.focus();
  await user.keyboard('{Enter}');
  expect(sections(await waybill())).toEqual({
    Tokens: '128.4K in · 116.9K cache reads (91%) · 1,214 out',
    Model: 'gpt-6-luna',
    // The per-call multipliers added up are not the Thread's premium request count (F-02).
    Cost: '0.42 AI credits · premium multiplier sum 1',
    Steps: '3 model calls · 31s generating · 6s paused',
  });
  await user.keyboard('{Enter}');
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(button);
});

test('a turn without credits reads Unpriced, with no premium line and no paused time', async () => {
  const user = userEvent.setup();
  show(flash);
  await user.click(screen.getByRole('button', { name: /^6s ?\. (?:Show|Hide) this turn's details$/ }));
  const list = await waybill();
  const read = sections(list);
  expect(read.Cost).toBe('Unpriced · the provider reported no cost for this turn');
  expect(read.Steps).toBe('1 model call · 2s generating');
  expect(within(list).queryByText(/premium/)).toBeNull();
});

test('credits with no premium cost show no premium line', async () => {
  const user = userEvent.setup();
  show({ ...luna, premium_cost: 0 });
  await user.click(screen.getByRole('button', { name: /^48s ?\. (?:Show|Hide) this turn's details$/ }));
  expect(sections(await waybill()).Cost).toBe('0.42 AI credits');
});

test('a background result the provider delivered in a turn of its own counts toward the time and the waybill', async () => {
  const user = userEvent.setup();
  // No user message: the same visible turn, ended after the owner's part.
  show(luna, {
    id: 'follow',
    started_at: at(57),
    ended_at: at(59),
    state: 'completed',
    calls: 2,
    generation_ms: 1800,
    output_tokens: 86,
  });
  await user.click(screen.getByRole('button', { name: /^53s ?\. Show this turn's details$/ }));
  expect(sections(await waybill()).Steps).toBe('5 model calls · 33s generating · 6s paused');
});
