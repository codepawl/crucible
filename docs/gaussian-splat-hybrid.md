# Meshes in a splat scan

`crucible/addons/gaussian-splat-hybrid` makes a mesh look like it stands in a Gaussian splat scan. The mesh sits on the scanned ground, takes its light from the scan and darkens the splats in its shadow. It is in the current source and not yet published.

Without it, a mesh drawn with [Gaussian splats](gaussian-splats.md) hides behind them and in front of them correctly, because the renderer tests depth both ways. The mesh still looks pasted in: its light does not match the place and it casts no shadow on the scan.

The addon is a set of functions that run on the CPU. It has no shader and adds nothing to the core renderer. Each function returns the same result for the same input and seed.

```js
import { CrucibleRenderer, createEnvironmentMap } from 'crucible';
import { attachGaussianSplats, createGaussianSplats } from 'crucible/addons/gaussian-splats';
import {
  buildSplatLightProbe, createPartShadowMap, estimateSplatSun, fitSplatGroundPlane, placeOnGroundPlane,
  removeSunFromProbe, shadeSplatColors, splatCentersInWorld, splatShadowVisibility,
} from 'crucible/addons/gaussian-splat-hybrid';

// `data` is a parsed scan with y up, in metres. `part` is one mesh part and `bounds` is its box in world space.
const plane = fitSplatGroundPlane(data);
const lift = placeOnGroundPlane(bounds, plane);
part.matrix[13] += lift;

const center = [part.matrix[12], part.matrix[13] + 0.5, part.matrix[14]];
const probe = buildSplatLightProbe(data, { center, minimumDistance: 1.5 });
const sun = estimateSplatSun(probe);
const sky = removeSunFromProbe(probe, sun);
const environment = {
  map: createEnvironmentMap({ width: sky.width, height: sky.height, data: sky.data }),
  lightDirection: sun?.lightDirection ?? [0.3, 1, 0.2],
  keyColor: sun?.keyColor ?? [1, 1, 1],
};

const centers = splatCentersInWorld(data);
const shadowMap = createPartShadowMap([part], { lightDirection: environment.lightDirection });
const visibility = splatShadowVisibility(centers, shadowMap);
const colors = shadeSplatColors(data.colors, visibility);

const renderer = new CrucibleRenderer(canvas, [part], { ground: false, depth: true, environment });
const detach = attachGaussianSplats(renderer, createGaussianSplats({ ...data, colors }));
renderer.render(camera);
```

## The four steps

1. Ground. `fitSplatGroundPlane(data, options)` finds the largest level plane in the opaque splat centres. It tries seeded random planes and then refits the best one by least squares. It returns `{ normal, offset, point, inlierFraction }`, and it throws when no level plane holds enough splats. `placeOnGroundPlane(bounds, plane)` returns the y shift that puts the lowest point of a box on that plane. `groundHeightAt(plane, x, z)` gives the height at one spot.
2. Light. `buildSplatLightProbe(data, { center })` draws the splats around `center` into a small panorama of linear light, nearest splat first. Pass its `width`, `height` and `data` to `createEnvironmentMap`, and the mesh takes the colours of the place. `estimateSplatSun(probe)` finds a bright sky patch and returns its direction and tint, or `null` under cloud. `removeSunFromProbe(probe, sun)` paints that patch over, so the map does not add a second sun to the key light.
3. Shadow. `createPartShadowMap(parts, { lightDirection })` draws the parts from the light into a height grid. `splatShadowVisibility(centers, map)` reads each splat centre in that grid: 1 is lit and 0 is in full shadow. The edge widens with the distance to the part. `shadeSplatColors(colors, visibility)` returns new colours, darker where the light is hidden. Give them to `createGaussianSplats`, or to `detach.update({ colors })` on an attached set.
4. Depth. The renderer already hides parts behind splats and splats behind parts. `compositeByDepth(base, overlay)` is for a mesh layer that another renderer drew, such as a path traced frame. It merges two layers `{ width, height, color, depth }` pixel by pixel and keeps the nearer one.

The shadow is one value for each splat. So it falls on whatever the scan holds: bumps, kerbs and walls as well as flat ground.

## Under an overcast sky

Most scans are made under cloud, and many hold no sky at all. Then `estimateSplatSun` returns `null`, and one hard shadow looks wrong. Take the shadow from several directions and use the mean. A second map from straight above with `surface: 'farthest'` gives the dark line where the mesh meets the ground.

