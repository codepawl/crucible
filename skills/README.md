# Crucible plugin for Claude Code

This plugin lets Claude build 3D scenes with Crucible and render them to PNG stills and MP4 video. It adds two skills and the Crucible MCP server.

- `build-crucible-scene` tells Claude how to model, light, animate and review a scene with the `scene_*` tools.
- `render-crucible-media` tells Claude how to export stills, render passes and video with render jobs.

## What it runs

The MCP server starts on your computer with `npx -y -p @codepawlhq/crucible@<version> crucible-mcp`. The first start downloads that exact version of the `@codepawlhq/crucible` package from npm. Rendering uses a local headless Chrome, so you must install Chrome first.

The server reads and writes files only on your computer. It sends no scene data to CodePawl or to another service. The MCP tools accept no arbitrary code and no remote asset URLs.

One time a day, the server asks the npm registry for the newest version of `@codepawlhq/crucible` and tells you when an update is available. To turn off this check, set `CRUCIBLE_NO_UPDATE_CHECK=1`.

## Install

```text
/plugin marketplace add codepawl/crucible
/plugin install crucible@crucible
```

Guides for each feature are at [crucible.codepawl.com](https://crucible.codepawl.com). The plugin is MIT licensed.
