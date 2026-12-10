// Pure image work for the Map viewer panel (#3875): which maps a part has, how a texel maps to UV and back, the zoom and
// pan transform, the readout text and the UV edge list. Nothing here touches a DOM, so every piece tests on its own.
// A map is stored the way the bake writes it: row 0 is the top of the image and v runs down it (v = row / height).

export const MAP_VIEW_LIMITS = Object.freeze({ minimumZoomFactor: 0.25, maximumTexelsPerPixel: 32, maximumEdges: 40000 });

// One entry for each map a part can show. `source` names the material field; `channel` picks one of the RGBA bytes of a
// packed map (roughness sits in green and metallic in blue of the packed surface map).
const CHANNEL_DEFINITIONS = Object.freeze([
  Object.freeze({ id: 'color', label: 'Base colour', kind: 'color', source: 'map' }),
  Object.freeze({ id: 'roughness', label: 'Roughness', kind: 'scalar', source: 'metallicRoughnessMap', channel: 1 }),
  Object.freeze({ id: 'metallic', label: 'Metallic', kind: 'scalar', source: 'metallicRoughnessMap', channel: 2 }),
  Object.freeze({ id: 'normal', label: 'Normal', kind: 'normal', source: 'normalMap' }),
  Object.freeze({ id: 'height', label: 'Height', kind: 'scalar', source: 'heightMap', channel: 0 }),
  Object.freeze({ id: 'emission', label: 'Emission', kind: 'color', source: 'emissiveMap' }),
  Object.freeze({ id: 'paint-mask', label: 'Paint mask', kind: 'scalar', source: 'paintMask', channel: 0 }),
]);

export const MAP_CHANNEL_IDS = Object.freeze(CHANNEL_DEFINITIONS.map(definition => definition.id));

function imageOf(candidate) {
  const image = candidate?.image ?? candidate;
  const valid = image && Number.isInteger(image.width) && Number.isInteger(image.height) && image.width > 0 && image.height > 0;
  return valid && image.data && image.data.length >= image.width * image.height * 4 ? image : null;
}

/**
 * The maps a part has, in a fixed order, each as { id, label, kind, channel, image }. `material` is the part's render
 * material; `paintMask` is an optional baked { width, height, data } of the part's paint strokes. Maps a part lacks are left out.
 */
export function mapChannelsOf(material, paintMask = null) {
  const sources = { ...(material ?? {}), paintMask };
  const found = [];
  for (const definition of CHANNEL_DEFINITIONS) {
    const image = imageOf(sources[definition.source]);
    if (image) found.push({ id: definition.id, label: definition.label, kind: definition.kind, channel: definition.channel ?? null, image });
  }
  return found;
}

/** The texel column and row under a UV, clamped to the image; null when the UV lies outside the unit square. */
export function uvToTexel(u, v, width, height) {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return null;
  return { column: Math.min(width - 1, Math.floor(u * width)), row: Math.min(height - 1, Math.floor(v * height)) };
}

/** The UV at the centre of a texel. */
export function texelToUv(column, row, width, height) {
  return { u: (column + 0.5) / width, v: (row + 0.5) / height };
}

/** The zoom and pan that put a whole image inside a box with a margin: { zoom, panX, panY } in screen pixels. */
export function fitView(boxWidth, boxHeight, imageWidth, imageHeight, margin = 8) {
  const available = { width: Math.max(1, boxWidth - margin * 2), height: Math.max(1, boxHeight - margin * 2) };
  const zoom = Math.min(available.width / imageWidth, available.height / imageHeight);
  return { zoom, panX: (boxWidth - imageWidth * zoom) / 2, panY: (boxHeight - imageHeight * zoom) / 2 };
}

/** The smallest and largest zoom a view allows: a bit under the fitted zoom, up to 32 screen pixels for one texel. */
export function zoomLimits(boxWidth, boxHeight, imageWidth, imageHeight) {
  const fitted = fitView(boxWidth, boxHeight, imageWidth, imageHeight).zoom;
  return { minimum: fitted * MAP_VIEW_LIMITS.minimumZoomFactor, maximum: Math.max(fitted, MAP_VIEW_LIMITS.maximumTexelsPerPixel) };
}

/** Keeps at least a quarter of the box covered by the image so a pan never loses the map. */
export function clampView(view, boxWidth, boxHeight, imageWidth, imageHeight) {
  const limits = zoomLimits(boxWidth, boxHeight, imageWidth, imageHeight);
  const zoom = Math.min(limits.maximum, Math.max(limits.minimum, view.zoom));
  const shownWidth = imageWidth * zoom;
  const shownHeight = imageHeight * zoom;
  const keepX = Math.min(shownWidth, boxWidth / 4);
  const keepY = Math.min(shownHeight, boxHeight / 4);
  const panX = Math.min(boxWidth - keepX, Math.max(keepX - shownWidth, view.panX));
  const panY = Math.min(boxHeight - keepY, Math.max(keepY - shownHeight, view.panY));
  return { zoom, panX, panY };
}

/** Zooms by `factor` keeping the image point under the screen point (x, y) where it is. */
export function zoomViewAt(view, factor, x, y, boxWidth, boxHeight, imageWidth, imageHeight) {
  const limits = zoomLimits(boxWidth, boxHeight, imageWidth, imageHeight);
  const zoom = Math.min(limits.maximum, Math.max(limits.minimum, view.zoom * factor));
  const ratio = zoom / view.zoom;
  const next = { zoom, panX: x - (x - view.panX) * ratio, panY: y - (y - view.panY) * ratio };
  return clampView(next, boxWidth, boxHeight, imageWidth, imageHeight);
}

