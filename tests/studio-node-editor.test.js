import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { compileMaterialGraph } from '../src/material-graph.js';
import { hasStudioTab, registeredStudioTabs } from '../src/studio-registry.js';
import { createStudio, STUDIO_TABS } from '../src/studio.js';
import {
  AI_NODE_PRESETS,
  NODE_CATALOG,
  NODE_EDITOR_CSS,
  addNodeToGraph,
  applyAiGraphPreset,
  autoLayoutGraph,
  canConnectSockets,
  compileCompositorGraphToLookPatch,
  compileGeometryGraphToOperations,
  compileShaderGraphToMaterial,
  connectSockets,
  createNodeInstance,
  decompileEffectsToCompositorGraph,
  decompileMaterialToGraph,
  decompileNodeToGeometryGraph,
  disconnectInputSocket,
  explainNodeGraph,
  removeLink,
  removeNodeFromGraph,
  serializeNodeGraph,
  simplifyNodeGraph,
} from '../src/studio-node-editor.js';
import { SOCKET_DOT_SIZE } from '../src/studio-node-editor-catalog.js';
import { SNAP_RADIUS, socketAnchor } from '../src/studio-node-wires.js';
import { byDataset, byLabel, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeBaseRecipe(extra = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'clay', color: [0.6, 0.3, 0.2], roughness: 0.5, metallic: 0.1 }],
    nodes: [{ id: 'hero', label: 'Hero', geometry: 'cube', material: 'clay', translation: [0, 0.5, 0] }],
    environment: { setup: 'daylight', lightDirection: [-3, 6, 4] },
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    ...extra,
  };
}

function mountStudio(testContext, recipe = makeBaseRecipe()) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, {
    recipe,
    renderer: createFakeRenderer(),
  });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  return {
    dom,
    studio,
    controller: studio.controller,
    root,
    tab: id => byDataset(root, 'tab', id),
    panel: id => root.querySelector(`#crucible-studio-panel-${id}`),
  };
}

async function flushAsync() {
  for (let count = 0; count < 6; count += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
}

async function openNodesPanel(ui) {
  ui.tab('nodes').click();
  // Wait for lazy import('./studio-node-editor.js') to resolve and mount.
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (ui.panel('nodes').querySelector('.crucible-studio-nodes')) break;
    await new Promise(resolve => setImmediate(resolve));
  }
  const panel = ui.panel('nodes').querySelector('.crucible-studio-nodes');
  assert.ok(panel, 'Nodes editor panel should mount lazily');
  return panel;
}

