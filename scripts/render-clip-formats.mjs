import { spawn } from 'node:child_process';

// A video job writes one clip. mp4 (H.264) is the default; webm (VP9) and gif are the other containers.
export const CLIP_FORMATS = Object.freeze({
  mp4: Object.freeze({ extension: 'mp4', mimeType: 'video/mp4', encoder: 'libx264' }),
  webm: Object.freeze({ extension: 'webm', mimeType: 'video/webm', encoder: 'libvpx-vp9' }),
  gif: Object.freeze({ extension: 'gif', mimeType: 'image/gif', encoder: 'gif' }),
});
export const CLIP_FORMAT_NAMES = Object.freeze(Object.keys(CLIP_FORMATS));

// A GIF holds every frame in memory until its palette is built, so frames x width x height is bounded:
// 120 frames at 320x320 is the largest clip of that shape; at 50 million (2 GB resident, over 3 minutes on a busy machine) it was too heavy.
export const MAXIMUM_GIF_FRAME_PIXELS = 12_500_000;
// A GIF frame lasts a whole number of hundredths of a second, so rates above 50 would play slower than asked.
export const MAXIMUM_GIF_FPS = 50;
// Palette building runs when the last frame arrives, after the usual 30 s finalization allowance would have passed.
export const GIF_FINALIZATION_TIMEOUT_MS = 180000;

/** Constant quality VP9: 32 is the usual web default and keeps flat renders clean. */
const WEBM_QUALITY = '32';

/** Codec and container arguments for a clip that is not H.264 mp4. The caller adds the pixel format and colour tags. */
export function clipFormatArguments(clipFormat) {
  if (clipFormat === 'webm') {
    return { codec: ['-c:v', 'libvpx-vp9', '-crf', WEBM_QUALITY, '-b:v', '0', '-row-mt', '1', '-threads', '2'], container: ['-f', 'webm'] };
  }
  if (clipFormat === 'gif') {
    // One palette for the whole clip, then each frame mapped onto it, so colours hold instead of falling to a fixed palette.
    const graph = '[0:v]split[frames][forPalette];[forPalette]palettegen=stats_mode=full[palette];[frames][palette]paletteuse=dither=bayer:bayer_scale=5';
    return { codec: ['-filter_complex', graph], container: ['-loop', '0', '-f', 'gif'] };
  }
  throw new TypeError(`Clip format must be one of ${CLIP_FORMAT_NAMES.join(', ')}.`);
}

/** The clip format a video job asks for, or undefined for the default mp4. Throws an error that says what to pass instead. */
export function clipFormatFrom(input, { fps, frameCount, width, height }) {
  if (input.format === undefined || input.format === 'mp4') return undefined;
  const clipFormat = input.format;
  if (input.audio !== undefined) throw new RangeError(`audio is mp4 only: leave audio out, or use format mp4 instead of ${clipFormat}.`);
  if (input.encoder === 'nvenc') throw new RangeError(`encoder nvenc writes H.264: leave encoder out for format ${clipFormat}, or use format mp4.`);
  if (clipFormat === 'gif') {
    if (fps > MAXIMUM_GIF_FPS) throw new RangeError(`A gif frame lasts whole hundredths of a second: pass fps ${MAXIMUM_GIF_FPS} or less, or use format webm.`);
    const framePixels = frameCount * width * height;
    if (framePixels > MAXIMUM_GIF_FRAME_PIXELS) {
      throw new RangeError(`A gif keeps every frame in memory to build its palette: frames x width x height must not exceed ${MAXIMUM_GIF_FRAME_PIXELS} (this job is ${framePixels}). Pass a shorter duration, a lower fps or a smaller size, or use format webm.`);
    }
  }
  return clipFormat;
}

const encoderLists = new Map();

function listEncoders(ffmpeg) {
  if (!encoderLists.has(ffmpeg)) {
    encoderLists.set(ffmpeg, new Promise(resolve => {
      let output = '';
      const child = spawn(ffmpeg, ['-hide_banner', '-encoders'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      child.stdout.on('data', chunk => { output += chunk; });
      child.on('error', () => resolve(''));
      child.on('close', () => resolve(output));
    }));
  }
  return encoderLists.get(ffmpeg);
}

/** True when this ffmpeg can write the clip format. */
export async function ffmpegHasClipEncoder(ffmpeg, clipFormat) {
  const listing = await listEncoders(ffmpeg);
  const encoder = CLIP_FORMATS[clipFormat].encoder;
  return new RegExp(`^\\s*V\\S*\\s+${encoder}\\s`, 'm').test(listing);
}

/** Fails a job before any frame is drawn when ffmpeg lacks the encoder, so a long render does not end in a cryptic exit. */
export async function requireClipEncoder(ffmpeg, clipFormat) {
  if (clipFormat === undefined || clipFormat === 'mp4') return;
  if (await ffmpegHasClipEncoder(ffmpeg, clipFormat)) return;
  throw new Error(`This ffmpeg has no ${CLIP_FORMATS[clipFormat].encoder} encoder, so it cannot write ${clipFormat}. Pass format mp4, or start the server with an ffmpeg build that includes ${CLIP_FORMATS[clipFormat].encoder}.`);
}
