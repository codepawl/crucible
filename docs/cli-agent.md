# Command line agent

The `crucible` command can run a headless AI agent from your terminal. It builds or edits a scene from a prompt and writes the recipe JSON to a file after each edit. The same `crucible` command also converts and checks mesh files.

This is one of three ways in. Studio is the app, `crucible-mcp` connects an agent you already use ([MCP guide](mcp.md)), and the library is for code. The command line agent suits one-off and scripted edits.

| Command | Result |
| --- | --- |
| `npx crucible agent "<prompt>"` | A recipe file, and optionally a PNG, a GLB or a web build |
| `npx crucible convert <file>` | A mesh in another format |
| `npx crucible review scene.cru --out proof` | A grid of views and a report on the scene |
| `npx crucible inspect <file>` | A mesh soundness report |
| `npx crucible doctor` | A setup audit |

## Inspect and repair a PNG before delivery

Use a provider that can see images. The agent checks its draft against the brief, makes up to two batches of repairs and inspects the result after each batch. It saves the exact PNG it accepted.

```sh
crucible agent "Keep the whole crane in frame with the load hanging from the hook" --out crane.cru --render crane.png --visual-review --json
```

To match a reference, pass a local PNG or JPEG. State which differences to keep.

```sh
crucible agent "Match the shape and silver finish. Keep the blue handle." --reference kettle.jpg --visual-review --effort medium --review-effort low --out kettle.cru --render kettle.png --json
```

For a new scene with at least six turns, the agent first measures the reference in one extra vision call. It estimates the viewpoint, light direction, relative sizes and how the parts connect. The CLI computes a starting camera from an upright part in the picture. If measurements are missing, the agent can still draft from the image.

The camera and PNG follow the reference aspect ratio. The long side is 768 pixels. The short side is at least 64 pixels. Without a reference, the preview stays at 768 × 512.

In the standard workflow the measurement call uses `--review-effort` when set. Its estimates, token usage and time appear under `visualReview.planning` in the JSON result. Existing scenes, resumed sessions and shorter runs skip this call.

The model sees the reference when it starts the draft and again alongside each new render. The reference goes to the configured provider, including any fallback provider used. Choose an image you can share and remove private metadata first. The session file omits image data. Use at least two image slots with a reference. The file limit is 4 MiB, with at most 4096 pixels on either side and 32 MiB of decoded RGBA pixels.

Use `--review-effort low` to request less reasoning during inspections on supported models. The draft still uses `--effort`. Without an override, both use the same setting.

For a new multi-part scene, add `--staged` to check the shape before surface polish.

```sh
crucible agent "Build the complete espresso machine and cup" --reference machine.png --staged --visual-review --out machine.cru --render preview.png
```

Use the default turn limit to leave room for repairs. After drafting, the CLI opens a temporary clay copy and checks the proportions against the reference. The copy closes before the agent edits the original. This pass needs four remaining turns and `scene_create`, `scene_look` and `scene_dispose`. It can retry once if five turns remain. The JSON result records edits or a skipped preview under `visualReview.parts`.

Staged mode leaves reasoning effort to the provider by default. Add `--adaptive-effort` to request high effort for initial measurements and rejected edits and low effort for routine work.

Use `--effort` to pin the default, including measurements. Set `--review-effort` to override clay and colour inspections. Explicit choices take priority. Provider support and cost vary.

The CLI estimates the cost of repeated primitives. It can switch eligible arrays to shared geometry to leave room for edits. The compiler still checks the full scene. Keep explicit `realize: true` when a later operation needs a single mesh.

Try this split on a few representative scenes before adopting it. Compare approval rates and inspect joints, framing and highlights at both settings. An extra repair can cost more tokens than you save on a single turn.

With a reference, the CLI uses local Chrome to compare the images. Keep `scene_restore` enabled. The reviewer can approve a complete image before trying optional polish. If an edit makes it worse, the CLI can restore the earlier scene and save its approved PNG.

