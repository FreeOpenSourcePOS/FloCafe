'use client';

import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { rasterCapabilityEnabled } from '@print/raster';
import type { ThermalPrinterCapabilities } from '@print/thermal-capabilities';

/**
 * Warns when bills should carry the logo but the default printer's profile cannot print images.
 * `enabled` is false for browser printing, which draws the logo itself.
 */
export function LogoPrintWarning({
  enabled,
  printers,
}: {
  enabled: boolean;
  printers: { name: string; is_default: number; capabilities?: ThermalPrinterCapabilities }[];
}) {
  const t = useTranslations('settings');
  const printer = printers.find((p) => p.is_default === 1);
  if (!enabled || !printer?.capabilities || rasterCapabilityEnabled(printer.capabilities)) {
    return null;
  }
  return (
    <p
      role="status"
      data-testid="logo-unsupported-warning"
      className="col-span-full mt-1 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
    >
      <AlertTriangle size={14} className="mt-0.5 shrink-0" />
      {t('logoUnsupportedWarning', { printer: printer.name })}
    </p>
  );
}
