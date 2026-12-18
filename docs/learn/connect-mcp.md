# Connect the MCP server

This page connects the Crucible MCP server to an AI agent harness, the program that runs the agent, such as Claude Code or Cursor. Then the agent builds a scene and shows you a picture of it.

![The first look that an agent gets back from scene_look: a table top on one leg](/docs-media/agent-scene-look.webp "The agent builds the scene with tool calls and reads this picture to check it.")

## The shortest path

You need Node.js 20.19 or later (`node --version`) and Google Chrome or another Chromium. The server does not download a browser.

For Claude Code, run one command. Everything after `--` is the launch command:

```sh
claude mcp add --transport stdio crucible-scene -- npx -y --package @codepawlhq/crucible crucible-mcp --backend gpu --memory 192
```

For another harness, add this entry to its config file. The table below names the file for each harness:

```json
{
  "mcpServers": {
    "crucible-scene": {
      "command": "npx",
      "args": ["-y", "--package", "@codepawlhq/crucible", "crucible-mcp", "--backend", "gpu", "--memory", "192"]
    }
  }
}
```

To check that the server starts, run this command. It downloads the package and prints its version, for example `0.27.0`:

```sh
npx -y --package @codepawlhq/crucible crucible-mcp --version
```

## Find your harness

| Harness | Config file | Key | What differs from the entry above |
| --- | --- | --- | --- |
| Claude Code | `.mcp.json` in the project root, or the command above | `mcpServers` | None. See the notes below. |
| Claude Desktop | macOS `~/Library/Application Support/Claude/claude_desktop_config.json`, Windows `%APPDATA%\Claude\claude_desktop_config.json`, Linux `~/.config/Claude/claude_desktop_config.json` | `mcpServers` | None. Restart the app completely. |
| Cursor | `.cursor/mcp.json` or `~/.cursor/mcp.json` | `mcpServers` | None. |
| VS Code | `.vscode/mcp.json` or `mcp.json` in your user profile | `servers` | Add `"type": "stdio"`. |
| OpenAI Codex CLI | `~/.codex/config.toml` or `.codex/config.toml` | `[mcp_servers.crucible-scene]` | TOML, see below. |
| Gemini CLI | `~/.gemini/settings.json` or `.gemini/settings.json` | `mcpServers` | Add `"timeout": 120000`. Keep `trust` at `false`. |
| Google Antigravity | `~/.gemini/config/mcp_config.json` or `<workspace>/.agents/mcp_config.json` | `mcpServers` | None. |
| Cline | IDE: MCP Servers, Configure tab. CLI: `~/.cline/data/settings/cline_mcp_settings.json` | `mcpServers` | Add `"disabled": false` and `"autoApprove": []`. |
| Zed | `zed: open settings file` | `context_servers` | Add `"env": {}`. |

Windsurf has no row. Its documentation pages now redirect to Devin Desktop, which names `.devin/mcp_config.json` and `~/.config/devin/mcp_config.json`. If you use Devin Desktop, put the same `mcpServers` entry in one of those two files.

### Notes for Claude Code

The plugin adds the server and the `build-crucible-scene` and `render-crucible-media` skills:

```text
/plugin marketplace add codepawl/crucible
/plugin install crucible@crucible
```

The `claude mcp add` command writes to your local scope. Add `--scope project` to write a `.mcp.json` file that you can commit, or `--scope user` to use the server in every project. Claude Code asks you to approve a server from `.mcp.json` the first time you run `claude` in that folder. Run `claude mcp get crucible-scene` to see its status. Inside a session, `/mcp` shows the same list. If the server needs more time to start, set `MCP_TIMEOUT=60000` before `claude`.

### VS Code

VS Code runs MCP servers for GitHub Copilot chat. To see the tools, open Chat, then Customizations, then Tools.

```json
{
  "servers": {
    "crucible-scene": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "--package", "@codepawlhq/crucible", "crucible-mcp", "--backend", "gpu", "--memory", "192"]
    }
  }
}
```

