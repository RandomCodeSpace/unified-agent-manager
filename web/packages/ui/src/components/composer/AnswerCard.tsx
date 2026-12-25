import { ComposerBrowser } from '../ComposerBrowser';
import { ComposerComputer } from '../ComposerComputer';
import { ComposerSecret } from '../ComposerSecret';
import { ComposerPlan, ComposerQuestion } from '../Interactions';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { asksBrowser, asksComputer, type Answering, type ComposerTask } from './shared';
import type { ComposerAnswer } from './useAnswer';
import type { KeptDraft } from './useKeptDraft';
import type { AnswerPicks } from './usePicks';
import { useTokenNames } from './useTokens';

/**
 * Answer mode (DESIGN.md Composer): the question, the plan or the secret's field is the composer's extension, above what
 * answers it. Choosing an option replaces a typed answer, as typing replaces the option.
 */
export function AnswerCard({
  task: { session, locked },
  answering,
  picks,
  answer,
  kept,
  busy,
  cannotSubmit,
  onClearText,
}: Readonly<{
  task: ComposerTask;
  answering: Answering;
  picks: AnswerPicks;
  answer: ComposerAnswer;
  kept: KeptDraft;
  busy: string | null;
  cannotSubmit: boolean;
  onClearText: () => void;
}>) {
  const disabled = !!busy || locked;
  const { secret } = answer;
  if (answering.kind === 'plan')
    return (
      <ComposerPlan
        plan={answering.plan}
        sessionId={session.id}
        planVersion={session.plan_version}
        chosen={picks.staged}
        disabled={disabled}
        onChoose={(choices) => {
          picks.choose(choices);
          if (choices.length) onClearText();
        }}
      />
    );
  if (asksBrowser(answering) || asksComputer(answering))
    return (
      <>
        {asksBrowser(answering) ? (
          <ComposerBrowser interaction={answering.interaction} />
        ) : (
          <ComposerComputer key={answering.interaction.id} interaction={answering.interaction} />
        )}
        <KeptDraftLine kept={kept} busy={busy} disabled={disabled} />
      </>
    );
  return (
    <>
      {secret ? (
        <ComposerSecret
          key={answering.interaction.id}
          interaction={answering.interaction}
          secret={secret}
          value={answer.typedSecret}
          disabled={disabled}
          onChange={answer.setSecret}
        />
      ) : (
        <ComposerQuestion
          interaction={answering.interaction}
          questions={answering.questions}
          tab={picks.tab}
          picks={picks.formPicks}
          seen={picks.seen}
          chosen={picks.staged}
          disabled={disabled}
          onChoose={(choices) => {
            picks.choose(choices);
            if (choices.length && picks.asked?.custom) onClearText();
          }}
          onTab={picks.openTab}
          onPicked={picks.picked}
          onConfirm={() => {
            if (!picks.confirm()) void answer.send(cannotSubmit);
          }}
          onEnter={picks.enter}
        />
      )}
      <KeptDraftLine kept={kept} busy={busy} disabled={disabled} />
    </>
  );
}

/** The draft typed before the question came is kept for after it; it can wait in the queue instead. */
function KeptDraftLine({
  kept: { parked, queueParked },
  busy,
  disabled,
}: Readonly<{ kept: KeptDraft; busy: string | null; disabled: boolean }>) {
  const tokens = useTokenNames(parked?.text ?? '');
  if (!parked || parked.id.startsWith('edit:')) return null;
  const text = parked.text.trim();
  if (!text && !parked.files.length && !parked.uploads.length) return null;
  // The draft is in the box again after the answer: there the token note has the ways on.
  const off = tokens && `${tokens} in the draft. Send it after your answer`;
  return (
    <div className="flex min-w-0 items-center gap-2 px-3.5 pt-1.5 text-caption text-muted">
      <span className="min-w-0 truncate" title={parked.text}>
        Draft kept{text ? `: ${text.split('\n')[0]}` : ''}
      </span>
      <Tip label={off} disabled={!off} openOnClick>
        <Button
          size="xs"
          variant="secondary"
          className="shrink-0"
          aria-label={off ? `Queue it. ${off}` : undefined}
          aria-disabled={off ? true : undefined}
          loading={busy === 'queue'}
          disabled={disabled}
          onClick={() => !off && void queueParked()}
        >
          Queue it
        </Button>
      </Tip>
    </div>
  );
}
