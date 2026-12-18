// Text drawn to a texture on the CPU (#3237): a sign on one face of a part, or a name tag on a camera-facing quad.
// The glyphs are the DejaVu Sans outlines the 3D text already bundles, filled by a scanline rasterizer with exact horizontal
// coverage, so the bytes are the same on every machine and in every backend (no canvas, no system font, no new dependency).
import { invalidField } from './field-error.js';
import { DEFAULT_FONT_WITH_EXTENSIONS as DEFAULT_FONT_DATA, flattenContour } from './text-geometry.js';
import { createImage } from './material-texture-kit.js';

export const TEXT_PANEL_LIMITS = Object.freeze({
  maxCharacters: 512,
  maxLines: 32,
  maxTextureSide: 1024,
  minTextureSide: 8,
  resolution: Object.freeze([16, 2048]),
  size: Object.freeze([0.01, 100]),
  fonts: Object.freeze(['sans']),
  aligns: Object.freeze(['left', 'center', 'right']),
  verticalAligns: Object.freeze(['top', 'middle', 'bottom']),
});

const PANEL_FIELDS = ['content', 'font', 'width', 'height', 'fontSize', 'color', 'background', 'align', 'verticalAlign', 'wrap', 'padding', 'resolution'];
const LINE_HEIGHT_EMS = 1.2;
const SUBSCANLINES = 4;
const CURVE_SEGMENTS = 6;
// Stem darkening of the smaller mip levels, as font engines do at small sizes: a level with few pixels per em grows every
// outline by up to this many of its own pixels, fading to nothing at the fade size. Averaging a thin, antialiased stroke
// into a coarse level otherwise leaves only its pale edge, so curves and outer edges look thin and low resolution (#4324).
const STEM_DARKENING_PIXELS = 0.45;
const STEM_DARKENING_FADE_PIXELS_PER_EM = 48;
const MITER_LIMIT = 2;
const FALLBACK_CHARACTER = '?';
const DEFAULT_RESOLUTION = 256;
const DEFAULT_FONT_SIZE_SHARE = 0.5;
const FIT_SEARCH_PASSES = 24;
// Why 64: a glyph with marks (Vietnamese ạ ệ ữ) has stroke gaps near 1/16 of an em, so at 64 pixels per em they span about
// 4 pixels and survive the bilinear sample; at the old 20 pixels per em they were 1 pixel and blurred away.
const READABLE_PIXELS_PER_EM = 64;

function checkedNumber(path, value, [minimum, maximum], example) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw invalidField(path, value, `a number from ${minimum} to ${maximum}, such as ${example}`, TypeError);
  }
  return value;
}

function checkedColor(path, value) {
  if (!Array.isArray(value) || value.length !== 3 || value.some(component => typeof component !== 'number' || !Number.isFinite(component) || component < 0 || component > 1)) {
    throw invalidField(path, value, 'three numbers from 0 to 1, such as [1, 0.9, 0.6]', TypeError);
  }
  return [...value];
}

function checkedChoice(path, value, choices) {
  if (!choices.includes(value)) throw invalidField(path, value, `one of ${choices.join(', ')}`);
  return value;
}

/**
 * Validates the `text` field of a material and returns the plain record the scene keeps. `width` and `height` are the metres
 * the panel covers (the face it is drawn for); `fontSize` is the metres from one baseline to the next divided by 1.2.
 * A missing `background` leaves the panel transparent. Characters the font does not hold draw as "?".
 * A missing `fontSize` is half the height, shrunk until every wrapped line fits between the paddings; a given one is kept.
 */
