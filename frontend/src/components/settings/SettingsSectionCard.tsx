'use client';

import React from 'react';
import { cn } from '@/lib/utils';

export type SettingsSectionCardProps =
  | ({ as?: 'div' } & React.HTMLAttributes<HTMLDivElement>)
  | ({ as: 'section' } & React.HTMLAttributes<HTMLElement>)
  | ({ as: 'form' } & React.FormHTMLAttributes<HTMLFormElement>);

export function SettingsSectionCard(props: SettingsSectionCardProps) {
  if (props.as === 'form') {
    const { as: _as, className, children, ...rest } = props;
    return (
      <form
        className={cn(
          'rounded-2xl border border-border bg-card p-6 dark:shadow-[0_1px_2px_rgba(0,0,0,0.28)]',
          className,
        )}
        {...rest}
      >
        {children}
      </form>
    );
  }
  if (props.as === 'section') {
    const { as: _as, className, children, ...rest } = props;
    return (
      <section
        className={cn(
          'rounded-2xl border border-border bg-card p-6 dark:shadow-[0_1px_2px_rgba(0,0,0,0.28)]',
          className,
        )}
        {...rest}
      >
        {children}
      </section>
    );
  }
  const { as: _as, className, children, ...rest } = props;
  return (
    <div
      className={cn(
        'rounded-2xl border border-border bg-card p-6 dark:shadow-[0_1px_2px_rgba(0,0,0,0.28)]',
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

export interface SettingsSectionHeaderProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  actions?: React.ReactNode;
  headingAs?: 'h2' | 'h3';
  className?: string;
}

export function SettingsSectionHeader({
  title,
  description,
  icon,
  actions,
  headingAs = 'h2',
  className,
}: SettingsSectionHeaderProps) {
  const Heading = headingAs;
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="min-w-0 flex-1 basis-[min(100%,10rem)]">
        <div className="flex items-center gap-2">
          {icon && (
            <span className="shrink-0 text-muted-foreground" aria-hidden="true">
              {icon}
            </span>
          )}
          <Heading className="text-base font-semibold text-foreground">{title}</Heading>
        </div>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && (
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{actions}</div>
      )}
    </div>
  );
}

export interface SettingsControlRowProps extends Omit<
  React.HTMLAttributes<HTMLDivElement>,
  'title'
> {
  title: React.ReactNode;
  description?: React.ReactNode;
  control: React.ReactNode;
  divided?: boolean;
}

export function SettingsControlRow({
  title,
  description,
  control,
  divided = false,
  className,
  ...rest
}: SettingsControlRowProps) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-4 gap-y-2',
        divided && 'border-t border-border pt-4',
        className,
      )}
      {...rest}
    >
      <div className="min-w-0 flex-1 basis-[min(100%,10rem)]">
        <p className="font-medium text-foreground">{title}</p>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      <div className="max-w-full shrink-0">{control}</div>
    </div>
  );
}
