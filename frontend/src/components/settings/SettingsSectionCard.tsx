'use client';

import React from 'react';

function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(' ');
}

export type SettingsSectionCardProps =
  | ({ as?: 'div' } & React.HTMLAttributes<HTMLDivElement>)
  | ({ as: 'section' } & React.HTMLAttributes<HTMLElement>)
  | ({ as: 'form' } & React.FormHTMLAttributes<HTMLFormElement>);

export function SettingsSectionCard(props: SettingsSectionCardProps) {
  if (props.as === 'form') {
    const { as: _as, className, children, ...rest } = props;
    return (
      <form className={cx('rounded-xl border border-border bg-card p-6', className)} {...rest}>
        {children}
      </form>
    );
  }
  if (props.as === 'section') {
    const { as: _as, className, children, ...rest } = props;
    return (
      <section className={cx('rounded-xl border border-border bg-card p-6', className)} {...rest}>
        {children}
      </section>
    );
  }
  const { as: _as, className, children, ...rest } = props;
  return (
    <div className={cx('rounded-xl border border-border bg-card p-6', className)} {...rest}>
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
  id?: string;
  className?: string;
}

export function SettingsSectionHeader({
  title,
  description,
  icon,
  actions,
  headingAs = 'h2',
  id,
  className,
}: SettingsSectionHeaderProps) {
  const Heading = headingAs;
  return (
    <div className={cx('flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          {icon && (
            <span className="shrink-0 text-muted-foreground" aria-hidden="true">
              {icon}
            </span>
          )}
          <Heading id={id} className="text-base font-semibold text-foreground">
            {title}
          </Heading>
        </div>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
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
      className={cx(
        'flex items-center justify-between gap-4',
        divided && 'border-t border-border pt-4',
        className,
      )}
      {...rest}
    >
      <div className="min-w-0 flex-1">
        <p className="font-medium text-foreground">{title}</p>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}