export function normalizeTextPanel(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidField('text', value, 'an object such as { "content": "OPEN", "width": 2, "height": 0.6, "color": [1, 0.9, 0.6] }', TypeError);
  }
  for (const key of Object.keys(value)) {
    if (!PANEL_FIELDS.includes(key)) throw invalidField(`text.${key}`, value[key], `one of the text fields: ${PANEL_FIELDS.join(', ')}`, TypeError);
  }
  if (typeof value.content !== 'string' || value.content.length === 0 || [...value.content].length > TEXT_PANEL_LIMITS.maxCharacters) {
    throw invalidField('text.content', value.content, `a string of 1 to ${TEXT_PANEL_LIMITS.maxCharacters} characters, such as "OPEN"; split longer text over several panels`, TypeError);
  }
  if (value.content.split('\n').length > TEXT_PANEL_LIMITS.maxLines) {
    throw invalidField('text.content', value.content.slice(0, 20), `at most ${TEXT_PANEL_LIMITS.maxLines} lines`);
  }
  const width = checkedNumber('text.width', value.width, TEXT_PANEL_LIMITS.size, 2);
  const height = checkedNumber('text.height', value.height, TEXT_PANEL_LIMITS.size, 0.6);
  const panel = {
    content: value.content,
    font: checkedChoice('text.font', value.font ?? 'sans', TEXT_PANEL_LIMITS.fonts),
    width,
    height,
    fontSize: checkedNumber('text.fontSize', value.fontSize ?? height * DEFAULT_FONT_SIZE_SHARE, TEXT_PANEL_LIMITS.size, 0.3),
    color: checkedColor('text.color', value.color ?? [1, 1, 1]),
    align: checkedChoice('text.align', value.align ?? 'center', TEXT_PANEL_LIMITS.aligns),
    verticalAlign: checkedChoice('text.verticalAlign', value.verticalAlign ?? 'middle', TEXT_PANEL_LIMITS.verticalAligns),
    wrap: value.wrap ?? true,
    padding: checkedNumber('text.padding', value.padding ?? Math.min(width, height) * 0.05, [0, Math.min(width, height) / 2], 0.05),
    resolution: checkedNumber('text.resolution', value.resolution ?? DEFAULT_RESOLUTION, TEXT_PANEL_LIMITS.resolution, 256),
  };
  if (typeof panel.wrap !== 'boolean') throw invalidField('text.wrap', value.wrap, 'true or false', TypeError);
  if (value.background !== undefined && value.background !== null) panel.background = checkedColor('text.background', value.background);
  if (value.fontSize === undefined) panel.fontSize = fittingFontSize(panel);
  if (value.resolution === undefined) panel.resolution = readableResolution(panel);
  return panel;
}

// Without a caller resolution, raises the default so the final font size gets READABLE_PIXELS_PER_EM texture pixels per em.
// It never goes below the default, which keeps panels that already read well byte for byte as before, and it stops at the
// resolution limit and at the resolution whose texture fills the longest allowed side (more would only be scaled back).
function readableResolution(panel) {
  const sideCap = Math.floor(TEXT_PANEL_LIMITS.maxTextureSide / Math.max(panel.width, panel.height));
  const ceiling = Math.max(DEFAULT_RESOLUTION, Math.min(TEXT_PANEL_LIMITS.resolution[1], sideCap));
  const wanted = Math.ceil(READABLE_PIXELS_PER_EM / panel.fontSize);
  return Math.min(ceiling, Math.max(DEFAULT_RESOLUTION, wanted));
}

function blockFits(panel, fontSize, availableHeight) {
  const lineCount = layoutTextPanel({ ...panel, fontSize }).lines.length;
  return lineCount * LINE_HEIGHT_EMS * fontSize <= availableHeight;
}

// Finds the largest size up to the default whose wrapped block fits the height between the paddings. Shrinking only from
// the default line count overshoots: long text wraps into many lines at the default size, but far fewer at the size those
// lines would need, so the size is searched instead of derived from one line count.
function fittingFontSize(panel) {
  const availableHeight = panel.height - 2 * panel.padding;
  const smallest = TEXT_PANEL_LIMITS.size[0];
  if (blockFits(panel, panel.fontSize, availableHeight)) return panel.fontSize;
  let fitting = smallest;
  let tooLarge = panel.fontSize;
  for (let pass = 0; pass < FIT_SEARCH_PASSES; pass++) {
    const middle = (fitting + tooLarge) / 2;
    if (blockFits(panel, middle, availableHeight)) fitting = middle;
    else tooLarge = middle;
  }
  return fitting;
}

