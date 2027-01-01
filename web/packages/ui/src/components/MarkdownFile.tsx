import { Markdown, MdBaseContext, SessionContext, TextRules, WorkdirContext } from './common';

/** Whether a path names a Markdown file, which renders rather than showing its source. */
export const isMarkdown = (path: string | undefined): boolean => !!path && /\.(md|markdown)$/i.test(path);

/** A Markdown file of the Task's folder, rendered as a reply is. Relative links and images resolve from the file's own folder. */
export function MarkdownFile({
  sessionId,
  workdir,
  path,
  text,
}: Readonly<{ sessionId: string; workdir: string; path: string; text: string }>) {
  const base = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  return (
    <SessionContext.Provider value={sessionId}>
      <WorkdirContext.Provider value={workdir}>
        <MdBaseContext.Provider value={base}>
          <TextRules>
            {/* A document, not a reply: its headings step down in size (a reply's stay at the body size). */}
            <Markdown text={text} size="page" className="shrink-0" />
          </TextRules>
        </MdBaseContext.Provider>
      </WorkdirContext.Provider>
    </SessionContext.Provider>
  );
}
