# Addons from other people

A code addon is an npm package that extends Crucible through the extension points it already has. Crucible's own addons (`crucible/addons/*`) are first-party. This page is the contract for third-party ones.

The [Marketplace page](https://crucible.codepawl.com/marketplace.html#addons) lists every first-party addon by area with its import line. Each one needs a row in `src/addon-catalog.js` with a name, an area and a one-line summary. A test fails when an `./addons/*` export has none.

## Security

A code addon runs with the full rights of your page or Node process. It can read files, use the network and change anything in the scene. The MCP server loads one only when its owner allowlists it at startup ([below](#the-mcp-server-and-addons)), never from a tool call. Install only addons you trust, and read what an addon does before you add it.

## The contract

An addon package must meet these four rules:

| Rule | Why |
| --- | --- |
| List `@codepawlhq/crucible` under `peerDependencies` | The addon shares the host's copy instead of bundling its own |
| Put `crucible-addon` in `keywords` | A search by that keyword finds it |
| Set a SPDX `license` | The license is clear to every user |
| Add a `crucible` field to `package.json` | The field states what the addon needs |

The `crucible` field looks like this:

```json
"crucible": {
  "range": ">=0.19.0 <1.0.0",
  "extensionPoints": ["registerController"],
  "bundleBytes": 2048
}
```

`range` is the Crucible versions it was tested with (comparators such as `>=0.19.0 <1.0.0`, or `^0.19.0`). `extensionPoints` lists every point it uses. `bundleBytes` is the size of the entry file: the `"."` entry of `exports` (a string, or its `import` or `default` condition), else `main`. The MCP server runs the same check and skips an addon whose entry is missing or larger than `bundleBytes`.

The manifest lives in `package.json` and not in a separate `crucible-addon.json`. The npm registry returns the whole `package.json` of each version, so a listing reads the range and points without unpacking the tarball. There is no second file to forget to publish.

The Marketplace addon list comes from the npm keyword search. An entry without a publishable package name is skipped, so one bad listing does not hide the rest.

## Extension points

These are the ways code can extend Crucible today, and the only names the `extensionPoints` list accepts:

| Name | What the addon calls | Import |
| --- | --- | --- |
| `registerController` | `registerController(kind, factory)`: a controller kind (a boat, a ball) | `crucible/addons/player` |
| `registerCameraRig` | `registerCameraRig(kind, factory)`: a camera rig kind | `crucible/addons/player` |
| `userPass` | a GLSL `userPass(vec2 uv)` fragment set on `renderer.userPasses` ([user passes](user-passes.md)) | `crucible/addons/user-pass` |
| `streamingLoader` | `registerLoader(format, loader)` on a streaming instance ([streaming](streaming.md)) | `crucible/addons/streaming` |
| `runtimeSystem` | `runtime.addSystem(system)` ([runtime](runtime.md)) | `crucible/addons/runtime` |

Kinds and formats cannot be replaced once registered, so pick a name that is unlikely to clash, such as a prefix with your package name.

## Write one

Copy [templates/addon-starter](https://github.com/codepawl/crucible/tree/main/templates/addon-starter). It registers a `hover` controller kind, has a test written with `node:test`, and passes the check below. Export a function that registers, rather than registering on import, so the host decides when.

The entry module also exports `registerAddon()`, which a host calls once to register the addon's kinds (the starter shows it).

## The MCP server and addons

The person who starts the MCP server may allow addons:

```sh
crucible-mcp --addons /abs/path/to/folder --allow-addon crucible-addon-starter --allow-addon @scope/other
```

The folder holds `node_modules` with the packages installed (`npm install` there). The server looks for each name only in `<folder>/node_modules/<name>` and refuses a real path (links included) outside the folder. Each addon must pass `crucible-addon-check` against the running Crucible version, declare a `bundleBytes` of at most 2 MiB, and be one self-contained ES module (the page serves only that package's own `.js` and `.mjs` files, and maps `@codepawlhq/crucible` and `@codepawlhq/crucible/addons/*` to the page's own engine modules). The server calls its `registerAddon()` in the preview page. Only the `registerController` and `registerCameraRig` points are checked there. If an addon registers a kind under a point it did not declare, the server takes the kind back and skips the addon.

An addon that fails is skipped with the reason on stderr and in `scene_capabilities` topic `addons`. The server keeps running. Tools only use the kinds a loaded addon registered: set `game.player.controller` or `game.camera` to the kind name. The page still runs under `script-src 'self'` plus the hash of one import map, and no tool can add, name or change an addon.

## Test one

Run your own tests with `@codepawlhq/crucible` installed as a dev dependency next to the peer entry. Then check the contract:

```sh
npx crucible-addon-check . --version 0.19.0
```

The check says what failed and what to pass instead. It tests these points:

- the keyword, the peer dependency, the license and the `crucible` field
- the entry file and its size
- that neither range is unsatisfiable
- that the `crucible` range and the peer range both allow the version you pass (`--version 0.19.0` or `--version=0.19.0`)

| Exit code | Meaning |
| --- | --- |
| 0 | The contract holds |
| 1 | The contract fails |
| 2 | A bad command line: an unknown flag, `--version` without a value, or an extra folder |

`--help` prints the usage and exits 0.

## Publish one

`npm publish` the package. Keep `crucible-addon` in the keywords and bump the `range` after you test against a new Crucible release.
