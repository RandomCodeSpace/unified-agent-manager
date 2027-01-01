// Loaded by MarkedCommand.
import { CodeFiles, type CodeMark } from '@nodaic/ui';
import { useMemo } from 'react';
import { COMMAND, type MarkedCommandProps } from './MarkedCommand';

export function CommandLines({ command, reasons, control }: Readonly<MarkedCommandProps>) {
  const files = useMemo(() => [{ path: COMMAND, code: command }], [command]);
  const marks = useMemo(
    () =>
      reasons.flatMap(({ words, lines }) =>
        lines.map((line): CodeMark => ({ path: COMMAND, side: 'new', line, tone: 'attention', label: words })),
      ),
    [reasons],
  );
  const view = { translate: 'no', label: 'Command', heads: false, wrap: true, files, marks } as const;
  // The view has room at its sides for the edges of a panel. In a form it stands in a line with other parts.
  return control ? (
    <CodeFiles {...view} control={control} className="-mx-4 max-h-60" />
  ) : (
    <CodeFiles {...view} size="small" />
  );
}
