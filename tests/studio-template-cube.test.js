import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { chooserTemplateKeys } from '../src/studio-new-scene.js';
import { TEMPLATE_THUMBNAIL_URLS } from '../src/studio-template-thumbnails.js';
import { buildTemplateRecipe, STUDIO_TEMPLATES } from '../src/studio-templates.js';

test('the Single cube template has a plain label and a one-line description, and the default stays Blockout', () => {
  assert.equal(STUDIO_TEMPLATES.cube.label, 'Single cube');
  assert.match(STUDIO_TEMPLATES.cube.description, /^[^.\n]+$/);
  assert.equal(Object.keys(STUDIO_TEMPLATES)[0], 'blockout');
  assert.deepEqual(buildTemplateRecipe(), buildTemplateRecipe('blockout'));
});

test('the recipe is the Blank scene plus one cube, so the floor and the key light are the Blank ones', () => {
  const recipe = buildTemplateRecipe('cube');
  const blank = buildTemplateRecipe('empty');
  assert.equal(recipe.format, 'crucible.scene');
  assert.deepEqual(recipe.nodes.map(node => node.id), ['stage-floor', 'cube']);
  assert.deepEqual(recipe.environment, blank.environment);
  assert.deepEqual(recipe.effects, blank.effects);
  assert.deepEqual(recipe.nodes[0], blank.nodes[0]);
  assert.equal(recipe.nodes.filter(node => node.geometry === 'block').length, 1);
  assert.equal(recipe.geometries.find(geometry => geometry.id === 'block').type, 'box');
});

test('the cube rests on the ground plane and the camera looks at it', () => {
  const recipe = buildTemplateRecipe('cube');
  const floor = recipe.nodes.find(node => node.id === 'stage-floor');
  const cube = recipe.nodes.find(node => node.id === 'cube');
  const groundHeight = floor.translation[1] + floor.scale[1] / 2;
  const cubeHalfHeight = (cube.scale?.[1] ?? 1) / 2;
  assert.equal(groundHeight, 0);
  assert.equal(cube.translation[1] - cubeHalfHeight, groundHeight);
  assert.deepEqual(recipe.camera.target, cube.translation);
});

test('the recipe is the same bytes every time and the agent recipe accepts it', () => {
  assert.equal(JSON.stringify(buildTemplateRecipe('cube')), JSON.stringify(buildTemplateRecipe('cube')));
  assert.notEqual(buildTemplateRecipe('cube'), buildTemplateRecipe('cube'), 'each call returns a fresh object, so an edit never reaches the next scene');
  assert.equal(createAgentScene(buildTemplateRecipe('cube')).parts.length, 2);
});

test('the New scene picker lists it after Blank and the ready scenes, with a thumbnail that exists', () => {
  assert.deepEqual(chooserTemplateKeys(), ['empty', 'blockout', 'showcase', 'pedestal', 'courtyard', 'cube']);
  assert.equal(existsSync(new URL(TEMPLATE_THUMBNAIL_URLS.cube)), true);
});

test('a name that is not a template lists the Single cube id among the ones to pass', () => {
  assert.throws(() => buildTemplateRecipe('castle'), /Use one of .*, cube\./);
});
