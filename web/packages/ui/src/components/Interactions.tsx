import { DirectoryAccess } from './DirectoryAccess';
import { useApi } from '../ApiContext';
import { MessageCircleQuestion, ShieldQuestion, TriangleAlert } from 'lucide-react';
import { Suspense, useId, useRef, useState } from 'react';
import { describeError, isStatus, type Answer, type Interaction, type SessionDetail } from '../api';
import { cn } from '../lib/cn';
import { hintPath } from '../lib/filePaths';
import { useArrivalGuard } from '../lib/arrivalGuard';
import { shellRisk } from '../lib/shellRisk';
import { rememberFormAnswers } from '../lib/transcript';
import { Note, useApp } from './common';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';
import { ToolText, UamMark, uamText } from './ui/uam';
import { writePatch, oneTimeOption, permissionButtons, assistedNote } from './interactions/permission';
import { DecidedRow, AskedBy, ApprovalDetails } from './interactions/parts';
import { ActionForm, QuestionForm } from './interactions/forms';
import { lazyAgain } from '../lib/lazyAgain';

// The composer reads these from here.
export { ComposerPlan, ComposerQuestion, LATE_CLICK_MS } from './interactions/composerQuestion';

const InlinePatch = lazyAgain(() => import('./changes/fileView').then((m) => ({ default: m.InlinePatch })));

/**
 * Permission or question card. The first answer from any tab wins: a 409 means someone
 * else answered, a 410 means the provider withdrew the request. While pending the title
 * carries the request's glyph in `attention`; that is the only orange on the card. A question with one
 * question is not a card: it is the composer's extension (`ComposerQuestion`).
 */