test('nodes tab registers thinly in build and look workspaces and obeys house-lint CSS constraints', () => {
  assert.equal(hasStudioTab('nodes'), true);
  assert.equal(STUDIO_TABS.includes('nodes'), true);
  const tab = registeredStudioTabs().find(entry => entry.id === 'nodes');
  assert.equal(tab.label, 'Nodes');
  assert.equal(tab.icon, 'handle');
  assert.equal(tab.order, 42);
  assert.deepEqual(tab.workspaces.map(item => item.id), ['build', 'look']);

  assert.equal(/#[0-9a-fA-F]{3,8}/.test(NODE_EDITOR_CSS), false, 'CSS uses --studio-* variables with zero literal hex colors');
  assert.equal(NODE_EDITOR_CSS.includes('<hr'), false);
  assert.equal(/[\u2013\u2014\u00b7]/.test(NODE_EDITOR_CSS), false);

  assert.ok(Object.keys(NODE_CATALOG.shader).length >= 13);
  assert.ok(Object.keys(NODE_CATALOG.geometry).length >= 12);
  assert.ok(Object.keys(NODE_CATALOG.compositor).length >= 10);
});

test('graph operations validate socket compatibility, prevent cycles, disconnect, delete, and auto-layout', () => {
  let graph = {
    domain: 'shader',
    nodes: [
      createNodeInstance('shader', 'uv_coord', { x: 0, y: 0 }, {}, 'uv_coord-1'),
      createNodeInstance('shader', 'noise_texture', { x: 0, y: 0 }, {}, 'noise_texture-1'),
      createNodeInstance('shader', 'color_ramp', { x: 0, y: 0 }, {}, 'color_ramp-1'),
      createNodeInstance('shader', 'principled_bsdf', { x: 0, y: 0 }, {}, 'principled_bsdf-1'),
      createNodeInstance('shader', 'material_output', { x: 0, y: 0 }, {}, 'material_output-1'),
    ],
    links: [],
  };

  assert.equal(canConnectSockets(graph, 'uv_coord-1', 'uv', 'noise_texture-1', 'vector'), true);
  assert.equal(canConnectSockets(graph, 'uv_coord-1', 'uv', 'uv_coord-1', 'uv'), false);
  assert.equal(canConnectSockets(graph, 'noise_texture-1', 'fac', 'principled_bsdf-1', 'normal'), false);

  graph = connectSockets(graph, 'uv_coord-1', 'uv', 'noise_texture-1', 'vector');
  graph = connectSockets(graph, 'noise_texture-1', 'fac', 'color_ramp-1', 'fac');
  graph = connectSockets(graph, 'color_ramp-1', 'color', 'principled_bsdf-1', 'baseColor');
  graph = connectSockets(graph, 'principled_bsdf-1', 'bsdf', 'material_output-1', 'surface');
  assert.equal(graph.links.length, 4);

  // Cycle prevention on Math chain
  const addedMath = addNodeToGraph(graph, 'math');
  graph = addedMath.graph;
  const addedMathTwo = addNodeToGraph(graph, 'math');
  graph = addedMathTwo.graph;
  graph = connectSockets(graph, addedMath.node.id, 'value', addedMathTwo.node.id, 'a');
  assert.equal(canConnectSockets(graph, addedMathTwo.node.id, 'value', addedMath.node.id, 'b'), false);

  const laidOut = autoLayoutGraph(graph);
  const uvNode = laidOut.nodes.find(node => node.id === 'uv_coord-1');
  const outNode = laidOut.nodes.find(node => node.id === 'material_output-1');
  assert.ok(outNode.x > uvNode.x, 'auto-layout places outputs to the right of inputs');

  // Locked output cannot be deleted; regular node removes its links too.
  const afterLocked = removeNodeFromGraph(laidOut, 'material_output-1');
  assert.equal(afterLocked.nodes.some(node => node.id === 'material_output-1'), true);
  const afterDelete = removeNodeFromGraph(laidOut, 'color_ramp-1');
  assert.equal(afterDelete.nodes.some(node => node.id === 'color_ramp-1'), false);
  assert.equal(afterDelete.links.some(link => link.fromNode === 'color_ramp-1' || link.toNode === 'color_ramp-1'), false);

  const disconnected = disconnectInputSocket(laidOut, 'principled_bsdf-1', 'baseColor');
  assert.equal(disconnected.links.length, laidOut.links.length - 1);
  const removedOne = removeLink(laidOut, laidOut.links[0].id);
  assert.equal(removedOne.links.length, laidOut.links.length - 1);
  assert.equal(serializeNodeGraph(laidOut).domain, 'shader');
});

test('shader nodes compile to valid material-graph expressions and decompile back cleanly', () => {
  const assetHex = 'a'.repeat(64);
  const initialMaterial = {
    id: 'clay',
    color: [0.5, 0.4, 0.3],
    metallic: 0.8,
    roughness: 0.3,
    pattern: {
      type: 'graph',
      mapping: 'uv',
      resolution: 256,
      bump: 0.7,
      graph: {
        color: {
          ramp: {
            value: { noise: { scale: 6, octaves: 4, seed: 2, kind: 'fbm', at: { mapping: { vector: { uv: 'both' }, scale: [2, 2, 1], offset: [0, 0, 0], rotate: 0 } } } },
            stops: [[0.2, [0.1, 0.1, 0.1]], [0.8, [0.8, 0.7, 0.6]]],
          },
        },
        roughness: { voronoi: { scale: 8, seed: 1, output: 'distance', jitter: 0.8 } },
        emission: { mul: [[1, 0.5, 0.2], { fresnel: { ior: 1.5 } }] },
        opacity: { image: { asset: assetHex, output: 'alpha' } },
        height: { mix: [0.2, { noise: { scale: 4 } }, 0.5] },
      },
    },
  };

  const graph = decompileMaterialToGraph(initialMaterial);
  assert.ok(graph.nodes.some(node => node.type === 'uv_coord'));
  assert.ok(graph.nodes.some(node => node.type === 'mapping'));
  assert.ok(graph.nodes.some(node => node.type === 'noise_texture'));
  assert.ok(graph.nodes.some(node => node.type === 'voronoi_texture'));
  assert.ok(graph.nodes.some(node => node.type === 'color_ramp'));
  assert.ok(graph.nodes.some(node => node.type === 'fresnel'));
  assert.ok(graph.nodes.some(node => node.type === 'image_texture'));
  assert.ok(graph.nodes.some(node => node.type === 'mix'));
  assert.ok(graph.nodes.some(node => node.type === 'bump'));

  const preset = applyAiGraphPreset('weathered_metal', graph);
  const { materialPatch, compiledGraph } = compileShaderGraphToMaterial(preset.graph, initialMaterial);
  compileMaterialGraph(compiledGraph);
  assert.equal(materialPatch.pattern.type, 'graph');
  assert.ok(compiledGraph.color.ramp);
  assert.ok(compiledGraph.roughness.mul);
  assert.ok(compiledGraph.height.noise);

  // Verify compiled material builds in a real Crucible scene.
  const recipe = makeBaseRecipe();
  recipe.materials[0] = { ...recipe.materials[0], ...materialPatch };
  const scene = createAgentScene(recipe);
  assert.ok(scene.exportRecipe().materials[0].pattern.graph);
});

test('geometry nodes compile to modifier stacks and primitives and decompile back', () => {
  const recipe = makeBaseRecipe({
    geometries: [
      {
        id: 'cube',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        stack: [
          { op: 'subdivide', levels: 1, mode: 'catmull_clark' },
          { op: 'bevel', width: 0.04, segments: 2, profile: 0.5 },
          { op: 'array', count: 3, relativeOffset: [1.5, 0, 0] },
          { op: 'displace', field: { noise: { scale: 4, seed: 2 } }, strength: 0.15 },
        ],
      },
    ],
  });

  const graph = decompileNodeToGeometryGraph(recipe, 'hero');
  assert.ok(graph.nodes.some(node => node.type === 'subdivide'));
  assert.ok(graph.nodes.some(node => node.type === 'bevel'));
  assert.ok(graph.nodes.some(node => node.type === 'array'));
  assert.ok(graph.nodes.some(node => node.type === 'displace_noise'));
  assert.ok(graph.nodes.some(node => node.type === 'set_material'));

  const compiled = compileGeometryGraphToOperations(graph, recipe, 'hero');
  assert.equal(compiled.needsBooleans, false);
  const stackOp = compiled.operations.find(op => op.type === 'set-mesh-stack');
  assert.equal(stackOp.stack.length, 4);

  // Spiral staircase AI preset compiles cleanly and runs through createAgentScene.
  const staircase = applyAiGraphPreset('spiral_staircase', graph);
  const stairCompiled = compileGeometryGraphToOperations(staircase.graph, makeBaseRecipe(), 'hero');
  const scene = createAgentScene(makeBaseRecipe());
  scene.apply(stairCompiled.operations, { expectedRevision: scene.revision });
  const nextGeom = scene.exportRecipe().geometries[0];
  assert.equal(nextGeom.type, 'mesh');
  assert.equal(nextGeom.stack.map(item => item.op).join(','), 'bevel,array,screw');
});

test('compositor nodes sync bidirectionally with scene effects, cube LUT, and line art', () => {
  const recipe = makeBaseRecipe({
    environment: { setup: 'daylight', lightDirection: [-3, 6, 4], look: 'teal-orange', lines: { width: 2, creaseAngle: 45, depthJump: 0.1, toon: 2, colorMode: 'solid' } },
    effects: {
      colorBalance: { lift: [0.05, 0.05, 0.05], gamma: [1.1, 1.1, 1.1], gain: [1.2, 1.2, 1.2] },
      colorCorrection: { brightness: 0.1, contrast: 0.15, saturation: -0.1, tint: [1, 0.95, 0.9] },
      glare: { streaks: 0.4, count: 4, angle: 0, fogGlow: 0.2, threshold: 1, size: 0.2 },
      sunRays: { intensity: 0.4, spread: 0.7 },
      lensDistortion: { distortion: 0.04, dispersion: 0.1 },
      stylize: { sharpen: 0.5, kuwahara: 0, posterize: 0, pixelate: 0 },
    },
  });

  const graph = decompileEffectsToCompositorGraph(recipe);
  assert.ok(graph.nodes.some(node => node.type === 'render_layers'));
  assert.ok(graph.nodes.some(node => node.type === 'color_balance'));
  assert.ok(graph.nodes.some(node => node.type === 'color_correction'));
  assert.ok(graph.nodes.some(node => node.type === 'glare'));
  assert.ok(graph.nodes.some(node => node.type === 'sun_rays'));
  assert.ok(graph.nodes.some(node => node.type === 'lens_distortion'));
  assert.ok(graph.nodes.some(node => node.type === 'stylize'));
  assert.ok(graph.nodes.some(node => node.type === 'cube_lut'));
  assert.ok(graph.nodes.some(node => node.type === 'line_art'));
  assert.ok(graph.nodes.some(node => node.type === 'composite_output'));

  const patch = compileCompositorGraphToLookPatch(graph);
  assert.equal(patch.environment.look, 'teal-orange');
  assert.equal(patch.environment.lines.width, 2);
  assert.equal(patch.effects.glare.count, 4);

  // Removing glare clears it on compile.
  const glareNode = graph.nodes.find(node => node.type === 'glare');
  const withoutGlare = removeNodeFromGraph(graph, glareNode.id);
  const rewired = connectSockets(
    withoutGlare,
    withoutGlare.nodes.find(node => node.type === 'color_correction').id,
    'image',
    withoutGlare.nodes.find(node => node.type === 'sun_rays').id,
    'image',
  );
  const patchedWithoutGlare = compileCompositorGraphToLookPatch(rewired);
  assert.equal(patchedWithoutGlare.effects.glare, null);
});

test('interactive DOM canvas supports domain switching, adding/wiring/dragging/deleting nodes, and AI builder presets', async testContext => {
  const ui = mountStudio(testContext);
  const panel = await openNodesPanel(ui);

  // Switch domains: Shader -> Geometry -> Compositor -> Shader
  byDataset(panel, 'domainBtn', 'geometry').click();
  assert.equal(panel.dataset.domain, 'geometry');
  byDataset(panel, 'domainBtn', 'compositor').click();
  assert.equal(panel.dataset.domain, 'compositor');
  byDataset(panel, 'domainBtn', 'shader').click();
  assert.equal(panel.dataset.domain, 'shader');

  // Add Node via palette
  panel.querySelector('.crucible-studio-nodes-add-btn').click();
  const palette = panel.querySelector('.crucible-studio-nodes-palette');
  assert.equal(palette.hidden, false);
  const noiseItem = byDataset(palette, 'addNodeType', 'noise_texture');
  noiseItem.click();
  assert.equal(palette.hidden, true);
  const noiseCard = byDataset(panel, 'nodeType', 'noise_texture');
  assert.ok(noiseCard, 'Added Noise Texture card should render');

  // Wire Noise Texture Fac -> Principled BSDF Roughness via socket clicks
  const noiseOut = noiseCard.querySelectorAll('.crucible-studio-socket-btn').find(button => button.dataset.socketId === 'fac' && button.dataset.socketDir === 'out');
  const bsdfCard = byDataset(panel, 'nodeType', 'principled_bsdf');
  const bsdfRoughIn = bsdfCard.querySelectorAll('.crucible-studio-socket-btn').find(button => button.dataset.socketId === 'roughness' && button.dataset.socketDir === 'in');
  noiseOut.click();
  bsdfRoughIn.click();
  await flushAsync();
  assert.ok(ui.controller.exportRecipe().materials[0].pattern?.graph?.roughness?.noise, 'Wiring Noise -> Roughness updates material pattern');
  assert.ok(panel.querySelectorAll('.crucible-studio-nodes-wire').length >= 2, 'SVG Bezier wires update');

  // Drag a node card header updates position & wire path
  const wireBefore = panel.querySelector('.crucible-studio-nodes-wire').getAttribute('d');
  const activeBsdfCard = byDataset(panel, 'nodeType', 'principled_bsdf');
  const header = activeBsdfCard.querySelector('.crucible-studio-node-head');
  dispatch(header, 'pointerdown', { clientX: 100, clientY: 100 });
  dispatch(ui.dom.document, 'pointermove', { clientX: 160, clientY: 140 });
  dispatch(ui.dom.document, 'pointerup', { clientX: 160, clientY: 140 });
  assert.notEqual(panel.querySelector('.crucible-studio-nodes-wire').getAttribute('d'), wireBefore);

  // Auto-layout and zoom controls
  panel.querySelector('.crucible-studio-nodes-layout-btn').click();
  byLabel(panel, 'Zoom in').click();
  assert.equal(panel.querySelector('.crucible-studio-nodes-zoom-label').textContent, '115%');
  panel.querySelector('.crucible-studio-nodes-fit-btn').click();
  assert.equal(panel.querySelector('.crucible-studio-nodes-zoom-label').textContent, '100%');

  // Simplify removes redundant/orphan nodes
  panel.querySelector('.crucible-studio-nodes-add-btn').click();
  byDataset(palette, 'addNodeType', 'fresnel').click();
  const countBeforeSimplify = panel.querySelectorAll('.crucible-studio-node-card').length;
  byDataset(panel, 'aiPreset', 'simplify_graph').click();
  const countAfterSimplify = panel.querySelectorAll('.crucible-studio-node-card').length;
  assert.ok(countAfterSimplify < countBeforeSimplify, 'Simplify prunes disconnected orphan nodes');

  // Explain graph works cleanly even without host agentContext (announce fallback)
  byDataset(panel, 'aiPreset', 'explain_graph').click();
  assert.ok(panel.querySelector('.crucible-studio-nodes-ai-status').textContent.includes('Shader graph'));

  // Host agentContext.ask receives domain + serialized graph JSON on AI preset & prompt submit
  const askCalls = [];
  globalThis.crucibleShell = {
    agentContext: {
      ask: payload => askCalls.push(payload),
    },
  };
  try {
    assert.equal(AI_NODE_PRESETS.length, 5);
    byDataset(panel, 'aiPreset', 'weathered_metal').click();
    await flushAsync();
    assert.equal(askCalls.length, 1);
    assert.equal(askCalls[0].domain, 'shader');
    assert.ok(askCalls[0].graph.nodes.length >= 6);
    assert.ok(ui.controller.exportRecipe().materials[0].pattern?.graph?.color?.ramp);

    byDataset(panel, 'aiPreset', 'cinematic_compositor').click();
    await flushAsync();
    assert.equal(panel.dataset.domain, 'compositor');
    assert.ok(ui.controller.exportRecipe().effects?.glare);

    const promptInput = byLabel(panel, 'AI node prompt');
    promptInput.value = 'Create procedural spiral staircase';
    dispatch(panel.querySelector('.crucible-studio-nodes-ai-row'), 'submit');
    await flushAsync();
    assert.equal(panel.dataset.domain, 'geometry');
    assert.equal(askCalls.length, 3);
  } finally {
    delete globalThis.crucibleShell;
  }

  // Delete a non-locked node via card delete button
  const deleteButton = panel.querySelector('.crucible-studio-node-delete');
  assert.ok(deleteButton);
  deleteButton.click();
});

function socketButtonOf(card, socketId, direction) {
  return card.querySelectorAll('.crucible-studio-socket-btn').find(button => button.dataset.socketId === socketId && button.dataset.socketDir === direction);
}

function screenPointOf(panel, card, socketId, direction) {
  const [, panX, panY, zoom] = panel.querySelector('.crucible-studio-nodes-world').style.transform.match(/translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([-\d.]+)\)/).map(Number);
  const definition = NODE_CATALOG.shader[card.dataset.nodeType];
  const node = { x: Number.parseFloat(card.style.left), y: Number.parseFloat(card.style.top) };
  const anchor = socketAnchor(definition, node, socketId, direction);
  return { anchor, x: panX + anchor.x * zoom, y: panY + anchor.y * zoom, zoom };
}

