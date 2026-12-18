import { invalidField } from './field-error.js';

// The frame overlay of a scene (#4379): a few lines of type and one catalog image laid over the finished frame, so a title still
// comes out of Crucible whole. It lives in environment.frameOverlay. The preview page paints it on a 2D canvas after the frame,
// grade, grain and scanlines, so the type stays clean on top of them; scene_look (beauty), scene_review and every lit render job
// frame draw it. Passes, float and transparent output, the 3D exports and a bare renderer.render do not.
// Plain data and a painter that only needs a 2D context: no URLs, no code, every count and size bounded.

export const FRAME_OVERLAY_LIMITS = Object.freeze({
  maxLines: 6, maxCharacters: 120, minSize: 0.01, maxSize: 0.4, defaultSize: 0.06, minTracking: -0.1, maxTracking: 1,
  minImageSize: 0.02, maxImageSize: 2, defaultImageSize: 0.5,
});
// Fonts the package ships in public/fonts. Each has two weights, mapped to what the family holds.
export const FRAME_OVERLAY_FONTS = Object.freeze({
  'inter': Object.freeze({ family: 'Inter', weights: Object.freeze({ regular: 400, bold: 700 }) }),
  'plus-jakarta-sans': Object.freeze({ family: 'Plus Jakarta Sans', weights: Object.freeze({ regular: 500, bold: 700 }) }),
  'jetbrains-mono': Object.freeze({ family: 'JetBrains Mono', weights: Object.freeze({ regular: 400, bold: 500 }) }),
});
export const FRAME_OVERLAY_IMAGE_MODES = Object.freeze(['mask', 'overlay']);
export const FRAME_OVERLAY_BLENDS = Object.freeze(['normal', 'screen', 'multiply']);
const ALIGNMENTS = ['left', 'center', 'right'];
const WEIGHTS = ['regular', 'bold'];
const OVERLAY_FIELDS = ['text', 'image'];
const LINE_FIELDS = ['text', 'font', 'weight', 'size', 'tracking', 'position', 'align', 'color', 'opacity'];
const IMAGE_FIELDS = ['image', 'mode', 'position', 'size', 'color', 'opacity', 'invert', 'blend'];
const ASSET_ID = /^[a-f0-9]{64}$/;
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const BLEND_OPERATIONS = { normal: 'source-over', screen: 'screen', multiply: 'multiply' };
const LINE_EXAMPLE = '{ "text": "CRUCIBLE", "font": "inter", "size": 0.08, "tracking": 0.3, "position": [0.5, 0.5], "color": "#f4f1ea" }';
const IMAGE_EXAMPLE = '{ "image": "<64 hex catalog image ID>", "mode": "mask", "size": 0.6, "color": "#f4f1ea" }';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function rejectUnknown(value, allowed, path) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw invalidField(`${path}.${key}`, value[key], `no such field; use one of ${allowed.join(', ')}`, TypeError);
  }
}

function numberBetween(value, fallbackValue, minimum, maximum, path, example) {
  if (value === undefined) return fallbackValue;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw invalidField(path, value, `a number from ${minimum} to ${maximum}, such as ${example}`, RangeError);
  }
  return value;
}

function oneOf(value, fallbackValue, allowed, path) {
  if (value === undefined) return fallbackValue;
  if (!allowed.includes(value)) throw invalidField(path, value, `one of ${allowed.join(', ')}`, TypeError);
  return value;
}

/** A display (sRGB) colour as `#rrggbb`, from a hex string or [r, g, b] in 0 to 1. */
function colourHex(value, fallbackValue, path) {
  if (value === undefined) return fallbackValue;
  if (typeof value === 'string' && HEX_COLOR.test(value)) {
    const digits = value.slice(1).toLowerCase();
    return `#${digits.length === 3 ? [...digits].map(digit => digit + digit).join('') : digits}`;
  }
  if (Array.isArray(value) && value.length === 3 && value.every(channel => typeof channel === 'number' && channel >= 0 && channel <= 1)) {
    return `#${value.map(channel => Math.round(channel * 255).toString(16).padStart(2, '0')).join('')}`;
  }
  throw invalidField(path, value, 'an sRGB hex colour such as "#f4f1ea", or [r, g, b] with each channel 0 to 1', TypeError);
}

function position(value, path) {
  if (value === undefined) return [0.5, 0.5];
  if (!Array.isArray(value) || value.length !== 2) throw invalidField(path, value, '[x, y], each 0 to 1 across the frame from its top left, such as [0.5, 0.5]', TypeError);
  return value.map((coordinate, axis) => numberBetween(coordinate, 0.5, 0, 1, `${path}[${axis}]`, '0.5'));
}

