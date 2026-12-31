// The blocks of a text that UAM draws itself: diagrams, shell sessions, and fences of data as a table.
import type { MarkdownCodeBlockProps, MarkdownRules } from '@nodaic/chat/markdown';
import { ShellBlock } from '@nodaic/ui';
import { Suspense, useMemo, useState } from 'react';
import { cardHeight } from '../../lib/diagramHeights';
import { fenceTable } from '../../lib/fence-table';
import { lazyAgain } from '../../lib/lazyAgain';
import { commandsOf } from '../../lib/markdown';
import { magnitude } from '../../lib/table-visual';
import { DataTable } from '../DataTable';
import { VisualBoundary } from '../VisualBoundary';
import { Button } from '../ui/button';
import { CodeBlock } from './codeBlock';

const DiagramCard = lazyAgain(() => import('../Diagram').then((m) => ({ default: m.DiagramCard })));

/** A diagram. Until its code is here, its room when it was drawn before, else its source. */
function DiagramBlock({ text, growing }: Readonly<MarkdownCodeBlockProps>) {
  const height = growing ? undefined : cardHeight(text);
  return (
    <Suspense
      fallback={height ? <div className="my-2.5" style={{ height }} /> : <CodeBlock language="mermaid" code={text} />}
    >
      <DiagramCard source={text} ready={!growing} />
    </Suspense>
  );
}

/** A shell session (`commandsOf`): one block, and each command has a button that copies it alone. */
function ShellFence({ text, language, growing }: Readonly<MarkdownCodeBlockProps>) {
  const commands = growing ? null : commandsOf(text);
  if (!commands) return <CodeBlock language={language} code={text} fit />;
  return (
    <ShellBlock
      fit
      copyAll
      translate="no"
      className="my-2.5"
      height="medium"
      entries={commands.map(({ command, output }) => ({ command, output: output.join('\n') }))}
    />
  );
}

/**
 * A csv, tsv or json fence that reads as rows (`fenceTable`) shows as the reply's sortable table, with the fence as
 * written one press away. Any other, and one that still grows, is its code block.
 */
function DataFence({ language, text, growing }: Readonly<MarkdownCodeBlockProps>) {
  const [raw, setRaw] = useState(false);
  const data = useMemo(() => {
    const table = growing ? null : fenceTable(language, text);
    if (!table) return null;
    const rows = table.rows.map((values, id) => ({
      id,
      values,
      cells: values.map((value) => (value === null ? '—' : String(value))),
    }));
    // A column of figures is right-aligned, as in a Markdown table.
    const figures = (index: number) => {
      const values = rows.map((row) => row.values[index]).filter((value) => value !== null && value !== '');
      return values.length > 0 && values.every((value) => magnitude(value) !== null);
    };
    return {
      columns: table.columns.map((name, index) => ({ name, align: figures(index) ? ('right' as const) : undefined })),
      rows,
    };
  }, [language, text, growing]);
  if (!data) return <CodeBlock language={language} code={text} fit />;
  const toggle = (
    <Button size="xs" tone="neutral" onClick={() => setRaw(!raw)}>
      {raw ? 'Show table' : `Show ${language.toUpperCase()}`}
    </Button>
  );
  if (raw) return <CodeBlock language={language} code={text} aside={toggle} fit />;
  return (
    <div className="min-w-0 max-w-full">
      <VisualBoundary fallback={<DataTable {...data} inText />}>
        <DataTable {...data} inText visual />
      </VisualBoundary>
      <div className="-mt-1.5 mb-2.5 flex justify-end">{toggle}</div>
    </div>
  );
}

/** GitLab's ```suggestion:-0+0 fence: the lines that a reviewer proposes. */
const Suggestion = ({ text }: Readonly<MarkdownCodeBlockProps>) => (
  <CodeBlock title="Suggested change" code={text} fit />
);

export const textBlocks: MarkdownRules['blocks'] = {
  mermaid: DiagramBlock,
  sh: ShellFence,
  bash: ShellFence,
  shell: ShellFence,
  console: ShellFence,
  zsh: ShellFence,
  csv: DataFence,
  tsv: DataFence,
  json: DataFence,
  suggestion: Suggestion,
};
