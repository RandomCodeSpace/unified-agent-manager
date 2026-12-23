import { CircleDot } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { SpecOrgChoices, SpecSetup, SpecTool, SpecToolStatus, SpecsRepoChoice } from '../../api';
import { cn } from '../../lib/cn';
import { FIRST_STEP, SPEC_TOOL_LABEL, stepWord } from '../../lib/spec';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Textarea } from '../ui/textarea';
import { IssueCard, IssueField } from './FromIssue';
import { OrgFiles, type OrgEditing, type OrgError } from './OrgFiles';
import { SpecsRepoField, sameSpecsRepo, specsFolderProblem, specsLabel, storeId } from './SpecsRepo';
import type { SpecControl } from './useSpec';
import { ToolBadge } from './SpecParts';

const firstStepWords: Record<string, string> = {
  constitution: "Copilot asks for your project's principles and writes constitution.md.",
  explore: 'Copilot reads the existing code and describes it before the first change is proposed.',
  specify: 'Copilot writes the spec from your description.',
  propose: 'Copilot writes the proposal from your description.',
};

/** "`.specify/` (scripts, templates)": the path as code, the words after it plain. */
function Added({ entry }: Readonly<{ entry: string }>) {
  const m = /^(\S+)(.*)$/.exec(entry);
  if (!m) return <>{entry}</>;
  return (
    <>
      <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm">{m[1]}</code>
      {m[2]}
    </>
  );
}

/** OpenSpec's in-repo init adds, as the service previews them. */
const OPENSPEC_ADDS = ['openspec/', '.github/skills/'];

/**
 * What an init runs where specs go to `chosen`: Spec Kit inits in the specs repo folder; OpenSpec makes that folder a
 * store, then inits in the Project.
 */
function runs(
  tool: SpecTool,
  setup: SpecSetup,
  chosen: SpecsRepoChoice | null,
  project: string,
  code: (s: string) => ReactNode,
): ReactNode {
  if (!chosen || setup.mode !== 'init') return code(setup.command);
  const label = specsLabel(chosen);
  if (tool === 'speckit')
    return (
      <>
        {code(setup.command)} in {label}
      </>
    );
  return (
    <>
      {code(`openspec store setup ${storeId(chosen)}`)} in {label}, then {code(setup.command)} in {project}
    </>
  );
}

/** What an init adds where specs go to `chosen`; the service's own preview until the owner changes where. */
function addsFor(tool: SpecTool, setup: SpecSetup | undefined, chosen: SpecsRepoChoice | null, changed: boolean) {
  if (!setup) return [];
  if (!changed || setup.mode !== 'init') return setup.adds;
  if (tool === 'openspec')
    return chosen
      ? [
          `openspec/ in ${specsLabel(chosen)}/`,
          `openspec/config.yaml with store: ${storeId(chosen)}`,
          '.agents/skills/',
        ]
      : OPENSPEC_ADDS;
  const plain = setup.adds.map((a) => a.replace(/ in \S+\/$/, ''));
  return chosen ? plain.map((a) => `${a} in ${specsLabel(chosen)}/`) : plain;
}

