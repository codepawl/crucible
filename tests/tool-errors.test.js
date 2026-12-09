import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';
import { sessionProblem } from '../src/agent-errors.js';
import { ARGUMENT_LIMITS, OPEN_FIELD_LIMITS, argumentLimitProblem, openRecord, openValue, readableErrorMessage, withoutHomeFolder } from '../scripts/mcp-server.mjs';

function baseRecipe() {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }, { id: 'block', type: 'mesh', base: { type: 'box', bevel: 0 } }],
    materials: [{ id: 'paint', color: [0.2, 0.4, 0.8] }],
    nodes: [{ id: 'body', geometry: 'cube', material: 'paint' }, { id: 'child', parent: 'body' }],
  };
}

function withRecipe(change) {
  const recipe = baseRecipe();
  change(recipe);
  return () => createAgentScene(recipe);
}

function onScene(action) {
  return () => action(createAgentScene(baseRecipe()));
}

// Each trigger is a way an agent reaches an error. The message must say what failed and what to do next.
const TRIGGERS = {
  'unknown geometry type': withRecipe(recipe => { recipe.geometries[0].type = 'pyramid'; }),
  'unknown geometry field': withRecipe(recipe => { recipe.geometries[0].width = 2; }),
  'node refers to a missing geometry': withRecipe(recipe => { recipe.nodes[0].geometry = 'nothing'; }),
  'node refers to a missing material': withRecipe(recipe => { recipe.nodes[0].material = 'nothing'; }),
  'node with a material and no geometry': withRecipe(recipe => { delete recipe.nodes[0].geometry; }),
  'node parent that does not exist': withRecipe(recipe => { recipe.nodes[1].parent = 'ghost'; }),
  'duplicate node id': withRecipe(recipe => { recipe.nodes.push({ id: 'body' }); }),
  'opacity above one': withRecipe(recipe => { recipe.materials[0].opacity = 2; }),
  'unknown alpha mode': withRecipe(recipe => { recipe.materials[0].alphaMode = 'additive'; }),
  'pattern with one colour': withRecipe(recipe => { recipe.materials[0].pattern = { type: 'bricks', colors: [[1, 1, 1]] }; }),
  'transmission on an unlit material': withRecipe(recipe => { Object.assign(recipe.materials[0], { tag: 'unlit', transmission: 0.5 }); }),
  'mesh edit with an unknown op': withRecipe(recipe => { recipe.geometries[1].edits = [{ op: 'explode' }]; }),
  'mesh edit that selects nothing': onScene(scene => scene.apply([{ type: 'edit-mesh', geometry: 'block', edits: [{ op: 'delete', select: { tag: 'nowhere' } }] }], { expectedRevision: 0 })),
  'mesh edit on a primitive geometry': onScene(scene => scene.apply([{ type: 'edit-mesh', geometry: 'cube', edits: [{ op: 'flip_normals', select: { all: true } }] }], { expectedRevision: 0 })),
  'mesh edit on a missing geometry': onScene(scene => scene.apply([{ type: 'edit-mesh', geometry: 'nothing', edits: [{ op: 'flip_normals', select: { all: true } }] }], { expectedRevision: 0 })),
  'stale revision': onScene(scene => scene.apply([{ type: 'set-node', id: 'body', translation: [1, 0, 0] }], { expectedRevision: 9 })),
  'unknown operation type': onScene(scene => scene.apply([{ type: 'set-everything' }], { expectedRevision: 0 })),
  'set-node on a missing node': onScene(scene => scene.apply([{ type: 'set-node', id: 'ghost', translation: [1, 0, 0] }], { expectedRevision: 0 })),
  'set-node with an unknown field': onScene(scene => scene.apply([{ type: 'set-node', id: 'body', colour: 'red' }], { expectedRevision: 0 })),
  'remove a geometry that a node uses': onScene(scene => scene.apply([{ type: 'remove-geometry', id: 'cube' }], { expectedRevision: 0 })),
  'remove a node that has children': onScene(scene => scene.apply([{ type: 'remove-node', id: 'body' }], { expectedRevision: 0 })),
  'inspect a missing node': onScene(scene => scene.inspect({ ids: ['ghost'] })),
  'inspect with an unknown option': onScene(scene => scene.inspect({ kind: 'hierarchy' })),
  'mesh inspect of a missing geometry': onScene(scene => scene.inspectMeshes({ geometries: ['nothing'] })),
  'rotation that is not a unit quaternion': withRecipe(recipe => { recipe.nodes[0].rotation = [0, 0, 0, 0]; }),
  'scale that is not positive': withRecipe(recipe => { recipe.nodes[0].scale = [1, 0, 1]; }),
  'motion with an unknown field': withRecipe(recipe => { recipe.motion = { duration: 1, loop: false, tracks: [], speed: 2 }; }),
};

