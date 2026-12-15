import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgentRuntime } from '../scripts/agent-runtime.mjs';
import { normalizeReview } from '../scripts/agent-review.mjs';
import { normalizeWedge } from '../scripts/agent-wedge.mjs';
import { skipOrThrow } from './helpers/dev-server-browser.js';

const PREVIEW_BUNDLE = fileURLToPath(new URL('../build/mcp/preview.js', import.meta.url));
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function assertValidPng(base64) {
  const bytes = Buffer.from(base64, 'base64');
  assert.ok(bytes.length > 64, `expected non-empty PNG, got ${bytes.length} bytes`);
  assert.deepEqual([...bytes.subarray(0, 8)], PNG_MAGIC);
  return bytes;
}

function isBrowserUnavailableError(error) {
  return /executable doesn't exist|Failed to launch|Cannot find Chrome|No usable sandbox|Target page, context or browser has been closed/i.test(String(error?.message));
}

function occludedSceneRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'crate_geo', type: 'box', bevel: 0 },
      { id: 'sphere_geo', type: 'sphere' },
    ],
    materials: [
      { id: 'wood', color: [0.65, 0.42, 0.22], roughness: 0.7 },
      { id: 'brass', color: [0.85, 0.68, 0.2], metallic: 0.9, roughness: 0.25 },
    ],
    nodes: [
      { id: 'front_crate', label: 'Front Crate', geometry: 'crate_geo', material: 'wood', translation: [0, 0.75, 1.2], scale: [2.4, 1.5, 0.4] },
      { id: 'hidden_sphere', label: 'Hidden Sphere', geometry: 'sphere_geo', material: 'brass', translation: [0, 0.75, -0.8], scale: [0.5, 0.5, 0.5] },
      { id: 'side_crate', label: 'Side Crate', geometry: 'crate_geo', material: 'wood', translation: [2.2, 0.5, 0], scale: [0.7, 1.0, 0.7] },
      { id: 'offscreen_box', label: 'Offscreen Box', geometry: 'crate_geo', material: 'wood', translation: [30, 0.5, 0] },
    ],
    camera: { eye: [0, 0.8, 5.2], target: [0.6, 0.7, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { ground: true },
  };
}

function defectRoomRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'cube_geo', type: 'box', bevel: 0 },
      {
        id: 'open_tray',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [{ op: 'delete', select: { normal: [0, 1, 0], maxAngle: 15 } }],
      },
    ],
    materials: [
      { id: 'plaster', color: [0.78, 0.77, 0.74], roughness: 0.85 },
      { id: 'floor_mat', color: [0.55, 0.56, 0.58], roughness: 0.8 },
      { id: 'red_paint', color: [0.82, 0.22, 0.18], roughness: 0.5 },
      { id: 'blue_paint', color: [0.18, 0.42, 0.82], roughness: 0.5 },
      { id: 'amber_paint', color: [0.85, 0.62, 0.16], roughness: 0.4 },
    ],
    nodes: [
      { id: 'floor', geometry: 'cube_geo', material: 'floor_mat', translation: [0, -0.1, 0], scale: [6.4, 0.2, 6.4] },
      { id: 'north_wall', geometry: 'cube_geo', material: 'plaster', translation: [0, 1.5, -3.1], scale: [6.4, 3.0, 0.2] },
      { id: 'south_wall', geometry: 'cube_geo', material: 'plaster', translation: [0, 1.5, 3.1], scale: [6.4, 3.0, 0.2] },
      { id: 'east_wall', geometry: 'cube_geo', material: 'plaster', translation: [3.1, 1.5, 0], scale: [0.2, 3.0, 6.0] },
      { id: 'west_wall', geometry: 'cube_geo', material: 'plaster', translation: [-3.1, 1.5, 0], scale: [0.2, 3.0, 6.0] },
      { id: 'ceiling', geometry: 'cube_geo', material: 'plaster', translation: [0, 3.1, 0], scale: [6.4, 0.2, 6.4] },
      { id: 'crate_a', geometry: 'cube_geo', material: 'red_paint', translation: [0, 0.51, 0], scale: [0.8, 1.0, 0.8] },
      { id: 'crate_b', geometry: 'cube_geo', material: 'blue_paint', translation: [0.6, 0.51, 0], scale: [0.8, 1.0, 0.8] },
      { id: 'floater', geometry: 'open_tray', material: 'amber_paint', translation: [-1.1, 1.4, 0.2], scale: [0.5, 0.5, 0.5] },
    ],
    camera: { eye: [0.5, 1.4, 2.2], target: [0, 0.7, 0], up: [0, 1, 0], fov: 50, near: 0.1, far: 100 },
    environment: { lightDirection: [-2, 6, 3], keyIntensity: 1.2 },
  };
}

