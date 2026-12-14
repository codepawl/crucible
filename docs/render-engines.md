# Render engines

A render job can ask for the native backend (`settings.renderer.backend: "native"`). It traces the scene with hardware ray queries on the GPU. Crucible does not contain that tracer. The tracer is a render engine: a separate package that Crucible looks for when a job asks for it. The engine Crucible knows is Cook, `@codepawlhq/cook`.

## The ways a job draws

| Way | Setting | Runs on | Needs |
| --- | --- | --- | --- |
| Glaze, the raster renderer | The default, or `quality` `draft`, `realtime`, `realtime-high` | The GPU through Chrome | Nothing extra |
| Path tracer on `cpu` | `renderer.type: "pathTracer"`, `backend: "cpu"` | The CPU | Nothing extra |
| Path tracer on `gpu` | `renderer.type: "pathTracer"`, `backend: "gpu"` | The browser GPU | A GPU |
| Path tracer on `native` | `renderer.type: "pathTracer"`, `backend: "native"` | Vulkan ray queries | Cook, its built binary and a ray query adapter |

The first three never use an engine. Only the `native` row depends on the package on this page. The [MCP guide](mcp-reference.md#render-quality) explains `quality`.

## When no engine is installed

If no engine is installed, nothing breaks. The job runs on the `gpu` backend, or on `cpu` on a runtime without a GPU, and its report says why.

- The same happens when the engine has no built binary or its pack format does not fit this Crucible.
- The same happens when the machine has no Vulkan ray query adapter.
- A preview page built without Cook has no scene packer. The packer calls throw "this build has no Cook scene packer; install @codepawlhq/cook and rebuild". The job turns that into the same fallback note.
- Path traced stills and videos on `cpu` and `gpu` (`renderPathTracedImage`) never use an engine. They do not change.

## Install Cook

```sh
npm install --allow-git=all github:codepawl/cook#v0.1.1
npx cook fetch-addon
```

`npx cook fetch-addon` downloads the prebuilt binary for Windows x64 or Linux x64 from the Cook release. It checks the SHA-256 and writes the binary into the package. On another system, or to compile it yourself, run `npm run build` inside the installed package. That needs Rust. Installing never compiles or downloads the binary, and the binary is optional.

On a Linux server or in a container, install the libraries that the NVIDIA Vulkan driver loads: `libvulkan1 libegl1 libgl1 libx11-6 libxext6`. In Docker, set `NVIDIA_DRIVER_CAPABILITIES=all`. Without them Vulkan sees only a software adapter, which has no ray queries. The [Cook README](https://github.com/codepawl/cook#install) has the full steps.

## What an engine module exports

Crucible imports the module once per process and checks it (`requireRenderEngine` in `scripts/render-engine.mjs`). A module that fails the check gives one reason in the job report, and the job falls back. Nothing throws.

Always required:

- `describeEngine()` returns the description below as plain data. It must not load the binary.
- `findNativeAddon()` returns the path of the built binary, or `null` when it is not built.
- `traceNative(input, options)` traces one still.
- `traceNativeTexels(input, texels, options)` traces the texels of a recipe bake.

Required only when the description offers them:

- Sessions (`sessions` is set): `createNativeSession`, `planNativeSessionUpdate` and `prepareCyclesInput`. They let the frames of a sequence share one uploaded scene.
- The `atrous` denoiser: `denoiseAtrous`.
- The `oidn` denoiser: `createNativeOidnDenoiser`.

A time limit failure carries `error.code === "COOK_TIME_LIMIT"`.

## The description

```js
{
  name: 'cook',
  version: '0.1.0',
  packFormat: { version: 2, revision: 3, readsRevisions: [1, 3] },
  kernels: ['legacy', 'cycles'],
  defaultKernel: 'legacy',
  denoisers: ['none', 'atrous', 'oidn'],
  passes: [{ name: 'rgba', channels: 4 }],
  sessions: { kernels: ['cycles'], progressive: true, update: true },
  limits: { triangles: null, instances: null, pixels: 33554432, samples: 1048576 },
}
```

| Field | Meaning |
| --- | --- |
| `packFormat.revision` | The revision of the scene packer that ships with the engine |
| `packFormat.readsRevisions` | The oldest and newest revision the engine reads |
| `limits` | The most the engine takes. `null` means no limit is declared and the card decides |

The scene packer that Crucible uses comes from the same package. Its revision must sit inside the `readsRevisions` range. If it does not, the reason names both revisions.

Crucible has its own defaults for the triangle and instance counts of a job. The job uses the lower of the two for every limit the engine declares (`clampLimitsByEngine`).

## Environment switches

| Variable | Effect |
| --- | --- |
| `COOK_PACKAGE_PATH` | A directory of a local Cook checkout. Its `index.mjs` is imported instead of the installed package. |
| `COOK_ADDON_PATH` | A binary built elsewhere. Cook reads it. A path that does not exist is an error. |
| `COOK_DISABLE=1` | Acts as if Cook is not installed. Tests, the job runner and the preview build all honour it. |
| `COOK_KERNEL` | The kernel a native job traces with. Cook falls back to `JS67_NATIVE_KERNEL` when it is not set. |
| `JS67_NATIVE_TRACER=off` | Keeps every job off the native backend whatever is installed. |

## Updating the pinned Cook commit

Crucible installs Cook from one commit of its repository. The commit is named in `package.json` (`devDependencies["@codepawlhq/cook"]`).

1. Replace the commit after `#` with the full hash of the new one.
2. Run `npm install --package-lock-only --ignore-scripts` so `package-lock.json` follows.
3. Open a pull request with both files.

`.npmrc` sets `allow-git=root`, which npm 12 needs before it fetches a git dependency.
