import { referenceFrame } from './crucible-reference-image.mjs';

// Compare relative frame positions across aspect ratios. Low-frequency colour and
// edge distributions tolerate small shifts that would dominate a pixel diff.
export const SAMPLE_SIDE = 96;
const GRID = 6;
const TILE = SAMPLE_SIDE / GRID;
const COUNT = TILE * TILE;
const regions = ['top left', 'top', 'top right', 'left', 'centre', 'right', 'bottom left', 'bottom', 'bottom right'];

// A small Hough vote on the thumbnail distinguishes long receding edges
// from local texture. A diagonal is a clue, never a reason to flip the scene.
function diagonal(luma) {
  const edges = [];
  const n = SAMPLE_SIDE;
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      const i = y * n + x;
      const dx = 2 * (luma[i + 1] - luma[i - 1]) + luma[i + 1 - n] - luma[i - 1 - n] + luma[i + 1 + n] - luma[i - 1 + n];
      const dy = 2 * (luma[i + n] - luma[i - n]) + luma[i + n + 1] - luma[i - n + 1] + luma[i + n - 1] - luma[i - n - 1];
      const slope = -dx / dy;
      const strength = Math.hypot(dx, dy);
      if (strength < 50 || Math.abs(slope) < 0.16 || Math.abs(slope) > 1.6) continue;
      edges.push({ x, y, angle: Math.atan(slope), weight: Math.min(1, strength / 240) });
    }
  }
  const bins = new Float32Array(4 * n);
  function peak(sign) {
    let score = 0;
    for (let degrees = 12; degrees <= 56; degrees += 2) {
      const angle = sign * degrees * Math.PI / 180;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      bins.fill(0);
      for (const edge of edges) {
        if (Math.abs(angle - edge.angle) > 0.32) continue;
        bins[Math.round(2 * n + edge.y * cos - edge.x * sin)] += edge.weight;
      }
      for (let i = 1; i < bins.length - 1; i++) {
        score = Math.max(score, bins[i] + 0.55 * (bins[i - 1] + bins[i + 1]));
      }
    }
    return score;
  }
  const down = peak(1);
  const up = peak(-1);
  if (Math.max(down, up) < 40 || Math.max(down, up) < 1.4 * Math.min(down, up)) return null;
  return down > up ? 'down to the right' : 'up to the right';
}

function summarize(rgb) {
  if (rgb.length !== SAMPLE_SIDE * SAMPLE_SIDE * 3) throw new Error('Expected a 96 by 96 RGB sample.');
  const tiles = Array.from({ length: GRID ** 2 }, () => ({ r: 0, g: 0, b: 0, edge: 0, light: [] }));
  const luma = new Float32Array(SAMPLE_SIDE ** 2);
  let sumX = 0;
  let sumY = 0;
  let weight = 0;
  for (let i = 0; i < luma.length; i++) {
    const x = i % SAMPLE_SIDE;
    const y = Math.floor(i / SAMPLE_SIDE);
    const tile = tiles[Math.floor(y / TILE) * GRID + Math.floor(x / TILE)];
    const r = rgb[i * 3];
    const g = rgb[i * 3 + 1];
    const b = rgb[i * 3 + 2];
    tile.r += r / COUNT;
    tile.g += g / COUNT;
    tile.b += b / COUNT;
    const value = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luma[i] = value;
    tile.light.push(value);
    const edge = Math.hypot(x ? value - luma[i - 1] : 0, y ? value - luma[i - SAMPLE_SIDE] : 0);
    tile.edge += edge / COUNT;
    sumX += edge * x;
    sumY += edge * y;
    weight += edge;
  }
  for (const tile of tiles) {
    tile.light.sort((a, b) => a - b);
    tile.mid = tile.light[COUNT / 2];
    tile.span = tile.light[Math.floor(COUNT * 0.9)] - tile.light[Math.floor(COUNT * 0.1)];
  }
  const centre = weight > luma.length ? [sumX, sumY].map(v => Math.round(100 * v / weight / SAMPLE_SIDE)) : null;
  return { tiles, centre, diagonal: diagonal(luma) };
}

function group(tiles) {
  const averages = Array.from({ length: 9 }, () => ({ r: 0, g: 0, b: 0, mid: 0, span: 0, edge: 0 }));
  for (const [i, tile] of tiles.entries()) {
    const target = averages[Math.floor(i / (2 * GRID)) * 3 + Math.floor(i % GRID / 2)];
    for (const key of Object.keys(target)) target[key] += tile[key] / 4;
  }
  return averages;
}