test('wire ends sit in a layer above the cards, one dot per end, on the socket centres', async testContext => {
  const ui = mountStudio(testContext);
  const panel = await openNodesPanel(ui);
  const world = panel.querySelector('.crucible-studio-nodes-world');
  const children = [...world.children].map(child => child.className);
  assert.ok(children.indexOf('crucible-studio-nodes-ends') > children.indexOf('crucible-studio-nodes-layer'), 'the ends layer is drawn after the cards');
  const wires = panel.querySelectorAll('.crucible-studio-nodes-wire');
  const dots = panel.querySelectorAll('.crucible-studio-nodes-wire-end');
  assert.ok(wires.length > 0);
  assert.equal(dots.length, wires.length * 2);
  assert.ok(dots.every(dot => dot.className.includes('crucible-studio-socket-dot') && dot.dataset.socketType), 'a dot carries the socket shape cue');
  const endsLayer = panel.querySelector('.crucible-studio-nodes-ends');
  const strokedInEnds = endsLayer.querySelectorAll('path').filter(path => !path.className.includes('crucible-studio-nodes-wire-preview'));
  assert.equal(strokedInEnds.length, 0, 'the ends layer holds dots only, so no translucent stroke doubles over a wire');
  assert.equal(NODE_EDITOR_CSS.includes('wire-stub'), false);
  assert.ok(endsLayer.querySelector('.crucible-studio-nodes-wire-preview'), 'the dragged wire is drawn in the top layer');
  const firstWire = wires[0].getAttribute('d').match(/^M ([-\d.]+) ([-\d.]+)/);
  assert.equal(dots[0].style.left, `${Number(firstWire[1]) - SOCKET_DOT_SIZE / 2}px`);
  assert.equal(dots[0].style.top, `${Number(firstWire[2]) - SOCKET_DOT_SIZE / 2}px`);
});

