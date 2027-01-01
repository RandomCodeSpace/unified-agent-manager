import { Markdown as NdMarkdown } from '@nodaic/chat/markdown';
import type { TextSource } from '@nodaic/ui';
import { useContext, useMemo } from 'react';
import { TempRootContext } from '../../lib/previewContext';
import { WorkdirContext } from './codeBlock';
import { DOCUMENT, separatePictures } from './rules';

/**
 * Markdown from a program or a person, as Nodaic draws it, with the rules of the Thread around it (`TextRules`). HTML in it
 * stays text, and no picture loads that the rules do not permit.
 */
export function Markdown({
  text,
  streaming,
  breaks = false,
  quiet = false,
  strong = false,
  size,
  className,
}: Readonly<{
  text: string | TextSource;
  /** More of the text comes. A source says it itself. */ streaming?: boolean;
  /** A new line in the text is a new line on the page: text that a person wrote. */ breaks?: boolean;
  /** Smaller and dim: the thoughts of the agent. */ quiet?: boolean;
  /** With the weight of a title: a question. */ strong?: boolean;
  /** `reading` for a message or an answer, which is read for long; `page` for a file or a plan, with real titles too. */ size?:
    | 'reading'
    | 'page';
  className?: string;
}>) {
  const workdir = useContext(WorkdirContext);
  const tempRoots = useContext(TempRootContext);
  const shown = useMemo(
    () => (typeof text === 'string' ? separatePictures(text, workdir, tempRoots) : text),
    [text, workdir, tempRoots],
  );
  const about = useMemo(() => (size === 'page' ? DOCUMENT : { text: shown }), [shown, size]);
  return (
    <NdMarkdown
      text={shown}
      growing={streaming}
      about={about}
      rules={breaks ? BREAKS : undefined}
      compact={size !== 'page'}
      size={size ? 'large' : 'medium'}
      {...(strong ? { strong } : { quiet })}
      className={className}
    />
  );
}
const BREAKS = { lineBreaks: true };
