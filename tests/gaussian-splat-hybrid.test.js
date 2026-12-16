import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSplatLightProbe, compositeByDepth, createPartShadowMap, estimateSplatSun, fitSplatGroundPlane, groundHeightAt,
  placeOnGroundPlane, probePixelDirection, removeSunFromProbe, shadeSplatColors, splatCentersInWorld, splatShadowVisibility,
} from '../src/gaussian-splat-hybrid.js';
import { createEnvironmentMap } from '../src/environment.js';

function splatSet(points) {
  const count = points.length;
  const positions = new Float32Array(count * 3);
  const colors = new Uint8Array(count * 4);
  const scales = new Float32Array(count * 3).fill(0.02);
  points.forEach(({ position, color = [128, 128, 128, 255], scale }, index) => {
    positions.set(position, index * 3);
    colors.set(color, index * 4);
    if (scale) scales.fill(scale, index * 3, index * 3 + 3);
  });
  return { count, positions, colors, scales };
}

// A floor at y = 0.25 tilted 3 degrees about x, noise of 5 mm, a wall at x = 4 and a cloud of loose splats above.
function syntheticFloorScene() {
  let state = 7;
  const random = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648);
  const slope = Math.tan(3 * Math.PI / 180);
  const points = [];
  for (let index = 0; index < 3000; index++) {
    const x = random() * 8 - 4;
    const z = random() * 8 - 4;
    points.push({ position: [x, 0.25 + z * slope + (random() - 0.5) * 0.01, z] });
  }
  for (let index = 0; index < 1200; index++) points.push({ position: [4, random() * 3, random() * 8 - 4] });
  for (let index = 0; index < 1200; index++) points.push({ position: [random() * 8 - 4, 0.6 + random() * 3, random() * 8 - 4] });
  return { data: splatSet(points), slope };
}

test('the ground fit finds a tilted noisy floor among walls and clutter, the same for the same seed', () => {
  const { data, slope } = syntheticFloorScene();
  const plane = fitSplatGroundPlane(data, { seed: 3 });
  const expectedNormal = [0, 1, -slope].map(value => value / Math.hypot(1, slope));
  assert.ok(plane.normal.every((value, axis) => Math.abs(value - expectedNormal[axis]) < 0.01), `normal ${plane.normal}`);
  assert.ok(Math.abs(groundHeightAt(plane, 0, 0) - 0.25) < 0.01);
  assert.ok(Math.abs(groundHeightAt(plane, 0, 2) - (0.25 + 2 * slope)) < 0.01);
  assert.ok(plane.inlierFraction > 0.5 && plane.inlierFraction < 0.65, `inliers ${plane.inlierFraction}`);
  assert.deepEqual(fitSplatGroundPlane(data, { seed: 3 }), plane);
});

test('the ground fit applies the splat matrix and keeps the normal on the up side', () => {
  const { data } = syntheticFloorScene();
  const flipped = [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1];
  const plane = fitSplatGroundPlane(data, { matrix: flipped, seed: 3 });
  assert.ok(plane.normal[1] > 0.99);
  assert.ok(Math.abs(groundHeightAt(plane, 0, 0) + 0.25) < 0.01);
  assert.deepEqual(Array.from(splatCentersInWorld(splatSet([{ position: [1, 2, 3] }]), flipped)), [1, -2, -3]);
  const scaledAndMoved = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 10, 20, 30, 1];
  assert.deepEqual(Array.from(splatCentersInWorld(splatSet([{ position: [1, 2, 3] }]), scaledAndMoved)), [12, 24, 36]);
});

test('the ground fit refuses a scene with no level plane and names the fix', () => {
  const wall = splatSet(Array.from({ length: 200 }, (_, index) => ({ position: [0, index * 0.01, (index % 20) * 0.1] })));
  assert.throws(() => fitSplatGroundPlane(wall), /no plane within 30 degrees of up/);
});

test('placing on the ground moves the lowest point of a part onto the plane under its centre', () => {
  const plane = { normal: [0, 1, 0], offset: 0.4 };
  assert.equal(placeOnGroundPlane({ minimum: [-1, 2, -1], maximum: [1, 3, 1] }, plane), 0.4 - 2);
});