test('normalizeReview and normalizeWedge validate overlays and NBV shot inputs cleanly', () => {
  const review = normalizeReview({
    sessionId: 'scene-1',
    expectedRevision: 2,
    overlays: ['grid', 'floating', 'grid'],
    shots: [
      { label: 'Auto', nbv: { focus: ['crate_a'] } },
      { label: 'Programmatic', camera: 'auto' },
      { label: 'Explicit', camera: { eye: [3, 2, 4], target: [0, 0.5, 0], fov: 45 } },
    ],
  });
  assert.deepEqual(review.overlays, ['grid', 'floating']);
  assert.deepEqual(review.shots[0].nbv, { focus: ['crate_a'] });
  assert.equal(review.shots[0].camera, undefined);
  assert.equal(review.shots[1].nbv, true);
  assert.equal(review.shots[1].camera, undefined);
  assert.deepEqual(review.shots[2].camera, { eye: [3, 2, 4], target: [0, 0.5, 0], fov: 45 });

  assert.throws(() => normalizeReview({
    sessionId: 'scene-1',
    expectedRevision: 0,
    overlays: ['bogus'],
    shots: [{}],
  }), error => error instanceof RangeError && error.fieldPath === 'overlays');

  assert.throws(() => normalizeReview({
    sessionId: 'scene-1',
    expectedRevision: 0,
    shots: [{ nbv: true, camera: { eye: [1, 2, 3] } }],
  }), /cannot set both nbv and an explicit camera/);

  const wedge = normalizeWedge({
    sessionId: 'scene-1',
    expectedRevision: 0,
    overlays: true,
    wedge: { target: 'environment', parameter: 'keyIntensity', values: [0.5, 1.5] },
    shots: [{ nbv: true }],
  });
  assert.deepEqual(wedge.overlays, ['grid', 'axes', 'penetration', 'floating']);
  assert.equal(wedge.shots[0].nbv, true);
  assert.equal(wedge.shots[1].nbv, true);
});

test('runtime with --nbv off omits nbv capabilities and rejects NBV look and review requests', async () => {
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 96, nbv: 'off', previewUrl: new URL('../build/mcp/preview.js', import.meta.url) });
  try {
    const capabilities = await runtime.capabilities();
    assert.equal('nbv' in capabilities.scene, false);
    assert.ok(Array.isArray(capabilities.scene.overlays.kinds));
    await assert.rejects(
      runtime.look({ sessionId: 'any', camera: 'auto' }),
      error => error instanceof RangeError && error.fieldPath === 'camera',
    );
    await assert.rejects(
      runtime.review({ sessionId: 'any', expectedRevision: 0, shots: [{ nbv: true }] }),
      error => error instanceof RangeError && error.fieldPath === 'nbv',
    );
  } finally {
    await runtime.close();
  }
});

