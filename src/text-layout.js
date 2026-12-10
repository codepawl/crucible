// Text layout: spacing, alignment, justification, vertical placement and wrapping inside a box width.
// Every number is in the text's own units; "em" means `size`. The cost is linear in the characters.
export const TEXT_LAYOUT_LIMITS = Object.freeze({
  letterSpacing: [-0.5, 2],
  wordSpacing: [-1, 4],
  lineSpacing: [0.25, 4],
  boxWidth: [0.001, 10_000],
});
export const HORIZONTAL_ALIGNMENTS = Object.freeze(['left', 'center', 'right', 'justify']);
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

/** Validates the layout options. Returns null when none is given, so the plain layout keeps its exact bytes. */
export function checkedLayoutOptions({ letterSpacing, wordSpacing, lineSpacing, verticalAlign, boxWidth, align }) {
  const options = {
    letterSpacing: checkedRange(letterSpacing, 'letterSpacing', TEXT_LAYOUT_LIMITS.letterSpacing, 0),
    wordSpacing: checkedRange(wordSpacing, 'wordSpacing', TEXT_LAYOUT_LIMITS.wordSpacing, 0),
    lineSpacing: checkedRange(lineSpacing, 'lineSpacing', TEXT_LAYOUT_LIMITS.lineSpacing, 1),
    verticalAlign: checkedChoice(verticalAlign, 'verticalAlign', VERTICAL_ALIGNMENTS, 'baseline'),
    boxWidth: checkedRange(boxWidth, 'boxWidth', TEXT_LAYOUT_LIMITS.boxWidth, undefined),
    align,
  };
  const given = [letterSpacing, wordSpacing, lineSpacing, verticalAlign, boxWidth].some(value => value !== undefined) || align === 'justify';
  return given ? options : null;
}

// A base character and the combining marks after it travel together: wrapping and spacing never split them.
function clustersOf(line, advanceOf, wordExtra) {
  const clusters = [];
  for (const character of line) {
    const advance = advanceOf(character);
    const previous = clusters[clusters.length - 1];
    if (previous && /^\p{M}$/u.test(character)) {
      previous.characters.push({ character, advance });
      previous.advance += advance;
      continue;
    }
    const isSpace = character === ' ';
    // A space never moves the pen backwards, so a negative word spacing stops at the space closing up.
    const spaceExtra = isSpace ? Math.max(wordExtra, -advance) : 0;
    clusters.push({ characters: [{ character, advance }], advance: advance + spaceExtra, isSpace, wordExtra: spaceExtra });
  }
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
    cursor += cluster.wordExtra;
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
 * Justify needs `boxWidth`: it stretches the spaces between words so every row but the last of a paragraph fills the box.
 */
export function layoutWithOptions(lines, { glyphOf, factor, size, font }, options) {
  const { letterSpacing, wordSpacing, lineSpacing, verticalAlign, boxWidth, align } = options;
  const letterGap = letterSpacing * size;
  const advanceOf = character => glyphOf(character)[0] * factor;
  const overlongWords = [];
  const paragraphRows = lines.map(line => {
    const clusters = clustersOf(line, advanceOf, wordSpacing * size);
    return boxWidth === undefined ? [clusters] : wrapParagraph(clusters, boxWidth, letterGap, overlongWords);
  });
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
      const canJustify = align === 'justify' && rowIndex < rowsOfParagraph.length - 1 && boxWidth !== undefined;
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