function normalizeLine(line, path) {
  if (!isPlainObject(line)) throw invalidField(path, line, `an object like ${LINE_EXAMPLE}`, TypeError);
  rejectUnknown(line, LINE_FIELDS, path);
  const characters = typeof line.text === 'string' ? Array.from(line.text).length : 0;
  if (characters < 1 || characters > FRAME_OVERLAY_LIMITS.maxCharacters) {
    throw invalidField(`${path}.text`, line.text, `a string of 1 to ${FRAME_OVERLAY_LIMITS.maxCharacters} characters; put each line in its own entry`, TypeError);
  }
  if (CONTROL_CHARACTER.test(line.text)) throw invalidField(`${path}.text`, line.text, 'one line with no line break or control character; put each line in its own entry', TypeError);
  return {
    text: line.text,
    font: oneOf(line.font, 'inter', Object.keys(FRAME_OVERLAY_FONTS), `${path}.font`),
    weight: oneOf(line.weight, 'regular', WEIGHTS, `${path}.weight`),
    size: numberBetween(line.size, FRAME_OVERLAY_LIMITS.defaultSize, FRAME_OVERLAY_LIMITS.minSize, FRAME_OVERLAY_LIMITS.maxSize, `${path}.size`, '0.06 (a fraction of the frame height)'),
    tracking: numberBetween(line.tracking, 0, FRAME_OVERLAY_LIMITS.minTracking, FRAME_OVERLAY_LIMITS.maxTracking, `${path}.tracking`, '0.2 (extra space between letters, in ems)'),
    position: position(line.position, `${path}.position`),
    align: oneOf(line.align, 'center', ALIGNMENTS, `${path}.align`),
    color: colourHex(line.color, '#ffffff', `${path}.color`),
    opacity: numberBetween(line.opacity, 1, 0, 1, `${path}.opacity`, '1'),
  };
}

function normalizeImage(image, path) {
  if (!isPlainObject(image)) throw invalidField(path, image, `an object like ${IMAGE_EXAMPLE}`, TypeError);
  rejectUnknown(image, IMAGE_FIELDS, path);
  if (typeof image.image !== 'string' || !ASSET_ID.test(image.image.toLowerCase())) {
    throw invalidField(`${path}.image`, image.image, 'the 64 hexadecimal characters of a catalog image asset ID (PNG, JPEG or WebP); scene_asset_catalog lists them. No URLs or file paths', TypeError);
  }
  const mode = oneOf(image.mode, 'mask', FRAME_OVERLAY_IMAGE_MODES, `${path}.mode`);
  if (mode === 'mask' && image.blend !== undefined) throw invalidField(`${path}.blend`, image.blend, 'no blend on a mask; blend is for mode "overlay"', TypeError);
  if (mode === 'overlay' && image.invert !== undefined) throw invalidField(`${path}.invert`, image.invert, 'no invert on an overlay; invert is for mode "mask"', TypeError);
  if (image.invert !== undefined && typeof image.invert !== 'boolean') throw invalidField(`${path}.invert`, image.invert, 'true or false', TypeError);
  const result = {
    image: image.image.toLowerCase(),
    mode,
    position: position(image.position, `${path}.position`),
    size: numberBetween(image.size, FRAME_OVERLAY_LIMITS.defaultImageSize, FRAME_OVERLAY_LIMITS.minImageSize, FRAME_OVERLAY_LIMITS.maxImageSize, `${path}.size`, '0.5 (the image height as a fraction of the frame height)'),
    opacity: numberBetween(image.opacity, 1, 0, 1, `${path}.opacity`, '1'),
  };
  if (mode === 'mask') {
    result.color = colourHex(image.color, '#000000', `${path}.color`);
    result.invert = image.invert ?? false;
  } else {
    if (image.color !== undefined) throw invalidField(`${path}.color`, image.color, 'no color on an overlay; the image draws in its own colours', TypeError);
    result.blend = oneOf(image.blend, 'normal', FRAME_OVERLAY_BLENDS, `${path}.blend`);
  }
  return result;
}

/** Validates environment.frameOverlay and returns it normalized, or null for none (null or an object with nothing in it). */
export function normalizeFrameOverlay(value, path = 'environment.frameOverlay') {
  if (value === null) return null;
  if (!isPlainObject(value)) throw invalidField(path, value, `{ text: [${LINE_EXAMPLE}], image: ${IMAGE_EXAMPLE} } or null to remove it`, TypeError);
  rejectUnknown(value, OVERLAY_FIELDS, path);
  const result = {};
  if (value.text !== undefined) {
    if (!Array.isArray(value.text)) throw invalidField(`${path}.text`, value.text, `a list of at most ${FRAME_OVERLAY_LIMITS.maxLines} lines such as [${LINE_EXAMPLE}]`, TypeError);
    if (value.text.length > FRAME_OVERLAY_LIMITS.maxLines) throw invalidField(`${path}.text`, `${value.text.length} lines`, `at most ${FRAME_OVERLAY_LIMITS.maxLines} lines; merge or drop some`);
    if (value.text.length) result.text = value.text.map((line, index) => normalizeLine(line, `${path}.text[${index}]`));
  }
  if (value.image !== undefined && value.image !== null) result.image = normalizeImage(value.image, `${path}.image`);
  return Object.keys(result).length ? result : null;
}