export function screenToImage(view, x, y) {
  return { x: (x - view.panX) / view.zoom, y: (y - view.panY) / view.zoom };
}

export function imageToScreen(view, x, y) {
  return { x: x * view.zoom + view.panX, y: y * view.zoom + view.panY };
}

const hexByte = value => Math.round(value).toString(16).padStart(2, '0');
const unitText = value => (Math.round(value * 1000) / 1000).toFixed(3);

/** The bytes of one texel, or null outside the image. */
export function texelBytes(image, column, row) {
  if (column < 0 || row < 0 || column >= image.width || row >= image.height) return null;
  const offset = (row * image.width + column) * 4;
  return [image.data[offset], image.data[offset + 1], image.data[offset + 2], image.data[offset + 3]];
}

/** The value of a texel as the text the readout shows: a hex colour, a 0 to 1 number, or a normal's x y z in -1 to 1. */
export function formatTexelValue(channel, bytes) {
  if (!bytes) return '';
  if (channel.kind === 'color') {
    const hex = `#${hexByte(bytes[0])}${hexByte(bytes[1])}${hexByte(bytes[2])}`;
    return bytes[3] < 255 ? `${hex} alpha ${unitText(bytes[3] / 255)}` : hex;
  }
  if (channel.kind === 'normal') return [0, 1, 2].map(index => unitText((bytes[index] / 255) * 2 - 1)).join(' ');
  return unitText(bytes[channel.channel ?? 0] / 255);
}

/** The whole readout line for a pointer at image coordinates (x, y), or an empty string when it is off the map. */
export function readoutText(channel, imageX, imageY) {
  const { width, height } = channel.image;
  const column = Math.floor(imageX);
  const row = Math.floor(imageY);
  const bytes = texelBytes(channel.image, column, row);
  if (!bytes) return '';
  const { u, v } = texelToUv(column, row, width, height);
  return `texel ${column}, ${row}   uv ${unitText(u)}, ${unitText(v)}   ${formatTexelValue(channel, bytes)}`;
}

/**
 * The distinct UV edges of a render geometry { indices, uvs } as [u0, v0, u1, v1, ...], and whether the list was cut at
 * the limit. An edge shared by two triangles is listed once, so a seam (two vertices with equal positions but different
 * UVs) shows as the edges of both islands.
 */
export function uvEdgesOf(geometry, maximumEdges = MAP_VIEW_LIMITS.maximumEdges) {
  const uvs = geometry?.uvs;
  const indices = geometry?.indices;
  if (!uvs || !indices || indices.length < 3) return { edges: new Float32Array(0), boundary: new Float32Array(0), meanLength: 0, truncated: false, hasUvs: Boolean(uvs && uvs.length >= 2) };
  const seen = new Map();
  const edges = [];
  let truncated = false;
  const vertexCount = uvs.length / 2;
  for (let corner = 0; corner + 2 < indices.length && !truncated; corner += 3) {
    for (let side = 0; side < 3; side += 1) {
      const first = indices[corner + side];
      const second = indices[corner + ((side + 1) % 3)];
      if (first >= vertexCount || second >= vertexCount) continue;
      const key = first < second ? first * vertexCount + second : second * vertexCount + first;
      if (seen.has(key)) {
        seen.get(key).uses += 1;
        continue;
      }
      if (seen.size >= maximumEdges) {
        truncated = true;
        break;
      }
      seen.set(key, { uses: 1, start: edges.length });
      edges.push(uvs[first * 2], uvs[first * 2 + 1], uvs[second * 2], uvs[second * 2 + 1]);
    }
  }
  return { edges: Float32Array.from(edges), boundary: boundaryEdgesOf(edges, seen), meanLength: meanEdgeLength(edges), truncated, hasUvs: true };
}

// An edge only one triangle uses is an island border (a seam or an open edge); the diagonals of a dense mesh are not.
function boundaryEdgesOf(edges, seen) {
  const border = [];
  for (const { uses, start } of seen.values()) {
    if (uses === 1) border.push(edges[start], edges[start + 1], edges[start + 2], edges[start + 3]);
  }
  return Float32Array.from(border);
}

function meanEdgeLength(edges) {
  if (edges.length === 0) return 0;
  let total = 0;
  for (let index = 0; index < edges.length; index += 4) total += Math.hypot(edges[index + 2] - edges[index], edges[index + 3] - edges[index + 1]);
  return total / (edges.length / 4);
}

/** Which edges to draw at a zoom: all of them, or only the island borders when the edges would be closer than `minimumPixels` apart. */
export function wireEdgesFor(uv, imageSize, zoom, minimumPixels = 6) {
  const edgePixels = uv.meanLength * imageSize * zoom;
  const outline = edgePixels < minimumPixels && uv.boundary.length > 0;
  return { edges: outline ? uv.boundary : uv.edges, outline };
}

/** The empty-state sentence for a part, or an empty string when the viewer has something to show. */
export function emptyStateText({ hasPart, hasUvs, channelCount }) {
  if (!hasPart) return 'Select a part to see its maps.';
  if (!hasUvs) return 'This part has no UVs, so it has no flat map. Add UVs in the UV Editor tab, then pick the part again.';
  if (channelCount === 0) return 'This part has no map yet. Give its material a pattern or an image, or paint on it in the Paint tab, and the map shows here.';
  return '';
}
