import { projectToScreen } from './camera.js';
import { FILM_OVERLAY_DEFAULT_SIZE } from './film-overlays.js';

// Structured Canvas2D overlay composer and deterministic layout QA audit.
// Draws kinetic titles, SRT/VTT captions, 3D-tracked pin callouts, and 2D device media cards without HTML strings.
// Two input shapes reach the layout. A timeline overlay (src/film-overlays.js, the one spec of the film timeline) carries a
// sampled `opacity` and sizes in fractions of the frame height. The older overlay shape (`end`, `anchor`, `point3d`, a style
// name) stays readable so existing callers draw as before; the timeline standard itself accepts only the first.

export const OVERLAY_TYPES = Object.freeze(['title', 'caption', 'callout', 'frame2d']);
// Text under this many pixels tall does not read in a video frame, so the audit flags it.
export const MINIMUM_READABLE_FONT_PX = 14;
const SUBTITLE_SIZE_RATIO = 0.55;
const LEGACY_DARK_FILL = 'rgba(17, 17, 20, 0.86)';
const FONT_WEIGHT_VALUES = Object.freeze({ regular: 400, bold: 700 });
const DEFAULT_WEIGHT = Object.freeze({ title: 'bold', caption: 'regular', callout: 'regular' });
const NEAR_CLIP_W = 1e-6;
export const DEFAULT_SAFE_MARGIN_RATIO = 0.05;
const CARD_CORNER_RADIUS_PX = 6;
const DEVICE_FRAME_RADIUS_PX = 10;

function clamp(value, lower, upper) {
  return Math.max(lower, Math.min(upper, value));
}

function easeOutCubic(value) {
  const clamped = clamp(value, 0, 1);
  return 1 - (1 - clamped) ** 3;
}

function boxesIntersect(first, second, gap = 6) {
  return !(
    first.x + first.width + gap <= second.x
    || second.x + second.width + gap <= first.x
    || first.y + first.height + gap <= second.y
    || second.y + second.height + gap <= first.y
  );
}

export const DEFAULT_CALLOUT_COLOR = '#fc9132';
export const OVERLAY_MEDIA_FITS = Object.freeze(['cover', 'contain']);

function estimatedTextMeasurer(fontPx, widthRatio) {
  return text => String(text).length * fontPx * widthRatio;
}

// Layout with no 2D context (agents, tests, node) has no glyph metrics, so it falls back to a per-character width
// estimate. Both paths wrap by pixel width through the same measurer, so only the width source differs: painting
// with a context (paintOverlayShot, or the `context` option) uses the real font widths.
function textMeasurer(measureText, fontPx, weight, fallbackWidthRatio) {
  if (typeof measureText !== 'function') return estimatedTextMeasurer(fontPx, fallbackWidthRatio);
  return text => measureText(String(text), fontPx, weight);
}

/**
 * Builds the `measureText` option of evaluateOverlayLayers from a 2D context, so boxes and line breaks follow
 * the real glyph widths of `fontFamily` instead of a per-character estimate.
 */
export function createContextTextMeasurer(context, fontFamily = '"Inter", system-ui, sans-serif') {
  return (text, fontPx, weight) => {
    context.font = `${weight} ${fontPx}px ${fontFamily}`;
    return context.measureText(text).width;
  };
}

const graphemeSegmenter = typeof Intl?.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

// The letters of a word as a reader sees them: a base letter stays with its combining accents. Without Intl.Segmenter the
// fallback keeps combining marks (and joiners and variation selectors) with the code point before them.
const COMBINING_CONTINUATION = /^[\p{M}‍︎️]$/u;
function graphemesOf(word) {
  if (graphemeSegmenter) return Array.from(graphemeSegmenter.segment(word), part => part.segment);
  const graphemes = [];
  for (const codePoint of Array.from(word)) {
    if (graphemes.length > 0 && COMBINING_CONTINUATION.test(codePoint)) graphemes[graphemes.length - 1] += codePoint;
    else graphemes.push(codePoint);
  }
  return graphemes;
}

// A word wider than a whole line is cut by letters (grapheme clusters), each piece as long as still fits, so no line is wider than
// its budget; one letter is the least a line can hold, so a single letter wider than the budget stays whole.
function breakWord(word, fitsOnLine) {
  const pieces = [];
  let current = '';
  for (const character of graphemesOf(word)) {
    if (current && !fitsOnLine(current + character)) {
      pieces.push(current);
      current = character;
    } else {
      current += character;
    }
  }
  pieces.push(current);
  return pieces;
}

// Starts a line with `word`; the last piece of a broken word stays open so the next word can follow it.
function openLine(word, fitsOnLine, lines) {
  if (fitsOnLine(word)) return word;
  const pieces = breakWord(word, fitsOnLine);
  lines.push(...pieces.slice(0, -1));
  return pieces.at(-1);
}