test('headless browser verifies occluded Set-of-Mark labels, NBV clamping, AI overlays, extended views, and review', {
  skip: existsSync(PREVIEW_BUNDLE) ? false : 'needs build/mcp (npm run build:lib && node scripts/build-mcp.mjs)',
  timeout: 180000,
}, async context => {
  const runtime = createAgentRuntime({
    backend: 'cpu',
    memory: 128,
    previewUrl: new URL('../build/mcp/preview.js', import.meta.url),
  });
  const dumpDir = process.env.WAVE3_DUMP_DIR;
  if (dumpDir) {
    await mkdir(dumpDir, { recursive: true });
  }
  const maybeWritePng = async (name, base64) => {
    const bytes = assertValidPng(base64);
    if (dumpDir) {
      await writeFile(join(dumpDir, name), bytes);
    }
  };

  try {
    let occluded;
    try {
      occluded = await runtime.create({ recipe: occludedSceneRecipe() });
    } catch (error) {
      if (isBrowserUnavailableError(error)) {
        skipOrThrow(context, `Chrome unavailable: ${error.message}`);
        return;
      }
      throw error;
    }

    const somLook = await runtime.look({
      sessionId: occluded.sessionId,
      width: 384,
      height: 288,
      labels: true,
    });
    await maybeWritePng('01-occluded-labels.png', somLook.data);

    const somLabels = somLook.metadata.labels;
    assert.ok(Array.isArray(somLabels));
    assert.equal(somLabels.some(entry => entry.id === 'Automatic floor'), false);

    const frontLabel = somLabels.find(entry => entry.id === 'front_crate');
    const hiddenLabel = somLabels.find(entry => entry.id === 'hidden_sphere');
    const sideLabel = somLabels.find(entry => entry.id === 'side_crate');
    const offscreenLabel = somLabels.find(entry => entry.id === 'offscreen_box');

    assert.equal(frontLabel.visible, true);
    assert.ok(frontLabel.visiblePixels > 100);
    assert.deepEqual(frontLabel.occluded_by, []);

    assert.equal(sideLabel.visible, true);
    assert.ok(sideLabel.visiblePixels > 20);

    assert.equal(hiddenLabel.visible, false);
    assert.equal(hiddenLabel.offscreen, false);
    assert.equal(hiddenLabel.visiblePixels, 0);
    assert.deepEqual(hiddenLabel.occluded_by, ['front_crate']);

    assert.equal(offscreenLabel.visible, false);
    assert.equal(offscreenLabel.offscreen, true);
    assert.deepEqual(offscreenLabel.occluded_by, []);

    const objectIdLook = await runtime.look({
      sessionId: occluded.sessionId,
      width: 384,
      height: 288,
      view: 'objectId',
      labels: true,
    });
    await maybeWritePng('02-object-id.png', objectIdLook.data);
    assert.equal(objectIdLook.metadata.view, 'objectId');
    assert.ok(objectIdLook.metadata.objectNodes.front_crate?.length > 0);
    assert.ok(objectIdLook.metadata.objectNodes.side_crate?.length > 0);
    assert.equal('Automatic floor' in objectIdLook.metadata.objectNodes, false);
    assert.deepEqual(objectIdLook.metadata.labels.find(entry => entry.id === 'hidden_sphere')?.occluded_by, ['front_crate']);

    await runtime.dispose({ sessionId: occluded.sessionId });

    // 2. Walled room with PENETRATION + FLOATING + open_tray mesh for wireframe.
    const roomSession = await runtime.create({ recipe: defectRoomRecipe() });
    const initialRecipe = await runtime.exportRecipe({ sessionId: roomSession.sessionId });

    const nbvOverlayLook = await runtime.look({
      sessionId: roomSession.sessionId,
      width: 480,
      height: 360,
      camera: 'auto',
      overlays: true,
      labels: true,
    });
    await maybeWritePng('03-nbv-overlays.png', nbvOverlayLook.data);

    const nbvMeta = nbvOverlayLook.metadata.nbv;
    assert.ok(nbvMeta, 'metadata.nbv is present');
    assert.equal(nbvMeta.candidatesEvaluated, 24);
    assert.ok(nbvMeta.validCandidates > 0);
    assert.ok(nbvMeta.focusIds.includes('crate_a') && nbvMeta.focusIds.includes('crate_b'));
    assert.ok(nbvMeta.axisVectors.length >= 2);
    assert.ok(Math.abs(nbvMeta.camera.eye[0]) < 3 - 0.1, `NBV eye.x=${nbvMeta.camera.eye[0]} stays inside room`);
    assert.ok(Math.abs(nbvMeta.camera.eye[2]) < 3 - 0.1, `NBV eye.z=${nbvMeta.camera.eye[2]} stays inside room`);
    assert.ok(nbvMeta.camera.eye[1] > 0.05 && nbvMeta.camera.eye[1] < 3 - 0.1, `NBV eye.y=${nbvMeta.camera.eye[1]} stays inside ceiling/floor`);

    assert.deepEqual(nbvOverlayLook.metadata.overlays.drawn, ['grid', 'axes', 'penetration', 'floating']);
    assert.ok(nbvOverlayLook.metadata.overlays.counts.penetration >= 1);
    assert.ok(nbvOverlayLook.metadata.overlays.counts.floating >= 1);

    const afterNbvRecipe = await runtime.exportRecipe({ sessionId: roomSession.sessionId });
    assert.equal(afterNbvRecipe.revision, initialRecipe.revision, 'NBV look does not mutate revision');
    assert.deepEqual(afterNbvRecipe.recipe.camera, initialRecipe.recipe.camera, 'NBV look does not mutate scene.camera');

    // 3. Extended look views: wireframe & depth.
    const wireframeLook = await runtime.look({
      sessionId: roomSession.sessionId,
      width: 480,
      height: 360,
      view: 'wireframe',
    });
    await maybeWritePng('04-wireframe.png', wireframeLook.data);
    assert.equal(wireframeLook.metadata.view, 'wireframe');
    assert.ok(wireframeLook.metadata.wireframe.edges.regular > 0);
    assert.ok(wireframeLook.metadata.wireframe.edges.boundary > 0);
    assert.ok(wireframeLook.metadata.wireframe.faultyParts.some(part => part.part === 'floater'));

    const depthLook = await runtime.look({
      sessionId: roomSession.sessionId,
      width: 480,
      height: 360,
      view: 'depth',
    });
    await maybeWritePng('05-depth.png', depthLook.data);
    assert.equal(depthLook.metadata.view, 'depth');
    assert.ok(Number.isFinite(depthLook.metadata.depthRangeMetres));
    assert.ok(depthLook.metadata.depthRangeMetres >= 2 && depthLook.metadata.depthRangeMetres <= 100);

    // 4. lastApplyDiff tracking across editMesh + review with nbv & overlays.
    const checkpoint = await runtime.checkpoint({ sessionId: roomSession.sessionId });
    const meshEdited = await runtime.editMesh({
      sessionId: roomSession.sessionId,
      expectedRevision: roomSession.revision,
      geometry: 'open_tray',
      edits: [{ op: 'translate', offset: [0, 0.05, 0] }],
    });
    const editedNbvLook = await runtime.look({
      sessionId: roomSession.sessionId,
      width: 384,
      height: 288,
      camera: 'auto',
    });
    assert.equal(editedNbvLook.metadata.nbv.focusIds[0], 'floater', 'editMesh puts changed geometry node first in NBV focusIds');

    const reviewOutput = await runtime.review({
      sessionId: roomSession.sessionId,
      expectedRevision: meshEdited.revision,
      width: 320,
      height: 240,
      labels: true,
      overlays: ['grid', 'floating'],
      shots: [
        { label: 'defect', nbv: true },
        { label: 'manual', camera: { eye: [2.1, 1.4, 2.1], target: [0, 0.7, 0], fov: 50 } },
      ],
    });
    await maybeWritePng('06-review-nbv-overlays.png', reviewOutput.data);
    assert.equal(reviewOutput.metadata.shots[0].nbv.focusIds[0], 'floater', 'review forwards lastApplyDiff to private session');
    assert.deepEqual(reviewOutput.metadata.shots[0].overlays.drawn, ['grid', 'floating']);
    assert.ok(reviewOutput.metadata.shots[0].overlays.counts.floating >= 1);
    assert.deepEqual(reviewOutput.metadata.shots[1].camera.eye, [2.1, 1.4, 2.1]);

    const restored = await runtime.restore({
      sessionId: roomSession.sessionId,
      checkpointId: checkpoint.checkpointId,
      expectedRevision: meshEdited.revision,
    });
    const postRestoreLook = await runtime.look({
      sessionId: roomSession.sessionId,
      width: 320,
      height: 240,
      camera: 'auto',
    });
    assert.equal(postRestoreLook.metadata.nbv.focusIds[0], 'crate_a', 'restore resets lastApplyDiff so findings drive NBV');
    assert.equal(restored.revision, meshEdited.revision + 1);

    // 5. Clean scene: setMeshStack maps changed geometry back to referencing node ID exclusively.
    const cleanSession = await runtime.create({
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 1,
        geometries: [
          { id: 'mesh_a', type: 'mesh', base: { type: 'box', bevel: 0 } },
          { id: 'box_b', type: 'box', bevel: 0 },
        ],
        materials: [{ id: 'clay', color: [0.6, 0.6, 0.6], roughness: 0.7 }],
        nodes: [
          { id: 'prop_a', geometry: 'mesh_a', material: 'clay', translation: [-1.5, 0.5, 0] },
          { id: 'prop_b', geometry: 'box_b', material: 'clay', translation: [1.5, 0.5, 0] },
        ],
        camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45 },
        environment: { ground: true },
      },
    });
    await runtime.setMeshStack({
      sessionId: cleanSession.sessionId,
      expectedRevision: cleanSession.revision,
      geometry: 'mesh_a',
      stack: [{ op: 'subdivide', levels: 1 }],
    });
    const stackLook = await runtime.look({
      sessionId: cleanSession.sessionId,
      width: 320,
      height: 240,
      camera: 'auto',
    });
    assert.deepEqual(stackLook.metadata.nbv.focusIds, ['prop_a'], 'setMeshStack maps changed geometry back to referencing node ID');
  } finally {
    await runtime.close();
  }
});
