import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4, vec3 } from 'gl-matrix';
import { createAgentScene } from '../src/agent-scene.js';
import { normalizeGroomFields } from '../src/hair-groom.js';
import { createStudio } from '../src/studio.js';
import { createGroomBrush } from '../src/studio-groom-brush.js';
import { createGroomControls } from '../src/studio-groom-controls.js';
import {
  addGroomDabPoint,
  createGroomDrag,
  GROOM_BRUSH_KINDS,
  GROOM_KIND_HINTS,
  groomStrokesOf,
} from '../src/studio-groom-strokes.js';
import { createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function hairSceneRecipe({ count = 60, skinned = false, groom = undefined } = {}) {
  const armatures = skinned
    ? [{ id: 'rig', bones: [{ name: 'neck', head: [0, 0.5, 0], tail: [0, 1.5, 0] }] }]
    : undefined;
  const headSkin = skinned ? { armature: 'rig' } : undefined;
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'head', type: 'sphere', segments: 12, rings: 8 },
      { id: 'strands', type: 'box' },
    ],
    materials: [{ id: 'fur', color: [0.3, 0.2, 0.1] }],
    ...(armatures && { armatures }),
    nodes: [
      { id: 'head', geometry: 'head', material: 'fur', translation: [0, 1, 0], scale: [0.5, 0.5, 0.5], ...(headSkin && { skin: headSkin }) },
      { id: 'fur', geometry: 'strands', material: 'fur' },
    ],
    particles: {
      systems: [
        {
          type: 'hair',
          node: 'fur',
          surface: 'head',
          seed: 5,
          count,
          length: 0.2,
          segments: 4,
          droop: 1,
          ...(skinned && { skinned: true }),
          ...(groom && { groom }),
        },
      ],
    },
    camera: { eye: [0, 1.4, 3], target: [0, 1, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  };
}

function mountHairStudio(testContext, options = {}) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: hairSceneRecipe(options), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const { controller } = studio;
  controller.selectNode('fur');
  const messages = [];
  const brush = createGroomBrush({ controller, announce: message => messages.push(message) });
  brush.state.armed = true;
  return { dom, studio, controller, brush, messages };
}

function findOverHair(brush) {
  for (let pixelY = 260; pixelY < 340; pixelY += 10) {
    for (let pixelX = 400; pixelX < 450; pixelX += 10) {
      if (brush.begin(pixelX, pixelY)) return [pixelX, pixelY];
    }
  }
  return null;
}

function dragHairAcross(brush, stepX = 8) {
  const [pixelX, pixelY] = findOverHair(brush);
  for (let step = 1; step <= 6; step += 1) brush.move(pixelX + step * stepX, pixelY);
  return brush.end();
}

function strandCountOf(part) {
  return part.geometry.positions.length / (5 * 3 * 3);
}

test('GROOM_BRUSH_KINDS includes snakeHook and density with hints and reactive density controls', testContext => {
  assert.ok(GROOM_BRUSH_KINDS.includes('snakeHook'));
  assert.ok(GROOM_BRUSH_KINDS.includes('density'));
  for (const kind of GROOM_BRUSH_KINDS) {
    assert.ok(typeof GROOM_KIND_HINTS[kind] === 'string' && GROOM_KIND_HINTS[kind].length > 0, `hint for ${kind}`);
  }

  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const builders = {
    createElement(doc, tagName, props = {}, ...children) {
      const element = doc.createElement(tagName);
      for (const [key, value] of Object.entries(props)) {
        if (key === 'attributes') {
          Object.entries(value).forEach(([attr, attrValue]) => element.setAttribute(attr, String(attrValue)));
        } else {
          element[key] = value;
        }
      }
      element.append(...children);
      return element;
    },
  };
  const brush = createGroomBrush();
  brush.state.armed = true;

  let redraws = 0;
  const renderRows = () => createGroomControls({
    documentReference: dom.document,
    builders,
    brush,
    onChange: () => { redraws += 1; },
  });

  const combRows = renderRows();
  assert.equal(combRows.length, 4, 'non-density kinds render toggle + Brush, Radius, Strength');

  const kindSelect = combRows[1].querySelector('select');
  kindSelect.value = 'density';
  dispatch(kindSelect, 'change');
  assert.equal(redraws, 1);
  assert.equal(brush.state.kind, 'density');

  const densityRows = renderRows();
  assert.equal(densityRows.length, 6, 'density kind adds Density mode select and Spacing slider');
  const modeSelect = densityRows[4].querySelector('select');
  assert.deepEqual([...modeSelect.children].map(option => option.value), ['both', 'add', 'remove']);
  modeSelect.value = 'remove';
  dispatch(modeSelect, 'change');
  assert.equal(brush.state.densityMode, 'remove');

  const spacingSlider = densityRows[5].querySelector('input');
  spacingSlider.value = '0.04';
  dispatch(spacingSlider, 'input');
  assert.equal(brush.state.densitySpacing, 0.04);

  kindSelect.value = 'snakeHook';
  dispatch(kindSelect, 'change');
  assert.equal(redraws, 2);
  assert.equal(renderRows().length, 4);
});

