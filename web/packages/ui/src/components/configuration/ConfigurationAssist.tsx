import { useState, type SubmitEvent } from 'react';
import {
  describeError,
  type ConfigurationDraft,
  type ConfigurationKind,
  type Meta,
  type ProviderInfo,
  type Settings,
} from '../../api';
import { useApi } from '../../ApiContext';
import { UTILITY_NONE } from '../../lib/models';
import { Note, Summary } from '../common';
import { Field } from '../TaskDefaults';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { TextArea } from './DocumentViewer';
import { LABELS } from './model';

export function resolveUtilityAi(
  meta: Meta | null,
  metaError: string | null,
  loaded: boolean,
  locked: boolean,
  settings: Settings,
  unavailableCustomModels: Set<string>,
) {
  const utilityProviders =
    meta?.providers.filter((provider) => provider.available && provider.capabilities.host_tools) ?? [];
  const utilityProvider = utilityProviders.find((provider) => {
    const model = settings.title_model?.[provider.name] || provider.cheapest_model;
    return !!model && model !== UTILITY_NONE;
  });
  const utilityModel =
    utilityProvider && (settings.title_model?.[utilityProvider.name] || utilityProvider.cheapest_model);
  let generationUnavailable = '';
  if (!loaded || (!meta && !metaError)) generationUnavailable = 'Loading Utility AI settings…';
  else if (locked) generationUnavailable = 'Turn on Terminal in UAM and access to create a draft with AI.';
  else if (metaError) generationUnavailable = 'The model catalog could not be loaded. Retry before generating a draft.';
  else if (settings.utility_daily_limit === 0 && !settings.utility_unlimited)
    generationUnavailable = 'Background AI is off. Set a daily limit in Background AI to create a draft with AI.';
  else if (!utilityProviders.length)
    generationUnavailable = 'No available provider supports Utility AI. Check Accounts.';
  else if (
    !utilityProvider ||
    !utilityModel ||
    unavailableCustomModels.has(utilityModel) ||
    !utilityProvider.models.some((model) => model.id === utilityModel)
  )
    generationUnavailable = 'No available Utility model is selected. Choose one in Background AI.';
  return { utilityProvider, utilityModel, generationUnavailable };
}

