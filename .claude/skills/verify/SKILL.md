---
name: verify
description: Prove a Crucible change works from a fresh clone, headless, with test data only. Use before you report a change as done or open a pull request, and when asked to "verify", "prove it works" or "show it running".
---

# Verify a change

A passing `bash scripts/check.sh` says the gates hold. It does not say the change does what it should. For every change,
exercise the part you changed, try one input that should fail, and paste the real output or attach the screenshot.

## Set up from a fresh clone

```sh
npm ci                      # Node 20.19 or later; CI uses Node 24 and `npm ci --ignore-scripts`
npm run build:lib           # the MCP server and its tests import build/ and build/mcp
```

Headless pages need Chrome. `scripts/drive.mjs` looks for it at the Windows install path, so on Linux or macOS set
`CHROME_PATH` first, for example `export CHROME_PATH=/usr/bin/google-chrome`.

There is no database and no seed step. The test data is in the repository:

- `tests/fixtures/*.recipe.json`: `crucible.scene` recipes, such as `demo-room.recipe.json` (57 nodes).
- `scripts/agent-preview-fixture.mjs`: the scene the MCP smoke builds.

Never point a check at a real user file, a remote URL or a production account.

## Start

| What | Command |
| --- | --- |
| Site and pages (Vite) | `npm run dev -- --port 5297 --strictPort` |
| MCP server (stdio) | `npm run mcp` |
| CLI | `node bin/crucible.mjs <command>` |

Start the site from this checkout and pass `--origin http://127.0.0.1:5297` to every page check. Without `--origin`,
`scripts/drive.mjs` uses any server already answering on 127.0.0.1:5173, which may be another checkout's old code.

## Exercise the change

Pick the row that matches what you changed. The page and CLI commands below were run on Windows and gave the output shown.
On Linux the page commands are untested: `scripts/drive.mjs` starts Chrome with Windows GPU flags.

**A page or the renderer.** Find the page id in `FEATURES.md` or with `node scripts/drive.mjs list`, then:

```sh
node scripts/drive.mjs shot recipes --origin http://127.0.0.1:5297 --out artifacts/verify/recipes.png
node scripts/drive.mjs console recipes --origin http://127.0.0.1:5297
# recipes: no console errors      (exits 1 and prints them when there are any)
```

Open the PNG and look at the part you changed. Attach it to your report.

**A CLI command or the recipe format.** Run it on a fixture:

```sh
node bin/crucible.mjs inspect tests/fixtures/demo-room.recipe.json
# 1 problem, 28 warnings
# demo-room.recipe.json, 57 nodes, 56 parts
```

**An MCP tool.** `npm run smoke:mcp` drives the real server over stdio on the fixture scene and writes its renders to
`artifacts/mcp-*.png`. It is the slowest check here: run it when you changed `src/agent-*`, `src/mcp*` or `bin/`, not for
every change.

**Library code with no surface.** Run the tests that reach it: `npm run test:affected -- src/<file>.js`.

## Try one thing that should fail

Give the changed part one bad input and show that the error says what failed and what to pass instead. Example:

```sh
mkdir -p artifacts/verify
echo '{"bad":1}' > artifacts/verify/bad.cru
node bin/crucible.mjs inspect artifacts/verify/bad.cru
# crucible inspect: bad.cru: expected a crucible.scene (.cru or .json) recipe with "format": "crucible.scene".
# exit code 2
```

A bad input that is accepted silently, or an error that does not name the fix, is a bug to report.

## Report

- The commands you ran and their real output, trimmed to the lines that matter.
- The screenshot path for anything people see.
- What you could not run and why (no Chrome, no GPU), instead of a guess.
- Looks (shaders, lighting, materials, post) still need the maintainer's eye on a rendered still (`.claude/rules/look.md`).
