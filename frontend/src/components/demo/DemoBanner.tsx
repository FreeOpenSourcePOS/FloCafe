'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Printer, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import {
  DEMO_OWNER_EMAIL,
  DEMO_PASSWORD,
  DEMO_PIN,
  DEMO_TITLE_PREFIX,
  type VirtualPrint,
} from '@shared/demo';
import api from '@/lib/api';
import { isDemoMode, loadDemoMode } from '@/lib/demo';
import { downloadBlob } from '@/lib/download';
import { ONBOARDING_EVENT_DEMO_OPEN_PRINTS, dispatchDemoOnboardingSignal } from '@/lib/onboarding';

const REFRESH_MS = 30_000;
const PRINT_REFRESH_MS = 3_000;
// Signed-out screens and the LAN apps cannot read the virtual printer.
const NO_PRINTER_PATHS = [
  '/auth',
  '/setup',
  '/customer-display',
  '/kds-standalone',
  '/server-standalone',
];

function VirtualPrints() {
  const tDemo = useTranslations('demo');
  const [prints, setPrints] = useState<VirtualPrint[] | null>(null);

  useEffect(() => {
    let active = true;
    const load = () =>
      api
        .get('/demo/virtual-prints')
        .then(({ data }) => active && setPrints(data.prints))
        .catch(() => active && setPrints([]));
    void load();
    const timer = window.setInterval(() => void load(), PRINT_REFRESH_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (Array.isArray(prints) && prints.length > 0) {
      dispatchDemoOnboardingSignal('demo_view_receipt');
    }
  }, [prints]);

  const download = async (id: string) => {
    const { data } = await api.get(`/demo/virtual-prints/${id}/pdf`, { responseType: 'blob' });
    downloadBlob(data, `print-${id}.pdf`);
  };

  if (prints?.length === 0) {
    return <p className="text-sm text-muted-foreground">{tDemo('noPrints')}</p>;
  }
  return (
    <ul className="space-y-2">
      {prints?.map((print) => (
        <li key={print.id} className="rounded-lg border border-border p-2">
          <p className="text-xs text-muted-foreground" dir="ltr">
            {print.target}
          </p>
          {print.drawer_pulse && <p className="text-xs">{tDemo('drawerOpened')}</p>}
          {print.has_graphics && <p className="text-xs">{tDemo('graphics')}</p>}
          <pre dir="auto" className="max-h-48 overflow-auto whitespace-pre-wrap text-xs">
            {print.text}
          </pre>
          {print.pdf && (
            <button
              type="button"
              className="text-xs font-medium text-primary underline"
              onClick={() => void download(print.id)}
            >
              {tDemo('download')}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Persistent on every surface while the server behind it is in Demo mode. */
export function DemoBanner() {
  const tDemo = useTranslations('demo');
  const tCommon = useTranslations('common');
  const pathname = usePathname() ?? '';
  const [demo, setDemo] = useState(false);
  const [panel, setPanel] = useState<'closed' | 'details' | 'prints'>('closed');

  useEffect(() => {
    let active = true;
    const check = () =>
      void loadDemoMode()
        .then(() => {
          if (active) setDemo(isDemoMode());
        })
        .catch(() => {});
    check();
    const timer = window.setInterval(check, REFRESH_MS);
    window.addEventListener('focus', check);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, []);

  useEffect(() => {
    if (!demo) return;
    document.documentElement.dataset.demo = 'true';
    const markTitle = () => {
      if (!document.title.startsWith(DEMO_TITLE_PREFIX)) {
        document.title = `${DEMO_TITLE_PREFIX}${document.title}`;
      }
    };
    markTitle();
    // Pages replace the title after navigating, so it is marked again on every change.
    const observer = new MutationObserver(markTitle);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      delete document.documentElement.dataset.demo;
    };
  }, [demo]);

  const signInPage = pathname.startsWith('/auth');
  const hasPrinter = !NO_PRINTER_PATHS.some((path) => pathname.startsWith(path));
  const [prevHasPrinter, setPrevHasPrinter] = useState(hasPrinter);
  if (prevHasPrinter !== hasPrinter) {
    setPrevHasPrinter(hasPrinter);
    if (!hasPrinter && panel === 'prints') {
      setPanel('closed');
    }
  }
  const visiblePanel = panel === 'prints' && !hasPrinter ? 'closed' : panel;

  useEffect(() => {
    if (!demo || !hasPrinter) return;
    const handleOpenPrints = () => {
      setPanel('prints');
    };
    window.addEventListener(ONBOARDING_EVENT_DEMO_OPEN_PRINTS, handleOpenPrints);
    return () => window.removeEventListener(ONBOARDING_EVENT_DEMO_OPEN_PRINTS, handleOpenPrints);
  }, [demo, hasPrinter]);

  if (!demo) return null;
  const signIn = (
    <p>{tDemo('signIn', { email: DEMO_OWNER_EMAIL, password: DEMO_PASSWORD, pin: DEMO_PIN })}</p>
  );

  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 top-0 z-[2000] flex flex-col items-center gap-1 px-2"
    >
      <div className="pointer-events-auto flex max-w-full items-center gap-2 rounded-b-lg bg-fuchsia-700 px-3 py-0.5 text-xs font-semibold text-white shadow">
        <button
          type="button"
          aria-expanded={visiblePanel === 'details'}
          title={tDemo('details')}
          className="truncate"
          onClick={() => setPanel(visiblePanel === 'details' ? 'closed' : 'details')}
        >
          {tDemo('banner')}
        </button>
        {hasPrinter && (
          <button
            type="button"
            aria-label={tDemo('printer')}
            title={tDemo('printer')}
            aria-expanded={visiblePanel === 'prints'}
            onClick={() => {
              const next = visiblePanel === 'prints' ? 'closed' : 'prints';
              setPanel(next);
            }}
          >
            <Printer size={14} />
          </button>
        )}
      </div>
      {signInPage && visiblePanel === 'closed' && (
        <div className="pointer-events-auto rounded-lg border border-border bg-card px-3 py-1 text-xs text-foreground shadow">
          {signIn}
        </div>
      )}
      {visiblePanel !== 'closed' && (
        <div className="pointer-events-auto max-h-[70vh] w-full max-w-sm overflow-auto rounded-xl border border-border bg-popover p-3 text-sm text-popover-foreground shadow-lg">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="font-semibold">
              {tDemo(visiblePanel === 'prints' ? 'printer' : 'details')}
            </h2>
            <button type="button" aria-label={tCommon('close')} onClick={() => setPanel('closed')}>
              <X size={16} />
            </button>
          </div>
          {visiblePanel === 'prints' ? <VirtualPrints /> : signIn}
        </div>
      )}
    </div>
  );
}
