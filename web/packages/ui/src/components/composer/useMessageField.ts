import type { ComposerMark, ComposerTextArea } from '@nodaic/chat';
import type { ClipboardEvent, KeyboardEvent } from 'react';
import type { PromptMode } from '../../api';
import { answerPlaceholder } from '../../lib/answer';
import { historyEntries, historyKey } from '../../lib/history';
import { uamMentions } from '../../lib/markdown';
import type { Editing } from '../../lib/ownQuestion';
import { readTags, tagsIn, type ThreadTags } from '../../lib/threadTags';
import { useSuggestion } from '../Assist';
import type { ComposerTask } from './shared';
import type { ComposerPickers } from './useComposerPickers';
import type { MessageBoxState } from './useMessageBox';
import type { SendRules } from './useSendRules';

/** The Threads that the text names, and the names of UAM in it, which the agent reads as a call for its skill. */
export function marksOf(text: string, tags: ThreadTags): ComposerMark[] {
  const threads = tagsIn(text, tags).map(({ from, to }) => ({ from, to }));
  const names = uamMentions(text)
    .map((name) => ({ from: name.index, to: name.index + name.text.length }))
    .filter((name) => !threads.some((tag) => name.from < tag.to && name.to > tag.from));
  return [...threads, ...names].sort((a, b) => a.from - b.from);
}

/** The text field of the composer: its name, its placeholder or suggested reply, and what each key does in it. */
export function useMessageField({
  task: { session, newTask, answering, live, locked, shut },
  box,
  pickers,
  rules: { enter, modified, settingUp },
  editing,
  busy,
  hasUploads,
  onPaste,
  onSend,
}: {
  task: ComposerTask;
  box: MessageBoxState;
  pickers: ComposerPickers;
  rules: SendRules;
  editing: Editing | null;
  busy: string | null;
  hasUploads: boolean;
  onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  onSend: (mode: PromptMode) => void;
}) {
  const { text, caret, textarea } = box;
  const issues = newTask?.issues ?? 0;

  // At the budget nothing goes to the agent: no words that ask for it.
  const atBudget = !!session.budget?.reached;
  const suggestion = useSuggestion(session, !!newTask || !!answering || locked || !!busy || atBudget || text !== '');

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    pickers.wakeCommands();
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (pickers.takeKey(e)) return;
    // Terminal-style history: Up from the first line recalls earlier prompts, Down from the last
    // line comes back, Escape restores the draft. Only the text changes; chips and uploads stay.
    // An answer has none: Enter would send an old message to the question.
    const history = e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Escape';
    if (history && !answering && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const before = historyEntries(session.items, session.queue ?? []).map(readTags);
      const step = historyKey(
        box.browsing,
        before.map((message) => message.text),
        text,
        caret,
        e.key,
      );
      if (step) {
        if (step.browsing) box.tag(...before[step.browsing.index].tags);
        e.preventDefault();
        box.setBrowsing(step.browsing);
        box.placeCaret(step.text.length);
        box.put(step.text);
        return;
      }
    }
    // Esc in an empty new-Thread draft goes back Home; typed text, a held file or a ticked issue keeps it open.
    if (e.key === 'Escape' && newTask?.onLeave && !issues && !text.trim() && !hasUploads) {
      e.preventDefault();
      newTask.onLeave();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      onSend(e.ctrlKey || e.metaKey ? modified : enter);
    }
  }

  /** The placeholder: what Enter does while a turn runs, else the invitation. */
  function describePlaceholder(): string {
    if (shut) return '';
    if (locked) return 'Write to reopen this thread';
    if (answering?.kind === 'plan') return 'Type feedback to revise this plan…';
    if (answering) return answering.questions[0] ? answerPlaceholder(answering.questions[0]) : '';
    if (editing) return 'Edit your prompt';
    if (issues) return `Instruction for ${issues === 1 ? 'the' : 'each'} issue (optional)`;
    if (live && !settingUp && !atBudget) return 'Guide this turn…';
    // Said once, where a thread begins; No Project has no files to add.
    return newTask && !newTask.noFiles ? 'Message… Type @ to add a file or a thread.' : 'Message…';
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
