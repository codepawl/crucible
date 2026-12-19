// The recipes of the site's /recipes.html: one scene recipe per rendering technique, kept as JSON in public/recipes/ so a reader can
// fetch it from the site and the picture on the page is drawn from the same bytes the page shows. A recipe file is the finished
// scene. A `<slug>.before.json` file, where a page has one, holds the `environment` fields that undo the technique; the "before"
// picture is the recipe with those fields merged into its environment, which is what a `scene_apply` `set-environment` call does.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const recipesFolder = fileURLToPath(new URL('../public/recipes/', import.meta.url));

export const RECIPES = [
  {
    slug: 'hdri-lighting',
    title: 'HDRI lighting against a flat key light',
    summary: 'A metal kettle lit by one key light and flat ambient, then by a studio HDRI.',
    why: [
      'Under one light the kettle looks like grey plastic. Switch to the studio HDRI and two bright reflections wrap around its shoulders. The steel stays the same.',
      'An HDRI is a picture of the light around the kettle. Turn it to move the reflections along the spout. Set the key light to 0 so the studio provides all the light.',
    ],
    frames: [
      { id: 'before', label: 'Flat key and ambient', time: 0 },
      { id: 'after', label: 'studio-softbox HDRI', time: 0 },
    ],
  },
  {
    slug: 'view-transform',
    title: 'View transform: ACES against AgX on a warm lamp',
    summary: 'See how ACES and AgX show the warm glow of a ribbed lamp shade.',
    why: [
      'Look just above the dark rim. The bright orange light turns yellow under ACES and soft peach under AgX. The ribs are visible in both pictures.',
      'The view transform decides how to show bright light on screen. Change only viewTransform and leave the lamp and exposure alone to see what each one does.',
    ],
    frames: [
      { id: 'before', label: 'ACES', time: 0 },
      { id: 'after', label: 'AgX', time: 0 },
    ],
  },
  {
    slug: 'dolly-zoom',
    title: 'Field of view: a dolly zoom from FOV 75 to FOV 20',
    summary: 'A red vase holds its place while five arches seem to move towards it.',
    why: [
      'Watch the space between the columns. At FOV 75 the arches stretch into the distance. At FOV 20 they crowd together behind the vase.',
      'One camera track narrows the field of view. A second moves the camera back to a distance of 1.35 / tan(FOV / 2) metres. The frame stays 2.7 m tall at the centre of the vase.',
    ],
    clip: { duration: 4.8, fps: 30 },
    frames: [
      { id: 'before', label: 'FOV 75', time: 0 },
      { id: 'after', label: 'FOV 20', time: 4.8 },
    ],
  },
  {
    slug: 'cumulus-towers',
    title: 'Cumulus towers: soft cloud lobes over the sea',
    summary: 'Sunlit clouds rise above the sea in six bands of blue and cream.',
    why: [
      'The middle cloud rises high above its neighbours. Give each cloud a different seed for its outline and line up their flat bases above the sea.',
      'Start with large round shapes and add two layers of smaller puffs. Light them from the side so the six bands of colour trace the curves from cool blue shadow to warm cream.',
    ],
    frames: [
      { id: 'still', label: 'Cumulus towers', image: '/recipes/cumulus-towers.webp', time: 0 },
    ],
  },
];

export function loadRecipe(slug) {
  return JSON.parse(readFileSync(`${recipesFolder}${slug}.json`, 'utf8'));
}

export function recipeSource(slug) {
  return readFileSync(`${recipesFolder}${slug}.json`, 'utf8').trimEnd();
}

export function beforeSource(slug) {
  try {
    return readFileSync(`${recipesFolder}${slug}.before.json`, 'utf8').trimEnd();
  } catch {
    return null;
  }
}

/** The recipe a frame is drawn from: the finished scene, or the scene with its before environment fields merged in. */
export function recipeForFrame(slug, frameId) {
  const recipe = loadRecipe(slug);
  const before = beforeSource(slug);
  if (frameId !== 'before' || !before) return recipe;
  return { ...recipe, environment: { ...recipe.environment, ...JSON.parse(before) } };
}