function wrapLines(text, fitsOnLine) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines = [];
  let current = openLine(words[0], fitsOnLine, lines);
  for (let index = 1; index < words.length; index++) {
    const next = words[index];
    if (fitsOnLine(`${current} ${next}`)) {
      current += ` ${next}`;
    } else {
      lines.push(current);
      current = openLine(next, fitsOnLine, lines);
    }
  }
  lines.push(current);
  return lines;
}

function boxForAnchor(anchor, boxWidth, boxHeight, width, height, marginX, marginY) {
  const horizontal = anchor.endsWith('right')
    ? width - marginX - boxWidth
    : anchor.endsWith('center')
      ? (width - boxWidth) / 2
      : marginX;
  const vertical = anchor.startsWith('bottom')
    ? height - marginY - boxHeight
    : anchor.startsWith('middle')
      ? (height - boxHeight) / 2
      : marginY;
  return { x: Math.round(horizontal), y: Math.round(vertical), width: Math.round(boxWidth), height: Math.round(boxHeight) };
}

function lineFits(measure, maxWidthPx) {
  return candidate => measure(candidate) <= maxWidthPx;
}

function evaluateTitleOverlay(layer, shotTime, { width, height, safeMarginRatio, measureText }) {
  const start = Number(layer.start ?? 0);
  const end = Number(layer.end ?? 999);
  if (shotTime < start || shotTime > end) return null;
  const marginX = Math.round(width * safeMarginRatio);
  const marginY = Math.round(height * safeMarginRatio);
  const scaleFactor = clamp(Math.min(width, height) / 720, 0.72, 1.45);
  const maxWidth = Math.min(width - marginX * 2, Math.round(width * (layer.maxWidthRatio ?? 0.56)));
  const titleFontPx = Math.round(28 * scaleFactor);
  const subtitleFontPx = Math.round(16 * scaleFactor);
  const paddingX = Math.round(18 * scaleFactor);
  const paddingY = Math.round(14 * scaleFactor);
  const textBudget = maxWidth - paddingX * 2;
  const measureTitle = textMeasurer(measureText, titleFontPx, 600, 0.52);
  const measureSubtitle = textMeasurer(measureText, subtitleFontPx, 400, 0.52);
  const titleLines = wrapLines(layer.text, lineFits(measureTitle, textBudget));
  const subtitleLines = layer.subtitle ? wrapLines(layer.subtitle, lineFits(measureSubtitle, textBudget)) : [];
  const lineHeightTitle = Math.round(titleFontPx * 1.22);
  const lineHeightSub = Math.round(subtitleFontPx * 1.35);
  const subtitleGap = 8;
  const boxHeight = paddingY * 2 + titleLines.length * lineHeightTitle + (subtitleLines.length ? subtitleGap + subtitleLines.length * lineHeightSub : 0);
  const box = boxForAnchor(layer.anchor ?? 'top-left', maxWidth, boxHeight, width, height, marginX, marginY);
  const reveal = easeOutCubic((shotTime - start) / 0.24);
  const fadeOut = end < 990 ? clamp((end - shotTime) / 0.18, 0, 1) : 1;
  return {
    id: layer.id,
    type: 'title',
    style: layer.style ?? 'glass',
    opacity: clamp(reveal * fadeOut, 0, 1),
    liftPx: Math.round((1 - reveal) * 10),
    box,
    titleLines,
    subtitleLines,
    titleFontPx,
    subtitleFontPx,
    lineHeightTitle,
    lineHeightSub,
    subtitleGap,
    paddingX,
    paddingY,
  };
}

function resolveCalloutColor(color) {
  if (color === undefined) return DEFAULT_CALLOUT_COLOR;
  if (typeof color !== 'string' || color.trim() === '') {
    throw new RangeError('Callout color must be a non-empty CSS color string, such as "#fc9132".');
  }
  return color;
}

function resolveMediaFit(fit) {
  if (fit === undefined) return 'cover';
  if (!OVERLAY_MEDIA_FITS.includes(fit)) {
    throw new RangeError(`frame2d fit must be one of ${OVERLAY_MEDIA_FITS.join(', ')}; got ${JSON.stringify(fit)}.`);
  }
  return fit;
}

