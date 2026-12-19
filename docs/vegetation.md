# Vegetation

`crucible/addons/vegetation` grows seeded trees, bushes and grass, scatters them on terrain and switches detail by distance.
It returns plain renderer parts: geometry, a matrix and a material.

![A forest of broadleaf, birch and conifer trees grown by scatterVegetation and drawn with selectLevels](https://crucible.codepawl.com/docs-media/vegetation-forest.webp)

```js
import { CrucibleRenderer } from 'crucible';
import { scatterVegetation, selectLevels } from 'crucible/addons/vegetation';

const forest = scatterVegetation({
  area: { minX: -40, maxX: 40, minZ: -40, maxZ: 40 },
  density: 0.016,
  terrainHeight: (x, z) => Math.sin(x * 0.1) * 1.5,
  slopeLimit: 30,
  exclusion: (x, z) => Math.hypot(x, z) < 8,
  mix: { broadleaf: 3, birch: 1.5, conifer: 2, bush: 2.5 },
  leaves: 'cards',
  seed: 11,
});
const view = selectLevels(forest.instances, camera.eye, { cullDistance: 120 });
const renderer = new CrucibleRenderer(canvas, [terrain, ...view.parts], options);
```

## Individual maple leaves

Place the base of a maple leaf on a twig and reuse its geometry along the branch.

```js
import { createMapleLeaf } from 'crucible/addons/vegetation';

const geometry = createMapleLeaf({ lobes: 5, length: 0.08, fold: 0.25 });
```

The blade faces +Y. Its stem attachment sits at the origin and the central tip points along −Z.
Use a double-sided material to see the underside. The mesh includes normals and UVs, with 20 triangles for five lobes or 28 for seven.

- `lobes` accepts 5 or 7 and defaults to 7.
- `length` measures the central vein in metres, from 0.001 to 10. The default is 0.1.
- `fold` bends the sides down from the vein. It ranges from 0 (flat) to 1 and defaults to 0.18.

## Trees

`createTree(species | { species, height, leaves }, seed)` grows one tree. The same species and seed always give the same tree.

- Species: `broadleaf`, `birch`, `conifer`, `palm`, `bush`.
- `height` runs from 0.01 to 1000 m.
- The seed must be a finite number.

| Part | How it is built |
| --- | --- |
| Skeleton | A recursive branching model. Each generation has a length, wander, tropism (up or droop), taper and child spread. |
| Branches | Swept tubes with a taper, a root flare below the ground line and bark UVs (one tile per 0.6 m). |
| Leaves | They sit on terminal twigs and face outward and up. Vertex colors darken toward the crown center, so the canopy has depth. |
| Leaf color | It varies from clump to clump, is darker and cooler inside the crown, and is lighter and yellower at the branch tips. The same seed gives the same colors. |
| `leaf.crownLight` | `{ core, hull, exponent }`: leaf brightness from the crown center to its hull, as a multiple of the leaf color. Broadleaf uses 0.26, 1.45 and 1.5. Birch uses 0.22, 0.72 and 1.4. It also sets each species' back-light strength. |
| `foliage` tag | Loading this addon lets sun through a leaf. A leaf whose back faces the sun glows yellow-green, most when you look toward the sun. A leaf in the crown's shadow keeps 45 percent of that glow. |
| Crown normals | Shading normals blend toward the crown, so a flat card lights like part of a rounded crown. `leaf.roundedNormals` is `{ blend, skyLift }`: 0.7 and 0.35 for broadleaf, 0.65 and 0.2 for birch. |

The tree has four levels of detail. Each lists parts with a `role`, `geometry`, `material` and `tintable` flag.

| Level | Content | Default switch distance |
| --- | --- | --- |
| 0 | Full skeleton, every leaf site | up to 38 m |
| 1 | Twigs dropped, fewer sides, one third of the leaves 1.7 times larger | 38 to 95 m |
| 2 | Trunk and main limbs, with each species' own leaf card | 95 to 150 m |
| 3 | Thinned bark and fewer, wider cards | beyond 150 m |

Triangle counts for seed 4 (level 0 / 1 / 2 / 3):

| Species | `cards` | `mesh` |
| --- | --- | --- |
| broadleaf | 5.8k / 1.8k / 0.7k / 0.4k | 24.0k / 7.9k / 3.2k / 3.0k |
| birch | 7.9k / 2.3k / 0.9k / 0.5k | 21.9k / 7.0k / 2.8k / 2.6k |
| conifer | 18.5k / 4.7k / 3.1k / 1.4k | 63.9k / 19.8k / 3.4k / 2.2k |
| palm | 0.8k / 0.5k / 0.3k / 0.2k | 20.3k / 6.5k / 3.4k / 2.8k |
| bush | 3.1k / 1.1k / 0.4k / 0.2k | 10.9k / 3.7k / 1.9k / 1.8k |

In the shadow map, foliage has thinner layers (`shadowLods` on the foliage part) and the bark has lighter trunks. The renderer picks one by the size of a shadow texel.

## Presets and growth parameters

`createTree({ preset, tree }, seed)` grows a named tree: `oak`, `ash`, `aspen`, `birch`, `pine`, `palm` or `bush`.
Each preset is a small object in `src/vegetation-presets.js` with a base species, a height range and growth overrides. Oak and ash grow from `broadleaf`, aspen from `birch` and pine from `conifer`.
The tree keeps the base as its `species` and names the preset in `preset`, so seasons, scanned textures and packs keyed by species still apply.

`tree` overrides any growth parameter of a preset or a plain species, for example `createTree({ species: 'birch', tree: { crownShape: 'column' } })`.

| Parameter | Range | What it changes |
| --- | --- | --- |
| `levels` | 1 to 4 | Branch generations past the trunk. |
| `branches` | 1 to 60 | Child branches per parent. On a whorled conifer, all branches on the trunk. |
| `branchAngle` | 5 to 120 | Degrees between a branch and its parent. |
| `branchStart` | 0 to 0.95 | Where along the parent branches begin. |
| `lengthFalloff` | 0.05 to 1.5 | Branch length against its parent. |
| `radiusFalloff` | 0.05 to 1 | Branch radius against the parent where it sprouts. |
| `gnarliness` | 0 to 0.6 | How much a branch wanders. |
| `twist` | -1 to 1 | Spiral of a branch and its children. |
| `tropism` | -0.5 to 0.5 | Pull toward `growthDirection` each step. Negative droops, which is gravity. |
| `growthDirection` | [x, y, z] | Where branches grow toward. Up by default. |
| `crownShape` | round, cone, column, umbrella | How branch length changes up the trunk. |
| `leafCount` | 0.5 to 20 | Leaf sites per metre of twig. On oak, ash, aspen and birch, twigs per parent against the species (5 is the species). |
| `leafSize` | 0.25 to 3 | Leaf and card size against the species. |
| `leafStart` | 0 to 0.95 | Where along a twig leaves begin. On oak, ash, aspen and birch, where twigs begin on their parent. |

- `branches` to `radiusFalloff` take one number for all levels, or a list from the first branches off the trunk. `gnarliness`, `twist` and `tropism` lists start at the trunk.
- A list sets levels from the first one. The levels it leaves out keep the preset's value.
- A value out of range throws a `RangeError` that names the parameter and the range.
- A tree that could grow more than 4000 branches or 20000 leaf sites is refused.
- The same seed and parameters give byte-identical geometry.

`scatterVegetation({ growth: { preset, tree } })` grows every tree of the mix that way.

## Scanned bark

`createTree({ species, barkTextures, barkTileSize })` and `scatterVegetation({ barkTextures })` take scanned bark as texture descriptors (see [Material maps](/material-maps.md)). Pass one set `{ color, normal, roughness }` for every species, or an object keyed by species (`{ broadleaf: set, conifer: set, palm: set }`). Species without an entry keep procedural bark.

- Every descriptor needs repeat wrapping.
- `roughness` goes to `metallicRoughnessMap`, which reads roughness from G and metallic from B. Repack a grey roughness scan as `(1, roughness, 0)` or the bark turns metallic.
- `public/textures` holds `bark_willow_02`, `pine_bark` and `palm_tree_bark` (CC0, see its CREDITS.md).
- Scanned bark gets world-scale UVs at `barkTileSize` meters per tile (default 0.8). Wide rings wrap a whole number of tiles, so they have no seam.

## Scanned leaves

`createTree({ species, leafTextures })` and `scatterVegetation({ leafTextures })` swap the procedural leaf cards for scanned ones. `loadLeafTextures('/textures/leaves')` from `crucible/addons/texture-set` returns `{ broadleaf, birch, bush, conifer }`, each `{ color, normal, crown }`.

```js
import { loadLeafTextures } from 'crucible/addons/texture-set';

const leafTextures = await loadLeafTextures('/textures/leaves');
const forest = scatterVegetation({ area, leafTextures, barkTextures, seed: 11 });
```

- `color` is RGBA with the leaf mask in alpha and the twig at the bottom edge.
- `normal` is an OpenGL tangent-space map. The `foliage` tag applies it on top of its canopy normal at `normalScale` 0.7.
- `crown` is the dense clump used for level 2.
- Species without an entry (palm, grass) keep procedural cards, and `leaves: 'mesh'` ignores the option.
- Geometry is identical either way, so triangle counts do not change.

`scripts/build-leaf-cards.py` builds the cards in `public/textures/leaves` from three CC0 ambientCG leaf atlases. Each card is 512 px.

## Leaves: cards or mesh

| `leaves` | What it draws |
| --- | --- |
| `'cards'` (default) | An RGBA leaf texture on crossed, slightly curved cards with the `foliage` tag (`grass` for grass cards), `alphaMode: 'mask'`, `alphaCutoff: 0.5` and `doubleSided: true`. |
| `'mesh'` | Real leaf silhouettes (ovate, fir spray, palm leaflet) as folded, drooping meshes. It needs no alpha support and costs about twice the triangles. |

Cards rely on alpha-to-coverage under MSAA. With `samples: 1` their edges become a hard cutout. For the `foliage` and `grass` tags the shader does not flip the normal on a back face, so both sides light alike.

The oak, ash, aspen and birch presets use a 256 px twig card (a round cluster of 8 to 12 cm leaves) on the last two branch levels. Plain species and `leaves: 'mesh'` are unchanged.

Wind sways only the `foliage` and `grass` tags. They accept a base color `map` with an alpha mask, a `normalMap` and `doubleSided`. Bark stays still.

- The sway is a pure function of `frame.time`, `frame.wind` (default 0.3) and the vertex position. It grows with height and with distance from the tree's axis, plus a faster flutter toward each leaf's tip.
- The shadow shader applies the same function, and the renderer redraws the shadow map when `frame.time` or `frame.wind` changes. That costs one extra shadow pass per frame.

## Grass and flowers

- `createGrassClump({ blades, height, radius, style, seed })` builds `blades` (curved tapered blades with the `grass` tag, level 1 has half the blades) or `cards` (three crossed alpha cards). `blades` runs from 1 to 2048.
- `createFlowerPatch({ flowers, height, color, seed })` builds stems, six petals and a center. `flowers` runs from 1 to 256. Color lives in vertex colors.
- `createGrassField(options)` is `scatterVegetation` with a grass and flower mix at 2.5 clumps per square meter.

## Scattering

`scatterVegetation({ area, density, terrainHeight, slopeLimit, exclusion, seed, mix, variants, leaves, scale, spacing })` places instances with Poisson-disk spacing.

| Option | What it does |
| --- | --- |
| `density` | Instances per square meter. Must be finite and above 0. |
| `spacing` | Minimum distance. Defaults to `sqrt(0.6 / density)`. |
| `slopeLimit` | Degrees, measured from `terrainHeight` over a 1.2 m span. |
| `exclusion(x, z)` | Returns true to keep a spot clear. |
| `mix` | Weights per species (`broadleaf`, `birch`, `conifer`, `palm`, `bush`, `grass`, `flowers`). Low-frequency noise groups species into stands. At least one weight must be positive. |
| `variants` | Variants per species, 1 to 16, default 3. Every instance shares them, so the renderer batches by geometry. Instances differ by yaw, scale and tint. |
| `scale` | Minimum above 0 and maximum at least the minimum. |

A bad option throws a `RangeError` that says what to pass, including a spacing that needs over 16 million grid cells.

It returns `{ instances, parts, variants, counts }`. `parts` shows every instance at level 0.

## Level of detail

`selectLevels(instances, eye, { distanceScale, hysteresis, cullDistance })` sets each instance's level from its distance to `eye`.

- A level changes only after the distance passes its threshold by `hysteresis` (default 0.12), so boundary instances do not flicker.
- It returns `{ parts, changed, levelCounts, culled, triangles }`. Part objects are cached per instance and level.
- When `changed` is true, build a new renderer from the new parts.
- Grass switches at 24 m. Set `cullDistance` to drop far instances.

`levelForDistance(distance, variant, { distanceScale, cullDistance })` is the stateless form with no hysteresis.

`vegetationParts(variant, matrix, level, name)` places one tree or clump yourself.

## Recipes and MCP

A recipe node with a `vegetation` field grows and scatters these trees, with wind, seasons and imported trees. See "Vegetation" in [Agent scenes](https://crucible.codepawl.com/agent-scene.md).

### Scanned bark and leaves from the pack

With the `vegetation-scans` pack installed (`npx crucible packs add vegetation-scans`, or `crucible-mcp --packs <folder>`, see [Packs](/packs.md)), the server fills `vegetation.scans` on every tree node that has none. Without the pack, trees keep procedural textures. `scene_capabilities` topic `packs` reports `vegetationScans: on` or `off`.

| Species | Bark | Leaves |
| --- | --- | --- |
| broadleaf | Poly Haven `bark_brown_02` | scanned card, normal, crown |
| conifer | Poly Haven `pine_bark` | cedar spray card |
| bush | Poly Haven `bark_willow_02` | scanned card |
| birch | procedural white | scanned card |
| palm | Poly Haven `palm_tree_bark` | procedural fronds |

- `scans` has one entry per species, each `{ bark: { colorMap, normalMap, roughnessMap }, leaves: { colorMap, normalMap, crownMap } }` with catalog image IDs. `colorMap` is required.
- A `season` recolors the scanned card instead of swapping in the procedural sprite.
- Set `scans: {}` to keep one node procedural while the pack is installed.
- Grass and flowers have no scans.

## Impostors and cross-fade

Both are off by default.

```js
import { prepareImpostors, selectLevels } from 'crucible/addons/vegetation';

prepareImpostors(forest.variants);                 // bake now, so no frame pays for it
const view = selectLevels(forest.instances, camera.eye, { impostors: { from: 3 }, fade: 0.06, cullDistance: 900 });
```

| Option | Default | What it does |
| --- | --- | --- |
| `impostors` | off | `true` or `{ from, frameSize, level }`. Draws every tree from level `from` on as one card. Bushes and palms take it too, grass and flowers do not. |
| `impostors.from` | 3 | First level drawn as a card. `2` starts at 95 m, `3` beyond 150 m. |
| `impostors.frameSize` | 96 | Atlas frame size, a whole number from 8 to 512. |
| `impostors.level` | 3 | Level of the tree that is baked. |
| `fade` | 0.06 with `impostors` | Cross-fade band, as a fraction of the switch distance either side of each threshold. |
| `pixelError` | off | `{ pixels, height, fov }` sets switch distances from a screen error in pixels instead of metres. |

- The default distances (38, 95 and 150 m) give 4 pixels of error at 1080 pixels high and 60 degrees. `pixelErrorScale` returns the factor for another view.
- With `impostors` the result also has `impostors` (cards drawn) and `fading` (instances in a cross-fade).
- Selection with `fade` or `impostors` has no hysteresis. The level comes from the distance alone, so a seek repeats the same picture.
- Shadows draw every level of a fade at full coverage.

An impostor is baked per tree variant on first use, or earlier with `prepareImpostors(variants)`. `bakeImpostorAtlas` draws the tree from 8 by 8 directions of the upper hemisphere into a color atlas and a normal atlas. It runs on the CPU in plain JavaScript, in Node and the browser alike, and the pixels repeat exactly.

The card is a quad with the `impostor` material tag. It turns to the eye, blends the atlas views around the view direction, sways with `frame.wind` and lights like any other surface. It casts the tree's shadow, cut out by the baked leaf mask, and counts 2 triangles. The card has no parallax, so branches do not shift as the angle changes.

5,223 trees on a 1,550 m square, with the eye at the middle:

| Selection | Triangles |
| --- | --- |
| Levels only | 2,684,078 |
| `impostors: { from: 3 }` | 524,870 |
| `impostors: { from: 2 }` | 358,790 |

Baking one variant of each species takes 0.6 to 0.7 s in Node. `npm run smoke:vegetation-impostors` draws a forest with every level, with cards and with fades, and writes pictures to `artifacts/`.

## Limits

- Scanned bark and leaves in recipes need the `vegetation-scans` pack. The images of one node count toward the 64 MiB decoded limit of texture sequences (a scanned broadleaf is 12 MiB).
- Cards need the renderer's alpha mask. Without `leafTextures`, plain species draw 128 px procedural sprigs that look flat under a few meters. Scanned cards hold up to about 1 m.
- Palm fronds have no scanned card. The conifer card is a cedar spray, so it reads as a branch tip.
- Level changes pop unless `selectLevels` gets `fade`. Level 2 crowns are blobs or crossed cards.
- Species are fixed presets, with no wind-bent skeleton and no collision between trees.
- Seasonal color exists only in recipes (the `season` field). A broadleaf from `createTree` has `bareParts(levelIndex)`, the twigged bark to draw once it has shed its leaves.
- In recipes, the `foliage` and `grass` tags accept a `tag` override on placed assets, so an imported tree sways. Its leaf shading and alpha coverage stay those of the renderer.