test('a dragged wire takes its source colour and the target ring shows only inside the snap radius', async testContext => {
  const ui = mountStudio(testContext);
  const panel = await openNodesPanel(ui);
  panel.querySelector('.crucible-studio-nodes-add-btn').click();
  byDataset(panel.querySelector('.crucible-studio-nodes-palette'), 'addNodeType', 'noise_texture').click();
  const noiseCard = byDataset(panel, 'nodeType', 'noise_texture');
  const bsdfCard = byDataset(panel, 'nodeType', 'principled_bsdf');
  const source = socketButtonOf(noiseCard, 'fac', 'out');
  const target = socketButtonOf(bsdfCard, 'roughness', 'in');
  source.click();
  assert.equal(source.dataset.active, 'true');
  const viewport = panel.querySelector('.crucible-studio-nodes-viewport');
  const preview = panel.querySelector('.crucible-studio-nodes-wire-preview');
  const targetPoint = screenPointOf(panel, bsdfCard, 'roughness', 'in');

  dispatch(viewport, 'pointermove', { clientX: targetPoint.x + 4, clientY: targetPoint.y + 3 });
  ui.dom.runAnimationFrames(16);
  assert.equal(preview.getAttribute('data-socket-type'), 'float', 'the dragged wire has its source socket type');
  assert.equal(preview.dataset.snapped, 'true');
  assert.equal(target.dataset.snap, 'true', 'the ring shows on the target socket');
  assert.ok(preview.getAttribute('d').endsWith(`${targetPoint.anchor.x} ${targetPoint.anchor.y}`), 'the wire ends on the target socket centre while snapped');

  const freePoint = { x: targetPoint.x + (SNAP_RADIUS + 20) * targetPoint.zoom, y: targetPoint.y };
  dispatch(viewport, 'pointermove', { clientX: freePoint.x, clientY: freePoint.y });
  ui.dom.runAnimationFrames(32);
  assert.equal(preview.dataset.snapped, 'false');
  assert.equal(target.dataset.snap, 'false', 'no ring outside the snap radius');
  assert.notEqual(source.dataset.snap, 'true', 'the source socket never shows the target ring');
});

