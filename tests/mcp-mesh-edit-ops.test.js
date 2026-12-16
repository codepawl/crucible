import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { createAgentScene, AGENT_SCENE_CAPABILITIES } from '../src/agent-scene.js';
import { MESH_EDIT_OPERATIONS } from '../src/mesh-operations.js';

// The mesh_edit tool takes the ops the recipe path takes (#2126): both lists come from MESH_EDIT_OPERATIONS, scene_capabilities
// meshEdits reports it, and the `operations` topic lists only types scene_apply accepts.

const SESSION_ID = '3f1c2a64-9d7e-4b1a-8c55-2a6f0e9d1b77';

function meshRecipe(edits) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'm', type: 'mesh', base: { type: 'box', bevel: 0 }, edits }],
    materials: [{ id: 'blue', color: [0.1, 0.3, 0.8] }],
    nodes: [{ id: 'n', geometry: 'm', material: 'blue' }],
  };
}

async function connect(context) {
  let scene;
  const runtime = {
    async capabilities() { return { scene: AGENT_SCENE_CAPABILITIES, phase: 'idle', availableIn: 'test' }; },
    async create({ recipe }) {
      scene = createAgentScene(recipe);
      return { sessionId: SESSION_ID, revision: scene.revision, render: { backend: 'fake' } };
    },
    async editMesh({ expectedRevision, geometry, edits, replace }) {
      scene.apply([{ type: 'edit-mesh', geometry, edits, ...(replace === undefined ? {} : { replace }) }], { expectedRevision });
      return { sessionId: SESSION_ID, revision: scene.revision, mesh: scene.inspectMeshes({ geometries: [geometry] }).meshes[0] };
    },
    async setMeshStack({ expectedRevision, geometry, stack, apply }) {
      scene.apply([{ type: 'set-mesh-stack', geometry, ...(stack === undefined ? {} : { stack }), ...(apply === undefined ? {} : { apply }) }], { expectedRevision });
      return { sessionId: SESSION_ID, revision: scene.revision, mesh: scene.inspectMeshes({ geometries: [geometry] }).meshes[0] };
    },
    async apply({ expectedRevision, operations }) {
      scene.apply(operations, { expectedRevision });
      return { sessionId: SESSION_ID, revision: scene.revision, render: { backend: 'fake' } };
    },
    async close() {},
    activeSessionId() { return scene ? SESSION_ID : null; },
  };
  const server = createAgentMcpServer(runtime);
  const client = new Client({ name: 'mesh-edit-ops-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

// Each case is a mesh before the op (prelude edits in the recipe) and the op itself. delete_loose has no recipe prelude that leaves a loose
// vertex, so it must reach the engine and fail there with the engine's own error, the same as in a recipe.
const OP_CASES = {
  split_edges: { prelude: [], edit: { op: 'split_edges', edges: { all: true } } },
  flatten: { prelude: [{ op: 'translate', select: { tag: 'top' }, offset: [0, 0.3, 0.1] }], edit: { op: 'flatten', verts: { all: true }, normal: [0, 1, 0] } },
  circularize: { prelude: [{ op: 'loop_cut', name: 'ring', edges: { along: [0, 1, 0] } }], edit: { op: 'circularize', verts: { inside: { min: [-1, -0.01, -1], max: [1, 0.01, 1] } } } },
  unsubdivide: { prelude: [{ op: 'subdivide', levels: 1 }], edit: { op: 'unsubdivide' } },
  merge_verts: { prelude: [], edit: { op: 'merge_verts', vertices: [0, 1], at: 'center' } },
  make_face: { prelude: [{ op: 'delete', select: { tag: 'top' } }], edit: { op: 'make_face', vertices: [1, 3, 5, 7] } },
  delete_loose: { prelude: [], edit: { op: 'delete_loose' }, engineError: /no loose vertex/ },
  transform_selection: { prelude: [], edit: { op: 'transform_selection', select: { tag: 'top' }, rotation: { axis: [0, 0, 1], angle: 0.5 }, scale: [1, 2, 1], falloff: { radius: 2, curve: 'linear' } } },
  mark_edge: { prelude: [], edit: { op: 'mark_edge', edges: { all: true }, seam: true, sharp: true, crease: 1.5, bevelWeight: 0.5 } },
  slide: { prelude: [{ op: 'loop_cut', name: 'ring', edges: { along: [0, 1, 0] } }], edit: { op: 'slide', edges: { boundaryOf: { inside: { min: [-1, 0.01, -1], max: [1, 1, 1] } } }, factor: 0.25 } },
  rip: { prelude: [], edit: { op: 'rip', edges: { boundaryOf: { tag: 'top' } }, offset: [0, 0.1, 0], fill: true } },
  spin: { prelude: [], edit: { op: 'spin', select: { tag: 'top' }, center: [2, 0, 0], axis: [0, 0, 1], angle: 90, steps: 4 } },
  connect_verts: { prelude: [], edit: { op: 'connect_verts', vertices: [0, 2] } },
  to_sphere: { prelude: [], edit: { op: 'to_sphere', verts: { all: true }, factor: 0.5 } },
  shear: { prelude: [], edit: { op: 'shear', verts: { all: true }, axis: 'x', along: 'y', factor: 0.5 } },
  shrink_fatten: { prelude: [], edit: { op: 'shrink_fatten', verts: { all: true }, distance: 0.1, even: true } },
  randomize: { prelude: [], edit: { op: 'randomize', verts: { all: true }, amount: 0.05, seed: 2 } },
  shade_flat: { prelude: [], edit: { op: 'shade_flat', select: { tag: 'top' } } },
  shade_smooth: { prelude: [], edit: { op: 'shade_smooth' } },
  duplicate_elements: { prelude: [], edit: { op: 'duplicate_elements', select: { tag: 'top' }, offset: [0, 1, 0] } },
  repair: { prelude: [], edit: { op: 'repair' } },
};

function recipeMeshReport(edits) {
  return createAgentScene(meshRecipe(edits)).inspectMeshes({ geometries: ['m'] }).meshes[0];
}

for (const [name, { prelude, edit, engineError }] of Object.entries(OP_CASES)) {
  test(`mesh_edit runs ${name} like a recipe geometry edit`, async context => {
    const client = await connect(context);
    await client.callTool({ name: 'scene_create', arguments: { recipe: meshRecipe(prelude) } });
    const result = await client.callTool({ name: 'mesh_edit', arguments: { sessionId: SESSION_ID, expectedRevision: 0, geometry: 'm', edits: [edit] } });
    if (engineError) {
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, engineError);
      assert.throws(() => recipeMeshReport([...prelude, edit]), engineError);
      return;
    }
    assert.equal(result.isError, undefined, result.content?.[0]?.text);
    const fromRecipe = recipeMeshReport([...prelude, edit]);
    const reported = result.structuredContent.mesh;
    assert.equal(reported.edits.length, prelude.length + 1, 'the new edit ran after the prelude');
    assert.deepEqual(reported.edits.at(-1), fromRecipe.edits.at(-1));
    assert.deepEqual(reported.counts, fromRecipe.counts);
    assert.deepEqual(reported.bounds, fromRecipe.bounds);
    assert.ok(Object.keys(reported.edits.at(-1)).length > 0, `${name} reports what it did`);
  });
}

test('the mesh_edit op list is MESH_EDIT_OPERATIONS, the list scene_capabilities meshEdits reports', async context => {
  const client = await connect(context);
  const tool = (await client.listTools()).tools.find(candidate => candidate.name === 'mesh_edit');
  const toolOperations = tool.inputSchema.properties.edits.items.properties.op.enum;
  assert.deepEqual([...toolOperations].sort(), Object.keys(MESH_EDIT_OPERATIONS).sort());
  assert.deepEqual([...AGENT_SCENE_CAPABILITIES.meshEdits.operations].sort(), [...toolOperations].sort());
});

test('every type the operations topic lists is accepted by scene_apply', async context => {
  const client = await connect(context);
  await client.callTool({ name: 'scene_create', arguments: { recipe: meshRecipe([]) } });
  for (const type of AGENT_SCENE_CAPABILITIES.operations) {
    let message = '';
    try {
      const result = await client.callTool({ name: 'scene_apply', arguments: { sessionId: SESSION_ID, expectedRevision: 0, operations: [{ type }] } });
      message = result.isError ? result.content[0].text : '';
    } catch (error) {
      message = error.message;
    }
    assert.doesNotMatch(message, /Invalid discriminator|invalid_union/i, `scene_apply refuses the listed type ${type}`);
  }
  for (const type of ['edit-mesh', 'set-mesh-stack']) assert.ok(!AGENT_SCENE_CAPABILITIES.operations.includes(type), `${type} is the mesh_edit or mesh_stack tool, not a scene_apply type`);
});

test('mesh_edit passes Bevel v2 options through to the engine and rejects unknown bevel fields', async context => {
  const client = await connect(context);
  await client.callTool({ name: 'scene_create', arguments: { recipe: meshRecipe([]) } });
  const result = await client.callTool({
    name: 'mesh_edit',
    arguments: {
      sessionId: SESSION_ID,
      expectedRevision: 0,
      geometry: 'm',
      edits: [{
        op: 'bevel',
        name: 'corner',
        affect: 'vertices',
        verts: { all: true },
        width: 0.15,
        segments: 2,
        vmeshMethod: 'cutoff',
        markSeam: true,
      }],
    },
  });
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  assert.ok(result.structuredContent.mesh.counts.faces > 6);

  const rejected = await client.callTool({
    name: 'mesh_edit',
    arguments: {
      sessionId: SESSION_ID,
      expectedRevision: 1,
      geometry: 'm',
      edits: [{ op: 'bevel', width: 0.1, bogusField: true }],
    },
  });
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /remove "bogusField"/);
});

test('mesh_edit takes a list as the bevel profile and refuses a bad curve with the value in the message', async context => {
  const client = await connect(context);
  await client.callTool({ name: 'scene_create', arguments: { recipe: meshRecipe([]) } });
  const bevel = (profile, expectedRevision) => ({
    name: 'mesh_edit',
    arguments: { sessionId: SESSION_ID, expectedRevision, geometry: 'm', edits: [{ op: 'bevel', edges: { all: true }, width: 0.1, segments: 3, profile }] },
  });
  const accepted = await client.callTool(bevel([[0, 1], [0.5, 0.8], [1, 0]], 0));
  assert.equal(accepted.isError, undefined, accepted.content?.[0]?.text);
  assert.ok(accepted.structuredContent.mesh.counts.faces > 6);
  const refused = await client.callTool(bevel([[0, 1], [0.6, 0.2], [0.4, 0.5], [1, 0]], 1));
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /profile: got \[\[0,1\],\[0\.6,0\.2\],\[0\.4,0\.5\],\[1,0\]\].*goes back/);
});

