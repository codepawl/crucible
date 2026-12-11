// The Studio host bridge passes the agent's branches, read from the file beside the scene, to the host (#3887).
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createStudioAgentBridge } from '../bin/crucible-studio-bridge.mjs';
import { branchesFilePathFor, writeBranchesFile } from '../src/agent-branches-file.js';

const recipe = {
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
  materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
  nodes: [{ id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] }],
  camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
};

function variant(materialColor) {
  return { ...recipe, materials: [{ ...recipe.materials[0], color: materialColor }] };
}

async function tick() {
  await new Promise(resolveTick => setTimeout(resolveTick, 25));
}

test('branches reach the host with the scene and again when only the branches file changes', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'bridge-branches-'));
  const scenePath = join(folder, 'scene.json');
  await writeFile(scenePath, JSON.stringify(recipe));
  const updates = [];
  let child;
  const bridge = createStudioAgentBridge({
    scenePath,
    outPath: scenePath,
    cliArgs: ['unused'],
    onSceneUpdated: update => { updates.push(update); },
    spawnProcess: () => {
      child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => child.emit('close', 130);
      return child;
    },
  });
  try {
    const run = bridge.send('Try colours');
    await tick();
    const step = { type: 'step', tool: 'scene_apply', summary: 'Forked warm', nodeId: null };
    child.stdout.write(`${JSON.stringify(step)}\n`);
    await tick();
    assert.equal(updates.length, 1);
    assert.deepEqual(updates[0].branches, [], 'no file means no branches');
    assert.equal(updates[0].branchesNotice, null);

    await writeBranchesFile(branchesFilePathFor(scenePath), { baseKey: 'base', branches: [{ name: 'warm', baseKey: 'older-base', recipe: variant([0.9, 0.5, 0.1]) }] });
    child.stdout.write(`${JSON.stringify(step)}\n`);
    await tick();
    assert.equal(updates.length, 2, 'only the branches file changed');
    assert.deepEqual(updates[1].branches.map(branch => branch.name), ['warm']);
    assert.equal(updates[1].branches[0].baseKey, 'older-base', 'the bridge hands each variant its own base key to the host');
    assert.equal(updates[1].text, updates[0].text);

    child.stdout.write(`${JSON.stringify(step)}\n`);
    await tick();
    assert.equal(updates.length, 2, 'nothing changed, nothing is sent');

    await writeFile(branchesFilePathFor(scenePath), '{ broken');
    child.stdout.write(`${JSON.stringify(step)}\n`);
    await tick();
    assert.equal(updates.length, 3);
    assert.deepEqual(updates[2].branches, []);
    assert.match(updates[2].branchesNotice, /could not be read as JSON/);

    await writeBranchesFile(branchesFilePathFor(scenePath), { baseKey: 'base', branches: [{ name: 'bad', recipe: { format: 'crucible.scene', schemaVersion: 1, nodes: [{ id: 'x', geometry: 'missing' }] } }] });
    child.stdout.write(`${JSON.stringify(step)}\n`);
    await tick();
    assert.deepEqual(updates[3].branches, []);
    assert.match(updates[3].branchesNotice, /fails validation/);
    bridge.stop();
    await run;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