/** The setup's confirmation (S2A): what UAM runs, what it adds and leaves alone, and the first step. Nothing is written before Set up. */
export function SetupDialog({
  tool,
  mode,
  project,
  open,
  onOpenChange,
  onClosed,
  onConfirm,
  org,
  onOrg,
  orgError,
  firstText,
  firstDefault,
  onFirstText,
  control,
  notes,
  onNotes,
  specsOn,
  savedSpecs,
  specs,
  specsError,
  onSpecs,
}: Readonly<{
  tool: SpecToolStatus;
  mode: 'init' | 'add_copilot';
  project: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed: () => void;
  onConfirm: () => void;
  org: SpecOrgChoices;
  onOrg: (org: SpecOrgChoices) => void;
  /** The org file that stopped the last try, until this Project chooses again for it. */
  orgError?: OrgError;
  /** The text sent with the first step, and the Settings text it starts from. */
  firstText: string;
  /** Undefined from a service older than the first-step texts. */
  firstDefault?: string;
  onFirstText: (text: string) => void;
  /**
   * From issue (A4): the same field as the row's, for the first step. The issue goes with Specify (Propose): with that
   * step it is the step's input, and after Constitution (Explore) it waits on the Thread for it.
   */
  control: SpecControl;
  notes: string;
  onNotes: (notes: string) => void;
  /** Settings → SDD → Allow a specs repo is on: the dialog says where specs go, and Change picks again. */
  specsOn: boolean;
  savedSpecs: SpecsRepoChoice | null;
  /** The owner's choice here; undefined keeps the saved one. */
  specs?: SpecsRepoChoice | null;
  specsError?: string;
  onSpecs: (specs: SpecsRepoChoice | null) => void;
}>) {
  const setup: SpecSetup | undefined = tool.setup;
  const [specsOpen, setSpecsOpen] = useState(false);
  const chosen = specs === undefined ? savedSpecs : specs;
  const changed = specs !== undefined && !sameSpecsRepo(specs, savedSpecs);
  const specsProblem = chosen ? (chosen.dir ? specsFolderProblem(chosen.folder) : 'Choose the specs repo.') : '';
  // The org file whose Change field is open: setup waits for its Done or Cancel, and each opening starts with none.
  const [editing, setEditing] = useState<OrgEditing | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) setEditing(null);
  }
  const name = SPEC_TOOL_LABEL[tool.tool];
  const code = (s: string) => <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm">{s}</code>;
  const setupFirst = mode === 'init' ? setup?.first_step : undefined;
  const [issueOpen, setIssueOpen] = useState(false);
  const fromIssue = !!setupFirst && control.issues;
  const issue = fromIssue ? control.issue : null;
  const first = setupFirst;
  // Whether the issue goes with this first step, or waits for Specify (Propose) after it.
  const issueNow = !!issue && first === FIRST_STEP[tool.tool];
  const orgFiles = mode === 'init' ? (setup?.org_files ?? []) : [];
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      className="max-w-sheet-wide"
      title={
        <span className="flex flex-wrap items-center gap-2">
          <ToolBadge tool={tool.tool} />
          <span>{mode === 'init' ? `Set up ${name} in ${project}` : `Set up ${name} for Copilot in ${project}`}</span>
          {setup && (
            <span
              className={cn(
                'ml-auto inline-flex h-6 items-center rounded-full px-2 text-ui font-medium',
                setup.kind === 'new' ? 'bg-fill text-body' : 'bg-success-wash text-success',
              )}
            >
              {setup.kind === 'new' ? 'New project' : 'Existing code'}
            </span>
          )}
        </span>
      }
      footer={
        <>
          <span className="mr-auto self-center text-caption text-muted max-sm:basis-full">
            {orgError ? 'Nothing is written until every file is ready' : 'Review the new files in Changes'}
          </span>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" disabled={!setup || !!editing || !!specsProblem} onClick={onConfirm}>
            {orgError ? 'Try again' : mode === 'init' ? 'Set up and start' : 'Set up'}
          </Button>
        </>
      }
    >
      {specsOn && mode === 'init' && specsOpen && (
        <section aria-label="Specs go to" className="mb-4 flex flex-col gap-2">
          <h3 className="text-ui font-medium text-ink">Specs go to</h3>
          <SpecsRepoField projectName={project} value={chosen} onChange={onSpecs} tool={SPEC_TOOL_LABEL[tool.tool]} />
          {specsError && (
            <p role="alert" className="text-caption text-error">
              {specsError}
            </p>
          )}
        </section>
      )}
      <dl className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-ui">
        <dt className="text-muted">UAM runs</dt>
        <dd className="min-w-0 break-words">{setup ? runs(tool.tool, setup, chosen, project, code) : '—'}</dd>
        <dt className="text-muted">Adds</dt>
        <dd className="min-w-0">
          {addsFor(tool.tool, setup, chosen, changed).map((entry, i, all) => (
            <span key={entry}>
              {i > 0 && (i === all.length - 1 ? ' and ' : ', ')}
              <Added entry={entry} />
            </span>
          ))}
        </dd>
        <dt className="text-muted">Leaves alone</dt>
        <dd className="min-w-0">
          Your code, {code('.gitignore')}, {code('AGENTS.md')}. No git commands; nothing is committed.
        </dd>
        {specsOn && mode === 'init' && !specsOpen && (
          <>
            <dt className="text-muted">Specs go to</dt>
            <dd className="min-w-0">
              {chosen ? (
                code(`${specsLabel(chosen)}/`)
              ) : (
                <>
                  {code('specs/')} in {project}
                </>
              )}{' '}
              ·{' '}
              <Button variant="link" className="text-positive" onClick={() => setSpecsOpen(true)}>
                Change
              </Button>
            </dd>
          </>
        )}
      </dl>
      {orgFiles.length > 0 && (
        <OrgFiles
          files={orgFiles}
          choices={org}
          onChoices={onOrg}
          error={orgError}
          editing={editing}
          onEditing={setEditing}
        />
      )}
      {first && (
        <div className="mt-4 flex flex-col gap-1.5 rounded-md bg-fill p-3 text-ui">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <label htmlFor="spec-first-text" className="text-caption text-muted">
              First step after setup
            </label>
            <strong className="font-semibold text-ink">
              {name} · {stepWord(tool.tool, first)}
            </strong>
            {!issueNow && firstText === firstDefault && (
              <span className="inline-flex h-5 items-center rounded-full bg-tint-well px-1.5 text-caption font-medium text-body">
                From Settings
              </span>
            )}
            {fromIssue && !issue && !issueOpen && (
              <Button variant="link" className="ml-auto text-activity" onClick={() => setIssueOpen(true)}>
                <CircleDot />
                From a GitLab issue
              </Button>
            )}
          </div>
          {fromIssue && issueOpen && !issue && (
            <IssueField control={control} disabled={false} onClose={() => setIssueOpen(false)} />
          )}
          {fromIssue && control.issueError && (
            <p role="alert" className="text-caption text-error">
              {control.issueError}
            </p>
          )}
          {issue && <IssueCard issue={issue} onRemove={control.dropIssue} lines={0} />}
          {issue && !issueNow && (
            <p className="text-caption text-body">
              Issue #{issue.iid} goes with {stepWord(tool.tool, FIRST_STEP[tool.tool])}, after{' '}
              {stepWord(tool.tool, first)}
            </p>
          )}
          <Textarea
            id="spec-first-text"
            rows={issueNow ? 2 : 4}
            className="bg-raised"
            placeholder={issueNow ? 'Add notes (optional)' : firstStepWords[first]}
            aria-describedby="spec-first-sends"
            value={issueNow ? notes : firstText}
            onChange={(e) => (issueNow ? onNotes(e.target.value) : onFirstText(e.target.value))}
          />
          <span id="spec-first-sends" className="font-mono text-code-sm text-muted">
            {issueNow
              ? `Sends /${tool.tool}-${first} with issue #${issue.iid}${notes.trim() ? ' and your notes' : ''}`
              : `Sends /${tool.tool}-${first} ${firstText.trim() ? 'with this text' : 'alone'}`}
          </span>
        </div>
      )}
    </Dialog>
  );
}
