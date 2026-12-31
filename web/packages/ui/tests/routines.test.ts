import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ROUTINE_MODES,
  autopilotHint,
  clockText,
  describeSchedule,
  doneRun,
  doneText,
  firstRun,
  outcomeLabel,
  outcomeTone,
  placeLabel,
  routineModeLabel,
  scheduleOf,
  untilText,
  weekTime,
} from '../src/lib/routines.ts';

test('a schedule reads in plain words', () => {
  assert.equal(describeSchedule({ kind: 'weekdays', time: '09:00' }, 'en-GB'), 'Every weekday at 09:00');
  assert.equal(describeSchedule({ kind: 'daily', time: '18:30' }, 'en-GB'), 'Every day at 18:30');
  assert.equal(describeSchedule({ kind: 'weekly', time: '08:00', weekday: 1 }, 'en-GB'), 'Every Monday at 08:00');
  // The time reads as the form's time field shows it in that locale.
  assert.match(describeSchedule({ kind: 'daily', time: '18:30' }, 'en-US'), /^Every day at 06:30\sPM$/);
  assert.match(clockText('09:00', 'en-US'), /^09:00\sAM$/);
  assert.equal(clockText('bad', 'en-GB'), 'bad');
  assert.equal(describeSchedule({ kind: 'hours', hours: 1 }), 'Every hour');
  assert.equal(describeSchedule({ kind: 'hours', hours: 6 }), 'Every 6 hours');
  assert.equal(describeSchedule({ kind: 'issue_label', label: 'bug' }), 'When an issue gets the label bug');
  assert.equal(describeSchedule({ kind: 'pipeline_failed' }), 'When a pipeline fails on the default branch');
  const year = new Date().getFullYear();
  assert.equal(
    describeSchedule({ kind: 'once', date: `${year}-12-24`, time: '02:00' }, 'en-GB'),
    'Once on 24 Dec at 02:00',
  );
  assert.equal(
    describeSchedule({ kind: 'once', date: `${year + 1}-01-02`, time: '02:00' }, 'en-GB'),
    `Once on 2 Jan ${year + 1} at 02:00`,
  );
});

test('a one-time routine that is done says how it went, with the time', () => {
  const at = new Date(2026, 11, 24, 2, 0).toISOString();
  const run = { id: 'a', at, trigger: 'schedule', outcome: 'finished' } as const;
  const later = { ...run, id: 'b', trigger: 'manual' } as const;
  assert.equal(doneText({ done_run: 'a', runs: [later, run] }, 'en-GB'), 'Ran 24 Dec, 02:00');
  assert.equal(doneRun({ done_run: 'a', runs: [later, run] })?.id, 'a');
  assert.equal(
    doneText({ done_run: 'a', runs: [{ ...run, trigger: 'missed', outcome: 'skipped' }] }, 'en-GB'),
    'Missed 24 Dec, 02:00',
  );
  assert.equal(doneText({ done_run: 'a', runs: [{ ...run, outcome: 'skipped' }] }, 'en-GB'), 'Skipped 24 Dec, 02:00');
  // Before its time, and once its run left the history, there is nothing to say.
  assert.equal(doneText({ runs: [run] }), undefined);
  assert.equal(doneText({ done_run: 'gone', runs: [run] }), undefined);
});

test('the form sends only the fields its kind takes', () => {
  assert.deepEqual(scheduleOf('hours', '09:00', 3, 6), { kind: 'hours', hours: 6 });
  assert.deepEqual(scheduleOf('weekly', '09:00', 3, 6), { kind: 'weekly', time: '09:00', weekday: 3 });
  assert.deepEqual(scheduleOf('weekdays', '07:15', 3, 6), { kind: 'weekdays', time: '07:15' });
  assert.deepEqual(scheduleOf('issue_label', '07:15', 3, 6, ' bug '), { kind: 'issue_label', label: 'bug' });
  assert.deepEqual(scheduleOf('request_opened', '07:15', 3, 6, 'bug'), { kind: 'request_opened' });
  assert.deepEqual(scheduleOf('once', '07:15', 3, 6, 'bug', '2026-12-24'), {
    kind: 'once',
    date: '2026-12-24',
    time: '07:15',
  });
});

