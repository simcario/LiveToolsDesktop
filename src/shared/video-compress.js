// Videos checked and made smaller on this device before they are uploaded (media.js
// uploadMediaFile). Every LiveTools player must be able to play the file: the web and
// tablet <video>, the desktop video window (WebView2), the NDI output (Media Foundation)
// and the desktop audio engine, which plays the sound of the video itself (Symphonia:
// AAC in MP4). So what goes up is always an MP4 with H.264 picture and AAC sound.
//
// 1. Check: the file is read (container, codecs, size, length) and its first frame
//    decoded. A file that cannot be read at all stops here with a clear message.
// 2. Compression: H.264 re-encoded with the encoder of the device (WebCodecs, hardware
//    when there is one) at a bitrate high enough to look the same: ~0.12 bits per
//    pixel per frame (1080p30 ≈ 7.5 Mbps), never more than the original. Bigger than
//    1920×1080 becomes 1920×1080 (the size of the video outputs); the frame rate stays.
//    The sound is copied as it is when it is already AAC, otherwise AAC 192 kbps.
// 3. Check of the result: it must be readable, its first frame must decode and it must
//    last as long as the original. The original is kept when it is already playable and
//    the result would not save at least 10%, or when the compression fails.
//
// Shared with the desktop and the tablet app (scripts/sync-shared.mjs). mediabunny
// (MPL-2.0) reads and writes the containers; WebCodecs does the decoding and encoding.
import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  ConversionCanceledError,
  Input,
  Mp4OutputFormat,
  Output,
  VideoSampleSink,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny';

export const mp4Name = (name) => `${(name || 'video').replace(/\.[a-z0-9]+$/i, '')}.mp4`;

const MAX_W = 1920;
const MAX_H = 1080;
const BITS_PER_PIXEL = 0.12;
const MIN_RATE = 2_000_000;
const MAX_RATE = 16_000_000;
const AUDIO_RATE = 192_000;
// The result must save at least this much to replace a file that already plays.
const WORTH = 0.9;

const canceled = () => Object.assign(new Error('Caricamento annullato'), { code: 'storage/canceled' });

const CODEC_NAMES = { avc: 'H.264', hevc: 'HEVC (H.265)', vp8: 'VP8', vp9: 'VP9', av1: 'AV1', aac: 'AAC', mp3: 'MP3', opus: 'Opus', vorbis: 'Vorbis', flac: 'FLAC', ac3: 'AC-3', eac3: 'E-AC-3' };
const codecName = (c) => CODEC_NAMES[c] || (c ? String(c).toUpperCase() : 'sconosciuto');

const hasWebCodecs = () => typeof VideoDecoder !== 'undefined' && typeof VideoEncoder !== 'undefined';

/**
 * What a video file is and whether it plays here: { container, duration, size,
 * video: { codec, width, height, fps, bitrate, decodes }, audio: { codec, decodes } | null }.
 * Throws an Error with a message for the user when it is not a readable video.
 */
export async function inspectVideo(file, signal) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    if (!(await input.canRead().catch(() => false))) throw new Error('il file non è un video leggibile (formato non riconosciuto o file danneggiato)');
    const mime = await input.getMimeType().catch(() => '');
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('il file non contiene immagini video');
    const sound = await input.getPrimaryAudioTrack();
    const duration = await input.computeDuration();
    if (!(duration > 0)) throw new Error('il video risulta lungo 0 secondi (file incompleto?)');
    if (signal?.aborted) throw canceled();
    const stats = await track.computePacketStats(120).catch(() => null);
    const video = {
      codec: await track.getCodec(),
      width: await track.getDisplayWidth(),
      height: await track.getDisplayHeight(),
      fps: stats?.averagePacketRate || 30,
      bitrate: (await track.getAverageBitrate().catch(() => null)) || stats?.averageBitrate || (file.size * 8) / duration,
      decodes: hasWebCodecs() && (await track.canDecode().catch(() => false)) && (await firstFrame(track)),
    };
    const audio = sound ? { codec: await sound.getCodec(), decodes: await sound.canDecode().catch(() => false) } : null;
    return { container: mime.split(';')[0], duration, size: file.size, video, audio };
  } finally {
    input.dispose();
  }
}

// Whether the first frame really decodes (canDecode only asks the browser about the codec).
async function firstFrame(track) {
  try {
    const sink = new VideoSampleSink(track);
    const sample = await sink.getSample(await track.getFirstTimestamp());
    if (!sample) return false;
    sample.close();
    return true;
  } catch {
    return false;
  }
}

/** MP4 with H.264 (and AAC or no sound): what every LiveTools player plays. */
export const playsEverywhere = (info) =>
  info.container === 'video/mp4' && info.video.codec === 'avc' && (!info.audio || info.audio.codec === 'aac');

