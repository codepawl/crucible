import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAgentScene } from '../src/agent-scene.js';
import { CrucibleRenderer, DEFAULT_TEXTURE_ANISOTROPY, configureTexture, textureDescriptorInfo } from '../src/renderer.js';
import { createTextPanelTextures, layoutTextPanel, normalizeTextPanel, rasterizeTextPanel, stemDarkeningPixels, textPanelTextureSize } from '../src/text-panel.js';

const SIGN = { content: 'OPEN\nCoffee 24h', width: 2, height: 0.8, fontSize: 0.25, color: [1, 0.9, 0.6], background: [0.1, 0.05, 0.02], resolution: 128 };

function digest(frame) {
  return createHash('sha256').update(frame.data).digest('hex');
}

test('the same text panel gives the same bytes on every run (#3237)', () => {
  const first = rasterizeTextPanel(normalizeTextPanel(SIGN));
  const second = rasterizeTextPanel(normalizeTextPanel({ ...SIGN }));
  assert.equal(digest(first), digest(second));
  assert.equal(first.width, 256);
  assert.equal(first.height, 128);
  assert.notEqual(digest(first), digest(rasterizeTextPanel(normalizeTextPanel({ ...SIGN, content: 'CLOSED' }))));
});

test('the glyphs cover pixels and a transparent panel keeps the text colour with alpha as coverage', () => {
  const frame = rasterizeTextPanel(normalizeTextPanel({ content: 'I', width: 0.5, height: 0.5, fontSize: 0.4, color: [1, 0, 0], resolution: 64 }));
  const alphas = Array.from({ length: frame.width * frame.height }, (_, pixel) => frame.data[pixel * 4 + 3]);
  assert.ok(alphas.some(alpha => alpha === 255), 'the stem is fully covered');
  assert.ok(alphas.some(alpha => alpha === 0), 'the corners stay clear');
  for (let pixel = 0; pixel < frame.width * frame.height; pixel++) {
    assert.deepEqual(Array.from(frame.data.subarray(pixel * 4, pixel * 4 + 3)), [255, 0, 0]);
  }
});

test('the texture stays within 1024 pixels a side whatever the face size', () => {
  const size = textPanelTextureSize(normalizeTextPanel({ content: 'WIDE', width: 40, height: 10, fontSize: 4, resolution: 2048 }));
  assert.equal(size.width, 1024);
  assert.equal(size.height, 256);
});

test('text wraps at the panel width and "\\n" always breaks', () => {
  const narrow = layoutTextPanel(normalizeTextPanel({ content: 'one two three four five six', width: 1, height: 1, fontSize: 0.2, resolution: 128 }));
  const wide = layoutTextPanel(normalizeTextPanel({ content: 'one two three four five six', width: 20, height: 1, fontSize: 0.2, resolution: 128 }));
  assert.ok(narrow.lines.length > 1);
  assert.equal(wide.lines.length, 1);
  for (const line of narrow.lines) assert.ok(line.width <= narrow.available + 1e-9, `${line.text} fits ${narrow.available}`);
  assert.equal(narrow.lines.map(line => line.text).join(' '), 'one two three four five six');
  const broken = layoutTextPanel(normalizeTextPanel({ content: 'a\nb', width: 20, height: 1, fontSize: 0.2 }));
  assert.deepEqual(broken.lines.map(line => line.text), ['a', 'b']);
  const unwrapped = layoutTextPanel(normalizeTextPanel({ content: 'one two three four five six', width: 1, height: 1, fontSize: 0.2, wrap: false, resolution: 128 }));
  assert.equal(unwrapped.lines.length, 1);
});

test('a word wider than the panel breaks between characters', () => {
  const layout = layoutTextPanel(normalizeTextPanel({ content: 'WWWWWWWWWWWWWWWW', width: 1, height: 1, fontSize: 0.3, resolution: 128 }));
  assert.ok(layout.lines.length > 1);
  for (const line of layout.lines) assert.ok(line.width <= layout.available + 1e-9);
});