test('a cancelled connection clears the dragged wire, and moving a card moves its snap anchors', async testContext => {
  const ui = mountStudio(testContext);
  const panel = await openNodesPanel(ui);
  panel.querySelector('.crucible-studio-nodes-add-btn').click();
  byDataset(panel.querySelector('.crucible-studio-nodes-palette'), 'addNodeType', 'noise_texture').click();
  const bsdfCard = byDataset(panel, 'nodeType', 'principled_bsdf');
  const viewport = panel.querySelector('.crucible-studio-nodes-viewport');
  const preview = panel.querySelector('.crucible-studio-nodes-wire-preview');
  socketButtonOf(byDataset(panel, 'nodeType', 'noise_texture'), 'fac', 'out').click();
  const oldPoint = screenPointOf(panel, bsdfCard, 'roughness', 'in');

  dispatch(bsdfCard.querySelector('.crucible-studio-node-head'), 'pointerdown', { clientX: 100, clientY: 100 });
  dispatch(ui.dom.document, 'pointermove', { clientX: 100, clientY: 400 });
  ui.dom.runAnimationFrames(16);
  dispatch(ui.dom.document, 'pointerup', { clientX: 100, clientY: 400 });
  dispatch(viewport, 'pointermove', { clientX: oldPoint.x, clientY: oldPoint.y });
  ui.dom.runAnimationFrames(32);
  assert.equal(preview.dataset.snapped, 'false', 'the old socket position no longer snaps');
  const newPoint = screenPointOf(panel, bsdfCard, 'roughness', 'in');
  dispatch(viewport, 'pointermove', { clientX: newPoint.x, clientY: newPoint.y });
  ui.dom.runAnimationFrames(48);
  assert.equal(preview.dataset.snapped, 'true', 'the moved socket snaps');

  dispatch(viewport, 'keydown', { key: 'Escape' });
  assert.equal(preview.getAttribute('d'), null, 'no wire stays drawn after the connection is cancelled');
});

