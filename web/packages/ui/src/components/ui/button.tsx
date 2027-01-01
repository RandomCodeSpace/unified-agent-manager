import { Button as NodaicButton, IconButton, type ButtonProps as NodaicButtonProps, type Tone } from '@nodaic/ui';

type Variant = 'primary' | 'secondary' | 'ghost' | 'subtle' | 'danger' | 'destructive' | 'warning' | 'tinted' | 'link';
type Size = 'xs' | 'sm' | 'md' | 'lg' | 'icon-sm' | 'icon' | 'icon-md';

/** Nodaic allows only some pairs of the two, as `lookOf` gives them; for the types here one of them stands for all. */
type Toned = { variant: 'quiet'; tone?: Tone; quiet?: undefined };

const VARIANTS = {
  primary: 'primary',
  secondary: 'secondary',
  ghost: 'quiet',
  subtle: 'quiet',
  danger: 'danger',
  warning: 'secondary',
  tinted: 'secondary',
  link: 'link',
} as const;
const SIZES = {
  xs: 'tiny',
  sm: 'small',
  md: 'medium',
  lg: 'medium',
  'icon-sm': 'tiny',
  icon: 'small',
  'icon-md': 'medium',
} as const;

export interface ButtonProps extends Omit<NodaicButtonProps, 'variant' | 'size' | 'busy' | 'tone' | 'quiet'> {
  variant?: Variant;
  size?: Size;
  /** The colour of the words of a button without a fill: `neutral` is grey until it is pointed at. */
  tone?: Tone;
  /** Of a link: its line shows only at the pointer and the focus, for names in lists. */
  quiet?: boolean;
  loading?: boolean;
}

/** Only a button without a fill has a tone of its own; the red one of a confirm step is the main button in red, and a wider grant the grey one in amber. */
function lookOf(variant: Variant, tone: Tone | undefined, quiet: boolean | undefined) {
  if (variant === 'destructive') return { variant: 'primary', tone: 'danger' } as const;
  if (variant === 'warning') return { variant: 'secondary', tone: 'warning' } as const;
  const look = VARIANTS[variant];
  if (look === 'link') return { variant: look, tone, quiet };
  return look === 'quiet' ? { variant: look, tone } : { variant: look };
}

/** Nodaic's button. Forwards every prop to the <button>, so Base UI parts can `render={<Button />}`. */
export function Button({ variant = 'ghost', size = 'md', tone, quiet, loading, children, ...props }: ButtonProps) {
  const look = lookOf(variant, tone, quiet);
  const rest = { ...props, size: SIZES[size], busy: loading };
  const name = props['aria-label'];
  if (!size.startsWith('icon') || !name || look.variant === 'link')
    return (
      <NodaicButton {...rest} {...(look as Toned)}>
        {children}
      </NodaicButton>
    );
  return (
    <IconButton {...rest} {...(look as Toned)} label={name}>
      {children}
    </IconButton>
  );
}
