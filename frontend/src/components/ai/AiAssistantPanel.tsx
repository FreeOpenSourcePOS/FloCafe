'use client';

import { useEffect, useRef, useState } from 'react';
import { Mic, Paperclip, Send, Trash2, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';

type Message = { role: 'user' | 'assistant'; content: string };

function apiErrorMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = (error as { response?: { data?: { error?: unknown } } }).response;
  return typeof response?.data?.error === 'string' ? response.data.error : undefined;
}

export default function AiAssistantPanel() {
  const t = useTranslations('ai');
  const tenant = useAuthStore((state) => state.currentTenant);
  const allowed = tenantCan(tenant, 'ai.use');
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [transcript, setTranscript] = useState('');
  const recorder = useRef<MediaRecorder | null>(null);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener('flo:open-ai-assistant', show);
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => {
      window.removeEventListener('flo:open-ai-assistant', show);
      window.removeEventListener('keydown', shortcut);
    };
  }, []);

  if (!allowed) return null;

  const encode = (file: File) =>
    new Promise<{ name: string; dataBase64: string }>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () =>
        resolve({ name: file.name, dataBase64: String(reader.result).split(',')[1] || '' });
      reader.readAsDataURL(file);
    });

  const send = async () => {
    const content = (transcript || message).trim();
    if (!content || busy) return;
    setBusy(true);
    setMessages((current) => [...current, { role: 'user', content }]);
    try {
      const attachments = await Promise.all(files.map(encode));
      const { data } = await api.post('/ai/chat', { message: content, attachments });
      setMessages((current) => [...current, { role: 'assistant', content: data.message }]);
      setMessage('');
      setTranscript('');
      setFiles([]);
    } catch (error: unknown) {
      setMessages((current) => [
        ...current,
        { role: 'assistant', content: apiErrorMessage(error) || t('failed') },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const record = async () => {
    if (recorder.current?.state === 'recording') {
      recorder.current.stop();
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    const chunks: Blob[] = [];
    const next = new MediaRecorder(stream);
    recorder.current = next;
    next.ondataavailable = (event) => chunks.push(event.data);
    next.onstop = async () => {
      stream.getTracks().forEach((track) => track.stop());
      const blob = new Blob(chunks, { type: next.mimeType });
      const encoded = await encode(new File([blob], 'voice.webm', { type: blob.type }));
      try {
        const { data } = await api.post('/ai/transcribe', {
          audioBase64: encoded.dataBase64,
          durationSeconds: 60,
        });
        setTranscript(data.transcript);
      } catch {
        setTranscript(t('transcriptionUnavailable'));
      }
    };
    next.start();
    window.setTimeout(() => {
      if (next.state === 'recording') next.stop();
    }, 60_000);
  };

  return (
    <>
      {open && (
        <aside className="fixed inset-y-0 end-0 z-50 flex w-full max-w-md flex-col border-s border-border bg-card shadow-2xl">
          <header className="flex items-center justify-between border-b border-border p-4">
            <h2 className="font-semibold">{t('assistantTitle')}</h2>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setOpen(false)}
              aria-label={t('close')}
            >
              <X />
            </Button>
          </header>
          <div className="flex-1 space-y-3 overflow-auto p-4" aria-live="polite">
            {messages.length === 0 && (
              <p className="text-sm text-muted-foreground">{t('assistantHint')}</p>
            )}
            {messages.map((item, index) => (
              <div
                key={index}
                className={`rounded-xl p-3 text-sm ${item.role === 'user' ? 'ms-8 bg-brand text-white' : 'me-8 bg-muted'}`}
              >
                {item.content}
              </div>
            ))}
          </div>
          <div className="space-y-2 border-t border-border p-4">
            {files.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {t('attachments', { count: files.length })}
              </p>
            )}
            {transcript && (
              <textarea
                className="w-full rounded-lg border p-2 text-sm"
                value={transcript}
                onChange={(event) => setTranscript(event.target.value)}
                aria-label={t('transcript')}
              />
            )}
            <textarea
              className="w-full rounded-lg border p-2 text-sm"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder={t('messagePlaceholder')}
            />
            <div className="flex gap-2">
              <label className="inline-flex cursor-pointer items-center rounded-md border px-3">
                <Paperclip size={16} />
                <input
                  className="sr-only"
                  type="file"
                  multiple
                  onChange={(event) => setFiles(Array.from(event.target.files || []).slice(0, 10))}
                />
              </label>
              <Button
                variant="outline"
                size="icon"
                onClick={() => void record()}
                aria-label={t('voice')}
              >
                <Mic size={16} />
              </Button>
              <Button className="ms-auto" disabled={busy} onClick={() => void send()}>
                <Send size={16} className="me-2" />
                {t('send')}
              </Button>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                void api.delete('/ai/history');
                setMessages([]);
              }}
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
