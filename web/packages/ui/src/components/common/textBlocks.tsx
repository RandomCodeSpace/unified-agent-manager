// The blocks of a text that UAM draws itself: diagrams, formulas, shell sessions, and fences of data as a table.
import { Markdown, type MarkdownCodeBlockProps, type MarkdownRules } from '@nodaic/chat/markdown';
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

/** The block as written. It gets its colors when it is complete, as all code of a text. */
const Source = ({ text, language, growing }: Readonly<MarkdownCodeBlockProps>) => (
  <CodeBlock title={language} language={growing ? undefined : language} code={text} fit />
);

/** A diagram. Until its code is here, its room when it was drawn before, else its source. */
function DiagramBlock(block: Readonly<MarkdownCodeBlockProps>) {
  const { text, growing } = block;
  const height = growing ? undefined : cardHeight(text);
  return (
    <Suspense fallback={height ? <div className="my-2.5" style={{ height }} /> : <Source {...block} />}>
      <DiagramCard source={text} ready={!growing} />
    </Suspense>
  );
}

/** A shell session (`commandsOf`): one block, and each command has a button that copies it alone. */
function ShellFence(block: Readonly<MarkdownCodeBlockProps>) {
  const commands = block.growing ? null : commandsOf(block.text);
  if (!commands) return <Source {...block} />;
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

/** A fence of math is a formula, as between `$$`. */
const MathFence = ({ text }: Readonly<MarkdownCodeBlockProps>) => <Markdown text={`$$\n${text}\n$$`} />;

/**
 * A csv, tsv or json fence that reads as rows (`fenceTable`) shows as the reply's sortable table, with the fence as
 * written one press away. Any other, and one that still grows, is its code block.
 */
function DataFence(block: Readonly<MarkdownCodeBlockProps>) {
  const { language, text, growing } = block;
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
  if (!data) return <Source {...block} />;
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
  math: MathFence,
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
