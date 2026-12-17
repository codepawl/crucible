/** Is this compiled part excluded from final renders and exports. */
export function isPartSkippedInRender(part) {
  return Boolean(part?.properties?.render === false || part?.collectionRender === false);
}

/** Keeps renderable parts and throws RangeError naming the fix if every part was marked render: false. */
export function filterRenderableParts(parts, formatLabel = '') {
  if (!Array.isArray(parts) || parts.length === 0 || !parts.some(isPartSkippedInRender)) return parts;
  const keptParts = parts.filter(part => !isPartSkippedInRender(part));
  if (keptParts.length === 0) {
    const asFormat = formatLabel ? ` as ${formatLabel}` : '';
    throw new RangeError(`No parts to export${asFormat} because every part has render: false (or belongs to a collection with render: false). Turn render back on for at least one part or collection, then export again.`);
  }
  return keptParts;
}
