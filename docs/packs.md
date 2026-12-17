# Data-only packs

A pack is a folder of material sets, recipes, looks, HDRIs and GLB models with a manifest and no code. Someone shares it as a zip, you unzip it into a local folder, and Crucible checks it when the MCP server starts. Nothing in a pack runs. No tool call downloads anything.

This is the `crates` recipe of the `packs/example-starter` pack, after an agent read it with `scene_asset_catalog` and passed it to `scene_create`:

![Two rust-brown metal crates on a warm plaster floor, drawn with the flat material values of the example-starter pack](https://crucible.codepawl.com/docs-media/packs-example-starter.webp)

## Make a pack

```
my-pack/
  crucible-pack.json
  models/crate.glb
  textures/brick.png
  looks/warm.cube
  hdri/studio.hdr
  materials/rusty-metal.json
  recipes/crates.cru
  previews/crates.png
```

`crucible-pack.json` at the root:

```json
{
  "format": "crucible.pack", "schemaVersion": 1,
  "name": "my-pack", "version": "1.0.0", "engines": { "crucible": ">=0.19.0" },
  "license": "CC0-1.0", "author": "Your Name", "description": "One line about the pack.",
  "contents": {
    "assets":       [{ "id": "crate", "file": "models/crate.glb" }],
    "images":       [{ "id": "brick-albedo", "file": "textures/brick.png" }],
    "looks":        [{ "id": "warm", "file": "looks/warm.cube" }],
    "environments": [{ "id": "studio", "file": "hdri/studio.hdr" }],
    "materials":    [{ "id": "rusty-metal", "file": "materials/rusty-metal.json" }],
    "recipes":      [{ "id": "crates", "file": "recipes/crates.cru", "preview": "previews/crates.png" }]
  }
}
```

| Kind | Files | What it is |
| --- | --- | --- |
| `assets` | `.glb` | Self-contained GLB, the same files `--assets` takes |
| `images` | `.png` `.jpg` `.jpeg` `.webp` | Map images and sequence frames |
| `looks` | `.cube` | 3D colour look (`LUT_3D_SIZE`) |
| `environments` | `.hdr` | Radiance HDRI |
| `materials` | `.json` | One material object, the fields of a `materials` entry in a recipe |
| `recipes` | `.cru`, `.json` | A full recipe, as `scene_create` takes it. `preview` is an optional image |

An error names the pack, the file and the field, and says what to pass instead.

## Rules checked at load

| Area | Rule |
| --- | --- |
| Keys | Known keys only. `name` and ids are kebab-case. Ids are unique per kind. |
| Version | `version` is three numbers. |
| Engine range | `engines["crucible"]` is space-separated comparators (`>=`, `>`, `<`, `<=`, `=`, `^`, `~`), such as `>=0.19.0 <1`. The installed Crucible must satisfy it. A prerelease or build suffix on the running version (`0.21.0-rc.1`) is ignored. |
| Paths | Relative, with forward slashes, inside the pack. No `..`, no absolute or drive paths, no backslashes. Each part uses only letters, digits, `.`, `_` and `-`. Every listed file must exist and have the extension of its kind. |
| Links | No symbolic links. |
| Allowed files | `crucible-pack.json`, the files listed in `contents` (and a recipe `preview`), and text documents named `LICENSE`, `LICENCE`, `README`, `NOTICE`, `CHANGELOG` or `AUTHORS`. Any case, with an optional `.md` or `.txt`, valid UTF-8, no NUL bytes, at most 1 MiB. |
| Refused files | Any other file refuses the whole pack: a script or program (`.js`, `.html`, `.svg`, `.wasm`, `.exe`, `.sh`, `.py`), a file with no extension, a dotfile. List the file in `contents` or remove it. `crucible-pack.json` cannot be listed as content. |
| Binary signatures | A listed binary must start with the signature of its kind (`glTF`, PNG, JPEG, WebP, `#?RADIANCE` or `#?RGBE`). A script renamed to `.png` is refused. |
| JSON depth | Recipe and material JSON nests at most 64 levels of objects and lists. |
| Remote URLs | None, in a value or a key: `http:`, `https:`, `ftp:`, `//host`, `/\host`, a scheme split by a tab or line break, or a `data:` URL that is not a PNG, JPEG or WebP image. |
| Recipe format | A recipe has `"format": "crucible.scene"`. |

The limits live in `src/pack-manifest.js`:

| Limit | Value |
| --- | --- |
| Files in a pack | 256 |
| Total size | 256 MiB |
| One file | 64 MiB |
| One JSON file | 1 MiB |
| Items per kind | 64 |
| Packs loaded at once | 32 |
| Image in `contents.images` | 1024 pixels a side, the catalog frame limit |
| `.hdr` | 8 MiB |
| `.cube` | 4 MiB |

A larger file refuses the pack. A recipe `preview` image skips the pixel limit.

## Validate

```sh
npm run pack:check -- path/to/my-pack
```

It runs the same checks as the server and prints `ok` or `FAIL` with the error. It also runs the validator that `scene_create` uses. A material is checked as the only material of an empty scene. The server leaves that check to `scene_create` and `scene_apply`, which run it when the agent uses the item.

The repository ships two packs:

| Pack | License | Use |
| --- | --- | --- |
| `packs/example-starter/` | CC0 | A template to copy |
| `packs/vegetation-scans/` | CC0 | Bark and leaf scans that recipe trees use when it is installed (see [Vegetation](https://crucible.codepawl.com/vegetation.md)) |

## Install

A pack that Crucible pins installs with one command. The server finds it on its next start:

```sh
npx crucible packs add vegetation-scans
npx crucible-mcp
```

`crucible packs add` downloads the pack from its pinned GitHub Release. It checks the file against the sha256 in the npm package (`bin/pack-pins.json`) and only then unpacks it into `~/.crucible/packs/<name>`. A wrong checksum, a cut-off download or a pack with another name or version stops with the reason and leaves the folder as it was. A pack that is already installed stays in place until the new one is unpacked.

| Command | What it does |
| --- | --- |
| `crucible packs add <name>` | Download and install a pinned pack |
| `crucible packs list` | Show what is installed and whether a newer version is pinned |
| `crucible packs remove <name>` | Delete one pack |

`crucible-mcp` reads `~/.crucible/packs` when it exists and `--packs` is not given.

| Way to choose the folder | Effect |
| --- | --- |
| `CRUCIBLE_PACKS_HOME=<absolute folder>` | Use another default folder |
| `--packs <absolute folder>` | Read a different folder for one server |
| `--packs none` | Load no packs |

The [Marketplace page](https://crucible.codepawl.com/marketplace.html) lists other published packs with a checksum. Unzip each into its own subfolder of the packs folder by hand.

A pack that fails the checks is skipped and listed with its error under `packs.rejected` in `scene_asset_catalog`. The other packs still load. Changed files need a server restart, like `--assets`.

## Use from an agent

`scene_asset_catalog` lists each pack's name, version, license, author, description and item ids.

- GLBs, images, looks and HDRIs carry the same SHA-256 `assetId` as `--assets` files. They also appear in the main `assets` list. `scene_create_asset`, the `look` and `hdri` fields and texture sequences use them unchanged.
- To read a recipe, call `scene_asset_catalog` with `{ "pack": "example-starter", "recipe": "crates" }`. Then pass the JSON to `scene_create`.
- To read a material, call it with `{ "pack": "example-starter", "material": "rusty-metal" }`. Then use the JSON as a `materials` entry.

`scene_capabilities` topic `packs` has the limits.

## Publish

1. Zip the pack folder with `crucible-pack.json` at the top of the archive.
2. Name the zip `name-version.zip` and host it anywhere, such as a GitHub release.
3. State the license of every file in `license` and in a `LICENSE` file. Crucible does not check licenses.
4. Run `npm run pack:check` and say which Crucible versions you tested.
