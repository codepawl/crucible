<p align="center">
  <a href="https://crucible.codepawl.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://crucible.codepawl.com/brand/crucible-lockup-dark.png">
      <img alt="Crucible" src="https://crucible.codepawl.com/brand/crucible-lockup.png" width="360">
    </picture>
  </a>
</p>

<h3 align="center">Realtime 3D for the web, shaped by designers and AI agents</h3>

<p align="center">
  <a href="https://www.npmjs.com/package/@codepawlhq/crucible"><img alt="npm version" src="https://img.shields.io/npm/v/@codepawlhq/crucible?style=flat-square&label=npm&color=4f4e5a&labelColor=2a282d"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-4f4e5a?style=flat-square&labelColor=2a282d"></a>
  <img alt="Node.js 20.19 or later" src="https://img.shields.io/badge/node-%E2%89%A520.19-4f4e5a?style=flat-square&labelColor=2a282d">
  <img alt="MCP server for agents" src="https://img.shields.io/badge/agents-MCP%20server-4f4e5a?style=flat-square&labelColor=2a282d">
</p>

<p align="center">
  <a href="https://www.producthunt.com/products/crucible-studio?embed=true&utm_source=badge-featured&utm_medium=badge&utm_campaign=badge-crucible-studio">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1364904&theme=dark">
      <img alt="Crucible Studio on Product Hunt" src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1364904&theme=neutral" width="220" height="48">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://crucible.codepawl.com">Website</a>
  <a href="https://crucible.codepawl.com/install">Crucible Studio</a>
  <a href="https://crucible.codepawl.com/docs">Docs</a>
  <a href="https://crucible.codepawl.com/showcase">Showcase</a>
  <a href="https://crucible.codepawl.com/llms.txt">Guide for agents</a>
  <a href="https://github.com/codepawl/crucible/blob/main/CHANGELOG.md">Changelog</a>
  <a href="https://github.com/codepawl/crucible/discussions">Discussions</a>
</p>


<p align="center">
  <a href="https://crucible.codepawl.com"><img src="https://crucible.codepawl.com/previews/hero-teahouse.webp" alt="A wooden Japanese teahouse over a koi pond with depth refraction, warm lanterns and alpine mountain haze, built and rendered in Crucible" width="100%"></a>
  <br>
  <sub>Teahouse &amp; koi pond, built and rendered in Crucible with realtime reflections, depth refraction and atmospheric haze</sub>
</p>

<p align="center">
  <a href="https://crucible.codepawl.com/showcase?scene=hydro"><img src="https://crucible.codepawl.com/previews/feature-hydro-sweep.webp" alt="Camera sweep across the hydroelectric arch dam showcase with AgX tone mapping and ray-marched volumetric spillway mist" width="32%"></a>
  <a href="https://crucible.codepawl.com/install"><img src="https://crucible.codepawl.com/previews/feature-lighthouse-beam.webp" alt="A coastal lighthouse sweeping a volumetric searchlight beam through rolling sea fog over moonlit water in Crucible Studio" width="32%"></a>
  <a href="https://crucible.codepawl.com/showcase?scene=port"><img src="https://crucible.codepawl.com/previews/feature-port-sweep.webp" alt="Sunset camera sweep over the container port showcase with quay cranes, ship stacks and water reflections" width="32%"></a>
</p>

Crucible is a realtime 3D engine for the web with an MCP server for AI agents. The agent builds a live scene and draws it with Glaze (the realtime rasterizer) or Cook (the path tracer). It reviews the result from several angles and exports a PNG or an MP4. You keep the creative choices. A scene is one JSON recipe of geometries, materials and nodes that you can export and edit again.

## Three ways in

