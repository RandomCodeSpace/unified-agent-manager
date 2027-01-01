import { Composer } from '@nodaic/chat';
import { InfoTip, Setting, SettingGroup, Switch } from '@nodaic/ui';
import { useState, type ReactNode } from 'react';
import {
  modelCatalog,
  offers,
  type Project,
  type Routine,
  type RoutineInput,
  type TaskDefaults,
  type ThreadPlace,
} from '../api';
import { visibleModels } from '../lib/models';
import {
  AUTOPILOT_HINT,
  AUTOPILOT_ON,
  EVENT_KINDS,
  firstRun,
  isEvent,
  placeLabel,
  ROUTINE_MODES,
  runTime,
  scheduleOf,
  SCHEDULE_KINDS,
  WEEKDAYS,
  type ScheduleKind,
} from '../lib/routines';
import { useApp, useSecond } from './common';
import { ModelPicker } from './composer/ModelMenu';
import { PERMISSION_LABEL, RISKS } from './composer/shared';
import { permissionOptions } from './composer/usePermissionSettings';
import { PlaceChoice } from './PlacePicker';
import { Input } from './ui/input';
import { Select } from './ui/select';

export function routineDraft(provider: string, model: string, r?: Routine) {
  const s = r?.schedule;
  const now = new Date();
  return {
    provider,
    model,
    name: r?.name ?? '',
    prompt: r?.prompt ?? '',
    mode: r?.mode ?? ('yolo' as RoutineInput['mode']),
    autopilot: !!r?.autopilot,
    subagents: r ? r.subagents !== false : false,
    my_computer: !!r?.my_computer,
    my_browser: !!r?.my_browser,
    place: r?.place ?? ({ mode: 'current' } as ThreadPlace),
    kind: s?.kind ?? ('weekdays' as ScheduleKind),
    date:
      s?.kind === 'once'
        ? s.date
        : new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + 1)).toISOString().slice(0, 10),
    time: s && 'time' in s ? s.time : '09:00',
    hours: String(s?.kind === 'hours' ? s.hours : 6),
    weekday: s?.kind === 'weekly' ? s.weekday : 1,
    label: s?.kind === 'issue_label' ? s.label : '',
    perDay: String(r?.max_runs_per_day ?? 24),
    minutes: String(r?.max_minutes ?? 30),
    credits: r?.budget?.credits ? String(r.budget.credits) : '',
  };
}
export type RoutineDraft = ReturnType<typeof routineDraft>;
export type DraftKey = Exclude<keyof RoutineDraft, 'provider'>;
export type NewRoutine = { projectId: string; draft: RoutineDraft };

export function firstWords(prompt: string) {
  const letters = Array.from(prompt.trim().replace(/\s+/g, ' '));
  if (letters.length <= 60) return letters.join('');
  return letters
    .slice(0, 60)
    .join('')
    .replace(/\s+\S*$/, (last, i) => (i >= 40 ? '' : last));
}

const schedule = (d: RoutineDraft) => scheduleOf(d.kind, d.time, d.weekday, Number(d.hours), d.label, d.date);

/** A change writes just its field. The service keeps the other budget limit and the settings of devices that are off. */
export function changeOf(d: RoutineDraft, key: DraftKey): Partial<RoutineInput> {
  switch (key) {
    case 'name':
      return { name: d.name.trim() };
    case 'credits':
      return { budget: { credits: Number(d.credits) } };
    case 'perDay':
      return { max_runs_per_day: Number(d.perDay) };
    case 'minutes':
      return { max_minutes: Number(d.minutes) };
    case 'kind':
    case 'date':
    case 'time':
    case 'hours':
    case 'weekday':
    case 'label':
      return { schedule: schedule(d) };
    default:
      return { [key]: d[key] };
  }
}

export function inputOf(d: RoutineDraft): RoutineInput {
  const { model, mode, prompt, autopilot, subagents, my_computer, my_browser, place } = d;
  return {
    name: d.name.trim() || firstWords(prompt),
    prompt,
    model,
    mode,
    autopilot,
    subagents,
    my_computer,
    my_browser,
    place,
    schedule: schedule(d),
    enabled: true,
    max_runs_per_day: Number(d.perDay),
    max_minutes: Number(d.minutes),
    ...(Number(d.credits) ? { budget: { credits: Number(d.credits) } } : {}),
  };
}