// A message needs a next action: an imperative, a statement of the accepted values, or a list of valid choices.
const NEXT_ACTION = /\b(use|call|set|remove|drop|pass|add|move|run|raise|lower|choose|check|read|list|re-?export|undo|assign|thicken|try|fix|delete|select|dispose|create|inspect|provide|name|must|needs?|expected|allowed|one of|known|between|within|at most|at least|nonzero|positive|finite)\b/i;

for (const [label, trigger] of Object.entries(TRIGGERS)) {
  test(`error for ${label} names what failed and what to do next`, () => {
    let message;
    try {
      trigger();
    } catch (error) {
      message = readableErrorMessage(error);
    }
    assert.ok(message, `${label} must throw`);
    assert.ok(message.length >= 30, `too short to name what failed: "${message}"`);
    assert.match(message, NEXT_ACTION, `no next action in: "${message}"`);
    assert.doesNotMatch(message, /^page\.evaluate|https?:\/\//, `leaks bundle internals: "${message}"`);
  });
}

test('a session error names the active session or says how to create one', () => {
  assert.match(sessionProblem('abc', undefined), /scene_create/);
  assert.match(sessionProblem('abc', 'live-id'), /active session is live-id/);
});

test('page errors lose the evaluate prefix and the bundle stack', () => {
  const error = new Error('page.evaluate: RangeError: Unknown mesh ID: node1. Use mesh-0. at Object.inspect (http://127.0.0.1:5173/preview.js:1:2) at Array.map (<anonymous>)');
  assert.equal(readableErrorMessage(error), 'Unknown mesh ID: node1. Use mesh-0.');
});

// Messages a JavaScript engine writes for a bug in our code. The agent must get advice instead, never the raw text.
const ENGINE_FAULTS = [
  new TypeError("Cannot read properties of undefined (reading 'map')"),
  new TypeError('page.evaluate: TypeError: scene.inspect is not a function at Object.look (http://127.0.0.1:5173/preview.js:1:2)'),
  new TypeError('undefined is not iterable (cannot read property Symbol(Symbol.iterator))'),
  new ReferenceError('sessionProblem is not defined'),
  new TypeError("Cannot destructure property 'id' of 'undefined' as it is undefined."),
];

for (const fault of ENGINE_FAULTS) {
  test(`engine fault "${fault.message.slice(0, 40)}" reaches an agent as advice with a next action`, () => {
    const originalConsoleError = console.error;
    console.error = () => {};
    let message;
    try {
      message = readableErrorMessage(fault);
    } finally {
      console.error = originalConsoleError;
    }
    assert.doesNotMatch(message, /Cannot read|Cannot destructure|is not a function|is not iterable|is not defined|undefined/i);
    assert.match(message, /Internal error/);
    assert.match(message, NEXT_ACTION);
  });
}

test('the validation errors we write ourselves are not mistaken for engine faults', () => {
  const message = 'Only mesh nodes can have a skin.';
  assert.equal(readableErrorMessage(new TypeError(message)), message);
});

test('a tool error shortens the home folder and keeps the rest of the path', () => {
  assert.equal(
    withoutHomeFolder("ENOENT: no such file or directory, open '/Users/sam/.crucible/packs/rocks/pack.json'", '/Users/sam'),
    "ENOENT: no such file or directory, open '~/.crucible/packs/rocks/pack.json'",
  );
  // Built from parts so the made-up Windows home is not mistaken for a real one by path scanners.
  const windowsHome = ['C:', 'Users', 'sam'].join('\\');
  assert.equal(
    withoutHomeFolder(`The folder ${windowsHome}\\jobs (${windowsHome.replaceAll('\\', '/')}/jobs) is locked.`, windowsHome),
    'The folder ~\\jobs (~/jobs) is locked.',
  );
  assert.equal(withoutHomeFolder('Configure --assets with an absolute directory.', '/Users/sam'), 'Configure --assets with an absolute directory.');
  assert.equal(withoutHomeFolder('open /srv/data/file.glb', '/'), 'open /srv/data/file.glb', 'a home folder of "/" is left alone');
  const message = readableErrorMessage(new Error(`cannot read ${process.env.HOME ?? process.env.USERPROFILE}/secret-project/scene.json`));
  assert.equal(message, 'cannot read ~/secret-project/scene.json');
});

test('tool arguments are bounded in depth, value count and text before any scene code reads them', () => {
  assert.equal(argumentLimitProblem({ recipe: baseRecipe(), sessionId: 'a' }), null);
  let nested = {};
  const deepest = nested;
  for (let level = 0; level < ARGUMENT_LIMITS.depth + 1; level += 1) {
    nested = { child: nested };
  }
  assert.equal(deepest.child, undefined);
  assert.match(argumentLimitProblem({ lines: nested }), /nest deeper than 64 levels\. Flatten the nesting/);
  assert.match(argumentLimitProblem({ ids: Array.from({ length: 50 }, (_, index) => index) }, { depth: 8, values: 20, textCharacters: 100 }), /more than 20 values\. Send a smaller recipe/);
  assert.match(argumentLimitProblem({ materialGraph: { note: 'x'.repeat(200) } }, { depth: 8, values: 20, textCharacters: 100 }), /more than 100 characters of text\. Put large data in a file under --assets/);
  assert.match(argumentLimitProblem({ ['k'.repeat(200)]: 1 }, { depth: 8, values: 20, textCharacters: 100 }), /characters of text/, 'key names count as text');
  assert.equal(argumentLimitProblem(undefined), null);
});

test('an open JSON field has its own bound in the schema, tighter than the bound on the whole call', () => {
  assert.ok(OPEN_FIELD_LIMITS.depth < ARGUMENT_LIMITS.depth);
  assert.ok(OPEN_FIELD_LIMITS.values < ARGUMENT_LIMITS.values);
  assert.ok(OPEN_FIELD_LIMITS.textCharacters < ARGUMENT_LIMITS.textCharacters);
  assert.equal(openRecord.safeParse({ type: 'physical', sunElevation: 30, layers: [{ name: 'a' }] }).success, true);
  assert.equal(openValue.safeParse([1, 2, { any: 'shape' }]).success, true);
  assert.equal(openValue.safeParse(undefined).success, true);

  let nested = {};
  for (let level = 0; level < OPEN_FIELD_LIMITS.depth + 1; level += 1) {
    nested = { child: nested };
  }
  const tooDeep = openRecord.safeParse(nested);
  assert.equal(tooDeep.success, false);
  assert.match(tooDeep.error.issues[0].message, /This field nests deeper than 32 levels\. Flatten the nesting/);

  const tooMany = openValue.safeParse(Array.from({ length: OPEN_FIELD_LIMITS.values + 1 }, () => 0));
  assert.equal(tooMany.success, false);
  assert.match(tooMany.error.issues[0].message, /This field holds more than 250000 values/);

  const tooMuchText = openRecord.safeParse({ note: 'x'.repeat(OPEN_FIELD_LIMITS.textCharacters + 1) });
  assert.equal(tooMuchText.success, false);
  assert.match(tooMuchText.error.issues[0].message, /This field holds more than 4194304 characters of text/);
});

test('the bound on open fields does not change the JSON schema a client reads', async () => {
  const z = await import('zod/v4');
  assert.deepEqual(z.toJSONSchema(openRecord), z.toJSONSchema(z.record(z.string(), z.unknown())));
  assert.deepEqual(z.toJSONSchema(openValue), z.toJSONSchema(z.unknown()));
});
