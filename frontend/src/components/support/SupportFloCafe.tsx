'use client';

import { useEffect, useState } from 'react';
import { Heart } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuthStore } from '@/store/auth';
import { useCartStore } from '@/store/cart';
import { tenantCan } from '@/lib/permissions';
import { useProactiveSurface } from '@/lib/proactive-surface';
import { LANGUAGES } from '@/lib/i18n/languages';
import { fetchSupportLinksAllowed, loadIsStoreBuild } from '@/lib/server-health';
import { SUPPORT_LINKS, isSafeSupportUrl } from '../../../../shared/support-links';
import { isSupportSurfaceVisible } from '@/lib/support-visibility';
import { shouldShowSupportPrompt, type SupportPromptState } from '@/lib/support-frequency';

const OPEN_EVENT = 'flo:open-support-dialog';
const PROMPT_STATE_KEY = 'flo_support_prompt_state';
const APP_VERSION_KEY = 'flo_support_app_version';

function readPromptState(): SupportPromptState {
  try {
    const stored = JSON.parse(localStorage.getItem(PROMPT_STATE_KEY) || '{}');
    return {
      lastPromptAt: typeof stored.lastPromptAt === 'number' ? stored.lastPromptAt : null,
      promptedVersion: typeof stored.promptedVersion === 'string' ? stored.promptedVersion : null,
      dontRemind: stored.dontRemind === true,
    };
  } catch {
    return { lastPromptAt: null, promptedVersion: null, dontRemind: false };
  }
}

function writePromptState(state: SupportPromptState): void {
  try {
    localStorage.setItem(PROMPT_STATE_KEY, JSON.stringify(state));
  } catch {
    // A denied storage write only disables proactive prompting for this launch.
  }
}

export function openSupportDialog(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

function useSupportVisibility() {
  const currentTenant = useAuthStore((state) => state.currentTenant);
  const itemCount = useCartStore((state) => state.items.length);
  const pathname = usePathname();
  const [notStoreBuild, setNotStoreBuild] = useState(false);

  useEffect(() => {
    let active = true;
    const resolve = async () => {
      if (window.electronAPI?.getAppInfo) {
        const info = await window.electronAPI.getAppInfo().catch(() => null);
        if (active && info && !('error' in info)) setNotStoreBuild(!info.isStoreBuild);
        return;
      }
      const storeBuild = await loadIsStoreBuild().catch(() => null);
      if (active && storeBuild === false) setNotStoreBuild(true);
    };
    void resolve();
    return () => {
      active = false;
    };
  }, []);

  return isSupportSurfaceVisible({
    notStoreBuild,
    canManageSettings: Boolean(currentTenant && tenantCan(currentTenant, 'settings.manage')),
    cartItemCount: itemCount,
    pathname,
  });
}

export function SupportFloCafeButton({ compact = false }: { compact?: boolean }) {
  const visible = useSupportVisibility();
  const t = useTranslations('supportFloCafe');
  if (!visible) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-tour="support-flo-cafe"
      onClick={openSupportDialog}
      className="h-7 gap-1.5 rounded-full border-rose-300/60 px-2 text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-300 dark:hover:bg-rose-950/30"
      aria-label={t('donate')}
    >
      <Heart size={13} aria-hidden="true" />
      <span className={compact ? 'sr-only lg:not-sr-only' : 'hidden sm:inline'}>{t('donate')}</span>
    </Button>
  );
}

export function SupportFloCafeCard() {
  const visible = useSupportVisibility();
  const t = useTranslations('supportFloCafe');
  if (!visible) return null;
  return (
    <div className="rounded-lg border border-rose-200 bg-rose-50/60 p-3 text-sm dark:border-rose-900 dark:bg-rose-950/20">
      <p className="font-semibold text-foreground">{t('cardTitle')}</p>
      <p className="mt-1 text-muted-foreground">{t('cardDescription')}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-3"
        onClick={openSupportDialog}
      >
        <Heart size={14} /> {t('learnMore')}
      </Button>
    </div>
  );
}

