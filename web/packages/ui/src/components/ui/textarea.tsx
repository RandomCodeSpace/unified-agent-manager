import { TextArea, type TextAreaProps } from '@nodaic/ui';

/** Nodaic's field for more than one line: 3 rows by default, resizable on its height only. Not the composer. */
export function Textarea({ rows = 3, ...props }: TextAreaProps) {
  return <TextArea rows={rows} {...props} />;
}
