// Procedural texture maps for the texture scenes of `npm run parity:backends` (#4360). Browser code: the page gives each part of
// a recipe the maps a scene names, so both renderers read the same canvases. Fine detail on purpose: a 512 px checker and a bump
// pattern a few texels wide go through the mip chain, the anisotropic filter and the normal-map spread on a receding surface.
import { describeCompressedImage } from '../src/compressed-texture.js';

const SIZE = 512;
const COMPRESSED_SIZE = 64;
const BC3_GL_FORMAT = 0x83f3;
const BC7_GL_FORMAT = 0x8e8c;
const MAP_SETS = Object.freeze({
  'tex-colour': ['map'],
  'tex-aux-maps': ['map', 'aovMap', 'transmissionMap'],
  'tex-ktx2-bc3': ['bc3Map'],
  'tex-ktx2-bc7': ['bc7Map', 'bc7MetallicRoughnessMap'],
  'tex-nearest-mip': ['map'],
  'tex-nearest-mag': ['map'],
  'tex-normal': ['normalMap'],
  // The same normal map on vertex tangents turned away from the UV axes, so a renderer that builds its frame from derivatives shows.
  'tex-normal-tangents': ['stripeNormalMap'],
  'tex-metal-rough': ['metallicRoughnessMap'],
  'tex-occlusion': ['occlusionMap'],
  'tex-emissive': ['emissiveMap'],
  // A baked light map alone: it adds light on its own second UV set (lightUvs), whatever the colour of the surface.
  'tex-light': ['lightMap'],
  'tex-light-water': ['lightMap'],
  'tex-uv1-mask': ['cutoutMap', 'normalMap'],
  'tex-uv1-mixed': ['map', 'normalMap', 'metallicRoughnessMap', 'occlusionMap', 'emissiveMap'],
  'tex-uv1-baked': ['map', 'metallicRoughnessMap', 'lightMap'],
  'tex-uv1-detail-only': ['detailNormalMap'],
  'tex-uv1-detail': ['normalMap', 'detailNormalMap'],
  'tex-uv1-detail-tangents': ['stripeNormalMap', 'detailNormalMap'],
  'tex-uv1-primary-detail': ['normalMap', 'detailNormalMap'],
  'tex-detail': ['map', 'normalMap', 'detailNormalMap'],
  'tex-detail-tangents': ['stripeNormalMap', 'detailNormalMap'],
  'tex-detail-only-tangents': ['detailNormalMap'],
  'tex-detail-only': ['detailNormalMap'],
  'tex-height-detail': ['map', 'normalMap', 'heightMap', 'detailNormalMap'],
  // A colour map with see-through squares, box-projected, so the mask cut and the blend alpha come from the projection (the geometry has no UVs).
  'tex-box-mask': ['cutoutMap', 'normalMap'],
  'tex-box-blend': ['cutoutMap', 'normalMap'],
  'tex-box-add': ['cutoutMap', 'normalMap'],
  'tex-blend': ['cutoutMap', 'normalMap'],
  'tex-all': ['map', 'normalMap', 'metallicRoughnessMap', 'occlusionMap', 'emissiveMap'],
  // The colour and normal maps are what the relief shifts; the height map is the deep grooves between rounded bricks.
  'tex-height': ['map', 'normalMap', 'heightMap'],
});

// Material fields a set adds on top of its maps. A box-mapped set keeps the geometry as it is, since box mapping needs no UVs.
// A blend set blends one part in ${BLEND_PART_STRIDE}, so the picture tests the alpha of the map and not the order of a scene made only of blended parts.
const BLEND_PART_STRIDE = 3;
// Builders whose texture lands under another material field name.
const DESCRIPTOR_FIELD_NAMES = Object.freeze({
  stripeNormalMap: 'normalMap',
  cutoutMap: 'map',
  bc3Map: 'map',
  bc7Map: 'map',
  bc7MetallicRoughnessMap: 'metallicRoughnessMap',
});
const SET_MATERIAL_FIELDS = Object.freeze({
  'tex-uv1-mask': { alphaMode: 'mask', alphaCutoff: 0.5 },
  'tex-box-mask': { boxMapScale: 1.5, alphaMode: 'mask', alphaCutoff: 0.5 },
  'tex-box-blend': { boxMapScale: 1.5, alphaMode: 'blend', opacity: 0.9 },
  'tex-box-add': { boxMapScale: 1.5, alphaMode: 'add', opacity: 0.75 },
  'tex-blend': { alphaMode: 'blend', opacity: 0.9 },
});