test('input is checked at the boundary with the fix in the message', () => {
  assert.throws(() => normalizeTextPanel({ content: '', width: 1, height: 1 }), /text\.content[\s\S]*1 to 512 characters/);
  assert.throws(() => normalizeTextPanel({ content: 'x'.repeat(513), width: 1, height: 1 }), /text\.content/);
  assert.throws(() => normalizeTextPanel({ content: 'a', width: 1, height: 1, font: 'comic' }), /text\.font[\s\S]*sans/);
  assert.throws(() => normalizeTextPanel({ content: 'a', width: 1, height: 1, align: 'justify' }), /text\.align[\s\S]*left, center, right/);
  assert.throws(() => normalizeTextPanel({ content: 'a', width: 1, height: 1, color: [2, 0, 0] }), /text\.color[\s\S]*0 to 1/);
  assert.throws(() => normalizeTextPanel({ content: 'a', height: 1 }), /text\.width/);
  assert.throws(() => normalizeTextPanel({ content: 'a', width: 1, height: 1, size: 3 }), /text\.size[\s\S]*one of the text fields/);
  assert.throws(() => normalizeTextPanel({ content: 'a\n'.repeat(40), width: 1, height: 1 }), /at most 32 lines/);
});

function recipe({ eye = [0, 1.6, 6], nodes = [], materials = [], motion } = {}) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'sheet', type: 'plane' }, { id: 'block', type: 'box' }],
    materials: [{ id: 'tag', tag: 'unlit', text: { content: 'Ana', width: 1, height: 0.25, color: [1, 1, 1], background: [0, 0, 0] } }, ...materials],
    nodes,
    camera: { eye, target: [0, 1, 0], up: [0, 1, 0], fov: 40 },
    ...(motion ? { motion } : {}),
  };
}

test('a material with text hands the renderer a baked colour map and blends when transparent', () => {
  const scene = createAgentScene(recipe({
    materials: [{ id: 'glass-sign', tag: 'unlit', text: { content: 'OPEN', width: 1, height: 0.4 } }],
    nodes: [{ id: 'sign', geometry: 'sheet', material: 'glass-sign', scale: [1, 0.4, 1] }],
  }));
  const part = scene.parts.find(candidate => candidate.name === 'sign');
  assert.ok(part.material.map.image.data.length > 0);
  assert.equal(part.material.map.colorSpace, 'srgb');
  assert.equal(part.material.alphaMode, 'blend');
});

function worldCorners(part) {
  const matrix = part.matrix;
  const corners = [];
  // A plane is a 17 by 17 grid: its corners are the first and last of the first row, then the first and last of the last row.
  for (const vertex of [0, 16, 272, 288]) {
    const [x, y, z] = part.geometry.positions.subarray(vertex * 3, vertex * 3 + 3);
    corners.push([0, 1, 2].map(axis => matrix[axis] * x + matrix[4 + axis] * y + matrix[8 + axis] * z + matrix[12 + axis]));
  }
  return corners;
}

