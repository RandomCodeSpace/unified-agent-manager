import { Heading as NdHeading } from '@nodaic/ui';
import { useState, type FormEvent } from 'react';
import { DEFAULT_COMMIT_PROMPT, DEFAULT_MR_PROMPT, type Settings } from '../../api';
import { useApp, Note } from '../common';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { Textarea } from '../ui/textarea';
import { PendingSection, Section, type AddSetting, type SearchSources, type SettingsSave } from './parts';

type GitPatch = Pick<Settings, 'commit_prompt' | 'gitlab_mr_prompt' | 'coauthor'>;
type SaveResult = boolean | void | Promise<boolean | void>;

/** Agents' commit and pull or merge request instructions, and the co-author trailer of their commits. */
export function GitSettings({
  settings,
  saving,
  onSave,
}: Readonly<{ settings: Settings; saving: boolean; onSave: (patch: GitPatch) => SaveResult }>) {
  const coauthor = settings.coauthor ?? { enabled: false, name: '' };
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Instructions
        id="git-commit-prompt"
        label="Commit messages"
        help="Empty uses the default, Conventional Commits."
        placeholder={DEFAULT_COMMIT_PROMPT}
        saved={settings.commit_prompt ?? ''}
        saving={saving}
        onSave={(commit_prompt) => onSave({ commit_prompt })}
      />
      <Instructions
        id="git-mr-prompt"
        label="Pull and merge requests"
        help="When an agent opens a merge request without a description, the Utility model writes one with these instructions too. Empty uses the default."
        placeholder={DEFAULT_MR_PROMPT}
        saved={settings.gitlab_mr_prompt ?? ''}
        saving={saving}
        onSave={(gitlab_mr_prompt) => onSave({ gitlab_mr_prompt })}
      />
      <div data-setting="git-coauthor" className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <NdHeading level={3} size="s">
            Co-author
          </NdHeading>
          <Note id="git-coauthor-description">
            Add a Co-authored-by trailer to agents' commits. Off: commits carry no AI credit.
          </Note>
        </div>
        <Switch
          aria-label="Co-author"
          aria-describedby="git-coauthor-description"
          checked={!!coauthor.enabled}
          disabled={saving}
          onCheckedChange={(enabled) => void onSave({ coauthor: { ...coauthor, enabled } })}
          className="mt-0.5"
        />
      </div>
      {coauthor.enabled && (
        <CoAuthorName
          saved={coauthor.name ?? ''}
          saving={saving}
          onSave={(name) => onSave({ coauthor: { enabled: true, name } })}
        />
      )}
    </div>
  );
}

function useSavedDraft(saved: string, saving: boolean, onSave: (value: string) => SaveResult) {
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? saved;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (saving || value.trim() === saved) return;
    const submitted = draft;
    const clear = (ok: boolean | void) => {
      if (ok !== false) setDraft((cur) => (cur === submitted ? null : cur));
    };
    const result = onSave(value.trim());
    if (result instanceof Promise) void result.then(clear);
    else clear(result);
  };
  return { value, setDraft, onSubmit };
}

/** Instructions saved as typed; empty means the default, shown as the placeholder. */
function Instructions({
  id,
  label,
  help,
  placeholder,
  saved,
  saving,
  onSave,
}: Readonly<{
  id: string;
  label: string;
  help: string;
  placeholder: string;
  saved: string;
  saving: boolean;
  onSave: (text: string) => SaveResult;
}>) {
  const { value, setDraft, onSubmit } = useSavedDraft(saved, saving, onSave);
  return (
    <form className="flex min-w-0 flex-col gap-2" onSubmit={onSubmit}>
      <div className="flex min-w-0 flex-col gap-1">
        <NdHeading level={3} size="s">
          <label htmlFor={id}>{label}</label>
        </NdHeading>
        <Note id={`${id}-help`}>{help}</Note>
      </div>
      <Textarea
        id={id}
        rows={6}
        maxLength={4000}
        spellCheck={false}
        aria-describedby={`${id}-help`}
        placeholder={placeholder}
        value={value}
        readOnly={saving}
        onChange={(e) => setDraft(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={saving || value.trim() === saved}>
          Save
        </Button>
        <Button
          type="button"
          disabled={saving || (!saved && !value)}
          onClick={() => {
            setDraft(null);
            if (saved) void onSave('');
          }}
        >
          Reset to default
        </Button>
      </div>
    </form>
  );
}

/** The trailer's value; empty lets Copilot name the co-author. */
function CoAuthorName({
  saved,
  saving,
  onSave,
}: Readonly<{ saved: string; saving: boolean; onSave: (name: string) => SaveResult }>) {
  const { value, setDraft, onSubmit } = useSavedDraft(saved, saving, onSave);
  return (
    <form className="flex min-w-0 flex-col gap-2" onSubmit={onSubmit}>
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor="git-coauthor-name" className="text-ui font-medium text-ink">
          Co-author name
        </label>
        <Note id="git-coauthor-name-help">
          Name and email, as git writes them. Empty lets Copilot name the co-author.
        </Note>
      </div>
      <div className="flex min-w-0 flex-wrap gap-2">
        <Input
          id="git-coauthor-name"
          maxLength={200}
          spellCheck={false}
          autoComplete="off"
          aria-describedby="git-coauthor-name-help"
          placeholder="Name <name@example.com>"
          value={value}
          readOnly={saving}
          onChange={(e) => setDraft(e.target.value)}
          className="max-w-md flex-1"
        />
        <Button type="submit" variant="primary" size="lg" disabled={saving || value.trim() === saved}>
          Save
        </Button>
      </div>
    </form>
  );
}

export function searchGit(add: AddSetting, { settings }: SearchSources) {
  add('git', 'git-commit-prompt', 'Commit messages', 'git conventional prompt');
  add('git', 'git-mr-prompt', 'Pull and merge requests', 'git pr mr description prompt');
  add('git', 'git-coauthor', 'Co-author', 'coauthor co-authored-by attribution trailer', !!settings.coauthor?.enabled);
}

/** UAM's own rules for commits and pull requests, saved on the server for every project. */
export function GitPage({ saving, save }: Readonly<Pick<SettingsSave, 'saving' | 'save'>>) {
  const { settings, loaded } = useApp();
  return loaded ? (
    <Section
      id="git"
      title="Commits & pull requests"
      help="UAM's own rules for every project. Agents and their subagents follow them when they commit and open pull or merge requests. A thread already open picks up a change the next time it reopens."
    >
      <GitSettings settings={settings} saving={saving} onSave={save} />
    </Section>
  ) : (
    <PendingSection id="git" title="Commits & pull requests" label="Loading settings…" />
  );
}