// Metres the height map sinks below the surface (a visible 12 cm on the scene's metre-sized parts).
const PARITY_HEIGHT_SCALE = 0.12;
// The scene that also has a detail map sinks deeper, so a detail read at the wrong UV shows.
const PARITY_HEIGHT_SCALE_WITH_DETAIL = 0.3;
// The scene is lit already, so the light map adds a visible share of its colour, enough for the check to see the map.
const PARITY_LIGHT_MAP_SCALE = 1.5;

export const PARITY_TEXTURE_SET_NAMES = Object.freeze(Object.keys(MAP_SETS));

function paintedCanvas(paint) {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const context = canvas.getContext('2d');
  paint(context);
  return canvas;
}

function colourMap() {
  return paintedCanvas(context => {
    for (let row = 0; row < 32; row++) {
      for (let column = 0; column < 32; column++) {
        const light = (row + column) % 2 === 0;
        context.fillStyle = light ? `rgb(${230 - row * 3}, ${190 + column}, 150)` : `rgb(${60 + column * 2}, 90, ${120 + row * 3})`;
        context.fillRect(column * 16, row * 16, 16, 16);
      }
    }
  });
}

// Squares that are opaque or mostly see-through, with a soft edge so the blend and the cut are not the same picture.
function cutoutMap() {
  return paintedCanvas(context => {
    const image = context.createImageData(SIZE, SIZE);
    for (let row = 0; row < SIZE; row++) {
      for (let column = 0; column < SIZE; column++) {
        const solid = (Math.floor(row / 64) + Math.floor(column / 64)) % 2 === 0;
        const edge = Math.min(1, Math.abs(Math.sin(column * 0.05) + Math.cos(row * 0.04)) * 0.5 + 0.35);
        const offset = (row * SIZE + column) * 4;
        image.data[offset] = solid ? 220 - row / 4 : 70;
        image.data[offset + 1] = solid ? 150 + column / 8 : 110;
        image.data[offset + 2] = solid ? 90 : 200;
        image.data[offset + 3] = Math.round((solid ? 1 : 0.25 * edge + 0.2) * 255);
      }
    }
    context.putImageData(image, 0, 0);
  });
}

