'use client';
import { useTranslations } from 'use-intl';
import { useVariancePolicy } from '@/hooks/useVariancePolicy';
import { Ltr } from '@/components/layout/Ltr';
import {
  CashCloseTicketPreview,
  type CashCloseTicketPreviewProps,
} from '@/components/dashboard/CashCloseTicketPreview';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { DatePickerInput } from '@/components/ui/date-picker-input';
import {
  Lock,
  Loader2,
  Printer,
  AlertTriangle,
  X,
  Check,
  ArrowLeft,
  ArrowRight,
  Download,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  MessageCircle,
} from 'lucide-react';
import type { CashCloseModel } from '@/hooks/useCashClose';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { CashReportExtrasSection, ReportStamp } from '@/components/dashboard/CashReportExtras';
import { SendWhatsAppReportModal } from '@/components/dashboard/SendWhatsAppReportModal';

/** Day-close wizard modal (steps 1 Revisar / 2 Contar / 3 Cerrar).
 *  Pure view over useCashClose: every value and action arrives on
 *  `model`, so this file holds JSX only. */
export function CashCloseModal({
  model,
  dailySalesExport,
}: {
  model: CashCloseModel;
  dailySalesExport?: { busy: boolean; exportPdf: (businessDate: string) => void };
}) {
  const {
    closeOpen,
    setCloseOpen,
    closeAnotherDay,
    businessDate,
    setBusinessDate,
    selectedSessionId,
    setSelectedSessionId,
    xReport,
    xLoading,
    xError,
    closeStep,
    setCloseStep,
    openingFloatInput,
    setOpeningFloatInput,
    countedInput,
    setCountedInput,
    submittingClose,
    submitError,
    alreadyClosedOverride,
    setAlreadyClosedOverride,
    amountsValid,
    expectedCashTotalCents,
    varianceCents,
    closeNote,
    setCloseNote,
    closedZ,
    printingZ,
    exportingReport,
    exportReport,
    hasPrintedFresh,
    setHasPrintedFresh,
    hydratedZ,
    minorFactor,
    fmt,
    unitAdapter,
    t,
    tCommon,
    shiftDate,
    todayLocal,
    submitClose,
    printZ,
    printX,
    canSendWhatsApp,
    canViewSettings,
    openWhatsAppReport,
    whatsAppOpen,
    setWhatsAppOpen,
    sendWhatsAppReport,
    whatsappCountry,
  } = model;
  const tPos = useTranslations('pos');
  const tVariance = useTranslations('cashVariance');
  const { previewFlag } = useVariancePolicy(closeOpen);
  const blockingOpenShift = xReport?.blockingOpenShift ?? null;
  const dailySalesDate =
    closeStep === 3 ? closedZ?.business_date : xReport?.businessDate || (xReport && businessDate);
  const exportMenu = (report: 'x' | 'z') => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" disabled={exportingReport}>
          <Download size={14} />
          {t('exportSales')}
          <ChevronDown size={14} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem
          onSelect={() => {
            void exportReport(report, 'xlsx');
          }}
        >
          <FileSpreadsheet size={14} />
          {t('exportXlsx')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            void exportReport(report, 'csv');
          }}
        >
          <FileText size={14} />
          {t('exportCsv')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            void exportReport(report, 'pdf');
          }}
        >
          <FileText size={14} />
          {t('exportPdf')}
        </DropdownMenuItem>
        {canSendWhatsApp && (report === 'x' ? xReport : closedZ) && (
          <DropdownMenuItem onSelect={() => openWhatsAppReport(report)}>
            <MessageCircle size={14} className="text-emerald-500" />
            {t('sendViaWhatsApp')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <>
      {/* ── Close-day modal ─────────────────────────────────────────────── */}
      <Dialog
        open={closeOpen}
        onOpenChange={(next) => {
          // Block mid-submit close so the operator can't drop a POST in flight.
          if (!next && submittingClose) return;
          setCloseOpen(next);
        }}
      >
        <DialogContent
          className="sm:max-w-lg max-h-[90vh] flex flex-col"
          // The browser-native date picker popup renders outside the Radix
          // portal; without this, clicking a day closes the modal and the
          // date selection is swallowed. Spec requires past-date late closes.
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Lock size={18} className="text-foreground" />
              {t('closeShift')}
              {xReport && (
                <span className="ms-2 text-sm font-normal text-muted-foreground">
                  <Ltr>{xReport.businessDate}</Ltr>
                </span>
              )}
            </DialogTitle>
            <DialogDescription>{closeStep === 3 ? t('zReport') : t('xReport')}</DialogDescription>
          </DialogHeader>

          {/* 3-step stepper (Toast-style): 1 Revisar · 2 Contar · 3 Cerrar.
        On a hydrated close the auto-jump above puts us on step 3 and
        the stepper reflects that. Completed steps get the check; the
        active step gets the ring. Pure visual — clicks are routed by
        the Back/Continue footer, not the chips themselves. */}
          <ol
            className="flex items-center gap-2 px-1 pb-1 select-none"
            aria-label={t('closeFlowLabel')}
          >
            {([1, 2, 3] as const).map((step, i) => {
              const completed = closeStep > step;
              const active = closeStep === step;
              const label =
                step === 1
                  ? t('closeStepReview')
                  : step === 2
                    ? t('closeStepCount')
                    : t('closeStepDone');
              return (
                <li key={step} className="flex items-center gap-2 flex-1 last:flex-none">
                  <span
                    className={`flex items-center justify-center w-6 h-6 rounded-full text-[11px] font-semibold border ${active ? 'bg-brand text-white border-brand' : completed ? 'bg-brand/15 text-brand border-brand/30' : 'bg-muted text-muted-foreground border-border'}`}
                    aria-current={active ? 'step' : undefined}
                  >
                    {completed ? <Check size={12} /> : step}
                  </span>
                  <span
                    className={`text-xs ${active ? 'font-medium text-foreground' : 'text-muted-foreground'}`}
                  >
                    {label}
                  </span>
                  {i < 2 && (
                    <span
                      aria-hidden="true"
                      className={`flex-1 h-px ${completed ? 'bg-brand/40' : 'bg-border'}`}
                    />
                  )}
                </li>
              );
            })}
          </ol>

          <div className="flex-1 overflow-y-auto -mx-1 px-1 py-0.5 space-y-4">
            {/* ── Step 1: Revisar ── X summary only, no inputs except the date. */}
            {closeStep === 1 && (
              <div className="space-y-3">
                {xLoading && (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground py-6 justify-center">
                    <Loader2 size={16} className="animate-spin" />
                    {tCommon('loading')}
                  </div>
                )}
                {xError && (
                  <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-950/35 dark:text-red-300">
                    <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                    <span>{xError}</span>
                  </div>
                )}
                <div>
                  <label
                    htmlFor="business-date"
                    className="block text-sm text-muted-foreground mb-1"
                  >
                    {t('businessDateLabel')}
                  </label>
                  <DatePickerInput
                    id="business-date"
                    type="date"
                    value={businessDate}
                    min={shiftDate(todayLocal, -365)}
                    max={todayLocal}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) return;
                      if (next > todayLocal) return;
                      setSelectedSessionId(null);
                      setBusinessDate(next);
                    }}
                    pickerAriaLabel={t('openDatePicker')}
                    className="w-full ps-3 py-2 text-sm border border-border rounded-lg bg-background text-foreground outline-none focus:ring-2 focus:ring-brand/30"
                  />
                  {xReport?.periodStart && xReport?.periodEnd && (
                    <p className="text-xs text-muted-foreground mt-1">
                      {t('periodWindow', { start: xReport.periodStart, end: xReport.periodEnd })}
                    </p>
                  )}
                </div>
                {xReport && (
                  <>
                    {(xReport.openShifts?.length ?? 0) > 0 && (
                      <div>
                        <label
                          htmlFor="x-report-shift-filter"
                          className="block text-sm text-muted-foreground mb-1"
                        >
                          {tPos('xReportShiftFilterLabel')}
                        </label>
                        <select
                          id="x-report-shift-filter"
                          value={selectedSessionId ?? ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSelectedSessionId(val ? Number(val) : null);
                          }}
                          className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background text-foreground"
                        >
                          <option value="">{tPos('xReportAllShifts')}</option>
                          {xReport.openShifts?.map((s) => (
                            <option key={s.id} value={s.id}>
                              #{s.id} - {s.opened_by_name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={printingZ}
                        onClick={() => void printX()}
                      >
                        <Printer size={14} />
                        {t('printXReport')}
                      </Button>
                      {exportMenu('x')}
                    </div>
                    <ReportStamp kind="x" />
                    {(xReport.alreadyClosed || alreadyClosedOverride) && (
                      <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-200">
                        <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                        <span>{t('alreadyClosed')}</span>
                      </div>
                    )}
                    {blockingOpenShift && (
                      <div
                        role="alert"
                        data-testid="day-close-open-shift-blocker"
                        className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-200"
                      >
                        <AlertTriangle
                          size={16}
                          className="shrink-0 mt-0.5 text-amber-700 dark:text-amber-400"
                        />
                        <div className="space-y-1">
                          <p className="font-medium">{tPos('dayCloseBlockedByOpenShiftTitle')}</p>
                          <p className="text-xs text-amber-800 dark:text-amber-200/80">
                            {tPos('dayCloseBlockedByOpenShiftHint', {
                              id: blockingOpenShift.id,
                              name: blockingOpenShift.opened_by_name,
                            })}
                          </p>
                          {(xReport.openShifts?.length ?? 0) > 1 && (
                            <ul className="list-disc ps-4 pt-1 text-xs text-amber-800 dark:text-amber-200/80">
                              {xReport.openShifts?.map((s) => (
                                <li key={s.id}>
                                  #{s.id} - {s.opened_by_name}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </div>
                    )}
                    {/* Two hero numbers, then a flat methods list. No inputs
                  here: counting is step 2. */}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="rounded-lg border border-border p-3 bg-muted/40">
                        <p className="text-xs text-muted-foreground">{t('xReportSales')}</p>
                        {/* grossCollected is already display MAJOR units
                      (backend divides by minorFactor at the response
                      boundary, same convention as paymentMethods[].total
                      below) — do NOT divide again here. */}
                        <p className="text-lg font-semibold text-foreground ltr-island">
                          <Ltr>{fmt(xReport.grossCollected)}</Ltr>
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-1">
                          {t('billsCount', { count: xReport.billCount })}
                        </p>
                      </div>
                      <div className="rounded-lg border border-border p-3 bg-muted/40">
                        <p className="text-xs text-muted-foreground">
                          {t('expectedCashWithMovements')}
                        </p>
                        <p className="text-lg font-semibold text-foreground ltr-island">
                          <Ltr>
                            {fmt(
                              (xReport.expectedCashCents + (xReport.openingFloatCents ?? 0)) /
                                minorFactor,
                            )}
                          </Ltr>
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-1">
                          {t('refundsCount', { count: xReport.refundCount })}
                          {/* refunded is display MAJOR units like grossCollected above. */}
                          {' · '}
                          <Ltr>{fmt(xReport.refunded)}</Ltr>
                        </p>
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/40 p-3">
                      <p className="text-xs font-medium text-muted-foreground mb-2">
                        {t('ticketSectionCashMovements')}
                      </p>
                      <div className="grid grid-cols-3 gap-2 text-xs">
                        <div>
                          <p className="text-muted-foreground">{t('payIn')}</p>
                          <p className="font-medium text-foreground ltr-island">
                            <Ltr>{fmt(xReport.payInCents / minorFactor)}</Ltr>
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">{t('payOut')}</p>
                          <p className="font-medium text-foreground ltr-island">
                            <Ltr>{fmt(xReport.payOutCents / minorFactor)}</Ltr>
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">{t('safeDrop')}</p>
                          <p className="font-medium text-foreground ltr-island">
                            <Ltr>{fmt(xReport.safeDropCents / minorFactor)}</Ltr>
                          </p>
                        </div>
                      </div>
                    </div>
                    <div>
                      <p className="text-xs font-medium text-muted-foreground mb-2">
                        {t('ticketSectionPayments')}
                      </p>
                      {xReport.paymentMethods.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t('ticketNoPayments')}</p>
                      ) : (
                        <ul className="divide-y divide-border rounded-lg border border-border">
                          {xReport.paymentMethods.map((pm) => (
                            <li
                              key={pm.method}
                              className="flex items-center justify-between px-3 py-2 text-sm"
                            >
                              <span className="text-foreground">{pm.method}</span>
                              <span className="text-muted-foreground">
                                {/* paymentMethods[].total is display MAJOR units — do NOT divide. */}
                                <Ltr>{fmt(pm.total)}</Ltr>
                                <span className="ms-2 text-[11px]">x{pm.count}</span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <CashReportExtrasSection
                      extras={xReport.extras}
                      openExposure={xReport.openExposure}
                      fmtCents={(cents) => fmt(cents / minorFactor)}
                    />
                  </>
                )}
              </div>
            )}

            {/* ── Step 2: Contar ── float + counted, expected/variance as
          hero numbers. Submit happens here. The date input is shown
          read-only so the operator always sees which day they are
          closing; changing it goes back to step 1. */}
            {closeStep === 2 && xReport && (
              <div className="space-y-3">
                {blockingOpenShift && (
                  <div
                    role="alert"
                    data-testid="day-close-open-shift-blocker"
                    className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-200"
                  >
                    <AlertTriangle
                      size={16}
                      className="shrink-0 mt-0.5 text-amber-700 dark:text-amber-400"
                    />
                    <div className="space-y-1">
                      <p className="font-medium">{tPos('dayCloseBlockedByOpenShiftTitle')}</p>
                      <p className="text-xs text-amber-800 dark:text-amber-200/80">
                        {tPos('dayCloseBlockedByOpenShiftHint', {
                          id: blockingOpenShift.id,
                          name: blockingOpenShift.opened_by_name,
                        })}
                      </p>
                    </div>
                  </div>
                )}
                <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2">
                  <span className="text-xs text-muted-foreground">{t('businessDateLabel')}</span>
                  <span className="text-sm font-medium text-foreground ltr-island">
                    <Ltr>{xReport.businessDate}</Ltr>
                  </span>
                </div>
                <div>
                  <label
                    htmlFor="opening-float"
                    className="block text-sm text-muted-foreground mb-1"
                  >
                    {t('openingFloat')}
                  </label>
                  <input
                    id="opening-float"
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step={unitAdapter.step}
                    value={openingFloatInput}
                    onChange={(e) => setOpeningFloatInput(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background text-foreground outline-none focus:ring-2 focus:ring-brand/30"
                  />
                  {xReport.priorBusinessDate === null && (
                    <p className="text-xs text-amber-700 dark:text-amber-300 mt-1">
                      {t('noPriorCloseHint')}
                    </p>
                  )}
                </div>
                <div>
                  <label
                    htmlFor="counted-cash"
                    className="block text-sm text-muted-foreground mb-1"
                  >
                    {t('countedCash')}
                  </label>
                  <input
                    id="counted-cash"
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step={unitAdapter.step}
                    value={countedInput}
                    onChange={(e) => setCountedInput(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background text-foreground outline-none focus:ring-2 focus:ring-brand/30"
                  />
                </div>
                {/* Two hero numbers dominate step 2: expected (left) and
              variance (right). Same color logic as the existing
              variance box. */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-lg border border-border p-3 bg-muted/40">
                    <p className="text-xs text-muted-foreground">{t('expectedCash')}</p>
                    <p className="text-xl font-bold text-foreground ltr-island">
                      <Ltr>{amountsValid ? fmt(expectedCashTotalCents / minorFactor) : '—'}</Ltr>
                    </p>
                  </div>
                  <div
                    className={`rounded-lg border p-3 ${varianceCents === 0 ? 'border-border bg-muted/40' : varianceCents < 0 ? 'border-red-300 dark:border-red-800/40 bg-red-50 dark:bg-red-950/40' : 'border-amber-300 dark:border-amber-800/40 bg-amber-50 dark:bg-amber-950/40'}`}
                  >
                    <p className="text-xs text-muted-foreground">{t('variance')}</p>
                    <p
                      className={`text-xl font-bold ltr-island ${varianceCents === 0 ? 'text-foreground' : varianceCents < 0 ? 'text-red-700 dark:text-red-300' : 'text-amber-700 dark:text-amber-300'}`}
                    >
                      {/* Invalid/empty input renders no figure: the ?? 0 fallback
                    below would show a plausible-but-wrong variance while
                    Close stays disabled. */}
                      <Ltr>{amountsValid ? fmt(varianceCents / minorFactor) : '—'}</Ltr>
                    </p>
                  </div>
                </div>
                {amountsValid && previewFlag(varianceCents) && (
                  <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
                    {tVariance('flagWarning')}
                  </p>
                )}
                <div>
                  <label
                    htmlFor="day-close-note"
                    className="block text-xs text-muted-foreground mb-1"
                  >
                    {tVariance('closeNote')} ({tCommon('optional')})
                  </label>
                  <textarea
                    id="day-close-note"
                    rows={2}
                    maxLength={500}
                    value={closeNote}
                    onChange={(e) => setCloseNote(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background text-foreground outline-none focus:ring-2 focus:ring-brand/30"
                  />
                </div>
                {submitError && (
                  <div className="flex items-start gap-2 rounded-lg border border-red-300 dark:border-red-800/40 bg-red-50 dark:bg-red-950/40 p-3 text-sm text-red-700 dark:text-red-300">
                    <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                    <span>{submitError}</span>
                  </div>
                )}
              </div>
            )}

            {/* ── Step 3: Cerrar ── closed Z summary + designed ticket.
          Same component, but no longer shoved inside the same scroll
          view as the form. */}
            {closeStep === 3 && closedZ && (
              <div className="space-y-3">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={closeAnotherDay}
                    className="text-xs font-medium text-brand hover:underline focus:outline-none focus:ring-2 focus:ring-brand/30 rounded px-1 py-0.5"
                    disabled={submittingClose || printingZ}
                  >
                    {t('closeAnotherDay')}
                  </button>
                </div>
                <ReportStamp kind="z" zNumber={closedZ.z_number} />
                {closedZ.period_start && closedZ.period_end && (
                  <p className="text-xs text-muted-foreground">
                    {t('periodWindow', { start: closedZ.period_start, end: closedZ.period_end })}
                  </p>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-lg border border-border p-3">
                    <p className="text-xs text-muted-foreground">{t('openingFloat')}</p>
                    <p className="text-base font-semibold text-foreground">
                      <Ltr>{fmt(closedZ.opening_float_cents / minorFactor)}</Ltr>
                    </p>
                  </div>
                  <div className="rounded-lg border border-border p-3">
                    <p className="text-xs text-muted-foreground">{t('expectedCash')}</p>
                    <p className="text-base font-semibold text-foreground">
                      <Ltr>{fmt(closedZ.expected_cash_cents / minorFactor)}</Ltr>
                    </p>
                  </div>
                  <div className="rounded-lg border border-border p-3">
                    <p className="text-xs text-muted-foreground">{t('countedCash')}</p>
                    <p className="text-base font-semibold text-foreground">
                      <Ltr>{fmt(closedZ.counted_cash_cents / minorFactor)}</Ltr>
                    </p>
                  </div>
                  <div
                    className={`rounded-lg border p-3 ${closedZ.variance_cents === 0 ? 'border-border' : closedZ.variance_cents < 0 ? 'border-red-300 dark:border-red-800/40 bg-red-50 dark:bg-red-950/40' : 'border-amber-300 dark:border-amber-800/40 bg-amber-50 dark:bg-amber-950/40'}`}
                  >
                    <p className="text-xs text-muted-foreground">{t('variance')}</p>
                    <p
                      className={`text-base font-semibold ltr-island ${closedZ.variance_cents === 0 ? 'text-foreground' : closedZ.variance_cents < 0 ? 'text-red-700 dark:text-red-300' : 'text-amber-700 dark:text-amber-300'}`}
                    >
                      <Ltr>{fmt(closedZ.variance_cents / minorFactor)}</Ltr>
                    </p>
                  </div>
                </div>
                <div className="rounded-lg border border-border p-3 bg-muted/40">
                  <p className="text-sm font-medium text-foreground">
                    {t('billsCount', { count: closedZ.bill_count })}
                  </p>
                </div>
                {closedZ.notes && (
                  <div className="rounded-lg border border-border p-3 bg-muted/40">
                    <p className="text-xs text-muted-foreground">{t('closureNotes')}</p>
                    <p className="text-sm text-foreground whitespace-pre-wrap">{closedZ.notes}</p>
                  </div>
                )}
                <CashReportExtrasSection
                  extras={closedZ.extras}
                  fmtCents={(cents) => fmt(cents / minorFactor)}
                />
                <CashCloseTicketPreview
                  z={{
                    ...closedZ,
                    tax_components:
                      closedZ.tax_components as CashCloseTicketPreviewProps['z']['tax_components'],
                  }}
                  minorFactor={minorFactor}
                  formatter={fmt}
                  labels={{
                    payments: t('ticketSectionPayments'),
                    refunds: t('ticketSectionRefunds'),
                    tax: t('ticketSectionTax'),
                    staff: t('ticketSectionStaff'),
                    operator: t('ticketSectionOperator'),
                    notes: t('ticketSectionNotes'),
                    openingFloat: t('openingFloat'),
                    cashMovements: t('ticketSectionCashMovements'),
                    payIn: t('payIn'),
                    payOut: t('payOut'),
                    safeDrop: t('safeDrop'),
                    expectedCash: t('expectedCash'),
                    countedCash: t('countedCash'),
                    variance: t('variance'),
                    methodCount: (n: number) => t('ticketMethodCount', { count: n }),
                    refundCount: (n: number) => t('ticketRefundCount', { count: n }),
                    noRefunds: t('ticketNoRefunds'),
                    noTax: t('ticketNoTax'),
                    noStaff: t('ticketNoStaff'),
                    billCount: (n: number) => t('billsCount', { count: n }),
                    closedAt: (d: string) => t('ticketClosedAt', { date: d }),
                    footer: t('ticketFooter'),
                  }}
                />
                <p className="text-[11px] text-muted-foreground -mt-1 text-center">
                  {t('reprintAddsMarker')}
                </p>
              </div>
            )}
          </div>

          {dailySalesExport && dailySalesDate && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <p className="text-muted-foreground">{t('cashCloseDailySalesHint')}</p>
              <Button
                type="button"
                variant="outline"
                disabled={dailySalesExport.busy}
                onClick={() => dailySalesExport.exportPdf(dailySalesDate)}
              >
                <FileText size={14} />
                {t('dailySalesWhatsAppTitle')} ({t('exportPdf')})
              </Button>
            </div>
          )}
          <DialogFooter>
            {closeStep === 3 ? (
              <>
                <div className="flex items-center gap-2">
                  {exportMenu('z')}
                  {canSendWhatsApp && (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label={t('sendViaWhatsApp')}
                      title={t('sendViaWhatsApp')}
                      disabled={!closedZ}
                      onClick={() => openWhatsAppReport('z')}
                    >
                      <MessageCircle size={16} className="text-emerald-500" />
                    </Button>
                  )}
                </div>
                <Button variant="outline" onClick={() => setCloseOpen(false)}>
                  {tCommon('close')}
                </Button>
                {hasPrintedFresh || hydratedZ ? (
                  <Button
                    onClick={() => {
                      if (closedZ) printZ(closedZ, true);
                    }}
                    disabled={printingZ || !closedZ}
                  >
                    {printingZ ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Printer size={14} />
                    )}
                    {t('reprintZ')}
                  </Button>
                ) : (
                  <Button
                    onClick={async () => {
                      if (!closedZ) return;
                      const ok = await printZ(closedZ, false);
                      if (ok) setHasPrintedFresh(true);
                    }}
                    disabled={printingZ || !closedZ}
                  >
                    {printingZ ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Printer size={14} />
                    )}
                    {t('printZReport')}
                  </Button>
                )}
              </>
            ) : (
              <>
                <Button
                  variant="outline"
                  onClick={() => setCloseOpen(false)}
                  disabled={submittingClose}
                >
                  <X size={14} />
                  {tCommon('cancel')}
                </Button>
                <div className="flex items-center gap-2 ms-auto">
                  {closeStep > 1 && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setAlreadyClosedOverride(false);
                        setCloseStep((s) => (s > 1 ? ((s - 1) as 1 | 2) : s));
                      }}
                      disabled={submittingClose}
                    >
                      <ArrowLeft size={14} className="rtl-flip" />
                      {tCommon('back')}
                    </Button>
                  )}
                  {closeStep === 1 && (
                    <Button
                      onClick={() => {
                        if (
                          !xReport ||
                          xReport.alreadyClosed ||
                          alreadyClosedOverride ||
                          blockingOpenShift
                        )
                          return;
                        setCloseStep(2);
                      }}
                      disabled={
                        xLoading ||
                        xError !== null ||
                        !xReport ||
                        xReport.alreadyClosed ||
                        alreadyClosedOverride ||
                        Boolean(blockingOpenShift)
                      }
                    >
                      {tCommon('continue')}
                      <ArrowRight size={14} className="rtl-flip" />
                    </Button>
                  )}
                  {closeStep === 2 && (
                    <Button
                      onClick={submitClose}
                      disabled={
                        submittingClose ||
                        Boolean(blockingOpenShift) ||
                        !xReport ||
                        !amountsValid ||
                        xReport.alreadyClosed ||
                        alreadyClosedOverride
                      }
                    >
                      {submittingClose ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Lock size={14} />
                      )}
                      {t('closeShift')}
                    </Button>
                  )}
                </div>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <SendWhatsAppReportModal
        open={whatsAppOpen}
        country={whatsappCountry}
        canViewSettings={canViewSettings}
        onOpenChange={setWhatsAppOpen}
        onSend={sendWhatsAppReport}
      />
    </>
  );
}
