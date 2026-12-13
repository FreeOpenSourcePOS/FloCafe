'use client';

import { memo, type ReactNode } from 'react';
import { parseMarkdown, type MdAlign, type MdBlock, type MdInline } from '@/lib/ai-markdown';

const ALIGN_CLASS: Record<string, string> = {
  start: 'text-start',
  center: 'text-center',
  end: 'text-end',
};

function renderInline(nodes: readonly MdInline[]): ReactNode {
  return nodes.map((node, i) => {
    switch (node.t) {
      case 'text':
        return node.v;
      case 'br':
        return <br key={i} />;
      case 'code':
        return (
          <code key={i} className="rounded bg-background/70 px-1 py-0.5 font-mono text-[0.85em]">
            {node.v}
          </code>
        );
      case 'strong':
        return <strong key={i}>{renderInline(node.c)}</strong>;
      case 'em':
        return <em key={i}>{renderInline(node.c)}</em>;
      case 'link':
        // The host is always shown: link text written by a model can name a different site.
        return (
          <span key={i}>
            <a
              href={node.href}
              title={node.href}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="text-brand underline underline-offset-2 break-words"
            >
              {renderInline(node.c)}
            </a>
            <span className="text-muted-foreground"> ({new URL(node.href).host})</span>
          </span>
        );
    }
  });
}

function cellAlign(align: MdAlign) {
  return align ? ALIGN_CLASS[align] : 'text-start';
}

function renderBlock(block: MdBlock, key: number): ReactNode {
  switch (block.t) {
    case 'p':
      return <p key={key}>{renderInline(block.c)}</p>;
    case 'h':
      return (
        <p
          key={key}
          role="heading"
          aria-level={Math.min(6, block.level + 2)}
          className="font-semibold"
        >
          {renderInline(block.c)}
        </p>
      );
    case 'ul':
      return (
        <ul key={key} className="list-disc space-y-0.5 ps-5">
          {block.items.map((item, i) => (
            <li key={i}>{renderInline(item)}</li>
          ))}
        </ul>
      );
    case 'ol':
      return (
        <ol key={key} start={block.start} className="list-decimal space-y-0.5 ps-5">
          {block.items.map((item, i) => (
            <li key={i}>{renderInline(item)}</li>
          ))}
        </ol>
      );
    case 'code':
      return (
        <pre
          key={key}
          dir="ltr"
          className="overflow-x-auto rounded-md bg-background/70 p-2 text-start font-mono text-xs"
        >
          <code>{block.v}</code>
        </pre>
      );
    case 'quote':
      return (
        <blockquote key={key} className="border-s-2 border-border ps-3 text-muted-foreground">
          {block.c.map(renderBlock)}
        </blockquote>
      );
    case 'hr':
      return <hr key={key} className="border-border" />;
    case 'table':
      return (
        <div key={key} className="overflow-x-auto" tabIndex={0}>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr>
                {block.head.map((cell, i) => (
                  <th
                    key={i}
                    scope="col"
                    className={`border-b border-border px-2 py-1 font-semibold ${cellAlign(block.align[i])}`}
                  >
                    {renderInline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r} className="border-b border-border/60">
                  {row.map((cell, i) => (
                    <td key={i} className={`px-2 py-1 align-top ${cellAlign(block.align[i])}`}>
                      {renderInline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

/** Renders the safe markdown subset; no HTML is ever injected. */
export const AiMarkdown = memo(function AiMarkdown({ text }: { text: string }) {
  return <div className="space-y-2 break-words">{parseMarkdown(text).map(renderBlock)}</div>;
});
