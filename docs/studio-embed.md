# Studio embedding guide

This page is for developers who mount Studio in a host app or drive it from an agent or a test. To use the app, read the [Studio guide](studio.md).

## Contents

- [Account](#account)
- [Trying a change](#trying-a-change)
- [Agent chat](#agent-chat)
- [Connecting a Node host to `crucible agent --events`](#connecting-a-node-host-to-crucible-agent---events)
- [Mount the Studio in an app](#mount-the-studio-in-an-app)
- [Panels arrive one by one after loading](#panels-arrive-one-by-one-after-loading)
- [Open scenes that use catalog scans and HDRIs](#open-scenes-that-use-catalog-scans-and-hdris)
- [Scenes with a large scan](#scenes-with-a-large-scan)
- [See the agent at work](#see-the-agent-at-work)
- [Chat with an agent through the host](#chat-with-an-agent-through-the-host)
- [Diagnostics](#diagnostics)
- [Headless controller for tools and tests](#headless-controller-for-tools-and-tests)
- [What Studio edits in the recipe](#what-studio-edits-in-the-recipe)

## Account

When the host page provides `globalThis.crucibleShell.account`, Settings gets an **Account** section. Studio holds no token and makes no network call. It shows what the object reports and calls the functions it offers.

```js
globalThis.crucibleShell = {
  account: {
    async isSignedIn() { return true; },   // a boolean or a promise of one. A rejection counts as signed out.
    // Optional. Read only while isSignedIn() says true. Every field may be missing.
    async get() {
      return { name: 'Sample Person', email: 'sample.person@example.com', remainingText: '1,240 credits left', planText: 'Studio plan' };
    },
    async signIn() {},        // rejecting shows its message under the status
    async signOut() {},       // Sign out is shown only when this exists
    buyCredits() {},          // optional: "Buy more" is shown only when this exists
    async manageBilling() { return { opened: true }; },   // { opened: boolean, reason?: string }. Optional
  },
};
// When the account changes, tell Studio and it reads get() again:
document.dispatchEvent(new Event('crucible-shell:account-changed'));
```

- **Sign in** shows when signed out and `signIn` exists. **Sign out**, **Buy more** and **Manage billing** show when signed in and the host has each function.
- `manageBilling()` resolving with `opened: false` shows its `reason` (plain text, up to 200 characters) in the error row. A rejection shows its message the same way.
- An account whose `get()` returns `signedIn` and has no `isSignedIn` still works. When both exist, `isSignedIn()` decides.
- Signed in, the section shows the person with `remainingText` as "Left to use" and `planText` as "Plan" when given.
- A host that has only the older `crucibleShell.builtInAgent` (`isSignedIn()`, `signIn()`) gets the section with the state and Sign in. With neither, there is no Account section.

## Trying a change

The controller can show a change without keeping it, and keep one as a single named History step:

| Call | Effect |
| --- | --- |
| `tryChange(change)` | Shows a change with no history step |
| `endTrial()` | Puts the scene back |
| `changeAsStep(label, change)` | Keeps a change as one step named `label`, so Undo takes it back whole |
| `readSceneAfterChange(change, read)` | Reads what a change would make and leaves the scene as it was |

An agent edit lands as one step named after the agent.

## Agent chat

When the host page provides `globalThis.crucibleShell.agentChat`, Studio shows an **Agent** card in the right column and fills it from that object. Studio holds no key, ships no model client and makes no network call. It sends what you type to the host and shows what the host reports.

```js
globalThis.crucibleShell = {
  agentChat: {
    async send(text) {},        // Required. Resolves when the run ends. Rejecting shows the message as a failed outcome.
    stop() {},                  // Required. Called by Stop. End the run with a 'stopped' event.
    // Required. Call listener(event) for each event and return the function that stops it. Studio passes
    // { events: ['status', 'usage'], noticeKinds: ['quota-warning'] }, the newer types it can show.
    subscribe(listener, options) {
      return () => {};
    },
    retry() {},                 // Optional. Called by the free "Try again" button. Without it the button sends the last text again.
    selectModel(modelId) {},    // Optional. Called when the person picks a model from the status row.
  },
};
```

A host whose `agentChat` lacks `send`, `stop` or `subscribe` gets no card, and the console says which. The listener takes plain JSON events. A bad one shows as an error notice, and an unknown type or notice kind is skipped.

When a host provides `agentChat` without `globalThis.crucibleShell.agentContext`, Studio connects a built-in chat-backed context host automatically. Viewport selection (gated by `aiAutoAttachSelection`), **Agent -> Ask… / Add to chat**, **AI Quick Actions**, the **Note** tool, and panel AI Assist buttons work through `agentChat`, showing a removable selection chip above the compose field and appending a single-line JSON context block on send. A host that also supplies `agentContext` still overrides the built-in adapter.

| Event | Shows |
| --- | --- |
| `{ type: 'text', text }` | A piece of the reply, appended to the reply being written (up to 20,000 characters) |
| `{ type: 'step', label, nodeId? }` | A one-line row such as "Moved the lamp" (up to 120 characters). With `nodeId` the agent pointer walks to that object |
| `{ type: 'done', retryFree?: boolean }`, `{ type: 'stopped' }` | An outcome row and the run ends. With `retryFree: true` a `done` row also has **Try again** |
| `{ type: 'error', message, retryFree?: boolean }` | An error outcome row and the run ends. With `retryFree: true` it has a **Try again** button marked "Free". It calls `agentChat.retry()`, or `agentChat.send` with the last text |
| `{ type: 'notice', kind, message, actionLabel?, action? }` | A notice under the list. `kind` is `signedOut`, `quota-warning`, `quota` or `error`. With `actionLabel` and an `action` function it carries a button that clears the notice and calls `action()`. A new notice of the same kind replaces the old one |
| `{ type: 'status', model?, provider?, modelId?, models?, effort?, mode? }` | The quiet row under the field and the optional model picker |
| `{ type: 'usage', used, limit, unit?, resetsAt? }` | The ring beside the field |

### Status and usage

- `model`, `provider`, `effort` and `mode` are short strings (up to 40 characters). A missing or invalid one is left out.
- `modelId` (up to 120 characters) and `models` (up to 16 entries of `{ id, label?, provider?, free? }`) make the model slot a picker. It needs `agentChat.selectModel(modelId)` and is off during a run.
- The newest `status` replaces the one before as a whole. An empty `{ type: 'status' }` clears the row.
- `usage` needs finite `used` and `limit` with `limit` above zero. `unit` is up to 20 characters (`credits` when missing). `resetsAt` is an ISO date string or milliseconds. An invalid `usage` is ignored.
- Neither event clears on its own.

The ring sits between the field and Send and shows what is left as the filled part of a circle:

| Level | Used | Look |
| --- | --- | --- |
| Plenty | Under 50% | Filled arc |
| Half | 50% up to under 80% | Accent colour |
| Low | 80% up to under 100% | Warning colour with a short arc |
| Empty | 100% | Empty track with a dot in the middle |

The ring is a button. Hovering or focusing it shows a popover such as "12 of 50 credits left", with "Resets 1 Dec" when `resetsAt` is given. Esc closes it. Signing out is not part of the chat. Settings > Account shows **Sign out** when the host offers `signOut`.

### Replies

- A second outcome event with no other message between replaces the first row.
- Text is shown as text, never as markup.
- The list keeps the 200 newest messages, and a message is at most 4,000 characters.
- The list sticks to the bottom while a reply streams, unless you scrolled up.
- Enter sends and Shift+Enter makes a new line.

## Connecting a Node host to `crucible agent --events`

Node and desktop hosts can attach `bin/crucible-studio-bridge.mjs` (`createStudioAgentBridge`). It wires `globalThis.crucibleShell.agentChat` to `crucible agent --events` and reloads scene edits onto the open Studio instance:

```js
const bridgeUrl = new URL('./bin/crucible-studio-bridge.mjs', import.meta.resolve('@codepawlhq/crucible/package.json'));
const { createStudioAgentBridge } = await import(bridgeUrl.href);

globalThis.crucibleShell = {
  agentChat: createStudioAgentBridge({
    scenePath: '/path/to/scene.cru',
    onSceneUpdated: ({ outPath, text }) => studio.loadExternalTextFile(text, { filePath: outPath, agent: true }),
  }),
};
```

The bridge reloads changed recipes through `onSceneUpdated` before it delivers each `step` or `done`. It supports `selectModel`, `retry` and a graceful `stop()`.

## Mount the Studio in an app

Import `createStudio` from `crucible/addons/studio` and pass a container element and a scene recipe.

```js
import { createStudio } from 'crucible/addons/studio';

const studio = createStudio(document.querySelector('#studio-root'), {
  homeHref: '/', // optional: makes the mark at the top left a link back to your app
  recipe: {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'clay', tag: 'surface', color: [0.8, 0.4, 0.3], roughness: 0.45, metallic: 0 }],
    nodes: [{ id: 'cube', geometry: 'box', material: 'clay', translation: [0, 0.5, 0] }],
    camera: { eye: [3, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45 },
  },
});

// Read back the updated recipe for your AI agent workflow.
const updatedRecipe = studio.exportRecipe();
```

## Panels arrive one by one after loading

When the loading screen leaves, the top bar, the left panel, the tool strip, the viewport and the properties panel arrive one after another. Each fades in and slides 6 px, 60 ms after the one before, and the last one settles 600 ms after the first starts. It plays once per page load. With reduced motion, from the system or from the Motion preference, every region is there at once.

`revealStudio` in `src/studio-boot.js` starts it, so a page that calls it gets the sequence. The sequence hides the regions while the loading screen still covers them. It plays after the screen is gone. Then it removes its own stylesheet and the `data-studio-load-in` attribute on the root element. It writes no inline style on any region, moves no region in the document, and never blocks a click or a key.

A host that draws its own panel outside the Studio container joins a slot with an attribute. Put it on the panel's element:

```html
<aside data-studio-load-in-slot="left-panel">...</aside>
```

| Slot | Arrives | Start delay |
| --- | --- | --- |
| `top-bar` | first | 0 ms |
| `left-panel` | second. This is the slot of the outliner, and of an agent chat panel on the left | 60 ms |
| `tools` | third | 120 ms |
| `viewport` | fourth | 180 ms |
| `properties` | fifth | 240 ms |

Each arrival lasts `--studio-motion-travel` (360 ms) and eases with `--studio-ease-out`. Outside the Studio container those tokens are not set, so the sequence falls back to the same values.

## Open scenes that use catalog scans and HDRIs

A scene an agent builds through MCP often places scanned models and lights them with an HDRI. The recipe names those files by id (`node.asset.id`, `environment.hdri`, a `.cube` look in `environment.look`). Studio runs in the browser, so your app hands it the files through the `catalog` option:

```js
const studio = createStudio(container, {
  recipe,
  catalog: {
    asset: async id => (await fetch(`/catalog/${id}.glb`)).arrayBuffer(),
    environment: async reference => (await fetch(`/catalog/${reference}.hdr`)).arrayBuffer(),
    look: async reference => (await fetch(`/catalog/${reference}.cube`)).text(),
  },
});
await studio.ready;
```

- Each function takes the id the recipe names and returns the file. A GLB and a Radiance `.hdr` come as an `ArrayBuffer` or a `Uint8Array`, and a `.cube` look as text.
- Pass only the functions your scenes use.
- `createStudio` returns at once. Studio opens on the starting scene and swaps the recipe in when the files have loaded. `studio.ready` settles then. Opening the scene is not an edit.
- Studio keeps the scene you are editing as a draft in the browser's `localStorage`. It skips a recipe above about 2 MB. Save, New and Open clear it. When Studio starts and a draft differs from the scene that opened, a notice offers **Restore** or **Discard**.
- `studio.loadExternalTextFile(text)`, the Open dialog and the recipe JSON dialog load catalog files the same way. `studio.openRecipe(recipe)` does it for a recipe object. `studio.loadRecipe(recipe)` is synchronous and expects the files to be loaded already.
- Without the function a scene needs, the scene on screen stays as it was. The status line says which file is missing and which function to pass.
- A recipe with a boolean mesh edit (`"op": "boolean"`) loads the Manifold library first. Install the optional peer `manifold-3d`. A host that serves it from elsewhere calls `setManifoldModuleLoader(() => import('/vendor/manifold.js'))` from `crucible/addons/agent-scene` first.
- Studio loads no Draco or KTX2 decoder. Serve a GLB that uses neither.

### Hooks

| Hook | Takes | Returns | Used for |
| --- | --- | --- | --- |
| `asset(id)` | the id in `node.asset.id` | GLB bytes | placed scans |
| `environment(reference)` | the id in `environment.hdri` | Radiance `.hdr` bytes | the sky |
| `look(reference)` | the id in `environment.look` | `.cube` text | the colour look |
| `image(id)` | an id in a material's `colorMap` (and the other map fields) | PNG, JPEG or WebP bytes | a colour image on an object |
| `store({ kind, id, name, extension, bytes })` | a file the person imported | a promise | keeping it, so the read hook of that `kind` (`'asset'`, `'environment'` or `'image'`) returns the same bytes |
| `name(id)` | an id | the file name kept for it, or `null` | showing the file name instead of the short id |

### Import a file from disk

With a `store` hook (and `crypto.subtle`, which browsers give secure pages), the File menu has **Import…** and the viewport takes a dropped file. Studio tells the kind from the bytes, not the extension:

| Kind | What happens |
| --- | --- |
| **GLB** | Placed at the origin as a new node named after the file, and selected |
| **OBJ, STL or PLY** with faces | Becomes a mesh node after one step: pick the unit the file was written in (millimetres, centimetres, metres or inches, metres to start) and its up axis (Y or Z). Studio shows the size the mesh gets. A malformed or too large file shows an error, and Cancel leaves the scene as it was |
| **PLY** without faces | A Gaussian splat |
| Radiance **.hdr** | Becomes the sky (`environment.hdri`) |
| **PNG, JPEG or WebP** | Becomes the base colour image (`colorMap`) of the selected object's material, and that colour goes to white. A material shared with other objects changes for all of them |

Multi-file import also accepts `.bvh` (converted to animated GLB), `.cube`, `.spz` and PBR texture sets.

A picture needs UV coordinates. Sphere, box, cylinder, cone, torus, plane, grid and unwrapped meshes have them. An icosphere or an unedited mesh has none. The import is refused when any object with the selected material lacks UVs, and the refusal names them.

Studio names the file by the SHA-256 of its bytes, decodes it, calls `store`, then changes the scene in one undo step. A refusal leaves the scene as it was. A `store` that rejects shows its message as written. The recipe holds only the id, and `name` gives the file name back when the scene reopens.

Refused, each with a sentence that says what to do:

- a GLB over 64 MiB or a `.hdr` over 8 MiB
- an image over 2048 pixels on a side or 64 MiB
- a GLB that needs Draco or KTX2
- a GLB or glTF JSON that points at separate `.bin` or image files (export one self-contained `.glb`)
- an image with nothing selected, or whose material takes a pattern or a map sequence
- any other file type (a `.cru` or `.json` scene still opens with Open or a drop)

Without `store`, or without `crypto.subtle`, the Import row is hidden.

A web pack of a scene with an imported GLB or image carries the decoded data. Only `crucible pack` on the command line refuses a material that holds a catalog image. Export the web pack from Studio instead.

## Scenes with a large scan

`createStudioController` takes `bakeWhileSettling` for how an edit of a baked scene shows before its light bake is done ([light bake](https://crucible.codepawl.com/light-bake.md#an-edit-that-shows-before-its-bake-issue-3052)):

| Value | Effect |
| --- | --- |
| `'previous'` (default) | Draws the last light on the parts the edit left alone |
| `'none'` | Draws no light until the bake lands |
| `'wait'` | Keeps the edit waiting for its bake |

`controller.bakePending` tells the page a bake is out of date. `controller.settleBake()` finishes it before a still or an export. While a bake is pending, Studio shows a small sun icon with the words Baking light under the status pill. The Bake indicator also opens a popover for Lightmap and Mesh AO, Curvature and Normal bakes. A mesh bake saves its map as a PNG named `<object>-<kind>.png`.

A normal bake takes its detail from a second mesh. Select the detailed mesh, add the low-poly mesh to the selection so it is the active one, and bake. With one mesh selected, or with the two meshes apart, it says what to do. Two fields apply to the normal bake only:

- `Ray distance (m)`: how far below the low surface a ray may reach (0.000000001 to 1,000,000,000 metres).
- `Edge padding (px)`: 0 to 64 texels. It extends the map's colour past each island edge.

Leave a field empty to use the default (the cage for ray distance, 0 for edge padding). A value outside the range is set to the nearest limit.

A scene with 100,000 or more triangles to rank opens at once and ranks near-coplanar faces right after (see [the agent scene](agent-scene.md)). Stills and web pack exports rank first. The controller calls `onChange` once with `{ kind: 'flush' }` when the work ends.

## See the agent at work

When an agent edits the scene, Studio shows a pointer with the agent's name. The pointer travels to each changed object. A dashed outline marks it. The status line says what changed ("Claude edited hero, orb").

- A reload of the watched file counts as an agent edit. `createStudio(container, { agentName: 'Claude' })` sets the name on the pointer. Without it the name is "Agent".
- `studio.loadExternalTextFile(text, { agent })` takes `agent: { name }`, `agent: true` or `agent: false`.
- `{ name }` names the agent for one edit. `true` marks any load as an agent edit. `false` loads without the pointer.
- `studio.showAgentEdit({ name, nodeIds })` points at objects directly, for a host that hears about each agent step as it happens.
- `studio.setAgentThought({ text, state, name })` shows what the agent is thinking beside its cursor. See [Drive the agent cursor](#drive-the-agent-cursor).
- `studio.setAgentKind(kind)` names the agent that drives the cursor, so the cursor wears its picture.

Each agent gets its own colour from its name. The pointer visits at most eight objects for one edit. With reduced motion it steps without gliding.

## Chat with an agent through the host

One window can hold both the chat and the scene. The host (the app that embeds Studio) owns the chat and the agent, and Studio shows the result. Studio ships no model client and no key handling.

| Part | Rule |
| --- | --- |
| The chat panel | The host draws it outside the Studio container |
| The agent | The host starts and stops it, for example an agent command-line tool with the Crucible MCP server |
| Keys and tokens | They stay in the host's secure storage or the agent tool's own sign-in, never in the page or the recipe |
| The scene file | The host reads and writes it. The page never gets a file path |

Three messages are enough between the panel and the host:

| Message | Direction | Fields |
| --- | --- | --- |
| `send` | panel to host | `prompt`, a string. The host answers `{ started: true }`, or `{ started: false, reason }` when a run is in progress or no scene file is open. One run at a time |
| `stop` | panel to host | None. The host ends the run. Edits already made stay |
| `event` | host to panel | `{ kind: 'text', text }`, `{ kind: 'step', toolName }`, `{ kind: 'scene-written', toolName }`, `{ kind: 'done', failed, seconds }` and `{ kind: 'error', text }` |

The host accepts `send` and `stop` only from its own page, and passes the prompt to the agent as one argument, never through a shell.

### One run, step by step

1. Wait for the scene: start a run only when the file name shows in the top bar.
2. Write `studio.exportRecipe()` to the file, or refuse to start while the scene is dirty (`onDirtyChange`). Lock editing during a run.
3. Open the file in the agent's session before its first tool call, with one `scene_create` call.
4. Write the exported form once at open and load it with `agent: false`.
5. After each tool call that changes the scene, export and write the file before the agent sees the answer. Write through a temporary file, then a rename.
6. Call `studio.loadExternalTextFile(text, { agent: true, filePath, fileName })`. Reuse the same `filePath` and `fileName`, since a load without `filePath` clears the Save target.
7. Await each load before the next.
8. While `studio.shouldAutoReloadExternal()` is false, keep the newest text and ask again on a timer.
9. When `loadExternalTextFile` rejects, the scene stays. Send the message to the panel as an `error` event.

The tools that return a new revision are `scene_create`, `scene_create_asset`, `scene_apply`, `scene_restore`, `mesh_edit` and `mesh_stack`. `scene_export_recipe` returns the recipe.

### Keep the agent to the scene

- Start the agent tool in an empty folder with only the Crucible MCP server. Turn its file and shell tools off.
- Do not load your own instructions or settings into the run.
- Tell it in the first line that the scene is already open and it must not create a new one.
- Ask for small edits, one visible change each, to get a pointer per step.

## Diagnostics

Studio keeps a list of what went wrong or ran slow, so a bug report can come with facts. The list lives in memory (the last 200 entries) and goes nowhere on its own.

| Entry | Recorded when |
| --- | --- |
| `error`, `rejection` | An uncaught error or an unhandled promise rejection, with its name, message and stack |
| `contextLost`, `contextRestored` | The graphics context goes away and comes back |
| `longTask` | A stretch of 50 ms or more blocked the page, where the browser reports it |
| `slowOperation` | An add, duplicate, paste, delete, undo, redo, recipe load or change took 100 ms or longer, with its name, duration and the scene's size |

Never recorded: the recipe, node, material or file names, paths and keys. Only numbers describe a scene (`nodes`, `triangles`). Messages are cut to 300 characters and stacks to 2,000. An error message from validation can still name an id, so read a report before you share it.

To save the report, open **Help** and choose **Save diagnostics report**. It downloads `crucible-studio-diagnostics.json`. The file holds the Crucible version, the browser, the graphics vendor, the viewport and scene size, and the entries, oldest first.

```js
const studio = createStudio(container, {
  diagnostics: { limit: 200, slowOperationMilliseconds: 100 }, // both optional
  onDiagnostic: entry => hostLog.write(entry), // each entry as it is recorded
});

studio.diagnostics.report(); // the same object the menu saves
studio.diagnostics.entries(); // a copy of the entries
```

## Headless controller for tools and tests

Import `createStudioController` to drive picking, gizmo drags, snapping, look edits and camera bookmarks without DOM rendering.

```js
import { createAgentScene } from 'crucible/addons/agent-scene';
import { createStudioController } from 'crucible/addons/studio';

const scene = createAgentScene(recipe);
const controller = createStudioController({ scene, viewportWidth: 960, viewportHeight: 540 });

controller.pickAt(480, 270);
controller.pickAt(300, 200, { mode: 'toggle' }); // adds the object there, or takes it out
controller.saveBookmark('Front');
controller.setSunAngles({ azimuthDegrees: -40, elevationDegrees: 52 });
```

The selection is an ordered set of node ids and one active id.

| Call | Result |
| --- | --- |
| `controller.selectedNodeId` | The active id, or `null` |
| `controller.selectedNodeIds` | A copy of the set |
| `controller.selectNode(id)` | Replaces the selection with one node |
| `controller.selectNodes(ids, { mode, active })` | Changes the set. `mode` is `'replace'` (the default), `'add'`, `'toggle'` or `'remove'`. `active` names the active node, which must be selected afterwards |
| `controller.selectAll()`, `controller.invertSelection()` | Skip hidden nodes |
| `controller.selectionRoots()` | The selected nodes that have no selected ancestor. A move or a delete acts on these |
| `controller.pickAt(x, y, { mode })` | Takes the same modes |

Without `active`, the last node that joined becomes active. A light or the camera is never selected together with nodes. A deleted node leaves the set. `onChange` details carry `selectedNodeIds` beside `selectedNodeId`. The object `createStudio` returns has the same calls: `studio.selectNodes(ids, { mode, active })`, `studio.selectAll()`, `studio.invertSelection()` and `studio.selectedNodeIds`.

| Call | Result |
| --- | --- |
| `controller.gizmoHandles()` | The pivot, the object's world axes (`basis`) and the screen points of each handle |
| `controller.selectionSilhouette()` | The selected object's triangles on screen as a flat list of x, y pairs. `null` above 8,000 triangles |
| `controller.selectionMaskSource()` | The parts of a dense selection with the matrix that projects each one |
| `controller.selectionOutline()` | The hull polygon around the selection |
| `controller.frameSelectionPose()` | The camera that frames the selection, without moving anything |
| `controller.moveViewportCamera(patch)` | Moves the camera without an undo step |

The silhouette and the hull return `null` when nothing is selected or part of the object is behind the camera.

## What Studio edits in the recipe

1. Viewport clicks and gizmo drags emit `set-node` updates on `translation`, `rotation` and `scale`, along the object's own axes.
2. `setInteractionSettings({ snapEnabled, snapTarget })` turns snapping on and picks the target. `updateGizmoDrag(x, y, { ctrlKey })` flips it for one move.
3. Material and look controls update the active material, `environment` and `effects` sections.
4. Saved camera bookmarks read and write named shots in `recipe.timeline.shots`.
5. Every change exports cleanly with `exportRecipe()`, so AI agents can continue from the same scene revision.

## Drive the agent cursor

A desktop shell or host page shows what the agent thinks by calling the Studio handle. Each call takes effect at once, and none needs a scene edit.

```js
studio.setAgentKind('claude-code');
studio.setAgentThought({ text: 'Checking the lights, then moving the orb', state: 'thinking' });
studio.setAgentThought({ text: 'Moved the orb', state: 'done' });
```

- `text` is the running thought. Each call replaces the last one, so pass the whole text so far while it streams. Studio shows it as plain text, keeps only the newest 4000 characters and removes control characters.
- `state` is `thinking`, `working`, `done` or `idle`. `idle` takes the thought away at once. `name` is optional and sets the name in the label.
- `nodeId` is optional. When it is the id of an object in the scene, the cursor flies there and rests while the thought shows. Any other value is ignored. The cursor flies at most once in about 600 ms, a later `nodeId` replaces one that is still waiting, and under reduced motion the cursor does not fly.
- The thought is drawn as one small translucent rounded box right under the small "mascot, name" label. Partial holds one line (up to 180 px, cut with an ellipsis), Verbose up to two lines (up to 200 px), and a thinking state with no words yet shows three dots. The label and the box move to the side of the pointer that has room as one group. The mascot bobs while idle, tilts while thinking, wiggles while working and hops when done. Under reduced motion none of this loops and the box appears and goes at once.
- The person can get it out of the way. A press anywhere in the viewport hides the box at once (the label stays) and it returns after 2 s without pointer activity. Hovering the label shows a small x, which hides the pointer, label and thought until the next run starts (the next `thinking` after `done` or `idle`).
- The x fires `crucible-studio-agent-cursor-dismissed` (a bubbling `CustomEvent`, no detail) on the Studio root, so a host with its own cursor toggle can mirror it: `studioRoot.addEventListener('crucible-studio-agent-cursor-dismissed', () => { /* update your toggle */ })`. The **Agent cursor** setting, next to **Agent thoughts** in Settings, is the permanent switch. Set it with `studio.setPreference('agentCursorVisible', false)`; with it off no cursor shows during runs. A host that already shows the edit in its own chat can turn the "Claude edited ..." notice off with `studio.setPreference('agentEditAnnounce', false)` (default `true`). It is a host option with no Settings row. The cursor, the outline and the screen-reader announcement stay; only the visible notice goes.
- The call returns `true` when a thought shows. It returns `false` when the **Agent cursor** setting is off, **Agent thoughts** is Off, or the person dismissed the cursor for this run.
- `kind` is a short lowercase id such as `crucible`, `claude-code`, `codex`, `opencode`, `gemini` or `cursor`. The call returns `true` when that agent has a picture of its own. Without a kind, or with an id that has no picture of its own, the label wears one shared default mascot (a soft blob with two round eyes), so every label carries a mark.

A picture comes from `registerAgentMascot`, which `@codepawlhq/crucible/addons/studio` exports together with `unregisterAgentMascot` and `hasOwnAgentMascot` (one registry, the one the cursor reads). It takes one of an image path of your own assets, an inline `<svg>` string or a function that builds an SVG element, and optional frames for `idle`, `thinking`, `working` and `done`:

```js
registerAgentMascot('my-agent', {
  art: { url: './assets/my-agent.svg' },
  frames: { thinking: { url: './assets/my-agent-thinking.svg' } },
});
```

Draw the picture square. Studio shows it at 16 px in front of the name in the label. A remote address is refused. Studio ships no picture of another company's agent. To change the shared default, call `registerAgentMascot('default', ...)`; `unregisterAgentMascot('default')` brings the built-in one back. `hasOwnAgentMascot(kind)` tells an agent's own picture from the default.
