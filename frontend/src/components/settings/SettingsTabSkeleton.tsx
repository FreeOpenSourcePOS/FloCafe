'use client';

export function SettingsTabSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading settings"
      data-settings-tab-skeleton="true"
      className="w-full max-w-5xl space-y-6 animate-pulse"
    >
      <div className="rounded-xl border border-border bg-card p-6 space-y-4">
        <div className="h-5 w-48 rounded bg-muted" />
        <div className="h-4 w-80 max-w-full rounded bg-muted/70" />
        <div className="space-y-3 pt-2">
          <div className="h-10 w-full rounded-lg bg-muted/60" />
          <div className="h-10 w-full rounded-lg bg-muted/60" />
        </div>
      </div>
      <div className="rounded-xl border border-border bg-card p-6 space-y-4">
        <div className="h-5 w-40 rounded bg-muted" />
        <div className="h-4 w-64 max-w-full rounded bg-muted/70" />
        <div className="h-10 w-full rounded-lg bg-muted/60" />
      </div>
    </div>
  );
}