function ringOfSky(sunDirection) {
  const points = [];
  for (let row = 0; row < 24; row++) {
    for (let column = 0; column < 48; column++) {
      const direction = probePixelDirection(column, row, 48, 24);
      const nearSun = direction[0] * sunDirection[0] + direction[1] * sunDirection[1] + direction[2] * sunDirection[2] > 0.995;
      const color = direction[1] < 0 ? [90, 80, 70, 255] : nearSun ? [255, 250, 230, 255] : [130, 170, 230, 255];
      points.push({ position: direction.map(value => value * 20), color, scale: 1.4 });
    }
  }
  return splatSet(points);
}

test('the light probe holds the splats around the centre in linear light, nearest first', () => {
  const near = { position: [0, 0, -2], color: [255, 0, 0, 255], scale: 0.3 };
  const far = { position: [0, 0, -10], color: [0, 255, 0, 255], scale: 2 };
  const probe = buildSplatLightProbe(splatSet([far, near]), { center: [0, 0, 0], width: 16, height: 8 });
  const lookingForward = (4 * 16 + 8) * 3;
  assert.deepEqual(Array.from(probe.data.slice(lookingForward, lookingForward + 3)), [1, 0, 0]);
  assert.ok(probe.coverage > 0 && probe.coverage < 0.2);
  assert.ok(probe.data.every(Number.isFinite));
  const map = createEnvironmentMap({ width: probe.width, height: probe.height, data: probe.data });
  assert.equal(map.channels, 3);
});

test('the sun estimate finds the bright sky patch, its tint and the sky colour without the 20x peak of an HDR', () => {
  const sunDirection = [0.5, 0.6, -0.62].map((value, _, all) => value / Math.hypot(...all));
  const probe = buildSplatLightProbe(ringOfSky(sunDirection), { center: [0, 0, 0], width: 64, height: 32 });
  const sun = estimateSplatSun(probe);
  assert.ok(sun, 'a sun is found');
  const cosine = sun.lightDirection.reduce((sum, value, axis) => sum + value * sunDirection[axis], 0);
  assert.ok(cosine > 0.99, `direction off by ${Math.acos(cosine)} rad`);
  assert.ok(sun.keyColor[2] < sun.keyColor[0], 'the sun is warm');
  assert.ok(sun.skyColor[2] > sun.skyColor[0], 'the sky is blue');
  const withoutSun = removeSunFromProbe(probe, sun);
  assert.equal(estimateSplatSun(withoutSun, { minimumLuminance: 0.9 }), null);
});

test('an overcast probe with no bright patch gives no sun', () => {
  const probe = buildSplatLightProbe(ringOfSky([0, -1, 0]), { center: [0, 0, 0], width: 64, height: 32 });
  assert.equal(estimateSplatSun(probe, { minimumLuminance: 0.6 }), null);
});

test('a sky that is bright all over is cloud, not a sun, until maximumArea allows a patch that wide', () => {
  const whiteSky = { width: 8, height: 4, data: new Float32Array(8 * 4 * 3).fill(0.9) };
  assert.equal(estimateSplatSun(whiteSky), null);
  const wide = estimateSplatSun(whiteSky, { maximumArea: 1 });
  assert.equal(wide.area, 1);
  assert.ok(wide.lightDirection[1] > 0.9, 'the middle of an even sky is straight up');
});

function boxPart(center, size) {
  const positions = [];
  const indices = [];
  const corners = [];
  for (let corner = 0; corner < 8; corner++) {
    corners.push([0, 1, 2].map(axis => center[axis] + (((corner >> axis) & 1) - 0.5) * size[axis]));
  }
  positions.push(...corners.flat());
  const faces = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  for (const [first, second, third, fourth] of faces) indices.push(first, second, third, first, third, fourth);
  return { geometry: { positions: new Float32Array(positions), indices: new Uint32Array(indices) }, matrix: null };
}

test('a box shadows the floor splats on the far side from the sun, with a soft edge, and leaves the sunny side lit', () => {
  const box = boxPart([0, 0.5, 0], [1, 1, 1]);
  const lightDirection = [1, 1, 0];
  const map = createPartShadowMap([box], { lightDirection, resolution: 256 });
  const centers = new Float32Array([-0.9, 0, 0, 1.2, 0, 0, -0.5, 0, 0, 0, 0, 0, -3, 0, 0, -1.5, 0, 0]);
  const visibility = splatShadowVisibility(centers, map, { sunAngularRadius: 0.1 });
  assert.ok(visibility[0] < 0.2, `shadow side ${visibility[0]}`);
  assert.equal(visibility[1], 1);
  assert.ok(visibility[2] < 0.05, `under the box ${visibility[2]}`);
  assert.ok(visibility[4] === 1, 'past the shadow tip');
  assert.ok(visibility[5] > 0 && visibility[5] < 1, `penumbra ${visibility[5]}`);
  assert.deepEqual(splatShadowVisibility(centers, map, { sunAngularRadius: 0.1 }), visibility);
});