export function SupportFloCafeHost() {
  const visible = useSupportVisibility();
  const t = useTranslations('supportFloCafe');
  const [open, setOpen] = useState(false);
  const [thankYouOpen, setThankYouOpen] = useState(false);
  const [version, setVersion] = useState('');
  const [linksAllowed, setLinksAllowed] = useState(false);
  const showThankYou = useProactiveSurface('support', visible && thankYouOpen);

  useEffect(() => {
    const listener = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, listener);
    return () => window.removeEventListener(OPEN_EVENT, listener);
  }, []);

  useEffect(() => {
    if (!open || window.electronAPI) return;
    let active = true;
    fetchSupportLinksAllowed()
      .then((allowed) => active && setLinksAllowed(allowed))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!visible || !window.electronAPI?.getAppInfo) return;
    void window.electronAPI
      .getAppInfo()
      .then((info) => {
        if ('error' in info || info.isStoreBuild) return;
        setVersion(info.version);
        const previous = localStorage.getItem(APP_VERSION_KEY);
        localStorage.setItem(APP_VERSION_KEY, info.version);
        if (!previous || previous === info.version) return;
        const state = readPromptState();
        if (shouldShowSupportPrompt(state, info.version, Date.now())) setThankYouOpen(true);
      })
      .catch(() => undefined);
  }, [visible]);

  const dismissPrompt = (dontRemind: boolean) => {
    const state = readPromptState();
    writePromptState({
      lastPromptAt: Date.now(),
      promptedVersion: version || state.promptedVersion,
      dontRemind: dontRemind || state.dontRemind,
    });
    setThankYouOpen(false);
  };

  const openLink = async (url: string) => {
    if (!window.electronAPI) {
      if (linksAllowed && isSafeSupportUrl(url)) window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    const result = await window.electronAPI?.openSupportLink?.(url);
    if (!result || 'error' in result || !result.success) toast.error(t('openFailed'));
  };

  if (!visible) return null;
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setLinksAllowed(false);
        }}
      >
        <DialogContent
          data-tour="support-flo-cafe-dialog"
          className="max-h-[90vh] overflow-y-auto sm:max-w-xl"
        >
          <DialogHeader>
            <DialogTitle>{t('title')}</DialogTitle>
            <DialogDescription>{t('promise')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 text-sm text-muted-foreground">
            <section>
              <h3 className="font-semibold text-foreground">{t('whyTitle')}</h3>
              <p>{t('whyBody')}</p>
            </section>
            <section>
              <h3 className="font-semibold text-foreground">{t('paysTitle')}</h3>
              <p>{t('paysBody', { count: Object.keys(LANGUAGES).length })}</p>
            </section>
            <section>
              <h3 className="font-semibold text-foreground">{t('howFarTitle')}</h3>
              <p>{t('howFarBody')}</p>
            </section>
            <p>{t('thanks')}</p>
          </div>
          <DialogFooter className="flex-wrap">
            {SUPPORT_LINKS.filter((link) => link.enabled).map((link) => (
              <Button
                key={link.id}
                type="button"
                disabled={!linksAllowed && !window.electronAPI}
                onClick={() => void openLink(link.url)}
              >
                <Heart size={14} /> {link.label}
              </Button>
            ))}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showThankYou} onOpenChange={(next) => !next && dismissPrompt(false)}>
        <DialogContent data-tour="support-flo-cafe-thank-you" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('updateThanksTitle')}</DialogTitle>
            <DialogDescription>{t('updateThanksBody')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => dismissPrompt(true)}>
              {t('dontRemind')}
            </Button>
            <Button variant="outline" onClick={() => dismissPrompt(false)}>
              {t('maybeLater')}
            </Button>
            <Button
              onClick={() => {
                dismissPrompt(false);
                setOpen(true);
              }}
            >
              {t('learnMore')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
