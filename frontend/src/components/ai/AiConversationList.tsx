'use client';

import { useState } from 'react';
import { Check, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { filterConversationsByTitle, type AiConversationSummary } from './panel-helpers';

type Props = {
  conversations: readonly AiConversationSummary[];
  activeId: string | null;
  disabled: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  onRename: (id: string, title: string) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
};

const TITLE_MAX = 120;

export function AiConversationList({
  conversations,
  activeId,
  disabled,
  onOpen,
  onNew,
  onRename,
  onDelete,
}: Props) {
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const visible = filterConversationsByTitle(conversations, query);

  const commitRename = async (id: string, original: string) => {
    const title = draft.trim().slice(0, TITLE_MAX);
    setEditingId(null);
    if (!title || title === original) return;
    await onRename(id, title);
  };

  return (
    <div className="space-y-2" data-testid="ai-conversations">
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onNew}>
        <Plus size={14} className="me-1" />
        {t('newConversation')}
      </Button>
      {conversations.length > 0 && (
        <div className="relative">
          <Search
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute start-2 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            value={query}
            data-testid="ai-conversation-search"
            aria-label={t('searchConversations')}
            placeholder={t('searchConversations')}
            className="w-full rounded-md border border-border bg-background py-1.5 ps-7 pe-2 text-sm"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      )}
      {conversations.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('noConversations')}</p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="ai-conversation-no-match">
          {t('noConversationMatches')}
        </p>
      ) : (
        <ul className="space-y-1" aria-label={t('conversations')}>
          {visible.map((conversation) => {
            const title = conversation.title || t('untitledConversation');
            const active = conversation.id === activeId;
            return (
              <li
                key={conversation.id}
                data-testid="ai-conversation-item"
                className={cn(
                  'flex items-center gap-1 rounded-lg border border-border p-1',
                  active && 'border-brand bg-accent/50',
                )}
              >
                {editingId === conversation.id ? (
                  <>
                    <input
                      autoFocus
                      value={draft}
                      maxLength={TITLE_MAX}
                      aria-label={t('renameConversation')}
                      className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm"
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void commitRename(conversation.id, conversation.title);
                        } else if (event.key === 'Escape') {
                          event.preventDefault();
                          event.stopPropagation();
                          setEditingId(null);
                        }
                      }}
                    />
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={tCommon('save')}
                      onClick={() => void commitRename(conversation.id, conversation.title)}
                    >
                      <Check size={14} />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={tCommon('cancel')}
                      onClick={() => setEditingId(null)}
                    >
                      <X size={14} />
                    </Button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      aria-current={active ? 'true' : undefined}
                      className="min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-start text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                      onClick={() => onOpen(conversation.id)}
                    >
                      {title}
                    </button>
                    {confirmId === conversation.id ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          onClick={() => {
                            setConfirmId(null);
                            void onDelete(conversation.id);
                          }}
                        >
                          {t('confirmDeleteConversation')}
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label={tCommon('cancel')}
                          onClick={() => setConfirmId(null)}
                        >
                          <X size={14} />
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label={`${t('renameConversation')}: ${title}`}
                          onClick={() => {
                            setConfirmId(null);
                            setDraft(conversation.title);
                            setEditingId(conversation.id);
                          }}
                        >
                          <Pencil size={14} />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label={`${t('deleteConversation')}: ${title}`}
                          onClick={() => setConfirmId(conversation.id)}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