export function invalidField(d: RoutineDraft, key: DraftKey) {
  switch (key) {
    case 'name':
      return !d.name.trim() ? 'Give the routine a name.' : '';
    case 'prompt':
      return !d.prompt.trim() ? 'Say what the agent must do.' : '';
    case 'minutes':
      return validInteger(d.minutes, 720) ? '' : 'Set 1 to 720 minutes for a run.';
    case 'perDay':
      return validInteger(d.perDay, 100) ? '' : 'Set 1 to 100 runs a day.';
    case 'credits':
      return Number(d.credits) >= 0 && Number(d.credits) <= 1000000 ? '' : 'Set 0 to 1,000,000 credits.';
    case 'kind':
    case 'date':
    case 'time':
    case 'hours':
    case 'label':
    case 'weekday':
      if (d.kind === 'issue_label' && !d.label.trim()) return 'Enter a label.';
      if (isEvent(d.kind)) return '';
      if (d.kind === 'hours') return validInteger(d.hours, 24) ? '' : 'Set 1 to 24 hours.';
      if (d.kind === 'once' && !d.date) return 'Choose a date.';
      return d.time ? '' : 'Choose a time.';
    default:
      return '';
  }
}
function validInteger(s: string, max: number) {
  const n = Number(s);
  return Number.isInteger(n) && n >= 1 && n <= max;
}

export interface Fields {
  draft: RoutineDraft;
  target?: Project;
  edit?: boolean;
  change: (key: DraftKey, patch: Partial<RoutineDraft>, save?: boolean) => void;
  save?: (key: DraftKey) => void;
}

function RoutineModel({ draft: d, change }: Readonly<Fields>) {
  const { meta, settings } = useApp();
  const [open, setOpen] = useState(false);
  const catalog = modelCatalog(meta, d.provider);
  const hidden = catalog.length - visibleModels(catalog, settings.hidden_models?.[d.provider]).length;
  const { mode, autopilot } = d;
  const shown: TaskDefaults = { model: d.model, mode, provider: d.provider, effort: '', context_size: 'default' };
  return (
    <ModelPicker
      id="routine-model"
      shown={shown}
      catalog={catalog}
      hidden={hidden}
      modelLabel={d.model}
      face={{
        permission: PERMISSION_LABEL[mode],
        allowed: 0,
        work: autopilot ? { text: 'Autopilot', stale: false, autopilot: true } : undefined,
        risky: mode === 'yolo' || autopilot,
        executionChoice: true,
        risk: RISKS[(mode === 'yolo' ? 2 : 0) + (autopilot ? 1 : 0)],
      }}
      foot={[
        {
          label: 'Permissions',
          value: mode,
          hideLabel: true,
          showIcons: true,
          options: permissionOptions(false),
          info: ROUTINE_MODES.map((m) => `${m.label}: ${m.hint}`).join(' '),
          onValueChange: (mode: string) => {
            if (mode === 'safe' || mode === 'yolo') change('mode', { mode }, true);
          },
        },
        {
          label: 'Autopilot',
          beside: true,
          checked: autopilot,
          info: AUTOPILOT_HINT,
          onCheckedChange: (autopilot: boolean) => change('autopilot', { autopilot }, true),
        },
      ]}
      onSettings={({ model }) => {
        if (model) change('model', { model }, true);
      }}
      side="top"
      open={open}
      onOpenChange={setOpen}
    />
  );
}