export function InteractionCard({
  session,
  interaction,
  onUpdate,
  active = true,
}: Readonly<{
  session: SessionDetail;
  interaction: Interaction;
  onUpdate: (i: Interaction) => void;
  active?: boolean;
}>) {
  const { meta } = useApp();
  const api = useApi();
  /** The action in flight: a permission option's id, `answer`, `decline` or `cancel`. */
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const inFlight = useRef(false);
  const titleId = useId();
  // A card that just appeared takes no Enter or Space: the key was pressed before it could be read.
  const guard = useArrivalGuard(interaction.id);
  const pending = interaction.state === 'pending';
  const permission = interaction.kind === 'permission';
  const permitted = permission ? session.capabilities.permissions : session.capabilities.questions;
  const Icon = permission ? ShieldQuestion : MessageCircleQuestion;
  const elicitation = interaction.elicitation;
  // A link is shown for the user to open; only an https one, as the service sends it.
  const link = elicitation?.mode === 'url' && elicitation.url?.startsWith('https://') ? elicitation.url : undefined;
  // A write shows its change as the Changes diff: the path once, as its caption, and no git headers.
  const write = permission ? writePatch(interaction.detail) : null;
  // A path in the Thread's folder reads relative to it.
  const inFolder = (path: string) =>
    [session.workdir, session.real_workdir].map((root) => root && hintPath(path, root)).find(Boolean) ?? path;
  const detail =
    permission && interaction.title === 'Read file' && interaction.detail
      ? inFolder(interaction.detail)
      : interaction.detail;

  async function respond(answer: Answer, action: string) {
    // The closing animation keeps a copy of the pending card. A key already in flight must not answer it.
    if (!active) return;
    // One decision per request: a second press that lands before the first one's render (a double click) is dropped.
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action);
    setNote(null);
    try {
      const next = await api.respond(session.id, interaction.id, answer);
      rememberFormAnswers(session.id, interaction, answer.answers);
      onUpdate(next);
    } catch (e) {
      if (isStatus(e, 409)) setNote('This request was already answered elsewhere.');
      else if (isStatus(e, 410)) setNote('This request expired before it was answered.');
      else setNote(describeError(e));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  // A question with options is uam's own form (`uam_form`): they are its actions.
  const actions = permission ? [] : (interaction.options ?? []);
  // A path request a shell command raised lists the paths, a blank line, then the command (permission.go);
  // only the command is checked, since its paths are outside the project by definition.
  const command =
    interaction.title === 'Run shell command'
      ? interaction.detail
      : interaction.title === 'Access paths outside the workspace'
        ? interaction.detail?.split('\n\n').slice(1).join('\n\n')
        : '';
  const risk =
    permission && command
      ? shellRisk(
          command,
          [session.workdir, session.real_workdir].filter((r): r is string => !!r),
        )
      : '';
  // Footer order: Deny at the left, a wider grant next, Allow once last as the primary (see permissionButtons).
  const buttons = permission ? permissionButtons(interaction.options ?? [], !!risk) : [];
  const once = permission ? oneTimeOption(interaction.options ?? []) : undefined;
  const wider = buttons.filter((b) => b.variant === 'warning').map((b) => b.option);

  // Decided requests live in the transcript, on their tool row or as a quiet row of their own.
  if (!pending) return <DecidedRow interaction={interaction} />;

  return (
    <section
      className={cn(
        'min-w-0 rounded-sm border border-hairline-strong bg-raised px-4 py-3 [overflow-wrap:anywhere] animate-rise',
        // A permission spans the column, so every card puts Deny and the allow options in the same places.
        permission ? 'w-full' : 'w-fit max-w-full',
      )}
      role="group"
      aria-labelledby={titleId}
      onKeyDownCapture={guard}
      onKeyUpCapture={guard}
    >
      <h2 id={titleId} className="flex items-start gap-2 text-title text-ink">
        {interaction.kind === 'question' &&
        (interaction.id.startsWith('uam-confirm-') || interaction.id.startsWith('uam-approval-')) ? (
          <UamMark className="mt-0.5 size-4" />
        ) : (
          <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-attention" />
        )}
        <span>
          {interaction.kind === 'permission' ? <ToolText text={interaction.title} /> : uamText(interaction.title)}
        </span>
      </h2>
      {!permission && interaction.agent_id && <AskedBy agentId={interaction.agent_id} className="mt-1" />}
      {interaction.kind === 'question' && interaction.id.startsWith('uam-approval-') ? (
        <ApprovalDetails detail={interaction.detail} />
      ) : write ? (
        <div role="region" aria-label="Proposed change" className="mt-2 overflow-x-auto rounded-sm bg-sunken">
          {/^@@ /m.test(write.patch) ? (
            <Suspense
              fallback={
                <p role="status" className="p-2 text-caption text-muted">
                  Loading the diff viewer…
                </p>
              }
            >
              <InlinePatch path={inFolder(write.path)} text={write.patch} />
            </Suspense>
          ) : (
            <p className="px-3 py-2 text-caption text-muted">
              <span className="font-mono text-ink">{inFolder(write.path)}</span>: no text change to show.
            </p>
          )}
        </div>
      ) : interaction.detail && actions.length > 0 ? (
        // A form's body is the agent's plain text, never markdown.
        <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-ui text-body">{interaction.detail}</p>
      ) : (
        detail && (
          <pre
            translate="no"
            className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-sm bg-sunken px-3 py-2 font-mono text-code-sm text-ink"
          >
            {/* A permission's lines wrap at spaces only: a break after a hyphen ("rm -" / "f") would misstate what is allowed. A word wider than the card scrolls. */}
            {permission
              ? detail.split(/(\s+)/).map((part, i) =>
                  i % 2 || !part ? (
                    part
                  ) : (
                    <span key={i} className="whitespace-nowrap">
                      {part}
                    </span>
                  ),
                )
              : detail}
          </pre>
        )
      )}
      {permission && interaction.intention && (
        <p className="mt-1 [overflow-wrap:anywhere] text-caption text-muted">{interaction.intention}</p>
      )}
      {risk && (
        <p className="mt-1 flex items-center gap-1.5 text-caption text-warning">
          <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
          {risk}
        </p>
      )}
      {link && (
        <div className="mt-2 text-ui">
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all text-link underline underline-offset-2"
          >
            {link}
          </a>
          <p className="mt-1 text-caption text-muted">
            UAM does not open this link. Open it yourself, then choose Done.
          </p>
        </div>
      )}
      {permission ? (
        <>
          {interaction.assisted && <Note className="mt-2">{assistedNote(interaction.assisted, meta)}</Note>}
          {interaction.hold && <Note className="mt-2">{interaction.hold}</Note>}
          {!permitted && <Note className="mt-2">This agent does not take decisions from here.</Note>}
          {permitted && wider.length > 0 && (
            // Keep the scope visible even when a risky request gives all actions equal weight.
            <div className="mt-2 flex flex-col gap-0.5 text-caption text-muted">
              {once && <p>{once.label} applies to this request only.</p>}
              {wider.map((o) => (
                <p key={o.id}>{o.hint}</p>
              ))}
            </div>
          )}
          {permitted && session.capabilities.directory_grants && interaction.path_access && once?.allow_once && (
            <DirectoryAccess key={session.id} id={session.id} collapsed pending />
          )}
          {permitted && buttons.length > 0 && (
            <div className="mt-3 flex flex-wrap justify-end gap-2 max-sm:[&>button]:flex-1">
              {buttons.map(({ option: o, variant }) => {
                const button = (
                  <Button
                    key={o.id}
                    variant={risk && variant === 'warning' ? 'secondary' : variant}
                    className={cn(
                      o.reject && 'sm:mr-auto',
                      // A wider grant names what it allows, which can take more than one line.
                      o.hint && 'h-auto min-h-8 max-w-full shrink py-1 whitespace-normal max-sm:basis-full!',
                    )}
                    loading={busy === o.id}
                    disabled={!!busy}
                    onClick={() => respond({ decision: o.id }, o.id)}
                  >
                    {o.label}
                  </Button>
                );
                return o.hint ? (
                  <Tip key={o.id} label={o.hint}>
                    {button}
                  </Tip>
                ) : (
                  button
                );
              })}
            </div>
          )}
        </>
      ) : actions.length > 0 ? (
        <ActionForm
          questions={interaction.questions ?? []}
          actions={actions}
          disabled={!permitted}
          sending={busy}
          onSubmit={(decision, answers) => respond({ decision, answers }, decision)}
          onDismiss={() => respond({ cancel: true }, 'cancel')}
        />
      ) : (
        <QuestionForm
          interactionId={interaction.id}
          questions={interaction.questions ?? []}
          disabled={!permitted}
          sending={busy === 'answer' || busy === 'decline' || busy === 'cancel' ? busy : null}
          submitLabel={elicitation?.mode === 'url' ? 'Done' : 'Answer'}
          onSubmit={(answers) => respond({ answers }, 'answer')}
          onDecline={() => respond({ reject: true }, 'decline')}
          onCancel={elicitation ? () => respond({ cancel: true }, 'cancel') : undefined}
          agentChoices={!!elicitation && elicitation.mode === 'form' && !elicitation.source}
        />
      )}
      {!permission && !permitted && <Note className="mt-2">This agent does not take answers from here.</Note>}
      {note && (
        <Note tone="warn" role="alert" className="mt-2">
          {note}
        </Note>
      )}
    </section>
  );
}