test('mesh_edit passes decimate planar/unsubdivide and remesh modes through cleanly', async context => {
  const client = await connect(context);
  await client.callTool({ name: 'scene_create', arguments: { recipe: meshRecipe([{ op: 'subdivide', levels: 1, crease: { all: true }, sharpness: 10 }]) } });
  const planar = await client.callTool({
    name: 'mesh_edit',
    arguments: {
      sessionId: SESSION_ID,
      expectedRevision: 0,
      geometry: 'm',
      edits: [{ op: 'decimate', mode: 'planar', angleLimit: 5, delimit: ['seam'] }],
    },
  });
  assert.equal(planar.isError, undefined, planar.content?.[0]?.text);
  assert.equal(planar.structuredContent.mesh.counts.faces, 6);

  const remeshed = await client.callTool({
    name: 'mesh_edit',
    arguments: {
      sessionId: SESSION_ID,
      expectedRevision: 1,
      geometry: 'm',
      edits: [{ op: 'remesh', mode: 'blocks', resolution: 10 }],
    },
  });
  assert.equal(remeshed.isError, undefined, remeshed.content?.[0]?.text);
  assert.ok(remeshed.structuredContent.mesh.counts.faces >= 6);
});

test('mesh_edit passes new UV pipeline, smart projection, uv_warp, and subdivide options', async context => {
  const client = await connect(context);
  await client.callTool({ name: 'scene_create', arguments: { recipe: meshRecipe([]) } });
  const projected = await client.callTool({
    name: 'mesh_edit',
    arguments: {
      sessionId: SESSION_ID,
      expectedRevision: 0,
      geometry: 'm',
      edits: [
        { op: 'subdivide', levels: 1, mode: 'simple', boundarySmooth: 'all' },
        { op: 'uv_project', mode: 'smart', angleLimit: 60, shape: 'concave' },
        { op: 'uv_warp', offset: [0.05, 0.05], scale: [0.8, 0.8] },
      ],
    },
  });
  assert.equal(projected.isError, undefined, projected.content?.[0]?.text);
  assert.equal(projected.structuredContent.mesh.counts.faces, 24);
});

