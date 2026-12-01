/**
 * Identifies an uploaded sound from its bytes and measures its length. The file
 * name and declared MIME type are never trusted.
 */
import type { SoundMimeType } from '../../shared/sound-alerts';

export type AudioInfo = { mimeType: SoundMimeType; durationMs: number };

function inspectWav(data: Buffer): AudioInfo | null {
  if (data.length < 44) return null;
  if (data.toString('latin1', 0, 4) !== 'RIFF' || data.toString('latin1', 8, 12) !== 'WAVE') {
    return null;
  }
  let offset = 12;
  let byteRate = 0;
  let dataBytes = 0;
  while (offset + 8 <= data.length) {
    const id = data.toString('latin1', offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= data.length) {
      byteRate = data.readUInt32LE(body + 8);
    } else if (id === 'data') {
      // A truncated file declares more audio than it holds.
      if (body + size > data.length) return null;
      dataBytes = size;
    }
    offset = body + size + (size % 2);
  }
  if (!byteRate || !dataBytes) return null;
  return { mimeType: 'audio/wav', durationMs: Math.round((dataBytes / byteRate) * 1000) };
}

const MP3_BITRATES: Record<string, number[]> = {
  // [version][layer] kbit/s, index 1..14
  '1-1': [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_SAMPLE_RATES: Record<number, number[]> = {
  3: [44100, 48000, 32000], // MPEG 1
  2: [22050, 24000, 16000], // MPEG 2
  0: [11025, 12000, 8000], // MPEG 2.5
};

function mp3Frame(data: Buffer, offset: number): { length: number; seconds: number } | null {
  if (offset + 4 > data.length) return null;
  const header = data.readUInt32BE(offset);
  if (header >>> 21 !== 0x7ff) return null;
  const versionBits = (header >>> 19) & 3;
  const layerBits = (header >>> 17) & 3;
  const bitrateIndex = (header >>> 12) & 15;
  const sampleIndex = (header >>> 10) & 3;
  const padding = (header >>> 9) & 1;
  if (versionBits === 1 || layerBits === 0 || sampleIndex === 3) return null;
  if (bitrateIndex === 0 || bitrateIndex === 15) return null;
  const layer = 4 - layerBits;
  const version = versionBits === 3 ? 1 : 2;
  const bitrate = MP3_BITRATES[`${version}-${layer}`][bitrateIndex - 1] * 1000;
  const sampleRate = MP3_SAMPLE_RATES[versionBits][sampleIndex];
  const samples = layer === 1 ? 384 : layer === 3 && version === 2 ? 576 : 1152;
  const length =
    layer === 1
      ? (Math.floor((12 * bitrate) / sampleRate) + padding) * 4
      : Math.floor(((samples / 8) * bitrate) / sampleRate) + padding;
  return length > 4 ? { length, seconds: samples / sampleRate } : null;
}

function inspectMp3(data: Buffer): AudioInfo | null {
  let offset = 0;
  if (data.length > 10 && data.toString('latin1', 0, 3) === 'ID3') {
    const size =
      ((data[6] & 0x7f) << 21) |
      ((data[7] & 0x7f) << 14) |
      ((data[8] & 0x7f) << 7) |
      (data[9] & 0x7f);
    offset = 10 + size + (data[5] & 0x10 ? 10 : 0);
  }
  let frames = 0;
  let seconds = 0;
  while (offset + 4 <= data.length) {
    const frame = mp3Frame(data, offset);
    if (!frame) break;
    frames += 1;
    seconds += frame.seconds;
    offset += frame.length;
  }
  // A few chance matches are not audio, and the frames must cover most of the file.
  const tail = data.length - offset;
  if (frames < 3 || tail > Math.max(2048, data.length * 0.05)) return null;
  return { mimeType: 'audio/mpeg', durationMs: Math.round(seconds * 1000) };
}

function inspectOgg(data: Buffer): AudioInfo | null {
  if (data.length < 58 || data.toString('latin1', 0, 4) !== 'OggS') return null;
  const head = data.subarray(0, Math.min(data.length, 512));
  let sampleRate = 0;
  const vorbis = head.indexOf('\x01vorbis', 0, 'latin1');
  if (vorbis >= 0 && vorbis + 16 <= head.length) sampleRate = head.readUInt32LE(vorbis + 12);
  else if (head.indexOf('OpusHead', 0, 'latin1') >= 0) sampleRate = 48_000;
  if (!sampleRate) return null;
  const lastPage = data.lastIndexOf('OggS', data.length - 1, 'latin1');
  if (lastPage < 0 || lastPage + 27 > data.length) return null;
  const segments = data[lastPage + 26];
  if (lastPage + 27 + segments > data.length) return null;
  let body = 0;
  for (let i = 0; i < segments; i += 1) body += data[lastPage + 27 + i];
  if (lastPage + 27 + segments + body > data.length) return null;
  const granule = data.readBigUInt64LE(lastPage + 6);
  if (granule <= BigInt(0) || granule === BigInt('0xffffffffffffffff')) return null;
  return {
    mimeType: 'audio/ogg',
    durationMs: Math.round((Number(granule) / sampleRate) * 1000),
  };
}

/** Returns null for anything that is not a complete MP3, WAV or Ogg audio file. */
export function inspectAudio(data: Buffer): AudioInfo | null {
  const info = inspectWav(data) ?? inspectOgg(data) ?? inspectMp3(data);
  return info && info.durationMs > 0 ? info : null;
}
