'use client';

import * as React from 'react';

type Entry = React.RefObject<(() => void) | undefined>;

const stack: Entry[] = [];

/**
 * Closes the top-most overlay on Escape. Returns an unregister function. Radix layers and inputs
 * that already handled the key call preventDefault first, so they are left alone.
 */
export function pushEscapeLayer(entry: Entry): () => void {
  if (typeof document === 'undefined' || !document.addEventListener) return () => {};
  if (stack.length === 0) document.addEventListener('keydown', onKeyDown);
  stack.push(entry);
  return () => {
    stack.splice(stack.lastIndexOf(entry), 1);
    if (stack.length === 0) document.removeEventListener('keydown', onKeyDown);
  };
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  // An IME composition's Escape cancels the composition, not the dialog.
  if (event.isComposing || event.keyCode === 229) return;
  // A busy top layer swallows the key, so nothing underneath closes either.
  event.preventDefault();
  stack[stack.length - 1]?.current?.();
}

/**
 * The backdrop of a hand-rolled dialog. Pass `onEscape={undefined}` while closing would interrupt
 * a payment, save or other in-flight work.
 */
export function Overlay({
  onEscape,
  ...props
}: React.ComponentProps<'div'> & { onEscape: (() => void) | undefined }) {
  const handler = React.useRef(onEscape);
  React.useEffect(() => {
    handler.current = onEscape;
  });
  React.useEffect(() => pushEscapeLayer(handler), []);
  return <div {...props} />;
}