// corners are [bottom left, bottom right, top left, top right] of the sheet.
function faceNormal(corners) {
  const first = corners[1].map((value, axis) => value - corners[0][axis]);
  const second = corners[2].map((value, axis) => value - corners[0][axis]);
  const cross = [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
  const length = Math.hypot(...cross);
  return cross.map(value => value / length);
}

test('a billboard faces the camera from several eyes, sits above its node and keeps its world size (#3237)', () => {
  for (const eye of [[0, 1.6, 6], [7, 2, 0], [-4, 5, -4]]) {
    const scene = createAgentScene(recipe({
      eye,
      nodes: [
        { id: 'head', geometry: 'block', material: 'tag', translation: [1, 1, 0] },
        { id: 'nametag', parent: 'head', geometry: 'sheet', material: 'tag', billboard: { size: [1, 0.25], offset: [0, 0.8, 0] } },
      ],
    }));
    scene.sampleMotion(0);
    const part = scene.parts.find(candidate => candidate.name === 'nametag');
    const corners = worldCorners(part);
    const center = [0, 1, 2].map(axis => corners.reduce((sum, corner) => sum + corner[axis], 0) / 4);
    assert.ok(Math.hypot(center[0] - 1, center[1] - 1.8, center[2]) < 1e-3, `centre above the head: ${center}`);
    const toEye = eye.map((value, axis) => value - center[axis]);
    const length = Math.hypot(...toEye);
    const normal = faceNormal(corners);
    const cosine = toEye.reduce((sum, value, axis) => sum + value / length * normal[axis], 0);
    assert.ok(Math.abs(cosine) > 0.9999, `faces ${eye}: ${cosine}`);
    const widths = [Math.hypot(...corners[1].map((value, axis) => value - corners[0][axis])), Math.hypot(...corners[2].map((value, axis) => value - corners[0][axis]))];
    assert.ok(Math.abs(widths[0] - 1) < 1e-3 || Math.abs(widths[1] - 1) < 1e-3, `world size ${widths}`);
  }
});

test('a billboard under a moving part follows it and keeps facing a moving camera', () => {
  const scene = createAgentScene(recipe({
    nodes: [
      { id: 'walker', geometry: 'block', material: 'tag' },
      { id: 'nametag', parent: 'walker', geometry: 'sheet', material: 'tag', billboard: { screenHeight: 0.1, offset: [0, 1, 0] } },
    ],
    motion: { duration: 2, tracks: [
      { kind: 'node', id: 'walker', property: 'translation', keyframes: [{ time: 0, value: [-2, 0, 0] }, { time: 2, value: [2, 0, 0] }] },
      { kind: 'camera', property: 'eye', keyframes: [{ time: 0, value: [0, 1.6, 6] }, { time: 2, value: [6, 1.6, 0] }] },
    ] },
  }));
  const centerAt = time => {
    scene.sampleMotion(time);
    const corners = worldCorners(scene.parts.find(candidate => candidate.name === 'nametag'));
    return [0, 1, 2].map(axis => corners.reduce((sum, corner) => sum + corner[axis], 0) / 4);
  };
  const start = centerAt(0);
  const end = centerAt(2);
  assert.ok(Math.abs(start[0] + 2) < 1e-3 && Math.abs(end[0] - 2) < 1e-3, `x ${start[0]} to ${end[0]}`);
  assert.ok(Math.abs(start[1] - 1) < 1e-3);
});

test('screenHeight keeps the tag one share of the frame at any distance', () => {
  const heightAt = distance => {
    const scene = createAgentScene(recipe({
      eye: [0, 1, distance],
      nodes: [{ id: 'nametag', geometry: 'sheet', material: 'tag', billboard: { screenHeight: 0.05 }, translation: [0, 1, 0] }],
    }));
    scene.sampleMotion(0);
    const corners = worldCorners(scene.parts.find(candidate => candidate.name === 'nametag'));
    const sides = [1, 2].map(index => Math.hypot(...corners[index].map((value, axis) => value - corners[0][axis])));
    return Math.min(...sides);
  };
  const near = heightAt(4);
  const far = heightAt(8);
  assert.ok(Math.abs(far / near - 2) < 1e-3, `ratio ${far / near}`);
  assert.ok(Math.abs(near - 0.05 * 2 * 4 * Math.tan(20 * Math.PI / 180)) < 1e-3);
});

test('billboard input is checked at the boundary', () => {
  const node = billboard => ({ id: 'tag', geometry: 'sheet', material: 'tag', billboard });
  assert.throws(() => createAgentScene(recipe({ nodes: [node({})] })), /billboard[\s\S]*exactly one of size/);
  assert.throws(() => createAgentScene(recipe({ nodes: [node({ size: [1, 1], screenHeight: 0.1 })] })), /exactly one of size/);
  assert.throws(() => createAgentScene(recipe({ nodes: [node({ size: [1] })] })), /billboard\.size[\s\S]*\[width, height\]/);
  assert.throws(() => createAgentScene(recipe({ nodes: [node({ size: [1, 1], tilt: 3 })] })), /billboard\.tilt/);
  assert.throws(() => createAgentScene(recipe({ nodes: [{ id: 'cube', geometry: 'block', material: 'tag', billboard: { size: [1, 1] } }] })), /plane/);
});

test('a billboard is hidden by a part in front of it unless alwaysOnTop is set (#3237)', () => {
  const tagNode = billboard => ({ id: 'tag', geometry: 'sheet', material: 'tag-material', billboard, translation: [0, 1, 0] });
  const scene = materialExtra => createAgentScene(recipe({
    materials: [{ id: 'tag-material', tag: 'unlit', text: { content: 'Ana', width: 1, height: 0.25, background: [0, 0, 0] }, ...materialExtra }],
    nodes: [{ id: 'wall', geometry: 'block', material: 'tag', translation: [0, 1, 2] }, tagNode(materialExtra.depthTest === false ? { size: [1, 0.25], alwaysOnTop: true } : { size: [1, 0.25] })],
  }));
  const hidden = scene({});
  assert.notEqual(hidden.parts.find(part => part.name === 'tag').material.depthTest, false, 'the default tests depth, so the wall hides the tag');
  const onTop = scene({ depthTest: false, alphaMode: 'blend' });
  assert.equal(onTop.parts.find(part => part.name === 'tag').material.depthTest, false, 'alwaysOnTop draws through the wall');
});

test('alwaysOnTop and the material depthTest must agree, and the error says which to change', () => {
  const build = (material, billboard) => createAgentScene(recipe({
    materials: [{ id: 'm', tag: 'unlit', text: { content: 'A', width: 1, height: 0.25, background: [0, 0, 0] }, ...material }],
    nodes: [{ id: 'tag', geometry: 'sheet', material: 'm', billboard }],
  }));
  assert.throws(() => build({}, { size: [1, 1], alwaysOnTop: true }), /alwaysOnTop[\s\S]*depthTest false and alphaMode "blend"/);
  assert.throws(() => build({ depthTest: false, alphaMode: 'blend' }, { size: [1, 1] }), /depthTest[\s\S]*billboard\.alwaysOnTop true/);
  assert.throws(() => build({}, { size: [1, 1], alwaysOnTop: 'yes' }), /billboard\.alwaysOnTop[\s\S]*true or false/);
});

test('a text panel texture gets a mip chain, trilinear minification and anisotropic filtering, so a sign seen at a grazing angle stays sharp (#3237)', () => {
  const scene = createAgentScene(recipe({
    materials: [{ id: 'sign-material', tag: 'unlit', text: SIGN }],
    nodes: [{ id: 'sign', geometry: 'sheet', material: 'sign-material' }],
  }));
  const descriptor = scene.parts.find(part => part.name === 'sign').material.map;
  const info = textureDescriptorInfo(descriptor);
  assert.equal(info.mipmaps, true, 'the descriptor names no filter, so the default trilinear mip chain applies');
  assert.equal(info.minFilter, 9987);
  assert.equal(info.magFilter, 9729);

  const appliedLevels = [];
  const renderer = Object.create(CrucibleRenderer.prototype);
  renderer.maxAnisotropy = DEFAULT_TEXTURE_ANISOTROPY;
  const generatedMipmaps = [];
  const uploadedLevels = [];
  renderer.context = {
    TEXTURE_2D: 3553, TEXTURE_WRAP_S: 10242, TEXTURE_WRAP_T: 10243, TEXTURE_MIN_FILTER: 10241, TEXTURE_MAG_FILTER: 10240,
    getExtension: () => ({ TEXTURE_MAX_ANISOTROPY_EXT: 34046, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 34047 }),
    getParameter: () => 16,
    texParameteri() {},
    generateMipmap: target => generatedMipmaps.push(target),
    texImage2D: (target, level, format, width, height) => uploadedLevels.push([level, width, height]),
    texParameterf: (target, name, value) => appliedLevels.push(value),
  };
  configureTexture(renderer, info);
  assert.deepEqual(generatedMipmaps, [], 'the panel draws its own mip levels from the outlines, so the driver builds none (#4324)');
  assert.equal(uploadedLevels.length, descriptor.mipLevels.length);
  assert.deepEqual(uploadedLevels[0], [1, info.width >> 1, info.height >> 1]);
  assert.deepEqual(appliedLevels, [16]);
});

test('a text panel texture has power-of-two sides, so the driver builds a clean mip chain (#4324)', () => {
  const faces = [[1.8, 0.7, 512], [1.8, 0.7, 128], [2, 0.5, 511], [0.3, 0.3, 100], [40, 10, 2048], [0.01, 100, 16]];
  for (const [width, height, resolution] of faces) {
    const size = textPanelTextureSize(normalizeTextPanel({ content: 'Dong', width, height, resolution }));
    for (const side of [size.width, size.height]) {
      assert.equal(Math.log2(side) % 1, 0, `${width} x ${height} at ${resolution} gives a side of ${side}`);
      assert.ok(side >= 8 && side <= 1024);
    }
    const info = textureDescriptorInfo(createTextPanelTextures(normalizeTextPanel({ content: 'Dong', width, height, resolution })).map);
    assert.equal(info.mipmaps, true);
  }
});

test('stretching a text panel to a power-of-two texture keeps the glyph shapes and the panel layout (#4324)', () => {
  const panel = normalizeTextPanel({ content: 'OO', width: 1.8, height: 0.7, fontSize: 0.35, color: [0, 0, 0], background: [1, 1, 1], align: 'left', padding: 0, resolution: 512 });
  const frame = rasterizeTextPanel(panel);
  let top = frame.height;
  let bottom = -1;
  let right = -1;
  for (let row = 0; row < frame.height; row++) {
    for (let column = 0; column < frame.width; column++) {
      if (frame.data[(row * frame.width + column) * 4] > 128) continue;
      top = Math.min(top, row);
      bottom = Math.max(bottom, row);
      right = Math.max(right, column);
    }
  }
  const metresAcross = (right + 1) / frame.width * panel.width;
  const metresUp = (bottom + 1 - top) / frame.height * panel.height;
  const capHeightMetres = 0.35 * 0.73;
  assert.ok(Math.abs(metresUp - capHeightMetres) / capHeightMetres < 0.1, `the O is ${metresUp.toFixed(3)} m tall, expected about ${capHeightMetres.toFixed(3)}`);
  assert.ok(metresAcross > capHeightMetres && metresAcross < 3 * capHeightMetres, `two O fill ${metresAcross.toFixed(3)} m`);
});

// The world bounding box top of the parts named in `names`, from the scene's own part matrices and geometry.
function worldTopOfParts(scene, names) {
  let top = -Infinity;
  for (const part of scene.parts.filter(candidate => names.includes(candidate.name))) {
    const positions = part.geometry.positions;
    for (let offset = 0; offset < positions.length; offset += 3) {
      const [x, y, z] = [positions[offset], positions[offset + 1], positions[offset + 2]];
      top = Math.max(top, part.matrix[1] * x + part.matrix[5] * y + part.matrix[9] * z + part.matrix[13]);
    }
  }
  return top;
}

function sheetBounds(scene, name) {
  const corners = worldCorners(scene.parts.find(candidate => candidate.name === name));
  const height = Math.hypot(...corners[2].map((value, axis) => value - corners[0][axis]));
  return { bottom: Math.min(...corners.map(corner => corner[1])), height };
}

test('a billboard without an offset stands above the top of its parent bounding box plus a clearance (#3237)', () => {
  const heights = [0.5, 1.5, 3];
  const nodes = heights.flatMap((height, index) => [
    { id: `post-${index}`, geometry: 'block', material: 'tag', translation: [index * 1.5 - 1.5, height / 2, 0], scale: [0.4, height, 0.4] },
    { id: `tag-${index}`, parent: `post-${index}`, geometry: 'sheet', material: 'tag', billboard: { screenHeight: 0.06 } },
  ]);
  // A child that rises above its parent: the tag clears the child, not only the parent's own box.
  nodes.push({ id: 'hat', parent: 'post-0', geometry: 'block', material: 'tag', translation: [0, 2, 0], scale: [0.5, 0.5, 0.5] });
  const scene = createAgentScene(recipe({ eye: [0, 1.6, 9], nodes }));
  scene.sampleMotion(0);
  const subjects = [['post-0', ['post-0', 'hat']], ['post-1', ['post-1']], ['post-2', ['post-2']]];
  subjects.forEach(([parent, names], index) => {
    const top = worldTopOfParts(scene, names);
    const { bottom, height } = sheetBounds(scene, `tag-${index}`);
    assert.ok(bottom >= top + 0.2 * height - 1e-4, `${parent}: label bottom ${bottom} must be at least the bbox top ${top} plus a gap of ${0.2 * height}`);
    assert.ok(bottom - top < 0.2 * height + 1e-3, `${parent}: the gap ${bottom - top} stays the clearance, not far above it`);
  });
  assert.ok(worldTopOfParts(scene, ['post-0', 'hat']) > 0.5 + 0.5, 'the hat rises above its parent, so the tag had to clear it');
});

test('an explicit billboard offset wins over the bounding box placement, even [0, 0, 0]', () => {
  const centerY = offset => {
    const scene = createAgentScene(recipe({
      nodes: [
        { id: 'post', geometry: 'block', material: 'tag', translation: [0, 1, 0], scale: [0.4, 2, 0.4] },
        { id: 'tag', parent: 'post', geometry: 'sheet', material: 'tag', billboard: { screenHeight: 0.05, ...(offset ? { offset } : {}) } },
      ],
    }));
    scene.sampleMotion(0);
    const corners = worldCorners(scene.parts.find(candidate => candidate.name === 'tag'));
    return corners.reduce((sum, corner) => sum + corner[1], 0) / 4;
  };
  assert.ok(Math.abs(centerY([0, 0, 0]) - 1) < 1e-4, 'offset [0, 0, 0] keeps the tag on the node');
  assert.ok(Math.abs(centerY([0, 1.7, 0]) - 2.7) < 1e-4, 'offset [0, 1.7, 0] is taken as given');
  assert.ok(centerY(null) > 2, 'no offset puts the tag above the 2 m post');
});

test('the default billboard placement follows a part that moves', () => {
  const scene = createAgentScene(recipe({
    nodes: [
      { id: 'lift', geometry: 'block', material: 'tag', translation: [0, 0.5, 0] },
      { id: 'tag', parent: 'lift', geometry: 'sheet', material: 'tag', billboard: { screenHeight: 0.05 } },
    ],
    motion: { duration: 2, tracks: [{ kind: 'node', id: 'lift', property: 'translation', keyframes: [{ time: 0, value: [0, 0.5, 0] }, { time: 2, value: [0, 2.5, 0] }] }] },
  }));
  const gapAt = time => {
    scene.sampleMotion(time);
    return sheetBounds(scene, 'tag').bottom - worldTopOfParts(scene, ['lift']);
  };
  const { height } = (scene.sampleMotion(0), sheetBounds(scene, 'tag'));
  assert.ok(Math.abs(gapAt(0) - 0.2 * height) < 1e-3, `gap at 0 s ${gapAt(0)}`);
  assert.ok(Math.abs(gapAt(2) - 0.2 * height) < 5e-3, `gap at 2 s ${gapAt(2)}`);
});

test('a billboard casts no shadow unless castShadow is true, a sign on a face keeps the default (#3237)', () => {
  const scene = createAgentScene(recipe({
    nodes: [
      { id: 'post', geometry: 'block', material: 'tag' },
      { id: 'tag-default', parent: 'post', geometry: 'sheet', material: 'tag', billboard: { screenHeight: 0.03 } },
      { id: 'tag-shadowed', parent: 'post', geometry: 'sheet', material: 'tag', billboard: { screenHeight: 0.03 }, castShadow: true },
      { id: 'sign', parent: 'post', geometry: 'sheet', material: 'tag', decal: true },
    ],
  }));
  const flagOf = name => scene.parts.find(part => part.name === name).castShadow;
  assert.equal(flagOf('tag-default'), false);
  assert.equal(flagOf('tag-shadowed'), true);
  assert.notEqual(flagOf('sign'), false);
  assert.notEqual(flagOf('post'), false);
});

test('Vietnamese letters resolve to real glyphs and draw different pixels than "?" (#4304)', () => {
  const panel = { width: 4, height: 1, fontSize: 0.6, resolution: 128 };
  const vietnamese = rasterizeTextPanel(normalizeTextPanel({ ...panel, content: 'Việt Nam' }));
  const question = rasterizeTextPanel(normalizeTextPanel({ ...panel, content: 'Vi?t Nam' }));
  assert.notEqual(digest(vietnamese), digest(question));
  const accented = layoutTextPanel(normalizeTextPanel({ ...panel, content: 'ệ' }));
  const fallback = layoutTextPanel(normalizeTextPanel({ ...panel, content: '?' }));
  assert.notEqual(accented.lines[0].width, fallback.lines[0].width);
  const unknown = rasterizeTextPanel(normalizeTextPanel({ ...panel, content: '\u4e2d' }));
  assert.equal(digest(unknown), digest(rasterizeTextPanel(normalizeTextPanel({ ...panel, content: '?' }))));
});

test('the default font size shrinks until every wrapped line fits the panel height (#4304)', () => {
  const content = 'one two three four five six seven eight nine ten';
  const panel = normalizeTextPanel({ content, width: 1, height: 0.4, resolution: 128 });
  const layout = layoutTextPanel(panel);
  assert.ok(layout.lines.length > 1);
  assert.ok(panel.fontSize < 0.4 * 0.5, 'smaller than half the height');
  const block = layout.lines.length * 1.2 * panel.fontSize;
  assert.ok(block <= panel.height - 2 * panel.padding + 1e-9, `${block} fits ${panel.height - 2 * panel.padding}`);
});

test('the default font size is the largest that fits, not shrunk past it by the default line count (#4304)', () => {
  const content = 'Dòng chữ dài này phải xuống hai dòng mà không bị cắt';
  const panel = normalizeTextPanel({ content, width: 1.8, height: 0.7, wrap: true, resolution: 256 });
  const available = panel.height - 2 * panel.padding;
  const blockHeight = fontSize => layoutTextPanel({ ...panel, fontSize }).lines.length * 1.2 * fontSize;
  assert.ok(blockHeight(panel.fontSize) <= available + 1e-9, 'the chosen size fits');
  assert.ok(blockHeight(panel.fontSize * 1.02) > available, 'two percent larger no longer fits, so the size is not shrunk too far');
  assert.ok(layoutTextPanel(panel).lines.length <= 3, 'the sentence wraps into a few lines, not one long tiny line');
});

test('a default size that already fits stays half the height and a given size is kept (#4304)', () => {
  assert.equal(normalizeTextPanel({ content: 'OPEN', width: 4, height: 0.6 }).fontSize, 0.3);
  const given = normalizeTextPanel({ content: 'one two three four five six seven eight nine ten', width: 1, height: 0.4, fontSize: 0.3 });
  assert.equal(given.fontSize, 0.3);
});

test('a fitted small font gets readable pixels per em from the default resolution, an explicit one is kept (#4304)', () => {
  const content = 'Dòng chữ dài này phải xuống nhiều dòng để thử độ rõ của chữ nhỏ trên tấm biển này nhé bạn ơi';
  const panel = normalizeTextPanel({ content, width: 1.2, height: 0.5 });
  const pixelsPerEm = textPanelTextureSize(panel).width / panel.width * panel.fontSize;
  assert.ok(panel.fontSize < 0.1, `small font ${panel.fontSize}`);
  assert.ok(panel.resolution > 256);
  assert.ok(pixelsPerEm >= 63.5, `${pixelsPerEm} pixels per em`);
  const explicit = normalizeTextPanel({ content, width: 1.2, height: 0.5, resolution: 100 });
  assert.equal(explicit.resolution, 100);
});

test('the raised resolution stops at the texture side cap and a short label keeps 256 (#4304)', () => {
  const wide = normalizeTextPanel({ content: 'a b c d e f g h i j k l m n o p q r s t u v w x y z '.repeat(8), width: 8, height: 0.4 });
  assert.ok(wide.resolution >= 128 && wide.resolution <= 2048);
  assert.ok(textPanelTextureSize(wide).width <= 1024);
  assert.equal(normalizeTextPanel({ content: 'OPEN', width: 2, height: 0.6 }).resolution, 256);
});

test('a text panel draws its own mip levels from the outlines, deterministically, with darker strokes at small sizes (#4324)', () => {
  const panel = normalizeTextPanel({ content: 'Dong', width: 1.8, height: 0.7, color: [0, 0, 0], background: [1, 1, 1] });
  const first = createTextPanelTextures(panel).map.mipLevels;
  const second = createTextPanelTextures(panel).map.mipLevels;
  const base = textPanelTextureSize(panel);
  assert.equal(first.length, Math.floor(Math.log2(Math.max(base.width, base.height))));
  first.forEach((level, index) => assert.equal(digest(level), digest(second[index])));
  const ink = frame => frame.data.reduce((total, value, index) => total + (index % 4 === 0 ? 255 - value : 0), 0) / (frame.width * frame.height);
  const level = first[2];
  const plain = ink(rasterizeTextPanel(panel)) ;
  assert.ok(ink(level) > plain, 'a coarse level holds at least the ink of the base level: stem darkening grows the outlines');
});

test('stem darkening fades to nothing from 48 pixels per em (#4324)', () => {
  assert.equal(stemDarkeningPixels(48), 0);
  assert.equal(stemDarkeningPixels(200), 0);
  assert.ok(stemDarkeningPixels(8) > stemDarkeningPixels(24));
  assert.ok(stemDarkeningPixels(1) <= 0.5);
});