/** Size and bitrate of the compressed picture for a video `info` (inspectVideo). */
export function targetOf(info) {
  const { width, height, fps } = info.video;
  const scale = Math.min(1, MAX_W / Math.max(width, height) || 1, MAX_H / Math.min(width, height) || 1);
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  const w = even(width * scale);
  const h = even(height * scale);
  const rate = Math.min(Math.max(w * h * Math.min(fps, 60) * BITS_PER_PIXEL, MIN_RATE), MAX_RATE);
  // Never more than the original: re-encoding cannot add quality. `ideal`: the rate
  // for this size, to tell whether the original is already compact.
  return { width: w, height: h, scaled: scale < 1, ideal: rate, bitrate: Math.round(Math.min(rate, info.video.bitrate || rate)) };
}

const readableText = (info) =>
  `${codecName(info.video.codec)}${info.audio ? ` + ${codecName(info.audio.codec)}` : ''}, ${info.video.width}×${info.video.height}`;

/**
 * Checks `file` and compresses it (see the top of this file). onProgress(0..1, phase):
 * 'check' while reading it, 'video' while compressing. `signal` cancels.
 * Resolves with { file, compressed: { from, to } | null }: the File to upload (an MP4,
 * or the original when it is already the best choice).
 */
export async function prepareVideo(file, onProgress, signal) {
  onProgress?.(0, 'check');
  const info = await inspectVideo(file, signal).catch((e) => {
    if (e?.code === 'storage/canceled') throw e;
    throw new Error(`Video non caricato: ${e?.message || e}.`);
  });
  if (signal?.aborted) throw canceled();
  onProgress?.(1, 'check');
  const ready = playsEverywhere(info) && info.video.decodes;
  const target = targetOf(info);
  // Already compact (no more than 20% above the target, nothing to shrink): as it is.
  if (ready && !target.scaled && info.video.bitrate <= target.ideal * 1.2) return { file, compressed: null };
  const unplayable = (why) =>
    new Error(
      `Video non caricato: “${file.name}” (${readableText(info)}) non si può riprodurre in LiveTools e non è stato possibile convertirlo su questo dispositivo${why ? ` (${why})` : ''}. Convertilo in MP4 (H.264 + AAC) e riprova.`,
    );
  if (!info.video.decodes) {
    if (ready && !hasWebCodecs()) return { file, compressed: null }; // can't check here, but it is the right format
    throw unplayable(hasWebCodecs() ? `il codec ${codecName(info.video.codec)} non è supportato qui` : 'il dispositivo non sa codificare video');
  }

  let out;
  try {
    out = await compress(file, info, target, (p) => onProgress?.(p, 'video'), signal);
  } catch (e) {
    if (e?.code === 'storage/canceled' || e instanceof ConversionCanceledError || signal?.aborted) throw canceled();
    if (ready) return { file, compressed: null };
    throw unplayable(e?.message);
  }
  if (signal?.aborted) throw canceled();
  // The result must play and last as long as the original.
  const check = await inspectVideo(out, signal).catch(() => null);
  const sameLength = check && Math.abs(check.duration - info.duration) <= Math.max(0.5, info.duration * 0.01);
  const good = check && playsEverywhere(check) && check.video.decodes && sameLength && !!check.audio === !!info.audio;
  if (!good) {
    if (ready) return { file, compressed: null };
    throw unplayable('la conversione non ha dato un file valido');
  }
  if (ready && out.size >= file.size * WORTH) return { file, compressed: null };
  return { file: out, compressed: { from: file.size, to: out.size } };
}

async function compress(file, info, target, onProgress, signal) {
  if (!(await canEncodeVideo('avc', { width: target.width, height: target.height, bitrate: target.bitrate }))) {
    throw new Error('questo dispositivo non sa codificare H.264');
  }
  const copyAudio = info.audio?.codec === 'aac';
  if (info.audio && !copyAudio && !(await canEncodeAudio('aac', { bitrate: AUDIO_RATE }))) {
    throw new Error('questo dispositivo non sa codificare l’audio AAC');
  }
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  try {
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      video: {
        codec: 'avc',
        width: target.width,
        height: target.height,
        fit: 'contain',
        bitrate: target.bitrate,
        keyFrameInterval: 2,
        hardwareAcceleration: 'prefer-hardware',
        forceTranscode: true,
      },
      // AAC is copied untouched (no generation loss, same timing); anything else becomes AAC.
      audio: copyAudio ? {} : { codec: 'aac', bitrate: AUDIO_RATE },
      showWarnings: false,
    });
    const lost = conversion.discardedTracks.filter((d) => d.track.isVideoTrack() || (info.audio && d.track.isAudioTrack()));
    if (!conversion.isValid || lost.length) {
      await conversion.cancel().catch(() => {});
      throw new Error(lost.length ? `traccia ${lost[0].track.isVideoTrack() ? 'video' : 'audio'} non convertibile (${lost[0].reason})` : 'conversione non possibile');
    }
    const stop = () => conversion.cancel().catch(() => {});
    signal?.addEventListener('abort', stop, { once: true });
    conversion.onProgress = (p) => onProgress?.(Math.min(1, Math.max(0, p)));
    try {
      await conversion.execute();
    } finally {
      signal?.removeEventListener('abort', stop);
    }
    const bytes = output.target.buffer;
    if (!bytes) throw new Error('nessun dato prodotto');
    return new File([bytes], mp4Name(file.name), { type: 'video/mp4', lastModified: Date.now() });
  } finally {
    input.dispose();
  }
}
