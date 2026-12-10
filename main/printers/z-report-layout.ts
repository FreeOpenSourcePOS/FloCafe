import type { RasterSemanticLineGroup } from '../../shared/print/raster';
import {
  bilingualLabelLines,
  layoutStyledUnit,
  selectBilingualFit,
  thermalDisplayWidth,
  type SemanticLabel,
  type ThermalLayoutContext,
  type ZReportDocument,
} from '../../shared/print';
import type { ThermalPrinterCapabilities } from '../../shared/print/thermal-capabilities';
import { normalizeThermalText, rightAlign, wrapText } from './formatting-helpers';

/** Layout helpers for the thermal X/Z report body (labels, headings, label/value rows). */
export function zLayoutContext(
  columns: number,
  document: ZReportDocument,
  capabilities?: ThermalPrinterCapabilities,
): ThermalLayoutContext {
  return {
    logicalColumns: columns,
    direction: document.direction.base,
    languages: document.languages,
    capabilities,
  };
}

export function zLabelVariants(label: SemanticLabel, columns: number): string[] {
  return [...bilingualLabelLines(label, selectBilingualFit(label, columns))];
}

export function zLaidOutLabel(label: SemanticLabel, context: ThermalLayoutContext): string[] {
  return [...layoutStyledUnit({ label, field: 'Z report label' }, context).lines];
}

export function pushZReportHeading(
  lines: string[],
  label: SemanticLabel,
  context: ThermalLayoutContext,
  financial = false,
): void {
  const layout = layoutStyledUnit({ label, field: 'Z report section' }, context);
  for (const line of layout.lines)
    lines.push(
      (financial ? '{FINANCIAL}' : '') +
        '{BOLD}' +
        normalizeThermalText(line, context.capabilities) +
        '{/BOLD}',
    );
}

export function pushZReportSectionHeading(
  lines: string[],
  label: SemanticLabel,
  context: ThermalLayoutContext,
): void {
  pushZReportHeading(lines, label, context);
}

export function pushZReportEmpty(
  lines: string[],
  label: SemanticLabel,
  context: ThermalLayoutContext,
): void {
  const indentedContext = { ...context, logicalColumns: Math.max(1, context.logicalColumns - 2) };
  for (const line of zLaidOutLabel(label, indentedContext)) {
    lines.push('  ' + normalizeThermalText(line, context.capabilities));
  }
}

export function pushZReportLabelValue(
  lines: string[],
  label: SemanticLabel,
  value: string,
  context: ThermalLayoutContext,
  financial = false,
  rasterGroups?: RasterSemanticLineGroup[],
): void {
  const columns = context.logicalColumns;
  const normalizedValue = normalizeThermalText(value, context.capabilities);
  const labelLines = zLaidOutLabel(label, context);
  const normalizedFirstLabel =
    labelLines.length === 1 ? normalizeThermalText(labelLines[0], context.capabilities) : '';
  const lineIndex = lines.length;
  const leftText =
    labelLines.length === 1
      ? normalizedFirstLabel
      : zLabelVariants(label, columns)
          .map((variant) => normalizeThermalText(variant, context.capabilities))
          .join('  ');
  let formattedLine: string;
  if (
    labelLines.length === 1 &&
    thermalDisplayWidth(normalizedFirstLabel) + 1 + thermalDisplayWidth(normalizedValue) <= columns
  ) {
    formattedLine =
      normalizedFirstLabel +
      rightAlign(normalizedValue, columns - thermalDisplayWidth(normalizedFirstLabel));
    lines.push((financial ? '{FINANCIAL}' : '') + formattedLine);
  } else {
    for (const line of labelLines)
      lines.push(
        (financial ? '{FINANCIAL}' : '') + normalizeThermalText(line, context.capabilities),
      );
    for (const line of wrapText(normalizedValue, columns))
      lines.push((financial ? '{FINANCIAL}' : '') + rightAlign(line, columns));
    formattedLine = `${leftText} ${normalizedValue}`;
  }
  if (rasterGroups && lines.length > lineIndex) {
    rasterGroups.push({
      groupId: `z-label-value-${lineIndex}`,
      lineIndex,
      lineCount: lines.length - lineIndex,
      sourceLines: [formattedLine],
      sourceControlLines: [lines[lineIndex]],
      sourceLayouts: [
        {
          kind: 'financial-summary',
          columns: [
            { text: leftText, align: 'left' },
            { text: normalizedValue, align: 'right' },
          ],
        },
      ],
      ...(financial
        ? {
            financial: true,
            financialSourceLines: [true],
          }
        : {}),
    });
  }
}

export function pushZReportTextValue(
  lines: string[],
  label: SemanticLabel,
  value: string,
  context: ThermalLayoutContext,
): void {
  const labelWithValue: SemanticLabel = {
    primary: `${label.primary} ${value}`,
    ...(label.secondary ? { secondary: `${label.secondary} ${value}` } : {}),
  };
  for (const line of zLaidOutLabel(labelWithValue, context)) {
    lines.push(normalizeThermalText(line, context.capabilities));
  }
}

export function pushZReportRow(
  lines: string[],
  label: SemanticLabel,
  value: string,
  context: ThermalLayoutContext,
  rasterGroups?: RasterSemanticLineGroup[],
): void {
  const prefix = '  ';
  const columns = context.logicalColumns;
  const normalizedValue = normalizeThermalText(value, context.capabilities);
  const labelContext = { ...context, logicalColumns: Math.max(1, columns - prefix.length) };
  const labelLines = zLaidOutLabel(label, labelContext);
  const normalizedFirstLabel =
    labelLines.length === 1 ? normalizeThermalText(labelLines[0], context.capabilities) : '';
  const lineIndex = lines.length;
  const leftText =
    prefix +
    (labelLines.length === 1
      ? normalizedFirstLabel
      : zLabelVariants(label, labelContext.logicalColumns)
          .map((variant) => normalizeThermalText(variant, context.capabilities))
          .join('  '));
  let formattedLine: string;
  if (
    labelLines.length === 1 &&
    prefix.length +
      thermalDisplayWidth(normalizedFirstLabel) +
      1 +
      thermalDisplayWidth(normalizedValue) <=
      columns
  ) {
    formattedLine =
      leftText +
      rightAlign(
        normalizedValue,
        columns - prefix.length - thermalDisplayWidth(normalizedFirstLabel),
      );
    lines.push('{FINANCIAL}' + formattedLine);
  } else {
    for (const line of labelLines)
      lines.push('{FINANCIAL}' + prefix + normalizeThermalText(line, context.capabilities));
    for (const line of wrapText(normalizedValue, columns))
      lines.push('{FINANCIAL}' + rightAlign(line, columns));
    formattedLine = `${leftText} ${normalizedValue}`;
  }
  if (rasterGroups && lines.length > lineIndex) {
    rasterGroups.push({
      groupId: `z-row-${lineIndex}`,
      lineIndex,
      lineCount: lines.length - lineIndex,
      sourceLines: [formattedLine],
      sourceControlLines: [lines[lineIndex]],
      financial: true,
      financialSourceLines: [true],
      sourceLayouts: [
        {
          kind: 'financial-summary',
          columns: [
            { text: leftText, align: 'left' },
            { text: normalizedValue, align: 'right' },
          ],
        },
      ],
    });
  }
}
