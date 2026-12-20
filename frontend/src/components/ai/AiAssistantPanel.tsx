'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ImagePlus, MessagesSquare, Trash2, X } from 'lucide-react';
import type { AiGeneratedAssetView } from '@shared/ai-images';
import { useLocale, useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { formatCredits } from '@/lib/ai-credits';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { useAiPageContextStore, type AiContextKind } from '@/store/ai-page-context';
import { usePosSettingsStore } from '@/store/pos-settings';
import { startTour } from '@/lib/tour/engine';
import { tourForRoute, FULL_TOUR_ID } from '@/lib/tour/tours';
import {
  applyStarterChipToDraft,
  getKnownPromptPrefixes,
  getPermittedRecipes,
  getKindStarterChips,
  getRouteStarterChips,
  type AiStarterChip,
} from './recipes';
import { pushEscapeLayer } from '@/components/ui/overlay';
import { AiContextBar } from './AiContextBar';
import { RouteStarterChips } from './RouteStarterChips';
import { AiProposalSection } from './AiProposalSection';
import { AiComposer } from './AiComposer';
import { AiConversationList } from './AiConversationList';
import { AiImageStudio } from './AiImageStudio';
import { AiMessageBubble } from './AiMessageBubble';
import { apiErrorMessage, isImeComposing } from './panel-helpers';
import { useAiChat } from './useAiChat';
import { useAiLowCredits } from './useAiLowCredits';
import { useAiOffline } from './useAiOffline';
import { useAiProposals } from './useAiProposals';
import { useAiConfirmations } from './useAiConfirmations';
import { AiConfirmationCards } from './AiConfirmationCards';

export default function AiAssistantPanel() {
  const t = useTranslations('ai');
  const locale = useLocale();
  const router = useRouter();
  const tTour = useTranslations('tour');
  const pathname = usePathname();
  const tCommon = useTranslations('common');

  const tenant = useAuthStore((state) => state.currentTenant);
  const billLanguagePolicy = usePosSettingsStore((state) => state.billLanguagePolicy);
  const allowed = tenantCan(tenant, 'ai.use');
  const canMakeImages = tenantCan(tenant, 'catalog.manage');

  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [showList, setShowList] = useState(false);
  const [showImages, setShowImages] = useState(false);
  const [imageSeed, setImageSeed] = useState<AiGeneratedAssetView | null>(null);
  const [clearing, setClearing] = useState(false);
  const [composerKey, setComposerKey] = useState(0);
  const [kindChoice, setKindChoice] = useState<AiContextKind | null>(null);
  const [includeContext, setIncludeContext] = useState(true);
  const pageContext = useAiPageContextStore((state) => state.descriptor);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const dismissSlashRef = useRef<(() => boolean) | null>(null);

  const proposalState = useAiProposals();
  const { refresh: refreshProposals } = proposalState;
  const confirmationState = useAiConfirmations();
  const { upsert: upsertConfirmations, refresh: refreshConfirmations } = confirmationState;

  const refreshListRef = useRef<() => Promise<unknown>>(async () => []);
  const onTurnDone = useCallback(
    ({
      hasProposals,
      confirmations,
    }: {
      hasProposals: boolean;
      confirmations: Parameters<typeof upsertConfirmations>[0];
    }) => {
      if (hasProposals) void refreshProposals();
      upsertConfirmations(confirmations);
      void refreshListRef.current();
    },
    [refreshProposals, upsertConfirmations],
  );
  const offline = useAiOffline(open && allowed);
  const lowCredits = useAiLowCredits(open && allowed);
  const chat = useAiChat({
    failedText: t('failed'),
    saveFailedText: tCommon('saveFailed'),
    onTurnDone,
    onConfirmation: (view) => upsertConfirmations([view]),
  });
  const { refreshConversations } = chat;
  useEffect(() => {
    refreshListRef.current = refreshConversations;
  }, [refreshConversations]);
  const { invalidate, hydrate, markUnhydrated } = chat;

  const promptContext = useMemo(
    () => ({ tenant, uiLocale: locale, billLanguagePolicy }),
    [tenant, locale, billLanguagePolicy],
  );
  const permittedRecipes = useMemo(() => getPermittedRecipes(tenant), [tenant]);
  const storedKind = chat.conversations.find((c) => c.id === chat.conversationId)?.contextKind;
  const kind: AiContextKind = kindChoice ?? storedKind ?? pageContext?.kind ?? 'general';
  // The screen's own suggestions are more specific; a topic's apply only when it differs from it.
  const useTopicChips =
    kind === 'inventory' || (pageContext ? kind !== pageContext.kind : kindChoice !== null);
  const starterChips = useMemo(
    () =>
      useTopicChips
        ? getKindStarterChips(kind, tenant, locale, billLanguagePolicy)
        : getRouteStarterChips(pathname, tenant, locale, billLanguagePolicy),
    [useTopicChips, kind, pathname, tenant, locale, billLanguagePolicy],
  );
  const knownPromptPrefixes = useMemo(() => getKnownPromptPrefixes(promptContext), [promptContext]);

  const openerRef = useRef<HTMLElement | null>(null);
  const openPanel = useCallback(() => {
    const active = document.activeElement;
    openerRef.current =
      active && active !== document.body && 'focus' in active ? (active as HTMLElement) : null;
    setOpen(true);
  }, []);
  // One close path: every route out resets list, Image Studio and topic state.
  const closePanel = useCallback((restoreFocus = true) => {
    setOpen(false);
    setShowList(false);
    setShowImages(false);
    setImageSeed(null);
    setKindChoice(null);
    const opener = openerRef.current;
    openerRef.current = null;
    if (restoreFocus && opener?.isConnected) opener.focus();
  }, []);

  // Open from the global event and shortcut.
  useEffect(() => {
    if (!allowed) return;
    window.addEventListener('flo:open-ai-assistant', openPanel);
    const shortcut = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        if (open) closePanel();
        else openPanel();
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => {
      window.removeEventListener('flo:open-ai-assistant', openPanel);
      window.removeEventListener('keydown', shortcut);
    };
  }, [allowed, open, openPanel, closePanel]);

  // Focus the composer when the panel opens; Escape joins the shared layer stack, so a dialog
  // opened above the panel closes first.
  const escapeRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    escapeRef.current = () => {
      if (dismissSlashRef.current?.()) return;
      closePanel();
    };
  }, [closePanel]);
  useEffect(() => {
    if (!open || !allowed) return;
    textareaRef.current?.focus();
    return pushEscapeLayer(escapeRef);
  }, [open, allowed]);

  // Closing, losing permission or unmounting aborts the turn in flight.
  useEffect(() => {
    if (!open || !allowed) {
      invalidate();
    }
    if (!allowed) markUnhydrated();
  }, [open, allowed, invalidate, markUnhydrated]);
  useEffect(() => invalidate, [invalidate]);

  useEffect(() => {
    if (!open || !allowed) return;
    void refreshProposals();
    void hydrate();
  }, [open, allowed, refreshProposals, hydrate]);

  // Cards of the open conversation come back from the server, so pending ones survive a reload.
  useEffect(() => {
    if (open && allowed) void refreshConfirmations(chat.conversationId);
  }, [open, allowed, chat.conversationId, refreshConfirmations]);

  // Keep the newest text in view while the reader has not scrolled up.
  useEffect(() => {
    const node = scrollRef.current;
    if (node && stickRef.current) node.scrollTop = node.scrollHeight;
  }, [chat.messages, showList, open]);

  if (!allowed) return null;

  const handleClearHistory = async () => {
    if (clearing) return;
    setClearing(true);
    chat.reset();
    setKindChoice(null);
    try {
      await api.delete('/ai/history');
      setMessage('');
      setComposerKey((key) => key + 1);
      await Promise.all([refreshProposals(), chat.refreshConversations()]);
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('failedToDelete'));
    } finally {
      setClearing(false);
    }
  };

  const chooseKind = (next: AiContextKind) => {
    setKindChoice(next);
    if (chat.conversationId) {
      void api.patch(`/ai/history/${encodeURIComponent(chat.conversationId)}`, {
        contextKind: next,
      });
    }
  };

  const streamContext = () => ({
    contextKind: kind,
    ...(pageContext && includeContext ? { pageContext } : {}),
  });

  const startNew = () => {
    setKindChoice(null);
    chat.reset();
    setShowList(false);
    textareaRef.current?.focus();
  };

  const handleSelectStarterChip = (chip: AiStarterChip) => {
    setMessage(applyStarterChipToDraft(chip.prompt, message, knownPromptPrefixes));
    textareaRef.current?.focus();
  };

  const toggleList = () => {
    const next = !showList;
    setShowList(next);
    if (next) setShowImages(false);
    if (next) void chat.refreshConversations();
  };

  const lastIndex = chat.messages.length - 1;
  const empty = chat.messages.length === 0;

  return (
    <>
      {open && (
        <aside
          role="dialog"
          aria-modal="false"
          aria-label={t('assistantTitle')}
          className="fixed end-0 top-[var(--flo-sidebar-block-start,0px)] bottom-0 z-50 flex w-full max-w-md flex-col border-s border-border bg-card shadow-2xl"
        >
          <header className="flex items-center justify-between gap-1 border-b border-border p-4">
            <h2 className="font-semibold">{t('assistantTitle')}</h2>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant={showList ? 'secondary' : 'ghost'}
                size="icon"
                aria-pressed={showList}
                aria-label={t('conversations')}
                title={t('conversations')}
                onClick={toggleList}
              >
                <MessagesSquare size={16} />
              </Button>
              {canMakeImages && (
                <Button
                  type="button"
                  variant={showImages ? 'secondary' : 'ghost'}
                  size="icon"
                  aria-pressed={showImages}
                  aria-label={t('imagesTitle')}
                  title={t('imagesTitle')}
                  data-testid="ai-images-toggle"
                  onClick={() => {
                    setShowImages(!showImages);
                    setImageSeed(null);
                    setShowList(false);
                  }}
                >
                  <ImagePlus size={16} />
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                onClick={() => startTour(tourForRoute(pathname)?.id ?? FULL_TOUR_ID)}
                aria-label={tTour('showMeHow')}
              >
                {tTour('showMeHow')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="touch-target"
                onClick={() => closePanel()}
                aria-label={t('close')}
                title={t('close')}
              >
                <X />
              </Button>
            </div>
          </header>

          {offline && (
            <p
              role="status"
              data-testid="ai-offline-notice"
              className="border-b border-border bg-muted px-4 py-2 text-xs text-muted-foreground"
            >
              {t('errOffline')}
            </p>
          )}

          {lowCredits && (
            <div
              role="status"
              data-testid="ai-low-credits"
              className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted px-4 py-2 text-xs text-foreground"
            >
              <span className="tabular-nums">
                {t('creditsLow', { amount: formatCredits(lowCredits.balanceMicro, locale) })}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11"
                onClick={() => {
                  closePanel(false);
                  router.push('/settings?tab=ai#settings-section-ai-credits');
                }}
              >
                {t('creditsTopUp')}
              </Button>
            </div>
          )}

          <div
            ref={scrollRef}
            onScroll={(event) => {
              const el = event.currentTarget;
              stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
            className="flex-1 space-y-3 overflow-auto p-4"
            aria-live={chat.busy ? 'off' : 'polite'}
            aria-busy={chat.busy}
          >
            {showList ? (
              <AiConversationList
                conversations={chat.conversations}
                activeId={chat.conversationId}
                disabled={clearing}
                onNew={startNew}
                onOpen={(id) =>
                  void chat.openConversation(id).then((ok) => {
                    if (!ok) return;
                    setKindChoice(null);
                    setShowList(false);
                  })
                }
                onRename={chat.renameConversation}
                onDelete={async (id) => {
                  const ok = await chat.deleteConversation(id);
                  if (ok) void refreshProposals();
                  return ok;
                }}
              />
            ) : (
              <>
                {showImages && canMakeImages && (
                  <AiImageStudio
                    active={open && showImages}
                    seed={imageSeed}
                    onProposed={() => void refreshProposals()}
                  />
                )}
                {empty &&
                  proposalState.proposals.length === 0 &&
                  proposalState.batches.length === 0 &&
                  confirmationState.items.length === 0 &&
                  !showImages && (
                    <div className="space-y-3">
                      <p className="text-sm text-muted-foreground">{t('assistantHint')}</p>
                      <RouteStarterChips
                        chips={starterChips}
                        disabled={chat.busy || clearing}
                        onSelect={handleSelectStarterChip}
                      />
                    </div>
                  )}

                {chat.messages.map((item, index) => (
                  <AiMessageBubble
                    key={item.clientId ?? item.id ?? index}
                    message={item}
                    canRetry={index === lastIndex}
                    busy={chat.busy}
                    onRetry={(id) => void chat.retry(id, streamContext())}
                    onTryAgain={chat.tryAgain}
                    onNewConversation={startNew}
                  />
                ))}

                <AiProposalSection
                  proposals={proposalState.proposals}
                  batches={proposalState.batches}
                  selectedByProposal={proposalState.selectedByProposal}
                  proposalBusy={proposalState.proposalBusy}
                  onToggleChange={proposalState.toggleChange}
                  onApplyProposal={proposalState.apply}
                  onDiscardProposal={proposalState.discard}
                  onUndoBatch={proposalState.undo}
                />

                <AiConfirmationCards
                  items={confirmationState.items}
                  busyId={confirmationState.busyId}
                  replying={chat.busy}
                  onConfirm={(id) => void confirmationState.confirm(id)}
                  onCancel={(id) => void confirmationState.cancel(id)}
                  onRegenerate={(asset) => {
                    setImageSeed({ ...asset });
                    setShowImages(true);
                  }}
                  onProposed={() => void refreshProposals()}
                />
              </>
            )}
          </div>

          <div className="space-y-2 border-t border-border p-4">
            <AiContextBar
              kind={kind}
              onKindChange={chooseKind}
              hasPageContext={Boolean(pageContext)}
              includeContext={includeContext}
              onIncludeChange={setIncludeContext}
              disabled={chat.busy || clearing}
            />
            <AiComposer
              key={composerKey}
              message={message}
              onMessageChange={setMessage}
              textareaRef={textareaRef}
              busy={chat.busy}
              disabled={clearing}
              permittedRecipes={permittedRecipes}
              promptContext={promptContext}
              onSend={(content, files) => {
                setShowList(false);
                stickRef.current = true;
                setKindChoice(kind);
                return chat.send(content, files, streamContext());
              }}
              onStop={chat.stop}
              dismissSlashRef={dismissSlashRef}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={clearing}
              onClick={() => void handleClearHistory()}
            >
              <Trash2 size={14} className="me-2" />
              {t('clearHistory')}
            </Button>
          </div>
        </aside>
      )}
    </>
  );
}