### OpenAI Codex CLI

The default start timeout is 10 seconds, so the first `npx` download can fail without `startup_timeout_sec`. The default tool timeout is 60 seconds.

```toml
[mcp_servers.crucible-scene]
command = "npx"
args = ["-y", "--package", "@codepawlhq/crucible", "crucible-mcp", "--backend", "gpu", "--memory", "192"]
startup_timeout_sec = 60
tool_timeout_sec = 120
```

You can also add the server from the shell:

```sh
codex mcp add crucible-scene -- npx -y --package @codepawlhq/crucible crucible-mcp --backend gpu --memory 192
```

### Zed

Zed calls MCP servers context servers. You can also use Settings, then AI, then MCP Servers, then Add Server.

```json
{
  "context_servers": {
    "crucible-scene": {
      "command": "npx",
      "args": ["-y", "--package", "@codepawlhq/crucible", "crucible-mcp", "--backend", "gpu", "--memory", "192"],
      "env": {}
    }
  }
}
```

The Cline CLI can add the server too: `cline mcp add crucible-scene --yes -- npx -y --package @codepawlhq/crucible crucible-mcp --backend gpu --memory 192`. In the Antigravity CLI, type `/mcp` to see the status of each server.

Sources: [Claude Code](https://code.claude.com/docs/en/mcp), [Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers), [Cursor](https://cursor.com/docs/mcp), [VS Code](https://code.visualstudio.com/docs/copilot/reference/mcp-configuration), [Codex](https://developers.openai.com/codex/mcp), [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md), [Antigravity](https://antigravity.google/docs/mcp), [Cline](https://docs.cline.bot/mcp/mcp-overview), [Zed](https://zed.dev/docs/ai/mcp).

## What the server is

`crucible-mcp` is a local program. The harness starts it and talks to it over stdin and stdout. It has no network listener for MCP.

The server holds a few open scenes and uses the last one you used when a call has no `sessionId`. When the agent calls `scene_create`, the server starts your installed Chrome in the background and renders the scene there. It gives the agent 26 tools to build, look at and export the scene. The tools take JSON, and they never run code that the agent writes.

## Launch options

`--backend` is `gpu` or `cpu`. Use `cpu` on a machine with no graphics card or on a remote machine. `--memory` is the render budget in MiB, from 32 up to half of the machine's RAM, at most 4096. The server default is 192. Pass `256` or higher on machines with 8 GiB or more RAM. These options are optional:

| Option | Value | What it does |
| --- | --- | --- |
| `--renderer` | `auto` or `webgl2` | With `--backend gpu`, `auto` (the default) draws `scene_look` on WebGPU when the scene allows it and on WebGL2 otherwise. `webgl2` keeps every look on WebGL2. See [the device policy](../device-policy.md#the-mcp-preview). |
| `--browser` | Path to a Chrome or Chromium executable | Use a browser other than the installed Google Chrome. |
| `--assets` | Absolute path to a folder of GLB files | Lets the agent place those models. |
| `--jobs` | Absolute path to a private folder | Turns on the render job tools for PNG, image sequences and MP4. |
| `--gpu-queue` | Absolute path to a queue command, or a JSON array such as `["bash","/path/queue.sh"]` | Looks, reviews, bakes and render jobs wait for your own GPU queue before they use the card. Details in [the MCP guide](../mcp.md). |
| `--gpu-queue-wait` | Seconds, 1 to 3600 | Longest wait for the queue. The default is 600. |
| `--ffmpeg` | Absolute path to FFmpeg | Sets the encoder for MP4 jobs. FFmpeg on `PATH` works without it. |
| `--audio` | Absolute path to a folder of sound files | Lets video jobs add sound. |

`crucible-mcp --help` prints the same list. Add `@<version>` after the package name to pin a version, as in `@codepawlhq/crucible@0.27.0`.

### The node form

The first `npx` run downloads the package, which can take longer than a harness waits for a server to start. A harness on Windows can also fail to start `npx`. In both cases, install the package once and start Node directly:

```sh
npm install crucible@npm:@codepawlhq/crucible
```

Then replace `command` and `args` in any snippet above with the absolute path of Node and of the installed script. This example is for Windows:

```json
{
  "command": "C:/Program Files/nodejs/node.exe",
  "args": ["C:/projects/my-scene/node_modules/crucible/bin/crucible-mcp.mjs", "--backend", "gpu", "--memory", "192"]
}
```

On macOS and Linux, use the output of `which node` as the command. Use forward slashes in JSON on Windows. A backslash needs a second backslash. A desktop app does not read your shell `PATH`, so it can start a different Node than your terminal does. If the server does not appear in Claude Desktop, use this form.

## Check that it works

First, ask the harness to list its MCP tools. You must see 26 tools whose names start with `scene_`, `mesh_` or `scene_render_`. Some harnesses add the server name in front, for example `mcp__crucible-scene__scene_look` in Claude Code.

Then give the agent this prompt:

```text
Use Crucible to build a small wooden table with a top and four legs. Show me a picture of it.
```

The agent calls these tools in this order. [Working with agents](#agent-workflows) shows the real result of each call.

| Step | Tool | What it does |
| --- | --- | --- |
| 1 | `scene_capabilities` | Reads the limits. |
| 2 | `scene_create` | Makes the scene. This call starts Chrome. It took 1.2 seconds with the `cpu` backend in a local test. |
| 3 | `scene_look` | Returns a PNG picture and a small JSON record. |

If the agent answers with JavaScript instead of tool calls, the server is not connected. Run `npx @codepawlhq/crucible doctor`, or open the harness's MCP status view to read the error.

## Troubleshooting

`npx @codepawlhq/crucible doctor` checks Node.js, Chrome or Chromium, all 9 harness configs and the Claude Code plugin. It tests a live MCP handshake, reads the last recorded `crucible-mcp` error or handshake time, and checks for newer releases. Add `--fix --client <name>` to write or repair a config with a `.bak` backup. The names are `claude`, `project`, `claude-desktop`, `cursor`, `vscode`, `gemini`, `antigravity`, `cline` and `zed`.

| Symptom | Fix |
| --- | --- |
| The server never appears. | Run the launch command in a terminal. If it works there and not in the harness, the harness uses another `PATH` or another Node. Use the node form. |
| The server times out on first start. | The first `npx` run downloads the package. Install it once with the node form, or raise the harness start timeout. |
| Node is too old. | The package needs Node 20.19 or later. Use the Node that the harness starts, not only the one in your terminal. |
| `scene_create` fails. | The server could not start Chrome or the preview page. Install Google Chrome, or pass `--browser` with the path of a Chromium executable. The cause is in the harness MCP log. |
| A sandbox blocks the tool. | The server starts a browser and serves its preview page on the loopback interface. Allow both for this server, or run the harness without that sandbox. |
| The connection breaks with a parse error. | The server writes only MCP messages to stdout. Do not wrap the launch command in a script that echoes text. |
| Render job tools are missing. | The job tools need `--jobs` with an absolute path to a private folder. |
| A tool call asks for approval each time. | This is the harness policy. Approve the read-only tools `scene_look`, `scene_inspect` and `scene_capabilities` once, and review the rest. |

## Security limits

The server is built so that an agent cannot do more than build scenes:

- No tool runs JavaScript or any other code from the agent. Every argument is checked against a schema before it runs.
- No tool takes a remote URL. Remote asset requests are blocked in the preview page.
- No tool takes a file path for output. Render jobs and GLB exports go to a fixed folder under `--jobs` with names that the server picks.
- Models load only from the `--assets` folder, and only as self-contained GLB files within fixed size limits.
- The only text that reaches a shader is a bounded fragment snippet in `postPasses`, which a strict validator checks first.
- The process runs below normal priority, so it does not slow down your other work.

Give `--jobs` and `--assets` folders that hold nothing private. The [MCP reference](/mcp-reference.md) lists every limit.
