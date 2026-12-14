// Text layout: spacing, alignment, justification, vertical placement and wrapping inside a box width.
// Every number is in the text's own units; "em" means `size`. The cost is linear in the characters.
export const TEXT_LAYOUT_LIMITS = Object.freeze({
  letterSpacing: [-0.5, 2],
  wordSpacing: [-1, 4],
  lineSpacing: [0.25, 4],
  boxWidth: [0.001, 10_000],
  kerningAmount: [-1, 1],
});
export const MAX_KERNING_PAIRS = 64;
export const HORIZONTAL_ALIGNMENTS = Object.freeze(['left', 'center', 'right', 'justify', 'flush']);
export const VERTICAL_ALIGNMENTS = Object.freeze(['top', 'middle', 'bottom', 'baseline']);

const LINE_HEIGHT_EMS = 1.2;
const FIT_TOLERANCE = 1e-9;
const MAX_LAYOUT_LINES = 16;

function describeValue(value) {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

function checkedRange(value, name, [minimum, maximum], fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be a number from ${minimum} to ${maximum}, got ${describeValue(value)}.`);
  }
  return value;
}

function checkedChoice(value, name, choices, fallback) {
  if (value === undefined) return fallback;
  if (!choices.includes(value)) throw new RangeError(`${name} must be one of ${choices.join(', ')}, got ${describeValue(value)}.`);
  return value;
}

const KERNING_EXAMPLE = 'kerning: [{ index: 1, amount: -0.05 }]';

// A map from the index of a character to the extra advance after it, in em. Index n is the pair of characters n and n + 1.
function checkedKerning(kerning) {
  if (kerning === undefined) return undefined;
  if (!Array.isArray(kerning) || kerning.length === 0 || kerning.length > MAX_KERNING_PAIRS) {
    throw new RangeError(`kerning must be a list of 1 to ${MAX_KERNING_PAIRS} pairs such as ${KERNING_EXAMPLE}, got ${describeValue(JSON.stringify(kerning))}.`);
  }
  const amounts = new Map();
  for (const pair of kerning) {
    const index = pair?.index;
    if (!Number.isInteger(index) || index < 0) throw new RangeError(`kerning index must be a whole number from 0 (the pair of characters index and index + 1), got ${describeValue(index)}. Pass ${KERNING_EXAMPLE}.`);
    if (amounts.has(index)) throw new RangeError(`kerning lists index ${index} twice. Give each pair once.`);
    if (pair.amount === undefined) throw new RangeError(`kerning index ${index} needs an amount in em from -1 to 1. Pass ${KERNING_EXAMPLE}.`);
    amounts.set(index, checkedRange(pair.amount, 'kerning amount', TEXT_LAYOUT_LIMITS.kerningAmount, undefined));
  }
  return amounts;
}

/** Validates the layout options. Returns null when none is given, so the plain layout keeps its exact bytes. */
export function checkedLayoutOptions({ letterSpacing, wordSpacing, lineSpacing, verticalAlign, boxWidth, align, kerning }) {
  const options = {
    letterSpacing: checkedRange(letterSpacing, 'letterSpacing', TEXT_LAYOUT_LIMITS.letterSpacing, 0),
    wordSpacing: checkedRange(wordSpacing, 'wordSpacing', TEXT_LAYOUT_LIMITS.wordSpacing, 0),
    lineSpacing: checkedRange(lineSpacing, 'lineSpacing', TEXT_LAYOUT_LIMITS.lineSpacing, 1),
    verticalAlign: checkedChoice(verticalAlign, 'verticalAlign', VERTICAL_ALIGNMENTS, 'baseline'),
    boxWidth: checkedRange(boxWidth, 'boxWidth', TEXT_LAYOUT_LIMITS.boxWidth, undefined),
    kerning: checkedKerning(kerning),
    align,
  };
  const given = [letterSpacing, wordSpacing, lineSpacing, verticalAlign, boxWidth, kerning].some(value => value !== undefined) || align === 'justify' || align === 'flush';
  return given ? options : null;
}

// A base character and the combining marks after it travel together: wrapping and spacing never split them.
// `kerning` maps a character index to the extra advance after it; `firstIndex` is the index of the line's first character.
function clustersOf(line, advanceOf, wordExtra, { firstIndex, kerning, usedKerning }) {
  const clusters = [];
  let index = firstIndex - 1;
  for (const character of line) {
    index += 1;
    const advance = advanceOf(character);
    const previous = clusters[clusters.length - 1];
    if (previous && /^\p{M}$/u.test(character)) {
      previous.characters.push({ character, advance });
      previous.advance += advance;
      previous.lastIndex = index;
      continue;
    }
    const isSpace = character === ' ';
    // A space never moves the pen backwards, so a negative word spacing stops at the space closing up.
    const spaceExtra = isSpace ? Math.max(wordExtra, -advance) : 0;
    clusters.push({ characters: [{ character, advance }], advance: advance + spaceExtra, isSpace, wordExtra: spaceExtra, kern: 0, lastIndex: index });
  }
  // A kern joins the cluster it follows, so wrapping and widths count it; the last cluster of a line has no pair after it.
  clusters.slice(0, -1).forEach(cluster => {
    if (!kerning?.has(cluster.lastIndex)) return;
    cluster.kern = kerning.get(cluster.lastIndex);
    cluster.advance += cluster.kern;
    usedKerning.add(cluster.lastIndex);
  });
  return clusters;
}

function rowWidth(clusters, letterGap) {
  if (clusters.length === 0) return 0;
  let width = letterGap * (clusters.length - 1);
  for (const cluster of clusters) width += cluster.advance;
  return width;
}

// Each token is a run of spaces and the word after it.
function tokensOf(clusters) {
  const tokens = [];
  let spaces = [];
  let word = [];
  const flush = () => {
    if (word.length > 0 || spaces.length > 0) tokens.push({ spaces, word });
    spaces = [];
    word = [];
  };
  for (const cluster of clusters) {
    if (cluster.isSpace && word.length > 0) flush();
    if (cluster.isSpace) spaces.push(cluster);
    else word.push(cluster);
  }
  flush();
  return tokens;
}

function wordText(word) {
  return word.map(cluster => cluster.characters.map(entry => entry.character).join('')).join('');
}

// Greedy wrap of one paragraph: a word goes on the current row while the row still fits the box.
function wrapParagraph(clusters, boxWidth, letterGap, overlongWords) {
  const rows = [];
  let row = [];
  let rowFull = 0;
  let wordsInRow = 0;
  const fullOf = list => list.reduce((total, cluster) => total + cluster.advance + letterGap, 0);
  for (const token of tokensOf(clusters)) {
    const leading = row.length === 0 && rows.length > 0 ? [] : token.spaces;
    const added = [...leading, ...token.word];
    const addedFull = fullOf(added);
    const overflows = row.length > 0 && token.word.length > 0 && rowFull + addedFull - letterGap > boxWidth + FIT_TOLERANCE;
    if (overflows) {
      rows.push(row);
      row = [...token.word];
      rowFull = fullOf(token.word);
      wordsInRow = 1;
    } else {
      row = row.concat(added);
      rowFull += addedFull;
      if (token.word.length > 0) wordsInRow += 1;
    }
    if (token.word.length > 0 && wordsInRow === 1 && rowFull - letterGap > boxWidth + FIT_TOLERANCE) overlongWords.push(wordText(token.word));
  }
  rows.push(row);
  return rows;
}

// The spaces between the first and the last word are the gaps justification stretches.
function gapIndices(row) {
  const first = row.findIndex(cluster => !cluster.isSpace);
  let last = row.length - 1;
  while (last >= 0 && row[last].isSpace) last -= 1;
  const gaps = new Set();
  for (let index = first + 1; index < last; index++) if (row[index].isSpace) gaps.add(index);
  return gaps;
}

function verticalShift(verticalAlign, rowCount, pitch, font, factor) {
  if (verticalAlign === 'baseline') return 0;
  const top = font.ascender * factor;
  const bottom = -(rowCount - 1) * pitch + font.descender * factor;
  if (verticalAlign === 'top') return -top;
  if (verticalAlign === 'middle') return -(top + bottom) / 2;
  return -bottom;
}

function placeRow(row, { start, letterGap, extra, gaps, glyphOf, lineIndex, baseline }, placements) {
  let cursor = start;
  let text = '';
  row.forEach((cluster, index) => {
    for (const { character, advance } of cluster.characters) {
      placements.push({ character, record: glyphOf(character), lineIndex, x: cursor, y: baseline });
      cursor += advance;
      text += character;
    }
    cursor += cluster.wordExtra + cluster.kern;
    if (index < row.length - 1) cursor += letterGap;
    if (extra > 0 && gaps.has(index)) cursor += extra;
  });
  return text;
}

/**
 * Places every character of `lines` (each an explicit paragraph) with the layout options: `{ placements, rows, overlongWords }`.
 * A placement is `{ character, record, lineIndex, x, y }` as the plain layout gives it. A row reports its text, `x`, `width`,
 * `baseline` and whether it was justified. Widths are advance widths, the pen travel a box of text is made of.
 * The anchor x = 0 is the left edge for left and justify, the middle for center and the right edge for right.
 * Justify needs `boxWidth`: it stretches the spaces between words so every row but the last of a paragraph fills the box;
 * flush does the same for the last row too. `kerning` is a list of `{ index, amount }`: `amount` em of extra advance between
 * character `index` and the next, where the index counts the characters of the text and a line break counts as one.
 */
export function layoutWithOptions(lines, { glyphOf, factor, size, font }, options) {
  const { letterSpacing, wordSpacing, lineSpacing, verticalAlign, boxWidth, align } = options;
  const kerning = options.kerning && new Map([...options.kerning].map(([index, amount]) => [index, amount * size]));
  const usedKerning = new Set();
  const letterGap = letterSpacing * size;
  const advanceOf = character => glyphOf(character)[0] * factor;
  const overlongWords = [];
  let firstIndex = 0;
  const paragraphRows = lines.map(line => {
    const clusters = clustersOf(line, advanceOf, wordSpacing * size, { firstIndex, kerning, usedKerning });
    firstIndex += [...line].length + 1;
    return boxWidth === undefined ? [clusters] : wrapParagraph(clusters, boxWidth, letterGap, overlongWords);
  });
  for (const index of options.kerning?.keys() ?? []) {
    if (!usedKerning.has(index)) throw new RangeError(`kerning index ${index} is not a pair of two letters on one line (index 0 is the first character and a line break counts as one). Pass the index of the first letter of the pair.`);
  }
  const rowCount = paragraphRows.reduce((total, rows) => total + rows.length, 0);
  if (rowCount > MAX_LAYOUT_LINES) throw new RangeError(`boxWidth ${boxWidth} wraps the text into ${rowCount} lines; at most ${MAX_LAYOUT_LINES} fit. Widen the box or shorten the text.`);
  const pitch = LINE_HEIGHT_EMS * lineSpacing * size;
  const shift = verticalShift(verticalAlign, rowCount, pitch, font, factor);
  const placements = [];
  const rows = [];
  let lineIndex = 0;
  for (const rowsOfParagraph of paragraphRows) {
    rowsOfParagraph.forEach((row, rowIndex) => {
      const width = rowWidth(row, letterGap);
      const canJustify = (align === 'flush' || (align === 'justify' && rowIndex < rowsOfParagraph.length - 1)) && boxWidth !== undefined;
      const gaps = canJustify ? gapIndices(row) : new Set();
      const extra = gaps.size > 0 && width < boxWidth ? (boxWidth - width) / gaps.size : 0;
      const total = width + extra * gaps.size;
      const start = align === 'center' ? -total / 2 : align === 'right' ? -total : 0;
      const baseline = -lineIndex * pitch + shift;
      const text = placeRow(row, { start, letterGap, extra, gaps, glyphOf, lineIndex, baseline }, placements);
      rows.push({ text, x: start, width: total, baseline, justified: extra > 0, line: lineIndex });
      lineIndex += 1;
    });
  }
  return { placements, rows, overlongWords };
}