test('mesh_edit accepts sculpt brushes with falloff, mask, and symmetry and rejects invalid brush options', async context => {
  const client = await connect(context);
  await client.callTool({ name: 'scene_create', arguments: { recipe: meshRecipe([]) } });
  const sculpted = await client.callTool({
    name: 'mesh_edit',
    arguments: {
      sessionId: SESSION_ID,
      expectedRevision: 0,
      geometry: 'm',
      edits: [
        { op: 'subdivide', levels: 2, mode: 'simple' },
        {
          op: 'sculpt',
          symmetry: ['x'],
          strokes: [
            { type: 'mask', center: [0, -0.5, 0], radius: 0.5, strength: 1, falloff: 'constant' },
            { type: 'draw', center: [0, 0.5, 0], radius: 0.6, strength: 0.2, falloff: 'sphere' },
            { type: 'grab', center: [0.5, 0, 0], radius: 0.5, strength: 0.5, delta: [0.1, 0, 0], falloff: 'linear' },
          ],
        },
      ],
    },
  });
  assert.equal(sculpted.isError, undefined, sculpted.content?.[0]?.text);
  assert.ok(sculpted.structuredContent.mesh.edits[1].movedVertices > 0);

  const rejected = await client.callTool({
    name: 'mesh_edit',
    arguments: {
      sessionId: SESSION_ID,
      expectedRevision: 1,
      geometry: 'm',
      edits: [
        {
          op: 'sculpt',
          strokes: [{ type: 'draw', center: [0, 0, 0], radius: 0.5, strength: 0.2, delta: [0, 1, 0] }],
        },
      ],
    },
  });
  assert.equal(rejected.isError, true);
});

