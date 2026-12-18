import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';

function recipeWithGame() {
  return {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [{ id: 'm', color: [0.8, 0.2, 0.2] }],
    nodes: [{ id: 'cube', geo: { type: 'box', width: 1, height: 1, depth: 1 }, material: 'm' }],
    game: { player: { controller: 'walker' } },
  };
}

test('a v2 recipe with the removed game field fails and says the field was removed', async () => {
  const recipe = recipeWithGame();
  await loadAgentSceneModules(recipe);
  assert.throws(() => createAgentScene(recipe), /recipe\.game was removed.*delete the game field/s);
});

test('the same v2 recipe without game builds', async () => {
  const recipe = recipeWithGame();
  delete recipe.game;
  await loadAgentSceneModules(recipe);
  assert.equal(createAgentScene(recipe).parts.length, 1);
});
