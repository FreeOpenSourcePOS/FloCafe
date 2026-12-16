'use client';

import { Download, Loader2, Printer } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Overlay } from '@/components/ui/overlay';

/** Confirms a receipt print or reprint, with a preview download. */
export default function PrintBillConfirm({
  reprint,
  printing,
  previewing,
  onClose,
  onDownload,
  onPrint,
}: {
  reprint: boolean;
  printing: boolean;
  previewing: boolean;
  onClose: () => void;
  onDownload: () => void;
  onPrint: () => void;
}) {
  const tOrders = useTranslations('orders');
  const tCommon = useTranslations('common');
  return (
    <Overlay
      onEscape={printing ? undefined : onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
    >
      <div className="bg-card rounded-xl shadow-xl p-6 w-full max-w-sm mx-4">
        <h2 className="text-lg font-bold text-foreground mb-2">
          {reprint ? tOrders('reprintReceiptTitle') : tOrders('printReceiptTitle')}
        </h2>
        <p className="text-sm text-muted-foreground mb-6">
          {reprint ? tOrders('reprintReceiptWarning') : tOrders('printReceiptConfirm')}
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose} className="touch-target">
            {tCommon('cancel')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={onDownload}
            disabled={previewing}
            title={tOrders('downloadPrintPreview')}
            aria-label={tOrders('downloadPrintPreview')}
            className="touch-target px-0"
          >
            {previewing ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
          </Button>
          <Button size="sm" onClick={onPrint} disabled={printing} className="touch-target">
            <Printer size={14} className="me-1.5" />
            {printing
              ? tOrders('printing')
              : reprint
                ? tOrders('confirmReprint')
                : tOrders('confirmPrint')}
          </Button>
        </div>
      </div>
    </Overlay>
  );
}