test('a splat above the box is not shadowed by it', () => {
  const map = createPartShadowMap([boxPart([0, 0.5, 0], [1, 1, 1])], { lightDirection: [0, 1, 0], resolution: 64 });
  assert.deepEqual(Array.from(splatShadowVisibility(new Float32Array([0, 1.5, 0, 0, 0, 0]), map)), [1, 0]);
});

test('a contact shadow fades as the part lifts off the floor', () => {
  const under = new Float32Array([0, 0, 0]);
  const options = { sunAngularRadius: 0.5, minimumSoftness: 0.12, maximumSoftness: 0.5, fadeDistance: 0.8 };
  const occlusionAt = lift => {
    const map = createPartShadowMap([boxPart([0, 0.5 + lift, 0], [1, 1, 1])], { lightDirection: [0, 1, 0], resolution: 128, margin: 0.6, surface: 'farthest' });
    return 1 - splatShadowVisibility(under, map, options)[0];
  };
  assert.ok(occlusionAt(0.1) > 0.8, 'close under the box');
  assert.ok(occlusionAt(0.4) < occlusionAt(0.1) && occlusionAt(0.4) > 0);
  assert.equal(occlusionAt(1.4), 0);
});

test('shading keeps lit splats byte for byte, tints shadowed ones and keeps opacity', () => {
  const colors = new Uint8Array([200, 200, 200, 255, 200, 200, 200, 90]);
  const shaded = shadeSplatColors(colors, new Float32Array([1, 0]), { shadowTint: [0.5, 0.5, 1] });
  assert.deepEqual(Array.from(shaded.slice(0, 4)), [200, 200, 200, 255]);
  assert.equal(shaded[7], 90);
  assert.equal(shaded[6], 200);
  assert.equal(shaded[4], Math.round(Math.pow(Math.pow(200 / 255, 2.2) * 0.5, 1 / 2.2) * 255));
  const occluded = shadeSplatColors(colors, new Float32Array([1, 1]), { occlusion: new Float32Array([1, 0]), occlusionStrength: 0.5 });
  assert.ok(occluded[4] < 200 && occluded[0] === 200);
});

function layer(width, pixels) {
  return {
    width, height: pixels.length / width,
    color: new Uint8ClampedArray(pixels.flatMap(pixel => pixel.color)),
    depth: new Float32Array(pixels.map(pixel => pixel.depth)),
  };
}

test('compositing by depth keeps the nearer layer per pixel, and the naive composite pastes the overlay on top', () => {
  const splats = layer(3, [{ color: [0, 0, 255, 255], depth: 2 }, { color: [0, 0, 255, 255], depth: 8 }, { color: [0, 0, 255, 255], depth: Infinity }]);
  const mesh = layer(3, [{ color: [255, 0, 0, 255], depth: 5 }, { color: [255, 0, 0, 255], depth: 5 }, { color: [255, 0, 0, 128], depth: 5 }]);
  const merged = compositeByDepth(splats, mesh);
  assert.deepEqual(Array.from(merged.color.slice(0, 4)), [0, 0, 255, 255], 'splat wall in front hides the mesh');
  assert.deepEqual(Array.from(merged.color.slice(4, 8)), [255, 0, 0, 255], 'mesh in front of far splats');
  assert.deepEqual(Array.from(merged.color.slice(8, 11)), [128, 0, 127], 'half transparent mesh edge blends');
  assert.deepEqual(Array.from(merged.depth), [2, 5, 5]);
  const naive = compositeByDepth(splats, mesh, { ignoreDepth: true });
  assert.deepEqual(Array.from(naive.color.slice(0, 4)), [255, 0, 0, 255], 'naive paste puts the mesh in front of a nearer wall');
  assert.throws(() => compositeByDepth(splats, layer(1, [{ color: [0, 0, 0, 0], depth: 1 }])), /same width and height/);
});

