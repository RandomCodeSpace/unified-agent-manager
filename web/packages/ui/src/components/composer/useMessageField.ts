import type { ComposerMark, ComposerTextArea } from '@nodaic/chat';
import type { ClipboardEvent, KeyboardEvent } from 'react';
import type { PromptMode } from '../../api';
import { answerPlaceholder } from '../../lib/answer';
import { historyEntries, historyKey } from '../../lib/history';
import { uamMentions } from '../../lib/markdown';
import { useSuggestion } from '../Assist';
import type { Editing } from '../EditResend';
import { CARD_FIRST, type ComposerTask } from './shared';
import type { ComposerPickers } from './useComposerPickers';
import type { MessageBoxState } from './useMessageBox';
import type { AnswerPicks } from './usePicks';
import type { SendRules } from './useSendRules';

/** The names of UAM in the text, which the agent reads as a call for its skill. */
export const uamMarks = (text: string): ComposerMark[] =>
  uamMentions(text).map((name) => ({ from: name.index, to: name.index + name.text.length }));

/** The text field of the composer: its name, its placeholder or suggested reply, and what each key does in it. */
export function useMessageField({
  task: { session, newTask, answering, live, locked, shut },
  box,
  pickers,
  picks,
  rules: { enter, modified, cardWaits, settingUp },
  editing,
  busy,
  hasUploads,
  onPaste,
  onSend,
}: {
  task: ComposerTask;
  box: MessageBoxState;
  pickers: ComposerPickers;
  picks: AnswerPicks;
  rules: SendRules;
  editing: Editing | null;
  busy: string | null;
  hasUploads: boolean;
  onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  onSend: (mode: PromptMode) => void;
}) {
  const { text, caret, textarea } = box;
  const issues = newTask?.issues ?? 0;

  const suggestion = useSuggestion(session, !!newTask || !!answering || locked || !!busy || text !== '');

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    pickers.wakeCommands();
    if (e.nativeEvent.isComposing) return;
    if (pickers.takeKey(e)) return;
    // Terminal-style history: Up from the first line recalls earlier prompts, Down from the last
    // line comes back, Escape restores the draft. Only the text changes; chips and uploads stay.
    // An answer has none: Enter would send an old message to the question.
    if (!answering && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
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
    if (live && !settingUp) return 'Guide this turn…';
    // Said once, where a thread begins; No Project has no files to add.
    return newTask && !newTask.noFiles ? 'Message… Type @ to add a file.' : 'Message…';
  }

  const textArea: ComposerTextArea = {
    ref: textarea,
    id: 'composer-text',
    onSelect: (e) => box.setCaret(e.currentTarget.selectionStart ?? 0),
    onKeyDown,
    onFocus: pickers.wakeCommands,
    onPaste,
  };
  return {
    label: answering ? 'Your answer' : 'Message',
    placeholder: describePlaceholder(),
    // The reply the owner would likely send next, in the empty field. Right Arrow or End takes it.
    ghostText: suggestion || undefined,
    textArea,
  };
}
