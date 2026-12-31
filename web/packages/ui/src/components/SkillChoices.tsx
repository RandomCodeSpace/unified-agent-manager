import { useEffect, useId, useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError, type SkillOption } from '../api';
import { byCodeUnit } from '../lib/order';
import { Note } from './common';
import { Checkbox } from './ui/checkbox';
import { Spinner } from './ui/spinner';
import { Switch } from './ui/switch';

interface Options {
  key: string;
  skills: SkillOption[] | null;
  project?: string[];
  error: string;
}

/** The skills a Thread of the Project can be offered and the Project's own list, read once per Project. */
export function useSkillOptions(projectId: string): Options {
  const api = useApi();
  const [state, setState] = useState<Options>({ key: '', skills: null, error: '' });
  useEffect(() => {
    let current = true;
    api.projectSkills(projectId).then(
      (r) => current && setState({ key: projectId, skills: r.skills, project: r.project_skills, error: '' }),
      (e: unknown) => current && setState({ key: projectId, skills: null, error: describeError(e) }),
    );
    return () => {
      current = false;
    };
  }, [api, projectId]);
  return state.key === projectId ? state : { key: projectId, skills: null, error: '' };
}

/** The skills to check, and after them the chosen ones that are not installed. */
export function SkillList({
  skills,
  chosen,
  disabled,
  onToggle,
}: Readonly<{ skills: SkillOption[]; chosen: string[]; disabled?: boolean; onToggle: (name: string) => void }>) {
  const missing = chosen.filter((name) => !skills.some((s) => s.name === name));
  return (
    <ul aria-label="Skills" className="flex flex-col gap-1">
      {skills.map((s) => (
        <li key={s.name}>
          <Checkbox checked={chosen.includes(s.name)} disabled={disabled} onCheckedChange={() => onToggle(s.name)}>
            <span className="flex min-w-0 flex-col">
              <span>{s.name} </span>
              {s.description && <span className="line-clamp-2 text-caption text-muted">{s.description}</span>}
            </span>
          </Checkbox>
        </li>
      ))}
      {missing.map((n) => (
        <li key={n} className="py-1.5 text-ui text-muted">
          {n} <span className="text-caption">(not installed)</span>
        </li>
      ))}
    </ul>
  );
}

/** The list with one skill more or less. */
export const withSkill = (from: string[], name: string) =>
  from.includes(name) ? from.filter((n) => n !== name) : [...from, name].sort(byCodeUnit);

/**
 * Which skills the agent of a Thread is offered, besides UAM's own: every skill, or only the ones checked. A request
 * carries a skill's name and no more, so the list is for what the agent may use, not for saving context.
 * An absent `value` inherits the Project's list; picking every skill while the Project has a list names every skill
 * found now. The Project's own list is in Edit project (project/ProjectSkills.tsx).
 */
export function SkillChoices({
  projectId,
  value,
  reason,
  onChange,
}: Readonly<{
  projectId: string;
  /** The chosen names; absent offers the Project's list. */
  value?: string[];
  /** Why the list cannot change: a started Thread keeps the list it began with. */
  reason?: string;
  onChange: (value: string[] | undefined) => void;
}>) {
  const id = useId();
  const { skills, project, error } = useSkillOptions(projectId);
  const effective = value ?? project;
  const names = skills?.map((s) => s.name) ?? [];
  // Over a Project list the Thread says every skill by naming each one found.
  const everyNamed =
    project !== undefined &&
    value !== undefined &&
    names.length > 0 &&
    value.length === names.length &&
    names.every((n) => value.includes(n));
  const every = effective === undefined || everyNamed;
  const setEvery = (on: boolean) => {
    if (on) onChange(project ? names : undefined);
    else onChange(everyNamed ? undefined : names);
  };
  const toggle = (name: string) => onChange(withSkill(effective ?? names, name));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-h-8 items-center gap-2 pointer-coarse:min-h-11">
        <span className="flex-1 text-ui text-ink">Every skill</span>
        <Switch
          aria-label="Every skill"
          aria-describedby={`${id}-note`}
          checked={every}
          disabled={!!reason || !skills}
          onCheckedChange={setEvery}
        />
      </div>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      {!skills && !error && <Spinner className="size-4 self-center text-muted" />}
      {skills && !every && (
        <SkillList
          // A started Thread lists only what it pinned.
          skills={reason ? skills.filter((s) => effective.includes(s.name)) : skills}
          chosen={effective}
          disabled={!!reason}
          onToggle={toggle}
        />
      )}
      <p id={`${id}-note`} className="text-caption text-muted">
        {skills && !every && `${effective.filter((n) => names.includes(n)).length} of ${names.length} offered. `}
        UAM's own skills are always offered. A skill costs a request only its name.
        {reason ? ` ${reason}` : ' Fixed when the thread starts. The Project default is in Edit project.'}
      </p>
    </div>
  );
}
