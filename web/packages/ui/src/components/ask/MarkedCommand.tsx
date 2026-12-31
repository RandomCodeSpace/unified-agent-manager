// The lines of a command, with the ones in color that a person must look at.
import { CodeBlock, type CodeFilesControl } from '@nodaic/ui';
import { Suspense, type Ref } from 'react';
import { lazyAgain } from '../../lib/lazyAgain';
import type { ShellRequest } from '../../lib/shellRisk';

/** The view shows files: the command is the only one, with this name. */
export const COMMAND = 'command';

export interface MarkedCommandProps extends Pick<ShellRequest, 'command' | 'reasons'> {
  /** With it, the view is low and scrolls by itself, and it can go to a line. Without it, it is as high as its lines. */
  control?: Ref<CodeFilesControl>;
}

// Few pages show one, and the lines can be read before the view for them is there.
const CommandLines = lazyAgain(() => import('./CommandLines').then((m) => ({ default: m.CommandLines })));

export function MarkedCommand(props: Readonly<MarkedCommandProps>) {
  return (
    <Suspense
      fallback={
        <CodeBlock
          translate="no"
          variant="quiet"
          copy="none"
          wrap
          lineNumbers
          label="Command"
          code={props.command}
          className={props.control ? 'max-h-60' : undefined}
        />
      }
    >
      <CommandLines {...props} />
    </Suspense>
  );
}
