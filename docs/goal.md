# Goal

Crucible is a lightweight, deterministic realtime 3D engine for the web with an MCP server and multi-shot video format for AI agents.

## Stance

Crucible makes 3D scenes and 3D + 2D motion videos easy to build, inspect, and ship. People stay in control of creative direction while AI agents handle scene construction, animation, overlays, audio timing, verification, and video export through one deterministic `.cru` (`crucible.scene`) recipe.

Every surface follows from this:

- **Show, then tell.** The README, docs, changelog, and release notes lead with renders and clips made by Crucible before explaining APIs.
- **Plain words.** Copy describes what a person can make and what an agent can automate before showing code.
- **Deterministic and verifiable.** Scenes and video frames render consistently for the same seed and time, and bounded tools give agents direct previews, geometry checks, and user feedback hooks.

## Core Focus

**Lightweight realtime 3D (`Glaze`).** The core library (`@codepawlhq/crucible`) focuses 100% on `Glaze` (WebGL2/WebGPU realtime rendering with strong default lighting, materials, shadows, fog, depth/objectId passes, and AgX tone mapping). `entry:core` keeps strict bundle size budgets against `three` (`bench/size/README.md`) and live web embeds (`crucible pack`, `<crucible-scene>`) pause at zero GPU load when idle or offscreen.

**AI-native 3D + 2D motion and video (`crucible-mcp` & addons).** Addons and `crucible-mcp` provide the open `.cru` v2 recipe format, procedural and imported mesh editing (`mesh_edit`, `mesh_stack`, `Foil` semantic UV packing), camera and object animation, structured 2D overlays (`canvas2d`, `kinetic-text`), shot timelines, and hardware-accelerated browser MP4 export.

**Bounded agent surface.** Cold agents drive Crucible reliably and in few calls through bounded tools instead of writing raw scene code, without ever executing arbitrary agent-generated code inside the engine (`bench/agent-modeling`).

## Not in scope

- **Offline path tracing.** Crucible focuses on fast realtime rendering in `Glaze` for web apps and 60fps video export.
- **Full desktop multi-editor cloning.** Crucible does not clone desktop modeling suites, multi-window workspaces, node-graph shaders, or texture painting editors.
- **Game engine and multiplayer hosting.** Matchmaking, player controllers, vehicle physics, navmeshes, crowd simulation, and netcode are out of scope.
- **3D printing workflows.** Printability checks and 3MF export are out of scope.
- **Execution of agent-written code.** Tools stay bounded, declarative, and schema-checked.

## Where the work is

Active work focuses on `Glaze` rendering quality and footprint, deterministic multi-shot `.cru` v2 video & 2D overlay capabilities, local audio/beat synchronization, and reliable bounded tools and skills for AI agents.