test('the ground helpers name what to pass when the plane, the spot or the bounds are wrong', () => {
  const floor = splatSet(Array.from({ length: 60 }, (_, index) => ({ position: [index % 8, 0, Math.floor(index / 8)] })));
  assert.throws(() => fitSplatGroundPlane(floor, { up: [0, 1] }), /up must be three finite numbers/);
  assert.throws(() => fitSplatGroundPlane(floor, { iterations: 0 }), /iterations must be a whole number from 1 to 100000/);
  assert.throws(() => fitSplatGroundPlane(floor, { maximumSamples: 2 }), /maximumSamples must be a whole number from 3 to 1000000/);
  assert.throws(() => fitSplatGroundPlane(floor, { maximumTiltDegrees: 120 }), /maximumTiltDegrees must be a number from 0 to 90/);
  assert.throws(() => fitSplatGroundPlane(floor, { threshold: 0 }), /threshold must be a positive distance/);
  assert.throws(() => fitSplatGroundPlane({ count: 4, positions: new Float32Array(3), colors: new Uint8Array(16) }), /positions needs 12 values/);
  assert.throws(() => groundHeightAt({ normal: [0, 1, 0] }, 0, 0), /the plane that fitSplatGroundPlane returns/);
  assert.throws(() => groundHeightAt({ normal: [0, 1, 0], offset: 0 }, Number.NaN, 0), /x and z must be finite numbers/);
  assert.throws(() => groundHeightAt({ normal: [1, 0, 0], offset: 0 }, 0, 0), /the plane is vertical/);
  assert.throws(() => placeOnGroundPlane(null, { normal: [0, 1, 0], offset: 0 }), /needs bounds/);
  assert.throws(() => placeOnGroundPlane({ minimum: [0, 0, 0] }, { normal: [0, 1, 0], offset: 0 }), /bounds\.maximum must be three finite numbers/);
});

test('the probe functions name what to pass when the probe or an option is wrong', () => {
  const data = splatSet([{ position: [0, 0, -2] }]);
  assert.throws(() => buildSplatLightProbe(data, {}), /center must be \[x, y, z\]/);
  assert.throws(() => buildSplatLightProbe(data, { center: [0, 0, 0], width: 2 }), /width must be 4 to 1024/);
  assert.throws(() => buildSplatLightProbe(data, { center: [0, 0, 0], fallback: [1, 1] }), /fallback must be three finite numbers/);
  assert.throws(() => buildSplatLightProbe(data, { center: [0, 0, 0], minimumDistance: -1 }), /minimumDistance must be 0 or a positive distance/);
  assert.throws(() => estimateSplatSun({ width: 4, height: 2, data: new Float32Array(6) }), /the probe that buildSplatLightProbe returns/);
  assert.throws(() => estimateSplatSun({ width: 4, height: 2, data: new Float32Array(24) }, { brightFraction: 2 }), /brightFraction must be a number from 0 to 1/);
  assert.throws(() => removeSunFromProbe(null, null), /the probe that buildSplatLightProbe returns/);
  assert.throws(() => removeSunFromProbe({ width: 4, height: 2, data: new Float32Array(24) }, { skyColor: [1] }), /sun\.skyColor must be three finite numbers/);
  assert.throws(() => probePixelDirection(0, 0, 0, 8), /positive width and height/);
});

test('the shadow functions name what to pass when the parts, the light or the map are wrong', () => {
  const box = boxPart([0, 0.5, 0], [1, 1, 1]);
  assert.throws(() => createPartShadowMap([], { lightDirection: [0, 1, 0] }), /at least one part/);
  assert.throws(() => createPartShadowMap([box]), /lightDirection \(it points toward the light\) must be three finite numbers/);
  assert.throws(() => createPartShadowMap([box], { lightDirection: [0, 0, 0] }), /non-zero vector/);
  assert.throws(() => createPartShadowMap([box], { lightDirection: [0, 1, 0], surface: 'middle' }), /surface must be 'nearest' or 'farthest'/);
  assert.throws(() => createPartShadowMap([box], { lightDirection: [0, 1, 0], resolution: 4 }), /resolution must be a whole number from 8 to 4096/);
  assert.throws(() => createPartShadowMap([box], { lightDirection: [0, 1, 0], margin: -1 }), /margin must be 0 or a positive distance/);
  assert.throws(() => createPartShadowMap([{ geometry: {} }], { lightDirection: [0, 1, 0] }), /every part needs geometry\.positions/);
  const map = createPartShadowMap([box], { lightDirection: [0, 1, 0], resolution: 16 });
  assert.throws(() => splatShadowVisibility(new Float32Array(4), map), /3 numbers for each splat/);
  assert.throws(() => splatShadowVisibility(new Float32Array(3), {}), /the map that createPartShadowMap returns/);
  assert.throws(() => splatShadowVisibility(new Float32Array(3), map, { minimumSoftness: 1, maximumSoftness: 0.5 }), /0 <= minimumSoftness <= maximumSoftness/);
  assert.throws(() => splatShadowVisibility(new Float32Array(3), map, { fadeDistance: 0 }), /fadeDistance must be a positive distance/);
});

