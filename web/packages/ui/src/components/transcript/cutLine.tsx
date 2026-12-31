import { Separator, Text } from '@nodaic/ui';
import type { BlockTurn } from '../../lib/transcript/folds';

/** Which turn of a block a message started; -1 when none. */
export const turnAt = (turns: readonly BlockTurn[], message: string) => turns.findIndex((turn) => turn.key === message);

/** All that comes after an element in the same part of the page is pale. The head of a block has no box of its own. */
const PALE = '[&~*]:opacity-42 [&~.contents>*]:opacity-42';

/** Where the part of the conversation begins that a rewind takes away: a red line, and all after it is pale. */
export function CutLine({ last }: Readonly<{ last: boolean }>) {
  return (
    // It stays at the top while the reader is further down in what goes away.
    <div data-cut="" className={`sticky top-0 z-10 mt-1 -mb-2 bg-canvas py-1 ${PALE}`}>
      <Separator className="[--nd-separator-line:color-mix(in_srgb,var(--nd-danger)_45%,transparent)] before:w-6 before:flex-none">
        <Text as="span" size="s" strong="medium" tone="danger">
          {last ? 'This message and its answer go away' : 'This message and all after it go away'}
        </Text>
      </Separator>
    </div>
  );
}

/** After a block that has the line in it. */
export const PaleRest = () => <span hidden className={PALE} />;
