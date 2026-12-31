import { Card, Code, CodeBlock, Link, Text } from '@nodaic/ui';
import { DirectoryAccess } from './DirectoryAccess';
import { useApi } from '../ApiContext';
import { MessageCircleQuestion, ShieldQuestion, TriangleAlert } from 'lucide-react';
import { Suspense, useRef, useState } from 'react';
import { describeError, isStatus, type Answer, type Interaction, type SessionDetail } from '../api';
import { cn } from '../lib/cn';
import { hintPath } from '../lib/filePaths';
import { useArrivalGuard } from '../lib/arrivalGuard';
import { COARSE } from '../lib/useNewTask';
import { COMPOSER_ID } from '../lib/useTypeToCompose';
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

/**
 * After an answer the card goes away with the focus in it. The next request takes it, on its frame: a key that is still
 * down answers nothing. Without one the message field has it, but not on a touch screen, where that opens the keyboard.
 */
function focusAfter(card: HTMLElement | null) {
  const at = document.activeElement;
  if (at && at !== document.body && !card?.contains(at)) return;
  const next = [...document.querySelectorAll<HTMLElement>('[data-request]')].find((other) => other !== card);
  if (next) next.focus();
  else if (!matchMedia(COARSE).matches) document.getElementById(COMPOSER_ID)?.focus({ preventScroll: true });
}

const InlinePatch = lazyAgain(() => import('./changes/inlinePatch').then((m) => ({ default: m.InlinePatch })));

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
  const card = useRef<HTMLDivElement>(null);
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
    const held = !!card.current?.contains(document.activeElement);
    setBusy(action);
    setNote(null);
    try {
      const next = await api.respond(session.id, interaction.id, answer);
      rememberFormAnswers(session.id, interaction, answer.answers);
      onUpdate(next);
      if (held) focusAfter(card.current);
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
    <Card
      ref={card}
      data-request={active ? '' : undefined}
      tabIndex={-1}
      // A permission spans the column, so every card puts Deny and the allow options in the same places.
      className={cn('flex min-w-0 flex-col gap-2 [overflow-wrap:anywhere]', permission ? 'w-full' : 'w-fit max-w-full')}
      group
      title={interaction.kind === 'permission' ? <ToolText text={interaction.title} /> : uamText(interaction.title)}
      mark={
        interaction.kind === 'question' &&
        (interaction.id.startsWith('uam-confirm-') || interaction.id.startsWith('uam-approval-')) ? (
          <UamMark className="size-4" />
        ) : (
          <Icon aria-hidden="true" className="size-4" />
        )
      }
      tone="attention"
      onKeyDownCapture={guard}
      onKeyUpCapture={guard}
    >
      {!permission && interaction.agent_id && <AskedBy agentId={interaction.agent_id} />}
      {interaction.kind === 'question' && interaction.id.startsWith('uam-approval-') ? (
        <ApprovalDetails detail={interaction.detail} />
      ) : write ? (
        <div role="region" aria-label="Proposed change">
          {/^@@ /m.test(write.patch) ? (
            <Suspense
              fallback={
                <p role="status" className="text-caption text-muted">
                  Loading the diff viewer…
                </p>
              }
            >
              <InlinePatch path={inFolder(write.path)} text={write.patch} />
            </Suspense>
          ) : (
            <p className="text-caption text-muted">
              <Code>{inFolder(write.path)}</Code>: no text change to show.
            </p>
          )}
        </div>
      ) : interaction.detail && actions.length > 0 ? (
        // A form's body is the agent's plain text, never markdown.
        <Text className="whitespace-pre-wrap">{interaction.detail}</Text>
      ) : (
        detail && (
          // A break after a hyphen ("rm -" / "f") would misstate what is allowed: only spaces break the lines.
          // A long command starts in view with its title, and scrolls in its own place, next to the buttons.
          <CodeBlock
            translate="no"
            variant="quiet"
            copy="none"
            wrap
            height="small"
            label={command ? 'Command' : 'Details'}
            code={detail}
          />
        )
      )}
      {permission && interaction.intention && (
        <Text size="s" tone="neutral">
          {interaction.intention}
        </Text>
      )}
      {risk && (
        <Text size="s" tone="warning" className="flex items-center gap-1.5">
          <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
          {risk}
        </Text>
      )}
      {link && (
        <div className="flex flex-col items-start gap-1">
          <Link href={link} target="_blank" rel="noopener noreferrer" className="break-all">
            {link}
          </Link>
          <Text size="s" tone="neutral">
            UAM does not open this link. Open it yourself, then choose Done.
          </Text>
        </div>
      )}
      {permission ? (
        <>
          {interaction.assisted && <Note>{assistedNote(interaction.assisted, meta)}</Note>}
          {interaction.hold && <Note>{interaction.hold}</Note>}
          {!permitted && <Note>This agent does not take decisions from here.</Note>}
          {permitted && wider.length > 0 && (
            // Keep the scope visible even when a risky request gives all actions equal weight.
            <Text as="div" size="s" tone="neutral" className="flex flex-col gap-0.5">
              {once && <span>{once.label} applies to this request only.</span>}
              {wider.map((o) => (
                <span key={o.id}>
                  {o.label} {o.hint && o.hint.charAt(0).toLowerCase() + o.hint.slice(1)}
                </span>
              ))}
            </Text>
          )}
          {permitted && session.capabilities.directory_grants && interaction.path_access && once?.allow_once && (
            <DirectoryAccess key={session.id} id={session.id} collapsed pending />
          )}
          {permitted && buttons.length > 0 && (
            <div className="mt-1 flex flex-wrap justify-end gap-2 max-sm:[&>button]:grow">
              {buttons.map(({ option: o, variant }) => {
                const button = (
                  <Button
                    key={o.id}
                    variant={risk && variant === 'warning' ? 'secondary' : variant}
                    className={cn(
                      o.reject && 'sm:mr-auto',
                      // A wider grant names what it allows, which can take more than one line.
                      o.hint && 'max-w-full shrink max-sm:basis-full!',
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
      {!permission && !permitted && <Note>This agent does not take answers from here.</Note>}
      {note && (
        <Note tone="warn" role="alert">
          {note}
        </Note>
      )}
    </Card>
  );
}
