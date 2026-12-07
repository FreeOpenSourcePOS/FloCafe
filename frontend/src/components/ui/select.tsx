import * as React from 'react';

import { cn } from '@/lib/utils';

function Select({ className, multiple, size, ...props }: React.ComponentProps<'select'>) {
  const tokens = className ? className.trim().split(/\s+/).filter(Boolean) : [];
  const hasBaseToken = (predicate: (token: string) => boolean) =>
    tokens.some((token) => !token.includes(':') && predicate(token.replace(/^!|!$/g, '')));

  // Preserve explicit semantic backgrounds (bg-card / bg-background) in dark mode
  // while matching Input's translucent dark surface by default.
  const hasExplicitSurfaceBg =
    hasBaseToken((token) => token.startsWith('bg-') && token !== 'bg-transparent') &&
    !tokens.some((token) => token.replace(/!/g, '').startsWith('dark:bg-'));

  const hasCustomFocusRing = tokens.some((token) => {
    const parts = token.replace(/^!|!$/g, '').split(':');
    const utility = parts[parts.length - 1];
    const variants = parts.slice(0, -1);
    return variants.includes('focus') && utility.startsWith('ring-');
  });

  const isMultiRow = Boolean(multiple || (size !== undefined && size > 1));
  const usesNativeChrome = Boolean(multiple || size !== undefined);
  const preservePaddingHeight =
    hasBaseToken((token) => token.startsWith('py-')) &&
    !hasBaseToken((token) => token.startsWith('h-') || token.startsWith('min-h-'));

  return (
    <select
      data-slot="select"
      multiple={multiple}
      size={size}
      className={cn(
        'border-input bg-card text-foreground w-full min-w-0 rounded-md border py-1 text-base shadow-xs transition-[color,box-shadow] outline-none focus-visible:outline-hidden aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
        !hasCustomFocusRing &&
          'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
        usesNativeChrome ? 'px-3' : 'ps-3 pe-9',
        isMultiRow || preservePaddingHeight ? 'h-auto' : 'h-9',
        !hasExplicitSurfaceBg && 'dark:bg-input/30',
        className,
      )}
      {...props}
    />
  );
}

export { Select };
