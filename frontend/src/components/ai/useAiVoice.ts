'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { AI_VOICE_MAX_SECONDS } from '@shared/ai';
import api from '@/lib/api';
import { apiErrorMessage, encodeFile } from './panel-helpers';

/** Microphone capture and transcription; the transcript stays editable before sending. */
export function useAiVoice() {
  const t = useTranslations('ai');
  const [transcript, setTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [supported, setSupported] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const startRef = useRef(0);
  const startingRef = useRef(false);
  const genRef = useRef(0);

  const stopResources = useCallback((cancelTranscription: boolean) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (cancelTranscription) genRef.current += 1;
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state === 'recording') {
      try {
        recorder.stop();
      } catch {
        /* ignore */
      }
    }
    const stream = streamRef.current;
    streamRef.current = null;
    stream?.getTracks().forEach((track) => track.stop());
    startingRef.current = false;
    setRecording(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api
      .get('/ai/status')
      .then(({ data }) => {
        if (!cancelled) setSupported(Boolean(data?.capabilities?.audioInput));
      })
      .catch(() => {
        if (!cancelled) setSupported(false);
      });
    return () => {
      cancelled = true;
      stopResources(true);
    };
  }, [stopResources]);

  const toggle = async () => {
    if (!supported) return;
    setVoiceError(null);
    if (recorderRef.current?.state === 'recording') {
      recorderRef.current.stop();
      return;
    }
    if (startingRef.current) return;
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setVoiceError(t('transcriptionUnavailable'));
      return;
    }
    startingRef.current = true;
    const gen = ++genRef.current;
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (genRef.current !== gen) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const chunks: Blob[] = [];
      const next = new MediaRecorder(stream);
      streamRef.current = stream;
      recorderRef.current = next;
      startRef.current = Date.now();
      next.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      next.onstop = async () => {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        stream?.getTracks().forEach((track) => track.stop());
        if (streamRef.current === stream) streamRef.current = null;
        if (recorderRef.current === next) recorderRef.current = null;
        setRecording(false);
        if (genRef.current !== gen) return;
        const seconds = Math.max(
          1,
          Math.min(AI_VOICE_MAX_SECONDS, Math.round((Date.now() - startRef.current) / 1000)),
        );
        try {
          const blob = new Blob(chunks, { type: next.mimeType || 'audio/webm' });
          const encoded = await encodeFile(new File([blob], 'voice.webm', { type: blob.type }));
          if (genRef.current !== gen) return;
          const { data } = await api.post('/ai/transcribe', {
            audioBase64: encoded.dataBase64,
            durationSeconds: seconds,
          });
          if (genRef.current === gen && typeof data?.transcript === 'string') {
            setTranscript(data.transcript);
          }
        } catch (error: unknown) {
          if (genRef.current === gen) {
            setVoiceError(apiErrorMessage(error) || t('transcriptionUnavailable'));
          }
        }
      };
      next.start();
      setRecording(true);
      timerRef.current = window.setTimeout(() => {
        if (next.state === 'recording') next.stop();
      }, AI_VOICE_MAX_SECONDS * 1000);
    } catch (error: unknown) {
      stream?.getTracks().forEach((track) => track.stop());
      setRecording(false);
      if (genRef.current === gen) {
        setVoiceError(error instanceof Error ? error.message : t('transcriptionUnavailable'));
      }
    } finally {
      startingRef.current = false;
    }
  };

  /** Invalidate any capture or transcription in flight (a new turn is starting). */
  const invalidate = useCallback(() => {
    genRef.current += 1;
  }, []);

  return {
    transcript,
    setTranscript,
    voiceError,
    setVoiceError,
    recording,
    supported,
    toggle,
    invalidate,
    stop: stopResources,
  };
}