function evaluateCalloutOverlay(layer, shotTime, { width, height, safeMarginRatio, camera, world, measureText }) {
  const start = Number(layer.start ?? 0);
  const end = Number(layer.end ?? 999);
  if (shotTime < start || shotTime > end) return null;
  let screenPoint = { x: width * 0.5, y: height * 0.5, inFront: true };
  if (camera && Array.isArray(layer.point3d) && layer.point3d.length === 3) {
    try {
      screenPoint = projectToScreen(camera, layer.point3d, width, height, { world });
    } catch {
      return null;
    }
  }
  if (!screenPoint.inFront) return null;
  const marginX = Math.round(width * safeMarginRatio);
  const marginY = Math.round(height * safeMarginRatio);
  const scaleFactor = clamp(Math.min(width, height) / 720, 0.72, 1.45);
  const fontPx = Math.round(15 * scaleFactor);
  const paddingX = Math.round(12 * scaleFactor);
  const paddingY = Math.round(8 * scaleFactor);
  const measureCallout = textMeasurer(measureText, fontPx, 500, 0.56);
  const textWidth = Math.min(Math.round(width * 0.36), Math.max(120, Math.round(measureCallout(layer.text ?? '') + paddingX * 2)));
  const lineHeight = fontPx * 1.4;
  const boxHeight = Math.round(lineHeight + paddingY * 2);
  const offsetRight = screenPoint.x < width * 0.62;
  const offsetDown = screenPoint.y > height * 0.32;
  const rawX = offsetRight ? screenPoint.x + 36 * scaleFactor : screenPoint.x - 36 * scaleFactor - textWidth;
  const rawY = offsetDown ? screenPoint.y - 34 * scaleFactor - boxHeight : screenPoint.y + 26 * scaleFactor;
  const box = {
    x: Math.round(clamp(rawX, marginX, width - marginX - textWidth)),
    y: Math.round(clamp(rawY, marginY, height - marginY - boxHeight)),
    width: textWidth,
    height: boxHeight,
  };
  const opacity = easeOutCubic((shotTime - start) / 0.2);
  return {
    id: layer.id,
    type: 'callout',
    color: resolveCalloutColor(layer.color),
    opacity,
    anchorScreen: { x: Math.round(screenPoint.x), y: Math.round(screenPoint.y) },
    box,
    text: String(layer.text ?? ''),
    fontPx,
    lineHeight,
    paddingX,
    paddingY,
  };
}

function evaluateFrame2dOverlay(layer, shotTime, { width, height }) {
  const start = Number(layer.start ?? 0);
  const end = Number(layer.end ?? 999);
  if (shotTime < start || shotTime > end) return null;
  return {
    id: layer.id,
    type: 'frame2d',
    slotId: layer.slotId ?? layer.id,
    bezel: layer.bezel ?? 'minimal',
    fit: resolveMediaFit(layer.fit),
    placeholderTitle: layer.placeholderTitle ?? 'Drop media clip',
    placeholderHint: layer.placeholderHint ?? 'MP4, WebM, or PNG',
    opacity: easeOutCubic((shotTime - start) / 0.2),
    box: {
      x: Math.round((layer.x ?? 0.14) * width),
      y: Math.round((layer.y ?? 0.14) * height),
      width: Math.round((layer.widthRatio ?? 0.72) * width),
      height: Math.round((layer.heightRatio ?? 0.72) * height),
    },
  };
}

function evaluateCaptionOverlay(captionText, { width, height, safeMarginRatio, measureText }) {
  const trimmed = String(captionText ?? '').trim();
  if (!trimmed) return null;
  const marginX = Math.round(width * safeMarginRatio);
  const marginY = Math.round(height * safeMarginRatio);
  const scaleFactor = clamp(Math.min(width, height) / 720, 0.75, 1.45);
  const fontPx = Math.round(18 * scaleFactor);
  const maxWidth = Math.min(width - marginX * 2, Math.round(width * 0.76));
  const measureCaption = textMeasurer(measureText, fontPx, 500, 0.54);
  const lines = wrapLines(trimmed, lineFits(measureCaption, maxWidth - 28));
  const lineHeight = Math.round(fontPx * 1.35);
  const boxHeight = Math.round(18 * scaleFactor + lines.length * lineHeight);
  const boxWidth = Math.min(maxWidth, Math.max(180, Math.ceil(Math.max(...lines.map(measureCaption))) + 32));
  return {
    id: 'active-subtitle',
    type: 'caption',
    opacity: 1,
    lines,
    fontPx,
    lineHeight,
    box: {
      x: Math.round((width - boxWidth) / 2),
      y: height - marginY - boxHeight,
      width: Math.round(boxWidth),
      height: Math.round(boxHeight),
    },
  };
}

/** Projects a world point with a column-major view-projection matrix to pixels (y down); `inFront` is false behind the camera. */
export function projectWithViewProjection(viewProjection, point, width, height) {
  const [x, y, z] = point;
  const clipX = viewProjection[0] * x + viewProjection[4] * y + viewProjection[8] * z + viewProjection[12];
  const clipY = viewProjection[1] * x + viewProjection[5] * y + viewProjection[9] * z + viewProjection[13];
  const clipZ = viewProjection[2] * x + viewProjection[6] * y + viewProjection[10] * z + viewProjection[14];
  const clipW = viewProjection[3] * x + viewProjection[7] * y + viewProjection[11] * z + viewProjection[15];
  if (!(clipW > NEAR_CLIP_W)) return { x: 0, y: 0, inFront: false };
  // An orthographic matrix keeps clipW at 1 behind the camera too, so depth decides there: past the near plane is behind it.
  const orthographic = viewProjection[3] === 0 && viewProjection[7] === 0 && viewProjection[11] === 0;
  if (orthographic && clipZ < -clipW) return { x: 0, y: 0, inFront: false };
  return { x: (clipX / clipW * 0.5 + 0.5) * width, y: (0.5 - clipY / clipW * 0.5) * height, inFront: true };
}

function isTimelineLayer(layer) {
  return Number.isFinite(layer.opacity) && layer.duration !== undefined;
}

