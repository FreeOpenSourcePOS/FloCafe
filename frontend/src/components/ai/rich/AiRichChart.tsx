'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { chartGeometry, type ChartPoint } from '@/lib/ai-ui-spec';
import { cn } from '@/lib/utils';
import { asList, asRecord, asText, useFigureFormat } from './useFigureFormat';

const W = 320;
const H = 120;
const PAD = 6;

/** In-house SVG bar and line charts; every point is focusable and read out below the plot. */
export function AiRichChart({
  kind,
  props,
}: {
  kind: 'bar' | 'line';
  props: Record<string, unknown>;
}) {
  const t = useTranslations('ai');
  const format = useFigureFormat();
  const [active, setActive] = useState<number | null>(null);
  const title = asText(props.title);
  const points = asList(props.points).map((raw) => {
    const p = asRecord(raw);
    return { label: asText(p.label), fig: p.value, value: Number(asRecord(p.value).value) };
  });
  const plot: ChartPoint[] = points.map((p) => ({ label: p.label, value: p.value }));
  const geo = chartGeometry(plot, W - PAD * 2, H - PAD * 2);
  const describe = (i: number) => `${points[i].label}: ${format(points[i].fig)}`;
  const shown = active ?? (points.length > 0 ? points.length - 1 : null);
  const mark = 'fill-brand focus:stroke-foreground focus:stroke-2 outline-none';
  return (
    <figure data-testid="ai-rich-chart" data-chart={kind} className="space-y-1">
      <figcaption className="text-xs font-medium">{title || t('richChart')}</figcaption>
      <Ltr as="div" className="rounded-md border border-border bg-background p-1">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="group"
          aria-label={title || t('richChart')}
          className="h-32 w-full"
        >
          <g transform={`translate(${PAD} ${PAD})`}>
            <line
              x1={0}
              x2={W - PAD * 2}
              y1={H - PAD * 2}
              y2={H - PAD * 2}
              className="stroke-border"
            />
            {kind === 'bar' ? (
              geo.bars.map((b, i) => (
                <rect
                  key={i}
                  {...b}
                  rx={2}
                  tabIndex={0}
                  role="img"
                  aria-label={describe(i)}
                  className={cn(mark, active === i && 'opacity-80')}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                  onMouseEnter={() => setActive(i)}
                  onMouseLeave={() => setActive(null)}
                />
              ))
            ) : (
              <>
                <polyline
                  fill="none"
                  className="stroke-brand"
                  strokeWidth={2}
                  points={geo.line.map((p) => `${p.x},${p.y}`).join(' ')}
                />
                {geo.line.map((p, i) => (
                  <circle
                    key={i}
                    cx={p.x}
                    cy={p.y}
                    r={active === i ? 5 : 3.5}
                    tabIndex={0}
                    role="img"
                    aria-label={describe(i)}
                    className={mark}
                    onFocus={() => setActive(i)}
                    onBlur={() => setActive(null)}
                    onMouseEnter={() => setActive(i)}
                    onMouseLeave={() => setActive(null)}
                  />
                ))}
              </>
            )}
          </g>
        </svg>
      </Ltr>
      <p aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
        {shown !== null ? describe(shown) : ''}
      </p>
    </figure>
  );
}
