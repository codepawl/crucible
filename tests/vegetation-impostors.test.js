import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createTree, scatterVegetation, selectLevels } from '../src/vegetation.js';
import {
  bakeImpostorAtlas, blendLevels, FADE_STEPS, getImpostor, impostorCardBasis, impostorCellOf, impostorFrameDirection, pixelErrorScale, selectBlendedLevels,
} from '../src/vegetation-impostors.js';
import { addImpostorCode, IMPOSTOR_FRAMES, impostorShader } from '../src/impostor-shader.js';
import { createDepthVertexShader, createFragmentShader, createVertexShader, depthFragmentShader } from '../src/shaders.js';

const FAST_BAKE = { frameSize: 32 };
const THRESHOLDS = [38, 95, 150];

function digestOf(pixels) {
  return createHash('sha256').update(pixels).digest('hex');
}

function createForest(treeCount, seed = 5) {
  const side = Math.sqrt(treeCount / 0.0035);
  const forest = scatterVegetation({ area: { minX: -side / 2, maxX: side / 2, minZ: -side / 2, maxZ: side / 2 }, density: 0.0035, mix: { broadleaf: 3, birch: 1.5, conifer: 2, bush: 2 }, seed });
  return forest;
}

test('every atlas cell is picked from the direction it was baked from', () => {
  for (let row = 0; row < IMPOSTOR_FRAMES; row++) {
    for (let column = 0; column < IMPOSTOR_FRAMES; column++) {
      const direction = impostorFrameDirection(column, row);
      assert.ok(Math.abs(Math.hypot(...direction) - 1) < 1e-9);
      assert.ok(direction[1] > 0);
      assert.deepEqual(impostorCellOf(direction), { column, row });
    }
  }
});

test('the card basis is orthonormal and falls back straight above the tree', () => {
  for (const toEye of [[0.6, 0.5, -0.62], [0, 1, 0], [1, 0.01, 0]]) {
    const length = Math.hypot(...toEye);
    const direction = toEye.map(value => value / length);
    const { right, up } = impostorCardBasis(direction);
    const dot = (first, second) => first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
    assert.ok(Math.abs(dot(right, up)) < 1e-9);
    assert.ok(Math.abs(dot(right, direction)) < 1e-9);
    assert.ok(Math.abs(dot(up, direction)) < 1e-9);
    assert.ok(Math.abs(Math.hypot(...up) - 1) < 1e-9);
  }
});

test('an atlas bake covers the tree, repeats exactly and keeps unit normals', () => {
  const tree = createTree('broadleaf', 4);
  const first = bakeImpostorAtlas(tree, { ...FAST_BAKE, level: 2 });
  const second = bakeImpostorAtlas(tree, { ...FAST_BAKE, level: 2 });
  assert.equal(digestOf(first.colorPixels), digestOf(second.colorPixels));
  assert.equal(digestOf(first.normalPixels), digestOf(second.normalPixels));
  let covered = 0;
  for (let index = 3; index < first.colorPixels.length; index += 4) if (first.colorPixels[index] === 255) covered++;
  const share = covered / (first.colorPixels.length / 4);
  assert.ok(share > 0.05 && share < 0.6, `covered share ${share}`);
  for (let index = 0; index < first.normalPixels.length; index += 4) {
    if (first.colorPixels[index + 3] !== 255) continue;
    const x = first.normalPixels[index] / 255 * 2 - 1;
    const y = first.normalPixels[index + 1] / 255 * 2 - 1;
    const z = first.normalPixels[index + 2] / 255 * 2 - 1;
    assert.ok(z > -0.02, 'a baked normal never faces away from the view');
    assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 0.05);
  }
});

test('the impostor card holds the tree and carries the impostor tag', () => {
  const tree = createTree('conifer', 2);
  const impostor = getImpostor(tree, { ...FAST_BAKE, level: 2 });
  assert.equal(getImpostor(tree), impostor, 'the bake is cached on the variant');
  assert.equal(impostor.material.tag, 'impostor');
  assert.equal(impostor.geometry.indices.length, 6);
  assert.ok(impostor.geometry.positions[0] < 0 && impostor.geometry.positions[3] > 0);
  assert.ok(impostor.bakeMilliseconds > 0);
  // Every card triangle must wind counter-clockwise (+Z geometric normal) so gl_FrontFacing is true toward the camera (#4166).
  const { positions, indices } = impostor.geometry;
  for (let offset = 0; offset < indices.length; offset += 3) {
    const firstVertex = indices[offset] * 3;
    const secondVertex = indices[offset + 1] * 3;
    const thirdVertex = indices[offset + 2] * 3;
    const firstEdgeX = positions[secondVertex] - positions[firstVertex];
    const firstEdgeY = positions[secondVertex + 1] - positions[firstVertex + 1];
    const secondEdgeX = positions[thirdVertex] - positions[firstVertex];
    const secondEdgeY = positions[thirdVertex + 1] - positions[firstVertex + 1];
    const normalZ = firstEdgeX * secondEdgeY - firstEdgeY * secondEdgeX;
    assert.ok(normalZ > 0, `triangle ${offset / 3} must have +Z CCW winding, got ${normalZ}`);
  }
});