function hexToRgba(hex, alpha) {
  const channels = [1, 3, 5].map(offset => Number.parseInt(hex.slice(offset, offset + 2), 16));
  return `rgba(${channels.join(', ')}, ${alpha})`;
}

// A background of "none" is no box; a missing background is the dark box a caption and a callout have always had, and no box for a title.
function timelineFill(background, type) {
  if (background === 'none') return null;
  if (background) return hexToRgba(background.color, background.opacity);
  return type === 'title' ? null : LEGACY_DARK_FILL;
}

function timelineTextStyle(layer) {
  const style = layer.style ?? {};
  const weight = FONT_WEIGHT_VALUES[style.weight ?? DEFAULT_WEIGHT[layer.type]];
  return { weight, textColor: style.color ?? '#ffffff', fill: timelineFill(style.background, layer.type), align: style.align ?? (layer.type === 'callout' ? 'left' : 'center') };
}

function widestLine(lines, measure) {
  return Math.max(0, ...lines.map(measure));
}

function timelineTextBox(placement, position, boxWidth, boxHeight, { width, height, marginX, marginY }) {
  if (position) {
    return { x: Math.round(position[0] * width - boxWidth / 2), y: Math.round(position[1] * height - boxHeight / 2), width: Math.round(boxWidth), height: Math.round(boxHeight) };
  }
  return boxForAnchor(`${placement === 'top' ? 'top' : placement === 'center' ? 'middle' : 'bottom'}-center`, boxWidth, boxHeight, width, height, marginX, marginY);
}

function evaluateTimelineText(layer, { width, height, safeMarginRatio, measureText }) {
  const marginX = Math.round(width * safeMarginRatio);
  const marginY = Math.round(height * safeMarginRatio);
  const primaryFontPx = Math.max(1, Math.round((layer.style?.size ?? FILM_OVERLAY_DEFAULT_SIZE[layer.type]) * height));
  const subtitleFontPx = Math.max(1, Math.round(primaryFontPx * SUBTITLE_SIZE_RATIO));
  const { weight, textColor, fill, align } = timelineTextStyle(layer);
  const paddingX = Math.round(primaryFontPx * 0.6);
  const paddingY = Math.round(primaryFontPx * 0.35);
  const maxBoxWidth = Math.min(width - marginX * 2, Math.round(width * 0.9));
  const textBudget = maxBoxWidth - paddingX * 2;
  const measurePrimary = textMeasurer(measureText, primaryFontPx, weight, 0.55);
  const measureSubtitle = textMeasurer(measureText, subtitleFontPx, 400, 0.55);
  const lines = wrapLines(layer.text, lineFits(measurePrimary, textBudget));
  const subtitleLines = layer.subtitle ? wrapLines(layer.subtitle, lineFits(measureSubtitle, textBudget)) : [];
  const lineHeight = Math.round(primaryFontPx * 1.25);
  const subtitleLineHeight = Math.round(subtitleFontPx * 1.3);
  const subtitleGap = subtitleLines.length > 0 ? Math.round(primaryFontPx * 0.25) : 0;
  const blocks = [{ lines, fontPx: primaryFontPx, lineHeight, weight, color: textColor, gap: 0 }];
  if (subtitleLines.length > 0) blocks.push({ lines: subtitleLines, fontPx: subtitleFontPx, lineHeight: subtitleLineHeight, weight: 400, color: hexToRgba(textColor, 0.82), gap: subtitleGap });
  const boxWidth = Math.min(maxBoxWidth, Math.ceil(Math.max(widestLine(lines, measurePrimary), widestLine(subtitleLines, measureSubtitle))) + paddingX * 2);
  const boxHeight = paddingY * 2 + lines.length * lineHeight + (subtitleLines.length > 0 ? subtitleGap + subtitleLines.length * subtitleLineHeight : 0);
  const box = timelineTextBox(layer.placement ?? (layer.type === 'title' ? 'center' : 'bottom'), layer.position, boxWidth, boxHeight, { width, height, marginX, marginY });
  return {
    id: layer.id, type: layer.type, timeline: true, opacity: layer.opacity, box, blocks, paddingX, paddingY, fill, align,
    fontPx: primaryFontPx, ...(subtitleLines.length > 0 ? { subtitleFontPx } : {}),
  };
}