function glyphOf(character) {
  return DEFAULT_FONT_DATA.glyphs[character] ?? DEFAULT_FONT_DATA.glyphs[FALLBACK_CHARACTER];
}

/**
 * The pixel size of the texture: about `resolution` pixels per metre, each side rounded up to a power of two and kept at or under the
 * texture limit. A power of two matters: the driver builds the mip chain of an odd-sized texture with a shifted, nearly point-sampled
 * filter that breaks thin strokes when the panel is drawn smaller than its texture (#4324).
 */
export function textPanelTextureSize(panel) {
  const fit = Math.min(1, TEXT_PANEL_LIMITS.maxTextureSide / Math.max(panel.width, panel.height) / panel.resolution);
  const side = metres => {
    const wanted = Math.max(TEXT_PANEL_LIMITS.minTextureSide, Math.round(metres * panel.resolution * fit));
    return Math.min(TEXT_PANEL_LIMITS.maxTextureSide, 2 ** Math.ceil(Math.log2(wanted)));
  };
  return { width: side(panel.width), height: side(panel.height) };
}

function advanceOf(word, factor) {
  let total = 0;
  for (const character of word) total += glyphOf(character)[0] * factor;
  return total;
}

// Greedy wrap: words fill a line until the next one would pass `available`; a word wider than a line breaks between characters.
function wrapLine(line, factor, available) {
  const lines = [];
  let current = '';
  for (const word of line.split(' ')) {
    const candidate = current === '' ? word : `${current} ${word}`;
    if (advanceOf(candidate, factor) <= available) {
      current = candidate;
      continue;
    }
    if (current !== '') lines.push(current);
    current = '';
    let rest = word;
    while (advanceOf(rest, factor) > available && [...rest].length > 1) {
      let take = [...rest].length - 1;
      while (take > 1 && advanceOf([...rest].slice(0, take).join(''), factor) > available) take--;
      lines.push([...rest].slice(0, take).join(''));
      rest = [...rest].slice(take).join('');
    }
    current = rest;
  }
  lines.push(current);
  return lines;
}

/** The lines the panel draws, after "\n" and wrapping, with each width in texture pixels: `{ lines: [{ text, width }], size, factor }`. */
export function layoutTextPanel(panel, size = textPanelTextureSize(panel), fixedLines = null) {
  const pixelsPerMetre = size.width / panel.width;
  // A power-of-two side is not in proportion to the panel, so a metre is a different number of pixels up than across.
  const verticalStretch = size.height / panel.height / pixelsPerMetre;
  const emPixels = panel.fontSize * pixelsPerMetre;
  const factor = emPixels / DEFAULT_FONT_DATA.unitsPerEm;
  const available = size.width - 2 * panel.padding * pixelsPerMetre;
  const lines = fixedLines ?? panel.content.split('\n').flatMap(line => (panel.wrap ? wrapLine(line, factor, available) : [line]));
  return { size, emPixels, factor, verticalStretch, available, lines: lines.map(text => ({ text, width: advanceOf(text, factor) })) };
}

function signedArea(polygon) {
  let total = 0;
  for (let index = 0; index < polygon.length; index++) {
    const [startX, startY] = polygon[index];
    const [endX, endY] = polygon[(index + 1) % polygon.length];
    total += startX * endY - endX * startY;
  }
  return total / 2;
}

