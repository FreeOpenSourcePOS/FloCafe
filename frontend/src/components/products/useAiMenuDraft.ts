'use client';

import { useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';

/**
 * Opens a menu draft prepared by the assistant (`?aiMenuDraft=<id>`) in the import dialog. The
 * draft is a CSV; the normal review and confirm steps are the only way it is imported.
 */
export function useAiMenuDraft(open: (file: File) => void) {
  const t = useTranslations('products');
  const router = useRouter();
  const id = useSearchParams()?.get('aiMenuDraft');
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    api
      .get<{ csv: string; filename: string }>(
        `/ai/confirmations/${encodeURIComponent(id)}/menu-draft`,
      )
      .then(({ data }) => {
        if (cancelled) return;
        open(new File([data.csv], data.filename, { type: 'text/csv' }));
        toast.success(t('aiMenuDraftLoaded'));
      })
      .catch(() => {
        if (!cancelled) toast.error(t('aiMenuDraftGone'));
      })
      .finally(() => {
        if (!cancelled) router.replace('/products');
      });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
}