function difference(a, b) {
  const colour = (Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b)) / 3;
  const edges = Math.min(255, Math.abs(a.edge - b.edge) * 4);
  return 0.4 * colour + 0.2 * Math.abs(a.mid - b.mid) + 0.2 * Math.abs(a.span - b.span) + 0.2 * edges;
}

function features(tile) {
  return ['r', 'g', 'b', 'mid', 'span'].map(key => Math.round(tile[key]));
}

export function referenceComparison(reference) {
  const target = summarize(reference);
  const areas = group(target.tiles);
  return rgb => {
    const render = summarize(rgb);
    const sum = render.tiles.reduce((total, tile, i) => total + difference(tile, target.tiles[i]), 0);
    const error = Math.round(100 * sum / render.tiles.length) / 100;
    const worst = group(render.tiles).map((tile, i) => ({
      region: regions[i], distance: difference(tile, areas[i]), current: features(tile), target: features(areas[i]),
    })).filter(area => area.distance > 3).sort((a, b) => b.distance - a.distance).slice(0, 2);
    const hints = ['Frame error ' + error + ' (lower is closer). Current to target.'];
    if (target.centre && render.centre) hints.push('Edge centre x,y % from top left ' + render.centre + ' to ' + target.centre + '.');
    if (worst.length) hints.push('Regional sRGB,median brightness,contrast range (0-255): ' +
      worst.map(area => area.region + ' ' + area.current + ' to ' + area.target).join('. '));
    const opposite = render.diagonal && target.diagonal && render.diagonal !== target.diagonal;
    const perspective = opposite ? 'Strong diagonals run ' + render.diagonal + ' in this render, ' + target.diagonal +
      ' in the reference. Check which way rows recede before changing distance. If reversed, orbit to the other side of the subject, keeping height and scale. Do not mirror the geometry.' : undefined;
    return { error, hints: hints.join(' '), ...(perspective && { perspective }) };
  };
}

// A blank, offline page only decodes local bytes. No model text or scene data runs as code.
async function sample(page, source) {
  return page.evaluate(async ({ data, mime, side }) => {
    const image = new Image();
    image.src = 'data:' + mime + ';base64,' + data;
    await image.decode();
    const canvas = new OffscreenCanvas(side, side);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.fillStyle = 'rgb(128,128,128)';
    context.fillRect(0, 0, side, side);
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, side, side);
    const rgba = context.getImageData(0, 0, side, side).data;
    return Array.from(rgba.filter((_, index) => index % 4 !== 3));
  }, { data: source.data, mime: source.media_type, side: SAMPLE_SIDE });
}

// One full-resolution proof for the final decision. The source PNGs remain untouched.
async function comparisonSheet(page, reference, images) {
  return page.evaluate(async ({ sources, frame }) => {
    const canvas = new OffscreenCanvas(frame.width * 2, frame.height * 2);
    const context = canvas.getContext('2d');
    context.fillStyle = 'rgb(32,32,32)';
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (const [index, source] of sources.entries()) {
      const image = new Image();
      image.src = 'data:' + source.media_type + ';base64,' + source.data;
      await image.decode();
      const scale = Math.min(frame.width / image.width, frame.height / image.height);
      const width = scale * image.width;
      const height = scale * image.height;
      context.drawImage(image, index % 2 * frame.width + (frame.width - width) / 2,
        Math.floor(index / 2) * frame.height + (frame.height - height) / 2, width, height);
    }
    const blob = await canvas.convertToBlob();
    const reader = new FileReader();
    return new Promise((resolve, reject) => {
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }, { frame: referenceFrame(reference), sources: [reference.source, ...images.map(image => ({ media_type: 'image/png', data: image.data }))] });
}

export async function createReferenceMeter(reference) {
  const { chromium } = await import('playwright-core');
  const args = ['--disable-accelerated-2d-canvas', '--disable-audio-output', '--enable-gpu', '--ignore-gpu-blocklist'];
  if (process.platform === 'win32') args.push('--use-angle=d3d11');
  const browser = await chromium.launch({ args, headless: true, timeout: 15000,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }) });
  try {
    const page = await browser.newPage({ offline: true });
    const compare = referenceComparison(await sample(page, reference.source));
    return {
      async measure(image) {
        return compare(await sample(page, { media_type: 'image/png', data: image.data }));
      },
      sheet: images => comparisonSheet(page, reference, images),
      close: () => browser.close(),
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}