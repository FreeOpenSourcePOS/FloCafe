import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const selectVariants = cva(
  'border-input bg-card text-foreground w-full min-w-0 rounded-md border ps-3 pe-9 py-1 shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      size: {
        default: 'h-9 text-base md:text-sm',
        sm: 'h-8 text-xs',
        lg: 'h-10 text-sm',
      },
    },
    defaultVariants: {
      size: 'default',
    },
  },
);

export type SelectProps = Omit<React.ComponentProps<'select'>, 'size'> &
  VariantProps<typeof selectVariants> & {
    htmlSize?: number;
  };

function Select({ className, size = 'default', htmlSize, ...props }: SelectProps) {
  const tokens = className ? className.trim().split(/\s+/).filter(Boolean) : [];
  const hasBaseToken = (predicate: (token: string) => boolean) =>
    tokens.some((token) => !token.includes(':') && predicate(token.replace(/^!|!$/g, '')));

  // Preserve explicit semantic backgrounds (bg-card / bg-background) in dark mode
  // while matching Input's translucent dark surface by default.
  const hasExplicitSurfaceBg =
    hasBaseToken((token) => token.startsWith('bg-') && token !== 'bg-transparent') &&
    !tokens.some((token) => token.replace(/!/g, '').startsWith('dark:bg-'));

  const preservePaddingHeight =
    hasBaseToken((token) => token.startsWith('py-')) &&
    !hasBaseToken((token) => token.startsWith('h-') || token.startsWith('min-h-'));

  return (
    <select
      data-slot="select"
      data-size={size}
      size={htmlSize}
      className={cn(
        selectVariants({ size }),
        !hasExplicitSurfaceBg && 'dark:bg-input/30',
        preservePaddingHeight && 'h-auto',
        className,
      )}
      {...props}
    />
  );
}

export { Select, selectVariants };