test('a routine’s mode and its autopilot choice read together; the form offers the mode alone', () => {
  assert.equal(routineModeLabel({ mode: 'yolo', autopilot: true }), 'Allow all with autopilot');
  assert.equal(routineModeLabel({ mode: 'yolo', autopilot: false }), 'Allow all');
  assert.equal(routineModeLabel({ mode: 'safe', autopilot: false }), 'Safe');
  assert.equal(routineModeLabel({ mode: 'safe', autopilot: true }), 'Safe with autopilot');
  // Autopilot is a choice of its own, so no mode carries it.
  assert.deepEqual(
    ROUTINE_MODES.map((m) => m.value),
    ['yolo', 'safe'],
  );
  assert.match(autopilotHint(false), /one turn/);
  assert.match(autopilotHint(true), /turn after turn/);
});

test('a running run whose task waits for the owner says what it needs', () => {
  assert.equal(outcomeLabel({ outcome: 'running' }, 'working'), 'Running');
  assert.equal(outcomeLabel({ outcome: 'running' }, 'awaiting_permission'), 'Needs permission');
  assert.equal(outcomeLabel({ outcome: 'running' }, 'awaiting_answer'), 'Needs answer');
  assert.equal(outcomeTone({ outcome: 'running' }, 'awaiting_answer'), 'attention');
  assert.equal(outcomeLabel({ outcome: 'time_limit' }), 'Stopped at the time limit');
  assert.equal(outcomeTone({ outcome: 'failed' }), 'error');
  assert.equal(outcomeTone({ outcome: 'skipped' }), 'muted');
});

test('the next run reads as a distance', () => {
  const now = Date.parse('2026-10-01T09:00:00Z');
  assert.equal(untilText('2026-10-01T09:00:20Z', now), 'now');
  assert.equal(untilText('2026-10-01T09:05:00Z', now), 'in 5 min');
  assert.equal(untilText('2026-10-01T12:00:00Z', now), 'in 3 h');
  assert.equal(untilText('2026-10-04T09:00:00Z', now), 'in 3 days');
  // A clock's next run is at most a week ahead: its day's name is enough beside the distance. No zone: the browser's own.
  assert.equal(weekTime('2026-10-01T09:05:00', 'en-GB'), 'Thu 09:05');
});

test('where a routine runs reads in the words of its form', () => {
  assert.equal(placeLabel(undefined), 'Project folder');
  assert.equal(placeLabel({ mode: 'current' }), 'Project folder');
  assert.equal(placeLabel({ mode: 'worktree' }), 'New worktree');
  assert.equal(placeLabel({ mode: 'worktree', base: 'origin/main' }), 'New worktree from origin/main');
  // No Project has no shared folder: each run gets one of its own.
  assert.equal(placeLabel(undefined, true), 'New folder for each run');
});

test('the first run goes by the clock of the server, whatever the zone of the browser', () => {
  const singapore = 480;
  // Thursday 31 December 2026, 19:40 UTC: Friday 03:40 in Singapore.
  const now = Date.UTC(2026, 11, 31, 19, 40, 12);
  const at = (...run: Parameters<typeof firstRun>) => firstRun(...run)?.toISOString();
  assert.equal(at({ kind: 'daily', time: '09:00' }, singapore, now), '2027-01-01T01:00:00.000Z');
  assert.equal(at({ kind: 'daily', time: '03:00' }, singapore, now), '2027-01-01T19:00:00.000Z');
  // Friday there, so the next weekday after 03:00 is Monday.
  assert.equal(at({ kind: 'weekdays', time: '03:00' }, singapore, now), '2027-01-03T19:00:00.000Z');
  assert.equal(at({ kind: 'weekly', time: '09:00', weekday: 5 }, singapore, now), '2027-01-01T01:00:00.000Z');
  assert.equal(at({ kind: 'weekly', time: '09:00', weekday: 4 }, singapore, now), '2027-01-07T01:00:00.000Z');
  assert.equal(at({ kind: 'hours', hours: 6 }, singapore, now), '2027-01-01T01:40:00.000Z');
  assert.equal(at({ kind: 'once', date: '2027-01-01', time: '04:00' }, singapore, now), '2026-12-31T20:00:00.000Z');
  assert.equal(at({ kind: 'once', date: '2027-01-01', time: '03:00' }, singapore, now), undefined);
  assert.equal(at({ kind: 'issue_label', label: 'bug' }, singapore, now), undefined);
});
