# Interactive Product Showcase

One command scaffolds a full-screen 3D product viewer. The viewer has an orbit camera, a CAD grid floor, two themes and a bar of camera presets.

![The prototype theme: a field synthesizer on a paper background with an orange CAD grid](https://crucible.codepawl.com/docs-media/showcase-theme-prototype.webp "The prototype theme, which is the default.")

![The studio theme: the same synthesizer on a charcoal backdrop](https://crucible.codepawl.com/docs-media/showcase-theme-studio.webp "The studio theme.")

## Start

```sh
npx crucible init my-showcase
cd my-showcase
npm install
npm run dev
```

`crucible init` defaults to `--template showcase` and creates a ready Vite project backed by `@codepawlhq/crucible/addons/showcase`.

| Option | Effect |
| --- | --- |
| `--template addon` | Scaffolds the addon starter instead of the showcase. |
| `--name` | Overrides the package name. |
| `--force` | Overwrites an existing folder. |

## Themes

`createShowcaseViewer` switches live between two built-in themes. Both run with `viewTransform: 'agx'` and `fogDensity: 0`, so dark hardware stays high-contrast without atmospheric haze.

| Theme | Background | Accent | Look |
| --- | --- | --- | --- |
| `prototype` (default) | Paper, `#f8f7f1` | Molten, `#df5829` | A crisp radial-fading CAD grid floor. |
| `studio` | Charcoal, `#17161a` | Warm amber, `#fc9132` | Bright anodized metal highlights. |

## Viewer API

Import the helpers from `@codepawlhq/crucible/addons/showcase`:

| Export | Arguments |
| --- | --- |
| `createShowcaseViewer` | `{ container, title, parts, modelUrl, recipe, initialView, views, theme, actions, onFrame, onThemeChange, showGrid, gridRadius, floorHeight }` |
| `createCadGridFloor` | `{ radius, height, theme, majorStep, subdivisions, textureSize }` |
| `createShowcaseLighting` | `{ theme, intensity, rotation, lightDirection, exposure }` |
| `SHOWCASE_THEMES` | The theme names. |

Pass `parts` directly for procedural assemblies, `modelUrl` to load a `.glb` or `.gltf` file, or `recipe` to render an agent scene. Each item in `actions` renders either a toggle (`type: 'toggle'`) or a range slider (`type: 'range'`) in the bottom action dock.

## Camera controls

Every Crucible showcase viewer and site canvas shares the same orbit controller.

| Input | Effect |
| --- | --- |
| Left-drag | Orbit. |
| Right-drag, middle-drag or Shift + drag | Pan. |
| Wheel or two-finger pinch | Zoom toward or away from the cursor target. |
| `W`, `A`, `S`, `D` or arrow keys | Move on the floor plane. |
| `Q` and `E` | Move vertically. |
| `R` or double-click | Smoothly reset to the home view. The reset is instant when `prefers-reduced-motion: reduce` is set. |
| Camera presets | `Hero`, `Front`, `Side`, `Top` and `Reset` in the top-right bar. |
