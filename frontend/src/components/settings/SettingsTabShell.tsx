'use client';

import React from 'react';

export interface SettingsTabShellProps {
  title?: string;
  description?: string;
  actions?: React.ReactNode;
  /** Retained for external callers; all settings tabs now render at the uniform shell width. */
  maxWidth?: 'wide';
  children: React.ReactNode;
}

export function SettingsTabShell({ title, description, actions, children }: SettingsTabShellProps) {
  const hasHeader = Boolean(title || description || actions);
  return (
    <div data-tour="settings-tab-content" className="w-full max-w-5xl space-y-6">
      {hasHeader && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1">
            {title && <h2 className="text-lg font-semibold text-foreground">{title}</h2>}
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </div>
  );
}
