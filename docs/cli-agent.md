# Command line agent

The `crucible` command can run a headless AI agent from your terminal. It builds or edits a scene from a prompt and writes the recipe JSON to a file after each edit. The same `crucible` command also converts and checks mesh files.

This is one of three ways in. Studio is the app, `crucible-mcp` connects an agent you already use ([MCP guide](mcp.md)), and the library is for code. The command line agent suits one-off and scripted edits.

| Command | Result |
| --- | --- |
| `npx crucible agent "<prompt>"` | A recipe file, and optionally a PNG, a GLB or a web build |
| `npx crucible convert <file>` | A mesh in another format |
| `npx crucible check-print <file>` | A print readiness verdict |
| `npx crucible inspect <file>` | A mesh soundness report |
| `npx crucible doctor` | A setup audit |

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
| `--tools <preset\|csv>` | Select `core` (15, default), `modeling` (19), `export` (21), `render` (24), `full` (all), or comma-separated tool names. |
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

- The input is an OBJ, STL or PLY file. GLB input is not supported yet. A `.3mf` input is refused with a message that says reading 3MF is out of scope.
- The output is OBJ, STL, PLY, 3MF or GLB. `--to` names it, or the extension of `--out` does. Without `--out` the file gets the input name and the new extension. An OBJ also writes its `.mtl` file beside it.
- `--from-unit` and `--from-up` describe the input file. `--unit` and `--up` describe the output file. The defaults are metres and Y up. Many STL files are in millimetres, so pass `--from-unit mm` for those.
- GLB output is always metres with Y up. 3MF output is always millimetres with Z up, so `--unit` and `--up` with `--to 3mf` are refused.
- Slicers prefer 3MF because it carries the unit: `crucible convert chair.obj --out chair.3mf`. The parts keep their position and do not move onto a print bed. An open mesh is written as it is.
- The command stops when an output file already exists. Pass `--force` to replace it.
- `--json` prints one object with `out`, `files`, `format`, `triangles`, `size`, `unit` and `up`.
- A read error is the reader's own message, such as the OBJ line that is wrong. A file over 256 MiB, or with more vertices or triangles than the readers allow (1,000,000 each), is refused. Exit code 1 means the command failed.

## Check a mesh file before you print it (`crucible check-print`)

Run `npx crucible check-print part.stl`. The first line says whether the file is ready to print. Then Crucible prints one line for each check with the measured number. No agent, browser or app is needed.

```sh
crucible check-print part.stl --up z --bed 220x220x250
# Not ready: 1 problem
# part.stl, read as mm, z up.
# Fail  Closed surface: no, the surface has holes or loose edges. Fill the holes in your modelling program so the slicer can tell inside from outside.
# Pass  Wall thickness: thinnest wall 29.94 mm, at least 0.8 mm everywhere it was measured.
# Pass  Overhang: 0% of the surface leans past 45 degrees.
# Pass  Size: 30 x 10 x 30 mm, fits the bed.
```

- The input is an OBJ, STL or PLY file. GLB input is not supported yet. An OBJ with several objects is checked as one merged object, and the output says how many parts it merged.
- STL and OBJ files carry no unit, so the command reads them as millimetres. Pass `--unit cm|m|in|ft` when the file uses another unit. The output names the unit it assumed. `--up z` turns a Z up file upright, as `convert --from-up z` does.
- `--min-wall` (default 0.8 mm) and `--bed <x>x<y>x<z>` are lengths in the file unit. `--max-overhang` is an angle in degrees from vertical (default 45). The checks are the ones `mesh_inspect` runs with `print` (see [mesh.md](mesh.md#check-a-model-before-you-print-it)).
- A failing check adds one sentence on what to do. The output has no colour when it is not a terminal or when `NO_COLOR` is set.
- `--json` prints one JSON object and nothing else. It holds the library check result plus `file`, `unit`, `fileUp` and `parts`.

| Exit code | Meaning |
| --- | --- |
| 0 | The file is ready |
| 1 | A check failed |
| 2 | The command or the file cannot be used: a missing file, a wrong `--unit` or a file over 256 MiB |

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

- The input is an OBJ, STL, PLY, GLB, glTF mesh or a `crucible.scene` (`.cru` or `.json`) file, picked by its extension. 3MF input is not supported yet. Crucible refuses a glTF that points at a file or an address outside itself. Export a GLB so the file is read alone. Lengths, areas and volumes use the unit of the file.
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
