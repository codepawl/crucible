import { createAgentScene } from './agent-scene.js';

// Part locks held for the one way an agent's work reaches Studio (#3887): the host writes the agent session's recipe to the
// watched file and Studio loads it as an agent edit. The MCP server marks the agent's own calls, but that session cannot
// see a lock a person set in Studio since, so Studio checks the recipe it is about to load against the recipe on screen
// with the same rule (`assertAgentLocks`). A person's edits (gizmo, inspector, menus, undo, the lock toggle) never come here.

const LOCK_MARKERS = ['"locked"', '"lockedAxes"'];

const mentionsLock = recipe => {
  const text = JSON.stringify(recipe);
  return LOCK_MARKERS.some(marker => text.includes(marker));
};

/**
 * Returns the recipe to load for an agent edit. Throws, with the scene untouched, when loading `incomingRecipe` would change
 * a locked part, a lock, or a locked axis of `currentRecipe`. The message names the part and says the person can unlock it in
 * the scene list. When locks are in play the returned recipe is the one `assertAgentLocks` snapped, so a locked part keeps the
 * bytes on screen and sub-tolerance drift cannot add up across loads.
 */
export async function holdAgentEditToLocks(currentRecipe, incomingRecipe) {
  if (!mentionsLock(currentRecipe) && !mentionsLock(incomingRecipe)) return incomingRecipe;
  const { assertAgentLocks } = await import('./agent-locks.js');
  // The file may leave out defaults the scene spells out, so both sides are compared in the scene's own form.
  const incoming = createAgentScene(incomingRecipe, {}, { recipeOnly: true }).exportRecipe();
  try {
    assertAgentLocks({ recipe: currentRecipe }, { recipe: incoming }, 'agent');
  } catch (error) {
    throw new Error(`The agent's edit was not applied and the scene is unchanged. ${error.message} To let the agent change it, unlock the part in the scene list.`, { cause: error });
  }
  return incoming;
}