| Way in | For | Start |
| --- | --- | --- |
| [Crucible Studio](https://crucible.codepawl.com/install) | Designers who shape a scene by hand next to an agent | Request early access for the desktop app at [crucible.codepawl.com/install](https://crucible.codepawl.com/install) |
| MCP server | Agents such as Claude Code, Codex, Cursor, Gemini CLI and OpenCode | `npx -y --package @codepawlhq/crucible crucible-mcp --backend gpu --memory 192` |
| Library | Web pages and apps that embed a renderer | `npm i @codepawlhq/crucible` |

The package is ESM and needs Node.js 20.19 or later. The MCP server needs a local Chrome. A new minor version ships about once a week, and before 1.0 a minor version can change the API. [CHANGELOG.md](https://github.com/codepawl/crucible/blob/main/CHANGELOG.md) lists each change.

## Install

**Let your agent do it.** Paste this prompt into Claude Code, Codex, Cursor, Gemini CLI or OpenCode.

```text
Install Crucible from npm as `@codepawlhq/crucible` and connect its MCP server with
`npx -y --package @codepawlhq/crucible crucible-mcp --backend gpu --memory 192`.
Read https://crucible.codepawl.com/llms.txt first and follow it.
```

**Claude Code.** Add the MCP server with one command, or install the plugin that adds the server and both skills.

```sh
claude mcp add --transport stdio crucible-scene -- npx -y --package @codepawlhq/crucible crucible-mcp --backend gpu --memory 192
```

```text
/plugin marketplace add codepawl/crucible
/plugin install crucible@crucible
```

npx keeps the copy it downloaded first. To update, run `npx -y --package @codepawlhq/crucible@latest crucible-mcp`.

## Quick start

```js
import { Glaze, box, sphere } from '@codepawlhq/crucible';

// Column-major 4x4 matrix: scale, then move.
const placed = ([x, y, z], [width, height, depth] = [1, 1, 1]) =>
  new Float32Array([width, 0, 0, 0, 0, height, 0, 0, 0, 0, depth, 0, x, y, z, 1]);

const parts = [
  {
    name: 'Floor',
    geometry: box(),
    matrix: placed([0, 0, 0], [8, 0.1, 8]),
    material: { color: [0.4, 0.42, 0.45], metallic: 0, roughness: 0.9, emission: 0 },
  },
  {
    name: 'Ball',
    geometry: sphere(48, 24),
    matrix: placed([0, 1, 0]),
    material: { color: [0.8, 0.3, 0.2], metallic: 0, roughness: 0.35, emission: 0 },
  },
];

const canvas = document.querySelector('canvas');
const renderer = new Glaze(canvas, parts, { samples: 4, memoryBudgetMiB: 256 });
renderer.render({ eye: [4, 3, 6], target: [0, 1, 0] });
```

Call `renderer.updateParts(parts)` to move or recolour parts without a new upload, `renderer.resize()` after the canvas changes size, and `renderer.dispose()` before you replace the renderer. The [guide](docs/guide.md) covers cameras, lights, effects and every material field. To save a PNG from a script, use the [render-from-a-script recipe](docs/guide.md#render-a-png-from-a-script-without-mcp).

## Gallery

<p align="center">
  <a href="https://crucible.codepawl.com/showcase?scene=hydro"><img src="https://crucible.codepawl.com/previews/showcase-hydro.webp" alt="Hydroelectric arch dam releasing four open spillways into a boiling alpine stilling basin, rendered by Crucible" width="49%"></a>
  <a href="https://crucible.codepawl.com/showcase?scene=airport"><img src="https://crucible.codepawl.com/previews/showcase-airport.webp" alt="Boeing 787 airport ramp at dusk with jetways, ground support trucks and concourse lighting, rendered by Crucible" width="49%"></a>
  <a href="https://crucible.codepawl.com/showcase?scene=port"><img src="https://crucible.codepawl.com/previews/showcase-port.webp" alt="Container port at sunset with quay cranes, stacked yard and reflective harbour water, rendered by Crucible" width="49%"></a>
  <a href="https://crucible.codepawl.com/install"><img src="https://crucible.codepawl.com/previews/showcase-lighthouse.webp" alt="Coastal lighthouse with volumetric searchlight beam and rolling sea fog, built in Crucible Studio" width="49%"></a>
</p>

Rebuild these pictures with `node scripts/render-readme-previews.mjs` ([guide](https://github.com/codepawl/crucible/blob/main/docs/readme-previews.md)). Made something with Crucible? [Post it in Show and tell](https://github.com/codepawl/crucible/discussions/new?category=show-and-tell). We feature picked work on the [showcase](https://crucible.codepawl.com/showcase#community), with credit.

## For agents

The MCP server connects an agent to a persistent browser renderer. Use `--backend cpu` on a machine without a GPU. The server accepts no arbitrary code and no remote asset URLs.

| The agent can | Guide |
| --- | --- |
| Author a JSON recipe | [agent-scene](docs/agent-scene.md) |
| Edit, sculpt and bake meshes | [mesh editing](docs/mesh.md), [modeling](docs/modeling.md) |
| Set lights, AgX and volumetric fog | [agent-look](docs/agent-look.md) |
| Import, inspect and convert GLB assets | [agent-asset](docs/agent-asset.md) |
| Add motion | [agent-motion](docs/agent-motion.md) |
| Compare up to four views | [review grid](docs/agent-review.md) |
| Export stills, MP4 video and web packs | [render jobs](docs/agent-render-jobs.md) |

The [MCP reference](docs/mcp.md) lists every tool. Two skills teach an agent to drive them: [build-crucible-scene](skills/build-crucible-scene/SKILL.md) and [render-crucible-media](skills/render-crucible-media/SKILL.md). Also see the [headless CLI agent](docs/cli-agent.md), [notebooks](docs/notebooks.md) for Colab, Kaggle and Jupyter, and [llms.txt](https://crucible.codepawl.com/llms.txt) as a plain-text guide. [viz3d](https://github.com/codepawl/viz3d) is a skill that turns places, systems and events into 3D apps and films in Crucible.

## Render images and video

The render command exports a scene to PNG or MP4 through headless Chrome.

```sh
npm run render -- --kind image --scene nature --backend gpu --preset high --output artifacts/nature.png
```

[Images and films](https://github.com/codepawl/crucible/blob/main/docs/learn/images-and-films.md) shows the result and every option.

## Renderers

| Name | What it is | Runs on |
| --- | --- | --- |
| Glaze | The realtime rasterizer | WebGL2 |
| Cook | The path tracer, one still per job | CPU (default), WebGL2, Vulkan ray queries through the optional `@codepawlhq/cook` package, and WebGPU (opt-in, library only) |
| Realtime path tracer | Hybrid tracer with a radiance cache and a temporal denoiser. Experimental, not in the MCP server | WebGPU, with a WebGL2 fallback |
| Light bake | Baked lightmaps | CPU, WebGL2 and WebGPU |

MCP render jobs take the Cook backends `cpu`, `gpu` and `native` only. [Render engines](https://github.com/codepawl/crucible/blob/main/docs/render-engines.md) explains the native backend.

## Quality tiers

`scene_render_submit` takes `settings.quality` to pick a tier ([Render quality](docs/mcp-reference.md#render-quality)). The tier names are working names from [issue 890](https://github.com/codepawl/crucible/issues/890).

| Tier | For | Runs on | Measured, six scenes at 960x540 |
| --- | --- | --- | --- |
| draft | A quick look while editing | Glaze, 0.5 render scale, 1 sample | 0.54 to 1.04 ms a frame |
| realtime | Interactive use | Glaze, default settings | 0.77 to 0.98 ms a frame |
| realtime-high | Better interactive frames | Glaze, 8 samples, finer level of detail | Not measured yet |
| final | Finished stills | Cook native, 256 samples | 0.71 to 1.32 s a still, FLIP 0.019 to 0.080 against Cycles |

Medians over 3 interleaved runs on an RTX 3060 12 GB, measured 2026-11-11. FLIP is the error against a Cycles 4096-sample reference, and lower is better. The per-scene tables are in [bench/tiers](https://github.com/codepawl/crucible/blob/main/bench/tiers/results/matrix-960.table.md), and [docs/cycles-parity.md](https://github.com/codepawl/crucible/blob/main/docs/cycles-parity.md) has the method.

## Addons

Each addon is a separate import, so a page loads only what it uses. For example, `import { loadGltf } from '@codepawlhq/crucible/addons/gltf'`.

| Area | Addons | Guide |
| --- | --- | --- |
| Lighting | `hdri`, `light-bake`, `path-tracer` | [Image-based lighting](docs/lighting.md), [path-traced stills](https://crucible.codepawl.com/path-tracer.md) |
| Terrain and plants | `terrain`, `texture-set`, `vegetation`, `grass`, `clutter` | [Terrain](https://crucible.codepawl.com/terrain.md), [trees](https://crucible.codepawl.com/vegetation.md) |
| Characters | `gltf`, `retarget`, `skeleton-pose`, `animation-graph` | [glTF import](docs/gltf.md), [pose layers with IK](docs/skeleton-pose.md), [animation graph](docs/animation-graph.md) |
| Liquid and vehicles | `spume`, `vehicle` | [Liquid](https://crucible.codepawl.com/spume.md), [vehicles](https://crucible.codepawl.com/vehicle.md) |
| Modeling | `mesh`, `modeling`, `sculpt` | [Mesh editing](docs/mesh.md), [modeling](docs/modeling.md) |
| Physics | `physics`, `physics-runtime`, `physics-jolt` | [Physics](docs/physics.md), [live physics](docs/physics-runtime.md) |
| Live games | `runtime`, `input`, `streaming`, `netcode`, `audio`, `player`, `game-rules`, `game` | [Game loop](docs/runtime.md), [input](docs/input.md), [game](docs/game.md) |
| Post passes | `user-pass` | [Full-screen GLSL passes](docs/user-passes.md) |
| Showcase and agents | `showcase`, `agent-scene`, `agent-asset` | [Showcase viewer](docs/showcase.md), [scene sessions](docs/agent-scene.md) |

The [documentation page](https://crucible.codepawl.com/docs) lists every guide.

## Performance

- On `lit-box`, Crucible is 85,009 bytes gzip and three.js is 133,797 (1.57 times smaller), from `npm run size` on 2026-12-15. The 50,000 byte goal is not met yet. [bench/size/README.md](https://github.com/codepawl/crucible/blob/main/bench/size/README.md) has every scene.
- Cook native draws a sample 3.8 to 6.2 times faster than Cycles 5.3 OptiX. It needs more samples for the same noise. [docs/cycles-parity.md](https://github.com/codepawl/crucible/blob/main/docs/cycles-parity.md) has the method.

[docs/verification.md](docs/verification.md) has older results and their limits. They compare matching scenes on the same hardware. They do not show a general speed advantage over three.js or visual parity with a reference renderer.

## Run the site locally

1. Install Node.js 22.12 or later.
2. Run `npm ci`.
3. Run `npm run dev`. Vite prints the local URL.

## Contributing

Read [CONTRIBUTING.md](https://github.com/codepawl/crucible/blob/main/CONTRIBUTING.md) before you open a pull request. It covers setup, checks, code style and the release flow.
Coding agents start with [AGENTS.md](https://github.com/codepawl/crucible/blob/main/AGENTS.md), and `npm run preflight` runs the pull request checks locally.
Questions and ideas go in [Discussions](https://github.com/codepawl/crucible/discussions), and what you made goes in [Show and tell](https://github.com/codepawl/crucible/discussions/new?category=show-and-tell). Bug reports: [SUPPORT.md](https://github.com/codepawl/crucible/blob/main/.github/SUPPORT.md).

Used Crucible? Answer the [two-minute feedback survey](https://github.com/codepawl/crucible/issues/new?template=feedback.yml). Most answers are choices.

## Sponsors

Crucible is free and MIT licensed. [Sponsors](https://github.com/sponsors/codepawl) pay for GPU time, test hardware and the hours that go into it.
Company sponsors get their logo here from $100 a month.

[![Infistar](https://raw.githubusercontent.com/codepawl/crucible/main/docs/sponsors/infistar-banner.png)](https://www.infistar.cc/register?aff=CRUCIBLE&ref_source=link)

**[Infistar](https://www.infistar.cc/register?aff=CRUCIBLE&ref_source=link)** provides an OpenAI-compatible multi-model API endpoint (`https://infistar.ai/v1`) for running 200+ models from one key with Crucible MCP agents. New Crucible users get ¥5 free credit through the referral link above.

[![Sponsor CodePawl](https://img.shields.io/badge/Sponsor-CodePawl-4f4e5a?style=for-the-badge&logo=githubsponsors&logoColor=white&labelColor=2a282d)](https://github.com/sponsors/codepawl)

## Credits

- [gl-matrix](https://github.com/toji/gl-matrix) supplies the matrix math.
- The glTF addon has its own parser. The Draco, meshopt and KTX2 decoders are [three.js](https://threejs.org/) loaders that you pass in.
- The textures and the HDRI on the site are CC0 scans from [Poly Haven](https://polyhaven.com) and [ambientCG](https://ambientcg.com). See [the texture credits](https://github.com/codepawl/crucible/blob/main/public/textures/CREDITS.md).
- The showcase models and their sources are listed in each world's `scene.json` under `public/showcase/`.
- The Crucible and CodePawl wordmarks use [Plus Jakarta Sans](https://fonts.google.com/specimen/Plus+Jakarta+Sans) (SIL Open Font License).
- Formerly published as `@codepawlhq/67js` (deprecated); install `@codepawlhq/crucible`.

## License

[MIT](LICENSE) © CodePawl

<br>

<p align="center">
  <a href="https://codepawl.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/codepawl/crucible/main/public/brand/codepawl-lockup-dark.png">
      <img alt="CodePawl" src="https://raw.githubusercontent.com/codepawl/crucible/main/public/brand/codepawl-lockup.png" width="180">
    </picture>
  </a>
  <br>
  <sub>Crucible is made by CodePawl, a 3D research company in Vietnam.</sub>
  <br>
  <sub>
    <a href="https://x.com/anxuanng">X (@anxuanng)</a>
    <a href="https://x.com/codepawl">X (@codepawl)</a>
    <a href="https://github.com/codepawl">GitHub</a>
    <a href="https://www.youtube.com/@codepawlhq">YouTube</a>
    <a href="https://www.threads.com/@codepawl">Threads</a>
    <a href="https://huggingface.co/codepawl">Hugging Face</a>
    <a href="https://www.linkedin.com/company/codepawl/">LinkedIn</a>
  </sub>
</p>