test('Delete removes a selected wire only from the viewport and never reaches Studio shortcuts', async testContext => {
  const ui = mountStudio(testContext);
  const panel = await openNodesPanel(ui);
  const viewport = panel.querySelector('.crucible-studio-nodes-viewport');
  const wireCount = () => panel.querySelectorAll('.crucible-studio-nodes-wire').length;
  const before = wireCount();
  assert.ok(before > 0);
  const reached = [];
  const listener = event => reached.push(event.key);
  ui.dom.document.addEventListener('keydown', listener);
  testContext.after(() => ui.dom.document.removeEventListener('keydown', listener));

  panel.querySelector('.crucible-studio-nodes-wire-hit').click();
  const field = panel.querySelectorAll('input').at(0) ?? panel.querySelectorAll('select').at(0);
  assert.ok(field, 'the fixture has a parameter field');
  dispatch(field, 'keydown', { key: 'Backspace' });
  assert.equal(wireCount(), before, 'Backspace in a parameter field leaves the wire alone');

  dispatch(viewport, 'keydown', { key: 'Delete' });
  assert.equal(wireCount(), before - 1, 'Delete on the viewport removes the selected wire');
  assert.equal(reached.filter(key => key === 'Delete').length, 0, 'the handled key stops before Studio shortcuts');
});

