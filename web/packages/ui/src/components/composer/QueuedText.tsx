import { Fragment } from 'react';
import { uamMentions } from '../../lib/markdown';
import { readTags } from '../../lib/threadTags';
import { Uam } from '../ui/uam';

/** A queued draft is still Markdown source, including literal code and links. */
export function QueuedText({ text: message }: Readonly<{ text: string }>) {
  const { text } = readTags(message);
  const names = uamMentions(text);
  const ends = names.map((name) => name.index + name.text.length);
  return (
    <>
      {names.map((name, i) => (
        <Fragment key={name.index}>
          {text.slice(ends[i - 1] ?? 0, name.index)}
          <Uam>{name.text}</Uam>
        </Fragment>
      ))}
      {text.slice(ends.at(-1) ?? 0)}
    </>
  );
}
