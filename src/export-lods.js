const LOD_EXTENSION = 'MSFT_lod';
const meshesByDocument = new WeakMap();

/**
 * Write the coarser levels of a part (`part.geometry.exportLods`, see src/mesh-recipe-lods.js) as sibling mesh nodes named
 * `<name>_LOD1`, `<name>_LOD2`, ... with the part's own matrix, and list them on the part's node with MSFT_lod, finest
 * first. Level nodes hang off no parent and sit in no scene, which is how MSFT_lod lists them, so a reader that ignores the
 * extension still draws level 0 only.
 */
export function writeLodNodes({ document, writer, node, part, geometryFor, materialIndexFor, identify }) {
  if (!meshesByDocument.has(document)) meshesByDocument.set(document, new Map());
  const meshes = meshesByDocument.get(document);
  const material = materialIndexFor(part);
  const meshIndexFor = geometry => {
    const key = `${identify(geometry)}:${material}`;
    if (!meshes.has(key)) {
      document.meshes.push({ primitives: [{ ...geometryFor({ ...part, geometry }), material }] });
      meshes.set(key, document.meshes.length - 1);
    }
    return meshes.get(key);
  };
  const ids = part.geometry.exportLods.map((level, index) => {
    document.nodes.push({ name: `${node.name}_LOD${index + 1}`, mesh: meshIndexFor(level.geometry), ...(node.matrix ? { matrix: [...node.matrix] } : {}) });
    return document.nodes.length - 1;
  });
  node.extensions = { ...node.extensions, [LOD_EXTENSION]: { ids } };
  writer.addExtension(LOD_EXTENSION);
}
