import { spawn } from 'node:child_process';
import { lstat, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { AUDIO_FILE_PATTERN, audioFileNameError } from '../src/agent-scene-capabilities.js';
import { videoFrameCount } from '../src/film-timeline.js';
import { TARGET_VIDEO_LUFS, encodeWavPcm16, mixAndNormalizeStems } from '../src/video-audio.js';

// Audio for render jobs: local files in one configured folder, chosen by plain file name. The agent never supplies a
// path, URL or ffmpeg argument; ffmpeg only receives the resolved path and a fixed protocol whitelist.

export const MAXIMUM_AUDIO_BYTES = 32 * 1024 ** 2;
const PROBE_TIMEOUT_MS = 30000;
// Every file is resampled to this rate: AAC adds one 1024-sample frame of delay, 21 ms here but 64 ms at 16 kHz.
const OUTPUT_SAMPLE_RATE = 48000;
// Decoded audio and video lengths of a finished file may differ by the encoder delay; more than this fails the job.
export const SYNC_TOLERANCE_SECONDS = 0.05;

/** Looks files up in `root`, refusing links and anything that resolves outside it. */
export function createAudioLibrary(root) {
  if (typeof root !== 'string' || !isAbsolute(root)) throw new TypeError('Audio root must be an explicit absolute directory path.');
  return Object.freeze({
    async resolve(file) {
      if (typeof file !== 'string' || !AUDIO_FILE_PATTERN.test(file)) throw audioFileNameError(file);
      const path = join(root, file);
      const information = await lstat(path).catch(() => { throw new RangeError(`Audio file ${file} is not in the audio folder.`); });
      if (!information.isFile() || information.isSymbolicLink() || information.nlink > 1) throw new RangeError(`Audio file ${file} must be a regular file without links.`);
      if (information.size < 1 || information.size > MAXIMUM_AUDIO_BYTES) throw new RangeError(`Audio file ${file} must be 1 byte to ${MAXIMUM_AUDIO_BYTES} bytes.`);
      const rootReal = await realpath(root);
      if (!(await realpath(path)).startsWith(rootReal + sep)) throw new RangeError('Audio file resolves outside the audio folder.');
      return path;
    },
  });
}

/** Seek time as a plain decimal: String(1e-7) is '1e-7', which ffmpeg rejects as a duration. */
export function formatSeekSeconds(seconds) {
  return seconds.toFixed(6);
}

/** Throws unless the sound still has enough left after its offset to cover the whole video. */
export function assertAudioCoversVideo(fileSeconds, offsetSeconds, videoSeconds, toleranceSeconds = SYNC_TOLERANCE_SECONDS) {
  const availableSeconds = fileSeconds - offsetSeconds;
  if (availableSeconds + toleranceSeconds < videoSeconds) {
    throw new RangeError(`Audio has ${availableSeconds.toFixed(2)} s after its offset but the video lasts ${videoSeconds.toFixed(2)} s.`);
  }
  return availableSeconds;
}

// ffmpeg prints decoded time in hundredths of a second, so that is the finest slack a command line check can honour.
const COMMAND_LINE_TOLERANCE_SECONDS = 0.01;

/**
 * The audio input arguments and frame count for `render-media`. Refuses a sound that ends before the picture, because the
 * encoder's -shortest would cut frames. `measureAudioSeconds` is injected so tests need no ffmpeg.
 */
export async function planRenderMediaAudio({ audioPath, startSeconds, fps, durationSeconds, measureAudioSeconds }) {
  const frameCount = videoFrameCount(fps, durationSeconds);
  const audioSeconds = await measureAudioSeconds(audioPath);
  try {
    assertAudioCoversVideo(audioSeconds, startSeconds, frameCount / fps, COMMAND_LINE_TOLERANCE_SECONDS);
  } catch (error) {
    throw new RangeError(`${error.message} Shorten --duration, lower --start, or pass a longer sound with --audio (this run used ${audioPath}).`);
  }
  return { audioArguments: ['-ss', formatSeekSeconds(startSeconds), '-i', audioPath], frameCount };
}

/** Input arguments for the encoder: the file is read at `offset` seconds and may only be opened as a plain file. */
export function audioInputArguments(path, offsetSeconds) {
  return ['-protocol_whitelist', 'file', '-ss', formatSeekSeconds(offsetSeconds), '-i', path, '-ar', String(OUTPUT_SAMPLE_RATE)];
}

function parseSeconds(text) {
  const matches = [...text.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  const last = matches.at(-1);
  if (!last) throw new Error('ffmpeg reported no decoded duration.');
  return Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
}

/** Decodes one stream to nowhere and reads how long it ran: `audio` or `video`. Decoded length, not container metadata. */
export function measureStreamSeconds(executable, path, stream, { format } = {}) {
  const map = stream === 'audio' ? ['-map', '0:a:0', '-vn'] : ['-map', '0:v:0', '-an'];
  const argumentsValue = ['-hide_banner', '-nostdin', '-protocol_whitelist', 'file', ...(format ? ['-f', format] : []), '-i', path, ...map, '-f', 'null', '-'];
  return new Promise((resolve, reject) => {
    const child = spawn(executable, argumentsValue, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let diagnostics = '';
    child.stderr.on('data', bytes => { diagnostics = (diagnostics + bytes).slice(-16384); });
    const timer = setTimeout(() => child.kill(), PROBE_TIMEOUT_MS);
    child.once('error', reject);
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`ffmpeg could not decode the ${stream} stream: ${diagnostics.slice(-300)}`));
      try { resolve(parseSeconds(diagnostics)); } catch (error) { reject(error); }
    });
  });
}