test('mesh_edit and mesh_stack pass engine-checked options, sculpt filters, and Box 4 batch ops (#3887)', async context => {
  const client = await connect(context);
  await client.callTool({
    name: 'scene_create',
    arguments: {
      recipe: {
        ...meshRecipe([]),
        geometries: [
          { id: 'm', type: 'mesh', base: { type: 'box', bevel: 0 }, lods: { levels: [0.5] } },
        ],
      },
    },
  });

  const extraOptions = await client.callTool({
    name: 'mesh_edit',
    arguments: {
      sessionId: SESSION_ID,
      expectedRevision: 0,
      geometry: 'm',
      edits: [
        { op: 'inset_region', select: { tag: 'top' }, thickness: 0.1, outset: false, even: true, name: 'rim' },
        { op: 'displace', direction: [0, 0.05, 0], field: 1, midlevel: 0 },
        { op: 'shrinkwrap', target: { type: 'sphere' }, scale: [1.5, 1.5, 1.5], mode: 'project', axis: 'normal', positive: true, negative: false, cull: 'none', onMiss: 'keep' },
        {
          op: 'sculpt',
          radial: { axis: 'y', count: 4 },
          strokes: [{ type: 'clayThumb', center: [0, 0.5, 0], radius: 0.4, strength: 0.1, delta: [0.2, 0, 0] }],
        },
        {
          op: 'sculpt',
          strokes: [{ filter: 'smooth', iterations: 1, strength: 0.2 }],
        },
        { op: 'extrude_verts', verts: { vertices: [0] }, offset: [0, 0.25, 0], name: 'spike' },
        { op: 'triangulate', quadMethod: 'shortest' },
        { op: 'flip_edge', edges: { between: [{ tag: 'top' }, { tag: 'top' }] } },
      ],
    },
  });
  assert.equal(extraOptions.isError, undefined, extraOptions.content?.[0]?.text);

  const stacked = await client.callTool({
    name: 'mesh_stack',
    arguments: {
      sessionId: SESSION_ID,
      expectedRevision: 1,
      geometry: 'm',
      stack: [
        { op: 'displace', direction: [0, 0.02, 0], field: 1, midlevel: 0 },
        { op: 'solidify', thickness: 0.02, mode: 'simple', rim: true },
      ],
    },
  });
  assert.equal(stacked.isError, undefined, stacked.content?.[0]?.text);

  const rejectedUnknown = await client.callTool({
    name: 'mesh_edit',
    arguments: {
      sessionId: SESSION_ID,
      expectedRevision: 2,
      geometry: 'm',
      edits: [{ op: 'inset_region', select: { tag: 'top' }, thickness: 0.1, bogusOption: true }],
    },
  });
  assert.equal(rejectedUnknown.isError, true);
  assert.match(rejectedUnknown.content[0].text, /bogusOption/);

  const caps = await client.callTool({
    name: 'scene_capabilities',
    arguments: { topic: ['meshEdit.sculpt', 'meshEdit.bevel', 'meshEdit.solidify', 'meshEdit.tris_to_quads', 'meshRetopo', 'meshLods', 'operators'] },
  });
  assert.equal(caps.isError, undefined);
  assert.ok(caps.structuredContent.answers['meshEdit.sculpt'].notes.engineFields.includes('radial'));
  assert.ok(caps.structuredContent.answers['meshEdit.sculpt'].notes.optionNotes.types.includes('clayThumb'));
  assert.match(caps.structuredContent.answers['meshEdit.sculpt'].notes.optionNotes.symmetry, /\["x", "y", "z"\]/);
  assert.match(caps.structuredContent.answers['meshEdit.solidify'].notes.optionNotes.clamp, /0\.\.100/);
  assert.ok(caps.structuredContent.answers['meshEdit.tris_to_quads'].notes.optionNotes.compareMaterial);
  assert.equal(caps.structuredContent.answers['meshEdit.tris_to_quads'].notes.optionNotes.compareUvs, undefined);
  assert.ok(caps.structuredContent.answers['meshEdit.bevel'].notes.engineFields.includes('hardenNormals'));
  assert.match(caps.structuredContent.answers.meshRetopo.value, /flip_edge/);
  assert.match(caps.structuredContent.answers.meshLods.value, /levels/);
  assert.ok(caps.structuredContent.answers.operators.value['purge-unused']);
  assert.ok(caps.structuredContent.answers.operators.value.align);
});