```js
const directions = [[0, 1, 0], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1]];
const open = new Float32Array(centers.length / 3);
for (const lightDirection of directions) {
  const map = createPartShadowMap([part], { lightDirection, resolution: 256, margin: 1 });
  const seen = splatShadowVisibility(centers, map, { sunAngularRadius: 0.2, maximumSoftness: 0.5 });
  seen.forEach((value, index) => { open[index] += value / directions.length; });
}
const under = createPartShadowMap([part], { lightDirection: plane.normal, resolution: 256, margin: 0.6, surface: 'farthest' });
const contact = splatShadowVisibility(centers, under, { sunAngularRadius: 0.5, maximumSoftness: 0.4, fadeDistance: 0.8 });
const colors = shadeSplatColors(data.colors, open, { occlusion: contact, shadowTint: [0.6, 0.6, 0.62] });
```

The wide `sunAngularRadius` spreads each shadow, so the ground gets a soft shade and no outline of the part. The contact pass darkens the splats that lie under the underside of the part by more than `bias`. A flat base that sits level with the splats gets none.

## A part that moves

Move the part, build the shadow map again and send the new colours with `detach.update({ colors })`. Start each update from the scan's own colours, not from the last shaded ones. A colour update keeps the sorted order of the splats, so a still camera does not sort again.

The cost follows the number of splats you pass. Pass only the centres near the part and write their colours back into the full array. In a scan of 3.5 million splats, 260,000 lay near the model. Ten shadow passes over those took about 140 ms on an Intel i7-14700KF, with one worker for each pass.

## What it needs

- Splat data `{ count, positions, colors, scales }` as the parsers return it. If the set is drawn with a `matrix`, pass the same `matrix` to `fitSplatGroundPlane`, `buildSplatLightProbe` and `splatCentersInWorld`.
- A scan in metres with a known up. A scan file carries neither, so find the scale and the up direction first. `fitSplatGroundPlane` takes `up`. `groundHeightAt` and `placeOnGroundPlane` read the height along +y.
- Parts `{ geometry: { positions, indices }, matrix }`, as the scene builders and the glTF loader give them.
- Splats without spherical harmonic bands, if the colours change after the set is attached. `update` refuses a set with bands. Drop `sphericalHarmonics` from the data before `createGaussianSplats`. The scan then loses its view dependent colour.

## Limits

- The shadow strength is a look control. Splat colours clip at white, so the scan does not hold the true ratio of sun to sky. Set `shadowTint` by eye against a shadow the scan already holds.
- The edge of the shadow is as fine as the splats are small. Large ground splats give a blocky edge. The penumbra is about twice as wide as the sun angle gives.
- A splat that already lies in a shadow of the scan is darkened a second time.
- `fitSplatGroundPlane` takes the largest level plane. That can be a table, a ceiling or the sea. Pass only the splats near the spot.
- The scan does not shadow the mesh. The mesh does not reflect in the scan. No light bounces from the mesh onto the ground.
- The shadow map reads the rest geometry and the part matrix. A skinned character casts the shadow of its bind pose.
- A mesh pushed below soft ground shows through the splats. Cut it at the plane with a [clip plane](clip-planes.md).
- A scan looks right only from near the places its camera stood. Keep the view close to those.

## Options

| Function | Options and defaults |
| --- | --- |
| `fitSplatGroundPlane` | `matrix`, `up` ([0, 1, 0]), `threshold` (0.03 m), `iterations` (256), `seed` (1), `minimumOpacity` (0.3), `maximumSamples` (20000), `maximumTiltDegrees` (30), `minimumInlierFraction` (0.05) |
| `buildSplatLightProbe` | `center` (required), `matrix`, `width` (64, 4 to 1024), `height` (32, 2 to 512), `minimumDistance` (0.5 m), `minimumOpacity` (0.3), `fallback` ([0.5, 0.5, 0.5], the colour where no splat is in view) |
| `estimateSplatSun` | `brightFraction` (0.92), `maximumArea` (0.08 of the upper sky), `minimumLuminance` (0.6) |
| `createPartShadowMap` | `lightDirection` (required, toward the light), `resolution` (512, 8 to 4096), `margin` (2 m), `surface` (`nearest` or `farthest`) |
| `splatShadowVisibility` | `bias` (0.02 m), `sunAngularRadius` (0.02 radians), `minimumSoftness` (0.02 m), `maximumSoftness` (0.4 m), `fadeDistance` (none) |
| `shadeSplatColors` | `shadowTint` ([0.42, 0.45, 0.55], the share of colour a fully shadowed splat keeps), `occlusion`, `occlusionStrength` (0.5) |
| `compositeByDepth` | `ignoreDepth` (false; true pastes the overlay on top) |

A wrong input throws an error that names the function, the value and what to pass.
