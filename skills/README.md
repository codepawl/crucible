# Use crucible with your agent

Choose a skill by the next action. Keep the model and reasoning settings you use in your host.

- [Build a scene](build-crucible-scene/SKILL.md) covers modelling, materials, lighting, camera previews, meshes and editable exports.
- [Render media](render-crucible-media/SKILL.md) covers final stills, render passes, video and existing jobs.

If the host loads skills, install the two folders with their references. Otherwise open the relevant guide as Markdown.
For MCP, connect the host to `crucible-mcp` over stdio and check the tools it lists. Start with the smallest [tool set](../docs/mcp.md) that supports the task.
For a terminal without MCP, see the [CLI guide](../docs/cli-agent.md). A text-only agent can report measurements and provide images for someone to review.

## What it runs

The MCP server starts on your computer with `npx -y -p @codepawlhq/crucible@<version> crucible-mcp`. The first start downloads that exact version of the `@codepawlhq/crucible` package from npm. Rendering uses a local headless Chrome, so you must install Chrome first.

The server reads and writes files only on your computer. It sends no scene data to CodePawl or to another service. The MCP tools accept no arbitrary code and no remote asset URLs.

One time a day, the server asks the npm registry for the newest version of `@codepawlhq/crucible` and tells you when an update is available. To turn off this check, set `CRUCIBLE_NO_UPDATE_CHECK=1`.

## Measure skill discovery in a checkout

Run `node scripts/eval-skill-routing.mjs <model> <port>` against a local OpenAI-compatible chat server.
Add `--enum` if the server accepts JSON Schema string choices.
The runner sends only names and descriptions before selection. It then supplies the selected skill and a fixed tool menu.

Use `--evaluation` for new requests that fit the original twelve tools, including unrelated requests.
Use `--direct` to select one tool and infer its skill from the [compact menu](routing.md).
This cuts a model turn for common actions. Use the two-stage route for requests outside this menu.

To use the menu in your own host, import `chooseRoute` from `scripts/skill-routing-menu.mjs`.
Call `chooseRoute(availableNames, request, choose)` with the names returned by the server.
The async callback `choose(context, choices, request)` returns `{ answer }` with one tool name or `none`.

Load the returned skill and validate arguments before calling a tool.
Treat a null skill as an invalid prediction. Never execute the returned text.

For a host with its own model access, import `benchmarkRouting` and `readSuite` from `scripts/benchmark-skill-routing.mjs`.
Pass `{ cases: readSuite('development'), complete }`. The async callback `complete(prompt, stage)` returns the response text.

Start a fresh conversation per stage. The first stage sees the catalog and all requests.
Later stages see one skill body and the requests routed to it. A missing or invalid label counts as a miss.

Use `readSuite('transfer')` for all public tools, CLI tasks and questions across languages.
The local runner also accepts `--transfer`. With `--direct` it scores MCP and unrelated requests only.

Use `readSuite('evaluation')` after freezing both skills. It includes CLI tasks and explanation-only requests.
Keep batched results separate from single-request scores. Write fresh cases before tuning against a published evaluation set.

Each JSON line reports the choice, time and token usage when available. Compare the same model and settings across revisions.
The runner scores exact names and includes unrelated requests. It never executes predictions.
Use `scripts/run-skill-evals.mjs` separately for the four Claude tasks with preloaded skills.

## Install the Claude Code plugin

```text
/plugin marketplace add codepawl/crucible
/plugin install crucible@crucible
```

Guides for each feature are at [crucible.codepawl.com](https://crucible.codepawl.com). The plugin is MIT licensed.
