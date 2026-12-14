# Install

This page makes a web project and adds Crucible to it. The result is the scene below, which the next page builds.

![A green cube turns between a gold ball and a red ring on a dark floor](/docs-media/first-scene-animate.webm "The scene that you build after the install.")

You need Node.js 20.19 or later and a browser with WebGL2. Current Chrome, Edge, Firefox and Safari have it. Run `node --version` to see your Node.js version. Get it from [nodejs.org](https://nodejs.org/).

```check webgl2
```

## The short path

Make a project with Vite, a development server that loads npm packages in the browser. Then add Crucible:

```sh install
npm create vite@latest my-scene -- --template vanilla
```

```sh
cd my-scene
npm install
```

```sh install
npm install crucible@npm:@codepawlhq/crucible
```

The first command makes `index.html`, `package.json` and a `src` folder. The last command installs the package `@codepawlhq/crucible` under the short name `crucible`, so your code writes `import { CrucibleRenderer } from 'crucible'`.

Check the install. This command prints the installed version:

```sh
npm ls crucible
```

```text
my-scene@0.0.0
`-- crucible@npm:@codepawlhq/crucible@0.27.0
```

Your version can be newer. The [changelog](/changelog.html) lists what each version adds.

## Choose how to load Crucible

| Route | Command or line | Import in your code |
| --- | --- | --- |
| npm, short name (used in these docs) | `npm install crucible@npm:@codepawlhq/crucible` | `from 'crucible'` |
| npm, package name (as on the front page) | `npm i @codepawlhq/crucible` | `from '@codepawlhq/crucible'` |
| Import map on a plain page | Add `https://crucible.codepawl.com/releases/<version>/crucible.module.js` to an import map | `from 'crucible'` |
| jsdelivr or unpkg, one file | `https://cdn.jsdelivr.net/npm/@codepawlhq/crucible@<version>/build/crucible.standalone.js` | The full URL |

Every route gives the same renderer. Addons such as `crucible/addons/gltf` need the npm package, because the page and CDN files hold the core only.

## Use Crucible without npm

A plain HTML page can import Crucible from this site. Take the `module` path from the [release metadata](/release.json) and put it after `https://crucible.codepawl.com`. Replace `<version>` with the `version` in that file. The site keeps only the current release, so read the file again after a release.

```html
<script type="importmap">
  { "imports": { "crucible": "https://crucible.codepawl.com/releases/<version>/crucible.module.js" } }
</script>
<script type="module">
  import { CrucibleRenderer, box } from 'crucible';
</script>
```

Serve the page over HTTP, for example with `npx serve`. A page opened from a `file://` path cannot import modules.

## Use Crucible from jsdelivr

The npm package holds one self-contained module, `build/crucible.standalone.js`. It has no relative imports, so jsdelivr and unpkg serve it from one URL. Pin the version in the URL. This works in a plain HTML file and in a claude.ai artifact, which loads scripts only from cdnjs, jsdelivr and unpkg.

```html
<canvas id="view" width="640" height="400"></canvas>
<script type="module">
  import { CrucibleRenderer, box } from 'https://cdn.jsdelivr.net/npm/@codepawlhq/crucible@0.27.0/build/crucible.standalone.js';

  const parts = [{
    name: 'Cube',
    geometry: box(),
    matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    material: { color: [0.8, 0.3, 0.2], metallic: 0, roughness: 0.4, emission: 0 },
  }];
  const renderer = new CrucibleRenderer(document.querySelector('#view'), parts, { samples: 4 });
  renderer.render({ eye: [2.5, 2, 3.5], target: [0, 0, 0] });
</script>
```

## Good to know

> **Note:** Crucible is plain JavaScript and has no TypeScript types. In a strict TypeScript project, add the line `declare module 'crucible';` to a `.d.ts` file. The imports then have the type `any`.

> **Tip:** Addons are separate imports, such as `crucible/addons/gltf` for GLB models. You only download the addons that you import.

```cards
Next: your first scene | #first-scene | Draw, color, place and animate shapes step by step.
```