// Moves every vertex along the mitered normal by `amount` pixels. `outward` is +1 or -1: the side of travel that is outside the
// fill. Contours of a glyph turn so that the fill is on one side of all of them, so a stroke grows and a hole shrinks.
function growPolygon(polygon, amount, outward) {
  return polygon.map(([x, y], index) => {
    const [previousX, previousY] = polygon[(index + polygon.length - 1) % polygon.length];
    const [nextX, nextY] = polygon[(index + 1) % polygon.length];
    const incoming = Math.hypot(x - previousX, y - previousY) || 1;
    const outgoing = Math.hypot(nextX - x, nextY - y) || 1;
    const firstX = outward * (y - previousY) / incoming;
    const firstY = -outward * (x - previousX) / incoming;
    const secondX = outward * (nextY - y) / outgoing;
    const secondY = -outward * (nextX - x) / outgoing;
    const sumX = firstX + secondX;
    const sumY = firstY + secondY;
    const sumLength = Math.hypot(sumX, sumY);
    if (sumLength < 1e-9) return [x, y];
    const directionX = sumX / sumLength;
    const directionY = sumY / sumLength;
    const reach = Math.min(MITER_LIMIT, 1 / Math.max(1e-6, directionX * firstX + directionY * firstY));
    return [x + directionX * amount * reach, y + directionY * amount * reach];
  });
}

/** How many pixels a level with `emPixels` pixels per em grows its outlines: the most at tiny sizes, none from the fade size up. */
export function stemDarkeningPixels(emPixels) {
  return STEM_DARKENING_PIXELS * Math.max(0, 1 - emPixels / STEM_DARKENING_FADE_PIXELS_PER_EM);
}

// The outer contour of a glyph is the one of largest area and sets which way the fill lies.
function contourPolygons(glyph, place, darkening) {
  const polygons = glyph.slice(1).map(contour => flattenContour(contour, CURVE_SEGMENTS).map(([x, y]) => place(x, y)));
  if (darkening <= 0 || polygons.length === 0) return polygons;
  const areas = polygons.map(signedArea);
  const outerSign = Math.sign(areas.reduce((best, area) => (Math.abs(area) > Math.abs(best) ? area : best), 0));
  return polygons.map(polygon => growPolygon(polygon, darkening, outerSign));
}

// Crossings of every glyph edge with every sub-scanline: [x, winding] pairs, one list per sub-scanline.
function collectCrossings(layout, panel, rows, darkening = 0) {
  const crossings = Array.from({ length: rows * SUBSCANLINES }, () => []);
  const { factor, emPixels, size, verticalStretch } = layout;
  const pixelsPerMetre = size.width / panel.width;
  const padding = panel.padding * pixelsPerMetre;
  const verticalPadding = padding * verticalStretch;
  const lineHeight = LINE_HEIGHT_EMS * emPixels * verticalStretch;
  const free = size.height - layout.lines.length * lineHeight;
  const top = panel.verticalAlign === 'top' ? verticalPadding : panel.verticalAlign === 'bottom' ? free - verticalPadding : free / 2;
  const baselineOffset = emPixels * verticalStretch * (LINE_HEIGHT_EMS / 2 + (DEFAULT_FONT_DATA.ascender + DEFAULT_FONT_DATA.descender) / (2 * DEFAULT_FONT_DATA.unitsPerEm));
  layout.lines.forEach((line, index) => {
    const baseline = top + index * lineHeight + baselineOffset;
    let cursor = panel.align === 'left' ? padding : panel.align === 'right' ? size.width - padding - line.width : (size.width - line.width) / 2;
    for (const character of line.text) {
      const glyph = glyphOf(character);
      const place = (x, y) => [cursor + x * factor, baseline - y * factor * verticalStretch];
      for (const polygon of contourPolygons(glyph, place, darkening)) addEdges(crossings, polygon);
      cursor += glyph[0] * factor;
    }
  });
  return crossings;
}

function addEdges(crossings, polygon) {
  for (let index = 0; index < polygon.length; index++) {
    const [startX, startY] = polygon[index];
    const [endX, endY] = polygon[(index + 1) % polygon.length];
    if (startY === endY) continue;
    const winding = endY > startY ? 1 : -1;
    const low = Math.min(startY, endY);
    const high = Math.max(startY, endY);
    const first = Math.max(0, Math.ceil(low * SUBSCANLINES - 0.5));
    const last = Math.min(crossings.length - 1, Math.ceil(high * SUBSCANLINES - 0.5) - 1);
    for (let sub = first; sub <= last; sub++) {
      const y = (sub + 0.5) / SUBSCANLINES;
      crossings[sub].push([startX + (endX - startX) * (y - startY) / (endY - startY), winding]);
    }
  }
}

