import { projectToScreen } from './camera.js';

// Structured Canvas2D overlay composer and deterministic layout QA audit.
// Draws kinetic titles, SRT/VTT captions, 3D-tracked pin callouts, and 2D device media cards without HTML strings.

export const OVERLAY_TYPES = Object.freeze(['title', 'caption', 'callout', 'frame2d']);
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

function wrapLines(text, maxCharsPerLine) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines = [];
  let current = words[0];
  for (let index = 1; index < words.length; index++) {
    const next = words[index];
    if (current.length + 1 + next.length <= maxCharsPerLine) {
      current += ` ${next}`;
    } else {
      lines.push(current);
      current = next;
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

function evaluateTitleOverlay(layer, shotTime, { width, height, safeMarginRatio }) {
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
  const approxCharWidth = titleFontPx * 0.52;
  const charsPerLine = Math.max(14, Math.floor((maxWidth - paddingX * 2) / approxCharWidth));
  const titleLines = wrapLines(layer.text, charsPerLine);
  const subtitleLines = layer.subtitle ? wrapLines(layer.subtitle, Math.max(18, Math.floor((maxWidth - paddingX * 2) / (subtitleFontPx * 0.52)))) : [];
  const lineHeightTitle = Math.round(titleFontPx * 1.22);
  const lineHeightSub = Math.round(subtitleFontPx * 1.35);
  const boxHeight = paddingY * 2 + titleLines.length * lineHeightTitle + (subtitleLines.length ? 8 + subtitleLines.length * lineHeightSub : 0);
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
    paddingX,
    paddingY,
  };
}

function evaluateCalloutOverlay(layer, shotTime, { width, height, safeMarginRatio, camera, world }) {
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
  const textWidth = Math.min(Math.round(width * 0.36), Math.max(120, Math.round(String(layer.text ?? '').length * fontPx * 0.56 + paddingX * 2)));
  const boxHeight = Math.round(fontPx * 1.4 + paddingY * 2);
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
    opacity,
    anchorScreen: { x: Math.round(screenPoint.x), y: Math.round(screenPoint.y) },
    box,
    text: String(layer.text ?? ''),
    fontPx,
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

function evaluateCaptionOverlay(captionText, { width, height, safeMarginRatio }) {
  const trimmed = String(captionText ?? '').trim();
  if (!trimmed) return null;
  const marginX = Math.round(width * safeMarginRatio);
  const marginY = Math.round(height * safeMarginRatio);
  const scaleFactor = clamp(Math.min(width, height) / 720, 0.75, 1.45);
  const fontPx = Math.round(18 * scaleFactor);
  const maxWidth = Math.min(width - marginX * 2, Math.round(width * 0.76));
  const lines = wrapLines(trimmed, Math.max(20, Math.floor((maxWidth - 28) / (fontPx * 0.52))));
  const lineHeight = Math.round(fontPx * 1.35);
  const boxHeight = Math.round(18 * scaleFactor + lines.length * lineHeight);
  const boxWidth = Math.min(maxWidth, Math.max(180, Math.max(...lines.map(line => line.length)) * Math.round(fontPx * 0.54) + 32));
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

export function evaluateOverlayLayers(shot, shotTime, {
  width = 1280,
  height = 720,
  safeMarginRatio = DEFAULT_SAFE_MARGIN_RATIO,
  camera = null,
  world = true,
  activeCaptionText = '',
} = {}) {
  const evaluated = [];
  for (const layer of shot?.overlays ?? []) {
    if (layer.type === 'title') {
      const card = evaluateTitleOverlay(layer, shotTime, { width, height, safeMarginRatio });
      if (card) evaluated.push(card);
    } else if (layer.type === 'callout') {
      const pin = evaluateCalloutOverlay(layer, shotTime, { width, height, safeMarginRatio, camera, world });
      if (pin) evaluated.push(pin);
    } else if (layer.type === 'frame2d') {
      const frame = evaluateFrame2dOverlay(layer, shotTime, { width, height });
      if (frame) evaluated.push(frame);
    }
  }
  if (activeCaptionText) {
    const caption = evaluateCaptionOverlay(activeCaptionText, { width, height, safeMarginRatio });
    if (caption) evaluated.push(caption);
  }
  return evaluated;
}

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

  for (let i = 0; i < textLayers.length; i++) {
    const current = textLayers[i];
    const box = current.box;
    if (box.x < marginX - 1 || box.y < marginY - 1 || box.x + box.width > width - marginX + 1 || box.y + box.height > height - marginY + 1) {
      outOfSafeZoneCount++;
      findings.push({ code: 'safe-zone-clip', layerId: current.id, box });
    }
    if (subjectBounds2d && current.type !== 'callout' && boxesIntersect(box, subjectBounds2d, 0)) {
      subjectCollisionCount++;
      findings.push({ code: 'subject-overlap', layerId: current.id, box, subjectBounds2d });
    }
    for (let j = i + 1; j < textLayers.length; j++) {
      if (boxesIntersect(box, textLayers[j].box)) {
        overlapCount++;
        findings.push({ code: 'text-overlap', firstId: current.id, secondId: textLayers[j].id });
      }
    }
  }
  return {
    ok: findings.length === 0,
    overlapCount,
    outOfSafeZoneCount,
    subjectCollisionCount,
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

    if (item.type === 'frame2d') {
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
        context.drawImage(media, innerX, innerY, innerW, innerH);
        context.restore();
      } else {
        drawRoundedRectPath(context, innerX, innerY, innerW, innerH, CARD_CORNER_RADIUS_PX);
        context.setLineDash([6, 6]);
        context.strokeStyle = 'rgba(255, 255, 255, 0.28)';
        context.stroke();
        context.setLineDash([]);
        context.fillStyle = '#ffffff';
        context.font = `600 18px ${fontFamily}`;
        context.textAlign = 'center';
        context.fillText(item.placeholderTitle, x + boxW / 2, y + boxH / 2 - 8);
        context.fillStyle = 'rgba(255, 255, 255, 0.65)';
        context.font = `400 13px ${fontFamily}`;
        context.fillText(item.placeholderHint, x + boxW / 2, y + boxH / 2 + 16);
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
      context.textBaseline = 'top';
      context.fillStyle = primaryColor;
      context.font = `600 ${item.titleFontPx}px ${fontFamily}`;
      item.titleLines.forEach((line, index) => {
        context.fillText(line, box.x + item.paddingX, liftedY + item.paddingY + index * item.lineHeightTitle);
      });
      if (item.subtitleLines.length > 0) {
        context.fillStyle = secondaryColor;
        context.font = `400 ${item.subtitleFontPx}px ${fontFamily}`;
        const subTop = liftedY + item.paddingY + item.titleLines.length * item.lineHeightTitle + 8;
        item.subtitleLines.forEach((line, index) => {
          context.fillText(line, box.x + item.paddingX, subTop + index * item.lineHeightSub);
        });
      }
    } else if (item.type === 'callout') {
      const box = item.box;
      const elbowX = clamp(item.anchorScreen.x, box.x, box.x + box.width);
      const elbowY = box.y < item.anchorScreen.y ? box.y + box.height : box.y;
      context.strokeStyle = '#fc9132';
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(item.anchorScreen.x, item.anchorScreen.y);
      context.lineTo(elbowX, elbowY);
      context.stroke();
      context.fillStyle = '#fc9132';
      context.beginPath();
      context.arc(item.anchorScreen.x, item.anchorScreen.y, 5, 0, Math.PI * 2);
      context.fill();
      drawRoundedRectPath(context, box.x, box.y, box.width, box.height, CARD_CORNER_RADIUS_PX);
      context.fillStyle = 'rgba(17, 17, 20, 0.86)';
      context.fill();
      context.lineWidth = 1;
      context.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      context.stroke();
      context.fillStyle = '#ffffff';
      context.font = `500 ${item.fontPx}px ${fontFamily}`;
      context.textBaseline = 'top';
      context.fillText(item.text, box.x + item.paddingX, box.y + item.paddingY);
    } else if (item.type === 'caption') {
      const box = item.box;
      drawRoundedRectPath(context, box.x, box.y, box.width, box.height, CARD_CORNER_RADIUS_PX);
      context.fillStyle = 'rgba(17, 17, 20, 0.86)';
      context.fill();
      context.fillStyle = '#ffffff';
      context.font = `500 ${item.fontPx}px ${fontFamily}`;
      context.textAlign = 'center';
      context.textBaseline = 'top';
      item.lines.forEach((line, index) => {
        context.fillText(line, box.x + box.width / 2, box.y + 9 + index * item.lineHeight);
      });
    }
    context.restore();
  }
  context.restore();
}
