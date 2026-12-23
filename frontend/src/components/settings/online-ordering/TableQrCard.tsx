'use client';

import axios from 'axios';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import {
  DEFAULT_TABLE_QR_DESIGN,
  TABLE_QR_ERROR_LEVELS,
  TABLE_QR_LIMITS,
  TABLE_QR_SIZES,
  type OrderingSiteSettings,
  type TableQrCode,
  type TableQrDesign,
} from '@shared/table-qr';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { Toggle } from '@/components/settings/Toggle';
import { INPUT_CLASS, errorMessage } from '@/components/settings/integrations/shared';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import { exportHtmlDocumentAsPdf } from '@/lib/export-pdf';
import { LANGUAGES } from '@/lib/i18n/languages';
import { printerService } from '@/lib/printer/PrinterService';
import { printMenuInBrowser, reservePrintGesture } from '@/lib/printer/menu-web-print';
import { downloadBlob } from '@/lib/download';
import {
  buildCardsHtml,
  cardToPng,
  prepareLogo,
  safeFileName,
  type RenderedCard,
} from '@/lib/table-qr-output';

type Overview = {
  codes: TableQrCode[];
  site?: OrderingSiteSettings;
  design: TableQrDesign;
  domain: string | null;
  store_name: string;
  language: string;
};

type PrinterOption = { id: string; name: string };

const SIZE_LABELS = { small: 'sizeSmall', medium: 'sizeMedium', large: 'sizeLarge' } as const;
const DIRECTION_LABELS = { auto: 'dirAuto', ltr: 'dirLtr', rtl: 'dirRtl' } as const;