test('the editor fills its drawer: the drawer body, the tab panel and the editor are one flex chain with no fixed height', () => {
  assert.match(NODE_EDITOR_CSS, /\.crucible-studio-drawer-body:not\(\[hidden\]\):has\([^{]*nodes-body\)\s*\{[^}]*display: flex;[^}]*flex-direction: column/);
  assert.match(NODE_EDITOR_CSS, /\[role="tabpanel"\]:not\(\[hidden\]\):has\(> \.crucible-studio-nodes-body\)\s*\{[^}]*flex: 1 1 auto/);
  assert.match(NODE_EDITOR_CSS, /\.crucible-studio \.crucible-studio-nodes-body \{[^}]*flex: 1 1 auto/);
  const viewportRule = NODE_EDITOR_CSS.match(/\.crucible-studio-nodes-viewport \{[^}]*\}/)[0];
  assert.match(viewportRule, /flex: 1 1 auto/);
  assert.equal(/(?<![-\w])(block-size|height): \d+px/.test(viewportRule), false, 'the graph canvas has no fixed height');
});

test('the wheel pans the graph in both axes, Ctrl or Cmd with the wheel zooms, and Home frames the graph', async testContext => {
  const ui = mountStudio(testContext);
  const panel = await openNodesPanel(ui);
  const viewport = panel.querySelector('.crucible-studio-nodes-viewport');
  const world = panel.querySelector('.crucible-studio-nodes-world');
  const transform = () => world.style.transform;
  const start = transform();
  dispatch(viewport, 'wheel', { deltaX: 20, deltaY: 40 });
  assert.notEqual(transform(), start);
  assert.match(transform(), /translate\(-4px, -24px\) scale\(1\)/, 'a swipe moves the graph by the scroll distance in both axes');
  dispatch(viewport, 'wheel', { deltaX: 0, deltaY: 10, shiftKey: true });
  assert.match(transform(), /translate\(-14px, -24px\) scale\(1\)/, 'Shift with the wheel pans sideways');
  dispatch(viewport, 'wheel', { deltaY: -10, ctrlKey: true });
  assert.match(transform(), /scale\(1\.15\)/, 'Ctrl with the wheel zooms');
  dispatch(panel, 'pointerenter');
  dispatch(viewport, 'keydown', { key: 'Home' });
  assert.match(transform(), /translate\(24px, 24px\) scale\(1\)/, 'Home frames all nodes (the fake viewport has no size, so it falls back to the margin)');
});

