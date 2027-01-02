import { CodeFiles, Text, parseDiff } from '@nodaic/ui';
import { useMemo } from 'react';

/** The recorded change of one edit, in the conversation. */
export function InlinePatch({ path, text }: Readonly<{ path: string; text: string }>) {
  const files = useMemo(() => {
    const file = parseDiff(text).files[0];
    return file?.state === 'ready' ? [{ ...file, path }] : null;
  }, [path, text]);
  if (!files) return <Text tone="neutral">This recorded diff has no supported textual hunks.</Text>;
  return <CodeFiles label={`Changes of ${path}`} files={files} size="small" wrap />;
}