test('a distance gives the same blend whatever came before, with eighths between two levels', () => {
  const band = 0.06;
  assert.deepEqual(blendLevels(10, THRESHOLDS, band), { level: 0, next: 0, step: 0 });
  assert.deepEqual(blendLevels(500, THRESHOLDS, band), { level: 3, next: 3, step: 0 });
  assert.deepEqual(blendLevels(38, THRESHOLDS, band), { level: 0, next: 1, step: FADE_STEPS / 2 });
  let previousStep = 0;
  for (let distance = 35; distance < 41.5; distance += 0.05) {
    const blend = blendLevels(distance, THRESHOLDS, band);
    assert.deepEqual(blend, blendLevels(distance, THRESHOLDS, band));
    const fraction = blend.level === 1 ? FADE_STEPS : blend.step;
    assert.ok(fraction >= previousStep, 'the fade only moves one way as the distance grows');
    previousStep = fraction;
  }
  assert.equal(previousStep, FADE_STEPS);
});

test('a fade draws both levels with complementary coverage and repeats for a camera', () => {
  const forest = createForest(300);
  const instance = forest.instances.find(candidate => candidate.variant.kind === 'tree');
  const eye = [instance.position[0] + 38, instance.position[1], instance.position[2]];
  const direct = selectBlendedLevels([instance], eye, { fade: 0.06 });
  assert.equal(direct.fading, 1);
  const outgoing = direct.parts.filter(part => part.material.opacityBias > 0 && part.material.opacityBias < 1);
  const incoming = direct.parts.filter(part => part.material.opacityBias > 1);
  assert.ok(outgoing.length > 0 && incoming.length > 0);
  assert.ok(Math.abs(outgoing[0].material.opacityBias + incoming[0].material.opacityBias - 1 - 1) < 1e-9);
  selectBlendedLevels([instance], [instance.position[0] + 300, 0, instance.position[2]], { fade: 0.06 });
  const after = selectBlendedLevels([instance], eye, { fade: 0.06 });
  assert.deepEqual(after.parts.map(part => [part.name, part.material.opacityBias]), direct.parts.map(part => [part.name, part.material.opacityBias]));
  assert.equal(selectBlendedLevels([instance], eye, { fade: 0.06 }).changed, false);
  assert.equal(selectBlendedLevels([instance], eye, { fade: 0.06 }).parts[0], direct.parts[0], 'unchanged parts keep their identity');
});

test('selectLevels keeps its hysteresis path unless fade or impostors are asked for', () => {
  const forest = createForest(200);
  const eye = [0, 2, 0];
  const plain = selectLevels(forest.instances, eye, {});
  assert.equal(plain.impostors, undefined);
  assert.ok(plain.parts.every(part => part.material.tag !== 'impostor' && part.material.opacityBias === undefined));
});

test('impostors replace the last level only beyond its fade band', () => {
  const forest = createForest(600);
  const eye = [0, 2, 0];
  const view = selectLevels(forest.instances, eye, { impostors: { ...FAST_BAKE } });
  const cards = view.parts.filter(part => part.material.tag === 'impostor');
  assert.equal(cards.length, view.impostors);
  assert.ok(cards.length > 0);
  for (const instance of forest.instances) {
    const distance = Math.hypot(instance.position[0], instance.position[1] - 2, instance.position[2]);
    const hasCard = view.parts.some(part => part.name.startsWith(`${instance.species} ${instance.index} `) && part.material.tag === 'impostor');
    if (instance.variant.kind !== 'tree') continue;
    if (distance < 150 * 0.94) assert.equal(hasCard, false, `${distance} m draws a mesh level`);
    if (distance > 150 * 1.06) assert.equal(hasCard, true, `${distance} m draws a card`);
  }
});

test('a 5,000 tree forest draws far fewer triangles with impostors', () => {
  const forest = createForest(5000);
  const eye = [0, 2, 0];
  const plain = selectLevels(forest.instances, eye, {});
  const withCards = selectLevels(forest.instances, eye, { impostors: { ...FAST_BAKE } });
  const earlyCards = selectLevels(forest.instances, eye, { impostors: { ...FAST_BAKE, from: 2 } });
  console.log(`trees ${forest.instances.length}, triangles plain ${plain.triangles}, cards from level 3 ${withCards.triangles}, from level 2 ${earlyCards.triangles}`);
  assert.ok(forest.instances.length > 4000);
  assert.ok(withCards.triangles < plain.triangles * 0.25);
  assert.ok(earlyCards.triangles < 1.5e6);
});