test('Delete and Backspace over or inside the node editor never delete the selected scene object', async testContext => {
  const ui = mountStudio(testContext);
  const panel = await openNodesPanel(ui);
  const viewport = panel.querySelector('.crucible-studio-nodes-viewport');
  const sceneNodes = () => ui.controller.exportRecipe().nodes.length;
  ui.controller.selectNode('hero');
  assert.equal(ui.controller.selectedNodeId, 'hero');
  const before = sceneNodes();
  const reached = [];
  const listener = event => reached.push(event.key);
  ui.dom.document.addEventListener('keydown', listener);
  testContext.after(() => ui.dom.document.removeEventListener('keydown', listener));

  dispatch(viewport, 'pointerdown');
  for (const key of ['Backspace', 'Delete']) dispatch(viewport, 'keydown', { key });
  const card = panel.querySelector('.crucible-studio-node-card');
  dispatch(card, 'pointerdown');
  for (const key of ['Backspace', 'Delete']) dispatch(card, 'keydown', { key });
  assert.deepEqual(reached.filter(key => key === 'Backspace' || key === 'Delete'), [], 'the keys stop before Studio while focus or the pointer is in the editor');
  assert.equal(sceneNodes(), before);

  dispatch(panel, 'pointerenter');
  ui.dom.document.activeElement = ui.dom.document.body;
  dispatch(ui.dom.document.body, 'keydown', { key: 'Backspace' });
  assert.equal(reached.includes('Backspace'), false, 'with only the pointer over the editor the key is still held back');
  dispatch(panel, 'pointerleave');
  assert.equal(sceneNodes(), before);

  const field = panel.querySelector('input');
  const typed = dispatch(field, 'keydown', { key: 'Backspace' });
  assert.equal(typed.defaultPrevented, false, 'Backspace in a focused field still edits the field');
});

test('Delete removes a clicked card unless it is the locked output, and a node click selects it', async testContext => {
  const ui = mountStudio(testContext);
  const panel = await openNodesPanel(ui);
  const cards = () => panel.querySelectorAll('.crucible-studio-node-card');
  const before = cards().length;
  const removable = cards().find(card => card.querySelector('.crucible-studio-node-delete'));
  const locked = cards().find(card => !card.querySelector('.crucible-studio-node-delete'));
  dispatch(panel, 'pointerenter');
  dispatch(locked, 'pointerdown');
  dispatch(locked, 'keydown', { key: 'Delete' });
  assert.equal(cards().length, before, 'a locked card stays');
  dispatch(removable, 'pointerdown');
  assert.equal(removable.dataset.selected, 'true');
  dispatch(removable, 'keydown', { key: 'Delete' });
  assert.equal(cards().length, before - 1);
});

test('the dragged wire is assigned its source colour:Color sources use the accent, Fac sources the neutral wire colour', async testContext => {
  const colourRule = type => new RegExp(`\\.crucible-studio-nodes-wire-preview\\[data-socket-type="${type}"\\][^{]*\\{[^}]*--wire-colour: var\\(--studio-accent\\)`);
  assert.match(NODE_EDITOR_CSS, colourRule('color'));
  assert.match(NODE_EDITOR_CSS, /\.crucible-studio-nodes-wire-preview \{[^}]*stroke: var\(--wire-colour, var\(--studio-muted\)\)/);
  for (const [socketId, type] of [['color', 'color'], ['fac', 'float']]) {
    const ui = mountStudio(testContext);
    const panel = await openNodesPanel(ui);
    panel.querySelector('.crucible-studio-nodes-add-btn').click();
    byDataset(panel.querySelector('.crucible-studio-nodes-palette'), 'addNodeType', 'noise_texture').click();
    socketButtonOf(byDataset(panel, 'nodeType', 'noise_texture'), socketId, 'out').click();
    dispatch(panel.querySelector('.crucible-studio-nodes-viewport'), 'pointermove', { clientX: 300, clientY: 300 });
    ui.dom.runAnimationFrames(16);
    assert.equal(panel.querySelector('.crucible-studio-nodes-wire-preview').getAttribute('data-socket-type'), type);
  }
});

test('explainNodeGraph and simplifyNodeGraph handle empty and passthrough graphs cleanly', () => {
  assert.equal(explainNodeGraph({ domain: 'shader', nodes: [], links: [] }), 'Shader graph is empty.');
  const mapping = createNodeInstance('shader', 'mapping', { x: 0, y: 0 }, {}, 'mapping-1');
  const uv = createNodeInstance('shader', 'uv_coord', { x: 0, y: 0 }, {}, 'uv_coord-1');
  const noise = createNodeInstance('shader', 'noise_texture', { x: 0, y: 0 }, {}, 'noise_texture-1');
  let graph = { domain: 'shader', nodes: [uv, mapping, noise], links: [] };
  graph = connectSockets(graph, 'uv_coord-1', 'uv', 'mapping-1', 'vector');
  graph = connectSockets(graph, 'mapping-1', 'vector', 'noise_texture-1', 'vector');
  const simplified = simplifyNodeGraph(graph);
  assert.equal(simplified.removedCount, 1);
  assert.equal(simplified.graph.nodes.some(node => node.id === 'mapping-1'), false);
  assert.equal(simplified.graph.links[0].fromNode, 'uv_coord-1');
  assert.equal(simplified.graph.links[0].toNode, 'noise_texture-1');
});
