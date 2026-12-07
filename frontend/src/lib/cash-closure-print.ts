import toast from 'react-hot-toast';
import api from '@/lib/api';
import { extractApiErrorMessage } from '@/lib/api-error';
import { printerService } from '@/lib/printer/PrinterService';

/**
 * Dispatches POST /cash-closures/:id/print (shared by day-close Z and shift-close Z):
 * server-side network/USB printers return `{ success }`; WebUSB returns raw bytes
 * to forward through `printerService.print()`.
 */
export async function printCashClosure(
  closureId: number,
  options: {
    isReprint?: boolean;
    successMessage: string;
    unknownErrorMessage: string;
  },
): Promise<boolean> {
  const { isReprint = false, successMessage, unknownErrorMessage } = options;
  try {
    const res = await api.post(`/cash-closures/${closureId}/print`, { isReprint });
    if (res.data?.webusb && Array.isArray(res.data.bytes)) {
      await printerService.print(Uint8Array.from(res.data.bytes));
      toast.success(successMessage);
      return true;
    }
    if (res.data?.success) {
      toast.success(successMessage);
      return true;
    }
    toast.error(unknownErrorMessage);
    return false;
  } catch (err: unknown) {
    toast.error(extractApiErrorMessage(err, 'Print failed', { includeDetail: true }));
    return false;
  }
}
