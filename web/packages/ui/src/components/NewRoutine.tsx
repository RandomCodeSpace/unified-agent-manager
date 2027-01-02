import { useState, type ReactNode } from 'react';
import { useApi } from '../ApiContext';
import { describeError, resolveTaskDefaults, type Project, type Routine } from '../api';
import { keysTaken } from '../lib/overlays';
import { sameData } from '../lib/sameProps';
import { Note, useApp } from './common';
import { RoutinesProjectPicker } from './ProjectPicker';
import {
  firstWords,
  inputOf,
  invalidField,
  routineDraft,
  RoutineAccess,
  RoutineLimits,
  RoutinePrompt,
  RoutineWhen,
  type Fields,
  type NewRoutine as Draft,
} from './routineFields';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { PageHead } from './common/PageHead';

export function NewRoutine({
  leading,
  projects,
  project,
  drafts,
  onClose,
  onSaved,
}: Readonly<{
  leading?: ReactNode;
  projects: Project[];
  project?: Project;
  drafts: Map<string, Draft>;
  onClose: () => void;
  onSaved: (r: Routine) => void;
}>) {
  const api = useApi();
  const { meta, settings } = useApp();
  const key = project?.id ?? '';
  const [start] = useState((): Draft => {
    const defaults = resolveTaskDefaults(meta, settings.task_defaults, settings.hidden_models);
    return {
      projectId: project?.id ?? projects[0]?.id ?? '',
      draft: routineDraft(defaults?.provider ?? '', defaults?.model ?? ''),
    };
  });
  const [value, setValue] = useState(() => drafts.get(key) ?? start);
  const { projectId, draft } = value;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const target = projects.find((p) => p.id === projectId);
  const valid =
    !!target &&
    !!draft.model &&
    !invalidField(draft, 'prompt') &&
    !invalidField(draft, 'kind') &&
    !invalidField(draft, 'perDay') &&
    !invalidField(draft, 'minutes') &&
    !invalidField(draft, 'credits');
  function keep(next: Draft) {
    setValue(next);
    const { name, prompt } = next.draft;
    const said = { ...next, draft: { ...next.draft, name: name.trim(), prompt: prompt.trim() } };
    // As it started there is nothing to lose, and an update of the page need not wait for it.
    if (sameData(said, start)) drafts.delete(key);
    else drafts.set(key, next);
    setError('');
  }
  const fields: Fields = { draft, target, change: (_, patch) => keep({ ...value, draft: { ...draft, ...patch } }) };
  async function create() {
    if (!valid || busy) return;
    setBusy(true);
    try {
      const saved = await api.createRoutine(
        projectId,
        inputOf({
          ...draft,
          my_computer: !!settings.my_computer && draft.my_computer,
          my_browser: !!settings.my_browser && draft.my_browser,
        }),
      );
      if (drafts.get(key) === value) drafts.delete(key);
      onSaved(saved);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  const submit = (short: boolean) => (
    <Button
      variant="primary"
      className={short ? '@4xl:hidden' : 'ml-auto @max-4xl:hidden'}
      aria-label="Create routine"
      loading={busy}
      disabled={!valid}
      onClick={() => void create()}
    >
      {short ? 'Create' : 'Create routine'}
    </Button>
  );
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape closes the editor from any field
    <section
      aria-label="New routine"
      className="@container flex min-h-0 flex-1 flex-col text-ui"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !keysTaken() && !e.nativeEvent.isComposing) {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain @4xl:flex-row @4xl:overflow-hidden">
        <div className="flex min-w-0 flex-col @4xl:flex-1">
          <PageHead
            leading={leading}
            crumbs={[
              {
                id: 'project',
                label: (
                  <RoutinesProjectPicker
                    projects={projects}
                    value={projectId}
                    onPick={(id) => {
                      if (id && id !== projectId)
                        keep({ projectId: id, draft: { ...draft, place: { mode: 'current' } } });
                    }}
                  />
                ),
              },
            ]}
            title="New routine"
            close="Close new routine"
            onClose={onClose}
          >
            {submit(true)}
          </PageHead>
          <div className="min-h-0 px-4 py-4 @4xl:overflow-y-auto @4xl:px-6">
            <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
              <RoutinePrompt fields={fields} action={submit(false)} />
              {error && (
                <Note tone="error" role="alert">
                  {error}
                </Note>
              )}
            </fieldset>
          </div>
        </div>
        <fieldset
          disabled={busy}
          className="flex min-w-0 flex-col gap-6 bg-rail px-5 py-4 @4xl:w-78 @4xl:shrink-0 @4xl:overflow-y-auto"
        >
          <div className="flex flex-col gap-2">
            <h2 className="font-semibold">When</h2>
            <RoutineWhen {...fields} />
          </div>
          <label htmlFor="routine-name" className="flex flex-col gap-2">
            <span className="font-semibold">Name</span>
            <Input
              id="routine-name"
              aria-label="Name"
              placeholder={firstWords(draft.prompt) || 'The first words of the prompt'}
              value={draft.name}
              onChange={(e) => fields.change('name', { name: e.target.value })}
            />
          </label>
          <div className="flex flex-col gap-2">
            <h2 className="font-semibold">Limits</h2>
            <RoutineLimits {...fields} />
          </div>
          <div>
            <h2 className="mb-2 font-semibold">The agent can use</h2>
            <RoutineAccess {...fields} />
          </div>
        </fieldset>
      </div>
    </section>
  );
}
