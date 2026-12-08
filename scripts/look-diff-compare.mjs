// The comparison half of the look diff (#3761): pixels of two renders of the same input, the verdict over every picture, and
// the job summary. Pure, so tests pin it without a browser.
import { encodePng } from './agent-icon-png.mjs';

export const FRAME_STATUSES = Object.freeze(['identical', 'changed', 'unstable', 'failed']);

/** Counts the pixels whose RGBA differs and the largest channel difference. Different sizes count every pixel as changed. */
export function comparePixels(base, head) {
  if (base.width !== head.width || base.height !== head.height) {
    return { identical: false, changedPixels: Math.max(base.width * base.height, head.width * head.height), maxDelta: 255, sizeChanged: true };
  }
  let changedPixels = 0;
  let maxDelta = 0;
  for (let offset = 0; offset < base.data.length; offset += 4) {
    let pixelDelta = 0;
    for (let channel = 0; channel < 4; channel++) pixelDelta = Math.max(pixelDelta, Math.abs(base.data[offset + channel] - head.data[offset + channel]));
    if (pixelDelta > 0) changedPixels++;
    if (pixelDelta > maxDelta) maxDelta = pixelDelta;
  }
  return { identical: changedPixels === 0, changedPixels, maxDelta, sizeChanged: false };
}

/**
 * One picture: base on the left, branch in the middle, and on the right every changed pixel in white over a dim copy of the
 * base, so a small change is easy to find. Both renders must have the same size.
 */
export function sideBySidePng(base, head) {
  const { width, height } = base;
  const data = Buffer.alloc(width * 3 * height * 4);
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const source = (row * width + column) * 4;
      const changed = [0, 1, 2, 3].some(channel => base.data[source + channel] !== head.data[source + channel]);
      for (let channel = 0; channel < 4; channel++) {
        const dim = channel === 3 ? 255 : base.data[source + channel] >> 2;
        data[(row * width * 3 + column) * 4 + channel] = base.data[source + channel];
        data[(row * width * 3 + width + column) * 4 + channel] = head.data[source + channel];
        data[(row * width * 3 + width * 2 + column) * 4 + channel] = changed ? 255 : dim;
      }
    }
  }
  return encodePng({ width: width * 3, height, data });
}

/**
 * The frame's status from the first comparison and, for a changed frame, a second render of the branch: when the branch does
 * not match itself the renderer is not deterministic for that frame, so it proves nothing either way.
 */
export function frameStatus({ error, comparison, repeat }) {
  if (error) return 'failed';
  if (comparison.identical) return 'identical';
  if (repeat && !repeat.identical) return 'unstable';
  return 'changed';
}

/** Pixels are unchanged only when every frame rendered on both sides and every one is identical. */
export function lookVerdict(frames) {
  if (frames.length === 0) return { pixelsUnchanged: false, reason: 'no frame was rendered' };
  const counts = Object.fromEntries(FRAME_STATUSES.map(status => [status, frames.filter(frame => frame.status === status).length]));
  const pixelsUnchanged = counts.identical === frames.length;
  const reason = pixelsUnchanged ? `all ${frames.length} frames are identical`
    : FRAME_STATUSES.filter(status => status !== 'identical' && counts[status] > 0).map(status => `${counts[status]} ${status}`).join(', ');
  return { pixelsUnchanged, reason, counts };
}

function frameRow(frame) {
  const share = frame.pixels ? `${(100 * frame.changedPixels / frame.pixels).toFixed(2)}%` : '';
  const detail = frame.status === 'failed' ? frame.error : frame.status === 'identical' ? '' : `${frame.changedPixels} px (${share}), largest step ${frame.maxDelta}`;
  return `| ${frame.name} | ${frame.status} | ${detail.replace(/\|/g, '/').replace(/\n/g, ' ')} |`;
}

/** Markdown for the job summary. */
export function summaryMarkdown({ base, head, size, backend, frames }) {
  const verdict = lookVerdict(frames);
  const heading = verdict.pixelsUnchanged ? 'Pixels unchanged' : 'Pixels changed or unproven';
  return [
    `### Look diff: ${heading}`,
    '',
    `${verdict.reason}. Branch ${head.slice(0, 9)} against merge base ${base.slice(0, 9)}, ${size.width}x${size.height}, ${backend} backend, both rendered on this runner.`,
    '',
    '| Frame | Status | Change |',
    '| --- | --- | --- |',
    ...frames.map(frameRow),
    '',
    verdict.pixelsUnchanged ? 'These scenes render the same, so the PR metadata bot clears the look hold of a maintainer pull request on its next run (hourly, or on any change to the pull request). A look feature none of them uses is not covered: add a scene to scripts/look-diff-scenes.mjs for it.'
      : 'The look hold stays. The `look-diff` artifact has base, branch and changed pixels side by side for each changed frame.',
  ].join('\n');
}
