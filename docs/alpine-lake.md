# Alpine lake film

Follow a wooden launch across a mountain lake, then watch its wake from above and in the sunset reflection. The 25-second example runs in a browser with WebGL 2.

From a source checkout with Node and the development dependencies installed, build the offline viewer.

```sh
node scripts/alpine-lake/render.mjs
```

Open `artifacts/alpine-lake/lake.html`. Pause and drag the time slider to compare the shots. To export a silent 1920 × 1080 MP4 at 60 frames per second, install Chrome and FFmpeg with libx264, then run the following command.

```sh
node scripts/alpine-lake/render.mjs --movie
```

The movie goes to `artifacts/alpine-lake/lake.mp4`. Export samples each frame at its own time, so a slow browser can still produce a smooth film.

## Sunlight on the banks

Trees and ridges cast shadows on the shore, open water and mist. The camera sees more haze across the water than high on a ridge. The mirror view integrates the haze down to the water and back up. The static shadow map updates when the sun changes. The boat uses an approximate contact shadow on the water.

The default scene builds its rocks without image files. To see finer detail on nearby rocks, save the 8K diffuse and OpenGL normal JPEGs from [Rock Face 03 by Poly Haven](https://polyhaven.com/a/rock_face_03) (CC0) in `artifacts/alpine-lake/` as `rock_face_03_diff_8k.jpg` and `rock_face_03_nor_gl_8k.jpg`. Each must be 8192 × 8192 and at most 64 MB.

```sh
node scripts/alpine-lake/render.mjs --rock-8k --movie
```

Open `artifacts/alpine-lake/rock-8k.html` or `artifacts/alpine-lake/rock-8k.mp4`. The viewer embeds the maps. Both maps with mipmaps can use about 683 MiB of GPU memory. The movie stays at 1920 × 1080. Use the default viewer on smaller GPUs. The rock maps apply to 3D geometry and cannot be combined with `--moraine`.

## Summit, the detailed launch

Look past a leafy branch to the mountains, follow the driver's hands on the wheel at nine seconds, then watch the white water roll into pairs of eddies at 15 seconds. Summit uses the same fixed boat route with a separate 3D landscape and seven shots. It needs four local CC0 maps from Poly Haven. No panorama is used.

Save the two Rock Face 03 JPEGs above and the 2048 × 2048 diffuse JPEGs for [Ganges River Pebbles](https://polyhaven.com/a/ganges_river_pebbles) and [American Walnut Veneer](https://polyhaven.com/a/american_walnut_veneer) as `ganges_river_pebbles.jpg` and `american_walnut_veneer.jpg` in `artifacts/alpine-lake/`.

After switching revisions, check that the checkout contains `scripts/alpine-lake/summit.js` before running this command. Older renderers ignore both flags and can overwrite the default lake film.

```sh
node scripts/alpine-lake/render.mjs --summit --4k --movie
```

Open `artifacts/alpine-lake/summit-4k.mp4` or `artifacts/alpine-lake/summit-4k.html`. Omit `--movie` for the viewer alone. Omit `--4k` for 1920 × 1080 instead of 3840 × 2160. The viewer embeds the maps and needs WebGL 2 with 8192-pixel textures and enough memory for the meshes, shadow maps and mirrored scene. Use the default lake if the GPU cannot fit Summit.

The launch moves at 3.25 metres per second. A 256 × 768 grid solves a damped surface wave equation under a moving hull. The renderer reuses the resulting steady wake in boat coordinates. The water shader bends the foam and surface slopes around counter-rotating cores that spread and decay with age. These are prescribed eddies. The solver does not resolve underwater propeller flow or feed thrust back to the boat. The wheel and hands share a seated pose, with a small independent roll of the torso and turn of the head. Daylight shots angle the sun 24° across the valley at the same ~15° elevation with tightened ambient fill contrast to separate ridges, shoreline trees, boat and driver while keeping the sun glint path across the wake. Color maps upload as `SRGB8_ALPHA8` while normal, depth and wave maps stay linear; mirrored water reflections render as linear HDR radiance into a probed `RGBA16F` target (with an `RGBA8` RGBM fallback) before a single final display transform across terrain, sky, water and spray. Directional sky fill blends cool anti-sun sky and lake/forest ground bounce, paired with a precomputed `256 × 192` valley sky-visibility and concavity texture plus world/object-space contact occlusion at tree bases, rock clefts, cockpit seams and steering controls. Terrain slopes blend a central-difference grid normal map while keeping sharp ridge creases intact, and the conifer stands mix narrow spruce and broader mountain pine crowns with canopy gaps, elevation scaling and grove hue clusters. Boat clearcoat mahogany, chrome, tinted glass, driver skin, fabric, life vest, shallow pebble refraction, direct-sun caustics and wake foam separate GGX roughness, valley horizon reflections and shadow lighting across materials.

## What to look for

- At 2 seconds, compare the dark reflections near the banks with the open water. Notice the smoother patches between ripples.
- At 6 seconds, the propeller leaves a broken band of foam between the two spreading crests.
- At 16 seconds, look across the boat toward the bank. The same terrain heights that place the rocks control where the lake bed shows through.
- At 21 seconds, watch the reflected sun break up as the camera rises.

The example uses Crucible terrain, geometry, camera projection, ocean waves and wake samples. A scene-specific WebGL pass mirrors the landscape and refines the water intersection against travelling waves near the camera. Four wave samples control the height, pitch and roll of the launch. It approximates foam and light patterns on the bed. The boat follows a fixed route and the film does not solve fluid flow around obstacles. These shaders run only in the example.

Two recordings informed the design. [Lake Bled](https://commons.wikimedia.org/wiki/File:Lake_bled_hd_slovenie.webm) shows broad patches of calm water. [The wake off Port Douglas](https://commons.wikimedia.org/wiki/File:Wake_behind_boat.gk.webm) shows turbulent foam between the crests. That boat is at sea, so the example uses the shape of its wake without copying its scale. No footage is embedded in the example.

## Optional Moraine Lake version

For a sharper mountain skyline and a visible pebble bed, place the following local JPEGs in `artifacts/alpine-lake/`. Each file must be under 16 MB. The example embeds the images in the viewer, so it can play offline.

| Filename | Image |
| --- | --- |
| `moraine.jpg` | [Moraine Lake panorama by Adam Bishop](https://commons.wikimedia.org/wiki/File:Moraine_Lake_panorama.jpg), original 7759 × 3512 JPEG |
| `ganges_river_pebbles.jpg` | [Ganges River Pebbles](https://polyhaven.com/a/ganges_river_pebbles), 2K diffuse JPEG |
| `american_walnut_veneer.jpg` | [American Walnut Veneer](https://polyhaven.com/a/american_walnut_veneer), 2K diffuse JPEG |

```sh
node scripts/alpine-lake/render.mjs --moraine --movie
```

Open `artifacts/alpine-lake/moraine.html` or `artifacts/alpine-lake/moraine.mp4`. Omit `--movie` to build just the viewer.

This version uses four daylight views. The mountains and trees come from a cropped, color-adjusted photograph. They reflect in moving water but have no 3D geometry. The shader uses a synthetic depth profile for the refracted riverbed. The wave clock, boat motion and wake are the same as in the procedural version.

The panorama and the adapted film use [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Keep the author, source, changes and license with shared copies. Both textures are CC0 from Poly Haven. The repository contains no third-party photographs for this example.
