'use client';

import type { ReactNode } from 'react';
import { AlertTriangle, Inbox } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { AI_UI_LIMITS, type AiUiComponent, type AiUiSpec } from '@shared/ai-ui';
import { isKnownElement, safeActions } from '@/lib/ai-ui-spec';
import { cn } from '@/lib/utils';
import { AiRichActions } from './AiRichActions';
import { AiRichChart } from './AiRichChart';
import { asList, asRecord, asText, isFigure, useFigureFormat } from './useFigureFormat';

type PartProps = { props: Record<string, unknown>; children?: ReactNode };

const TONE: Record<string, string> = {
  good: 'text-emerald-700 dark:text-emerald-400',
  warn: 'text-amber-700 dark:text-amber-400',
  bad: 'text-destructive',
};
const toneClass = (v: unknown) => TONE[asText(v)] ?? '';

function Text({ props }: PartProps) {
  return <p className={cn('whitespace-pre-wrap', toneClass(props.tone))}>{asText(props.text)}</p>;
}

function Heading({ props }: PartProps) {
  const level = Number(props.level);
  const size = level === 1 ? 'text-base' : level === 3 ? 'text-xs uppercase' : 'text-sm';
  return (
    <p
      role="heading"
      aria-level={level >= 1 && level <= 3 ? level : 2}
      className={cn('font-semibold', size)}
    >
      {asText(props.text)}
    </p>
  );
}

function Stat({ props }: PartProps) {
  const format = useFigureFormat();
  return (
    <div className="rounded-lg border border-border bg-background p-3">
      <p className="text-xs text-muted-foreground">{asText(props.label)}</p>
      <p className={cn('text-xl font-semibold tabular-nums', toneClass(props.tone))}>
        {format(props.value)}
      </p>
      {asText(props.hint) && <p className="text-xs text-muted-foreground">{asText(props.hint)}</p>}
    </div>
  );
}

function Table({ props }: PartProps) {
  const t = useTranslations('ai');
  const format = useFigureFormat();
  const columns = asList(props.columns).map(asRecord);
  const rows = asList(props.rows).map(asRecord);
  const title = asText(props.title);
  return (
    <div
      role="region"
      tabIndex={0}
      aria-label={title || t('richTable')}
      className="overflow-x-auto rounded-md border border-border bg-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <table className="w-full text-xs">
        {title && <caption className="p-2 text-start font-medium">{title}</caption>}
        <thead>
          <tr className="border-b border-border">
            {columns.map((c) => (
              <th key={asText(c.key)} scope="col" className="p-2 text-start font-medium">
                {asText(c.label)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-border last:border-0">
              {columns.map((c) => {
                const cell = row[asText(c.key)];
                const numeric = isFigure(cell) && cell.kind !== 'text';
                return (
                  <td key={asText(c.key)} className={cn('p-2', numeric && 'text-end tabular-nums')}>
                    {format(cell)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function KeyValue({ props }: PartProps) {
  const format = useFigureFormat();
  return (
    <dl className="divide-y divide-border rounded-md border border-border bg-background text-xs">
      {asList(props.items).map((raw, i) => {
        const item = asRecord(raw);
        return (
          <div key={i} className="flex justify-between gap-3 p-2">
            <dt className="text-muted-foreground">{asText(item.label)}</dt>
            <dd className="font-medium tabular-nums">{format(item.value)}</dd>
          </div>
        );
      })}
    </dl>
  );
}

function Badge({ props }: PartProps) {
  return (
    <span
      className={cn(
        'inline-block w-fit rounded-full border border-border px-2 py-0.5 text-xs',
        toneClass(props.tone),
      )}
    >
      {asText(props.text)}
    </span>
  );
}

function List({ props }: PartProps) {
  const Tag = props.ordered === true ? 'ol' : 'ul';
  return (
    <Tag className={cn('ms-5 space-y-0.5', props.ordered === true ? 'list-decimal' : 'list-disc')}>
      {asList(props.items).map((item, i) => (
        <li key={i}>{asText(item)}</li>
      ))}
    </Tag>
  );
}

function Notice({ props, error }: PartProps & { error?: boolean }) {
  const Icon = error ? AlertTriangle : Inbox;
  return (
    <div
      role={error ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2 rounded-md border border-border p-3 text-xs',
        error && 'border-destructive/50 text-destructive',
      )}
    >
      <Icon size={16} aria-hidden className="mt-0.5 shrink-0" />
      <div>
        <p className="font-medium">{asText(props.title)}</p>
        {asText(props.hint) && <p className="text-muted-foreground">{asText(props.hint)}</p>}
      </div>
    </div>
  );
}

/** Catalogue component types mapped to their components; the spec can name nothing else. */
const REGISTRY: Record<AiUiComponent, (p: PartProps) => ReactNode> = {
  stack: ({ props, children }) => (
    <div
      className={cn('flex gap-2', props.direction === 'row' ? 'flex-row flex-wrap' : 'flex-col')}
    >
      {children}
    </div>
  ),
  text: Text,
  heading: Heading,
  stat: Stat,
  table: Table,
  barChart: ({ props }) => <AiRichChart kind="bar" props={props} />,
  lineChart: ({ props }) => <AiRichChart kind="line" props={props} />,
  keyValue: KeyValue,
  badge: Badge,
  list: List,
  empty: (p) => <Notice {...p} />,
  error: (p) => <Notice {...p} error />,
};

function Node({ id, spec, depth }: { id: string; spec: AiUiSpec; depth: number }) {
  const t = useTranslations('ai');
  const element = spec.elements[id];
  // A partly streamed spec may name children that have not arrived yet; they render nothing.
  if (depth > AI_UI_LIMITS.maxDepth || !isKnownElement(element)) return null;
  const Component = REGISTRY[element.type];
  const children = asList(element.children).map((child) =>
    typeof child === 'string' ? (
      <Node key={child} id={child} spec={spec} depth={depth + 1} />
    ) : null,
  );
  return (
    <div data-rich-type={element.type} data-unverified={element.unverified ? 'true' : undefined}>
      {element.unverified && (
        <p
          title={t('richUnverifiedHint')}
          className="mb-0.5 inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-800 dark:text-amber-300"
        >
          <AlertTriangle size={12} aria-hidden />
          {t('richUnverified')}
        </p>
      )}
      <Component props={asRecord(element.props)}>{children}</Component>
      <AiRichActions actions={safeActions(element)} />
    </div>
  );
}

/** Renders a validated spec through the component catalogue; never throws on a partial spec. */
export function AiRichAnswer({ spec }: { spec?: AiUiSpec }) {
  if (!spec || typeof spec.root !== 'string' || !spec.root) return null;
  return (
    <div data-testid="ai-rich" className="space-y-2">
      <Node id={spec.root} spec={spec} depth={0} />
    </div>
  );
}