/** The catalog image IDs a recipe or edit list names in a frame overlay, so the host sends their bytes to the page. */
export function frameOverlayImageIds(value) {
  const ids = new Set();
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    const id = node.frameOverlay?.image?.image;
    if (typeof id === 'string' && ASSET_ID.test(id.toLowerCase())) ids.add(id.toLowerCase());
    for (const child of Object.values(node)) visit(child, depth + 1);
  };
  visit(value, 0);
  return [...ids];
}

/** The font keys (FRAME_OVERLAY_FONTS) a recipe or edit list draws frame overlay text in, so the host sends only those faces. */
export function frameOverlayFontKeys(value) {
  const keys = new Set();
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    if (Array.isArray(node.frameOverlay?.text)) {
      for (const line of node.frameOverlay.text) keys.add(Object.hasOwn(FRAME_OVERLAY_FONTS, line?.font) ? line.font : 'inter');
    }
    for (const child of Object.values(node)) visit(child, depth + 1);
  };
  visit(value, 0);
  return [...keys];
}

/** The overlay as scene_inspect lists it: each line's text and font, and the image's mode. */
export function describeFrameOverlay(overlay) {
  if (!overlay) return undefined;
  return {
    ...(overlay.text ? { text: overlay.text.map(({ text, font, size }) => ({ text, font, size })) } : {}),
    ...(overlay.image ? { image: { image: overlay.image.image, mode: overlay.image.mode } } : {}),
  };
}

/** The CSS font of a line at a frame height in pixels. */
export function frameOverlayFont(line, frameHeight) {
  const { family, weights } = FRAME_OVERLAY_FONTS[line.font];
  return `${weights[line.weight]} ${Math.max(1, line.size * frameHeight)}px "${family}"`;
}

function imageRectangle(entry, picture, width, height) {
  const drawnHeight = entry.size * height;
  const drawnWidth = drawnHeight * (picture.width / picture.height);
  return [entry.position[0] * width - drawnWidth / 2, entry.position[1] * height - drawnHeight / 2, drawnWidth, drawnHeight];
}

// Mask: a sheet of colour over the frame with the picture's shape cut out of it, so the render shows through the shape (a
// double exposure through a logo). invert keeps the sheet only inside the shape. The cut follows the picture's alpha.
function paintMask(context, entry, picture, width, height, scratch) {
  scratch.width = width;
  scratch.height = height;
  const sheet = scratch.getContext('2d');
  sheet.clearRect(0, 0, width, height);
  if (entry.invert) {
    sheet.drawImage(picture, ...imageRectangle(entry, picture, width, height));
    sheet.globalCompositeOperation = 'source-in';
  }
  sheet.fillStyle = entry.color;
  sheet.fillRect(0, 0, width, height);
  if (!entry.invert) {
    sheet.globalCompositeOperation = 'destination-out';
    sheet.drawImage(picture, ...imageRectangle(entry, picture, width, height));
  }
  sheet.globalCompositeOperation = 'source-over';
  context.globalAlpha = entry.opacity;
  context.drawImage(scratch, 0, 0);
  context.globalAlpha = 1;
}

function paintImageOverlay(context, entry, picture, width, height) {
  context.globalAlpha = entry.opacity;
  context.globalCompositeOperation = BLEND_OPERATIONS[entry.blend];
  context.drawImage(picture, ...imageRectangle(entry, picture, width, height));
  context.globalCompositeOperation = 'source-over';
  context.globalAlpha = 1;
}

// Canvas letter spacing also follows the last letter, so centred and right-aligned lines move by that space to sit where asked.
function paintLine(context, line, width, height) {
  const pixelSize = line.size * height;
  const spacing = line.tracking * pixelSize;
  context.font = frameOverlayFont(line, height);
  context.letterSpacing = `${spacing}px`;
  context.textAlign = line.align;
  context.textBaseline = 'middle';
  context.fillStyle = line.color;
  context.globalAlpha = line.opacity;
  const shift = line.align === 'center' ? spacing / 2 : line.align === 'right' ? spacing : 0;
  context.fillText(line.text, line.position[0] * width + shift, line.position[1] * height);
  context.globalAlpha = 1;
  context.letterSpacing = '0px';
}

/**
 * Paints a normalized frame overlay onto a cleared 2D context of `width` by `height`: the image first, then the lines in order.
 * `picture` is the decoded image (anything drawImage takes, with width and height), or null when the overlay has none.
 * `scratch` is a second canvas the mask is built on.
 */
export function paintFrameOverlay(context, overlay, { width, height, picture = null, scratch = null }) {
  context.clearRect(0, 0, width, height);
  if (overlay.image) {
    if (!picture) throw new Error(`The frame overlay image ${overlay.image.image.slice(0, 12)} is not loaded. Name an image from scene_asset_catalog.`);
    if (overlay.image.mode === 'mask') paintMask(context, overlay.image, picture, width, height, scratch);
    else paintImageOverlay(context, overlay.image, picture, width, height);
  }
  for (const line of overlay.text ?? []) paintLine(context, line, width, height);
}