// Bumps encoded as a tangent-space normal: the slope of two crossing sine waves.
function normalMap() {
  return paintedCanvas(context => {
    const image = context.createImageData(SIZE, SIZE);
    for (let row = 0; row < SIZE; row++) {
      for (let column = 0; column < SIZE; column++) {
        const slopeX = 0.7 * Math.cos(column * 0.55) * Math.sin(row * 0.11);
        const slopeY = 0.7 * Math.cos(row * 0.45) * Math.sin(column * 0.09);
        const length = Math.hypot(slopeX, slopeY, 1);
        const offset = (row * SIZE + column) * 4;
        image.data[offset] = Math.round((slopeX / length * 0.5 + 0.5) * 255);
        image.data[offset + 1] = Math.round((slopeY / length * 0.5 + 0.5) * 255);
        image.data[offset + 2] = Math.round((1 / length * 0.5 + 0.5) * 255);
        image.data[offset + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
  });
}

// Ridges that run across the U axis and nothing else, so turning the tangent frame turns the stripes on the surface.
function stripeNormalMap() {
  return paintedCanvas(context => {
    const image = context.createImageData(SIZE, SIZE);
    for (let row = 0; row < SIZE; row++) {
      for (let column = 0; column < SIZE; column++) {
        const slopeX = 0.9 * Math.cos(column * 0.18);
        const length = Math.hypot(slopeX, 1);
        const offset = (row * SIZE + column) * 4;
        image.data[offset] = Math.round((slopeX / length * 0.5 + 0.5) * 255);
        image.data[offset + 1] = 128;
        image.data[offset + 2] = Math.round((1 / length * 0.5 + 0.5) * 255);
        image.data[offset + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
  });
}

// Green is roughness (stripes), blue is metal (a ramp), as glTF packs them.
function metallicRoughnessMap() {
  return paintedCanvas(context => {
    for (let column = 0; column < SIZE; column += 8) {
      const stripe = (column / 8) % 2 === 0;
      context.fillStyle = `rgb(0, ${stripe ? 70 : 230}, ${Math.round(column / SIZE * 255)})`;
      context.fillRect(column, 0, 8, SIZE);
    }
  });
}

function occlusionMap() {
  return paintedCanvas(context => {
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, SIZE, SIZE);
    for (let blot = 0; blot < 40; blot++) {
      const centerX = (blot * 97) % SIZE;
      const centerY = (blot * 211) % SIZE;
      const gradient = context.createRadialGradient(centerX, centerY, 2, centerX, centerY, 40);
      gradient.addColorStop(0, 'rgba(20, 20, 20, 0.95)');
      gradient.addColorStop(1, 'rgba(20, 20, 20, 0)');
      context.fillStyle = gradient;
      context.fillRect(centerX - 40, centerY - 40, 80, 80);
    }
  });
}

function emissiveMap() {
  return paintedCanvas(context => {
    context.fillStyle = '#000000';
    context.fillRect(0, 0, SIZE, SIZE);
    context.strokeStyle = '#ff8a2a';
    context.lineWidth = 3;
    for (let line = 0; line <= SIZE; line += 64) {
      context.beginPath();
      context.moveTo(line, 0);
      context.lineTo(line, SIZE);
      context.moveTo(0, line);
      context.lineTo(SIZE, line);
      context.stroke();
    }
  });
}

// A second bump pattern, wider than normalMap so it survives the mip chain at this distance, which blends with it into something neither shows alone.
function detailNormalMap() {
  return paintedCanvas(context => {
    const image = context.createImageData(SIZE, SIZE);
    for (let row = 0; row < SIZE; row++) {
      for (let column = 0; column < SIZE; column++) {
        const slopeX = 0.9 * Math.sin(column * 0.07 + row * 0.02);
        const slopeY = 0.9 * Math.cos(row * 0.06 - column * 0.02);
        const length = Math.hypot(slopeX, slopeY, 1);
        const offset = (row * SIZE + column) * 4;
        image.data[offset] = Math.round((slopeX / length * 0.5 + 0.5) * 255);
        image.data[offset + 1] = Math.round((slopeY / length * 0.5 + 0.5) * 255);
        image.data[offset + 2] = Math.round((1 / length * 0.5 + 0.5) * 255);
        image.data[offset + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
  });
}

// Rounded bricks: 1 on a brick face, falling to 0 in the mortar grooves, a few texels of ramp so the march has a slope to follow.
function heightMap() {
  return paintedCanvas(context => {
    const image = context.createImageData(SIZE, SIZE);
    const brickWidth = 128;
    const brickHeight = 64;
    for (let row = 0; row < SIZE; row++) {
      const brickRow = Math.floor(row / brickHeight);
      const rowOffset = brickRow % 2 === 0 ? 0 : brickWidth / 2;
      for (let column = 0; column < SIZE; column++) {
        const acrossBrick = (column + rowOffset) % brickWidth;
        const downBrick = row % brickHeight;
        const edgeDistance = Math.min(acrossBrick, brickWidth - acrossBrick, downBrick, brickHeight - downBrick);
        const level = Math.min(1, edgeDistance / 10);
        const offset = (row * SIZE + column) * 4;
        const value = Math.round(level * 255);
        image.data[offset] = value;
        image.data[offset + 1] = value;
        image.data[offset + 2] = value;
        image.data[offset + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
  });
}

// A warm glow around the middle with a cold diagonal band across it: strongly uneven, so a wrong UV or a wrong scale moves many pixels.
function lightMap() {
  return paintedCanvas(context => {
    const glow = context.createRadialGradient(SIZE * 0.45, SIZE * 0.5, SIZE * 0.02, SIZE * 0.45, SIZE * 0.5, SIZE * 0.6);
    glow.addColorStop(0, '#ffb066');
    glow.addColorStop(0.5, '#7a4a2a');
    glow.addColorStop(1, '#101820');
    context.fillStyle = glow;
    context.fillRect(0, 0, SIZE, SIZE);
    context.fillStyle = 'rgba(90, 150, 255, 0.55)';
    context.beginPath();
    context.moveTo(0, SIZE * 0.7);
    context.lineTo(SIZE, SIZE * 0.2);
    context.lineTo(SIZE, SIZE * 0.4);
    context.lineTo(0, SIZE * 0.9);
    context.fill();
  });
}

function rgb565(red, green, blue) {
  return ((red >> 3) << 11) | ((green >> 2) << 5) | (blue >> 3);
}

// One 4x4 BC3 (DXT5) opaque block interpolating between two RGB565 endpoints across a diagonal pattern.
function writeBc3Block(target, offset, colorA, colorB) {
  target[offset] = 255;
  target[offset + 1] = 255;
  target.fill(0, offset + 2, offset + 8);
  const first = Math.max(colorA, colorB);
  const second = Math.min(colorA, colorB);
  target[offset + 8] = first & 0xff;
  target[offset + 9] = first >> 8;
  target[offset + 10] = second & 0xff;
  target[offset + 11] = second >> 8;
  // 2-bit indices per row: 0=first, 2=2/3 first + 1/3 second, 3=1/3 first + 2/3 second, 1=second.
  target[offset + 12] = 0b01_11_10_00;
  target[offset + 13] = 0b11_10_00_01;
  target[offset + 14] = 0b10_00_01_11;
  target[offset + 15] = 0b00_01_11_10;
}

function bc3MipChain() {
  const levels = [];
  for (let size = COMPRESSED_SIZE; size >= 1; size >>= 1) {
    const blocks = Math.max(1, Math.ceil(size / 4));
    const data = new Uint8Array(blocks * blocks * 16);
    for (let blockY = 0; blockY < blocks; blockY++) {
      for (let blockX = 0; blockX < blocks; blockX++) {
        const checker = (blockX + blockY) % 2 === 0;
        const primary = checker ? rgb565(224, 168, 96) : rgb565(56, 112, 184);
        const secondary = checker ? rgb565(120, 72, 48) : rgb565(184, 212, 240);
        writeBc3Block(data, (blockY * blocks + blockX) * 16, primary, secondary);
      }
    }
    levels.push({ width: size, height: size, data });
  }
  return describeCompressedImage(BC3_GL_FORMAT, levels, 'map', 'srgb');
}

// One 4x4 BC7 Mode 6 block (7-bit RGBA endpoints + unique P-bits + 4-bit indices).
function writeBc7Mode6Block(target, offset, first, second) {
  let bits = 1n << 6n;
  let shift = 7n;
  const push = (value, width) => {
    bits |= BigInt(value & ((1 << width) - 1)) << shift;
    shift += BigInt(width);
  };
  for (let channel = 0; channel < 4; channel++) {
    push(first[channel] >> 1, 7);
    push(second[channel] >> 1, 7);
  }
  push(first[0] & 1, 1);
  push(second[0] & 1, 1);
  // Index 0 uses 3 bits (MSB implicitly 0); indices 1..15 use 4 bits each.
  push(0, 3);
  for (let texel = 1; texel < 16; texel++) {
    const gradient = ((texel & 3) + (texel >> 2)) * 2 + 1;
    push(Math.min(15, gradient), 4);
  }
  for (let byte = 0; byte < 16; byte++) {
    target[offset + byte] = Number((bits >> BigInt(byte * 8)) & 0xffn);
  }
}

function bc7ColorMipChain() {
  const levels = [];
  for (let size = COMPRESSED_SIZE; size >= 1; size >>= 1) {
    const blocks = Math.max(1, Math.ceil(size / 4));
    const data = new Uint8Array(blocks * blocks * 16);
    for (let blockY = 0; blockY < blocks; blockY++) {
      for (let blockX = 0; blockX < blocks; blockX++) {
        const warm = (blockX + blockY) % 2 === 0;
        const first = warm ? [232, 148, 88, 255] : [64, 132, 204, 255];
        const second = warm ? [164, 84, 52, 255] : [132, 200, 224, 255];
        writeBc7Mode6Block(data, (blockY * blocks + blockX) * 16, first, second);
      }
    }
    levels.push({ width: size, height: size, data });
  }
  return describeCompressedImage(BC7_GL_FORMAT, levels, 'map', 'srgb');
}

// Single-level linear BC7 metallic-roughness map (G=roughness, B=metal), exercising single-level minFilter downgrade.
function bc7MetallicRoughnessImage() {
  const blocks = COMPRESSED_SIZE / 4;
  const data = new Uint8Array(blocks * blocks * 16);
  for (let blockY = 0; blockY < blocks; blockY++) {
    for (let blockX = 0; blockX < blocks; blockX++) {
      const rough = blockX % 2 === 0 ? 72 : 216;
      const metal = Math.round((blockY / Math.max(1, blocks - 1)) * 240);
      writeBc7Mode6Block(data, (blockY * blocks + blockX) * 16, [0, rough, metal, 255], [0, rough, Math.min(255, metal + 16), 255]);
    }
  }
  return describeCompressedImage(BC7_GL_FORMAT, [{ width: COMPRESSED_SIZE, height: COMPRESSED_SIZE, data }], 'metallicRoughnessMap', 'linear');
}

const BUILDERS = Object.freeze({
  heightMap: () => ({ image: heightMap(), colorSpace: 'linear' }),
  map: () => ({ image: colourMap() }),
  bc3Map: () => ({ image: bc3MipChain(), colorSpace: 'srgb' }),
  bc7Map: () => ({ image: bc7ColorMipChain(), colorSpace: 'srgb' }),
  bc7MetallicRoughnessMap: () => ({ image: bc7MetallicRoughnessImage(), colorSpace: 'linear' }),
  aovMap: () => ({ image: occlusionMap(), colorSpace: 'linear' }),
  transmissionMap: () => ({ image: metallicRoughnessMap(), colorSpace: 'linear' }),
  cutoutMap: () => ({ image: cutoutMap() }),
  normalMap: () => ({ image: normalMap(), colorSpace: 'linear' }),
  stripeNormalMap: () => ({ image: stripeNormalMap(), colorSpace: 'linear' }),
  metallicRoughnessMap: () => ({ image: metallicRoughnessMap(), colorSpace: 'linear' }),
  occlusionMap: () => ({ image: occlusionMap(), colorSpace: 'linear' }),
  emissiveMap: () => ({ image: emissiveMap() }),
  detailNormalMap: () => ({ image: detailNormalMap(), colorSpace: 'linear' }),
  lightMap: () => ({ image: lightMap() }),
});

// The detail map tiles three times over the surface and also roughens it.
const DETAIL_OPTIONS = Object.freeze({ detailUvScale: 3, detailNormalScale: [3, 3], detailRoughnessStrength: 0.8 });

// A geometry without texture coordinates gets a box projection (the axis the normal faces most), once per geometry so parts that share one still share it.
function withProjectedUvs(geometry, cache) {
  if (geometry.uvs) return geometry;
  if (!cache.has(geometry)) {
    const vertexCount = geometry.positions.length / 3;
    const uvs = new Float32Array(vertexCount * 2);
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const [x, y, z] = geometry.positions.subarray(vertex * 3, vertex * 3 + 3);
      const [normalX, normalY, normalZ] = geometry.normals.subarray(vertex * 3, vertex * 3 + 3).map(Math.abs);
      const projected = normalX >= normalY && normalX >= normalZ ? [z, y] : normalY >= normalZ ? [x, z] : [x, y];
      uvs[vertex * 2] = projected[0] * 1.5;
      uvs[vertex * 2 + 1] = projected[1] * 1.5;
    }
    cache.set(geometry, { ...geometry, uvs });
  }
  return cache.get(geometry);
}

// Tangents along the UV axes of the box projection above, then turned about each normal, so they differ from the frame a renderer derives.
const PARITY_TANGENT_TURN = Math.PI * 0.3;
function withTurnedTangents(geometry, cache) {
  if (!cache.has(geometry)) {
    const vertexCount = geometry.positions.length / 3;
    const tangents = new Float32Array(vertexCount * 4);
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const normal = [...geometry.normals.subarray(vertex * 3, vertex * 3 + 3)];
      const [normalX, normalY, normalZ] = normal.map(Math.abs);
      const [alongU, alongV] = normalX >= normalY && normalX >= normalZ ? [[0, 0, 1], [0, 1, 0]] : normalY >= normalZ ? [[1, 0, 0], [0, 0, 1]] : [[1, 0, 0], [0, 1, 0]];
      const lift = alongU[0] * normal[0] + alongU[1] * normal[1] + alongU[2] * normal[2];
      const flat = alongU.map((value, axis) => value - normal[axis] * lift);
      const length = Math.hypot(...flat) || 1;
      const tangent = flat.map(value => value / length);
      const across = [normal[1] * tangent[2] - normal[2] * tangent[1], normal[2] * tangent[0] - normal[0] * tangent[2], normal[0] * tangent[1] - normal[1] * tangent[0]];
      const handedness = across[0] * alongV[0] + across[1] * alongV[1] + across[2] * alongV[2] < 0 ? -1 : 1;
      const turned = tangent.map((value, axis) => value * Math.cos(PARITY_TANGENT_TURN) + across[axis] * Math.sin(PARITY_TANGENT_TURN));
      tangents.set([...turned, handedness], vertex * 4);
    }
    cache.set(geometry, { ...geometry, tangents });
  }
  return cache.get(geometry);
}

// The light map reads its own UV set: the same box projection, spread over the unit square and not tiled, which is how a baked light map lies on a part.
function withLightUvs(geometry, cache) {
  if (!cache.has(geometry)) {
    const vertexCount = geometry.positions.length / 3;
    const lightUvs = new Float32Array(vertexCount * 2);
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const [x, y, z] = geometry.positions.subarray(vertex * 3, vertex * 3 + 3);
      const [normalX, normalY, normalZ] = geometry.normals.subarray(vertex * 3, vertex * 3 + 3).map(Math.abs);
      const projected = normalX >= normalY && normalX >= normalZ ? [z, y] : normalY >= normalZ ? [x, z] : [x, y];
      lightUvs[vertex * 2] = projected[0] * 0.5 + 0.5;
      lightUvs[vertex * 2 + 1] = projected[1] * 0.5 + 0.5;
    }
    cache.set(geometry, { ...geometry, lightUvs });
  }
  return cache.get(geometry);
}

/** Returns `parts` with the maps of the named set on every surface part (the scene's own parts are frozen). Both renderers read the same descriptors. */
export function applyParityTextures(parts, setName) {
  const fields = MAP_SETS[setName];
  if (!fields) throw new Error(`Unknown texture set ${setName}. Names: ${PARITY_TEXTURE_SET_NAMES.join(', ')}.`);
  const descriptors = Object.fromEntries(fields.map(field => [DESCRIPTOR_FIELD_NAMES[field] ?? field, BUILDERS[field]()]));
  if (setName === 'tex-nearest-mip') descriptors.map.minFilter = 9985;
  if (setName === 'tex-nearest-mag') Object.assign(descriptors.map, { minFilter: 9985, magFilter: 9728 });
  if (setName.startsWith('tex-uv1-detail')) descriptors.detailNormalMap.uvChannel = 1;
  if (setName === 'tex-uv1-primary-detail') descriptors.normalMap.uvChannel = 1;
  if (setName === 'tex-uv1-mask') descriptors.map.uvChannel = 1;
  if (setName === 'tex-uv1-mixed') {
    descriptors.normalMap.uvChannel = 1;
    descriptors.occlusionMap.uvChannel = 1;
    descriptors.emissiveMap.uvChannel = 1;
  }
  if (setName === 'tex-uv1-baked') descriptors.metallicRoughnessMap.uvChannel = 1;
  const setFields = SET_MATERIAL_FIELDS[setName] ?? {};
  const geometryCache = new Map();
  const lightGeometryCache = new Map();
  const tangentCache = new Map();
  const emissive = fields.includes('emissiveMap') ? { emissiveColor: [1, 1, 1], emission: 1.5 } : {};
  const relief = fields.includes('heightMap') ? { heightScale: fields.includes('detailNormalMap') ? PARITY_HEIGHT_SCALE_WITH_DETAIL : PARITY_HEIGHT_SCALE } : {};
  const detail = fields.includes('detailNormalMap') ? DETAIL_OPTIONS : {};
  const light = fields.includes('lightMap') ? { lightMapScale: PARITY_LIGHT_MAP_SCALE } : {};
  const projectedOf = geometry => withProjectedUvs(geometry, geometryCache);
  const geometryFor = geometry => {
    if (setFields.boxMapScale) return geometry;
    const projected = projectedOf(geometry);
    const mesh = setName.endsWith('-tangents') ? withTurnedTangents(projected, tangentCache) : projected;
    return fields.includes('lightMap') || setName.startsWith('tex-uv1-') ? withLightUvs(mesh, lightGeometryCache) : mesh;
  };
  const fieldsOf = index => ((setFields.alphaMode !== 'blend' && setFields.alphaMode !== 'add') || index % BLEND_PART_STRIDE === 0 ? setFields : { ...setFields, alphaMode: undefined, opacity: undefined });
  const allowedTags = setName === 'tex-light-water' ? ['surface', 'gltf', 'water'] : ['surface', 'gltf'];
  return parts.map((part, index) => (part.material.tag && !allowedTags.includes(part.material.tag) ? part : { ...part, geometry: geometryFor(part.geometry), lods: undefined, material: { ...part.material, ...descriptors, ...emissive, ...relief, ...detail, ...light, ...fieldsOf(index) } }));
}
