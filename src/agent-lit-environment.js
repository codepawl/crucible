import { agentEnvironmentMap } from './agent-look.js';
import { FLOOR_COLOR } from './agent-ground.js';
import { groundBounceEnvironment } from './ground-bounce.js';
import { agentSceneModule, agentSceneModuleLoaded } from './agent-scene-modules.js';

/**
 * The light an agent scene is drawn with: the setup's sky map plus the light its floor bounces (src/ground-bounce.js). A floor
 * part of the recipe gives its own colour, and the automatic floor gives FLOOR_COLOR. A closed room a sun lights also gets the
 * lights of its sunlit patches (src/sun-bounce.js), once a recipe that names a sun has loaded the module. The MCP preview and
 * the bench look harness both call this, so the look the bench grades is the one scene_look shows (#4280).
 */
export function agentLitEnvironment(parts, environment, hasAutomaticGround) {
  const lit = groundBounceEnvironment(parts, { ...environment, map: agentEnvironmentMap(environment) }, { automaticAlbedo: hasAutomaticGround ? FLOOR_COLOR : null });
  return agentSceneModuleLoaded('floorSky') ? agentSceneModule('floorSky').withSunBounce(parts, lit) : lit;
}
