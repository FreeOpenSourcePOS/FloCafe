'use client';

/** The shared non-modal card: never takes focus, closes on Esc. Decisions live in the host. */

import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface NudgeCardProps {
  /** Prefix for the card's test ids. */
  id: string;
  icon: ReactNode;
  title: string;
  body: string;
  closeLabel: string;
  primary: { label: string; testId: string; onClick: () => void };
  laterLabel: string;
  neverLabel: string;
  onLater: () => void;
  onNever: () => void;
  children?: ReactNode;
}

export function NudgeCard(props: NudgeCardProps) {
  const { id, primary, onLater } = props;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A dialog on top owns Esc.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      onLater();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onLater]);

  return (
    <div
      role="region"
      aria-labelledby={`${id}-title`}
      data-testid={id}
      className="fixed bottom-12 end-4 z-40 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-xl border border-border bg-background p-4 text-sm shadow-lg motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2"
    >
      <div className="flex items-start gap-2">
        {props.icon}
        <div className="min-w-0 flex-1 space-y-1">
          <p id={`${id}-title`} className="font-semibold text-foreground">
            {props.title}
          </p>
          <p className="text-muted-foreground tabular-nums">{props.body}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="-me-2 -mt-2 size-11 shrink-0"
          aria-label={props.closeLabel}
          data-testid={`${id}-close`}
          onClick={onLater}
        >
          <X size={16} aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="min-h-11"
          data-testid={primary.testId}
          onClick={primary.onClick}
        >
          {primary.label}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-h-11"
          data-testid={`${id}-later`}
          onClick={onLater}
        >
          {props.laterLabel}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="min-h-11"
          data-testid={`${id}-never`}
          onClick={props.onNever}
        >
          {props.neverLabel}
        </Button>
      </div>
      {props.children}
    </div>
  );
}