function evaluateTimelineCallout(layer, { width, height, safeMarginRatio, camera, world, measureText, projectTarget }) {
  let screenPoint = null;
  if (projectTarget) screenPoint = projectTarget(layer.target);
  else if (camera && Array.isArray(layer.target)) screenPoint = projectToScreen(camera, layer.target, width, height, { world });
  if (!screenPoint?.inFront) return null;
  const marginX = Math.round(width * safeMarginRatio);
  const marginY = Math.round(height * safeMarginRatio);
  const fontPx = Math.max(1, Math.round((layer.style?.size ?? FILM_OVERLAY_DEFAULT_SIZE.callout) * height));
  const scaleFactor = fontPx / 15;
  const { weight, textColor, fill, align } = timelineTextStyle(layer);
  const paddingX = Math.round(fontPx * 0.8);
  const paddingY = Math.round(fontPx * 0.5);
  const measure = textMeasurer(measureText, fontPx, weight, 0.56);
  const maxBoxWidth = Math.round(width * 0.36);
  const lines = wrapLines(layer.text, lineFits(measure, maxBoxWidth - paddingX * 2));
  const lineHeight = Math.round(fontPx * 1.3);
  const boxWidth = Math.min(maxBoxWidth, Math.ceil(widestLine(lines, measure)) + paddingX * 2);
  const boxHeight = lines.length * lineHeight + paddingY * 2;
  const offsetRight = screenPoint.x < width * 0.62;
  const offsetDown = screenPoint.y > height * 0.32;
  const rawX = offsetRight ? screenPoint.x + 36 * scaleFactor : screenPoint.x - 36 * scaleFactor - boxWidth;
  const rawY = offsetDown ? screenPoint.y - 34 * scaleFactor - boxHeight : screenPoint.y + 26 * scaleFactor;
  const box = { x: Math.round(clamp(rawX, marginX, width - marginX - boxWidth)), y: Math.round(clamp(rawY, marginY, height - marginY - boxHeight)), width: boxWidth, height: boxHeight };
  return {
    id: layer.id, type: 'callout', timeline: true, opacity: layer.opacity, box, fontPx, paddingX, paddingY, fill, align,
    color: layer.lineColor ?? DEFAULT_CALLOUT_COLOR, anchorScreen: { x: Math.round(screenPoint.x), y: Math.round(screenPoint.y) },
    blocks: [{ lines, fontPx, lineHeight, weight, color: textColor, gap: 0 }],
  };
}

export function evaluateOverlayLayers(shot, shotTime, {
  width = 1280,
  height = 720,
  safeMarginRatio = DEFAULT_SAFE_MARGIN_RATIO,
  camera = null,
  world = true,
  activeCaptionText = '',
  measureText = null,
  context = null,
  fontFamily,
  projectTarget = null,
} = {}) {
  const measure = measureText ?? (context ? createContextTextMeasurer(context, fontFamily) : null);
  const evaluated = [];
  for (const layer of shot?.overlays ?? []) {
    if (isTimelineLayer(layer) && layer.type !== 'frame2d') {
      const options = { width, height, safeMarginRatio, camera, world, measureText: measure, projectTarget };
      const item = layer.type === 'callout' ? evaluateTimelineCallout(layer, options) : evaluateTimelineText(layer, options);
      if (item) evaluated.push(item);
    } else if (layer.type === 'title') {
      const card = evaluateTitleOverlay(layer, shotTime, { width, height, safeMarginRatio, measureText: measure });
      if (card) evaluated.push(card);
    } else if (layer.type === 'callout') {
      const pin = evaluateCalloutOverlay(layer, shotTime, { width, height, safeMarginRatio, camera, world, measureText: measure });
      if (pin) evaluated.push(pin);
    } else if (layer.type === 'frame2d') {
      const frame = evaluateFrame2dOverlay(layer, shotTime, { width, height });
      if (frame) evaluated.push(frame);
    }
  }
  if (activeCaptionText) {
    const caption = evaluateCaptionOverlay(activeCaptionText, { width, height, safeMarginRatio, measureText: measure });
    if (caption) evaluated.push(caption);
  }
  return evaluated;
}

function contractFinding(code, severity, layerId, message, fix, details = {}) {
  return { code, ...details, id: code, severity, message, where: layerId, fix };
}

function smallestFontPx(item) {
  // A legacy title always carries a subtitle size, drawn only when it has subtitle lines.
  const subtitleFontPx = item.subtitleLines?.length === 0 ? undefined : item.subtitleFontPx;
  return Math.min(...[item.fontPx, item.titleFontPx, subtitleFontPx].filter(Number.isFinite));
}

function boxLeavesFrame(box, width, height) {
  return box.x < 0 || box.y < 0 || box.x + box.width > width || box.y + box.height > height;
}

function boxLeavesSafeZone(box, width, height, marginX, marginY) {
  return box.x < marginX - 1 || box.y < marginY - 1 || box.x + box.width > width - marginX + 1 || box.y + box.height > height - marginY + 1;
}

/**
 * Layout findings for evaluated layers. `ok`, the counts and `findings[].code` keep their old meaning; every finding also
 * follows the finding contract (id, severity, message, where, fix, src/finding-contract.js). Messages carry no pixel values,
 * so a moving overlay repeats one finding instead of a new one per frame.
 */
