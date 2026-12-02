/**
 * Web Audio playback for alerts. Built-in sounds are synthesized; uploaded
 * sounds are decoded into buffers, so no media element or blob URL is needed
 * under the `default-src 'self'` content policy.
 */
import type { SoundPreset, SoundRecord } from '@shared/sound-alerts';

type Note = {
  at: number;
  length: number;
  frequency: number;
  toFrequency?: number;
  type?: OscillatorType;
  gain?: number;
};

const PRESET_NOTES: Record<SoundPreset, Note[]> = {
  chime: [
    { at: 0, length: 0.35, frequency: 880 },
    { at: 0.18, length: 0.55, frequency: 1318.5 },
  ],
  bell: [
    { at: 0, length: 1.1, frequency: 660 },
    { at: 0, length: 0.7, frequency: 1320, gain: 0.5 },
    { at: 0, length: 0.4, frequency: 1980, gain: 0.25 },
  ],
  ding_dong: [
    { at: 0, length: 0.5, frequency: 659.3 },
    { at: 0.45, length: 0.8, frequency: 523.3 },
  ],
  pop: [{ at: 0, length: 0.14, frequency: 300, toFrequency: 900 }],
  alert: [
    { at: 0, length: 0.16, frequency: 740, type: 'square', gain: 0.45 },
    { at: 0.24, length: 0.16, frequency: 740, type: 'square', gain: 0.45 },
    { at: 0.48, length: 0.16, frequency: 740, type: 'square', gain: 0.45 },
  ],
};

type AudioContextConstructor = typeof AudioContext;

export class SoundEngine {
  private context: AudioContext | null = null;
  private boundContext: AudioContext | null = null;
  private readonly buffers = new Map<string, { sha256: string; buffer: AudioBuffer }>();
  private readonly readyListeners = new Set<(ready: boolean) => void>();
  private readonly handleStateChange = () => {
    const ready = this.context?.state === 'running';
    for (const listener of [...this.readyListeners]) {
      try {
        listener(ready);
      } catch {
        // Isolate subscriber errors so every listener sees context transitions.
      }
    }
  };

  private bindContext(context: AudioContext): void {
    if (this.boundContext === context) return;
    this.boundContext?.removeEventListener?.('statechange', this.handleStateChange);
    this.boundContext = context;
    context.addEventListener?.('statechange', this.handleStateChange);
  }

  private audio(): AudioContext | null {
    if (this.context) return this.context;
    if (typeof window === 'undefined') return null;
    const Constructor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: AudioContextConstructor }).webkitAudioContext;
    if (!Constructor) return null;
    this.context = new Constructor();
    if (this.readyListeners.size > 0) this.bindContext(this.context);
    return this.context;
  }

  /** False until the browser's autoplay rules allow sound. */
  isReady(): boolean {
    return this.audio()?.state === 'running';
  }

  /** Subscribes to AudioContext readiness transitions (e.g. suspension). */
  onReadyChange(listener: (ready: boolean) => void): () => void {
    this.readyListeners.add(listener);
    const context = this.audio();
    if (context) this.bindContext(context);
    return () => {
      this.readyListeners.delete(listener);
      if (this.readyListeners.size === 0 && this.boundContext) {
        this.boundContext.removeEventListener?.('statechange', this.handleStateChange);
        this.boundContext = null;
      }
    };
  }

  /** Call from a user gesture. */
  async unlock(): Promise<boolean> {
    const context = this.audio();
    if (!context) return false;
    try {
      await context.resume();
    } catch {
      return false;
    }
    return context.state === 'running';
  }

  /** Confirms the browser can decode an upload before it is sent. */
  async decode(data: ArrayBuffer): Promise<AudioBuffer | null> {
    const context = this.audio();
    if (!context) return null;
    try {
      // decodeAudioData detaches its input.
      return await context.decodeAudioData(data.slice(0));
    } catch {
      return null;
    }
  }

  /** Fetches and decodes new or replaced sounds. Returns the ids that failed. */
  async load(
    sounds: readonly SoundRecord[],
    fetchBytes: (id: string) => Promise<ArrayBuffer>,
  ): Promise<string[]> {
    const failed: string[] = [];
    const wanted = new Set(sounds.map((sound) => sound.id));
    for (const id of [...this.buffers.keys()]) {
      if (!wanted.has(id)) this.buffers.delete(id);
    }
    for (const sound of sounds) {
      if (this.buffers.get(sound.id)?.sha256 === sound.sha256) continue;
      try {
        const buffer = await this.decode(await fetchBytes(sound.id));
        if (!buffer) throw new Error('undecodable');
        this.buffers.set(sound.id, { sha256: sound.sha256, buffer });
      } catch {
        // A cached copy stays usable through a brief network drop.
        if (!this.buffers.has(sound.id)) failed.push(sound.id);
      }
    }
    return failed;
  }

  /**
   * Plays a `preset:` or `custom:` reference and returns its length in seconds.
   * A custom sound that is not available plays `fallback`: an alert is never silent.
   */
  play(reference: string, fallback: SoundPreset, volume: number): number {
    const context = this.audio();
    if (!context || context.state !== 'running' || volume <= 0) return 0;
    const level = Math.min(1, volume / 100);
    if (reference.startsWith('custom:')) {
      const cached = this.buffers.get(reference.slice(7));
      if (cached) return this.playBuffer(cached.buffer, level);
    }
    const preset = reference.startsWith('preset:') ? (reference.slice(7) as SoundPreset) : fallback;
    return this.playNotes(PRESET_NOTES[preset] ?? PRESET_NOTES[fallback], level);
  }

  playBuffer(buffer: AudioBuffer, level: number): number {
    const context = this.audio();
    if (!context) return 0;
    const source = context.createBufferSource();
    const gain = context.createGain();
    gain.gain.value = level;
    source.buffer = buffer;
    source.connect(gain).connect(context.destination);
    source.start();
    return buffer.duration;
  }

  private playNotes(notes: Note[], level: number): number {
    const context = this.audio()!;
    const start = context.currentTime + 0.01;
    for (const note of notes) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const from = start + note.at;
      const until = from + note.length;
      oscillator.type = note.type ?? 'sine';
      oscillator.frequency.setValueAtTime(note.frequency, from);
      if (note.toFrequency) {
        oscillator.frequency.exponentialRampToValueAtTime(note.toFrequency, until);
      }
      const peak = Math.max(0.0002, level * (note.gain ?? 0.8) * 0.5);
      gain.gain.setValueAtTime(0.0001, from);
      gain.gain.exponentialRampToValueAtTime(peak, from + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, until);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(from);
      oscillator.stop(until);
    }
    return Math.max(...notes.map((note) => note.at + note.length));
  }
}

let shared: SoundEngine | null = null;

export function soundEngine(): SoundEngine {
  shared ??= new SoundEngine();
  return shared;
}