export function TableQrCard({
  isActive,
  domainRevision = 0,
  siteRevision = 0,
}: {
  isActive: boolean;
  domainRevision?: number;
  siteRevision?: number;
}) {
  const t = useTranslations('tableQr');
  const tCommon = useTranslations('common');
  const tIntegrations = useTranslations('integrations');
  const [state, setState] = useState<Overview | null>(null);
  const [design, setDesign] = useState<TableQrDesign>(DEFAULT_TABLE_QR_DESIGN);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [previews, setPreviews] = useState<RenderedCard[]>([]);
  const [printers, setPrinters] = useState<PrinterOption[]>([]);
  const [printerId, setPrinterId] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const designHydratedRef = useRef(false);
  const loadSeqRef = useRef(0);

  const load = useCallback(
    (hydrateDesign = false) => {
      const seq = (loadSeqRef.current += 1);
      return api
        .get('/table-qr')
        .then(({ data }) => {
          if (seq !== loadSeqRef.current) return;
          const next = data as Overview;
          setState(next);
          if (hydrateDesign || !designHydratedRef.current) {
            designHydratedRef.current = true;
            setDesign(next.design);
          }
        })
        .catch((error) => {
          if (seq !== loadSeqRef.current) return;
          toast.error(errorMessage(error, t('failed')));
        });
    },
    [t],
  );

  useEffect(() => {
    if (!isActive) {
      designHydratedRef.current = false;
      loadSeqRef.current += 1;
      return;
    }
    void load(!designHydratedRef.current);
    return () => {
      loadSeqRef.current += 1;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, domainRevision, siteRevision, load]);

  useEffect(() => {
    if (!isActive) return;
    api
      .get('/printers')
      .then(({ data }) => setPrinters((data?.printers ?? []) as PrinterOption[]))
      .catch(() => setPrinters([]));
  }, [isActive]);

  const codes = useMemo(() => state?.codes ?? [], [state]);
  const counterOrdering = state?.site?.counter_ordering ?? false;
  const isCodeActive = useCallback(
    (code: TableQrCode) => code.enabled && (code.kind !== 'counter' || counterOrdering),
    [counterOrdering],
  );
  const chosen = useMemo(() => codes.filter((code) => selected.has(code.id)), [codes, selected]);
  const shownIds = useMemo(() => {
    const pool = chosen.length ? chosen : codes.filter(isCodeActive);
    return (pool.length ? pool : codes).slice(0, 2).map((code) => code.id);
  }, [chosen, codes, isCodeActive]);

  useEffect(() => {
    if (!state || shownIds.length === 0) return;
    const timer = window.setTimeout(() => {
      api
        .post('/table-qr/render', { ids: shownIds, design })
        .then(({ data }) => setPreviews(data.cards as RenderedCard[]))
        .catch(() => setPreviews([]));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [state, shownIds, design]);

  if (!state) return null;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      const own = error instanceof Error && !axios.isAxiosError(error) ? error.message : null;
      toast.error(own || errorMessage(error, t('failed')));
    } finally {
      setBusy(false);
    }
  };

  const targets = () => (chosen.length ? chosen : codes).filter(isCodeActive);
  const draw = async (list: TableQrCode[]): Promise<RenderedCard[]> => {
    const { data } = await api.post('/table-qr/render', {
      ids: list.map((code) => code.id),
      design,
    });
    return data.cards as RenderedCard[];
  };

  const copy = async (code: TableQrCode) => {
    if (!state.domain || !code.link) return toast.error(t('needDomain'));
    if (code.kind === 'counter' && !counterOrdering) return toast.error(t('noCodes'));
    try {
      await navigator.clipboard.writeText(code.link);
      toast.success(tIntegrations('copied'));
    } catch {
      toast.error(t('failed'));
    }
  };

  const toggle = (code: TableQrCode, enabled: boolean) =>
    run(async () => {
      await api.put(`/table-qr/${code.id}/enabled`, { enabled });
      await load(false);
    });

  const rotate = (target: string) =>
    run(async () => {
      await api.post('/table-qr/rotate', { target });
      setConfirming(null);
      toast.success(t('rotated'));
      await load(false);
    });

  const saveDesign = () =>
    run(async () => {
      const { data } = await api.put('/table-qr/design', design);
      setDesign(data.design as TableQrDesign);
      toast.success(t('saved'));
    });

  const resetDesign = () =>
    run(async () => {
      const { data } = await api.delete('/table-qr/design');
      setDesign(data.design as TableQrDesign);
    });

  const uploadLogo = (file: File | undefined) =>
    run(async () => {
      if (!file) return;
      const logo = await prepareLogo(file);
      if (logo.length > TABLE_QR_LIMITS.logoBytes) throw new Error(t('logoTooLarge'));
      setDesign({ ...design, logo });
    });

  const printSlip = (width: 58 | 80) =>
    run(async () => {
      if (!state.domain) return void toast.error(t('needDomain'));
      const list = targets();
      if (list.length === 0) return void toast.error(t('noCodes'));
      const { data } = await api.post('/table-qr/print', {
        ids: list.map((code) => code.id),
        paper_width: width,
        design,
        ...(printerId ? { printer_id: printerId } : {}),
      });
      if (data.webusb === true && Array.isArray(data.bytes)) {
        if (!printerService.isConnected) await printerService.tryReconnect();
        if (!printerService.isConnected) throw new Error(t('printerNotConnected'));
        await printerService.print(new Uint8Array(data.bytes as number[]));
      }
      toast.success(t('printed', { count: data.printed ?? list.length }));
    });

  const printPage = (format: 'card_a6' | 'sheet_a4' | 'sheet_letter') =>
    run(async () => {
      if (!state.domain) return void toast.error(t('needDomain'));
      const list = targets();
      if (list.length === 0) return void toast.error(t('noCodes'));
      const reserved = reservePrintGesture() ?? (window.electronAPI ? undefined : null);
      let handedOff = false;
      try {
        const cards = await draw(list);
        if (cards.length === 0) return void toast.error(t('noCodes'));
        printMenuInBrowser(buildCardsHtml(cards, format, t('title')), reserved);
        handedOff = true;
      } finally {
        if (!handedOff && reserved && !reserved.closed) reserved.close();
      }
    });

  const savePdf = (format: 'card_a6' | 'sheet_a4' | 'sheet_letter') =>
    run(async () => {
      if (!state.domain) return void toast.error(t('needDomain'));
      const list = targets();
      if (list.length === 0) return void toast.error(t('noCodes'));
      const reserved = reservePrintGesture() ?? (window.electronAPI ? undefined : null);
      let handedOff = false;
      try {
        const cards = await draw(list);
        if (cards.length === 0) return void toast.error(t('noCodes'));
        await exportHtmlDocumentAsPdf({
          html: buildCardsHtml(cards, format, t('title')),
          filename: 'table-codes.pdf',
          pageSize: format === 'sheet_letter' ? 'Letter' : 'A4',
          reservedWindow: reserved,
        });
        handedOff = true;
      } finally {
        if (!handedOff && reserved && !reserved.closed) reserved.close();
      }
    });

  const saveImages = (kind: 'png' | 'svg') =>
    run(async () => {
      if (!state.domain) return void toast.error(t('needDomain'));
      const list = targets();
      if (list.length === 0) return void toast.error(t('noCodes'));
      const cards = await draw(list);
      if (cards.length === 0) return void toast.error(t('noCodes'));
      for (const card of cards) {
        const name = `table-${safeFileName(card.label || 'counter')}.${kind}`;
        downloadBlob(
          kind === 'png'
            ? await cardToPng(card.svg)
            : new Blob([card.svg], { type: 'image/svg+xml' }),
          name,
        );
      }
    });

  const setText = (key: 'header' | 'footer' | 'wifi', value: string) =>
    setDesign({ ...design, [key]: value });

  return (
    <SettingsSectionCard
      as="section"
      data-setting-section="online-ordering-table-codes"
      className="space-y-5 text-sm"
      data-testid="table-qr-card"
    >
      <SettingsSectionHeader title={t('title')} description={t('hint')} />
      {!state.domain && (
        <p role="status" className="rounded-lg border border-amber-500 bg-amber-500/10 p-3">
          {t('needDomain')}
        </p>
      )}

      <div className="space-y-1">
        {codes.map((code) => {
          const counterInactive = code.kind === 'counter' && !counterOrdering;
          return (
            <div
              key={code.id}
              className={`flex flex-wrap items-center gap-3 border-b border-border py-2${counterInactive ? ' opacity-60' : ''}`}
              data-testid="table-qr-row"
            >
              <input
                type="checkbox"
                aria-label={code.kind === 'counter' ? t('counter') : code.label}
                checked={selected.has(code.id)}
                onChange={(event) => {
                  const next = new Set(selected);
                  if (event.target.checked) next.add(code.id);
                  else next.delete(code.id);
                  setSelected(next);
                }}
              />
              <span className="min-w-24 flex-1 font-medium">
                {code.kind === 'counter' ? t('counter') : code.label}
                {counterInactive && (
                  <span
                    data-testid="table-qr-counter-inactive"
                    className="ms-2 rounded bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground"
                  >
                    {tCommon('inactive')}
                  </span>
                )}
              </span>
              <Toggle
                value={code.enabled}
                label={t('enabled')}
                disabled={busy || counterInactive}
                onChange={(value) => void toggle(code, value)}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={counterInactive}
                onClick={() => void copy(code)}
              >
                {tIntegrations('copy')}
              </Button>
              {confirming === code.id ? (
                <>
                  <span className="text-destructive">{t('rotateConfirm')}</span>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    onClick={() => void rotate(code.id)}
                  >
                    {t('rotate')}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setConfirming(null)}>
                    {tCommon('cancel')}
                  </Button>
                </>
              ) : (
                <Button size="sm" variant="outline" onClick={() => setConfirming(code.id)}>
                  {t('rotate')}
                </Button>
              )}
            </div>
          );
        })}
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setSelected(new Set(selected.size ? [] : codes.map((code) => code.id)))}
          >
            {selected.size ? t('selectNone') : tCommon('selectAll')}
          </Button>
          {confirming === 'all' ? (
            <>
              <span className="text-destructive">{t('rotateAllConfirm')}</span>
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() => void rotate('all')}
              >
                {t('rotateAll')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setConfirming(null)}>
                {tCommon('cancel')}
              </Button>
            </>
          ) : (
            <Button size="sm" variant="outline" onClick={() => setConfirming('all')}>
              {t('rotateAll')}
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          <h3 className="font-medium">{t('designTitle')}</h3>
          {(['header', 'footer', 'wifi'] as const).map((key) => (
            <label key={key} className="block space-y-1">
              <span>{t(key)}</span>
              <input
                value={design[key]}
                maxLength={TABLE_QR_LIMITS.text}
                onChange={(event) => setText(key, event.target.value)}
                className={INPUT_CLASS}
              />
            </label>
          ))}
          <p className="text-xs text-muted-foreground">
            {t('variables', { a: '{table_name}', b: '{store_name}', c: '{url}' })}
          </p>
          <div className="flex flex-wrap items-end gap-4">
            <label className="space-y-1">
              <span className="block">{t('accent')}</span>
              <input
                type="color"
                value={design.accent || '#000000'}
                onChange={(event) => setDesign({ ...design, accent: event.target.value })}
              />
            </label>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setDesign({ ...design, accent: '' })}
            >
              {t('blackWhite')}
            </Button>
            <label className="space-y-1">
              <span className="block">{t('size')}</span>
              <select
                value={design.size}
                onChange={(event) =>
                  setDesign({ ...design, size: event.target.value as TableQrDesign['size'] })
                }
                className={INPUT_CLASS}
              >
                {TABLE_QR_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {t(SIZE_LABELS[size])}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="block">{t('errorLevel')}</span>
              <select
                value={design.logo ? 'H' : design.error_level}
                disabled={Boolean(design.logo)}
                onChange={(event) =>
                  setDesign({
                    ...design,
                    error_level: event.target.value as TableQrDesign['error_level'],
                  })
                }
                className={INPUT_CLASS}
              >
                {TABLE_QR_ERROR_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {level}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-4">
            <label className="space-y-1">
              <span className="block">{t('language')}</span>
              <select
                value={design.language}
                onChange={(event) => setDesign({ ...design, language: event.target.value })}
                className={INPUT_CLASS}
              >
                <option value="">{t('languageStore')}</option>
                {Object.entries(LANGUAGES).map(([code, entry]) => (
                  <option key={code} value={code}>
                    {entry.nativeName}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="block">{t('direction')}</span>
              <select
                value={design.direction}
                onChange={(event) =>
                  setDesign({
                    ...design,
                    direction: event.target.value as TableQrDesign['direction'],
                  })
                }
                className={INPUT_CLASS}
              >
                {(['auto', 'ltr', 'rtl'] as const).map((value) => (
                  <option key={value} value={value}>
                    {t(DIRECTION_LABELS[value])}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="space-y-1">
              <span className="block">{t('logo')}</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(event) => void uploadLogo(event.target.files?.[0])}
              />
            </label>
            {design.logo && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setDesign({ ...design, logo: '' })}
              >
                {t('removeLogo')}
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button disabled={busy} onClick={() => void saveDesign()}>
              {tCommon('save')}
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => void resetDesign()}>
              {t('resetDesign')}
            </Button>
          </div>
        </div>

        <div className="space-y-3">
          <h3 className="font-medium">{t('preview')}</h3>
          <div className="flex flex-wrap gap-3" data-testid="table-qr-preview">
            {previews.map((card) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={card.id}
                alt={card.label || t('counter')}
                className="h-72 rounded-lg border border-border bg-white"
                src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(card.svg)}`}
              />
            ))}
          </div>
          {!state.domain && <p className="text-xs text-muted-foreground">{t('previewNote')}</p>}
        </div>
      </div>

      <div className="space-y-3">
        <h3 className="font-medium">{t('outputs')}</h3>
        <p className="text-xs text-muted-foreground">
          {chosen.length ? t('outputsSelected', { count: chosen.length }) : t('outputsAll')}
        </p>
        {printers.length > 0 && (
          <label className="block space-y-1">
            <span>{t('printer')}</span>
            <select
              value={printerId}
              onChange={(event) => setPrinterId(event.target.value)}
              className={INPUT_CLASS}
            >
              <option value="">{t('printerDefault')}</option>
              {printers.map((printer) => (
                <option key={printer.id} value={printer.id}>
                  {printer.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => void printSlip(58)}>
            {t('slip58')}
          </Button>
          <Button disabled={busy} onClick={() => void printSlip(80)}>
            {t('slip80')}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void printPage('card_a6')}>
            {t('cardA6')}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void printPage('sheet_a4')}>
            {t('sheetA4')}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void printPage('sheet_letter')}>
            {t('sheetLetter')}
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void savePdf('sheet_a4')}>
            {t('pdfA4')}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void savePdf('sheet_letter')}>
            {t('pdfLetter')}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void saveImages('png')}>
            {t('png')}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void saveImages('svg')}>
            {t('svg')}
          </Button>
        </div>
      </div>
    </SettingsSectionCard>
  );
}
