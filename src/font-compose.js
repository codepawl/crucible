// Builds full glyph records from the extended font table (src/font-latin-extended.js): a composed letter is the outlines
// of its base letter and marks, each moved to where the font places it. The result has the same shape as the ASCII table,
// [advance, contour...], so the text builders need no second code path.

function shiftedContour(contour, offsetX, offsetY) {
  const shifted = new Array(contour.length);
  for (let index = 0; index < contour.length; index += 3) {
    shifted[index] = contour[index] + offsetX;
    shifted[index + 1] = contour[index + 1] + offsetY;
    shifted[index + 2] = contour[index + 2];
  }
  return shifted;
}

function partOutline(reference, asciiGlyphs, extendedData) {
  const record = reference.length === 1
    ? (asciiGlyphs[reference] ?? extendedData.glyphs[reference])
    : extendedData.parts[reference];
  if (!record) throw new RangeError(`The extended font table names a part ${JSON.stringify(reference)} that it does not hold.`);
  return record.slice(1);
}

function composedRecord(entry, asciiGlyphs, extendedData) {
  const contours = [];
  const partContourCounts = [];
  for (let index = 1; index < entry.length; index += 3) {
    const [reference, offsetX, offsetY] = [entry[index], entry[index + 1], entry[index + 2]];
    const outline = partOutline(reference, asciiGlyphs, extendedData);
    for (const contour of outline) contours.push(shiftedContour(contour, offsetX, offsetY));
    if (outline.length > 0) partContourCounts.push(outline.length);
  }
  return { record: [entry[0], ...contours], partContourCounts };
}

/**
 * Every glyph of the extended table as `glyphs[character] = [advance, contour...]`. For a composed letter,
 * `partContourCounts[character]` lists how many contours each part (base letter, then marks) contributes, in order.
 * A mark may overlap its base letter, so the parts are built as separate solids and never as holes of one another.
 */
export function expandExtendedGlyphs(asciiGlyphs, extendedData) {
  const glyphs = {};
  const partContourCounts = {};
  for (const [character, record] of Object.entries(extendedData.glyphs)) glyphs[character] = record;
  for (const [character, entry] of Object.entries(extendedData.composed)) {
    const composed = composedRecord(entry, asciiGlyphs, extendedData);
    glyphs[character] = composed.record;
    partContourCounts[character] = composed.partContourCounts;
  }
  return { glyphs, partContourCounts };
}
