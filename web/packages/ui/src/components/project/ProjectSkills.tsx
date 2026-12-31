import { Field } from '@nodaic/ui';
import type { Project } from '../../api';
import type { Saved } from '../../lib/useSaved';
import { Note } from '../common';
import { SkillList, useSkillOptions, withSkill } from '../SkillChoices';
import { Switch } from '../ui/switch';

/** Which skills the new threads of a project are offered, besides those of UAM: every one, or only the checked ones. */
export function ProjectSkills({
  project,
  choice,
}: Readonly<{ project: Project; choice: Saved<string[] | undefined> }>) {
  const { skills, error } = useSkillOptions(project.id);
  const { value } = choice;
  const names = skills?.map((s) => s.name) ?? [];
  const put = (next: string[] | undefined) => choice.put({ value: next, back: { value } });
  const said = value
    ? `${value.filter((name) => names.includes(name)).length} of ${names.length} offered`
    : names.length
      ? `${names.join(', ')} and each new one`
      : 'Each new one';
  return (
    <Field
      row
      label="Skills"
      hint="For new threads. UAM’s own are always there."
      answer={choice.answer}
      action={
        error ? (
          <Note tone="error" role="alert">
            {error}
          </Note>
        ) : (
          skills && (
            <Note className="min-w-0 truncate my-[3px]">
              <span title={value ? undefined : said}>{said}</span>
            </Note>
          )
        )
      }
    >
      <Switch checked={!value} disabled={!skills} onCheckedChange={(on) => put(on ? undefined : names)}>
        Every skill
      </Switch>
      {skills && value && (
        <div className="mt-1 max-h-64 overflow-y-auto overscroll-contain px-1">
          <SkillList skills={skills} chosen={value} onToggle={(name) => put(withSkill(value, name))} />
        </div>
      )}
    </Field>
  );
}