// Adds the covered share of each pixel the span [from, to) touches, one sub-scanline's worth.
function addSpan(coverage, from, to) {
  const first = Math.max(0, Math.floor(from));
  const last = Math.min(coverage.length - 1, Math.ceil(to) - 1);
  for (let column = first; column <= last; column++) {
    coverage[column] += (Math.min(to, column + 1) - Math.max(from, column)) / SUBSCANLINES;
  }
}

function rowCoverage(crossings, row, width) {
  const coverage = new Float64Array(width);
  for (let sub = 0; sub < SUBSCANLINES; sub++) {
    const hits = crossings[row * SUBSCANLINES + sub].sort((left, right) => left[0] - right[0] || left[1] - right[1]);
    let winding = 0;
    for (let index = 0; index < hits.length - 1; index++) {
      winding += hits[index][1];
      if (winding !== 0) addSpan(coverage, hits[index][0], hits[index + 1][0]);
    }
  }
  return coverage;
}

/**
 * Draws a normalized panel to RGBA bytes: `{ width, height, data, lines }`. Row 0 is the top of the panel. With a background
 * every pixel is opaque; without one the colour is the text colour everywhere and the alpha is the glyph coverage, so a
 * filtered edge never darkens. The same panel gives the same bytes.
 */
export function rasterizeTextPanel(panel) {
  return rasterizeLayout(panel, layoutTextPanel(panel));
}

function rasterizeLevel(panel, baseLayout, size) {
  const layout = layoutTextPanel(panel, size, baseLayout.lines.map(line => line.text));
  return rasterizeLayout(panel, layout, stemDarkeningPixels(layout.emPixels));
}

function rasterizeLayout(panel, layout, darkening = 0) {
  const { width, height } = layout.size;
  const crossings = collectCrossings(layout, panel, height, darkening);
  const data = new Uint8ClampedArray(width * height * 4);
  const text = panel.color.map(component => component * 255);
  const background = panel.background?.map(component => component * 255);
  for (let row = 0; row < height; row++) {
    const coverage = rowCoverage(crossings, row, width);
    for (let column = 0; column < width; column++) {
      const share = Math.min(1, coverage[column]);
      const offset = (row * width + column) * 4;
      for (let channel = 0; channel < 3; channel++) {
        data[offset + channel] = Math.round(background ? background[channel] + (text[channel] - background[channel]) * share : text[channel]);
      }
      data[offset + 3] = background ? 255 : Math.round(share * 255);
    }
  }
  return { width, height, data, lines: layout.lines.map(line => line.text) };
}

/** The texture descriptors of a material with a `text` panel: the colour map, drawn once on first read. */
export function createTextPanelTextures(panel) {
  const baseLayout = layoutTextPanel(panel);
  const frame = rasterizeLayout(panel, baseLayout);
  return { map: { image: createImage(frame.data, frame.width, frame.height), colorSpace: 'srgb', mipLevels: textPanelMipLevels(panel, baseLayout) } };
}

// Every level below the base is drawn from the vector outlines at its own size, so a stroke keeps its weight instead of being
// averaged into a pale edge, and the smaller levels get stem darkening. The same panel gives the same bytes.
function textPanelMipLevels(panel, baseLayout) {
  const { width, height } = baseLayout.size;
  const count = Math.floor(Math.log2(Math.max(width, height)));
  return Array.from({ length: count }, (_, index) => {
    const level = rasterizeLevel(panel, baseLayout, { width: Math.max(1, width >> (index + 1)), height: Math.max(1, height >> (index + 1)) });
    return { width: level.width, height: level.height, data: level.data };
  });
}