test('a part with no index list casts the same shadow as its indexed twin, and a part matrix moves the shadow', () => {
  const box = boxPart([0, 0.5, 0], [1, 1, 1]);
  const corners = Array.from(box.geometry.indices).flatMap(index => Array.from(box.geometry.positions.slice(index * 3, index * 3 + 3)));
  const loose = { geometry: { positions: new Float32Array(corners) } };
  const under = new Float32Array([0, 0, 0, 3, 0, 0]);
  const indexed = splatShadowVisibility(under, createPartShadowMap([box], { lightDirection: [0, 1, 0], resolution: 64 }));
  const unindexed = splatShadowVisibility(under, createPartShadowMap([loose], { lightDirection: [0, 1, 0], resolution: 64 }));
  assert.deepEqual(Array.from(unindexed), Array.from(indexed));
  assert.ok(indexed[0] < 0.2 && indexed[1] === 1, 'the splat under the box is dark and the one 3 m away is lit');
  const moved = { ...box, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1] };
  const shifted = splatShadowVisibility(under, createPartShadowMap([moved], { lightDirection: [0, 1, 0], resolution: 64 }));
  assert.ok(shifted[0] === 1 && shifted[1] < 0.2, 'the shadow follows the part 3 m along x');
});

test('shading and compositing name what to pass when an array has the wrong size', () => {
  const colors = new Uint8Array(8);
  assert.throws(() => shadeSplatColors(colors, null), /the array that splatShadowVisibility returns/);
  assert.throws(() => shadeSplatColors(colors, new Float32Array(3)), /colors needs 12 bytes for 3 visibility values/);
  assert.throws(() => shadeSplatColors(colors, new Float32Array(2), { shadowTint: [0.5] }), /shadowTint must be three finite numbers/);
  assert.throws(() => shadeSplatColors(colors, new Float32Array(2), { occlusion: new Float32Array(1) }), /occlusion needs 2 values/);
  assert.throws(() => shadeSplatColors(colors, new Float32Array(2), { occlusionStrength: 2 }), /occlusionStrength must be a number from 0 to 1/);
  const good = layer(1, [{ color: [0, 0, 0, 255], depth: 1 }]);
  assert.throws(() => compositeByDepth(null, good), /base must be \{ width, height, color, depth \}/);
  assert.throws(() => compositeByDepth(good, { width: 1, height: 1, color: new Uint8ClampedArray(3), depth: new Float32Array(1) }), /overlay\.color needs 4 bytes/);
  assert.throws(() => compositeByDepth(good, { width: 1, height: 1, color: new Uint8ClampedArray(4), depth: new Float32Array(2) }), /overlay\.depth needs 1 values/);
});

test('a probe with no splat in reach is the fallback colour in linear light, and removing no sun copies the probe', () => {
  const probe = buildSplatLightProbe(splatSet([{ position: [0, 0, -0.1] }]), { center: [0, 0, 0], width: 8, height: 4, fallback: [0.5, 0.5, 0.5] });
  assert.equal(probe.coverage, 0);
  assert.ok(Math.abs(probe.data[0] - Math.pow(0.5, 2.2)) < 1e-6);
  const copy = removeSunFromProbe(probe, null);
  assert.notEqual(copy.data, probe.data);
  assert.deepEqual(Array.from(copy.data), Array.from(probe.data));
});

