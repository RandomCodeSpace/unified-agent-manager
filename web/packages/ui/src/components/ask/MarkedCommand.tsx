// The lines of a command, with the ones in color that a person must look at. Apart, as few permissions need the view.
import { CodeFiles, type CodeFilesControl, type CodeMark } from '@nodaic/ui';
import { useMemo, type Ref } from 'react';
import type { ShellRequest } from '../../lib/shellRisk';

/** The view shows files: the command is the only one, with this name. */
const COMMAND = 'command';

export function MarkedCommand({
  command,
  reasons,
  control,
}: Readonly<Pick<ShellRequest, 'command' | 'reasons'> & { control: Ref<CodeFilesControl> }>) {
  const files = useMemo(() => [{ path: COMMAND, code: command }], [command]);
  const marks = useMemo(
    () =>
      reasons.flatMap(({ words, lines }) =>
        lines.map((line): CodeMark => ({ path: COMMAND, side: 'new', line, tone: 'attention', label: words })),
      ),
    [reasons],
  );
  return (
    <CodeFiles
      translate="no"
      label="Command"
      heads={false}
      wrap
      className="max-h-60"
      files={files}
      marks={marks}
      control={control}
    />
  );
}
