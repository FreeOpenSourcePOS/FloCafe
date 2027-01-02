'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { RoadmapPanel, type RoadmapPanelProps } from './RoadmapPanel';

const ACTIVITY_EVENTS = [
  'pointerdown',
  'pointermove',
  'keydown',
  'touchstart',
  'touchmove',
  'wheel',
  'scroll',
] as const;

/** Closes the panel it sits in once nobody has used it for `ms`. */
function IdleClose({ ms, onIdle }: { ms: number; onIdle: (open: false) => void }) {
  const marker = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const panel = marker.current?.parentElement;
    if (!panel) return;
    let timer = window.setTimeout(() => onIdle(false), ms);
    const restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => onIdle(false), ms);
    };
    // Capture: scroll does not bubble, and the panel may stop keys further up.
    const options = { capture: true, passive: true };
    ACTIVITY_EVENTS.forEach((name) => panel.addEventListener(name, restart, options));
    return () => {
      window.clearTimeout(timer);
      ACTIVITY_EVENTS.forEach((name) => panel.removeEventListener(name, restart, options));
    };
  }, [ms, onIdle]);

  return <span ref={marker} hidden />;
}

type RoadmapSheetProps = RoadmapPanelProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  idleCloseMs?: number;
  /** The trigger, for callers that open the sheet from one. */
  children?: ReactNode;
};

export function RoadmapSheet({
  open,
  onOpenChange,
  idleCloseMs,
  children,
  ...panel
}: RoadmapSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {children}
      <SheetContent
        data-testid="roadmap-panel"
        className="w-full gap-0 sm:max-w-md"
        showCloseButton={false}
        aria-describedby={undefined}
        tabIndex={-1}
        // Focus the panel itself: no phone keyboard pops up and a stray scan presses nothing.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        <RoadmapPanel {...panel} onClose={() => onOpenChange(false)} />
        {idleCloseMs && <IdleClose ms={idleCloseMs} onIdle={onOpenChange} />}
      </SheetContent>
    </Sheet>
  );
}