// Voice over music: both stems are decoded to 48 kHz stereo floats, mixed in JavaScript (so the same inputs give the same
// bytes, with no dependence on the ffmpeg build) and written as one 16-bit WAV that the encoder reads like any audio file.
export const MIX_SAMPLE_RATE = OUTPUT_SAMPLE_RATE;
export const MINIMUM_LOUDNESS_LUFS = -30;
export const MAXIMUM_LOUDNESS_LUFS = -9;
export const MIX_FILE_NAME = 'audio-mix.wav';
const BYTES_PER_DECODED_FRAME = 8;

/** Throws unless a loudness target is a number inside the range the mix can reach without clipping. */
export function assertLoudnessTarget(loudness) {
  if (!Number.isFinite(loudness) || loudness < MINIMUM_LOUDNESS_LUFS || loudness > MAXIMUM_LOUDNESS_LUFS) {
    throw new RangeError(`audio.loudness must be within ${MINIMUM_LOUDNESS_LUFS} and ${MAXIMUM_LOUDNESS_LUFS} LUFS (integrated target, -14 suits web video).`);
  }
  return loudness;
}

/** ffmpeg arguments that decode `path` from `offsetSeconds` for at most `durationSeconds` to raw stereo floats on stdout. */
export function stemDecodeArguments(path, offsetSeconds, durationSeconds) {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', '-ss', formatSeekSeconds(offsetSeconds), '-t', formatSeekSeconds(durationSeconds),
    '-i', path, '-map', '0:a:0', '-vn', '-ac', '2', '-ar', String(OUTPUT_SAMPLE_RATE), '-f', 'f32le', 'pipe:1'];
}

/** Splits interleaved little-endian stereo floats into two channels. */
export function deinterleaveStereo(bytes) {
  const frameCount = Math.floor(bytes.length / BYTES_PER_DECODED_FRAME);
  const view = new DataView(bytes.buffer, bytes.byteOffset, frameCount * BYTES_PER_DECODED_FRAME);
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame++) {
    left[frame] = view.getFloat32(frame * BYTES_PER_DECODED_FRAME, true);
    right[frame] = view.getFloat32(frame * BYTES_PER_DECODED_FRAME + 4, true);
  }
  return [left, right];
}

/** Decodes one stem to stereo channels, never reading more than the job needs. */
export function decodeStemChannels(executable, path, { offsetSeconds, durationSeconds }) {
  const maximumBytes = Math.ceil(durationSeconds * OUTPUT_SAMPLE_RATE) * BYTES_PER_DECODED_FRAME + BYTES_PER_DECODED_FRAME;
  return new Promise((resolve, reject) => {
    const child = spawn(executable, stemDecodeArguments(path, offsetSeconds, durationSeconds), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let received = 0;
    let diagnostics = '';
    child.stdout.on('data', bytes => {
      received += bytes.length;
      if (received > maximumBytes) return child.kill();
      chunks.push(bytes);
    });
    child.stderr.on('data', bytes => { diagnostics = (diagnostics + bytes).slice(-2048); });
    const timer = setTimeout(() => child.kill(), PROBE_TIMEOUT_MS * 2);
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0 || received > maximumBytes) return reject(new Error(`ffmpeg could not decode ${path} for the audio mix: ${diagnostics.slice(-300) || 'output exceeded the job length'}`));
      resolve(deinterleaveStereo(Buffer.concat(chunks)));
    });
  });
}

/** One WAV: the voice at full level, the music under it (ducked while the voice speaks), the sum set to `loudness` LUFS. */
export function mixStemsToWav({ musicChannels, voiceChannels, durationSeconds, loudness = TARGET_VIDEO_LUFS }) {
  if (!voiceChannels?.[0]?.length) throw new RangeError('audio.voice has no sound after its offset. Lower voice.offset or pass a longer voice file.');
  if (!musicChannels?.[0]?.length) throw new RangeError('audio.file has no sound after its offset. Lower offset or pass a longer music file.');
  const mixed = mixAndNormalizeStems({ voChannels: voiceChannels, bgmChannels: musicChannels, sampleRate: OUTPUT_SAMPLE_RATE, durationSeconds, targetLufs: assertLoudnessTarget(loudness) });
  return { wav: encodeWavPcm16(mixed.channels, OUTPUT_SAMPLE_RATE), before: mixed.before, after: mixed.after, appliedGainDb: mixed.appliedGainDb };
}

/**
 * Builds `audio-mix.wav` in the job's work folder from the music and voice files of `audio` and returns the file path the
 * encoder reads (from offset 0). `decode` is injected so tests need no ffmpeg.
 */
export async function prepareStemMix({ audio, musicPath, voicePath, videoSeconds, directory, executable, decode = decodeStemChannels, write = writeFile }) {
  const musicChannels = await decode(executable, musicPath, { offsetSeconds: audio.offset, durationSeconds: videoSeconds });
  const voiceChannels = await decode(executable, voicePath, { offsetSeconds: audio.voice.offset, durationSeconds: videoSeconds });
  assertAudioCoversVideo(musicChannels[0].length / OUTPUT_SAMPLE_RATE, 0, videoSeconds);
  const { wav, before, after, appliedGainDb } = mixStemsToWav({ musicChannels, voiceChannels, durationSeconds: videoSeconds, loudness: audio.loudness });
  const path = join(directory, MIX_FILE_NAME);
  await write(path, wav);
  return { path, mix: { loudnessBeforeLufs: before.integratedLufs, loudnessAfterLufs: after.integratedLufs, appliedGainDb } };
}