test('the impostor code is added to the three shaders it hooks into and to nothing else', () => {
  const colour = addImpostorCode(createVertexShader([]));
  assert.ok(colour.includes("impostorCard(position, uv, instanceMatrix, viewProjection"));
  assert.ok(colour.includes("worldNormal = cardNormal"));
  assert.ok(addImpostorCode(createDepthVertexShader()).includes("impostorCard(position, uv, instanceMatrix, lightProjection"));
  assert.ok(impostorShader.includes(`square * ${IMPOSTOR_FRAMES}.0 - 0.5`));
  const frag = addImpostorCode(createFragmentShader(["alphaMode"]));
  assert.ok(frag.includes("prepareCardSample();"));
  assert.ok(frag.includes("sampleCardNormal("));
  assert.equal(frag.includes("pickCardUV"), false, 'stochastic cell picking is replaced by bilinear coverage blend');
  assert.ok(frag.includes("#define TAG_FOLIAGE (surface.w == 13.0)"), 'impostor-only shaders enable canopy and leaf transmission for tag 13');
  assert.ok(frag.includes("vec3 leafTransmission("), 'impostor shaders include leaf transmission shading');
  const mixedFrag = addImpostorCode(createFragmentShader(["alphaMode", "foliage"]));
  assert.ok(mixedFrag.includes("#define TAG_FOLIAGE (surface.w == 4.0 || surface.w == 13.0)"));
  const opaqueFrag = addImpostorCode(createFragmentShader(["studioLighting"]));
  assert.ok(opaqueFrag.includes("#define TAG_FOLIAGE false"), 'opaque non-alpha scenes do not enable foliage or widened shadow bias');
  assert.equal(opaqueFrag.includes("vec3 leafTransmission("), false);
  assert.ok(frag.includes("incoming ? coverage < 1.0 - threshold : coverage <= threshold"));
  assert.equal(addImpostorCode(depthFragmentShader), depthFragmentShader);
  assert.equal(createVertexShader([]).includes('impostorCard'), false, 'the core shaders carry none of it');
});

test('baked tangent-space normal Y points along bitangent = -cardUp so crown tops light from above (#3933)', () => {
  // A flat horizontal cap facing +Y (world up): since card UVs put v = 0 at top (+cardUp) and v = 1 at bottom (-cardUp),
  // mappedNormal's bitangent is -cardUp, so an upward normal must encode negative tangent Y (< 128).
  const capVariant = {
    bounds: { minimum: [-1, 0, -1], maximum: [1, 2, 1] },
    levels: [{
      parts: [{
        geometry: {
          positions: new Float32Array([-1, 1, -1, 1, 1, -1, 1, 1, 1, -1, 1, 1]),
          normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
          indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
        },
        material: { color: [0.3, 0.5, 0.2] },
      }],
    }],
  };
  const atlas = bakeImpostorAtlas(capVariant, { frameSize: 16, level: 0 });
  let covered = 0;
  let downwardG = 0;
  for (let offset = 0; offset < atlas.colorPixels.length; offset += 4) {
    if (atlas.colorPixels[offset + 3] !== 255) continue;
    covered += 1;
    // Tangent Y = -dot(+Y, up): since up.y > 0 for every upper-hemisphere view, encoded green < 128.
    if (atlas.normalPixels[offset + 1] < 128) downwardG += 1;
  }
  assert.ok(covered > 100, `expected covered cap pixels, got ${covered}`);
  assert.ok(downwardG / covered > 0.95, `expected upward cap normals to encode green < 128 along -cardUp bitangent (${downwardG}/${covered})`);
});

test('a pixel error moves the switch distances with the view and the tree size', () => {
  assert.ok(Math.abs(pixelErrorScale({}) - 1) < 1e-9, 'the defaults are the reference view');
  assert.ok(Math.abs(pixelErrorScale({ pixels: 2 }) - 2) < 1e-9, 'half the error switches twice as far');
  assert.ok(pixelErrorScale({ height: 2160 }) > 1.99 && pixelErrorScale({ height: 2160 }) < 2.01);
  assert.ok(pixelErrorScale({ fov: 30 }) > pixelErrorScale({ fov: 60 }), 'a narrower view magnifies, so levels switch later');
  const forest = createForest(300);
  const eye = [0, 2, 0];
  const reference = selectLevels(forest.instances, eye, { impostors: { ...FAST_BAKE } });
  const sameView = selectLevels(forest.instances, eye, { impostors: { ...FAST_BAKE }, pixelError: { pixels: 4, height: 1080, fov: 60 } });
  const finer = selectLevels(forest.instances, eye, { impostors: { ...FAST_BAKE }, pixelError: { pixels: 1, height: 1080, fov: 60 } });
  assert.ok(sameView.triangles >= reference.triangles * 0.5 && sameView.triangles <= reference.triangles * 2);
  assert.ok(finer.triangles > sameView.triangles, 'a finer error keeps more triangles');
});
