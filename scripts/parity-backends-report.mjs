// The report half of `npm run parity:backends` (#4359): the verdict of one scene, the markdown table and the side-by-side
// picture. Pure, so tests pin it without a browser or a GPU.
import { encodePng } from './agent-icon-png.mjs';

/** A scene on WebGPU passes at a mean LDR FLIP error up to this value (CONTRIBUTING.md#webgpu-and-webgl2-stay-in-sync). */
export const FLIP_LIMIT = 0.02;

/** pass or fail for a scene both backends drew, `webgl2-only` for one the support check refused, `error` for one that failed. */
export function parityStatus({ error, supported, meanFlip }) {
  if (error) return 'error';
  if (!supported) return 'webgl2-only';
  return meanFlip <= FLIP_LIMIT ? 'pass' : 'fail';
}

function cell(text) {
  return String(text).replaceAll('|', '/');
}

/** The issue numbers the refusal reasons end with, such as "#4360, #4361". */
export function refusalIssues(reasons) {
  const numbers = new Set();
  for (const reason of reasons ?? []) for (const match of reason.matchAll(/\(#(\d+)\)/g)) numbers.add(Number(match[1]));
  return [...numbers].sort((a, b) => a - b).map(number => `#${number}`).join(', ');
}

/** One markdown table, a row per scene. */
export function parityTable(rows, { width, height }) {
  const lines = [
    `Mean LDR FLIP at ${width}x${height}, WebGL2 against WebGPU. A scene passes at ${FLIP_LIMIT} or less.`,
    '',
    '| Scene | On WebGPU | Mean FLIP | Result | WebGL2 only until |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const row of rows) {
    const flip = row.meanFlip === undefined ? '-' : row.meanFlip.toFixed(4);
    const why = row.error ? cell(row.error) : refusalIssues(row.reasons);
    lines.push(`| ${row.name} | ${row.supported ? 'yes' : 'no'} | ${flip} | ${row.status} | ${why} |`);
  }
  const counted = status => rows.filter(row => row.status === status).length;
  lines.push('', `${counted('pass')} pass, ${counted('fail')} fail, ${counted('webgl2-only')} WebGL2 only, ${counted('error')} error.`);
  lines.push('', 'Reasons a scene stays on WebGL2:');
  for (const row of rows.filter(entry => entry.status === 'webgl2-only')) lines.push(`- ${row.name}: ${[...new Set(row.reasons)].map(cell).join('; ')}`);
  return lines.join('\n');
}

/** WebGL2 | WebGPU | FLIP heat map, all the same size, as one PNG. Pictures are { width, height, data } RGBA. */
export function parityPanelsPng(webgl2, webgpu, heat) {
  const { width, height } = webgl2;
  const data = Buffer.alloc(width * 3 * height * 4);
  [webgl2, webgpu, heat].forEach((picture, panel) => {
    for (let row = 0; row < height; row++) {
      const source = Buffer.from(picture.data.buffer, picture.data.byteOffset + row * width * 4, width * 4);
      source.copy(data, (row * width * 3 + panel * width) * 4);
    }
  });
  return encodePng({ width: width * 3, height, data });
}
