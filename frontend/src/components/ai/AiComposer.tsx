'use client';

import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { Mic, Paperclip, Send, Square, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import {
  AI_ATTACHMENT_MAX_BYTES,
  AI_ATTACHMENT_MAX_FILES,
  AI_ATTACHMENT_MAX_TOTAL_BYTES,
} from '@shared/ai';
import { Button } from '@/components/ui/button';
import {
  AI_MESSAGE_MAX_CHARS,
  expandSlashCommandInput,
  formatRecipeUserPrompt,
  matchSlashRecipes,
  type AiRecipe,
  type AiRecipePromptContext as PromptContext,
} from './recipes';
import { SlashRecipePopover } from './SlashRecipePopover';
import { isImeComposing } from './panel-helpers';
import { useAiVoice } from './useAiVoice';

type Props = {
  message: string;
  onMessageChange: (value: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  busy: boolean;
  disabled: boolean;
  permittedRecipes: readonly AiRecipe[];
  promptContext: PromptContext;
  /** Resolves true when the turn completed; false restores the draft. */
  onSend: (content: string, files: File[]) => Promise<boolean>;
  onStop: () => void;
  /** Lets the panel dismiss the slash popover before an unfocused Escape closes it. */
  dismissSlashRef: RefObject<(() => boolean) | null>;
};

const plain = (event: { shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }) =>
  !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;

export function AiComposer({
  message,
  onMessageChange,
  textareaRef,
  busy,
  disabled,
  permittedRecipes,
  promptContext,
  onSend,
  onStop,
  dismissSlashRef,
}: Props) {
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const voice = useAiVoice();
  const [files, setFiles] = useState<File[]>([]);
  const [fileWarning, setFileWarning] = useState<string | null>(null);
  const [lengthWarning, setLengthWarning] = useState<string | null>(null);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [activeSlashIndex, setActiveSlashIndex] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messageRef = useRef(message);
  useEffect(() => {
    messageRef.current = message;
  }, [message]);

  const baseId = useId();
  const slashListboxId = `${baseId}-slash-listbox`;
  const slashOptionPrefix = `${baseId}-slash-option`;

  const matchedRecipes = useMemo(
    () =>
      matchSlashRecipes(
        permittedRecipes,
        message,
        (recipe) => `${t(recipe.titleKey)} ${t(recipe.descriptionKey)}`,
      ),
    [permittedRecipes, message, t],
  );
  const slashOpen = !slashDismissed && matchedRecipes.length > 0 && !busy && !disabled;
  const boundedSlashIndex =
    matchedRecipes.length > 0 ? Math.min(activeSlashIndex, matchedRecipes.length - 1) : 0;
  const activeSlashRecipe = slashOpen ? matchedRecipes[boundedSlashIndex] : undefined;

  useEffect(() => {
    dismissSlashRef.current = () => {
      if (!slashOpen) return false;
      setSlashDismissed(true);
      return true;
    };
    return () => {
      dismissSlashRef.current = null;
    };
  }, [dismissSlashRef, slashOpen]);

  const handleFileSelection = (selected: FileList | null) => {
    setFileWarning(null);
    const list = Array.from(selected || []);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (list.length === 0) return;
    let warning: string | null = null;
    const valid: File[] = [];
    let totalBytes = 0;
    for (const file of list) {
      if (valid.length >= AI_ATTACHMENT_MAX_FILES) {
        warning = `At most ${AI_ATTACHMENT_MAX_FILES} attachments are allowed`;
        break;
      }
      if (file.size > AI_ATTACHMENT_MAX_BYTES) {
        warning = `${file.name} exceeds the 10 MB limit`;
        continue;
      }
      if (totalBytes + file.size > AI_ATTACHMENT_MAX_TOTAL_BYTES) {
        warning = 'Total attachment size exceeds the 25 MB limit';
        continue;
      }
      totalBytes += file.size;
      valid.push(file);
    }
    setFiles(valid);
    if (warning) setFileWarning(warning);
  };

  const handleSelectRecipe = (recipe: AiRecipe) => {
    const prompt = formatRecipeUserPrompt(recipe, undefined, promptContext);
    onMessageChange(prompt);
    setLengthWarning(null);
    setSlashDismissed(false);
    setActiveSlashIndex(0);
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.focus();
      window.requestAnimationFrame?.(() =>
        textarea.setSelectionRange(prompt.length, prompt.length),
      );
    }
  };

  const send = async () => {
    const rawMessage = expandSlashCommandInput(message, permittedRecipes, promptContext);
    const spoken = voice.transcript.trim();
    const content = (
      spoken ? `${spoken}${rawMessage ? `\n${rawMessage}` : ''}` : rawMessage
    ).trim();
    if (!content || busy || disabled) return;
    if (content.length > AI_MESSAGE_MAX_CHARS) {
      setLengthWarning(t('messageTooLong', { count: content.length, max: AI_MESSAGE_MAX_CHARS }));
      return;
    }
    setLengthWarning(null);
    voice.setVoiceError(null);
    voice.invalidate();
    const draft = message;
    const draftTranscript = voice.transcript;
    onMessageChange('');
    voice.setTranscript('');
    const ok = await onSend(content, files);
    if (ok) {
      setFiles([]);
      setFileWarning(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    } else {
      if (messageRef.current === '') onMessageChange(draft);
      if (draftTranscript) voice.setTranscript(draftTranscript);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event)) return;
    if (slashOpen) {
      const count = matchedRecipes.length;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveSlashIndex((index) => (Math.min(index, count - 1) + 1) % count);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveSlashIndex((index) => (Math.min(index, count - 1) - 1 + count) % count);
        return;
      }
      if (
        event.key === 'Tab' &&
        event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey
      ) {
        setSlashDismissed(true);
        return;
      }
      if ((event.key === 'Tab' || event.key === 'Enter') && plain(event)) {
        const chosen = matchedRecipes[boundedSlashIndex];
        if (chosen) {
          event.preventDefault();
          handleSelectRecipe(chosen);
          return;
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlashDismissed(true);
        return;
      }
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void send();
    }
  };

  return (
    <div className="space-y-2">
      {files.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">
            {t('attachments', { count: files.length })}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {files.map((file, index) => (
              <span
                key={`${file.name}-${index}`}
                className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-xs"
              >
                <span className="max-w-[180px] truncate">{file.name}</span>
                <button
                  type="button"
                  onClick={() => {
                    setFileWarning(null);
                    setFiles((current) => current.filter((_, i) => i !== index));
                  }}
                  aria-label={`${tCommon('remove')} ${file.name}`}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      {fileWarning && (
        <p role="alert" className="text-xs text-destructive">
          {fileWarning}
        </p>
      )}
      {voice.voiceError && (
        <p role="alert" className="text-xs text-destructive">
          {voice.voiceError}
        </p>
      )}
      {lengthWarning && (
        <p role="alert" data-testid="ai-length-warning" className="text-xs text-destructive">
          {lengthWarning}
        </p>
      )}

      {voice.transcript && (
        <textarea
          className="w-full rounded-lg border border-border bg-background p-2 text-sm"
          value={voice.transcript}
          onChange={(event) => {
            voice.setTranscript(event.target.value);
            setLengthWarning(null);
          }}
          aria-label={t('transcript')}
        />
      )}

      <div className="relative">
        {slashOpen && (
          <SlashRecipePopover
            listboxId={slashListboxId}
            optionIdPrefix={slashOptionPrefix}
            recipes={matchedRecipes}
            activeIndex={boundedSlashIndex}
            onSelect={handleSelectRecipe}
            onHover={setActiveSlashIndex}
          />
        )}
        <textarea
          ref={textareaRef}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={slashOpen}
          aria-controls={slashOpen ? slashListboxId : undefined}
          aria-activedescendant={
            activeSlashRecipe ? `${slashOptionPrefix}-${activeSlashRecipe.id}` : undefined
          }
          className="w-full rounded-lg border border-border bg-background p-2 text-sm"
          value={message}
          onChange={(event) => {
            onMessageChange(event.target.value);
            setLengthWarning(null);
            setSlashDismissed(false);
            setActiveSlashIndex(0);
          }}
          onKeyDown={onKeyDown}
          placeholder={t('messagePlaceholder')}
          aria-label={t('messagePlaceholder')}
        />
      </div>

      <div className="flex items-center gap-2">
        <label
          className="inline-flex h-9 cursor-pointer items-center rounded-md border border-border px-3 hover:bg-accent focus-within:outline-2 focus-within:outline-ring"
          title={t('attachments', { count: files.length })}
        >
          <Paperclip size={16} aria-hidden="true" />
          <input
            ref={fileInputRef}
            className="sr-only"
            type="file"
            multiple
            aria-label={t('attachments', { count: files.length })}
            onChange={(event) => handleFileSelection(event.target.files)}
          />
        </label>

        {voice.supported && (
          <Button
            type="button"
            variant={voice.recording ? 'destructive' : 'outline'}
            size="icon"
            onClick={() => void voice.toggle()}
            aria-label={t('voice')}
            aria-pressed={voice.recording}
          >
            {voice.recording ? <Square size={16} /> : <Mic size={16} />}
          </Button>
        )}

        {busy ? (
          <Button type="button" variant="outline" className="ms-auto" onClick={onStop}>
            <Square size={14} className="me-2" />
            {t('stop')}
          </Button>
        ) : (
          <Button
            type="button"
            className="ms-auto"
            disabled={disabled || (!message.trim() && !voice.transcript.trim())}
            onClick={() => void send()}
          >
            <Send size={16} className="me-2 rtl-flip" />
            {t('send')}
          </Button>
        )}
      </div>
    </div>
  );
}