export function auditOverlayLayout(evaluatedLayers, {
  width = 1280,
  height = 720,
  safeMarginRatio = DEFAULT_SAFE_MARGIN_RATIO,
  subjectBounds2d = null,
} = {}) {
  const textLayers = (evaluatedLayers ?? []).filter(item => item.type !== 'frame2d' && item.box);
  const findings = [];
  const marginX = width * safeMarginRatio;
  const marginY = height * safeMarginRatio;
  let overlapCount = 0;
  let outOfSafeZoneCount = 0;
  let subjectCollisionCount = 0;
  let tooSmallCount = 0;

  for (let i = 0; i < textLayers.length; i++) {
    const current = textLayers[i];
    const box = current.box;
    if (boxLeavesFrame(box, width, height)) {
      outOfSafeZoneCount++;
      findings.push(contractFinding('text-out-of-frame', 'error', current.id, `Overlay ${current.id} reaches outside the frame, so its text is cut off.`, 'Shorten the text, lower style.size, or move it with placement or position.', { layerId: current.id, box }));
    } else if (boxLeavesSafeZone(box, width, height, marginX, marginY)) {
      outOfSafeZoneCount++;
      findings.push(contractFinding('safe-zone-clip', 'warning', current.id, `Overlay ${current.id} sits inside the safe margin of the frame, where a screen may crop it.`, 'Move it inward with placement or position, or lower style.size.', { layerId: current.id, box }));
    }
    if (smallestFontPx(current) < MINIMUM_READABLE_FONT_PX) {
      tooSmallCount++;
      findings.push(contractFinding('text-too-small', 'warning', current.id, `Overlay ${current.id} text is under ${MINIMUM_READABLE_FONT_PX} px tall at this frame size, which does not read in video.`, `Raise style.size so the text is at least ${MINIMUM_READABLE_FONT_PX} px tall, or render a larger frame.`, { layerId: current.id }));
    }
    if (subjectBounds2d && current.type !== 'callout' && boxesIntersect(box, subjectBounds2d, 0)) {
      subjectCollisionCount++;
      findings.push(contractFinding('subject-overlap', 'warning', current.id, `Overlay ${current.id} covers the subject.`, 'Move the text with placement or position.', { layerId: current.id, box, subjectBounds2d }));
    }
    for (let j = i + 1; j < textLayers.length; j++) {
      if (boxesIntersect(box, textLayers[j].box)) {
        overlapCount++;
        findings.push(contractFinding('text-overlap', 'warning', current.id, `Overlays ${current.id} and ${textLayers[j].id} overlap on screen.`, 'Give them different placement or position, or show them at different times.', { firstId: current.id, secondId: textLayers[j].id }));
      }
    }
  }
  return {
    ok: findings.length === 0,
    overlapCount,
    outOfSafeZoneCount,
    subjectCollisionCount,
    tooSmallCount,
    findings,
  };
}

function drawRoundedRectPath(context, x, y, width, height, radius) {
  const safeRadius = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + safeRadius, y);
  context.lineTo(x + width - safeRadius, y);
  context.arcTo(x + width, y, x + width, y + safeRadius, safeRadius);
  context.lineTo(x + width, y + height - safeRadius);
  context.arcTo(x + width, y + height, x + width - safeRadius, y + height, safeRadius);
  context.lineTo(x + safeRadius, y + height);
  context.arcTo(x, y + height, x, y + height - safeRadius, safeRadius);
  context.lineTo(x, y + safeRadius);
  context.arcTo(x, y, x + safeRadius, y, safeRadius);
  context.closePath();
}

function mediaNaturalSize(media) {
  const naturalWidth = media.videoWidth || media.naturalWidth || media.width || 0;
  const naturalHeight = media.videoHeight || media.naturalHeight || media.height || 0;
  return { naturalWidth, naturalHeight };
}

/** Source and destination rectangles that place media in a box with CSS object-fit semantics. */
export function fitMediaRects(media, box, fit = 'cover') {
  const { naturalWidth, naturalHeight } = mediaNaturalSize(media);
  if (!(naturalWidth > 0 && naturalHeight > 0)) return null;
  const scale = fit === 'contain'
    ? Math.min(box.width / naturalWidth, box.height / naturalHeight)
    : Math.max(box.width / naturalWidth, box.height / naturalHeight);
  const drawnWidth = naturalWidth * scale;
  const drawnHeight = naturalHeight * scale;
  if (fit === 'contain') {
    return {
      source: { x: 0, y: 0, width: naturalWidth, height: naturalHeight },
      destination: { x: box.x + (box.width - drawnWidth) / 2, y: box.y + (box.height - drawnHeight) / 2, width: drawnWidth, height: drawnHeight },
    };
  }
  const sourceWidth = box.width / scale;
  const sourceHeight = box.height / scale;
  return {
    source: { x: (naturalWidth - sourceWidth) / 2, y: (naturalHeight - sourceHeight) / 2, width: sourceWidth, height: sourceHeight },
    destination: { x: box.x, y: box.y, width: box.width, height: box.height },
  };
}

function drawFittedMedia(context, media, box, fit) {
  const rects = fitMediaRects(media, box, fit);
  if (!rects) {
    context.drawImage(media, box.x, box.y, box.width, box.height);
    return;
  }
  const { source, destination } = rects;
  context.drawImage(media, source.x, source.y, source.width, source.height, destination.x, destination.y, destination.width, destination.height);
}