test('snakeHook brush stores scaled local drag without direction, undoes atomically, and replays byte-identically', testContext => {
  const { controller, brush } = mountHairStudio(testContext);
  const beforePositions = Float32Array.from(controller.scene.parts.find(part => part.name === 'fur').geometry.positions);

  brush.state.kind = 'snakeHook';
  brush.state.radius = 0.08;
  brush.state.strength = 1;
  const outcome = dragHairAcross(brush, 8);
  assert.equal(outcome.ok, true);

  const groom = controller.exportRecipe().particles.systems[0].groom;
  assert.ok(groom.length >= 1);
  for (const stroke of groom) {
    assert.equal(stroke.type, 'snakeHook');
    assert.equal('direction' in stroke, false);
    assert.equal(stroke.drag.length, 3);
    assert.ok(Math.hypot(...stroke.drag) > 0);
  }

  const afterPositions = Float32Array.from(controller.scene.parts.find(part => part.name === 'fur').geometry.positions);
  assert.notDeepEqual(Array.from(afterPositions), Array.from(beforePositions));

  const replayed = createAgentScene(controller.exportRecipe()).parts.find(part => part.name === 'fur').geometry.positions;
  assert.deepEqual(Array.from(replayed), Array.from(afterPositions));

  controller.undo();
  assert.deepEqual(controller.exportRecipe().particles.systems[0].groom ?? [], []);
  assert.deepEqual(
    Array.from(controller.scene.parts.find(part => part.name === 'fur').geometry.positions),
    Array.from(beforePositions),
  );

  controller.redo();
  assert.deepEqual(
    Array.from(controller.scene.parts.find(part => part.name === 'fur').geometry.positions),
    Array.from(afterPositions),
  );

  // Scaled, lifted surface matrix converts drag accurately into surface space
  const matrix = mat4.fromRotationTranslationScale(mat4.create(), [0, 0, 0, 1], [0, 1, 0], [0.5, 0.5, 0.5]);
  const drag = createGroomDrag();
  addGroomDabPoint(drag, [0, 1.5, 0], 0.1);
  addGroomDabPoint(drag, [0.1, 1.5, 0], 0.1);
  const [stroke] = groomStrokesOf(drag.dabs, { kind: 'snakeHook', radius: 0.1, strength: 1, falloff: 'smooth' }, matrix);
  assert.ok(vec3.distance(stroke.drag, [0.2, 0, 0]) < 1e-3);
});

test('density brush adds and thins strands in Studio, replays identically, and works on skinned hair', testContext => {
  // Add mode increases strand count
  const addMount = mountHairStudio(testContext, { count: 60 });
  const initialCount = strandCountOf(addMount.controller.scene.parts.find(part => part.name === 'fur'));
  assert.equal(initialCount, 60);

  addMount.brush.state.kind = 'density';
  addMount.brush.state.densityMode = 'add';
  addMount.brush.state.densitySpacing = 0.04;
  addMount.brush.state.radius = 0.28;
  addMount.brush.state.strength = 1;
  const addResult = dragHairAcross(addMount.brush, 8);
  assert.equal(addResult.ok, true);
  const grownCount = strandCountOf(addMount.controller.scene.parts.find(part => part.name === 'fur'));
  assert.ok(grownCount > initialCount, `density add raised strand count from ${initialCount} to ${grownCount}`);

  const replayedAdded = createAgentScene(addMount.controller.exportRecipe()).parts.find(part => part.name === 'fur').geometry.positions;
  assert.deepEqual(
    Array.from(replayedAdded),
    Array.from(addMount.controller.scene.parts.find(part => part.name === 'fur').geometry.positions),
  );

  addMount.controller.undo();
  assert.equal(strandCountOf(addMount.controller.scene.parts.find(part => part.name === 'fur')), initialCount);
  addMount.controller.redo();
  assert.equal(strandCountOf(addMount.controller.scene.parts.find(part => part.name === 'fur')), grownCount);

  // Remove mode thins crowded strands cleanly without breaking buildHairMesh
  const removeMount = mountHairStudio(testContext, { count: 320 });
  removeMount.brush.state.kind = 'density';
  removeMount.brush.state.densityMode = 'remove';
  removeMount.brush.state.densitySpacing = 0.25;
  removeMount.brush.state.radius = 0.35;
  removeMount.brush.state.strength = 1;
  const removeResult = dragHairAcross(removeMount.brush, 8);
  assert.equal(removeResult.ok, true);
  const thinnedCount = strandCountOf(removeMount.controller.scene.parts.find(part => part.name === 'fur'));
  assert.ok(thinnedCount < 320 && thinnedCount > 0, `density remove thinned strands from 320 to ${thinnedCount}`);

  // Density also works on skinned hair systems (recomputing face & barycentric skin anchors)
  const skinnedScene = createAgentScene(hairSceneRecipe({
    count: 60,
    skinned: true,
    groom: [{ type: 'density', center: [0, 0, 1], radius: 0.6, spacing: 0.1, mode: 'add', seed: 3, maxAdded: 8 }],
  }));
  const skinnedPart = skinnedScene.parts.find(part => part.name === 'fur');
  assert.ok(strandCountOf(skinnedPart) > 60, 'skinned hair keeps added density strands');
});

test('normalizeGroomFields validates snakeHook and density bounds cleanly', () => {
  assert.throws(
    () => normalizeGroomFields({ groom: [{ type: 'snakeHook', center: [0, 0, 0], radius: 0.2, drag: [0, 0, 0] }] }, 'system'),
    /drag.*not \[0, 0, 0\]/,
  );
  assert.throws(
    () => normalizeGroomFields({ groom: [{ type: 'density', center: [0, 0, 0], radius: 0.2, spacing: 0.05, mode: 'invalid' }] }, 'system'),
    /mode.*one of both, add, remove/,
  );
  assert.throws(
    () => normalizeGroomFields({
      groom: [
        { type: 'density', center: [0, 0, 0], radius: 0.2, spacing: 0.05, maxAdded: 3000 },
        { type: 'density', center: [0, 0, 0], radius: 0.2, spacing: 0.05, maxAdded: 3000 },
      ],
    }, 'system'),
    /4096 strands or fewer/,
  );
});
