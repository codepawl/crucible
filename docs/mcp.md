# MCP scene authoring

An agent that connects to `crucible-mcp` builds a 3D scene through tools and sees every result as a picture. This is what it sees after it builds a table and asks for part names:

![A scene_look picture of a table with its part names printed on it](https://crucible.codepawl.com/docs-media/agent-scene-look-labels.webp)

Start the server with one command:

```sh
npx -y --package @codepawlhq/crucible crucible-mcp --backend gpu --memory 192
```

Your MCP client needs Node.js 20.19 or later and an installed Chrome or Chromium. The server uses the maintained MCP TypeScript SDK v2 ([SDK documentation](https://ts.sdk.modelcontextprotocol.io/v2/)). The [MCP reference](mcp-reference.md) holds every limit, argument and measurement that this guide leaves out.

## How a session works

![An agent edits with a tool, Crucible returns a picture, the person marks it or approves it, and the agent edits again](https://crucible.codepawl.com/docs-media/mcp-session-flow.svg)

Tool results hold JSON text and structured metadata. The image bytes appear only in the image content block. Several scenes can be open at once.

1. `scene_capabilities` lists the topics, limits and field names. Call it again with a `topic` for the detail.
2. `scene_create` takes a [scene recipe](agent-scene.md#recipe-contract) and returns the session ID, the revision and a render status.
3. `scene_checkpoint` saves a state before an experiment. `scene_apply` edits with the current `expectedRevision`.
4. `scene_look` returns the picture. `scene_restore` goes back when the experiment fails.
5. `scene_export_recipe` keeps the recipe (save as `.cru`; `.json` remains supported), and `scene_dispose` closes the scene.

To find a field, ask for `node`, `material` or `light`. Each returns the available names and its full topic.
For one field per topic, send `{"topic":["node.translation","material.roughness","light.lightDirection"],"response_format":"concise"}` to `scene_capabilities`.
Use `nodeFields`, `materialFields` or `environment` for the full outlines. Ask for `examples.scene_look` to see preview arguments.
On older servers, check the topic index first.

The [reference](mcp-reference.md#workflow) lists all eleven steps and what each call returns.

## Connect a client

[Connect an agent over MCP](https://github.com/codepawl/crucible/blob/main/docs/learn/connect-mcp.md) has the steps for each client. Every client takes the same `command` and `args`. Use absolute paths to Node and the installed CLI, which also avoids shell-specific npm launcher behavior on Windows:

```json
{
  "mcpServers": {
    "crucible-scene": {
      "command": "C:/Program Files/nodejs/node.exe",
      "args": [
        "C:/projects/my-scene/node_modules/crucible/bin/crucible-mcp.mjs",
        "--backend", "gpu",
        "--memory", "256"
      ]
    }
  }
}
```

`npx crucible doctor` checks Node, Chrome, folders and the client configs. The [reference](mcp-reference.md#requirements-and-launch) has the install routes, the optional `vegetation-scans` pack and the setup check. It also lists [what was tried on which client](mcp-reference.md#other-clients-and-models): for the MCP Inspector CLI it reads "Lists all 26 tools through `tools/list`".

## The tools by job

The server has 26 tools. The [Tools](mcp-reference.md#tools) table in the reference lists every argument.

| Job | Tools | What they do |
| --- | --- | --- |
| Learn the limits | `scene_capabilities` | List topics, limits and field names |
| Start a scene | `scene_create`, `scene_create_asset`, `scene_asset_catalog` | Build from a recipe or a GLB, list assets |
| Read the scene | `scene_inspect`, `mesh_inspect` | Return node records, mesh lint and UV overlap checks |
| Edit the scene | `scene_apply`, `mesh_edit`, `mesh_stack` | Change nodes, mesh topology and modifiers |
| Look at it | `scene_look`, `scene_review`, `scene_fit_look` | Render a view, compare cameras, fit a reference |
| Ask the person | `scene_ask_user` | Collect pins, colours and views from a person |
| Keep or undo | `scene_checkpoint`, `scene_restore`, `scene_release_checkpoint` | Save, return to and drop saved states |
| Take it out | `scene_export_recipe`, `scene_export_glb`, `scene_export_web`, `mesh_convert` | Write a recipe, a model file, a web build or a converted mesh file |
| Render a file | `scene_render_submit`, `scene_render_status`, `scene_render_result`, `scene_render_cancel`, `scene_render_release` | Run an image, still or video job |
| Clean up | `scene_dispose` | Close a scene |

## Launch options

Only the person who starts the server sets these. No tool argument can set one. Each row links to the section of the reference that explains it.

| Option | Values | Default | What it does |
| --- | --- | --- | --- |
| `--backend` | `gpu`, `cpu` | `gpu` | Picks the renderer backend ([browser and memory](mcp-reference.md#browser-and-memory)) |
| `--memory` | integer MiB, 32 up to half of RAM, at most 4096 | 192 | Sets the render target budget ([browser and memory](mcp-reference.md#browser-and-memory)) |
| `--browser` | absolute path | Chrome | Names another Chromium executable. Optional for a standard Google Chrome install |
| `--assets` | absolute folder | none | Folder of GLB files ([assets](mcp-reference.md#assets)) |
| `--large-scenes` {since 0.30.0} | `on`, `off` | `off` | Chunk placed GLBs and allow larger recipes. Use `estimateOnly` in `scene_create` for a budget report. |
| `--max-asset-bytes` | 1048576 to 268435456 | 64 MiB | Limit on one GLB and on the assets of one call ([assets](mcp-reference.md#assets)) |
| `--packs` | absolute folder, or `none` | `~/.crucible/packs` | Folder of data-only [packs](packs.md) |
| `--jobs` | absolute folder | none | Folder for render jobs and exports ([jobs, caches and audio](mcp-reference.md#jobs-caches-and-audio)) |
| `--audio` | absolute folder | none | Scores that video jobs may use |
| `--ffmpeg` | absolute path | found on the path | Names the encoder for video jobs |
| `--warm-preview` | `on`, `off` | `off` | Starts Chrome with the server ([startup and schemas](mcp-reference.md#startup-and-schemas)) |
| `--branches`, `--relations`, `--findings` | `on`, `off` | `on` | Hides a feature from the tools ([startup and schemas](mcp-reference.md#startup-and-schemas)) |
| `--schema-compat` | `auto`, `off`, `gemini`, `openai-strict`, `vscode` | `auto` | Adapts `tools/list` schemas to a client |
| `--tools` | a preset or a comma-separated list | all 26 tools | Lists only the chosen tools ([tool presets](mcp-reference.md#tool-presets)) |
| `--gpu-queue`, `--gpu-queue-wait` | command, 1 to 3600 seconds | off, 600 | Shares the GPU through a queue ([paths and the GPU queue](mcp-reference.md#paths-and-the-gpu-queue)) |
| `--addons`, `--allow-addon` | absolute folder, package name (up to 16) | none | Allows [third-party addons](addons.md#the-mcp-server-and-addons) |
| `--version`, `--check-update`, `--help` | none | none | Print the version, ask the registry, list options |

## What to know to use it well

### Look, mark and review

The agent checks its own work with `scene_look`, and `scene_review` compares up to four cameras in one call ([review and branches](mcp-reference.md#review-and-branches)). `scene_look` also returns `diagnostics`, such as floating or intersecting parts and clipped exposure, to help locate problems ([look size and diagnostics](mcp-reference.md#look-size-and-diagnostics)).

Compare the PNG with the brief before handing it over. Trace supports and cables, look for cut edges and verify that each requested detail is visible. Use `scene_apply` with the current revision for a small fix, then inspect a fresh PNG. For a CLI still, [visual review](cli-agent.md#inspect-and-repair-a-png-before-delivery) runs this check automatically.

For a change the person cannot put in words, `scene_ask_user` opens the view in their browser. They pin up to 16 points with a note, outline a region, pick a colour or save a camera, and press Send ([asking the person](mcp-reference.md#asking-the-person)). A client that supports MCP Apps shows the same view inside the chat ([inline in chat apps](mcp-reference.md#inline-in-chat-apps-mcp-apps)). A person away from the keyboard can mark a still on a phone through a [review link](mcp-reference.md#review-link).

Several scenes can be open, and edits are safe to try. One server keeps up to 4 scenes open, within 96 MiB of resident geometry together. Each scene keeps up to 16 checkpoints, and `scene_restore` with a `revision` also undoes the last 4 edits. A scene past either cap closes the least recently used one, so save it with `scene_export_recipe` first ([scenes and checkpoints](mcp-reference.md#scenes-and-checkpoints-in-a-server)).

### Where files are written

Nothing is written unless you pass a folder.

| What | Where |
| --- | --- |
| Render jobs, GLB exports and web builds | The `--jobs` folder, exports under `<jobs>/exports/` with names the server picks. A GLB export keeps the newest eight files at up to 32 MiB each, and web builds keep the newest four |
| Assets the agent can place | The `--assets` folder, looked at again on every `scene_asset_catalog` call |
| Explosion bakes and the Chrome shader cache | The user cache folder, never the package or `--assets` ([caches](mcp-reference.md#jobs-caches-and-audio)) |
| Call log and problem report | The file named by `CRUCIBLE_MCP_LOG` and `CRUCIBLE_MCP_PROBLEM_REPORT`, only when set ([call log](mcp-reference.md#call-log), [problem report](mcp-reference.md#problem-report)) |

### The common limits

| Budget | Limit |
| --- | --- |
| Open scenes | 4, within 96 MiB of resident geometry (placed GLBs included) |
| Nodes | 4096 |
| Geometries and materials | 256 each |
| Operations per batch | 256 |
| Checkpoints per session | 16 |
| Recipe or command JSON | 1 MiB |
| Preview dimensions | 64 to 1024 pixels per dimension (image jobs: up to 3840x2160, stills and video up to 1920x1080) |
| PNG payload | 1 MiB |
| One GLB | 64 MiB, set with `--max-asset-bytes` |

The [full limits](mcp-reference.md#limits), [timeouts](mcp-reference.md#timeouts) and [asset rules](mcp-reference.md#assets) are in the reference. `scene_capabilities` reports the numbers a running server enforces.

### Tool cost

If the host sends every schema on each turn, use a smaller [preset](mcp-reference.md#tool-presets).
Hosts with tool search can load schemas on demand. The [command line agent](cli-agent.md) offers `--defer-tools` for this.
Run `node scripts/measure-tool-cost.mjs` in a checkout to measure schema bytes and estimate tokens.
The pull request limits live in `bench/tool-cost-ceilings.json`.
Measure model input tokens separately through the provider. A serialized `tools/list` response includes protocol metadata.

### Errors

Every error an agent can reach names what failed and what to do next ([tool errors](mcp-reference.md#tool-errors)).

## Releases

This guide follows `main`, and the npm release can be older. A field, tool or behavior that the last release lacks carries a tag such as `{since 0.25.0}`. It needs that release or a later one, and an older server refuses it by name. `npx -y -p @codepawlhq/crucible crucible-mcp --version` prints the installed version. `npm run check:guide-fields` fails when this guide or the [reference](mcp-reference.md) names a newer field without the tag.

| Release | Adds |
| --- | --- |
| `0.5.0` | The `crucible-mcp` stdio server with twelve tools for bounded JSON scene authoring and local GLB imports |
| `0.6.0` | Five render job tools for PNG images, still sequences and MP4 video |
| `0.7.0` | [Procedural motion](agent-motion.md), transient preview seeks and motion sampling in snapshot jobs |
| `0.8.0` | [Imported character motion](agent-character-motion.md) with source joints and independent clip timing |
| `0.9.0` | [Visual review](agent-review.md) for several labeled views or poses from one isolated snapshot |

To see what changed, including changes not yet released, read `https://crucible.codepawl.com/changelog.json`. It has `released` sections, `unreleased` entries and each entry's issue number and `breaking` flag.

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

## Go deeper

| Topic | Page |
| --- | --- |
| Memory, assets, caches, presets, the GPU queue and addons | [Requirements and launch](mcp-reference.md#requirements-and-launch) |
| Every tool and its arguments | [Tools](mcp-reference.md#tools) |
| Measure queries, diagnostics and the ask flow | [Measure queries](mcp-reference.md#measure-queries), [diagnostics](mcp-reference.md#look-size-and-diagnostics) |
| Render estimates, budgets and quality tiers | [Render estimate and report](mcp-reference.md#render-estimate-and-report), [render quality](mcp-reference.md#render-quality) |
| Recipes, operations and branches | [Recipe basics](mcp-reference.md#recipe-basics), [edit operations](mcp-reference.md#edit-operations) |
| Limits, timeouts and safety | [Limits](mcp-reference.md#limits) |
| The tests that pin all of this | [Boundary tests](mcp-reference.md#boundary-tests) |

## Sponsored API providers

- **[Infistar](https://www.infistar.cc/register?aff=CRUCIBLE&ref_source=link)** offers an OpenAI-compatible multi-model gateway at `https://infistar.ai/v1` ([docs](https://doc.infistar.ai/)) that works with `crucible agent` and MCP clients needing Claude, GPT, Gemini, or DeepSeek models behind one API key. Crucible users get ¥5 starter credit via the link above.