function paintCalloutLine(context, item) {
  const box = item.box;
  const elbowX = clamp(item.anchorScreen.x, box.x, box.x + box.width);
  const elbowY = box.y < item.anchorScreen.y ? box.y + box.height : box.y;
  context.strokeStyle = item.color;
  context.lineWidth = Math.max(2, item.fontPx * 0.12);
  context.beginPath();
  context.moveTo(item.anchorScreen.x, item.anchorScreen.y);
  context.lineTo(elbowX, elbowY);
  context.stroke();
  context.fillStyle = item.color;
  context.beginPath();
  context.arc(item.anchorScreen.x, item.anchorScreen.y, Math.max(5, item.fontPx * 0.3), 0, Math.PI * 2);
  context.fill();
}

// 'H' is the reference capital: a label with and without descenders then shares one baseline. Contexts that cannot
// measure glyph bounds (node tests with a fake context) get the ratio most sans-serif capitals sit at.
const CAP_HEIGHT_FALLBACK_RATIO = 0.72;

function capHeightPx(context, fontPx) {
  const ascent = context.measureText?.('H')?.actualBoundingBoxAscent;
  return Number.isFinite(ascent) && ascent > 0 ? ascent : fontPx * CAP_HEIGHT_FALLBACK_RATIO;
}

// Paints stacked text blocks so the capitals of the first line and the last line sit the same distance from the top and
// the bottom of `box`. Each line sits in a slot of its own lineHeight with its cap band in the middle of that slot, so
// a box sized as padding + lines * lineHeight + padding is centred without moving or resizing the box.
function paintCentredTextStack(context, box, blocks, textX, fontFamily) {
  const stackHeight = blocks.reduce((sum, block) => sum + block.gap + block.lines.length * block.lineHeight, 0);
  const capHeights = blocks.map(block => {
    context.font = `${block.weight} ${block.fontPx}px ${fontFamily}`;
    return capHeightPx(context, block.fontPx);
  });
  const last = blocks.length - 1;
  const firstSlack = (blocks[0].lineHeight - capHeights[0]) / 2;
  const lastSlack = (blocks[last].lineHeight - capHeights[last]) / 2;
  let slotTop = box.y + (box.height - stackHeight) / 2 + (lastSlack - firstSlack) / 2;
  context.textBaseline = 'alphabetic';
  blocks.forEach((block, blockIndex) => {
    slotTop += block.gap;
    context.font = `${block.weight} ${block.fontPx}px ${fontFamily}`;
    context.fillStyle = block.color;
    for (const line of block.lines) {
      context.fillText(line, textX, Math.round(slotTop + block.lineHeight / 2 + capHeights[blockIndex] / 2));
      slotTop += block.lineHeight;
    }
  });
}

// The empty media slot's two lines, centred as a pair in the dashed drop area below the slot's top bar.
function placeholderBlocks(item) {
  return [
    { lines: [item.placeholderTitle], fontPx: 18, lineHeight: 24, weight: 600, color: '#ffffff', gap: 0 },
    { lines: [item.placeholderHint], fontPx: 13, lineHeight: 18, weight: 400, color: 'rgba(255, 255, 255, 0.65)', gap: 2 },
  ];
}

function paintTimelineItem(context, item, fontFamily) {
  const { box } = item;
  if (item.type === 'callout') paintCalloutLine(context, item);
  if (item.fill) {
    drawRoundedRectPath(context, box.x, box.y, box.width, box.height, CARD_CORNER_RADIUS_PX);
    context.fillStyle = item.fill;
    context.fill();
  } else {
    // Text on a bare frame keeps a soft shadow so it reads over a bright or busy picture.
    context.shadowColor = 'rgba(0, 0, 0, 0.6)';
    context.shadowBlur = item.fontPx * 0.3;
    context.shadowOffsetY = item.fontPx * 0.05;
  }
  const textX = item.align === 'left' ? box.x + item.paddingX : item.align === 'right' ? box.x + box.width - item.paddingX : box.x + box.width / 2;
  context.textAlign = item.align;
  paintCentredTextStack(context, box, item.blocks, textX, fontFamily);
}

