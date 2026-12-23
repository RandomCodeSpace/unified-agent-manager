import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// tailwind-merge must know the DESIGN.md type scale, shadows and layout sizes, or `text-ui`
// would be treated as a colour and dropped when merged with `text-ink`, and `max-w-sheet`
// would survive a `max-w-[...]` override (both stay, and the later rule in the CSS wins).
const twMerge = extendTailwindMerge({
  extend: {
    theme: { spacing: ['rail', 'rail-collapsed', 'drawer', 'header', 'sheet', 'panel'] },
    classGroups: {
      'font-size': [
        {
          text: [
            'badge',
            'eyebrow',
            'keycap',
            'meta',
            'state',
            'caption',
            'code-sm',
            'ui',
            'code',
            'title',
            'chat',
            'chat-lg',
            'display-sm',
            'display-md',
            'stamp',
          ],
        },
      ],
      shadow: [
        {
          shadow: ['raised', 'float', 'modal', 'well', 'focus', 'focus-float', 'highlight', 'highlight-tonal', 'thumb'],
        },
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** Beside `truncate`: a phone shows no tooltip with the rest of a cut name or path, so there it takes a second line. */
export const PHONE_LINES = 'max-sm:line-clamp-2 max-sm:whitespace-normal max-sm:[overflow-wrap:anywhere]';