`visualReview.selected` gives the zero-based index of the chosen pass. A restore creates a new revision, so the final revision can differ from the pass revision. See [how the CLI compares frames](agent-review.md#compare-with-a-reference).

The first inspection sends the current PNG. If the review reaches the final pass with a reference, the model compares the candidates on one sheet. While edits are possible, a compact table lists the camera, materials and parts, with changed and flagged parts first. After a repair, the agent checks the new PNG with a shorter list of parts and compares the repaired area with the intended result. The last of three inspections drops the table. Give the model explicit constraints such as a fixed camera or a required gap between parts.

The reviewer can adjust the lighting to recover shadow or highlight detail. Key, fill, ambient and environment intensities can range from 0 to 10. The reviewer can also change the direction of the key light. It cannot swap the environment image. A radius change on a sweep or tube keeps the existing path unless the edit supplies a new one.

The agent estimates gaps between the bounds of supported root primitives and checks both ends of straight lines. It also flags gaps below slender upright posts and warns when lines from one joint overlap in perspective. When available, `scene_review` watches up to 24 IDs for cropping, occlusion and similar finishes that meet in the image. A gap can be intentional. Overlapping bounds can hide a broken joint. The model checks the actual image before editing.

Each inspection uses a model turn and can add cost. Leave room for three turns in `--max-turns` and at least one image in `--max-images`. Keep `scene_apply`, `scene_export_recipe` and `scene_look` enabled. The default tool set includes them.

On success, `visualReview.usage` reports review tokens already included in the session total. `visualReview.modelMs` measures time waiting for review model requests, including retries. It excludes rendering.

The JSON field `visualReview.passes` lists observations, decisions and edit counts. A pass marked `unchangedImage: true` means the PNG bytes stayed identical after a committed edit. If no version earns approval, the CLI withholds delivery and keeps the best reviewed draft after a normal stop. Missing images or exhausted turns can interrupt selection. On failure an existing PNG stays untouched. Pass a separate `--out` file when working from a valuable original.

This check covers the current still. Inspect animation frames and separate render jobs independently. A model can miss defects or accept an intentional crop that you dislike.

## Review a scene without a model

Run `crucible review scene.cru --out proof` for one preview. The command starts a private MCP server and requires Chrome.
Use a new directory. The source file stays unchanged.

1. For several angles or edits, save a plan as `views.json`.

```json
{
  "shots": [
    { "label": "Front", "camera": { "eye": [0, 1, 6], "target": [0, 1, 0] } },
    { "label": "Side", "camera": { "eye": [6, 1, 0], "target": [0, 1, 0] } }
  ]
}
```

2. Run `crucible review scene.cru --out proof --plan views.json`. Add `--assets <directory>` for local assets.
3. Inspect `proof/grid.png`. Open `proof/review.json` for the full [review](agent-review.md) and realism findings.

The plan accepts one to four `shots` with optional `motionTime` in seconds. Each view defaults to 384 by 216 pixels.
Use `width` and `height` from 64 to 480. The scene limit is 16 MiB and the plan limit is 1 MiB.

Optional `operations` apply up to 256 edits together before review and produce `proof/edited.cru`.
Use `watch` with up to 24 node IDs to flag hidden, offscreen or unreported targets at each sample.
For example, `{"watch":["button","dial"],"minVisiblePixels":16,"separate":true}` requires both parts to cover at least 16 pixels each and have a gap in this view.

The summary lists measurements and reports small parts, touching edges and unavailable measurements.
Use `insideFrame: true` to flag parts that touch the image border. Choose the threshold at the sampled resolution. Omit `separate` for intentional contact.
The grid omits timeline text. Check the entire pan in a [render job](agent-render-jobs.md) for cropped captions.

The command prints a JSON summary. Exit code 0 allows warnings, 1 reports failed checks or visibility gaps, and 2 means the command failed.
A pass covers only the sampled views and automated checks.

## Load tools on demand

Use `crucible agent "Compare three angles" --scene scene.cru --defer-tools` with a configured provider.
The agent first sees available tools for capability checks, inspection, asset search, previews, job status and results.
It can request up to eight more schemas per `load_tools` call. The selection stays within `--tools`.

With `--defer-tools`, previews use concise metadata if supported. A completed status keeps the job ID, state and available next tool. Request `response_format: "detailed"` for the full record.

During one run the agent blocks resubmitting the same scene revision with identical settings. Use the job ID to fetch the image. Failure, cancellation, interruption or release allows a retry.
The extra turn can cost more for short requests. Keep the default when the tool list is already small.

## Sign in

1. Run `npx crucible auth login` to open your browser and sign in for 250 free credits, with no card needed.
2. Run `npx crucible auth login --no-browser` on a headless machine to print the sign-in URL.
3. Run `npx crucible auth status` to print your remaining credits and account URL (`https://accounts.codepawl.com/account`).
4. Run `npx crucible auth logout` to sign out. It asks the accounts server to revoke the saved session, then removes it from this machine.

The CLI stores your session in `auth.json` inside `CRUCIBLE_CONFIG_DIR`. The default is `%APPDATA%\crucible` on Windows and `$XDG_CONFIG_HOME/crucible` on Linux and macOS. Only your own account can read the file. On POSIX systems, the directory uses mode `0700` and the file uses mode `0600`.

A session works only with the proxy that issued it. If `CRUCIBLE_AGENT_PROXY` names another host, the CLI asks you to sign in again. It does not send the token there.

For headless CI, set `CRUCIBLE_AGENT_TOKEN` instead of signing in with a browser. To connect your own external agent without signing in, use [crucible-mcp](mcp.md).

## Run the agent

Pass a prompt in quotes to create a new scene and save `scene.cru`.

```sh
npx crucible agent "Create a studio-lit ceramic mug" --out mug.cru
```

Pass `--scene` to open an existing `.cru` (or legacy `.json`) recipe before the first turn.

```sh
npx crucible agent "Add warm rim lighting" --scene mug.cru --out mug-lit.cru
```

## Pluggable AI routing & custom providers

By default `crucible agent` uses the managed `crucible` provider (`https://agent.codepawl.com`). Turns can go through 14 built-in providers (`crucible`, `openai`, `anthropic`, `openrouter`, `gemini`, `groq`, `cerebras`, `together`, `fireworks`, `deepseek`, `mistral`, `ollama`, `lmstudio`, `vllm`) or any OpenAI Chat Completions, OpenAI Responses or Anthropic Messages endpoint with ordered fallback hops and capability metadata (`vision`, `tools`, `streaming`):

```sh
# Inspect built-in/custom providers, capabilities, and credential readiness
npx crucible providers list

# Save a custom partner gateway or local OpenAI-compatible server
npx crucible providers add partner --base-url https://gateway.example/v1 --format openai --api-key-env PARTNER_API_KEY --model qwen2.5-coder:14b --attribution --fallback groq

# Query available models and verify endpoint latency/readiness (single or all in parallel)
npx crucible providers models openrouter --free
npx crucible providers test openrouter
npx crucible providers test --all

# Export and import secret-free portable routing profiles
npx crucible providers export --out team-routing.json
npx crucible providers import team-routing.json
# The import prints the host each provider sends to and which key it uses. It leaves your default provider alone;
# add --set-default to take the bundle's default too.
npx crucible providers import team-routing.json --set-default

# Run with automatic failover and attribution headers, or preview resolution via --dry-run
npx crucible agent "Create a faceted crystal pedestal" --provider openrouter --fallback groq:llama-3.3-70b-versatile --dry-run
```

Custom providers store only configuration metadata (endpoint URL, API format, default model, and environment variable name for credentials, never raw API key secrets) in `providers.json` inside the Crucible config directory. Routes with `--attribution` (or `openrouter` by default) include `HTTP-Referer: https://crucible.codepawl.com`, `X-Title: Crucible`, and `X-Crucible-Client` attribution headers. When an OpenAI-compatible model rejects vision images with HTTP `400`, the transport retries once with text tool outputs so text-only models keep working.

The built-in `openai` provider speaks OpenAI's Responses API (`--api-format openai-responses`), because OpenAI's reasoning models such as `gpt-6.2-astra` and `gpt-6.3-astra` call tools only there. Each request carries the whole conversation with `store: false`, so OpenAI keeps nothing between turns, and rendered views go back inside the tool result. The model's reasoning comes back encrypted and goes out again on the next turn to the same model, and each message keeps its `phase`, so the model does not take its own progress note for the final answer. A session file holds that encrypted reasoning; a run or a resumed session that moves to Claude or another model leaves it out. Every other provider keeps Chat Completions (`openai`), the format OpenAI-compatible gateways speak, and so does `--provider openai --base-url <url>` when the URL leaves `api.openai.com`. A provider you add yourself for `api.openai.com` needs `--format openai-responses` to call tools on these models. On a Chat Completions route to `api.openai.com` the output cap is sent as `max_completion_tokens`, which OpenAI's reasoning models require; other endpoints still get `max_tokens`.

- `crucible providers models` surfaces `[free]` tags and per-1M-token USD input/output pricing (`pricingPerMillion` in `--json`) when a gateway returns `/models` `pricing`.
- `crucible providers test --all` probes every configured provider in parallel, reports `freeModelsCount`, and includes `recommendations.fastestReady` and `recommendations.cheapestFree` sorted by latency.
- `crucible agent --json` sums gateway-reported turn cost (`usage.cost` / `usage.total_cost`) into `costUsd` when provided by compatible gateways.

### Partner & provider quick-start

| Provider / runtime | API key variable | Example command |
| --- | --- | --- |
| `openai` | `OPENAI_API_KEY` | `npx crucible agent "Build a lantern" --provider openai --model gpt-6.2-astra --effort high` |
| `openrouter` | `OPENROUTER_API_KEY` | `npx crucible agent "Build a lantern" --provider openrouter --model anthropic/claude-sonnet-5-5` |
| `together` | `TOGETHER_API_KEY` | `npx crucible agent "Build a crate" --provider together --model Qwen/Qwen2.5-72B-Instruct-Turbo` |
| `fireworks` | `FIREWORKS_API_KEY` | `npx crucible agent "Build a pedestal" --provider fireworks` |
| `deepseek` | `DEEPSEEK_API_KEY` | `npx crucible agent "Build a pillar" --provider deepseek --model deepseek-chat` |
| `groq` | `GROQ_API_KEY` | `npx crucible agent "Build a table" --provider groq --model llama-3.3-70b-versatile` |
| `mistral` | `MISTRAL_API_KEY` | `npx crucible agent "Build a bench" --provider mistral` |
| `ollama` / `lmstudio` / `vllm` | none (local loopback) | `npx crucible agent "Build a box" --provider ollama --model qwen2.5-coder:14b` |

## Options

| Flag | What it does |
| --- | --- |
| `--prompt-file <path\|->` | Read prompt instructions from a UTF-8 file (or `-` for stdin, up to 64 KiB) instead of an inline argument. |
| `--scene <in.cru>` | Load an existing `.cru` or `.json` scene recipe before the first turn. |
| `--out <out.cru>` | Write updated recipes here. Defaults to `--scene`, or `scene.cru`. |
| `--provider <name>` | Select a built-in or custom provider (`crucible` by default). |
| `--model <name>` | Use `haiku`, `sonnet`, `opus`, or an explicit model ID (`haiku` by default on `crucible`). |
| `--base-url <url>` | Override or set an `https://` (or loopback `http://`) AI API base URL. |
| `--api-format <name>` | Select the wire protocol: `anthropic`, `openai` (Chat Completions) or `openai-responses` (OpenAI Responses API). |
| `--api-key-env <VAR>` | Name the environment variable supplying the route API key. |
| `--fallback <target>` | Append a fallback route (`<provider>` or `<provider>:<model>`, up to 4). |
| `--attribution` | Send `HTTP-Referer` and `X-Title` attribution headers on non-managed routes. |
| `--effort low\|medium\|high` | Pass reasoning effort to compatible providers and include it in Studio `--events` status. On Claude routes it turns thinking on (see [Effort on Claude routes](#effort-on-claude-routes)). |
| `--tools <preset\|csv>` | Select `core` (15, default), `modeling` (18), `export` (21), `render` (23), `full` (26), or comma-separated tool names. |
| `--defer-tools` | Let the model load additional schemas on demand. |
| `--assets <dir>` | Forward a local GLB asset directory to `crucible-mcp`. |
| `--packs <dir\|none>` | Forward a data-only packs folder (or `none`) to `crucible-mcp`. |
| `--audio <dir>` | Forward an audio folder (`.wav`, `.mp3`, `.ogg`, `.flac`) to `crucible-mcp`. |
| `--memory <32..4096>` | Forward the per-job memory budget in MiB to `crucible-mcp`. |
| `--gpu-queue <cmd>` | Forward an external GPU queue wrapper executable to `crucible-mcp`. |
| `--max-images <0..10>` | Keep only the newest preview screenshots in model context, replacing older ones with text notices (`2` by default). |
| `--max-tokens <256..64000>` | Maximum output tokens per model turn (`16000` by default). |
| `--timeout <10..600>` | Per-request timeout in seconds (`120` by default). |
| `--session <file.json>` | Load and atomically save multi-turn conversation history (images stripped) for follow-up runs. |
| `--render <out.png>` | Capture a preview PNG via `scene_look` once the agent finishes and write it atomically. |
| `--visual-review` | Inspect and repair the PNG before saving it. Requires `--render` and a vision model. |
| `--reference <path>` | Send a local PNG or JPEG with the draft and each visual review. |
| `--adaptive-effort` | Opt into effort changes during `--staged` runs. Omit for hosts without reasoning controls. |
| `--staged` | Check a clay copy and budget repeated geometry. Requires `--reference` and `--visual-review`. |
| `--review-effort low\|medium\|high` | Override reasoning effort during visual review only. |
| `--export-glb <out.glb>` | Export the final scene via `scene_export_glb` and write the GLB atomically. |
| `--export-web <out-dir>` | Export a static playable web build via `scene_export_web` into this folder. |
| `--events` | Emit Studio `agentChat`-compatible NDJSON events (`status`, `text`, `step`, `notice`, `done`, `stopped`, `error`) to stdout with SSE streaming enabled. |
| `--no-stream` | Disable SSE token streaming and wait for full JSON completion responses. |
| `--dry-run` | Print resolved route chain, credential readiness, and tools without calling any LLM. |
| `--max-turns <1..60>` | Stop after this many model turns. Defaults to `30`. |
| `--backend cpu|gpu` | Select the renderer backend for `crucible-mcp`. Defaults to `gpu`. |
| `--jobs <dir>` | Pass a render job folder to `crucible-mcp`. |
| `--json` | Print one JSON summary object to stdout. |
| `--quiet` | Suppress progress lines on stderr. |
| `--debug` | Print one stderr line per model request and tool call: provider, model, attempt, status and time, plus the version, the run id and the host of each route. It works with `--json` and `--events`, and prints no key, token or prompt. Paste it into a bug report. |
| `--` | Ends the options: the one argument after it is the prompt, so a prompt may start with `--`. |

## Effort on Claude routes

`--effort low|medium|high` makes the agent think before it answers on the `crucible` provider and on any direct Claude route (`--api-format anthropic`). Without `--effort` the request is the same as before.

| Claude model | Fields sent with `--effort <level>` |
| --- | --- |
| Opus 4.6 and later, Sonnet 4.6 and later, Haiku 5 and later, Fable, Mythos (the `haiku`, `sonnet` and `opus` aliases included) | `thinking: {"type": "adaptive"}` and `output_config: {"effort": "<level>"}` |
| Claude 3.7 to 4.5 (fixed thinking budget) | `thinking: {"type": "enabled", "budget_tokens": N}` with N of 1024, 4096 or 16000 for `low`, `medium` or `high`, cut to `--max-tokens` minus 1 when that is lower. No `output_config`, because these models reject it. |
| Claude 3.5 and older | Nothing: these models have no thinking, so `--effort` is ignored. |

An older model needs `--max-tokens` above 1024 to think. With less, the agent stops before sending and says so. A model id it does not recognise is treated as a current model.

The agent keeps the model's thinking blocks, streamed or not, and sends them back unchanged on the next tool-use turn, as the Claude API requires. It sends no sampling settings, so thinking has no sampling conflict. Chat Completions routes send `reasoning_effort`, and the Responses API route sends `reasoning.effort`.

## Environment variables

| Variable | What it does |
| --- | --- |
| `CRUCIBLE_AGENT_TOKEN` | Bearer token for headless CI runs on the managed `crucible` provider. |
| `CRUCIBLE_AI_PROVIDER` | Default provider override when `--provider` is omitted. |
| `CRUCIBLE_AI_BASE_URL` | Custom `https://` (or loopback `http://`) AI API base URL override. |
| `CRUCIBLE_AI_FORMAT` | Override AI protocol format (`anthropic`, `openai` or `openai-responses`). |
| `CRUCIBLE_AI_API_KEY` | API key for ad-hoc `--base-url` / `CRUCIBLE_AI_BASE_URL` endpoints. |
| `CRUCIBLE_AI_MODEL` | Model override when `--model` is omitted. |
| `CRUCIBLE_AI_FALLBACKS` | Comma-separated fallback targets when `--fallback` is omitted. |
| `CRUCIBLE_CONFIG_DIR` | Directory that stores `auth.json` and `providers.json`. |
| `CRUCIBLE_ACCOUNTS_ISSUER` | Custom OAuth issuer URL. |
| `CRUCIBLE_AGENT_PROXY` | Custom agent proxy base URL. |
| `CRUCIBLE_NO_PROMO` | Set to `1` to hide promotional credit notices. |

## How scene files update

The CLI spawns `crucible-mcp` over stdio using the `--tools` preset you select (`core` by default, or `modeling`, `export`, `render`, `full`).
After each mutating tool succeeds, the CLI exports the recipe and writes it atomically to `--out`.
Your scene file stays valid JSON even if a later turn fails or hits `--max-turns`.
In long runs, older preview images beyond `--max-images` become short text placeholders, so context use stays bounded.
The optional `--render`, `--export-glb` and `--export-web` outputs are written after the agent finishes.

## Running out of turns

A run ends with a saved scene and a short summary instead of stopping mid-edit.
When about 20 percent of `--max-turns` is left (at least 1 turn, at most 8), the agent adds one short notice to the next model request.

It says how many turns remain. It asks the model to finish the current edit, save the scene and summarize what is done and what is left.

With `--max-turns 10` the notice goes out with turn 9. The agent adds it after the previous results and never rewrites earlier messages, so the request cache stays valid. It works the same on the Anthropic and OpenAI routes.

A run that ends before that turn sends exactly the requests it sent before.

The threshold is `WRAP_UP_TURN_FRACTION` in `bin/crucible-agent-wrap-up.mjs`. There is no total time limit. `--timeout` bounds one model request.

If the run still reaches `--max-turns`, it exits with code 1. It prints that it stopped at the limit and where it saved the scene (`--out`). To continue, run again with a higher `--max-turns` (up to 60) and the same `--session <file.json>`.

## Streaming & Studio event bridge (`--events`)

Interactive runs and `--events` runs stream tokens over Server-Sent Events (SSE) on Anthropic Messages, OpenAI Chat Completions and OpenAI Responses routes. If an endpoint replies with plain JSON, the agent falls back cleanly. Pass `--no-stream` to opt out.

`--events` prints one JSON line per event, matching Studio's `crucibleShell.agentChat` contract:

| Event | Fields and meaning |
| --- | --- |
| `status` | `model`, `provider`, `modelId`, `effort`, `mode`, `models` candidate list |
| `text` | Incremental streamed text deltas |
| `step` | Concise tool action labels, with `nodeId` when an edited object is targeted |
| `notice` | Route failover notices |
| `done`, `stopped`, `error` | The end of the run. `stopped` is a graceful `SIGINT` or `SIGTERM` cancellation |

## Setup diagnostics (`crucible doctor`)

Run `npx crucible doctor` to audit these points:

- Node.js and browser availability
- MCP configs across all documented harnesses, a live MCP handshake probe, and recent MCP activity and errors
- the `--assets` and `--jobs` directories, `--memory` and optional packages
- Crucible skills, active AI provider credentials and update status

Run `npx crucible doctor --fix [--client <name>] [--tools <preset>]` to create missing directories and register or configure MCP clients. It writes a `.bak` backup first (see [mcp.md](mcp.md)).

## Convert a mesh file (`crucible convert`)

Run `npx crucible convert chair.obj --to stl --unit mm --up z`. Crucible writes `chair.stl` next to the input. It prints the triangle count and the size of the box around the mesh in the output unit. No agent, browser or app is needed.

```sh
crucible convert box.stl --to obj --from-unit mm
# Wrote /work/box.obj (with /work/box.mtl): 12 triangles, 2 x 1 x 3 m (x, y, z).
```

- The input is an OBJ, STL or PLY file. GLB input is not supported yet.
- The output is OBJ, STL, PLY or GLB. `--to` names it, or the extension of `--out` does. Without `--out` the file gets the input name and the new extension. An OBJ also writes its `.mtl` file beside it.
- `--from-unit` and `--from-up` describe the input file. `--unit` and `--up` describe the output file. The defaults are metres and Y up. Many STL files are in millimetres, so pass `--from-unit mm` for those.
- GLB output is always metres with Y up.
- The command stops when an output file already exists. Pass `--force` to replace it.
- `--json` prints one object with `out`, `files`, `format`, `triangles`, `size`, `unit` and `up`.
- A read error is the reader's own message, such as the OBJ line that is wrong. A file over 256 MiB, or with more vertices or triangles than the readers allow (1,000,000 each), is refused. Exit code 1 means the command failed.

## Check that a mesh file is sound (`crucible inspect`)

Run `npx crucible inspect part.obj`. The first line says "sound" or how many problems and warnings Crucible found. Then it lists the numbers behind the answer and what to fix. It runs the mesh check that `mesh_inspect` and Studio use, on a file, with no agent, browser or app.

```sh
crucible inspect open-box.obj
# 0 problems, 1 warning
# open-box.obj, 1 object
#
# Values
#   vertices                       8
#   edges                         12
#   faces                          5
#   triangles                      0
#   quads                          5
#   n-gons                         0
#   loose parts                    1
#   loose vertices                 0
#   boundary edges                 4
#   non-manifold edges             0
#   non-manifold vertices          0
#   degenerate faces               0
#   duplicate vertices             0
#   inconsistent edges             0
#   inverted parts                 0
#   size (x y z)           1 x 1 x 1
#   surface area                   5
#   volume                 none, the surface is not closed
#
# Problems
#   warning  4 boundary-edge: Open surface. Run fill_holes to cap each boundary loop, or add solidify if the part must be closed.
```

- Crucible refuses a glTF that points at a file or an address outside itself. Export a GLB so the file is read alone. Lengths, areas and volumes use the unit of the file.
- For `.cru` and `.json` scene files, the geometry linter gate runs by default (`--linter off` skips it). Example: `crucible inspect scene.cru --json --max-problems 5`.
- An error makes the exit code 1: a non-manifold edge, inconsistent winding, an inside-out part, a zero-area face. A warning, such as an open surface (`boundary-edge`) or a loose vertex, is listed but leaves the exit code 0. `--strict` makes warnings fail too, so a script can demand a closed surface. The split is the one `mesh_inspect` draws, where `ok` is false only for errors.
- A file with several objects gets one total at the top and one verdict with its problems for each object. The exit code follows the worst of them.
- `--max-problems <n>` (default 20) caps the listed problems and warnings and says how many more there are.
- `--json` prints one JSON object and nothing else: `ok`, `errors`, `warnings`, `values`, `problems` and `objects`. Each object has the same fields. A usage or read error still exits 2 with a plain message on stderr and nothing on stdout.
- STL and PLY vertices are welded on read, so a closed mesh reports as closed. The output has no colour.
- In a script, `lintMeshWithValues(mesh)` from `crucible/addons/mesh` returns the same `values`. Every `lintMesh` result carries `warnings`, the number of findings that do not turn `ok` off.

| Exit code | Meaning |
| --- | --- |
| 0 | Sound |
| 1 | A problem was found. With `--strict`, a warning counts too |
| 2 | The command or the file cannot be used: a missing file, an unknown extension or a file over 256 MiB |
