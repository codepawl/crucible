# Questions people ask

Short answers to the questions that came up most after the launch. Each answer links to the page with the detail.

## Does Crucible replace three.js?

No. You can use them side by side. three.js is a general 3D library that you program in JavaScript. Crucible is a renderer with a scene format that an AI agent can edit through MCP tools, without writing engine code. Crucible uses the three.js Draco, meshopt and KTX2 decoders when you pass them in ([import and export](#import-and-export-models)).

## Is there a visual editor?

Yes, Studio is an editor built on the same scene recipe as the MCP tools. The [Studio guide](https://github.com/codepawl/crucible/blob/main/docs/studio.md) says how to use it.

## Why JavaScript, and why not Vulkan or DirectX?

Crucible draws real-time frames in the browser on WebGL2, so a page or an agent can show a scene with no install.

## What is the benefit over asking an agent to write scene code?

When an agent writes scene code, it runs the program to find out if it works. With Crucible, the scene is data: parts, geometry, matrices and materials. The agent changes it with tool calls, and each call checks its input and says what to fix.

On six modeling tasks ([agent bench](https://github.com/codepawl/crucible/blob/main/bench/agent-modeling/README.md), 2026-11-07, one run each), the agent passed all six through Crucible MCP with 3.2 tool calls and 24 s per task on average.

## Does it use a lot of tokens?

It can. In the same bench the agent used about 375k tokens, in and out, per task. The agent client reads every tool schema on every call. The Crucible tool schemas are about 19,000 tokens (`node scripts/measure-tool-cost.mjs`, measured 2026-11-10). The agent needs few calls, but each call carries that context. A size check on every pull request stops the schemas from growing without a reason ([optimize for agents](#optimize-for-agents)).

## What does the agent see after each call?

Each edit returns the new revision, the result of each operation and a diff of what changed. The agent can then:

- Read the scene state with `scene_inspect`.
- Get a picture with `scene_look`.
- Compare several camera shots or branches in one labelled image with `scene_review`.

The agent asks for a picture only when it needs one, so most calls cost no image. See [agent workflows](#agent-workflows).

## Can an agent undo an edit?

Yes. `scene_restore` with `revision` goes back to any of the last 4 revisions in one call, with no checkpoint made first. For a longer experiment, call `scene_checkpoint` first, and `scene_restore` goes back to it exactly, geometry and textures included. `scene_apply` with a `branch` name tries an edit on a copy and leaves the scene as it is. The [MCP guide](/mcp.md) has the limits.

## Can I check that an edit did not change the rest of the scene?

Yes. Every `scene_apply` result has a diff with the IDs of the nodes, materials and geometries that the edit added, removed or changed. Nodes keep the IDs that the recipe gives them, so you can also run `scene_inspect` before and after the edit and compare the two records.

## Which tools do agents use most?

This is not measured yet. Issue #746 adds an opt-in local log of tool calls, and we will post the table on that issue.

## How do I help?

Read the [contributing guide](https://github.com/codepawl/crucible/blob/main/CONTRIBUTING.md) and pick an open [`good first issue`](https://github.com/codepawl/crucible/issues?q=is%3Aopen+label%3A%22good+first+issue%22).