export function RoutinePrompt({ fields, action }: Readonly<{ fields: Fields; action?: ReactNode }>) {
  const { draft: d, target, change, edit, save } = fields;
  const tree = target && !target.no_git && !target.scratch && offers(target, 'worktree');
  return (
    <>
      <Composer
        id="routine-form"
        rows={edit ? 2 : 4}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) {
            event.preventDefault();
            event.currentTarget.querySelector('textarea')?.focus();
          }
        }}
        size="large"
        className={
          edit ? 'min-h-32 content-between' : 'h-56 content-between @4xl:h-[clamp(14rem,calc(100cqh-9.5rem),38rem)]'
        }
        label="What the agent should do"
        placeholder="What must the agent do each time? For example: check the dependencies for updates and write a short summary of what changed."
        value={d.prompt}
        onValueChange={(prompt) => change('prompt', { prompt })}
        textArea={{ id: 'routine-prompt', autoFocus: !edit, onBlur: () => save?.('prompt') }}
        canSend={false}
        sendOnEnter={false}
        onSend={() => {}}
        bar={
          <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
            <RoutineModel {...fields} />
            {tree ? (
              <PlaceChoice
                routine
                project={target}
                place={d.place}
                onPlace={(place) => change('place', { place }, true)}
              />
            ) : (
              <span className="text-caption text-muted">{placeLabel(d.place, target?.scratch)}</span>
            )}
            <InfoTip label="how the runs work">
              {d.mode === 'yolo'
                ? 'With Allow all the agent runs commands and edits files, and nobody watches. The rules for Git and the limits still apply.'
                : ROUTINE_MODES[1].hint}{' '}
              {d.autopilot && `${AUTOPILOT_ON} `}
              Runs use the default effort and context size.
              {d.place.mode === 'worktree' &&
                ' Each run gets its own worktree and branch. Settling its thread removes the worktree, and the branch once it is merged.'}
            </InfoTip>
            {action}
          </div>
        }
      />
    </>
  );
}

/** When a new routine runs first, in the time of this browser. The schedule itself is in the time of the server. */
function Preview({ draft: d }: Readonly<{ draft: RoutineDraft }>) {
  const { meta } = useApp();
  const now = useSecond(true, 60_000);
  if (isEvent(d.kind))
    return <InfoTip label="the event">Checked every 5 minutes with gh or glab for this project's repository.</InfoTip>;
  const here = -new Date(now).getTimezoneOffset();
  const there = meta?.utc_offset ?? here;
  const at = invalidField(d, 'kind') ? null : firstRun(schedule(d), there, now);
  if (!at) return null;
  return (
    <div className="flex items-center gap-1">
      First run: {runTime(at.toISOString())}
      {(there !== here || d.kind === 'once') && (
        <InfoTip label="the first run">
          {there !== here &&
            d.kind !== 'hours' &&
            'The schedule uses the time of the server. The first run is in your time. '}
          {d.kind === 'once' && 'If UAM is off then, it runs at the next start, up to 12 hours later.'}
        </InfoTip>
      )}
    </div>
  );
}

export function RoutineWhen({ draft: d, edit, change, save }: Readonly<Fields>) {
  const { settings } = useApp();
  const items = [
    ...SCHEDULE_KINDS.map((item) => (item.value === 'weekdays' ? { ...item, label: 'Every weekday' } : item)),
    ...EVENT_KINDS.map((item) => ({ ...item, hidden: !settings.routine_events })),
  ];
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select
        aria-label="When"
        className={edit ? 'w-40 max-w-full' : 'min-w-40 flex-1'}
        value={d.kind}
        items={items}
        onValueChange={(kind) => change('kind', { kind: kind as ScheduleKind }, true)}
      />
      {d.kind === 'weekly' && (
        <Select
          aria-label="Day"
          value={String(d.weekday)}
          items={[1, 2, 3, 4, 5, 6, 0].map((day) => ({ value: String(day), label: WEEKDAYS[day] }))}
          onValueChange={(day) => change('weekday', { weekday: Number(day) }, true)}
        />
      )}
      {d.kind === 'issue_label' && (
        <Input
          aria-label="Label"
          required
          maxLength={100}
          placeholder="Label"
          spellCheck={false}
          value={d.label}
          onChange={(e) => change('label', { label: e.target.value })}
          onBlur={() => save?.('label')}
        />
      )}
      {d.kind === 'once' && (
        <Input
          aria-label="Date"
          type="date"
          required
          value={d.date}
          onChange={(e) => change('date', { date: e.target.value })}
          onBlur={() => save?.('date')}
        />
      )}
      {isEvent(d.kind) ? null : d.kind === 'hours' ? (
        <Input
          aria-label="Every how many hours (1 to 24)"
          className="w-24"
          type="number"
          inputMode="numeric"
          min={1}
          max={24}
          required
          value={d.hours}
          onChange={(e) => change('hours', { hours: e.target.value })}
          onBlur={() => save?.('hours')}
        />
      ) : (
        <>
          {edit && 'at'}
          <Input
            aria-label="At"
            type="time"
            className="w-32"
            required
            value={d.time}
            onChange={(e) => change('time', { time: e.target.value })}
            onBlur={() => save?.('time')}
          />
        </>
      )}
      {edit ? (
        <span className="text-caption text-muted">
          {isEvent(d.kind) ? 'Checked every 5 minutes' : 'time of the server'}
        </span>
      ) : (
        <Preview draft={d} />
      )}
    </div>
  );
}

