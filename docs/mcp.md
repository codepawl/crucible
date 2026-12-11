# MCP scene authoring

An agent that connects to `crucible-mcp` builds a 3D scene through tools and sees every result as a picture. This is what it sees after it builds a table and asks for part names:

![A scene_look picture of a table with its part names printed on it](/docs-media/agent-scene-look-labels.webp)

Start the server with one command:

```sh
npx -y --package @codepawlhq/crucible crucible-mcp --backend gpu --memory 192
```

Your MCP client needs Node.js 20.19 or later and an installed Chrome or Chromium. The server uses the maintained MCP TypeScript SDK v2 ([SDK documentation](https://ts.sdk.modelcontextprotocol.io/v2/)).

## How a session works

![An agent edits with a tool, Crucible returns a picture, the person marks it or approves it, and the agent edits again](/docs-media/mcp-session-flow.svg)

Tool results hold JSON text and structured metadata. The image bytes appear only in the image content block. Several scenes can be open at once.

## The tools by job

The server has 26 tools. The [Tools](#tools) table lists every argument.

| Job | Tools | What they do |
| --- | --- | --- |
| Learn the limits | `scene_capabilities` | List topics, limits and field names |
| Start a scene | `scene_create`, `scene_create_asset`, `scene_asset_catalog` | Build from a recipe or a GLB, list assets |
| Read the scene | `scene_inspect`, `mesh_inspect`, `scene_walkmap` | Return node records, mesh lint and walkable cells |
| Edit the scene | `scene_apply`, `mesh_edit`, `mesh_stack` | Change nodes, mesh topology and modifiers |
| Look at it | `scene_look`, `scene_review`, `scene_fit_look` | Render a view, compare cameras, fit a reference |
| Ask the person | `scene_ask_user` | Collect pins, colours and views from a person |
| Keep or undo | `scene_checkpoint`, `scene_restore`, `scene_release_checkpoint` | Save, return to and drop saved states |
| Take it out | `scene_export_recipe`, `scene_export_glb`, `scene_export_web` | Write a recipe, a model file or a web build |
| Render a file | `scene_render_submit`, `scene_render_status`, `scene_render_result`, `scene_render_cancel`, `scene_render_release` | Run an image, still or video job |
| Clean up | `scene_dispose` | Close a scene |

## Releases

This guide follows `main`, and the npm release can be older. A field, tool or behavior that the last release lacks carries a tag such as `{since 0.25.0}`. It needs that release or a later one, and an older server refuses it by name. `npx -y -p @codepawlhq/crucible crucible-mcp --version` prints the installed version. `npm run check:guide-fields` fails when this guide or the [game guide](game.md) names a newer field without the tag.

| Release | Adds |
| --- | --- |
| `0.5.0` | The `crucible-mcp` stdio server with twelve tools for bounded JSON scene authoring and local GLB imports |
| `0.6.0` | Five render job tools for PNG images, still sequences and MP4 video |
| `0.7.0` | [Procedural motion](agent-motion.md), transient preview seeks and motion sampling in snapshot jobs |
| `0.8.0` | [Imported character motion](agent-character-motion.md) with source joints and independent clip timing |
| `0.9.0` | [Visual review](agent-review.md) for several labeled views or poses from one isolated snapshot |

To see what changed, including changes not yet released, read `https://crucible.codepawl.com/changelog.json`. It has `released` sections, `unreleased` entries and each entry's issue number and `breaking` flag.

## Requirements and launch

The npm package holds a prebuilt server and browser preview, so a source checkout and Vite are unnecessary. The browser driver loads when `scene_create` or `scene_create_asset` runs. It does not download a browser. The runtime serves its bundled scene page on the loopback interface. The MCP connection uses stdin and stdout, without an HTTP MCP listener. For a built-in headless agent CLI without a separate MCP client, see [cli-agent.md](cli-agent.md).

1. Install the package in your project:

   ```powershell
   npm install crucible@npm:@codepawlhq/crucible
   ```

   Run it with `npx crucible-mcp --backend gpu --memory 192`. For a standalone launch, use `npx --package @codepawlhq/crucible crucible-mcp --backend gpu --memory 192`. Add `@<version>` after the package name to pin one. `crucible-mcp --help` lists options.

2. For trees with scanned bark and leaves, download the `vegetation-scans` pack (3.8 MB, CC0) from the [Marketplace](https://crucible.codepawl.com/marketplace.html). Unzip it into its own folder under one packs folder and add `--packs`:

   ```powershell
   npx crucible-mcp --backend gpu --memory 256 --packs C:/projects/my-scene/packs
   ```

   Without the pack, trees draw procedural bark and leaves. `scene_capabilities` topic `packs` says which one is on.

3. Configure your MCP client with absolute paths to Node and the installed CLI. Using Node directly also avoids shell-specific npm launcher behavior in MCP clients on Windows.

   ```json
   {
     "mcpServers": {
       "crucible-scene": {
         "command": "C:/Program Files/nodejs/node.exe",
         "args": [
           "C:/projects/my-scene/node_modules/crucible/bin/crucible-mcp.mjs",
           "--backend", "gpu",
           "--memory", "256",
           "--packs", "C:/projects/my-scene/packs",
           "--browser", "C:/Program Files/Google/Chrome/Application/chrome.exe"
         ]
       }
     }
   }
   ```

### Launch options

Only the person who starts the server sets these. No tool argument can set one. Each row links to the section that explains it.

| Option | Values | Default | What it does |
| --- | --- | --- | --- |
| `--backend` | `gpu`, `cpu` | `gpu` | Picks the renderer backend ([browser and memory](#browser-and-memory)) |
| `--memory` | integer MiB, 32 up to half of RAM, at most 4096 | 192 | Sets the render target budget ([browser and memory](#browser-and-memory)) |
| `--browser` | absolute path | Chrome | Names another Chromium executable. Optional for a standard Google Chrome install |
| `--assets` | absolute folder | none | Folder of GLB files ([assets](#assets)) |
| `--max-asset-bytes` | 1048576 to 268435456 | 64 MiB | Limit on one GLB and on the assets of one call ([assets](#assets)) |
| `--packs` | absolute folder, or `none` | `~/.crucible/packs` | Folder of data-only [packs](packs.md) |
| `--jobs` | absolute folder | none | Folder for render jobs and exports ([jobs, caches and audio](#jobs-caches-and-audio)) |
| `--audio` | absolute folder | none | Scores that video jobs may use |
| `--ffmpeg` | absolute path | found on the path | Names the encoder for video jobs |
| `--warm-preview` | `on`, `off` | `off` | Starts Chrome with the server ([startup and schemas](#startup-and-schemas)) |
| `--branches`, `--relations`, `--findings` | `on`, `off` | `on` | Hides a feature from the tools ([startup and schemas](#startup-and-schemas)) |
| `--schema-compat` | `auto`, `off`, `gemini`, `openai-strict`, `vscode` | `auto` | Adapts `tools/list` schemas to a client |
| `--tools` | a preset or a comma-separated list | all 26 tools | Lists only the chosen tools ([tool presets](#tool-presets)) |
| `--gpu-queue`, `--gpu-queue-wait` | command, 1 to 3600 seconds | off, 600 | Shares the GPU through a queue ([paths and the GPU queue](#paths-and-the-gpu-queue)) |
| `--addons`, `--allow-addon` | absolute folder, package name (up to 16) | none | Allows [third-party addons](addons.md#the-mcp-server-and-addons) |
| `--version`, `--check-update`, `--help` | none | none | Print the version, ask the registry, list options |

### Browser and memory

A value of `--memory` above the maximum is refused at launch with the maximum for the machine, and the range is never less than 384. A scene or frame the budget cannot hold fails the call. The error counts the bytes and names the fix.

| Fact | Detail |
| --- | --- |
| Render targets of a 1920x1080 frame (measured, 4 samples) | About 175 MiB, so 192 fits an empty room and 256 leaves room for textures |
| Largest image job | 3840x2160. A plain scene at 2880x1620 needs `--memory 373`, and textures add to that |
| A frame the budget would shrink | Refused with the `--memory` it needs |
| A frame above this machine's maximum | A reduced frame says so and names what to shrink (textures, geometry, size, HDR or bloom) |
| Scene the budget cannot hold | The error gives fixes the agent can take in that call: set baked textures to 512, use fewer textures, or remove parts |
| Scene still too big | The error names the `--memory` the operator restarts with, or says the machine cannot reach it |
| Who sets it | No tool takes a memory argument, so the budget stays the operator's |

The memory guard of a render job or review follows `--memory`. The job fails when either limit passes. So 384 and below keep the old 512 and 256, and a larger `--memory` raises both. The error names the limit that tripped and, while `--memory` can still go up, the maximum for this machine.

| Limit | Value |
| --- | --- |
| Node process RSS | max(512, memory + 128) MiB |
| Sampled browser heap | max(256, two thirds of memory) MiB |
| Extra for a native path tracer job (`backend: "native"` runs the Cook addon inside Node) | 640 MiB, plus 1 KiB per pixel, plus 2 MiB for each MiB of `--memory` (a headroom choice, not a measurement), capped at 2048 MiB plus the same share of `--memory` |

### Assets

`--assets` selects an absolute directory of GLB files. The catalog reads regular files directly inside it. `scene_capabilities` reports every number under `assets`, and all limits live in `src/agent-asset-limits.js`.

| Limit | Value |
| --- | --- |
| One GLB, and the assets of one call and scene | 64 MiB, set with `--max-asset-bytes` from 1048576 (1 MiB) to 268435456 (256 MiB) |
| Files in the catalog | 256 GLB, BVH, HDR and CUBE files. Images have their own cap, and `.md`, `.txt` and `.json` files are not counted |
| One catalog file | 64 MiB |
| Different assets in one scene | 32, so unused files only count against the 256 |
| One call that places several assets, motion sources and sequence frames | 64 MiB together (`maxCombinedBytes`), counting grid files (`.67vg`) and look files |
| Decoding | 1,000,000 vertices, 4,096 parts and 1,024 joints |

| Fact | Detail |
| --- | --- |
| Why 64 MiB | A local Chrome test lost the preview page from 80 MiB. Raise it only on a machine you control, for large scans such as Poly Haven trees |
| Why below `loadGltf` | Its defaults are 256 MiB and 8,000,000 vertices. The server hands the whole file to the preview page as one base64 string. A larger scene loads through `loadGltf` in code (see [gltf.md](gltf.md)) |
| Limit errors | They list the files or assets they counted. The size error lists the three largest assets with their sizes and suggests `gltf-transform simplify`, `gltf-transform meshopt` or smaller textures |
| Call over the combined cap | It fails with an error that names the limit and the total, and the agent places the rest in later calls |
| Whole scene | A render job loads every unique asset at once, and one asset placed many times counts once. `scene_apply` refuses an add-node that would take the unique assets past the cap, before the page loads anything |
| Scene already over the cap | A render job or review fails with the same message before the preview page is handed over, so the page keeps its scene. Grid files count in the total |
| Order | The server adds up the file sizes first, so a refused call reads no file |

### Catalog behavior and asset formats

Asset IDs bind file contents through SHA-256. The `--assets` folder is looked at again whenever `scene_asset_catalog` is called or a recipe, edit or icon item names a GLB or image sequence. Only names, sizes and modification times are read. So you can copy in a GLB, image or HDRI during the session and place it by name without a restart.

A removed file leaves the list, and a rewritten file is listed under its new ID. An ID already pinned in a scene keeps its bytes check. A changed file fails the read, and the scene needs the new ID. The same count and size limits apply on every look. Installed packs are still checked once per runtime. Catalog imports retain supported textures, skins, morphs and animation clips.

| GLB kind | How it loads | If the optional package is missing |
| --- | --- | --- |
| Draco (`KHR_draco_mesh_compression`, common in Sketchfab and NASA downloads) | The server decodes its meshes when it reads the catalog, with `draco3d`, and the page gets a plain GLB. The 64 MiB limit applies to the decoded file, several times larger than the compressed one. A file whose Draco point or face count differs from its accessors is skipped with both numbers | `scene_asset_catalog` lists the file under `skipped` with advice. Run `npm install draco3d` where the server runs, or re-export without Draco (untick Compression in the glTF export options of your modeling program) |
| KTX2 textures (`KHR_texture_basisu`, written by gltf-transform `optimize` and Sketchfab's optimised exports) | The server validates each image (at most 4096 x 4096 pixels per image and 64 million pixels per file) with the Basis transcoder that `three` ships. The page transcodes to GPU-compressed mips (BC7, ASTC, ETC2 or DXT). It falls back to RGBA8 or PNG only without compression, with shared texture transforms, path tracing, light baking or standalone web export. Unchanged KTX2 textures stay compressed through `scene_export_glb`. The 64 MiB limit applies to the GLB and any transcoded PNG fallback | `scene_asset_catalog` lists the file under `skipped` with advice. Run `npm install three` where the server runs, or re-export the textures as PNG or JPEG |
| Image files beside the GLB (a Kenney kit ships `boat.glb` plus `Textures/colormap.png`) | The catalog reads each relative PNG, JPEG or WebP path from that folder or below, counts it against the 64 MiB file limit and stores it inside the asset, so the asset ID covers the texture bytes. Buffers must still be embedded | A remote or `data:` address, a path that leaves the folder (`..`, an absolute path, a link) and a missing or non-image file are refused with an error that names the GLB and the path |

Poly Haven and similar sites ship a glTF folder (`.gltf`, `.bin` and textures). Bundle it first, with the `.bin` embedded (image files may stay beside the GLB). Then put the result in the catalog directory:

```sh
npx @gltf-transform/cli copy tree_01_1k.gltf tree_01.glb
```

A recipe places a catalog asset with an `asset` node field (see [the scene guide](agent-scene.md#placed-catalog-assets)).

### Asset names

The asset ID is the SHA-256 of the file, so it changes on every re-export. A placement can name the file instead, with `asset: { "name": "sheep_body.glb" }` in `scene_create` and in a `scene_apply` add-node, or `assetName` beside `format` in the `scene_create_asset` recipe. Pass exactly one of `id` and `name`.

The server resolves the name when the call arrives and keeps only the ID. So the scene, its checkpoints and its render jobs stay pinned to the exact file. The name is the one `scene_asset_catalog` lists (`pack/file.glb` for a pack file) and must match exactly. An unknown name is refused with the nearest names, and two GLBs under one name are refused with a request to pass the ID.

### Jobs, caches and audio

`--jobs` selects the absolute folder that holds render jobs and exports (`scene_export_glb`, `scene_export_web`). The server checks it at startup. `--audio` selects an absolute folder of `.wav`, `.mp3`, `.ogg` or `.flac` files that video jobs may use as a score.

| Fact | Detail |
| --- | --- |
| Directory link | A link such as a Windows junction made with `mklink /J` is followed once at startup. The job store then stays inside the real folder it points at |
| Links inside | Never followed, and no tool call can name a path |
| A path that is a file | Stops the server with a message naming `--jobs` |
| No job store | `scene_capabilities` still works. It lists no records and reports `jobs.unavailable` with the reason, and a later call tries the store again |

Two caches live in the user cache folder (`XDG_CACHE_HOME`, else `LOCALAPPDATA` on Windows, else `~/.cache`), never the package or `--assets`.

| Cache | Folder | Override | Limit |
| --- | --- | --- | --- |
| Explosion bakes | `crucible/explosion-bakes` | `CRUCIBLE_BAKE_CACHE`, another absolute folder or `off` to bake in every process | 512 MiB, oldest file first out |
| Chrome shader cache | `crucible/shader-cache` | `CRUCIBLE_SHADER_CACHE`, another absolute folder or `0` or `off` to start Chrome fresh | 256 MiB, a larger cache is dropped |

| Cache | How it works |
| --- | --- |
| Explosion bakes | They keep the frames of an `add-explosion` blast, so only the first process that needs a fuel, seed and velocity setting simulates it (about 5 seconds for 72 frames of 32^3). Later processes read the file, and the frames are the same bytes as a fresh bake. A file is used only when its length and SHA-256 check out and its name matches the solver version and bake settings. Otherwise it is baked again |
| Shader cache | It keeps Chrome's compiled GPU shaders between runs (GPU backend only), so a heavy shader such as a volume composite skips its driver compile in a new process. On the measured machine a box volume's first `scene_create` fell from 4.9 s to 0.8 s, and a grid volume's from 2.9 s to 0.7 s |
| Shader cache contents | Only Chrome's `GPUCache` folder, a few MB, never cookies, history, storage or the rest of the browser profile |
| Shader cache safety | Each server process runs Chrome on its own temporary profile. It copies the cache in before the start and back after Chrome closes (written beside the old one, then renamed into place), so two servers never share a locked profile. A cache another process is saving is skipped, not waited for |
| Shader cache keys | Chrome keys the entries by its version and the graphics driver, so an update or a new driver only means one slow compile again |
| Deadline with a grid volume | A `scene_create` whose recipe has a `grid` local volume, or a `scene_apply` with `add-explosion`, may run 60 seconds instead of 30. The first draw compiles the volume composite shader, which took 5 s warm, 15 s after idle and 23 to 32 s on a loaded GPU before the cache. A call that bakes keeps its own longer limit, and a plain call stops at 30 seconds |

### Startup and schemas

`--warm-preview on` starts Chrome together with the server instead of on the first scene, so the first `scene_create` does not wait for the browser (3.7 to 4.8 s on the measured machine). It is off by default, because a client that only lists tools or reads capabilities never needs a browser. `crucible agent` turns it on, since Chrome then starts while the model writes its first answer. A failed start is not reported there, and the first scene call starts the browser again and reports it.

`--branches`, `--relations` and `--findings` each take `on` or `off`. `off` hides that feature from the tools: the `branch` field from `scene_apply`, the `relations` field from node records, and the findings from `scene_look`. They exist for benchmark control arms, and any other value stops the server at startup.

`--schema-compat` normalizes the `tools/list` schemas for Gemini and OpenAI strict function-calling validators and for VS Code, whose validator is plain Ajv with its draft-07 default. Zod still validates calls strictly at runtime.

| Mode | Effect |
| --- | --- |
| `auto` | Picks the mode from the client name (`Visual Studio Code` gets `vscode`) and keeps default and Claude Code schemas byte-identical |
| `vscode` | Drops the `$schema` meta-schema line and writes fixed-length tuples as draft-07 `items` with `minItems` and `maxItems`, so every input schema compiles and the client checks arguments before they reach the server |
| `gemini`, `openai-strict` | Normalize the schemas for those validators |
| `off` | Leaves the schemas as they are |

### Setup check

Run `npx crucible doctor [--fix] [--client <name>] [--tools <preset>] [--json]` to check Node.js and Chrome or Chromium. It also runs a live MCP stdio handshake probe and reads the last recorded MCP runtime status or error. It checks configured folders and `--memory`, skills, active AI provider credential readiness, and Crucible updates. It also checks all documented MCP harness configs (Claude Code, Claude Desktop, Cursor, VS Code, Codex CLI, Gemini CLI, Antigravity, Cline, Zed, plus the Claude Code plugin) and the optional packages (`draco3d`, `three`, `@codepawlhq/cook`). `--fix` creates folders and repairs or registers MCP configs with a `.bak` backup, and `--tools core` configures a token-saving MCP preset.

When setup has `warn`-level issues (`CPU_BACKEND`, `LOW_MEMORY`, `SKILLS_OUT_OF_SYNC`, or runtime `SOFTWARE_WEBGL_FALLBACK`), the server attaches one-shot `setupWarnings` to the first non-error tool result. For `SOFTWARE_WEBGL_FALLBACK` it does so immediately. Full details, with the optional `info` items (`ASSETS_UNCONFIGURED`, `JOBS_UNCONFIGURED`, `NATIVE_COOK_UNAVAILABLE`), sit under `scene_capabilities` `topic: "setupHealth"`. For code-first `CrucibleRenderer` setups, `installDevSceneHints(renderer)` from `@codepawlhq/crucible/addons/dev-scene-hints` emits structured dev health hints for unlit, coplanar, or floating geometry.

### Tool presets

`--tools` takes a preset name or a comma-separated list of tool names and presets, and the server lists and serves only those. Every tool schema is sent to the model on each turn, and the render job tools alone are about 10 KB of schema. A preset saves that cost.

| Preset | Tools | Adds |
| --- | --- | --- |
| `core` | 15 | Authoring, look and asset tools |
| `modeling` | 19 | `mesh_stack`, `scene_walkmap`, `scene_fit_look`, `scene_release_checkpoint` |
| `export` | 21 | `scene_export_glb`, `scene_export_web` |
| `render` | 24 | The `scene_render_*` job tools |
| `full` | 26 | Everything, the default |

| Rule | Detail |
| --- | --- |
| Combine | A preset with extra tools, such as `--tools core,scene_export_glb` |
| Required | Custom lists must include `scene_capabilities`, because the other tools point to it for their fields |
| Unknown name | Stops the server at startup with the list of valid names and presets |
| Hidden tools | The server instructions name only the listed tools, and a call to a hidden tool is refused as not found |

### Paths and the GPU queue

The server checks `--browser`, `--assets`, `--packs`, `--audio`, `--ffmpeg` and `--jobs` before it serves. A relative path, a missing executable or a bad flag value prints the reason and exits with code 1.

`--gpu-queue` shares the GPU through a queue you already run, such as a script that starts a command once the card has room. Pass an absolute executable path, or a JSON array such as `["bash","/path/to/gpu-lock.sh"]`. A script path Windows cannot start directly (`.cmd`, `.bat`, `.ps1`, `.sh`) is refused at launch with the array form to pass. The server runs that command once for each unit of GPU work, with a small program appended, and waits until the command starts it. The wrapper must pass its standard input through, because the program holds the card until the server closes its input. A wrapper that does not frees the card at once, and the server prints one line to stderr.

| Work | Weight |
| --- | --- |
| `scene_look` and `scene_review` | `light` |
| Render jobs, and scene creates or edits that bake light | `heavy` |
| `scene_ask_user` frames, the exports (`scene_export_glb`, `scene_export_web`) and the inspect tools | No queue |

| Rule | Detail |
| --- | --- |
| Weight | It reaches the command as the environment variable `CRUCIBLE_GPU_WEIGHT`, so a wrapper can map it to its own setting |
| Look during a render job | A look or review joins the hold the server already has for a render job, so it never queues against itself. A look that arrives while a job still waits for the card asks the queue for a light hold of its own |
| Job state | A render job waits as `queued`, and its elapsed deadline starts only when the queue grants the card |
| Release | Cancelling a job, or a failed or cancelled call, gives the card back. The server holds it only while it renders, never while an agent is editing |
| Wait | `--gpu-queue-wait <1..3600>` bounds it (default 600 seconds), and a call that waits longer fails with an error naming it |
| Safety | No tool argument can name a command, and no shell reads the value. Without `--gpu-queue` nothing changes |

### Addons

`--addons` selects an absolute folder that holds `node_modules`. Each `--allow-addon <package name>` (repeat it, at most 16 times) allows one addon package from it ([third-party addons](addons.md#the-mcp-server-and-addons)). Only these two options choose addons, at startup, and a tool call cannot load, name or change one.

The server skips an addon with a one-line reason on stderr and keeps running. This happens when the addon is not installed there, fails the addon contract, or does not allow the running Crucible version. It also happens when the addon declares an entry file above 2 MiB or resolves to a real path outside the folder. A kind it did not declare has the same result.

`scene_capabilities` topic `addons` lists the loaded and skipped addons and the kinds each registered. A recipe may then use a registered controller or camera kind in `game.player.controller` and `game.camera`. The error for an unknown name lists the available ones.

### Process behavior

The process runs below normal priority to reduce interference with other work. Stdout contains only MCP protocol messages, while errors go to stderr. Closing stdin or sending `SIGINT` or `SIGTERM` closes the runtime. It cancels a pending `scene_ask_user` (the page server and its timer end at once), gives back the job store lock and releases its browser resources. A browser that failed to launch does not stay failed, because the next call tries again. A retry finishes a `scene_render_release` that failed halfway, and the next server start removes what it left.

## Other clients and models

Every recorded agent run used Claude Code. This table says what was tried elsewhere on 2026-10-31 and what was not.

| Client or check | Result |
|---|---|
| Official MCP SDK client over stdio (`npm run smoke:mcp-package`) | Passes. |
| MCP Inspector CLI 2.13.0 (`npm run smoke:mcp-clients`) | Passes, 2026-11-03, Windows, `--backend cpu`. Lists all 26 tools through `tools/list` in 7 s. `tools/call` of `scene_create` with the lamp recipe succeeds in 10 s. The CLI starts a new server for every command and the scene lives in the server, so it cannot follow with `scene_look`. That call fails with "No scene is active" and returns no image. The preview image is not testable through this CLI. |
| Official MCP Python SDK 2.3.0 (`npm run smoke:mcp-clients`) | Passes, 2026-11-03, Windows, `--backend cpu`. Initialize, `tools/list` (22 tools), `scene_create` and `scene_look` in one session. `scene_look` returns a 20480 byte PNG. 11 s including the first `uv` download. |
| JSON Schema 2020-12 validator with strict mode (Ajv 8), run in `npm test` | Every tool input schema compiles. |
| Tool names and descriptions | Names are 9 to 24 characters from `[a-z_]`, within the 64-character limit OpenAI, Gemini and Anthropic share. No description is over 1024 characters. |
| Cursor, Gemini CLI, Claude Desktop, VS Code, any OpenAI or Gemini model | Not run. No account or client was available. Configure them with the same `command` and `args` as above, which is unverified. |
| Install by `npm install crucible@npm:@codepawlhq/crucible`, then `npx crucible-mcp`, or `npx --package @codepawlhq/crucible crucible-mcp`, or the absolute path to `bin/crucible-mcp.mjs` | All four start and report the version. |

Known gaps, checked by `npm run check:tool-schemas`:

| Client | Gap |
| --- | --- |
| Draft-07 validators | The schemas declare JSON Schema 2020-12, the MCP default. Ajv in its default draft-07 mode throws on `$schema`, and then on `prefixItems`, which is how fixed-length vectors are written |
| OpenAI `strict: true` function tools | They would reject the schemas. Most properties are optional, objects do not set `additionalProperties: false`, and `oneOf`, `prefixItems` and `propertyNames` are outside the documented subset. A client that sends MCP tools as non-strict functions is unaffected |
| Gemini function declarations | They document a smaller keyword subset than we use (`const`, `oneOf`, `$ref`, `exclusiveMinimum`). Open-ended records (`select` rules, material graphs, relations) are schemas with no `type`. A converter needs to inline `$ref` and drop or rewrite those keywords |
| Weaker or non-Anthropic models | Whether they find the tools is unmeasured. The agent-modeling suite ran only on Claude Sonnet and Haiku |

## Workflow

1. Call `scene_capabilities` for the topic index, then again with `topic` for the detail you need (limits, field lists).
2. Call `scene_create` with a [scene recipe](agent-scene.md#recipe-contract).
3. Call `scene_inspect` to read node IDs, bounds, counts, and the current revision.
4. Call `scene_checkpoint` before an experiment.
5. Call `scene_apply` with a small batch and the current `expectedRevision`.
6. Call `scene_look` to assess the rendered image.
7. Call `scene_restore` with the current revision if the experiment fails.
8. Call `scene_release_checkpoint` when you no longer need the saved state.
9. To try variants, call `scene_apply` once per variant with a `branch` name (the scene stays as it is). Compare them with one `scene_review` that has a `branch` per shot, then call `scene_restore` with the winning `branch`.
10. Call `scene_export_recipe` to retain the canonical recipe.
11. Call `scene_dispose` to release the scene before creating another one.

| Call | Returns |
| --- | --- |
| `scene_create` | The session ID, current revision, inspection, and render status |
| `scene_apply`, `scene_restore` | The same without the inspection, so an edit answer stays small. Call `scene_inspect` to read the nodes. Success includes `committed: true`, the new revision, and `renderSucceeded` |
| `scene_checkpoint` | A checkpoint UUID scoped to its session UUID. A restore increments revision and keeps the checkpoint available |
| `scene_restore` with `revision` | Undoes the last edits without a checkpoint. The session keeps the 4 revisions before the current one (every `scene_apply` and `scene_restore` leaves one) and drops the oldest first. An unknown or dropped revision fails with the revisions still kept. The restore is itself a revision, so it can be undone the same way |
| Stale revision or invalid command | An error, without publishing partial edits. SDK validation rejects unknown tool fields before dispatch. Backend errors return `isError: true` with a readable message |
| Render fails after the edit commits | The response keeps that revision and has `renderSucceeded: false` and `renderError`. Its render metadata describes the last successful render, not a new frame. Inspect or export the recipe before retrying. Context loss still permits recipe inspection, export, and disposal |

## Tools

| Tool | Arguments | Result |
| --- | --- | --- |
| `scene_capabilities` | `topic` (optional, a name or a list of up to 8. In a list, unknown names come back in `unknown` with suggestions beside the answers of the valid ones. A bare geometry or op name that belongs to one topic, such as `cylinder`, is answered as `geometries.cylinder`) | A short index of topics. With a topic, its limits and fields (`motion`, `environment`, `materialFields`, `meshEdit` (each op with its arguments as `name:type`, `?` for optional, and the face, edge and vertex rules once), `meshEdit.<op>` (every field with its notes), `physics`, `jobs`, `examples` and more). `examples.<tool>` is a complete call for `scene_create`, `scene_apply`, `scene_create_asset` or `scene_render_submit` |
| `scene_create` | `recipe` | Session ID, revision, inspection, and render status |
| `scene_asset_catalog` | None | Configured catalog and content-bound GLB, image, `.hdr` (kind `environment`) and `.cube` (kind `look`) IDs. An ID goes in `environment.hdri` or `environment.look`, see [agent-look](agent-look.md#catalog-hdris-and-looks). Catalog notes are below the table |
| `scene_create_asset` | `recipe` using `crucible.asset`, optional `checkMesh: true` | Imported scene ID, revision, inspection and render status. With `checkMesh`, also `assetWarnings` |
| `scene_inspect` | `sessionId`, optional `ids`, `limit`, `includeBounds`, `measure` {since 0.28.0}, `profile`, `profileFrames` | Compact node records and revision. `profile: true` adds ms per frame, draw calls, triangles, texture bytes and the heaviest nodes |
| `scene_apply` | `sessionId`, `expectedRevision`, `operations` | Updated revision, render status, results and diff |
| `scene_walkmap` | `sessionId` or `assetId` (query a big catalog GLB), `min`, `max`, optional `cellSize`, `clearance`, `keepOut`, `streetY`, `includeCells` | Grid rows of `.` walkable, `x` blocked and `#` no surface, with counts. Ground height and headroom per cell with `includeCells`. See [scene-query.md](scene-query.md) |
| `mesh_inspect` | `sessionId`, optional `geometries` (up to 16 IDs) | Per geometry: polygon counts, face sizes, parts, face tags, bounds and lint problems with fixes |
| `mesh_edit` | `sessionId`, `expectedRevision`, `geometry`, `edits`, optional `replace` | Updated revision, render status and the mesh report with per-edit results |
| `mesh_stack` | `sessionId`, `expectedRevision`, `geometry`, optional `stack`, `apply` | Updated revision, render status and the mesh report with per-node results |
| `scene_look` | `sessionId`, optional `width`, `height`, `motionTime`, `labels`, `view` {since 0.22.0} | PNG image and metadata |
| `scene_ask_user` | `sessionId`, optional `prompt`, `maxMarks`, `timeoutSeconds`, `motionTime`, `reviewFile` | Opens the view in the browser, waits for Send, returns numbered marks with `partId`, `point`, `normal`, `note`, the camera and the marked PNG. With `reviewFile` it reads the marks a [review page](#review-link) saved instead (no browser, no image) |
| `scene_fit_look` | `sessionId`, `shots`, `regions`, `free`, optional `maxIterations`, `width`, `height` | `scene_apply` operations that carry the fitted look, error per region before and after, iteration history, and the new revision. See [fit the look to references](https://crucible.codepawl.com/agent-fit-look.md) |
| `scene_review` | `sessionId`, `expectedRevision`, `shots` (each with an optional `branch`) or `wedge`, optional `width`, `height`, `labels`, `response_format` | Labeled PNG grid and metadata from an isolated snapshot |
| `scene_checkpoint` | `sessionId` | Checkpoint ID, session ID, and revision |
| `scene_restore` | `sessionId`, `expectedRevision`, and a `checkpointId`, a `revision` or a `branch` | Updated revision and render status |
| `scene_release_checkpoint` | `sessionId`, `checkpointId` | Release confirmation |
| `scene_export_recipe` | `sessionId` | Canonical recipe and revision |
| `scene_export_glb` | `sessionId`, optional `clip` (index or name), `motionTime`, `maxTextureSize`, `format` (`glb`, `obj`, `stl`, `ply`, `3mf`) {since 0.28.0}, `unit`, `up`, `nodes` {since 0.28.0} | A GLB file under `<jobs>/exports/` with a server-chosen name: path, bytes, SHA-256. See [GLB export](export-glb.md) |
| `scene_export_web` | `sessionId`, optional `title`, `review` | A static web build folder under `<jobs>/exports/`: path of `index.html`, file count, bytes. Needs a `game` set with `set-game`, unless `review` is true. See [Game](game.md) and [Review link](#review-link) |
| `scene_dispose` | `sessionId` | Disposal confirmation |
| `scene_render_submit` | `sessionId`, `expectedRevision`, `settings` | Snapshot job ID and queued record |
| `scene_render_status` | `jobId`, optional `response_format` | State and durable frame progress |
| `scene_render_cancel` | `jobId` | Cancellation acknowledgement |
| `scene_render_result` | `jobId`, optional `response_format` | Completed output paths and metrics. `response_format: "detailed"` adds the SHA-256 of each file |
| `scene_render_release` | `jobId` | Confirmation that owned job files were removed |

| Catalog note | Detail |
| --- | --- |
| Files over a limit | An `.hdr` over 8 MiB, a `.cube` over 4 MiB, or an image over 1024 pixels a side or 64 MiB decoded (read from its header) is left out and listed with a reason in `skipped`, so the other IDs still list |
| Missing image | A GLB whose image is missing next to it is skipped the same way, and the reason says which file to copy |
| Image sequences | A folder of more than 256 consecutively numbered images is listed once under `sequences` (`name` such as `frame_####.png`, `first`, `last`, `frames`, `width`, `height`) |
| Use in a material | A `map.sequence` names that entry with `catalog` instead of listing the frame IDs, see [agent-scene](agent-scene.md#image-sequence-maps) |

`sessionId` is the scene ID. `scene_create` and `scene_create_asset` return it, and every scene tool takes it. It is optional, and a call that leaves it out means the last used scene. The server rejects an ID that names no open scene (an invented one, one from a disposed scene, or an evicted one) and lists the open IDs. Acting on a scene the caller did not name could edit the wrong one.

### Scenes and checkpoints in a server

One server keeps up to 4 scenes open, within 96 MiB of resident geometry together. Each scene keeps up to 16 checkpoints.

| Fact | Detail |
| --- | --- |
| What counts toward 96 MiB | The geometry every open scene holds (including its revision history and checkpoints) plus the new one. An imported GLB counts its vertex, index and morph target buffers, and so does each GLB a scene places (once, however many times). Textures stay outside the cap, under the `--memory` budget |
| Reaching the cap | A few large scenes (terrain, vegetation, imported models) can fill it before the fourth opens. Small scenes reach 4 |
| Eviction | A create past either cap closes the least recently used scenes until both hold. The result lists them under `evictedSessions` with `evictionReason`, which names the cap and the MiB involved. A later call with that ID fails with an `evicted` error that repeats the reason, so save a scene with `scene_export_recipe` first |
| Preview renderer | Only one scene holds it at a time, so a call on another scene rebuilds it first. Finish a batch of calls on one scene before switching |
| Checkpoints | `scene_checkpoint` returns `checkpointId`. Past the limit the oldest is evicted and listed under `evictedCheckpointIds`. A `checkpointId` belongs to the scene that returned it |
| Render jobs | A job stays tied to the scene it was submitted for. While a job runs the preview renderer is leased, so `scene_create`, edits and disposal wait for it |

### Review link

A person who is not at the agent's keyboard can mark a scene on a phone. `scene_export_web` with `review: true` needs no game. It renders the current view and writes `index.html` and `frame.png` under `<jobs>/exports/`, in the same folder and with the same newest-four retention as game builds. Host the folder on any static server or send it as is.

The reviewer taps the picture to drop a pin (up to 16), writes a note for each, and presses Save file or Copy. Two fingers zoom and move the picture and never drop a pin. The page is a still, so it does not orbit.

Pass the text of the saved file to `scene_ask_user` as `reviewFile` (at most 16 KiB). The answer has the same fields as a local call (`marks` with `partId`, `point`, `normal`, `note`, and the camera in `result.view`), without the marked PNG.

| Rule | Detail |
| --- | --- |
| Camera | The server keeps the camera of the last 8 review exports in memory. The file carries only the marks and cannot choose the camera the rays start from |
| Read once | A second read of the same file, a file from an earlier server run, from an export dropped after 8 newer ones or disposed with its scene, or for another scene, is refused with a message that says to export again |
| Trust | A review file proves nothing about who made it. The review ID is written into the exported page, so anyone who can read that folder, a model with file access included, can write a valid file. Unlike the inline view's nonce, which the model never sees, treat its marks as notes from whoever had the page |

### Tool errors

Every error an agent can reach names what failed and what to do next. `tests/tool-errors.test.js` walks the triggers and fails on a message with no next action.

| Case | What the agent gets |
| --- | --- |
| A JavaScript engine fault (a `TypeError` such as reading a field of `undefined`, from a bug in the server) | One advice message (check the scene with `scene_inspect`, retry once, leave out the optional field, report the tool). The detail goes to the server's stderr |
| A failed `scene_create` or `scene_create_asset` | "No scene was created ... call scene_create again", so it retries instead of calling `mesh_inspect` on nothing |
| `scene_inspect` on an imported asset | A source-node ID (`node-40`) works when the node holds exactly one part. With several, the error names the parts |
| `set-node` or `set-material` fields wrapped in a `node` or `material` key | `scene_apply` names the fix |

`tests/agent-preview-modules.test.js` walks every preview path (look, labels, review, snapshot, frame, GLB export, branches, mesh reports) in a fresh process where the on-demand scene modules start unloaded.

### Tool cost and diagnostics

Every tool schema is read on every turn. `node scripts/measure-tool-cost.mjs` reports the bytes and estimated tokens of each schema and of each typical result, and its last line is the current total. `npm run tool-cost` fails a pull request when one grows past its allowance against the base branch (`bench/tool-cost/README.md`). `bench/tool-cost-ceilings.json` holds the ceiling it may not pass.

To save space, a mesh geometry's `edits` and `stack` in a recipe, and `motion` in `scene_apply` and asset recipes, are advertised as plain objects. The full field list is in `mesh_edit`, `mesh_stack` and `scene_create`. The backend still validates every field and names the valid choices when one is wrong. A small mesh change is far cheaper as `mesh_edit` (187 bytes in the measured case) than as a whole recipe rewrite (1,254 bytes with the dispose).

`mesh_inspect` lint adds warnings for `intersecting-parts`, `self-intersection`, `thin-wall`, `floating-part` and `asymmetric`. They never set `ok` to false, run within face budgets, and list any check they skipped in `skippedChecks`.

`scene_inspect` returns a `diagnostics` list only when there is something to say. Each item has `kind`, `severity`, `target`, `message` and `fix`.

| Kind | Meaning |
| --- | --- |
| Ignored material fields, blended transmission, unused materials or geometries | Plain findings |
| `reflection-skipped` | Smooth metal keeps only the sky reflection because the automatic object probes were skipped (over 200000 triangles, or too many reflective or other parts). The message names the count and the limit. The fix is fewer triangles or `environment.objectReflections` false, and `scene_apply` carries it too |
| Imported assets | The decoder's not-drawn features, rigs with no joints or no skin, and assets with no clips |
| `unsupported-part` | A part hangs off what it rests on, such as a building with half its footprint past the edge of a rock. It also appears through `scene_apply` and `scene_review`. The warning names the part, the support and the unsupported share, and fires when under 70 percent of the footprint is held up |

How the `unsupported-part` check works:

| Fact | Detail |
| --- | --- |
| Method | It casts 16 rays up from a grid over the part's footprint, at its lowest point. A ray is held up when another part has a surface within 2 cm of that point, or inside the part's own height (a building sunk into terrain) |
| Stays quiet for | A part with nothing under it at all (hovering on purpose), a part whose supports all sit inside its own footprint (a roof over walls, a table top on one pedestal), the lowest parts of the scene (they rest on the floor), animated, simulated and particle nodes, clouds and blended or additive parts |
| Budget | It checks the 64 largest footprints, skips parts under 10 cm wide and skips scenes over 400,000 triangles |
| Code | `src/unsupported-part.js`, loaded on demand, reading the parts as drawn at the rest pose |

#### Measure queries

`scene_inspect` takes a `measure` query {since 0.28.0} that answers in metres from the authored pose. A rotated or parented part is read along its own axes instead of from raw world bounds. Add `unit` (`m`, `cm`, `mm`, `in` or `ft`) to get the same lengths again under `converted`. With `unit`, `converted` squares or cubes the factor (`cm2`, `mm3`) and carries the rounding of the converted value.

| Query | Answer |
| --- | --- |
| `{ "kind": "distance", "from": "left", "to": "right" }` | `centreDistance` and `surfaceGap`. Each end is a node ID or a point `[x, y, z]`. The gap is 0 when the surfaces cross, else the exact closest approach, found with a bounding box hierarchy that drops far pairs (two 90000 vertex spheres take about 0.3 s). `gapExact` is false only when a pair of very large parts uses up the budget of 2 million triangle pairs, and the gap may then read high. A part inside another reports its distance to the inner surface. A node without geometry, such as a group, has no size |
| `{ "kind": "angle", "points": [a, b, c] }` | The angle at `b` in degrees |
| `{ "kind": "size", "node": "plank" }` | `width` (x), `height` (y) and `depth` (z) with the node's own rotation and every parent's scale applied, plus its world `centre` and `axes` |
| `{ "kind": "edge", "node": "plank", "edge": [[0, 0, 0], [2, 0, 0]] }` | `length: 2` with `vertices: [5, 11]`, the two snapped `positions` and `snapDistances: [0.004, 0]`. Each end is a vertex number or a world point that snaps to the nearest vertex, and a far-off point shows in its `snapDistances` entry. Pass the numbers back as `edge: [5, 11]` |
| `edges: [[a, b], [c, d]]` (up to 1000) | The total, `lengths` and an `edges` list with the same fields for each |
| `{ "kind": "area", "node": "plank", "side": "+y" }` | `area: 6` for the triangles whose world normal is within 45 degrees of that axis (`+x`, `-x`, `+y`, `-y`, `+z` or `-z`), with `faces: 2` the count and `triangles: [8, 9]` their numbers when there are at most 64. A triangle at exactly 45 degrees counts for both sides |
| `{ "kind": "area", "node": "plank", "faces": [8, 9] }` | The area of only those triangles (up to 100000, each number once). `side` and `faces` together are refused, and `area` alone gives the whole node |
| `{ "kind": "volume", "node": "plank" }` | The `volume` in cubic metres of a closed mesh. An open mesh is refused with the count of open edges. Overlapping shells in one node add up |

The `edge`, `area` and `volume` kinds read the surface of one mesh node with its pose and every parent scale applied. So a stretched or rotated part still answers right, and you never need to know a mesh index. A group or a missing node is refused with a pointer to `scene_inspect`, which lists node IDs.

Vertex and triangle numbers are those of the final mesh after its operation stack. Every value is for the authored pose, not the animated one. A number outside the mesh is refused with the valid range. A shared inner face counts in `area`.

On a `floorPlan` node, `area` also lists `rooms: [{ room, area }]`. Each is the floor inside the walls of one closed room in square metres, from the room outline scaled by the node pose. A room has no holes, and a room walled inside another is its own entry. The code lives in `src/agent-measure.js` (distance, angle, size) and `src/agent-measure-surface.js` (edge, area, volume), and both load on demand.

#### Look size and diagnostics

`scene_look` honours `width` and `height` up to 1024 each. The one cap on top of that is the 1 MiB response budget for the PNG, counted in bytes. A calm scene keeps its whole size, and a busy picture (hatching, line art, planks, bricks, emissive text) may not. 

When a picture encodes over the budget, the preview renders again at the scale that should fit (at most 0.9, at least 0.5 of the size, with the aspect kept), up to four times. It fails only when the smallest step still does not fit. Every look says what happened in `size`: `{ requested: { width, height }, returned: { width, height }, capped, maximumBytes }`. When `capped` is true, `returnedWidth`, `returnedHeight` and a `note` name the smaller size too, and asking for that size or smaller skips the retry.

`scene_look` also returns a `diagnostics` list next to the picture, so an agent can check a frame without reading it. The findings carry the part names and the numbers in fields. Each list is capped at 8 parts per finding and 8 findings per kind, with `nodeCount` or `droppedCount` saying how many were left out.

| kind | fields | meaning |
| --- | --- | --- |
| `floating-node` | `nodes`, `gapMeters`, `nearest` | The part is more than 2 cm from every other part and from the floor level (the lowest point of the scene). `nearest` is the closest part or `floor`. |
| `intersecting-nodes` | `nodes`, `penetrationMeters` | The bounds of two parts overlap by 2 cm or more on every axis. Bounds are axis aligned, so a rotated part can report an overlap its surface does not have, and a part sunk into a small ground is reported too. A pair is skipped when one box covers the other's footprint and is 20 times its volume and 10 times its longest side (a terrain, room or bowl whose bounds enclose what rests in it). |
| `part-outside-frame` | `nodes`, `outsideCount`, `partCount` | Parts whose bounding sphere is outside the camera frustum or behind the camera. When more than half are outside, `subject-out-of-frame` is returned with the same fields instead. `scene_look` and the first frame of a path traced job report `part-outside-frame` and the two placement kinds. Raster render jobs do not (they would repeat for every frame of a moving scene) and keep one `subject-out-of-frame` entry however the count changes. |
| `texture-missing` | `nodes`, `field`, `material` | A material names a texture the renderer cannot draw: its `map`, `normalMap`, `metallicRoughnessMap`, `emissiveMap`, `occlusionMap`, `aovMap` or `transmissionMap` has no image, an image of no size, or fewer pixel bytes than its size needs. The parts draw flat where the texture should be. Parts that share a material are one finding. A catalog image that is absent already fails `scene_create` with an error, so this finding covers a scene whose image went missing after it was built. `scene_look`, raster jobs and path traced jobs all report it, and `coplanar-overlap` too. |
| `coplanar-overlap` | `nodes`, `parts`, `area` or `reason` | Z-fighting: two parts draw the same plane (`area` in square metres), or the draw-time ranking could not settle a part (`reason`: `rank-overflow`, `double-sided-gap`, `unchecked` or `collapsed-node`). A scene by default ranks flush faces, so `scene_look` reports only what the ranking left over. A scene with `environment.resolveCoplanar: false` gets the pairs. The check is bounded by a work budget and says when it ran out. |
| `exposure-clipped`, `exposure-black` | `whitePercent`, `blackPercent`, and `lights` on a clipped frame | Share of a 64 by 64 copy of the frame that is clipped to white (35 percent or more) or black (98 percent or more) after tone mapping. A clipped frame also lists its three strongest lights (`{ field, intensity }`, such as `environment.pointLights[1].intensity`), and its fix names the strongest, so an over-exposed light can be found without opening the image. |

The checks run on part bounds, material fields and that small copy of the frame, so they cost almost nothing. None of them reads an object ID pass. Parts are named from the scene itself, so the findings are identical on the cpu and gpu backends. Scenes of over 256 parts get no floating or intersection findings. `src/frame-checks.js` holds them.

The object ID, depth and normal passes exist in every raster render job (`settings.passes`). A path traced job (`renderer.type` `pathTracer`) writes the lit image only. It has no passes, and `passes` is refused with a message that says so. Its `metrics.diagnostics` carries the part findings of its first frame. It adds one `findings-unavailable` entry (severity `info`) that says why exposure findings and passes are missing there.

So check exposure with `scene_look` or a raster job before tracing. On a daylit interior the traced frame is about 1 to 2 stops brighter than the raster one. The measured table is in `docs/path-tracer.md`, Exposure. Lower the exposure for the trace.

### Recipe basics

The recipe uses `format: 'crucible.scene'` and `schemaVersion: 1`.

| Topic | Detail |
| --- | --- |
| Primitive sizes | They come from the node scale. A `box` is a unit cube, and `cylinder` and `sphere` have radius 1, so scale x and z (cylinder) or scale (sphere) is the radius, never the diameter |
| Hex prism | A 6-segment cylinder has its corners on X (2 x scale apart) and its flats on Z (1.732 x scale apart). For a hex part W wide across the flats, scale x and z by W / 1.732 |
| Geometry types | `box`, `cylinder`, `sphere`, `torus`, `lathe`, `extrude`, `tube`, `curve`, `sdf`, `text`, `grid`, `terrain`, and `mesh` |
| `curve` and `text` fields | `scene_capabilities` (`curveText.details`) lists them, so they are not repeated in every tool schema. Text uses the bundled font only, and the MCP accepts no font file or URL |
| `mesh` | It starts from one of the others as `base` and replays an edit log, see [mesh.md](mesh.md). Geometry fields stay flat inside each geometry record |
| Set operations | `set-node`, `set-material` or `set-camera`, with fields directly on each command. `set-node` can rebind a mesh to another geometry and material pair |
| Motion | `set-motion` accepts a complete motion record or `null` to clear it, or `removeTracks` selectors to drop some tracks. Release `0.8.0` also supports imported source-node motion, and imported clip sampling stays available through `set-animation` |
| Seeking | `scene_look` can seek procedural `motionTime` without changing revisions. Omission preserves the last preview pose, and an explicit `null` restores the authored base pose |

### Asking the person

`scene_ask_user` is for a change the person cannot put in words. It renders the current view, opens it in their default browser on a loopback address under a random path, and waits up to `timeoutSeconds` (default 300, at most 900). The person pins up to 16 points with a note of at most 280 characters each and presses Send. Each mark comes back with its pixel and the `partId`, world `point` and `normal` the pin lands on (all `null` on empty sky). It also has the `distance` from the camera and the part's `material`. The answer also has the `result.view` camera and a PNG with the numbered pins. 

A cancelled or timed-out page returns `outcome` `cancelled` or `timeout` with no marks. Nothing leaves the machine, and the tool takes no code or remote URL.

The page also offers four more mark tools alongside pins, all counting toward the 16 mark limit:

| Tool | What the person does | What comes back |
| --- | --- | --- |
| `lasso` | Draws a closed outline around a region (3 to 64 points, thinned from the pen stroke) and adds a note, so one mark can mean "these parts" | The pin fields plus `kind` `"lasso"`, `points` and `parts` |
| `color` | Picks a target colour and clicks a spot on a rendered part | The hit part, world `point`, `normal`, `distance` and `material` like a pin, plus `kind` `"color"`, `color` (linear RGB `[r, g, b]` from 0 to 1, ready for `set-material`), `hex` (normalized `"#rrggbb"` sRGB) and `note` |
| `view` | Frames a camera view (orbit, pan, zoom and `fov` from 5 to 120 degrees, with the live preview re-rendering as they move) and presses Save view | `kind` `"view"`, `camera` (`{ eye, target, fov }`) and `note`, without altering the scene revision |
| `transform` | Sets Move (`deltaPosition` `[dx, dy, dz]`, `-1000` to `1000`), Rotate (`deltaRotation` `[rx, ry, rz]` degrees, `-360` to `360`) or Scale (`scaleFactor` positive up to `100` as a number or `[sx, sy, sz]`) with at least one non-identity delta, then clicks a part | `partId`, `point`, `normal`, `distance`, `material` (and `materialSharedWith`), `kind` `"transform"`, the deltas and `note` |

A `lasso` mark lists `parts` under the outline, most covered first, each as `{ partId, samples, coverage, material }`.

| Fact | Detail |
| --- | --- |
| Sampling | The server picks a fixed 24 by 24 grid of pixels over the outline's bounding box, keeps the ones inside it (even-odd rule) and runs the same pick as a pin on each |
| `coverage` | The share of those pixels a part holds. Pixels on empty sky count toward no part, so the shares may add up to less than 1 |
| Top-level fields | `pixel`, `partId`, `point`, `normal`, `distance` and `material` are those of the most covered part, taken at the picked pixel nearest the outline's centre |
| Only sky | `parts` is empty and `partId` is `null` |
| Grazing | A part under 0.15 coverage carries `edge: true` and stays listed, because it only grazes the outline |

A pin, `color`, `lasso` or `transform` mark carries `materialSharedWith` when parts outside the mark share its material. It holds those part IDs, sorted, at most 8, plus `materialSharedWithMore` with the count left over. Recolouring that material would change them too, so give the part its own material first.

| Fact | Detail |
| --- | --- |
| Mark tools offered | The local browser page and the inline chat view offer all five (`Pin`, `Lasso`, `Color`, `Save view`, `Transform`). The exported review page takes pins only |
| `motionTime` | 0 to 3600 seconds. It first seeks the scene's authored motion to that time, like `scene_look`, so a film scene can be marked at one moment. The picture shows that moment, the marks resolve with the scene put back at it, and `result.view.motionTime` names it (left out for a scene with no motion) |
| Timeline | When `scene.motion` exists, a scrubber and `time` field (`0` to `3600` seconds, rounded to 3 decimals) let any mark kind carry its own `time`. Spatial marks resolve against the scene pose at each mark's `time` |

#### Inline in chat apps (MCP Apps)

A client that lists the MCP Apps extension (`io.modelcontextprotocol/ui` with the `text/html;profile=mcp-app` mime type in its `initialize` capabilities) gets the same view inside the conversation instead of a browser tab. This follows the MCP Apps spec of 2026-01-26 (SEP-1865). For that client only, the server turns on the resource `ui://crucible/annotate` (one self-contained HTML page of at most 32 KiB, with no remote asset and no script from the model), a `_meta.ui.resourceUri` link on `scene_ask_user`, and the app-only tool `scene_ask_user_submit` (`_meta.ui.visibility` `["app"]`).

1. `scene_ask_user` returns at once with the PNG, `outcome` `pending`, the view size and the limits. It adds a random 128-bit nonce in the result `_meta` only.
2. The page draws the pins and calls `scene_ask_user_submit` with that nonce, the marks and the marked PNG through the host.
3. The page tells the chat the answer, which has the shape of a browser answer (`outcome` `sent`, marks with `partId`, `point`, `normal`, `note`).

| Fact | Detail |
| --- | --- |
| Nonce hidden | It stays out of the content the model reads, because `visibility: ["app"]` is only a hint to the host. A model that could read it could call the submit tool and pass its own marks off as the person's |
| Nonce life | It works once, the server keeps the last 8, and one expires after `timeoutSeconds` (default 300) with an error that says the person did not send in time. Closing the server or disposing the scene drops it, and a failed pick leaves it open for a retry |
| Other clients | They see the same tool list and the same browser flow as before |
| Dependencies | The page speaks the few `ui/` messages it needs itself, so there is no new dependency |
| Tested | With a mock host in a sandboxed iframe. Claude Desktop and VS Code have not been tried |

### Render estimate and report

`scene_render_submit` returns `estimate` beside the job record, so an agent can see what a job costs on this device before it waits for it. `scene_capabilities` topic `jobs` has the one-line summary.

| Field | Meaning |
| --- | --- |
| `seconds`, `framesPerSecond`, `basis` | Estimated job time, render speed, and how the number was reached |
| `peakMemoryMiB` | Node plus browser heap |
| `parts`, `materials`, `textures`, `lights` | The scene numbers it used |
| `triangles` | Every placed node and the geometry of placed assets, vegetation and crowds (the larger of the node list and half the resident vertex count) |

The estimate is a fixed cost model in `scripts/agent-render-estimate.mjs` (`COST_MODEL`), so the same scene and settings always give the same numbers. It has a start-up cost, a scene build cost per triangle, and a per-frame cost from pixels, triangles, lights and passes.

For the path tracer it adds a cost per pixel, sample and bounce (capped by `renderer.maxSeconds`) plus a build cost per triangle. The first GPU path trace in a server process adds about 10 s for its kernel.

The constants were fitted to jobs measured with `node scripts/measure-render-estimate.mjs`, which renders a small, a medium and a large scene and prints estimate against measurement. Run it again after changing the model.

Measured on 2026-11-15 with that script (RTX 3060, small, medium and large scenes, image, video and path trace jobs), the measured time over the estimate was 0.54 to 1.51 across the 10 jobs. The peak memory over the estimate was 0.64 to 1.01, so the estimate stays within a factor of two.

| History and storage | Detail |
| --- | --- |
| `render-history.json` | The runtime keeps the last 16 jobs run from this jobs folder. Each entry holds the model's estimate and the measurement of one finished job, with its kind (raster or path tracer, image or video, backend). The file stays on the machine, and a damaged file counts as no history |
| Correction | Once two jobs of the same kind are there, the estimate is multiplied by the median measured-over-estimated ratio of those jobs, never by more than 4 either way. `basis` says so, including when the time factor hit the 4x limit and when memory had too little history of its own. `modelSeconds` and `modelPeakMemoryMiB` are the numbers before it |
| Cut frames | A job that ran at a smaller size than requested (the memory budget cut the frame) is recorded too, against the model's numbers for the size it ran at. So a server whose default `--memory` always cuts the frame still learns |
| Jobs folder | At most 512 MiB. A submit holds free space for the job's own estimated output (never more than 128 MiB), so small jobs leave room for many more results |
| Folder full | Jobs you already read with `scene_render_result` are released oldest first. If that is not enough, the refusal names the three largest finished jobs and their sizes, to read and free with `scene_render_release` |
| Job writes too much | It stops as failed when the folder has no room for another frame. Its message names the job to release, since its partial output still holds space |

When a job completes, `scene_render_result` has `metrics.report`, one record of what happened:

| Field | Meaning |
| --- | --- |
| `measured` | `seconds`, `peakMemoryMiB`, `frames`, `secondsPerFrame` |
| `estimate`, `secondsRatio` | The estimate it was compared with, and measured over estimated |
| `samplesDrawn`, `samplesRequested`, `noise` | Path trace only. A raster job has no `noise` |
| `fallbacks` | Sentences for everything that ran differently from the request (a frame cut down to fit `--memory`, a backend that fell back, a denoiser that was swapped) |
| `kernelCompile` | `seconds`, `frames`, `note`. Added when a native trace compiled kernels for at least one second across the job. The first trace of each scene variant compiles, the time counts in `seconds` and `secondsRatio`, and the estimate history learns the job without it |
| `noise.relative` | The estimated noise of the frame before any denoiser: the root mean square of each pixel's standard error (from the tracer's variance buffer) over the frame's mean luminance. So 0.03 means a typical pixel is off by 3% of the average brightness. Under 2 samples per pixel, or on a black frame, it is `null` and the verdict says it was not measured |
| `noise.verdict` | From 0.03 up it is `noisy: raise renderer.samples or set renderer.denoise` (only `raise renderer.samples` when a denoiser already ran). Below it, `clean enough`. The line sits between a 4 and a 16 sample trace of one small lit test scene (0.038 and 0.020), so it comes from those numbers, not from a survey of scenes |
| Concise answer | Keeps only `seconds`, `secondsRatio`, `fallbacks`, the `kernelCompile` note and a measured `noise` of it. The detailed answer has the whole record and the raw counters it is built from (`peakNodeBytes`, `peakBrowserHeap`, `elapsedSeconds`) |

Limits of the estimate: it covers a job's own time, not the wait for a busy machine. Memory is the sampled Node RSS plus the browser JS heap, which is a lower bound for GPU memory. Path tracer estimates assume the CPU or GPU backend named in the settings, and a native tracer that cannot run falls back (see `fallbacks`).

### Render budget

`settings.budget` lets a job choose its own renderer and size from what you can spend. Give exactly one of `secondsPerFrame` and `framesPerSecond`.

| Field | Value |
| --- | --- |
| `{ "secondsPerFrame": 2 }` | An offline render. 0.001 to 3600 |
| `{ "framesPerSecond": 30 }` | A realtime preview. 0.01 to 240 |
| `"memoryMiB"` (optional) | A cap on the estimated peak memory, 64 to 65536 |

`width` and `height` stay the largest frame you want, and `renderer` must be left out, because the budget picks it. A job that cannot go through the path tracer (`passes`, `transparent`, `region`, `multilayer`, a `format` other than png) only considers raster.

The runtime estimates these candidates with the cost model above (history correction included), best looking first, and takes the first one that fits:

1. The path tracer at 256, 64 and 16 samples with `denoise: true` (OIDN when its package is installed, else the wavelet filter) at full size on the runtime's backend.
2. The raster renderer at full size, 0.75, 0.5 and 0.25 scale (sides rounded, even for video, at least 64).

| Fact | Detail |
| --- | --- |
| Tier | Each candidate belongs to a quality tier (below), and `picked.tier` says which. The path tracer is `final`, the full size raster frame is `realtime-high` (`realtime` on a runtime without a GPU), and a smaller raster frame is `draft` |
| Raster sizes | Both sides shrink by one factor, so the aspect holds, and the short side stays at least 64 px. A size that repeats the previous candidate is dropped |
| `region` | A job with `region` keeps the full frame, because the region is in full-frame pixels |
| Skipped | A candidate that cannot be estimated is skipped and listed in `skipped` |
| Fits | Its estimated time is at most 85% of the budget, because the estimate is only good to a few tens of percent, and its estimated peak memory is within `memoryMiB` |
| `secondsPerFrame` | The time is the whole job divided by its frames, so startup and scene build count, and a single image can never fit a very small budget |
| `framesPerSecond` | The time is the per-frame cost only. It is a render-speed budget, not `settings.fps` (the video's own rate), and startup and scene build (`estimate.fixedSeconds`) are reported in `warnings` instead |
| `--memory` cap | It can still shrink the frame while the job runs. `warnings` says so, and also when `memoryMiB` is above that cap. `metrics.report.fallbacks` in the result lists a reduction |
| Determinism | The same scene, budget and history always give the same pick |

`scene_render_submit` returns `budget` beside `estimate`: `requested`, `picked` (label, size, renderer or `raster`, expected seconds per frame and memory), `fits`, `reason` (which better candidate was too expensive, or why nothing fits) and `considered`, every candidate with its expected cost. When nothing fits, the cheapest candidate runs anyway and `fits` is false, so raise the budget or shorten the job. `scripts/measure-render-budget.mjs` submits tight, middle, loose and 30 fps budgets on two scenes and prints what each picked beside the measured time.

### Render quality

`settings.quality` names what a render is for, so a caller need not know the renderer behind it. The same scene renders in every tier from calls that differ only in `quality`.

| Tier | For | What runs |
| --- | --- | --- |
| `draft` | A quick look | Glaze with light shading, no multisampling and coarse level of detail (a mesh switches at 4 pixels of error) |
| `realtime` | Interactive use | Glaze at the preview's own settings: 4 samples, full shading |
| `realtime-high` | The best frame Glaze draws | Glaze with 8 samples and fine level of detail (0.5 pixels of error). Needs a hardware GPU. |
| `final` | Offline images | The path tracer at 256 samples with `denoise: true` (OIDN when the `@codepawlhq/crucible/addons/denoise-oidn` binary is fetched with `npx crucible-oidn-fetch`, else the wavelet filter, named in `denoiserNote`), on `native` when the optional package and a ray query adapter exist, else `gpu`, else `cpu` |

`quality` picks the renderer, so leave `renderer` and `budget` out. `budget` picks the tier from a limit (`picked.tier` in its report), and `quality` fixes it. `width`, `height` and the rest keep their meaning.

A tier the device or the job cannot run falls back one tier, repeating until one can. `scene_render_submit` returns `quality` beside `estimate`: `requested`, `picked`, and when it fell back `steps` (each with `from`, `to` and `missing`) and a `message`. An example is `quality final could not run, so realtime-high ran: final lacks a job the path tracer can draw (it writes only the lit PNG image, and this job asks for passes).`.

| Missing capability | Case |
| --- | --- |
| A hardware GPU | `realtime-high` on a SwiftShader runtime, which draws one sample per pixel |
| A lit PNG | `final` with `passes`, `transparent`, `region`, `multilayer` or a `format` other than png |
| A trace that fits | `final` when the estimate puts one frame past the path tracer's 120 s `maxSeconds`, as a 1080p or long job on the cpu backend would be. The job would fail at the limit, so it runs as `realtime-high` or `realtime` instead |

`scene_capabilities` topic `jobs` lists `tiers` for this device: each with `available`, what `runs` it, or `missing` and `fallsBackTo`. The driver decides the MSAA count a GPU grants, and submission does not check it. `scene_look` and the job's render metrics report it.

#### Measured cost per tier

`node bench/tiers/measure-quality.mjs --runs 5` (run it through the GPU lock) renders one scene in each tier through the MCP runtime. The scene has a floor, 120 spheres and 4 point lights, at 960 by 540. It makes five runs a tier after a warm-up and writes the JSON.

Reference machine: RTX 3060 12 GB (driver 621.14), Intel i7-14700KF, Node 24.19.0, Chrome headless on D3D11, idle card, 2026-11-13.

Job time is the whole job (page start, scene build, draw, capture). Frame time is the draw or the trace alone. RAM is the sampled Node RSS plus browser heap. VRAM is the largest rise of the card's used memory in the runs, sampled every 100 ms. A short raster job can show less than it used.

| Tier | Ran as | Job time (s) | Frame draw or trace (s) | RAM (MiB) | VRAM rise (MiB) |
| --- | --- | --- | --- | --- | --- |
| `draft` | Glaze, light | 0.91 | 0.0076 | 321 | 0 |
| `realtime` | Glaze | 0.89 | 0.0075 | 377 | 3 |
| `realtime-high` | Glaze, 8 samples | 1.05 | 0.0089 | 388 | 31 |
| `final` | path tracer, gpu backend, 256 samples | 29.71 | 28.70 | 173 | 418 |

On this scene the three raster tiers cost about the same, because capture and page start dominate a small frame. They differ in picture more than in time here. The tier benchmark in `bench/tiers/README.md` has the picture quality of each against Cycles and EEVEE. The same run submits two budgets on the same scene:

| Budget | Job | Picked | Expected | Measured | Limit |
| --- | --- | --- | --- | --- | --- |
| `{ "framesPerSecond": 30 }` | 60 frame, 480 by 270 video | `realtime-high` | 0.020 s per frame | 0.016 s per frame | 0.0333 s |
| `{ "secondsPerFrame": 60 }` | 960 by 540 image | `final` | 29.7 s | 41.7 s | 60 s |

Both met their budget. The same tier measured 29.7 s in the tier table, so one run varies by about 40 percent.

### Response format

`scene_review`, `scene_render_status`, `scene_render_result` and `scene_capabilities` take `response_format`: `concise` or `detailed`. Leave it out for the default, which is `concise` on the first three and `detailed` on `scene_capabilities`, whose notes are the reason to call it. Pass `detailed` to get the earlier full answer. On a four-shot review the concise text is 657 bytes against 2,534 detailed.

| Tool | What `concise` does |
| --- | --- |
| `scene_review` | Drops the per-shot resource counters, memory peaks and unset clocks. Keeps each shot's camera, label positions and branch |
| `scene_render_status` | Gives `jobId`, `state`, `frames`, `frameCount`, `reason` and the artifact names |
| `scene_render_result` | Drops the SHA-256 digests and the render's resource counters. Its other metrics (passes, depth range, object names, sync) stay |
| `scene_capabilities` | Drops the one-line notes of a schema topic. Keeps field names, types, ranges and enums |

A failed job always fills `reason` (the field is `reason`, not `error`). A job that stops without a message says so and names `scene_render_submit` as the retry.

### Review and branches

`scene_review` compares up to four cameras or motion samples without changing the source recipe, revision or preview pose. A review camera takes `eye`, `target`, `up`, `fov`, `near` and `far`. The server refuses a field such as `focalLength` by name, with `fov` in degrees as the fix. A review that passes its 30 second deadline says how many shots finished and how many to ask for. Each shot starts from the authored base pose. The [review guide](agent-review.md) describes separate clocks, dimensions and resource limits.

`scene_apply` with a `branch` name forks instead of editing. The operations run on a scratch copy and the result is stored as that branch. The scene, its revision and its checkpoints stay as they are. See the [review guide](agent-review.md#compare-branches-and-read-labels).

| Fact | Detail |
| --- | --- |
| Names | Lowercase letters, digits, `_` and `-`, at most 24 characters. Up to eight can exist, and branches that end in the same recipe share one snapshot |
| Keep one | `scene_restore` with `branch` replays that branch's operations on the scene as one revision and drops every branch. It fails if the scene changed since the fork |
| Scope | Procedural scenes only. A scene that places catalog GLBs forks too, and a branch may place more of them |

### Edit operations

The tool schema types the common operations one by one. Rarely used ones share one branch: `bake-motion`, `fracture-node`, `add-explosion`, `settle`, `set-armatures`, `set-physics`, `set-cloth`, `set-timeline`, `set-particles`, `set-bake`, `set-pixel-grid`, `set-collections`, `set-post-passes`, `set-game`, `set-shadow` and `remove-material`.

Their fields sit beside `type`, `scene_capabilities` topic `applyOperations` lists them, and the backend checks them and names the fix.

The recipe also accepts [authored lighting, fog, effects and shadow coverage](agent-look.md).

| Topic | Detail |
| --- | --- |
| Look edits | Use `set-environment`, `set-effects` and `set-shadow` with nested partial records. Nested `volumeFog` and `bloom` fields merge, and `pointLights` replaces the complete list |
| Lines | `environment.lines` turns on outlines, toon light and polylines, and `lines: null` removes them. A material takes `toon` for its own light steps. The code loads only for a recipe that uses either. See [line art](line-art.md) |
| `postPasses` | Set with `set-post-passes` (`null` clears). It adds full-screen GLSL passes after the finished frame. A pass may list `objects` (part names, or a placed asset id for all its parts) to read which part is under a pixel with `objectSlotAt`. See [user passes](user-passes.md). A compile failure comes back as `renderError` with the log mapped to the snippet's lines, and the session stays usable |
| Fog | The preview allocates depth support at creation so enabling fog does not recreate render targets. Active volume fog requires HDR support, and unsupported previews reject that edit before committing |

Build from an empty recipe by adding resources and nodes in one revisioned batch:

```js
[
  { type: 'add-geometry', geometry: { id: 'cube', type: 'box', bevel: 0.04 } },
  { type: 'add-material', material: { id: 'paint', color: [0.2, 0.6, 0.8] } },
  { type: 'add-node', node: { id: 'mesh', geometry: 'cube', material: 'paint' } }
]
```

Use `remove-node`, `remove-geometry` and `remove-material` with an `id` to remove entries. A geometry or material that nodes still use cannot be removed. The error names those nodes, so `set-node` them to another one or `remove-node` them first.

References must resolve after the complete batch. Removing a parent leaves its children unchanged unless `recursive: true` removes its subtree. Reparent or remove those children before the parent removal command to avoid rejection. The [scene contract](agent-scene.md) defines the geometry fields, transforms, materials, and atomic validation rules.

## Updates

`npx -y -p @codepawlhq/crucible crucible-mcp` reuses the copy npx cached on the first run, so a server can stay on an old version without anyone noticing. Each start therefore asks the npm registry once whether a newer version exists.

| Topic | Detail |
| --- | --- |
| What is sent | One `GET https://registry.npmjs.org/@codepawlhq/crucible/latest`, the same request `npm view` makes. It has no body and no identifier of ours. The registry sees what any HTTP request shows |
| When | In the background, so startup is never slower. A timeout of 2 seconds ends a slow request. Offline or a registry error is silent |
| Cache | `<user cache folder>/crucible/update-check.json` (`$XDG_CACHE_HOME`, else `%LOCALAPPDATA%` on Windows, else `~/.cache`). The registry is asked at most once a day |
| What the agent sees | When a newer stable version exists, the server `instructions` gain a short notice. The first non-error tool result (usually `scene_capabilities`) carries `updateAvailable` with `current`, `latest`, `releaseNotes`, and the `update` command for each install route (`plugin`, `npx`, `project`, `global`). The agent tells the user and updates only after a yes |
| CLI runs | Non-JSON CLI runs (`crucible pack`, `crucible agent`, `crucible packs`, and `crucible doctor`) also surface cached update notices on `stderr` or in the doctor report without blocking startup |
| Turn it off | Set `CRUCIBLE_NO_UPDATE_CHECK=1` or `NO_UPDATE_NOTIFIER=1`, or run with `CI` set. Nothing is requested or written then |
| Ask by hand | `crucible-mcp --version` prints the running version. `crucible-mcp --check-update` asks the registry now, prints the current and latest versions and exits |

| Install route | Update command |
| --- | --- |
| plugin | `/plugin marketplace update Crucible` then `/plugin update crucible@crucible` |
| `npx` | `npx -y -p @codepawlhq/crucible@latest crucible-mcp --version` once |
| project | `npm install @codepawlhq/crucible@latest` |
| global | `npm install -g @codepawlhq/crucible@latest` |

Restart the client afterwards. The library itself makes no network request, and the plugin keeps its pinned start command.

## Call log

To see which tools agents use, set `CRUCIBLE_MCP_LOG=<file path>` before starting the server. It appends one JSON line per tool call: `time`, `tool`, `durationMs`, `ok`, `error` (`tool_error` or `thrown`, only on failure) and `resultBytes`. It never writes arguments, scene content or paths. With the variable unset nothing is written.

```sh
CRUCIBLE_MCP_LOG=calls.jsonl npx crucible-mcp
node scripts/summarize-mcp-log.mjs calls.jsonl other.jsonl
```

The script prints calls, errors, error rate and median duration per tool, most called first.

## Problem report

To see what went wrong in a run, set `CRUCIBLE_MCP_PROBLEM_REPORT=<absolute file path>` before starting the server. The file holds the failures the agent hit, grouped, so a person or a bench reads one short file instead of the whole log:

```json
{
  "version": 1,
  "calls": 4,
  "failedCalls": 3,
  "otherFailedCalls": 0,
  "problems": [
    { "tool": "scene_apply", "message": "scene_apply failed: unknown node", "count": 2, "firstCall": 1, "lastCall": 3 },
    { "tool": "scene_look", "message": "scene_look failed: no scene", "count": 1, "firstCall": 4, "lastCall": 4 }
  ]
}
```

The agent cannot add a note of its own, because the server only collects the failures it sees. Each group is one tool and one message shape, counted by call number, so the same calls write the same final bytes.

| Topic | Detail |
| --- | --- |
| Message shape | Text in quotes (except a short plain name such as `"wheel-1"`), paths, URLs, emails, tokens and numbers are replaced by `<value>`, `<path>`, `<url>`, `<email>`, `<token>` and `<n>`. A path takes the rest of its sentence with it |
| Control characters | Newlines, tabs and the rest become spaces, and an unbalanced quote hides the rest of the message |
| Privacy | A short bare word outside quotes with no known shape (a key without a prefix such as `sk-`, `sk_` or `ghp_`) cannot be told from ordinary text. So the report is for your own machine and is not meant to be posted unread. Arguments and scene content are never written |
| Size | At most 50 groups, each message cut to 200 bytes, so the file stays under 32 KB (a test fills 60 groups of worst-case messages and checks it). Failures past the 50th group only add to `otherFailedCalls` |
| Writing | Every 10 failures, one second after the last failure, and when the server exits. The file is replaced as a whole through an exclusively created temp file with a random name in the same folder, so a reader never sees half a report. It appears only once a call fails |
| Switches | It works with or without `CRUCIBLE_MCP_LOG`, and with the variable unset nothing is written. The server refuses to start when the path is relative, a directory or a symbolic link, and says what to pass |

## Limits

| Budget | Limit |
| --- | --- |
| Open scenes | 4, within 96 MiB of resident geometry (placed GLBs included) |
| Nodes | 4096 |
| Geometries and materials | 256 each |
| Operations per batch | 256 |
| Checkpoints per session | 16 |
| Earlier revisions kept per session for `scene_restore` with `revision` | 4 |
| Geometry input points | 4096 per input, including all extrusion contours |
| Extrusion holes | 128 |
| Unique geometry vertices | 250000 |
| Unique geometry buffers | 32 MiB |
| Recipe or command JSON | 1 MiB |
| Incoming stdio buffer | 2 MiB |
| Preview dimensions | 64 to 1024 pixels per dimension (image jobs: up to 3840x2160, stills and video up to 1920x1080) |
| Default preview dimensions | 768 by 512 pixels |
| PNG payload | 1 MiB |

| Fact | Detail |
| --- | --- |
| Job size fields | `scene_capabilities` jobs lists `maximumWidth`, `maximumHeight`, `maximumPixels` and `maximumSequenceWidth`, `maximumSequenceHeight`, `maximumSequencePixels`. `maximumSquareSide` and `maximumSquareSequenceSide` give the largest square frame |
| Stills | A stills job with `stillCount` writes up to `maximumStillCount` numbered PNGs, see [agent-render-jobs](agent-render-jobs.md) |
| Enforcement | The backend enforces combined budgets and numeric consistency beyond the advertised tool schemas |
| Render targets | They can shrink to fit the configured memory budget. Image metadata reports actual dimensions alongside requested dimensions and estimated render bytes |
| Oversized PNG | The response returns an error. Request a smaller preview rather than treating the failure as an empty image |
| Cameras | Camera matrices must remain finite at every supported preview aspect ratio, from 1:16 to 16:1 |
| Sequence maps | Materials using `map: { sequence }` accept either `frames` or a catalog sequence `catalog` name, and support both `surface` and `unlit` tags (driving `emissiveMap` too when `emission > 0`) |

### Timeouts

| Wait | Deadline |
| --- | --- |
| Opening a browser page (the preview, a render job or a review page) and waiting for its preview to be ready | Up to 60 seconds on a busy machine. An error that says the preview page did not load in 60 s means retry or run fewer jobs at once |
| Browser evaluations | A 30-second base deadline, doubled when `--gpu-queue` or streamed texture sequences are active |
| `scene_create`, `scene_create_asset` and `scene_apply` | 1.5 more seconds per MiB of catalog assets, sequence frames, sources or grids sent to the page, at most 90 more |
| Idempotent read-only preview calls (`scene_inspect`, `mesh_inspect`, `scene_walkmap`, `scene_look`, `scene_export_recipe`) | One extra grace window before dropping sessions if a shared GPU stalls past the first deadline |

The extra time covers the page decoding each file, scaling its images and uploading them before the first draw. A 12 MiB hero asset took 2 s on a free GPU and 13 to 70 s on a loaded one. It has an 8K base colour and two 4K maps. When a call still times out, the error names the three largest placed files, says to shrink their textures, and closes the preview browser.

A test harness that starts the server can raise the deadline with `CRUCIBLE_TEST_PREVIEW_DEADLINE_SECONDS` (whole seconds from 30 to 180). The live smokes that render on SwiftShader set it so a loaded CI runner does not fail them. No tool call can set it.

### Geometry and preview memory

| Topic | Detail |
| --- | --- |
| Immutable geometry | Remove an unused definition and add its replacement in one batch, or add a new resource ID and rebind its nodes |
| Checkpoints | They retain their resource handles for exact restoration. Active, checkpoint and staged geometry share a bounded allocation budget, so release unused checkpoints before adding detail |
| Kept revisions | They share geometry buffers with the live scene, so four cost a recipe copy each (a few kilobytes) plus any geometry a later edit removed. That geometry counts in the same budget, and an edit that would exceed it drops the oldest kept revisions first instead of failing |
| Reconciling | The preview reconciles rigid parts, textured ones with the `replace-textured-parts` addon, while retaining shader programs, render targets and shared geometry buffers. A scene with material patterns gets a new renderer on each topology change instead. Skinned and morphed parts are not streamed either, and `replaceParts` rejects adding or removing them |
| Buffers | Unchanged draw batches remain allocated. Changed instance groups receive new instance buffers. Retired buffers are released |
| Staging | It must fit alongside the current render allocations, so a replacement can fail its GPU budget even when the final scene alone fits. The committed revision and separate render failure remain visible. Request a smaller `scene_look` to release large frame targets before retrying reconciliation |

### Imported scenes and safety

| Topic | Detail |
| --- | --- |
| Asset contract | The [asset scene contract](agent-asset.md) defines root transforms, material overrides and absolute clip/time samples |
| Imported parts | Imported scenes decode once. `mesh_edit` and `mesh_inspect` take a part ID such as `mesh-10` to edit or check the topology of one imported part, and `mesh_stack` stays procedural. Bounds describe authored base vertices in the sampled world transforms, without claiming deformed skin or morph bounds |
| Motion | Release `0.8.0` supports [imported source-node tracks](agent-character-motion.md) through the bounded motion recipe. Facial morph track authoring and rig creation remain unsupported |
| Execution | The tools expose no arbitrary JavaScript execution, remote URLs or arbitrary caller-selected file paths. MCP accepts no host code at all |
| Jobs | Render jobs use a configured private store and fixed output filenames, see [render jobs](agent-render-jobs.md) for the snapshot workflow and storage limits |
| GLB export | `scene_export_glb` writes only to `exports/` inside that store, under a UUID name the server picks, with mode 0600. It keeps the newest eight files and caps each at 32 MiB |
| Textures | Embedded texture decoding uses private browser blob URLs. Remote asset requests remain blocked |
| Scope | The transport supplies a visual feedback loop, but visual quality still depends on the authored scene and image assessment. MCP support does not establish feature parity with other 3D programs |

The one text that reaches a shader is a bounded GLSL fragment snippet in `postPasses`. It allows at most 4 passes of 4 KB and 16 declared numeric uniforms per pass. It has no preprocessor lines, no `while` or `do`, and only counted `for` loops over integer literals (64 iterations at most). It has no `gl_` or `u67_` names beyond `gl_FragCoord`.

A strict validator refuses anything else, with the line, the column and a fix, before any compile. The same validator and limits cover the fragment hook of a material (`snippet`, one function of at most 4 KB, 16 uniforms, `mask` only the material's own map). See [user passes](user-passes.md).

## Boundary tests

1. Run `node --test tests/mcp-tools.test.js`.

The tests use a real SDK client and linked in-memory transports. They verify schemas, argument rejection, atomic revision errors, checkpoint behavior, and PNG content with structured metadata. The adapter uses the real CPU recipe backend and a fixed PNG fixture. These tests do not prove browser launch, GPU rendering, or final visual quality.

| Command | What it checks |
| --- | --- |
| `node scripts/smoke-mcp.mjs gpu modern` | A native browser test through real stdio tools |
| `node scripts/smoke-mcp.mjs cpu legacy` | The software backend and legacy protocol negotiation |
| `node scripts/smoke-agent-topology.mjs` | Native GPU allocations during a shared-geometry addition and restoration. Its staging-budget failure must allocate no buffers and retain the previous rendered frame |
| `node scripts/smoke-agent-topology.mjs cpu` | The same with software rendering. Both modes also verify recovery through a smaller CPU preview under a 32 MiB budget |
| `node scripts/smoke-agent-assets.mjs` | Imported microscope and textured rig previews through CPU stdio tools: content IDs, root edits, retained texture decoding, reverse animation sampling and exact checkpoint restoration |
| `node scripts/smoke-agent-motion.mjs` | Procedural motion through CPU MCP previews and jobs: shuffled PNG seeks, decoded MP4 frames, eight stills, active cancellation, source pose retention and checkpoint restoration |
| `node scripts/smoke-agent-character.mjs` | A textured nine-joint astronaut through CPU previews and snapshot jobs |

The two `smoke-mcp.mjs` runs each check landscape and portrait PNGs, stale revision rejection, exact PNG restoration, session disposal, and process cleanup. They build the scene from empty through tool calls, add and remove geometry, and restore the scene after all mesh resources were removed. The scripts save images and metadata under `artifacts/`. They use one isolated browser and close it when finished.