test('the steps of the guide place a box on a scanned floor and darken only the floor beside it', () => {
  const points = [];
  for (let row = 0; row < 80; row++) {
    for (let column = 0; column < 80; column++) points.push({ position: [column * 0.1 - 4, 0.25, row * 0.1 - 4] });
  }
  const data = splatSet(points);
  const part = boxPart([0, 1.5, 0], [1, 1, 1]);
  part.matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const plane = fitSplatGroundPlane(data);
  part.matrix[13] += placeOnGroundPlane({ minimum: [-0.5, 1, -0.5], maximum: [0.5, 2, 0.5] }, plane);
  assert.ok(Math.abs(part.matrix[13] + 0.75) < 1e-4, 'the base of the box comes down from y = 1 to the floor at y = 0.25');
  const probe = buildSplatLightProbe(data, { center: [0, 0.75, 0], minimumDistance: 1.5 });
  const lookingDown = 31 * 64 * 3;
  assert.ok(Math.abs(probe.data[lookingDown] - Math.pow(128 / 255, 2.2)) < 1e-6, 'the grey floor is in the probe as linear light');
  const sun = estimateSplatSun(probe);
  assert.equal(sun, null, 'a grey floor with no sky holds no sun');
  const sky = removeSunFromProbe(probe, sun);
  const lightDirection = [0.3, 1, 0.2];
  const environment = { map: createEnvironmentMap({ width: sky.width, height: sky.height, data: sky.data }), lightDirection };
  assert.equal(environment.map.width, 64);
  const centers = splatCentersInWorld(data);
  const visibility = splatShadowVisibility(centers, createPartShadowMap([part], { lightDirection }));
  const colors = shadeSplatColors(data.colors, visibility);
  let darkened = 0;
  for (let index = 0; index < data.count; index++) {
    assert.equal(colors[index * 4 + 3], data.colors[index * 4 + 3], 'opacity stays');
    if (colors[index * 4] === data.colors[index * 4]) continue;
    darkened++;
    assert.ok(colors[index * 4] < data.colors[index * 4]);
    assert.ok(Math.hypot(centers[index * 3], centers[index * 3 + 2]) < 2, 'only floor splats within 2 m of the box change');
  }
  assert.ok(darkened > 50, `${darkened} floor splats lie in the shadow`);
  const underBox = (40 * 80 + 40) * 4;
  assert.ok(colors[underBox] < data.colors[underBox] * 0.8, 'the floor under the box is in full shadow');
});

test('the overcast recipe of the guide shades the floor softly around a box and adds a contact shade under it', () => {
  const points = [];
  for (let row = 0; row < 80; row++) {
    for (let column = 0; column < 80; column++) points.push({ position: [column * 0.1 - 4, 0, row * 0.1 - 4] });
  }
  const data = splatSet(points);
  const part = boxPart([0, 0.6, 0], [1, 1, 1]);
  const plane = fitSplatGroundPlane(data);
  const centers = splatCentersInWorld(data);
  const directions = [[0, 1, 0], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1]];
  const open = new Float32Array(centers.length / 3);
  for (const lightDirection of directions) {
    const map = createPartShadowMap([part], { lightDirection, resolution: 256, margin: 1 });
    const seen = splatShadowVisibility(centers, map, { sunAngularRadius: 0.2, maximumSoftness: 0.5 });
    seen.forEach((value, index) => { open[index] += value / directions.length; });
  }
  const under = createPartShadowMap([part], { lightDirection: plane.normal, resolution: 256, margin: 0.6, surface: 'farthest' });
  const contact = splatShadowVisibility(centers, under, { sunAngularRadius: 0.5, maximumSoftness: 0.4, fadeDistance: 0.8 });
  const colors = shadeSplatColors(data.colors, open, { occlusion: contact, shadowTint: [0.6, 0.6, 0.62] });
  const withoutContact = shadeSplatColors(data.colors, open, { shadowTint: [0.6, 0.6, 0.62] });
  const red = (shaded, x, z) => shaded[(Math.round((z + 4) / 0.1) * 80 + Math.round((x + 4) / 0.1)) * 4];
  const unshaded = red(data.colors, 0, 0);
  assert.ok(red(colors, 0, 0) < red(colors, 0.8, 0), 'the floor under the box is darker than the floor beside it');
  assert.ok(red(colors, 0.8, 0) < red(colors, 1.5, 0), 'the shade thins with the distance');
  assert.ok(red(colors, 1.5, 0) < unshaded && red(colors, 1.5, 0) > unshaded * 0.9, 'a metre out the shade is faint');
  assert.equal(red(colors, 3.5, 3.5), unshaded, 'far from the box the floor keeps its colour');
  assert.ok(contact[40 * 80 + 40] < 0.5, 'the floor 10 cm under the box is in the contact shade');
  assert.ok(red(colors, 0, 0) < red(withoutContact, 0, 0), 'the contact pass darkens the floor under the box further');
  assert.equal(red(colors, 1.5, 0), red(withoutContact, 1.5, 0), 'the contact pass leaves the floor beside the box alone');
});