export function RoutineLimits({ draft: d, change, save, edit }: Readonly<Fields>) {
  const items = [
    { key: 'perDay', text: 'Runs a day', short: 'runs a day,', name: 'Daily run limit', max: 100 },
    { key: 'minutes', text: 'Minutes for a run', short: 'min,', name: 'Stop a run after (minutes)', max: 720 },
    {
      key: 'credits',
      text: 'AI credits for a run',
      short: 'credits',
      name: 'Budget for each run (AI credits)',
      max: 1000000,
    },
  ] as const;
  return (
    <div className={edit ? 'flex flex-wrap items-center gap-2' : 'grid grid-cols-2 gap-3'}>
      {items.map(({ key, text, name, short, max }) => (
        <label key={key} className={edit ? 'flex items-center gap-2' : key === 'credits' ? 'col-span-2' : 'min-w-0'}>
          {!edit && <span className="mb-1 block text-caption text-muted">{text}</span>}
          <Input
            aria-label={name}
            type="number"
            className={edit ? (key === 'credits' ? 'w-24' : 'w-16') : 'w-full'}
            inputMode={key === 'credits' ? 'decimal' : 'numeric'}
            min={key === 'credits' ? 0 : 1}
            max={max}
            step={key === 'credits' ? 'any' : 1}
            placeholder={key === 'credits' ? 'No limit' : undefined}
            required={key !== 'credits'}
            value={d[key]}
            onChange={(e) => change(key, { [key]: e.target.value })}
            onBlur={() => save?.(key)}
          />
          {edit && short}
        </label>
      ))}
    </div>
  );
}

export function RoutineAccess({ draft: d, edit, change }: Readonly<Fields>) {
  const { settings } = useApp();
  const items = [
    {
      key: 'subagents',
      title: 'Subagents',
      on: 'The agent can start subagents when the message asks for them. They cost more and use the budget of the run.',
    },
    {
      key: 'my_computer',
      title: 'My computer',
      on: 'High risk. The agent runs the commands on your list on your Windows computer, and nobody watches. It asks before each other command.',
    },
    {
      key: 'my_browser',
      title: 'My browser',
      on: 'High risk. The agent uses the Edge or Chrome on your computer, with your sign-ins, and nobody watches.',
    },
  ] as const;
  const rows = items.map(({ key, title, on }) => {
    if (key !== 'subagents' && !settings[key]) return null;
    const control = {
      checked: d[key],
      onCheckedChange: (checked: boolean) => change(key, { [key]: checked }, true),
    };
    return edit ? (
      <label key={key} className="flex flex-wrap items-center gap-2">
        <Switch aria-label={title} {...control} />
        {title}
        {d[key] && key !== 'subagents' && <span className="text-caption text-warning">High risk</span>}
      </label>
    ) : (
      <Setting key={key} title={title} info={on} risk={d[key] && key !== 'subagents'} {...control} />
    );
  });
  return edit ? (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">{rows}</div>
  ) : (
    <SettingGroup aria-label="The agent can use">{rows}</SettingGroup>
  );
}
