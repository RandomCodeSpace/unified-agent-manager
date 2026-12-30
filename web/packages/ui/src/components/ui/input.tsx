import { TextInput, type TextInputProps } from '@nodaic/ui';

export type InputProps = Omit<TextInputProps, 'size'> & { size?: 'sm' };

/** Nodaic's field for one line. */
export function Input({ size: _size, ...props }: InputProps) {
  return <TextInput {...(props as TextInputProps)} />;
}

export { SearchInput } from '@nodaic/ui';