export function paintOverlayFrame(context, evaluatedLayers, {
  width = 1280,
  height = 720,
  mediaLookup = () => null,
  fontFamily = '"Inter", system-ui, sans-serif',
} = {}) {
  context.save();
  context.clearRect(0, 0, width, height);

  for (const item of evaluatedLayers ?? []) {
    context.save();
    context.globalAlpha = clamp(item.opacity ?? 1, 0, 1);

    if (item.timeline) {
      paintTimelineItem(context, item, fontFamily);
    } else if (item.type === 'frame2d') {
      const { x, y, width: boxW, height: boxH } = item.box;
      const topChrome = item.bezel === 'browser' ? 28 : 0;
      drawRoundedRectPath(context, x, y, boxW, boxH, DEVICE_FRAME_RADIUS_PX);
      context.fillStyle = '#18181c';
      context.fill();
      context.lineWidth = 1.5;
      context.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      context.stroke();
      if (topChrome > 0) {
        context.fillStyle = 'rgba(255, 255, 255, 0.06)';
        context.fillRect(x + 1, y + 1, boxW - 2, topChrome);
      }
      const media = mediaLookup(item.slotId);
      const innerY = y + topChrome + 6;
      const innerH = Math.max(16, boxH - topChrome - 12);
      const innerX = x + 6;
      const innerW = Math.max(16, boxW - 12);
      if (media) {
        context.save();
        drawRoundedRectPath(context, innerX, innerY, innerW, innerH, CARD_CORNER_RADIUS_PX);
        context.clip();
        drawFittedMedia(context, media, { x: innerX, y: innerY, width: innerW, height: innerH }, item.fit);
        context.restore();
      } else {
        drawRoundedRectPath(context, innerX, innerY, innerW, innerH, CARD_CORNER_RADIUS_PX);
        context.setLineDash([6, 6]);
        context.strokeStyle = 'rgba(255, 255, 255, 0.28)';
        context.stroke();
        context.setLineDash([]);
        context.textAlign = 'center';
        const dropArea = { x: innerX, y: innerY, width: innerW, height: innerH };
        paintCentredTextStack(context, dropArea, placeholderBlocks(item), innerX + innerW / 2, fontFamily);
      }
    } else if (item.type === 'title') {
      const box = item.box;
      const liftedY = box.y + (item.liftPx ?? 0);
      drawRoundedRectPath(context, box.x, liftedY, box.width, box.height, CARD_CORNER_RADIUS_PX);
      context.fillStyle = item.style === 'contrast' ? 'rgba(255, 255, 255, 0.92)' : 'rgba(17, 17, 20, 0.78)';
      context.fill();
      context.lineWidth = 1;
      context.strokeStyle = item.style === 'contrast' ? 'rgba(13, 13, 13, 0.14)' : 'rgba(255, 255, 255, 0.18)';
      context.stroke();
      const primaryColor = item.style === 'contrast' ? '#0d0d0d' : '#ffffff';
      const secondaryColor = item.style === 'contrast' ? 'rgba(13, 13, 13, 0.72)' : 'rgba(255, 255, 255, 0.78)';
      const titleBlocks = [{ lines: item.titleLines, fontPx: item.titleFontPx, lineHeight: item.lineHeightTitle, weight: 600, color: primaryColor, gap: 0 }];
      if (item.subtitleLines.length > 0) {
        titleBlocks.push({ lines: item.subtitleLines, fontPx: item.subtitleFontPx, lineHeight: item.lineHeightSub, weight: 400, color: secondaryColor, gap: item.subtitleGap });
      }
      paintCentredTextStack(context, { ...box, y: liftedY }, titleBlocks, box.x + item.paddingX, fontFamily);
    } else if (item.type === 'callout') {
      const box = item.box;
      const elbowX = clamp(item.anchorScreen.x, box.x, box.x + box.width);
      const elbowY = box.y < item.anchorScreen.y ? box.y + box.height : box.y;
      const calloutColor = item.color ?? DEFAULT_CALLOUT_COLOR;
      context.strokeStyle = calloutColor;
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(item.anchorScreen.x, item.anchorScreen.y);
      context.lineTo(elbowX, elbowY);
      context.stroke();
      context.fillStyle = calloutColor;
      context.beginPath();
      context.arc(item.anchorScreen.x, item.anchorScreen.y, 5, 0, Math.PI * 2);
      context.fill();
      drawRoundedRectPath(context, box.x, box.y, box.width, box.height, CARD_CORNER_RADIUS_PX);
      context.fillStyle = 'rgba(17, 17, 20, 0.86)';
      context.fill();
      context.lineWidth = 1;
      context.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      context.stroke();
      const calloutBlock = { lines: [item.text], fontPx: item.fontPx, lineHeight: item.lineHeight, weight: 500, color: '#ffffff', gap: 0 };
      paintCentredTextStack(context, box, [calloutBlock], box.x + item.paddingX, fontFamily);
    } else if (item.type === 'caption') {
      const box = item.box;
      drawRoundedRectPath(context, box.x, box.y, box.width, box.height, CARD_CORNER_RADIUS_PX);
      context.fillStyle = 'rgba(17, 17, 20, 0.86)';
      context.fill();
      context.textAlign = 'center';
      const captionBlock = { lines: item.lines, fontPx: item.fontPx, lineHeight: item.lineHeight, weight: 500, color: '#ffffff', gap: 0 };
      paintCentredTextStack(context, box, [captionBlock], box.x + box.width / 2, fontFamily);
    }
    context.restore();
  }
  context.restore();
}

/** Evaluates the shot overlays with the real glyph widths of `context` and paints them in one step. */
export function paintOverlayShot(context, shot, shotTime, {
  width = 1280,
  height = 720,
  fontFamily = '"Inter", system-ui, sans-serif',
  mediaLookup,
  ...layoutOptions
} = {}) {
  const layers = evaluateOverlayLayers(shot, shotTime, { ...layoutOptions, width, height, context, fontFamily });
  paintOverlayFrame(context, layers, { width, height, fontFamily, mediaLookup });
  return layers;
}
