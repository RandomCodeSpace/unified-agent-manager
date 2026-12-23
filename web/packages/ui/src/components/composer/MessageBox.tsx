import type { ClipboardEvent, KeyboardEvent } from 'react';
import type { PromptMode } from '../../api';
import { answerPlaceholder } from '../../lib/answer';
import { cn } from '../../lib/cn';
import { historyEntries, historyKey } from '../../lib/history';
import { specPlaceholder, stepWord } from '../../lib/spec';
import { SUGGESTION_ID, SuggestionGhost, useSuggestion } from '../Assist';
import type { Editing } from '../EditResend';
import { UamMentions } from './UamMentions';
import { CARD_FIRST, type ComposerTask } from './shared';
import type { ComposerPickers } from './useComposerPickers';
import type { MessageBoxState } from './useMessageBox';
import type { AnswerPicks } from './usePicks';
import type { SendRules } from './useSendRules';
import type { SpecTurn } from './useSpecTurn';

/** The text field: its placeholder or suggested reply, its marked mentions, and what each key does in it. */
export function MessageBox({
  task: { session, newTask, answering, subagent, live, locked, shut },
  box,
  pickers,
  picks,
  rules: { enter, modified, cardWaits, settingUp },
  spec,
  editing,
  busy,
  hasUploads,
  onText,
  onPaste,
  onSend,
}: Readonly<{
  task: ComposerTask;
  box: MessageBoxState;
  pickers: ComposerPickers;
  picks: AnswerPicks;
  rules: SendRules;
  spec: SpecTurn;
  editing: Editing | null;
  busy: string | null;
  hasUploads: boolean;
  onText: (next: string, caret: number) => void;
  onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  onSend: (mode: PromptMode) => void;
}>) {
  const { text, caret, textarea } = box;
  const issues = newTask?.issues ?? 0;

  // The reply the owner would likely send next, as ghost text in the empty composer (Assist.tsx).
  const suggestion = useSuggestion(session, !!newTask || !!answering || locked || !!busy || text !== '');
  /** Puts the suggestion in the composer, the caret at its end; nothing is sent. */
  function takeSuggestion() {
    onText(suggestion, suggestion.length);
    box.placeCaret(suggestion.length);
    textarea.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    pickers.wakeCommands();
    if (e.nativeEvent.isComposing) return;
    if (
      suggestion &&
      (e.key === 'ArrowRight' || e.key === 'End') &&
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey
    ) {
      e.preventDefault();
      takeSuggestion();
      return;
    }
    if (pickers.takeKey(e)) return;
    // Terminal-style history: Up from the first line recalls earlier prompts, Down from the last
    // line comes back, Escape restores the draft. Only the text changes; chips and uploads stay.
    if (!e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const step = historyKey(box.browsing, historyEntries(session.items, session.queue ?? []), text, caret, e.key);
      if (step) {
        e.preventDefault();
        box.setBrowsing(step.browsing);
        box.placeCaret(step.text.length);
        box.put(step.text);
        return;
      }
    }
    if (e.key === 'Escape' && editing && !busy) {
      e.preventDefault();
      editing.onDone();
      return;
    }
    // Esc in an empty new-Thread draft goes back Home; typed text, a held file or a ticked issue keeps it open.
    if (e.key === 'Escape' && newTask?.onLeave && !issues && !text.trim() && !hasUploads) {
      e.preventDefault();
      newTask.onLeave();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (picks.enter(e.repeat)) return;
      onSend(e.ctrlKey || e.metaKey ? modified : enter);
    }
  }

  /** The placeholder: what Enter does while a turn runs, else the invitation. */
  function describePlaceholder(): string {
    if (shut) return '';
    if (locked) return 'Write to reopen this thread';
    if (answering?.kind === 'plan') return 'Type feedback to revise this plan…';
    if (answering) {
      const asked = picks.asked!;
      // A question with options and a free answer: the options are above, the text field is the other way.
      return asked.custom && asked.choices?.length ? 'Or type your own answer…' : answerPlaceholder(asked, false);
    }
    if (editing) return 'Edit your prompt';
    if (cardWaits) return `${CARD_FIRST}…`;
    if (issues) return `Instruction for ${issues === 1 ? 'the' : 'each'} issue (optional)`;
    const { firstStep } = spec;
    if (firstStep && !live && spec.spec?.issues) {
      const thing = firstStep.tool === 'speckit' ? 'feature' : 'change';
      return spec.firstIssue
        ? `Add notes for ${stepWord(firstStep.tool, firstStep.step)} (optional)`
        : `Describe the ${thing}, or start from a GitLab issue`;
    }
    const step = specPlaceholder(spec.row, !!newTask);
    if (step && !live) return step;
    if (live && !settingUp) return 'Guide this turn…';
    // Said once, where a thread begins; No Project has no files to add.
    return newTask && !newTask.noFiles ? 'Message… Type @ to add a file.' : 'Message…';
  }

  // In the answer row the text's line sits level with Decline and Answer.
  const pad = answering ? 'min-h-0 pt-2 pb-1 pointer-coarse:min-h-11' : 'pt-3 pb-2';

  return (
    <>
      <label className="sr-only" htmlFor="composer-text">
        {answering ? 'Your answer' : 'Message'}
      </label>
      <div className={cn('relative', answering && 'min-w-[min(100%,12rem)] flex-1')}>
        <UamMentions
          textarea={textarea}
          text={subagent ? '' : text}
          enabled={!busy && !shut}
          className={cn('px-3.5 text-chat text-ink max-sm:text-chat-lg', pad)}
        />
        <textarea
          ref={textarea}
          id="composer-text"
          rows={2}
          value={subagent ? '' : text}
          placeholder={suggestion ? '' : describePlaceholder()}
          aria-describedby={suggestion ? SUGGESTION_ID : undefined}
          onChange={(e) => onText(e.target.value, e.target.selectionStart ?? e.target.value.length)}
          onSelect={(e) => box.setCaret(e.currentTarget.selectionStart ?? 0)}
          onKeyDown={onKeyDown}
          onFocus={pickers.wakeCommands}
          onBlur={pickers.onBlur}
          onPaste={onPaste}
          disabled={!!busy || shut}
          {...pickers.combo}
          className={cn(
            'relative max-h-[40dvh] min-h-11 in-data-keyboard:max-h-[calc(var(--app-height)*0.3)] w-full resize-none bg-transparent px-3.5 text-chat text-ink caret-ink outline-hidden [field-sizing:content] disabled:text-muted data-uam-marks:text-transparent forced-colors:data-uam-marks:text-[CanvasText] max-sm:text-chat-lg',
            pad,
            shut && 'min-h-0 h-2 pt-0',
          )}
        />
        {suggestion && <SuggestionGhost text={suggestion} onUse={takeSuggestion} />}
      </div>
    </>
  );
}