export function SkillInstaller({
  projectId,
  allowed,
  locked,
  onInstalled,
  onBusy,
}: Readonly<{
  projectId: string;
  allowed: boolean;
  locked: boolean;
  onInstalled: () => void;
  onBusy: (busy: boolean) => void;
}>) {
  const api = useApi();
  const [source, setSource] = useState('');
  const [names, setNames] = useState('');
  const [busy, setBusy] = useState(false);
  const [output, setOutput] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function run(install: boolean) {
    if (busy || locked || !allowed) return;
    setBusy(true);
    onBusy(true);
    setError(null);
    setOutput('');
    try {
      const result = install
        ? await api.installSkills(
            source.trim(),
            names
              .split('\n')
              .map((name) => name.trim())
              .filter(Boolean),
            projectId,
          )
        : await api.listSkills(source.trim(), projectId);
      setOutput(result.output || (install ? 'Skills installed.' : 'No skills listed.'));
      if (install) onInstalled();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  return (
    <details className="group rounded-md bg-tint-well p-3">
      <Summary className="text-ui font-medium">Install with npx skills</Summary>
      <div className="mt-3 flex flex-col gap-3">
        <Note>
          Browse a repository, then install named skills into this scope. Existing skill names are kept. The server
          needs Node, npx and git.
        </Note>
        {!allowed && <Note>Turn on Terminal in UAM and access to allow npx to run on the server.</Note>}
        <Field id="skills-source" label="Repository" hint="GitHub owner/repo or an HTTPS repository URL.">
          <Input
            id="skills-source"
            disabled={busy || locked || !allowed}
            value={source}
            placeholder="vercel-labs/agent-skills"
            onChange={(e) => setSource(e.target.value)}
          />
        </Field>
        <Button
          className="self-start"
          variant="secondary"
          disabled={busy || locked || !allowed || !source.trim()}
          onClick={() => void run(false)}
        >
          List skills
        </Button>
        <Field id="skills-names" label="Skill names to install, one per line">
          <TextArea
            id="skills-names"
            rows={3}
            disabled={busy || locked || !allowed}
            value={names}
            onChange={(e) => setNames(e.target.value)}
          />
        </Field>
        <Button
          className="self-start"
          variant="primary"
          disabled={locked || !allowed || !source.trim() || !names.trim()}
          loading={busy}
          onClick={() => void run(true)}
        >
          Install skills
        </Button>
        {busy && <Note role="status">Running npx skills on the server…</Note>}
        {error && (
          <Note tone="error" role="alert">
            {error}
          </Note>
        )}
        {output && (
          <pre
            role="region"
            aria-label="Skill installer output"
            aria-live="polite"
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A labelled scroll region must accept keyboard scrolling.
            tabIndex={0}
            className="max-h-64 overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words text-code-sm"
          >
            {output}
          </pre>
        )}
      </div>
    </details>
  );
}

export function AiDraftPanel({
  kind,
  brief,
  briefTooLong,
  generating,
  busy,
  installing,
  generationUnavailable,
  generationError,
  utilityProvider,
  utilityModel,
  onBriefChange,
  onGenerate,
}: Readonly<{
  kind: ConfigurationKind;
  brief: string;
  briefTooLong: boolean;
  generating: boolean;
  busy: boolean;
  installing: boolean;
  generationUnavailable: string;
  generationError: string | null;
  utilityProvider: ProviderInfo | undefined;
  utilityModel: string | undefined;
  onBriefChange: (value: string) => void;
  onGenerate: (event: SubmitEvent) => void;
}>) {
  const label = LABELS[kind];
  return (
    <details className="group rounded-md bg-tint-well p-3">
      <Summary className="text-ui font-medium">Create with AI</Summary>
      <form
        aria-label={`Create ${label} with AI`}
        className="mt-3 flex flex-col gap-3"
        aria-busy={generating || undefined}
        onSubmit={onGenerate}
      >
        <Note>
          Describe what this {label} should do. The Utility model compares installed skills and creates an editable
          draft. Review it, then select Add {label} to save it.
        </Note>
        {generationUnavailable && <Note>{generationUnavailable}</Note>}
        {!generationUnavailable && (
          <Note>
            Uses {utilityProvider?.display_name} /{' '}
            {utilityProvider?.models.find((model) => model.id === utilityModel)?.name}. Counts toward the Background AI
            daily limit.
          </Note>
        )}
        <Field id={`${kind}-brief`} label={`Describe your ${label}`}>
          <TextArea
            id={`${kind}-brief`}
            rows={4}
            maxLength={8192}
            required
            value={brief}
            disabled={generating || busy || installing || !!generationUnavailable}
            onChange={(event) => onBriefChange(event.target.value)}
          />
        </Field>
        {briefTooLong && (
          <Note tone="error" role="alert">
            Shorten the description to 8 KB of text or less.
          </Note>
        )}
        <Button
          className="self-start"
          variant="secondary"
          type="submit"
          loading={generating}
          disabled={busy || installing || !!generationUnavailable || !brief.trim() || briefTooLong}
        >
          Generate draft
        </Button>
        {generating && <Note role="status">Generating a draft… Nothing has been saved.</Note>}
        {generationError && (
          <Note tone="error" role="alert">
            {generationError}
          </Note>
        )}
      </form>
    </details>
  );
}

export function SimilarSkillsSection({
  kind,
  generatedBy,
  similarSkills,
  openingSkill,
  skillViewError,
  onViewSkill,
}: Readonly<{
  kind: ConfigurationKind;
  generatedBy: string;
  similarSkills: NonNullable<ConfigurationDraft['similar_skills']>;
  openingSkill: string | null;
  skillViewError: string | null;
  onViewSkill: (skill: NonNullable<ConfigurationDraft['similar_skills']>[number]) => void;
}>) {
  const label = LABELS[kind];
  return (
    <>
      {generatedBy && (
        <Note role="status">
          Draft generated by {generatedBy}. Review every field
          {kind === 'hooks' ? ', especially commands and environment variables' : ''} before selecting Add {label}.
          Nothing has been saved or run.
        </Note>
      )}
      {similarSkills.length > 0 && (
        <section aria-label="Similar installed skills" className="flex min-w-0 flex-col gap-2">
          <h3 className="text-ui font-medium">Similar installed skills</h3>
          <Note>
            The Utility model suggested these existing skills. View them before deciding whether to add the draft.
          </Note>
          <ul className="flex flex-col gap-3">
            {similarSkills.map((skill) => (
              <li key={skill.path} className="flex min-w-0 flex-wrap items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-ui font-medium">{skill.name}</p>
                  <p className="break-words text-caption">{skill.reason}</p>
                  <p className="break-all font-mono text-meta text-muted">{skill.path}</p>
                </div>
                <Button
                  size="sm"
                  aria-label={`View existing skill ${skill.name}`}
                  loading={openingSkill === skill.path}
                  disabled={!!openingSkill}
                  onClick={() => onViewSkill(skill)}
                >
                  View skill
                </Button>
              </li>
            ))}
          </ul>
          {openingSkill && <Note role="status">Loading the existing skill…</Note>}
          {skillViewError && (
            <Note tone="error" role="alert">
              {skillViewError}
            </Note>
          )}
        </section>
      )}
    </>
  );
}
