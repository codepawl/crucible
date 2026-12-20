import { rankIslands } from './flush-islands.js';

// Camera motion, lights and exposure do not change world-space contact ranks.
// Compare the matrix values because moving parts update them in place. Live and
// posed meshes have a fresh view geometry and must be measured every frame.
function unchanged(view, saved) {
  const { source, name, geometry, material, matrix, depthLayer } = view;
  if (source !== saved.source || name !== saved.name || depthLayer !== saved.depthLayer ||
      geometry !== saved.geometry || geometry !== source.geometry ||
      geometry.positions !== saved.positions || geometry.indices !== saved.indices ||
      material.alphaMode !== saved.alphaMode || material.doubleSided !== saved.doubleSided ||
      material.opacity !== saved.opacity || material.transmission !== saved.transmission ||
      material.tag !== saved.tag || material.snippet !== saved.snippet) return false;
  for (let i = 0; i < 16; i++) if (matrix[i] !== saved.matrix[i]) return false;
  return true;
}

function snapshot({ source, name, geometry, material, matrix, depthLayer }) {
  const { positions, indices } = geometry;
  const { alphaMode, doubleSided, opacity, transmission, tag, snippet } = material;
  return { source, name, geometry, positions, indices, alphaMode, doubleSided, opacity, transmission, tag, snippet, matrix: matrix.slice(), depthLayer };
}

export function contactRanks(accurate) {
  let previous;
  let ranked;
  let diagnostics;
  return (views, notes) => {
    if (previous?.length === views.length && views.every((view, index) => unchanged(view, previous[index]))) {
      for (const note of diagnostics) notes.push({ ...note });
      return ranked;
    }
    previous = null;
    const start = notes.length;
    const resolved = rankIslands(views, accurate, notes);
    ranked = new Map();
    for (const [view, values] of resolved) ranked.set(view.source, values);
    if (views.every(view => view.geometry === view.source.geometry)) {
      previous = views.map(snapshot);
      diagnostics = notes.slice(start).map(note => ({ ...note }));
    }
    return ranked;
  };
}
