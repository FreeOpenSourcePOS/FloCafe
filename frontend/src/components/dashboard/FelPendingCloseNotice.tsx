'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { AlertTriangle } from 'lucide-react';
import api from '@/lib/api';

/** Informational only: pending electronic invoices never block an X/Z close. */
export function FelPendingCloseNotice() {
  const tFel = useTranslations('fel');
  const [count, setCount] = useState(0);

  useEffect(() => {
    let active = true;
    api
      .get('/fel/documents', { params: { status: 'pending' } })
      .then(({ data }) => {
        if (active) setCount(Array.isArray(data?.documents) ? data.documents.length : 0);
      })
      .catch(() => {
        if (active) setCount(0);
      });
    return () => {
      active = false;
    };
  }, []);

  if (count === 0) return null;
  return (
    <div
      data-testid="fel-pending-close-notice"
      className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
    >
      <AlertTriangle size={16} className="mt-0.5 shrink-0" />
      <span>{tFel('pendingCloseWarning', { count })}</span>
    </div>
  );
}
