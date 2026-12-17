# Studio

Crucible Studio lets designers and AI agents work on the same `crucible.scene` recipe. It is an addon (`crucible/addons/studio`) that an app embeds. It adds nothing to the core library entry (`crucible`).

Developers who mount Studio in their own app or drive it from an agent: see [Embedding Studio in your own app](studio-embed.md).

![Studio on a scene of three shapes, with menus, tool rail, Scene and Properties cards and drawer tabs](https://crucible.codepawl.com/docs-media/studio-overview.webp)

| Area | What you do there |
| --- | --- |
| Top left menus | Open, save and export scenes, undo, change the view, ask an agent, read the shortcuts |
| Top centre tabs | Switch workspace: Layout, Modeling, Shading, Animation, Rendering |
| Left rail | Pick a tool: select, move, rotate, scale, measure, pen, add |
| Transform bar | Pick the handle orientation, the pivot and snapping |
| Shading buttons | Show the viewport as wireframe, solid, material or rendered |
| Scene card | Select, hide and lock objects, and group them in collections |
| Properties card | Change the selected object, the materials, the look and the camera |
| Bottom tabs | Open the editor drawer: UV Editor, Map Viewer, Nodes and more |
| Timeline | Key and play motion in the Animation workspace |

## Open Studio

An app mounts Studio with `createStudio(container, options)` (see [Mount the Studio in an app](studio-embed.md#mount-the-studio-in-an-app)). To try it from a checkout:

1. Run `npm run dev`.
2. Open `/bench/studio/index.html`.
3. Drop a `.cru` scene file (both `crucible.scene` v2 with inline `node.geo` and legacy v1 `.json` / `.scene.json` stay supported) on the window, or choose **File > Open**. Built-in Studio templates start in `crucible.scene` v2.

## The screen

The scene fills the window and the controls float on top of it.

| Where | What it holds |
| --- | --- |
| Top left | The menus (see [Menus](#menus)) |
| Top centre | The workspace tabs (see [Workspace tabs](#workspace-tabs)) |
| Top right | The file name. Click it to rename the scene. A green dot means Studio reloads the file when an agent edits it |
| Left rail | The tools (see [Left rail](#left-rail)) |
| Right column | The Scene card, the Properties card, History and, when the host offers a chat, the Agent card |
| Bottom | The editor drawer, and in Animation the timeline |
| Bottom left | The readout: the camera, the grid step and the size of the selected object in metres |
| Top right of the viewport | The view widget: the X, Y and Z axes as the camera sees them |

Click an end of the view widget to look from the right, left, top, bottom, front or back.

### Menus

![The View menu open over the viewport, with view, panel and mesh overlay rows](https://crucible.codepawl.com/docs-media/studio-view-menu.webp)

Each row shows its key.

| Menu | Rows |
| --- | --- |
| **File** | New scene, Open, Open recent, Save, Save as, **Export…** (opens the Export workspace), Import and the recipe JSON |
| **Edit** | Undo, redo, History, copy, paste, duplicate, delete, deselect and Settings |
| **View** | Front, right and top view, perspective or orthographic, frame the selection, the grid, the panels, History, the mesh overlays, Local view, Clip region and Motion trail. **Agent** shows when the host offers a chat |
| **Agent** | Copy a prompt for an AI agent, and reload when it edits the file |
| **Help** | The keyboard shortcuts, Documentation, Set up Studio and Save diagnostics report |

### Left rail

The tools that change the scene come first: select, move, rotate, scale, add an object or a light, undo and redo. Under one line sit the switches that only change what you see.

| Switch | Shortcut |
| --- | --- |
| Show or hide the grid | |
| Show or hide the output frame | |
| See through the surface | **Alt+Z** |
| Show or hide the panels | |

Snapping lives on the transform bar at the top of the viewport. Each workspace shows only the tools its step uses. Hover an icon, or focus it with the keyboard, to see its name, key and a line on what it does.

### Scene card

The card sits at the top of the right column.

- Each row is an object, drawn as the shape of its geometry in the colour of its material. A stack means a group.
- The eye hides an object. Scene materials show as swatches.
- The search button opens a box that filters the list as you type. Esc closes it and clears the filter.
- The add button opens the same menu as the rail.

### Properties card

The card sits under the Scene card. A column of tab icons runs down its left edge. The title shows the open tab.

| Tab | What it holds |
| --- | --- |
| **Render** | Output, quality and shadows |
| **Looks** | The gallery of looks |
| **World** | The lighting setup, the sun or the selected light, the world and fog |
| **Effects** | Film, colour look and effects |
| **Object** | Name, shape settings, parent, position, rotation, scale, size, Cast shadow and Receive shadow |
| **Modifiers** | The modifier stack of the selected mesh |
| **Physics & Rig** | Rigid bodies, joints, cloth, armatures and the other simulation and rig components |
| **Camera** | The view buttons, the lens and the shots |
| **Material** | Swatches, the material list, face materials and the surface settings |

The scene tabs come first. The tabs of the selected object follow after a gap. Each workspace opens on its own tab: Object in Build, Looks in Look and Camera in Animate. Switching tabs never switches the workspace.

The arrow at the foot of the tab column opens **Visible Tabs**. Untick a tab to hide it. The last tab shown cannot be hidden. Studio keeps the choice between visits.

- On and off settings are switches. With several objects picked and differing values, the switch reads Mixed.
- A bounded number is a slider drawn as a field. Click or drag to set it, and the arrow keys step it.
- Drag sideways on any number field to slide the value. Hold Shift for steps ten times finer. Click an end arrow to step once, or click once to type.
- A drag is one undo step.
- Units sit beside the number: millimetres for focal length and sensor width, metres for lengths and degrees for angles.
- A number shows three decimals at most.

#### Paint tab

The Paint tab holds Texture Paint and Vertex colors. The **Paint onto** row at the top switches between them.

To paint a texture, use the Base Color channel and the Brush tool:

1. Select an object.
2. Drag across it in the viewport. A click paints one dab.
3. Press Esc during a drag to cancel it.

An object with no UVs, such as a new box, cylinder or cone, is unwrapped by its first stroke and the notice says so ("Unwrapped Cube so it can be painted."). The unwrap is the UV Editor's Angle Unwrap, and the same object always gets the same UVs. The shape keeps its surface but becomes an editable mesh, so its shape settings go. Undo takes back the stroke and the unwrap together. An object with more than 25,000 triangles is not unwrapped: the notice says to add UVs in the UV tab. An object that already has UVs is never unwrapped again. The default Solid shading hides paint, so switch the viewport to Material shading to see it.

A stroke is one undo step named Paint stroke. A reload keeps it, and a GLB export holds the painted texture. The panel says why it cannot paint. Causes are a skinned object, shape keys, several parts or material slots, or a material a stroke cannot enter (an image, text, layered pattern or a tint over a pattern).

A stroke uses the brush shown under the tools: radius, strength, hardness and colour. One object holds up to 64 strokes of up to 32 points each. An object that shares its material with another gets its own copy on the first stroke.

Under the target switch, **Blend** sets how a stroke's colour meets what is under it (the same modes the library draws: normal, multiply, screen, overlay, add, subtract, darken, lighten and erase), the **Mirror** toggles X, Y and Z repeat each stroke across the object's own planes (X alone draws it twice, all three eight times), and **Project** picks how coverage meets the surface: **3D Brush** paints a 3D sphere around the path, **Surface** stays within the radius on front-facing surfaces without bleeding through thin walls, and **Camera** projects along the view direction onto front-facing surfaces. A stroke stores these as open `blend`, `symmetry`, `projection` and `direction` fields, so undo and redo keep them and the viewport draws what `flattenPaintStrokes` writes; a stroke left on Normal with no mirror and 3D Brush stores none of them. For texture paint, a mode other than Normal reads the object's plain colour as the colour under the stroke, so it needs a material colour and not an image or graph colour.

With **Vertex colors**, the same drag colours the vertices under the brush using the same **Blend**, **Mirror** and **Project** settings. No UVs are needed.

- Each vertex within the radius takes the brush colour in proportion to the strength. It is full up to the hardness and fades to nothing at the radius.
- A mesh with no vertex colors gets them on the first stroke, white where nothing was painted.
- A basic shape becomes a mesh of its own first. A mesh other objects use is copied.
- One mesh holds up to 256 edits and a stroke holds up to 32 points.
- Vertex colors multiply the material colour. A tinted material shows a **Set tint to white** button.
- It refuses skinned objects, shape keys, several parts and modifiers (apply them first). Only meshes and basic shapes paint.

#### Modifiers tab

The tab shows one collapsible block per modifier, then the **Add Modifier** button. The button opens a menu in four groups:

| Group | Modifiers |
| --- | --- |
| **Generate** | subdivision, mirror, array, bevel, solidify, screw, wireframe, skin, decimate, remesh, weld, triangulate, build, bounding box, convex hull |
| **Deform** | twist, bend, taper, stretch, cast, displace with a noise pattern, smooth, Laplacian smooth, wave, hook, warp, ocean |
| **Normals** | smooth by angle, weighted normal, edge split |
| **UV** | UV project, UV unwrap |

- Type in the Search row to get one list of matches. Enter adds the first match and Esc clears the search.
- A deformer needs a mesh with points to move, such as one under a subdivision.
- A block shows only the settings that apply.
- Lattice, curve, join, set position and UV pack point at another object. Agents add them through the recipe, and the tab shows them as a block with no settings.
- A block has a show-in-viewport switch, move up and down (or drag the grip), Apply and Delete.
- A shape from the Add menu becomes a mesh with its first modifier.
- Apply bakes that one modifier into the mesh as if it were first. The others stay in the stack.
- Each change is one undo step.
- Edit mode on a mesh with modifiers edits its base cage.

With nothing selected, the tab shows a dashed slot that asks you to select a shape or a mesh.

### Editor drawer

Wide 2D, graph and timeline editors sit in a collapsible, resizable drawer along the bottom of the viewport. Its tabs are **Assets**, **UV Editor**, **Map Viewer**, **Nodes**, **Anim Pro**, **Grease Pencil** and **Sequencer**. **Paint** sits in the right-hand Properties column so the viewport stays unobstructed while painting. `Ctrl+Space` maximizes the drawer while it is open.

The **Map Viewer** lays out the selected part's base colour, roughness, metallic, normal, height, emission and paint mask maps in UV space.

- Pick a map, use the wheel to zoom and drag to pan. `+`, `-`, `0` and the arrow keys work when the image has focus.
- Switch the UV wire on to see seams and stretched islands.
- The readout gives the texel, the UV and the value under the pointer. Roughness, metallic, height and the mask run 0 to 1. A normal shows x y z from -1 to 1.
- A part with no UVs or no map says what to add.

### Agent card

The card sits at the foot of the right column. It shows only when the host page offers a chat (see [Agent chat](studio-embed.md#agent-chat)). Without a chat there is no card, no **View > Agent** row and no key.

- The title row has the chat icon and a minimize button. There is no close button. **View > Agent** and **Alt+M** show and hide the card.
- The card holds the conversation, then a message field with Send. Send becomes Stop while a run goes on.
- Drag the top edge to resize it. Studio remembers the height, the minimized state and whether it shows.

The column holds Scene (at least 192 px), Properties (at least 240 px) and the card (at least 252 px). The card stacks under them only in a window at least 856 px tall. In a shorter window the card and Properties take turns. Under the compact width, the card lies over the scene.

### Agent cursor and thought label

While an agent works, its cursor flies to each object it changes. The cursor is always the plain pointer arrow in the agent's colour. One label hangs from it and reads like `[mascot] Claude`: the agent's picture at 16 px, then its name. An agent without a picture shows the name alone. When the agent thinks, the same label grows to hold the thought under the name, so the wait between edits has something to watch. It shrinks back to the name when the thought fades.

- **Partial** (the default) adds one short line: the latest sentence or clause, cut with an ellipsis at about 32 characters. It updates as words stream in and fades about four seconds after the last new text.
- **Verbose** adds up to three lines, at most 160 characters, of the running thought.
- **Off** keeps the label to the mascot and the name. Switching the **Agent cursor** setting off hides the cursor and the label together.
- Before any words arrive, three small dots pulse where the text goes while the agent is thinking or working.
- The label is one surface with the panel colour and one corner radius, with no border, tail or shadow. Name and thought use the normal text colour. Its width is fixed for each mode and each line has a fixed height, so nothing jumps while text streams. The size change eases with the Studio motion timing.
- The label sits to the right of and below the tip. It flips as one piece to the left near the right edge and above near the bottom, stays inside the viewport and clear of the notice area at the top, and prefers the side that does not cover the object's selection outline. It never takes a click from the scene.
- With **Motion** set to Reduced, or a system that asks for reduced motion, the label changes size at once, the cursor does not fly, and the text swaps at once.
- The label is hidden from screen readers. The Agent card carries the same words.

While a thought shows, the cursor rests in one place. After an edit in the same run it stays at the last object the agent edited, and it flies out when the thought fades. Before any edit it waits beside the selected object, or beside the scene content when nothing is selected, or near the lower right corner when none of it is on screen. A host can also name an object to rest at with `nodeId` (see [Drive the agent cursor](studio-embed.md#drive-the-agent-cursor)).

Each agent can wear its own picture on the cursor. The Crucible pot is the one picture Studio carries. An agent without a picture shows its name alone. See [Drive the agent cursor](studio-embed.md#drive-the-agent-cursor) to give an agent its picture.

## Workspace tabs

Below the compact width (820 px), the active tab keeps its icon and label while the others show only icons.

A fresh Studio has **Layout**, **Modeling**, **Shading**, **Animation** and **Rendering**. Each is built on one of four kinds: Build, Look, Animate and Export. Each tab shows only the panels and rail tools its step needs. Opening a panel from anywhere, entering mesh edit mode or adding a keyframe brings its workspace forward.

A workspace is not saved in the recipe, and undo does not touch it. Studio remembers the active tab per scene in the browser's storage. A scene opened for the first time uses **Settings > Interface > Open in**.

### Edit the workspaces

A workspace is a name and a base kind. It remembers the viewport shading, the inspector tab and whether mesh edit mode opens with it. The defaults:

| Workspace | Kind | Shading | Notes |
| --- | --- | --- | --- |
| **Layout** | Build | Solid | |
| **Modeling** | Build | Solid | Enters mesh edit mode on open when something is selected |
| **Shading** | Look | Material | |
| **Animation** | Animate | Rendered | |
| **Rendering** | Export | Rendered, locked | |

| Action | How |
| --- | --- |
| Add a workspace | **+** at the end of the tabs: a default one or a copy of the open one |
| Rename | Double-click the tab or press **F2**. **Enter** keeps, **Esc** drops |
| Reorder | Drag the tab, or press **Alt+Arrow** |
| Menu | Right-click the tab or press the Menu key: Rename, Duplicate, Delete (never the last one) and Reset to defaults |
| Cycle | **Ctrl+PageUp** and **Ctrl+PageDown** |

The set is kept in the browser's storage, never in the scene recipe.

### Dock cards and the left column

A second dock column sits against the left edge. It holds no card until a host adds one, so it takes no width. `studio.addDockCard({ id, title, icon, element, side: 'left' })` puts the DOM node `element` in a card. It returns `{ element, remove() }`. With `side: 'right'` the card joins the right column.

Docked, the column resizes by its inner edge. The arrow keys step it and a double click resets it. Floating, the cards lie over the viewport beside the tool strip.

### What each kind shows

| Workspace kind | Panels | Left rail tools and docks |
| --- | --- | --- |
| **Build** | **Object**, **Modifiers** | Select, Move, Rotate, Scale, Snap + target, Mesh edit mode (**Tab**, with Vertex/Edge/Face, Proportional editing and Mesh tools), Add, Undo, Redo, Grid, See-through (**Alt+Z**), Panels. The Scene card shows |
| **Look** | **Looks**, **Look** | Select, Move, Snap + target, Add, Undo, Redo, Grid, Panels. The Scene card shows |
| **Animate** | **Camera**, **Object** | Select, Move, Rotate, Scale, Snap + target, Add, Undo, Redo, Grid, Panels. The Scene card and the bottom timeline show |
| **Export** | **Export** | Undo, Redo, Grid (locked), Panels. The Scene card and timeline hide, and the viewport locks to the saved shot |

- With nothing selected, **Object** asks for an object and Modifiers shows a dashed slot. **Render**, **Looks**, **World**, **Effects**, **Camera** and **Export** always hold scene-level controls.
- **Tab** on a shape or mesh brings **Build** forward. Switching away from **Build** leaves mesh edit mode.

### Viewport shading

Four round buttons at the top right of the viewport pick what the viewport draws:

| Mode | What it draws |
| --- | --- |
| Wireframe | Polygon edges as thin dark lines, the back ones too. The selected object's edges are orange |
| Solid | One matte grey clay for every object under the studio light. No cast shadows, fog, effects or post passes |
| Material | The scene's own materials under the same studio light. No shadows, fog, effects or post passes |
| Rendered | The scene's full look |

- Each workspace opens in the mode it remembers: Layout and Modeling in Solid, Shading in Material, Animation in Rendered. Export draws the saved shot and hides the buttons.
- **Z** opens the four modes as a pie at the pointer. **Shift+Z** flips Wireframe.
- It is a display choice only. It changes nothing in the recipe, is not undoable, and a saved still always draws the scene's own look.

### Output frame

The viewport draws the scene's output size (Render > Output) as a frame, with the world outside it dimmed. What sits inside the frame is what Save PNG and a render write, edge to edge.

The frame button on the rail, or **Output frame** in Settings > Viewport, shows or hides it outside Export. It is off by default. The recipe and its field of view do not change, and framing the selection fits it inside the frame.

### Motion trail

**View > Motion trail** (off until you turn it on) draws the path the selected part travels in the Animation workspace. You see a thin line, a small dot on every translation key and a larger dot at the playhead.

A part with fewer than two live translation keys shows nothing. The trail is a viewport aid. It is not saved, is not an undo step and does not appear in a render or an export.

## The grid, the floor and the panels

The ground carries a grid with the X axis in red and the Z axis in blue.

- Up close it has one line per metre. Zooming out grows the step tenfold (10 m, 100 m). Zooming in shrinks it (10 cm). The readout at the bottom left names the step.
- Every tenth line is stronger.
- The grid is not part of the recipe and stays out of PNG, GLB and pack exports. `studio.setGridVisible(false)` hides it from code.
- Front, Back, Right and Left first centre the selection (or the whole scene), then look straight along the axis.
- Looking along X or Z, the grid stands up behind what you look at. Red X shows in Front and Back, and blue Z in Right and Left.

The floor reaches the horizon however far you zoom out (up to 400 m from the target). The viewport leaves its own floor out when the recipe sets `environment.ground` to false or one of its parts already forms the floor.

### Selection outline

The selected object gets an outline that follows its shape, around each letter of text too. A scan with more than 8,000 triangles gets the outline from a mask the graphics card draws. Without WebGL2 it gets an outline around its hull.

### Panel layout

- **Width.** Docked, drag the inner edge of the right column to make it 240 to 520 px wide. Drag the gap between the two cards to give the Scene card more or less of the column.
- **Rail strip.** Drag the edge 80 px past the minimum to fold the column to a 40 px icon strip.
  - Minimizing Scene and Properties folds it too.
  - Press any icon, or double click the strip, to unfold it.
- **Left column.** It folds the same way to one icon per card.
- **Floating.** Each card is its own window. Drag its left edge to change its width and its bottom edge to change its height. Hold Ctrl (Meta on a Mac) to resize both cards together. The arrow keys work on the grips and a double click resets that card.
- **Card fold.** The arrow in the head of each card folds it to its head.
- **Default layout.** The bar, the rail and the column sit on the window edges, so nothing covers the scene. Turn on **Floating panels** in Settings to float panels over the scene.
- **Narrow windows.** Below 820 px the two cards start closed. The right panel button on the rail opens them.

### Lost graphics context

When the browser drops the WebGL context, Studio pauses the picture and shows a notice over the viewport. It draws again by itself when the context returns. The notice offers **Reload** if the context has not returned after a few seconds.

## Timeline

![The Animation workspace with the cube selected, four keys on its tracks and the playhead at 1.5 seconds](https://crucible.codepawl.com/docs-media/studio-timeline.webp)

In the Animation workspace the timeline is a dock along the bottom of the window, 260 px tall by default. The viewport shrinks to make room.

| Part | What it does |
| --- | --- |
| Top edge | Drag it, or press Up and Down on it, to resize the dock from 160 px to 60 percent of the window |
| Transport | Jump to start, previous key, play or pause, next key, jump to end and loop |
| Header | **Add key**, Auto-key, Duration, FPS, Interp, the Selected or All animated filter, Key channel and Motion & Constraints |
| Ruler | Press or drag anywhere on it to scrub. The playhead reads as `Frame 12` and `0.50 s of 4.00 s` |
| Lanes | One lane for each keyed property of the object. With nothing keyed, one line says what to do |

The footer also holds FPS snapping, `LINEAR`, `STEP`, `SMOOTH` and `CUBICSPLINE` interpolation, the `All animated` dope sheet toggle and channel keying (`visible`, `light`, `camera`, `material`, `morph`). The collapsible `Motion and Constraints` drawer holds NLA clip layers, 23 node constraints and 6 F-curve modifiers.

### Edit keys

- Click a diamond to select a key. Drag it along its lane to retime it.
- Drag across empty lane space to select the keys inside the rectangle. Shift-click adds one key.
- Press Left and Right (Shift for finer) or Delete on a selected key. The editor under the header changes its time, value (rotation in degrees) and easing.
- Dragging moves all selected keys by whole frames. Hold Alt for free time. A readout such as `+12 f` shows the change.
- Esc puts everything back. One undo step undoes the whole move.
- Keys stay between 0 s and the end. A key stops one frame short of an unselected key of its own channel.

### Zoom and pan

- Ctrl or Cmd with the wheel zooms the time scale around the pointer.
- Shift with the wheel, or the scroll bar, pans.
- **Fit** shows it all again.

### Multi-curve graph view

- Press **Graph** beside **Fit** in the ruler corner to switch the timeline lanes into a multi-curve graph on the same time scale and playhead.
- Every visible numeric track and axis plots together. Click a channel on the left to hide or show its curve, or Alt-click to solo it.
- Click a key dot on any curve to show its incoming and outgoing Bezier handles and open the handle bar above the graph.
- Drag a key dot to change both time and value (hold Alt for free time, Esc to cancel). Drag either tangent handle to reshape the spline, or pick a handle type (**Auto**, **Auto clamped**, **Vector**, **Aligned**, **Free**) in the bar. Every drag or handle change is one undo step.

### Hide, lock and mute rows

Each row ends with a column of toggles.

| Toggle | What it does |
| --- | --- |
| **Eye** | Hides or shows the part. It is the same flag as the Scene list eye |
| **Mute** | Turns a channel off and keeps its keys. A muted channel holds its base value in playback, renders and the GLB export. On a part row it mutes every channel and reads Mixed when only some are muted. A bake refuses a part with a muted track, so unmute first |
| **Lock** | Stops people writing keys of the part or channel from the timeline, Add key, Anim Pro, the property key buttons and the curve editors. A refusal says why in the status line |

- With Auto-key on, moving a locked part still moves it and writes no key.
- Agent edits, undo and redo ignore the lock.
- A lock is a view setting. It is not saved in the scene and is not an undo step.
- Mute is saved in the scene as `muted: true` on the motion track. It is one undo step, and a locked row refuses it.

### Add in-between

The **Add in-between** button in the timeline settings has an **In-between %** field (0 to 100, default 50). It writes a key at the playhead on each position, rotation, scale and opacity channel of the selected part. A channel needs a key before and after the playhead. The value lies that percent of the way from the previous key to the next.

- A key already at the playhead is replaced.
- A channel without a key on both sides is left alone.
- A part with no such channel is refused with a message.
- Each edit is one undo step.

## Physics & Rig tab

The `Physics & Rig` tab adds parts step by step with `Add component +`. It covers rigid bodies, 6 joints, force fields, cloth, soft body, particles and gas. It also covers smoke and fire, ocean, and settle and fracture actions. Rigs have armatures, 4 IK solvers and spring bones. Faces have up to 16 shape keys, ARKit expressions and visemes.

## Export

![The Rendering workspace: the saved shot inside the output frame, and the Export card with Image, Model and Web pack groups](https://crucible.codepawl.com/docs-media/studio-export.webp)

The Rendering workspace is the Export workspace. The Properties card is titled Export and the Scene card hides. The card holds three groups:

| Group | Facts shown | Button |
| --- | --- | --- |
| Image | The shape and pixel size of the picture, from Render > Output | Save PNG |
| Model | The parts and triangles of the model | Save GLB |
| Web pack | What a still pack leaves out | Save pack |

- Under the button, one line says what was written: the file name and size, or the reason a save failed. A save in Export draws no toast.
- A scene with no parts disables Save GLB and Save pack and says why.
- The PNG is drawn at the output size. There is no transparency setting yet.
- Image modes: Raster or Path Traced (`cpu`, `gpu` or `webgpu`), with samples and OIDN or wavelet denoise.
- Image formats: `PNG 8-bit`, `PNG 16-bit`, `Multi-layer EXR` (passes `normal`, `depth`, `albedo`, `objectId`, `cryptomatte`, `aov`), `MP4 Video`, `WebM Video` (VP9/VP8 via WebCodecs), `GIF Clip` (GIF89a with a 256-colour global palette, up to 50 fps) and `Turntable`.
- The Model group offers `GLB`, `OBJ + MTL`, `STL` and `PLY`.

The viewport draws the saved shot while Export is open: the scene camera, with no grid, object marks or handles, inside the output frame. Export is a read-only look at the shot. Editing shortcuts, tools, picking, dragging and the Add menu do nothing, and the viewport does not orbit, pan or zoom. Undo, redo, Open, Save and Settings still work.

### Model formats

Choose **OBJ + MTL**, **STL** or **PLY** under Model. A unit and an up axis appear (a GLB has neither). The unit starts as the scene unit. An OBJ saves its material file next to it. An STL in millimetres with Z up opens in a slicer at the right size and the right way up.

## UV Editor

![The UV Editor drawer maximized after Smart Box on a cube: six colored islands in the 2D UV map and the unwrap tools below](https://crucible.codepawl.com/docs-media/studio-uv.webp)

Open the **UV Editor** tab of the editor drawer. It shows the 2D UV map of the selected part with the **Checker**, **Seams**, **Overlaps** and **Reset** buttons. Stats show Islands, Coverage, Stretch and **px/unit**. Under the map sit these groups:

| Group | Buttons |
| --- | --- |
| Unwrap & Projection | Smart Box, Angle Unwrap, Planar, Cylindrical, Spherical |
| Island Tools | Pack Islands, Normalize Density, Flip U, Flip V, Rotate 90 |
| Pins | Pin, Unpin |

The `uv_unwrap` modifier also has a `semantic` method (WASM). The `uv_project`, `uv_pack` and `uv_warp` modifiers work with a scene target picker.

**px/unit** is the texels per model unit of the selected islands, or of all islands when none is selected, for a 1024 px texture.

Pick an island and press **Pin** to freeze it. **Unpin** frees it again.

- A pinned island has a dashed outline.
- **Pack Islands**, **Normalize Density** and every unwrap or projection refuse while any island is pinned.
- Flip and rotate refuse on a selection of more than 2048 faces and leave pinned islands out.
- Pins are saved in the scene and survive save and load.

## Move, rotate and scale

Each tool has its own handle shape: arrows move, rings turn and squares scale. A press within about 11 pixels of an axis or ring, or 16 pixels of its tip, takes it. The handles follow the object's own X, Y and Z, and the one under the pointer grows brighter. A group or empty has no shape of its own, so its handles stand in the middle of what it holds.

| Tool | What a drag does | Snap step |
| --- | --- | --- |
| **Move** | Moves the object as far as the pointer travels along the axis. A dashed outline stays where it was | 0.25 m, changeable in Settings |
| **Rotate** | Turns the object by the angle the pointer sweeps on the ring. A turn can go past half a circle | 15 degrees, changeable in Settings |
| **Scale** | Twice the pull distance doubles that axis. The centre handle scales all three | 0.1 |

A new object lands on the ground beside the ones already there.

### Orientation

**Orientation** picks the axes the Move and Rotate handles follow. The first button on the transform bar shows the current one. Studio keeps the choice.

| Choice | Handles follow |
| --- | --- |
| **Local** (default) | The selected object's own axes, so a turned crate moves along its own length |
| **Global** | The world's axes |

Scale keeps to the object's own axes in both.

### Pivot

**Pivot** picks the point that Rotate and Scale turn or grow a selection of two or more parts around. The second button on the transform bar shows the choice. Studio keeps it.

| Choice | Point |
| --- | --- |
| **Active part** | The last part you picked |
| **Selection centre** (default) | The middle of the box around everything selected |
| **Average of origins** | The mean of the parts' origins |
| **Each part's origin** | Every part turns in place |

With two or more objects selected, or one group that draws nothing itself, a 3D box in the selection colour surrounds everything the handles act on, and the handles stand at the middle of that box on all three axes. The box is the 12 edges of the combined bounds in world axes, a little outside the objects (4 percent of the longest edge, at least 2 cm). Edges that face the camera are solid; the edges of the faces turned away are thinner, fainter and dashed, and those faces carry a faint fill, so depth reads at a glance. Looking straight down an axis in an orthographic view the box is one plain rectangle. It follows the objects during a drag and is left out while a corner is behind the camera. One drag is one undo step. In edit mode the pivot is the selection centre of the vertices, edges or faces.

### Snapping

The **magnet** on the transform bar turns snapping on and off. The chevron beside it opens the targets. One target is active at a time, and picking one turns snapping on.

- **Shift+Tab** does the same as the magnet while the pointer is over the viewport.
- Hold **Ctrl** during a drag, or a G, R or S move, to flip snapping for that move.
- Studio keeps the switch and the target between visits. **Settings > Reset** puts them back to off and Increment.
- Move, rotate and scale obey the one state, by handle and by key.

| Target | Behaviour |
| --- | --- |
| **Increment** | A move steps by the Settings value. A plane move puts the position on the grid. A turn lands on the Settings angle and a scale on steps of 0.1. Rotate and scale use these steps with every target |
| **Vertex** | Lands the moved object on a vertex of another object. Move the pointer within 12 pixels of one and a ring marks it. It works on the free move |
| **Edge**, **Edge centre**, **Face centre** | Work like Vertex but land on an edge, the middle of an edge or the middle of a flat face |
| **Face** | Drops the moved object on the surface under the pointer, resting along the surface normal |

When nothing is in reach, the move stays free. With several objects selected they move, rotate and scale together around the pivot, and the active object is the one that snaps. In edit mode the same toggle and targets move vertices, edges and faces. There is no 3D cursor.

On a scene with more than 512 parts, Vertex snapping looks only at the parts nearest the pointer. On a very dense mesh a vertex between the sampled ones is not found.

The controller exports `snapSelectedToAt(pixelX, pixelY)`, a one-shot placement of the selection that is one undo step.

## Variants

When an agent tries several versions of your scene, Studio shows them as a row of small labelled pictures at the bottom of the viewport. With no variants the row is not there.

| Action | What it does |
| --- | --- |
| **Look** | Click a picture, or press Enter on it, to look at that variant. A line by the row names it and says how to leave. Your scene and undo stack stay as they are |
| **Leave** | Click the picture again, or press Escape. While a variant shows, the viewport is locked like the Export workspace |
| **Keep** | Takes the variant as your scene in one undo step. Keeping one drops the others |
| **Discard** | Hides a variant on this page only. It comes back if the agent changes it |

**Keep** is off, with the reason "made from an older version of the scene", when the scene changed since the variant was made. An edit in Studio, another kept variant or an agent edit turns it off at once.

The agent lists variants in a `<scene file>.branches.json` file that `crucible agent` writes next to the scene, with at most 8 variants. A host passes the list to the page by dispatching `crucible-studio-variants` on the Studio root with `detail.variants` (`{ name, recipe, stale, baseKey }` each). A page without such a host never shows the row.

## Measure

The ruler button on the left rail turns on Measure. Pick what to measure from the box at the foot of the viewport, then click in the viewport. Nothing you measure is saved, undone, rendered or exported.

| Kind | How | Result |
| --- | --- | --- |
| **Distance** | Click two points on surfaces. A click within about 12 pixels of a corner snaps to it. Shift+click an object to measure to the whole object | The distance. For an object, the gap between the surfaces and between the centres |
| **Angle** | Click the end of the first arm, the corner, then the end of the second arm | The degrees at the corner |
| **Thickness** | Click a surface. A ray goes into the object to the next surface of the same part | That distance. A single sheet reads "No opposite wall" |

Lengths use the scene's working unit (`output.units`, metres when none is set). Escape clears the measurement. Escape again, or choosing another tool, turns Measure off. A left drag does not orbit. Use the middle button or the wheel.

## Pen

The pen button on the left rail (or **Shift+P**) draws a curve point by point.

- Click to place a corner point.
- Press, drag and release to place a smooth point.
- A point lands on the surface under the pointer. Otherwise it lands on the ground at the height of the first point.
- With snapping on, points land on the snap step.

While you draw, a dashed line runs from the last point to the pointer. The hint at the foot of the viewport names the next action.

| Key or click | Action |
| --- | --- |
| **Enter**, a **double click**, a click on the last point, **Finish** | Ends an open curve |
| A click on the first point | Closes the curve (three points or more) |
| **Backspace** | Removes the last point |
| **Esc**, **Cancel** | Drops the whole curve |

Fewer than two points adds nothing. Finishing adds one `curve` part as one undo step named "Draw a curve", selects it and switches to Move. A left drag does not orbit. Use the middle button or the wheel.

### Edit a curve

Select a curve part, turn the Pen on and press **Edit curve**. The curve's points show as filled dots and their handles as open dots. Each action is one undo step.

- **Drag a point** and its handles move with it.
- **Drag a handle** and the opposite handle turns to stay on the same line. Hold **Alt** to leave the other handle alone.
- Hold **Alt** while dragging a corner point to pull out its two handles.
- **Click the curve** between two points to add a point there without changing the shape.
- **Click a point** to select it, then press **Delete** or **Backspace** (or **Delete point**) to remove it. A curve keeps at least two points (three when closed).
- **Closed** toggles the curve open or closed.
- **Esc** during a drag drops it. The next **Esc**, or **Done**, leaves the editor and stays in the Pen. One more **Esc** turns the Pen off.

Points move on the horizontal plane through the point you grabbed, so a point never leaves its height. A part inside a parent says to clear the parent first. A curve built from splines is not edited.

## Print check

The Print check tab says whether the selected mesh can be printed as it stands. Press **Check**. The tab lists each failing check with its count and measured value, or shows Ready to print when all pass. It uses the same check as `mesh_inspect` with `print` ([docs/mesh.md](mesh.md#check-a-model-before-you-print-it)):

- The surface is closed (with the number of open edges).
- Walls are at least the minimum wall thick.
- No face overhangs more than 45 degrees.
- The model fits the bed, when you give one.

Minimum wall (0.8 mm by default) and the bed width, depth and height are typed in the scene unit. Leave the bed empty to skip it.

- Choosing a failing row selects the part and flies the viewport to the first triangle the check names.
- The tab is in Build only.
- A group is measured through its mesh children together. With several objects selected, the tab checks the active one.
- Changing the selection or editing the mesh clears the list.

## Face rule

Pick faces in Edit mode, and the Face rule tab turns them into a rule the agent can reuse. Press **Describe for the agent**. The tab shows a plain sentence such as "the 12 faces facing up", the rule itself, and whether it is exact. A rule such as "faces facing up" still finds the same region after the mesh is rebuilt.

When no simple rule fits, the tab shows the closest rule. It gives recall (how many picked faces it finds) and precision (how much of its selection is picked). It never passes off an approximation as exact.

The status line says "Exact, and holds when the mesh is rebuilt" or "Exact on this mesh, may drift after a rebuild".

| Button | What it does |
| --- | --- |
| **Attach to next message** | Puts the rule on your next message to the agent. A chip with a remove button shows what is attached |
| **Show rule** | Opens the rule JSON |
| **Copy rule** | Copies the sentence and the rule |
| **Copy selection** | When objects are selected outside Edit face mode, copies a summary and JSON selection block for standalone workflows |

Describing and attaching change nothing in the recipe. The same logic is the library function `describeFaceSelection(mesh, faceIndices)`. The tab is in Build only.

## Mesh problems

The Mesh problems tab shows where the selected mesh is broken. It counts each kind of problem: non-manifold edges (three or more faces), open edges, flipped faces, faces with no area and loose vertices. A mesh with none shows one line that says so.

- Click a row to enter Edit mode and select that problem's faces (vertices for loose vertices). It is the `{ "problem": code }` rule in [Select by problem](mesh.md#select-by-problem).
- A problem that only reports a sample, such as thin walls, shows its count as plain text.
- An edit or an undo refreshes the list.
- The tab is in Build only.

## Check a mesh in the viewport

Four View menu toggles draw what you need to see before export on the selected mesh. All are off by default, and Studio keeps them in the browser.

| Toggle | What it draws |
| --- | --- |
| **Face orientation** | Tints a face green when its front is outside and red when it is inside, so a flipped face shows at once |
| **Normals** | A line from the centre of each face along its normal. **Normal length** in the View menu cycles short, medium and long |
| **Mesh statistics** | Vertices, edges and faces (triangles, quads, other) for the object and, in Edit mode, for the selection, then the problem counts of the mesh check |
| **Seams and sharp edges** | Marked edges in two colours, with a legend in the readout. When every edge is sharp, the readout says "Sharp: all edges (flat shaded)" |

The overlays draw over the picture and only on faces that face the camera. Each kind draws at most 2,500 faces, 2,500 normals or 6,000 marked edges, then a sample. The readout says how many of how many. A drag in Edit mode hides the geometry overlays until it stops.

## Scene unit

The Scene unit row in the Render tab sets `output.units` (metres, centimetres, millimetres, feet or inches) as one undo step. Size readouts, number fields, Measure and the Print check then use it. **Auto** removes the scene's unit, so it follows the unit in Settings.

## Type a size

Select one object, and the Object tab shows **Size** under Scale: Width, Height and Depth, in the unit set under Settings. Type a length such as `120` and press Enter, or leave the field. The object is sized to it as one undo step called Resize.

- The numbers run along the object's own X, Y and Z.
- A plain number uses the shown unit. A suffix such as `0.05 m` or `2 in` wins. A single comma works as the decimal mark (`12,5 mm`).
- Escape puts the shown number back.
- A size outside 1 micrometre to 1000 km is refused with the range in your unit.
- The link button beside **Size** keeps proportions. The other two axes change by the same factor as the one you typed.
- A flat part, an object with relations and an object a motion track moves are refused with a reason.
- The rows are hidden for a group and while several objects or none are selected.

In code, `controller.applyImportOperations([{ type: "set-dimensions", node, width, keepProportions }])` does the same sizing in metres.

## Apply transforms and set the origin

Stretch a cube to a plank and its **Scale** reads 2, 0.5, 3. **Ctrl+A** (or **Apply…** in the right-click menu) opens the Apply menu: **Location**, **Rotation**, **Scale** or **All transforms**. The object looks the same, and the chosen rows read 0, no turn and 1. A mirror, bevel or array added later then works on the real size.

**Set origin…** in the same menu moves the point the object turns and scales about:

- **Origin to geometry** puts it in the middle of the bounds.
- **Origin to bottom centre** puts it under the object, at the lowest point of its bounds.
- **Origin to selection** (in edit mode with something picked) puts it at the middle of the picked vertices.

Objects parented to it stay where they are. Each choice is one undo step. Apply turns a basic shape into a mesh, so its shape settings are gone until you undo. A geometry that other objects use is copied for the selected object only.

Studio refuses, and says what to do, for:

- an object that has children (apply them first)
- a mesh with modifiers (apply or remove them)
- text, an imported file or an object a motion track moves
- a mesh whose edit log is full
- Rotation alone on an object stretched unevenly (apply Scale as well)

In code, `controller.applyImportOperations([{ type: 'apply-transform', node, parts }])` and `{ type: 'set-origin', node, to }` do the same.

## Edit a mesh

The form of each Studio feature (tool, toggle, mode, operator, modifier, setting or panel) is listed in [Studio interaction forms](https://github.com/codepawl/crucible/blob/main/docs/studio-interaction-forms.md).

Select an object and press **Tab**. A shape from the Add menu's Mesh group turns into a mesh on the spot and edit mode starts. A mesh just enters. The conversion keeps the object's size, material, name, parent, children and animation. A box and a cylinder lose their small bevel. If another object uses the same geometry, this object gets its own copy.

- Three buttons join the rail: vertex, edge and face, on **1**, **2** and **3**. A button below them leaves edit mode.
- Click picks the nearest vertex or edge, or the face under the pointer. **Shift+click** adds or removes one. A click on nothing clears the selection.
- The move handles stand at the centre of the selection and work as they do for an object. The centre dot becomes a ring. Drag it to move on the screen plane.
- **Esc** during a drag puts it back. With nothing selected, **Esc** or **Tab** leaves edit mode.

### Edit mode keys

| Key | Action |
| --- | --- |
| **X**, **Delete**, **Backspace** | The Delete menu: Dissolve Vertices, Dissolve Edges, Dissolve Faces. Each acts on what you picked in any mode. Dissolving a loop leaves clean quads |
| **M** | The Merge menu: At Center, At First, At Last, Collapse. At First and At Last work in vertex mode only. Collapse joins each connected group of picked vertices at its own centre |
| **F** | Makes a face from three or more picked vertices, or closes an open boundary loop. It also splits a shared face with an edge between two non-adjacent vertices |
| **Ctrl+B** | Bevels the picked edges or faces. The pointer sets the width. Wheel or **+** / **-** sets the segments (1 to 16). Click or **Enter** confirms. **Esc** or a right click cancels. Boundary edges, non-manifold edges or an empty pick are refused |
| **Ctrl+R** | Loop cut across quad rings. Hover picks the ring. Wheel or **+** / **-** sets the cut count (1 to 16). A click locks the ring and the pointer slides a single cut along it (0.01 to 0.99). A second click or **Enter** confirms. **Esc** or a right click cancels |
| **E**, **I** | Extrude or inset the picked faces as one region (see below) |
| **Alt+A**, **Ctrl+I** | Select none, invert the selection. Neither is an undo step |
| **Alt+click** | Selects a loop. In face mode, the band of faces across the face edge nearest the pointer |
| **Ctrl+Alt+click** | Selects the ring of edges. **Shift** with either adds to the selection |
| **L**, **Ctrl+L** | Select everything joined to the element under the pointer, or to the selection |
| **]**, **[** | Grow or shrink the selection by one step. **Ctrl+Numpad +** and **Ctrl+Numpad -** do the same |
| **C** | Circle select (see below) |
| **B** | Box select: drag one rectangle and everything of the mode wholly inside it is selected. **Shift** adds. **Esc** drops it |
| **O** | Proportional editing on or off (see below) |
| **P** | Separate the picked faces (see below) |
| **Alt+Z** | See-through (see below) |

A loop goes straight on through a vertex with four edges. It stops at a corner of 3 or 5 or more edges, at the mesh border and at a triangle or larger polygon. A ring crosses quads only. In presets that orbit with Alt and the left button, Alt+click orbits instead, so you cannot pick loops and rings by click there.

### Mesh tools menu

Right-click in the viewport, or click the **Mesh tools** button at the foot of the edit mode group.

| Row | What it does |
| --- | --- |
| **Bevel** (`Ctrl+B`), **Loop cut** (`Ctrl+R`), **Make face / edge** (`F`) | As in the keys table |
| **Fill** | Closes the selected loop, or all open boundaries when nothing is picked |
| **Grid fill** | Fills an even-sided boundary loop with a quad grid |
| **Bridge edge loops** | Joins two selected open loops with quads |
| **Subdivide** | Splits the selected edges and quads |
| **Symmetrize…** | Cuts along an axis plane and mirrors the kept side |
| **Select by…** | Opens one row per selection rule |

Each choice is one undo step. The pick is cleared afterwards.

**Select by…** offers these rules:

- problems: non-manifold and open edges, flipped and empty faces, loose vertices, folded edges, bent and skewed quads
- direction: facing up, down, +X, -X, +Z, -Z, and edges along X, Y or Z
- shape: sharp edges and the boundary of the selection
- similar: by normal, area, sides, length, bend or valence
- loops and rings of the selected edges, linked, grow and shrink
- pattern: every 2nd, half at random, mirror across an axis
- linked, up to a border (face mode): seams, sharp edges, material borders, UV island borders or a 30 degree bend, so the part stops where the border runs
- the side of the active face (face mode, one face selected): the faces past it, before it or level with it on X, Y or Z

A row runs in the current mode and replaces the selection. Hold **Shift** to add to it. A row that does not fit is dimmed, and its tooltip says why. The status line reports the result, for example "12 edges selected". Selecting adds nothing to the undo history.

### Circle select, extrude, inset and proportional editing

- **Circle select (C).** A circle follows the pointer.
  - Drag with the left button to select what it passes over.
  - Drag with the middle button, or hold **Shift**, to deselect.
  - Turn the wheel to resize the circle (4 to 400 pixels, 25 to start).
  - Press **Esc** or right-click to stop.
  - It takes only what faces the camera.
- **Extrude (E) and inset (I).** The faces follow the pointer while the key is down.
  - An extrude sets the distance along the faces' average normal.
  - An inset sets the rim thickness from the distance to where you pressed the key. While holding **I**, press **I** again to switch between Region and Individual mode, **B** for Boundary, **O** for Outset, **R** for Relative, **E** for Even, and turn the wheel or press **+** / **-** to adjust Depth. The **Inset** section of the Object panel holds the same options alongside an **Inset faces** button.
  - A click or **Enter** confirms. One undo takes it back. **Esc** or a right click writes nothing.
  - The pick must be whole faces. Anything else shows a notice that says to press 3 and click the faces.
  - A band whose normals cancel out, such as a cylinder's side faces, cannot extrude as one region.
- **Vertex groups and custom normals (Object panel).** While Edit mode is on, the Object panel opens three collapsible sections at the top: **Inset**, **Vertex groups** and **Custom normals**.
  - **Vertex groups** lists every group on the mesh with its weighted vertex count, a lock toggle and a delete button. Type a name to create or rename a group, set the weight (0 to 1), and use **Assign**, **Remove**, **Select** and **Deselect** on the current vertex, edge or face selection. Locking a group blocks edits to it until unlocked.
  - **Custom normals** exposes per-corner normal tools on the selection (or the whole mesh when nothing is selected): **From faces**, **Average** (corner angle, face area or plain), **Point at** (toward or away from a target point), **Weighted**, **Smooth**, **Copy** / **Paste** and **Reset**. The right-click **Mesh tools** menu also opens a **Custom normals…** submenu. Every change writes one edit-log entry and one undo step.
- **Proportional editing (O).** The button at the foot of the edit mode group lights while it is on.
  - A move also takes nearby vertices along, by a curve that fades to nothing at a radius. A circle shows the radius.
  - Turn the wheel while you hold a move to widen or narrow it (0.01 to 100, 0.5 to start).
  - The button beside it opens the curve (smooth, round, root, sharp, linear or flat) and a size slider.
  - In a preset where O frames the object, O is proportional editing in edit mode and S still frames.

### See-through

**Alt+Z**, or the button in the rail's lower group, turns see-through on or off. It follows the shading.

- In Solid it draws every surface at half strength. A click picks the nearest surface, and a click again on the same spot picks the next one behind it.
- Wireframe is always see-through.
- Material and Rendered show the surfaces as they will look. There the button does nothing, and the setting comes back in Solid.
- In edit mode the far side of the cage is drawn as strongly as the near side. Click, circle and box select reach it too.
- It is a view setting. It adds no undo step. `studio.setSeeThrough(true)` sets it from code.

### How edits are stored

A mesh is an edit log in the recipe (`type: "mesh"`, a `base` shape and `edits`). Undo, redo, save and agents all see what you do. One drag is one entry. Moves are in the object's own space.

### Limits

Studio says so on screen when you reach one.

- Text, a light, a group or an imported file has no mesh to edit.
- A mesh holds at most 64 edits. At the limit Studio refuses a move, dissolve, merge, extrude or inset before it starts.
- A move of more than 19 vertices that are not whole faces cannot be written yet. Pick whole faces, or fewer vertices.
- A mesh with a modifier stack enters edit mode on its base cage, the mesh before the stack runs.
- A mesh of more than 8,000 cage triangles draws only the picked elements, with a notice.

### Separate, join, parent and face material

- **P** in edit mode opens a menu with **Selection**. The picked faces become a new object named `<name>-part` with the same position, size, parent and material. The object keeps its other faces. With nothing picked, or every face picked, nothing changes.
- **Ctrl+J** (or **Edit > Join**) joins the selected objects into the one picked last. Objects with different materials combine into one mesh that keeps each face's material (up to 16 slots). An object with children, motion or a physics body is refused with the reason.
- In edit mode, select faces and pick a material in the Material tab's **Face material** (or a slot chip) to assign it.
- **Ctrl+P** (or **Edit > Parent**) makes every selected object a child of the last one picked. **Alt+P** (or **Edit > Clear parent**) moves selected children back to the scene root.
- Dragging a Scene list row onto another row sets its parent. Dragging it onto empty space clears its parent.

Each of these is one undo step. Setting or clearing a parent keeps each object where it stands in world space.

The Add menu also adds procedural generators (`Curve`, `Terrain`, `Tree`, `SDF`, `Floor Plan`, `Instances`, `Nature`, `FX & Cloud`, including `Grass field`, `Water surface`, `Cloud` and `Explosion`). Edit mode also offers interactive **Rotate** (`R`) and **Scale** (`S`) with `X`, `Y` and `Z` axis locks. It also has bevel profile, Delete Faces and Loose, Merge by Distance and Flip Normals. The Modifiers tab also offers `boolean`, `shrinkwrap`, `multires`, `corrective_smooth`, `recalc_normals`, `normal_edit` and `data_transfer`.

## Sculpt

![Sculpt mode with the brush bar at the bottom of the viewport and the sculpt sections in the Object tab](https://crucible.codepawl.com/docs-media/studio-sculpt.webp)

Select an object and press **B**. **B** again or **Esc** leaves. Sculpt mode keeps one row at the bottom of the viewport:

- the brush button
- **Size**
- **Strength**
- **Falloff** (5 falloffs)
- the **Sym** mirror toggles X, Y and Z
- **Done**

In a narrow window **Falloff** and **Sym** move to a **Brush** section of the panel.

The brush button opens a picker in five groups: Form, Surface, Deform, Mask & Refine and Paint. Arrow keys, Home and End move through the brushes. Enter picks one. Esc closes the picker.

Everything else sits in collapsible sections at the top of the Object tab:

| Section | Holds |
| --- | --- |
| **Topology** | Voxel size and remesh, multires level and apply, Dyntopo and its **Detail size**, Refine with its edge length and Collapse short edges |
| **Mask** | The mask tools |
| **Face sets** | The face set tools |
| **Stroke** | Radial symmetry, surface brush options, and the stroke options and presets |
| **Gesture** | Box, lasso and line region moves |
| **Assist** | Sculpt helpers |

Leaving Sculpt mode brings back the tab you were on.

### Refine

The **Refine** row of the Topology section makes the mesh finer where you point. Click, or drag along the model, and long edges under the brush circle split in two.

- **Edge length** is the size to aim for. **Collapse short edges** also merges edges much shorter than that.
- One click or one drag is one undo step. See the [sculpt guide](https://crucible.codepawl.com/sculpt.md).
- Picking a brush turns the tool off.
- Mirror symmetry (X, Y, Z) applies. Radial symmetry does not, and the status line says so.
- With faces hidden (Hide Masked), Refine asks you to show all faces first.
- A person can still refine a locked part, since locks only stop the agent.
- Esc during a drag leaves Sculpt mode and writes nothing.

### Gesture

The **Gesture** section turns a drag into a region move. Drag a box, draw a lasso or draw a line, and let go. Every face under the shape is masked, unmasked or put in a face set in one step. Masked faces show darker on the model.

| Setting | Choices |
| --- | --- |
| **Gesture** | Off (keeps the brush), Box, Lasso, Line |
| **Action** | Mask, Clear mask, Face set |
| **Front faces only** | On by default. Skips faces that point away from the camera |

- **Box** takes the faces whose centre falls inside the rectangle.
- **Lasso** takes the faces inside the outline. It closes itself on release.
- **Line** takes the faces on the left of the drag direction. A light tint shows that side.
- Mask adds to the mask. Clear mask removes it from the faces under the shape. Face set uses the active face set number. Faces hidden with Hide Masked are skipped.
- Esc during a drag drops it. A click, a box thinner than two pixels or a lasso with no area changes nothing.
- Each gesture is one undo step and one `sculpt` edit, so the recipe and an agent show it.
- A gesture stores the face numbers as they were when it ran. Change earlier topology and they may point at other faces. A brush stroke does not have this limit.
- There is no Hide or Show gesture, and face sets are not coloured yet.

The darker faces are an editor-only picture. A render or an export is the same with and without a mask. Past 30,000 masked faces it shows the first 30,000, and the status line says so.

### Stroke options

The **Stroke** section's **Options** button opens a popover for how a brush stroke lays down its dabs.

| Option | What it does |
| --- | --- |
| **Spacing** | The distance between dabs as a percent of the brush radius (5 to 100, 18 by default) |
| **Stabilise** | The brush trails the pointer on a rope of up to three brush radii, so a shaky hand draws a smoother line. Drag brushes such as Grab ignore it |
| **Stay on connected part** | Limits a stroke to the part under its first dab |
| **Stay in face set** | Limits a stroke to the face set under its first dab. It does nothing on a mesh with no face sets |
| **Presets** | Four built-in brushes and up to 24 of your own. **Edit** opens a menu to save the current brush under a name of up to 32 characters, rename it or delete it |

Your presets stay in the browser. Each stroke is one undo step. A drag longer than 32 dabs is committed in segments, so undo steps back one segment at a time. The drag stops, with a message, only when the mesh holds its most edits.

## Add an object or a light

The add button on the rail and the one in the Scene head (or **Shift+A**) open the same menu. A Search row tops it, and typing anywhere in the menu searches every group. Mesh and Light open their list beside the row. A click or the Right arrow opens it too, and Left or Esc goes back.

| Group | Entries |
| --- | --- |
| Mesh | plane, box, circle, sphere, icosphere, cylinder, cone, torus |
| Text | 3D text |
| Light | point, spot and area |

Each shape is an ordinary recipe geometry (`plane`, `box`, `circle`, `sphere`, `icoSphere`, `cylinder`, `cone`, `torus` and `text`), so an agent can keep editing it. A new shape is about a metre wide and rests on the ground.

### Shape settings

Select a plane, box, circle, sphere, icosphere, cylinder, cone or torus, and the Object tab shows a Shape section with the fields of its geometry:

- segments, rings, bevel, bevel segments and subdivisions
- the radii of a cone
- the inner radius of a circle
- the tube radius and sides of a torus

A shape's size is its scale, which stays in the Transform rows. Type a number and press Enter. A shape that another object uses is copied for the selected one. A number outside the range is refused with a message that names the range.

An edit in edit mode turns the shape into a mesh, which has no such fields. Undoing the edit brings them back. Text, lathe, extrude, terrain and the other geometries show no Shape section.

## Find a part in the Assets tab

The Assets tab in the bottom drawer lists everything the scene can place. That is the Add menu shapes, the generators (curve, terrain, tree, grass, water and more) and the parts already in the open scene.

- Type in the search box to narrow the list. Every word must match the name, a tag or the category.
- Click a row, or use the arrow keys, then press Enter or the Add button. Down from the search box lands on the active row.
- The item lands at the origin and becomes the selection. One undo removes it.
- Drag a row into the viewport and drop it on the surface under the pointer, or on the ground. Escape, or a drop outside the viewport, places nothing.
- A part of the scene is placed as a renamed copy with its children.
- The list shows 100 rows and a button for the rest.

The catalog files an agent places by id and the starter base meshes are not listed.

## The Edit menu and History

The **Edit** menu sits next to File. Its first rows are Undo, Redo, History and, further down, Settings. Undo and Redo show the keys of the active keymap and are dimmed while there is nothing to step to.

**History** is a card in the right column under Properties. **View > History** shows and hides it. **Edit > History** shows it and puts the keyboard focus on the current edit. A chevron in its header folds it to its title row.

- Properties has priority in the column. History shows at most six rows.
- Under the compact width it starts closed, shows four rows and takes turns with Properties.

The rows are the edits in the order they were made, oldest at the top. **Start** is the first row: the scene as it was opened. It is left out once the oldest steps have fallen off the 32-step stack. Each row has an icon for the kind of edit, its name and, in muted text, the object it acted on, such as "Move Cube".

The edit the scene shows now is marked and in strong text. The rows after it are edits that were undone and can still be redone. Click a row, or press Enter or Space on it, to go there. Tab, Up, Down, Home and End move between rows. An edit made while some rows are dimmed removes them.

In code, `controller.history` gives `{ labels, details, position, reachesStart }`. `controller.goToHistoryPosition(position)` steps to a position from 0 to `labels.length`.

## Lock a part against agent changes

Every row of the Scene list has a lock button next to the eye. It shows when the pointer is over the row or the row has focus, and it stays on while the part is locked. Press it, and no agent call can change the part or anything below it until a person unlocks it.

- A part under a locked part shows a dimmed lock that cannot be pressed. Its tooltip names the part that locks it.
- A lock is `properties.locked: true` on the node ([Lock parts](agent-scene.md#lock-parts)). Locking and unlocking are ordinary edits you can undo.
- Your own edits (gizmo, inspector, menus, undo and redo) work on a locked part as always.
- An agent's edit reaches Studio as a loaded scene file. If it would move, change or remove a locked part, or drop a lock, nothing loads. The status line says which part is locked.
- A host that loads an agent's recipe must use the watched-file load with `agent: true`. `studio.loadRecipe` and `studio.openRecipe` are person loads, and locks do not hold them.

## Collections as a tree

The Collections panel under the Scene list shows the scene's collections with the parts in each. A collection row has a fold button, its name, how many parts it holds, an eye and a menu button. Parts in no collection sit under "No collection". A part in two collections shows under both.

| Action | How |
| --- | --- |
| Fold or open | The arrow button, or Left and Right on the row |
| Hide a collection | The eye. It is one undo step named "Hide collection Props" |
| New collection | **New collection** adds "Collection" (then "Collection 2") and opens its name for typing |
| Rename | Double click the name, or press F2 on the row. Enter commits and Escape cancels. A name another collection uses is refused |
| Move a part | Drag it onto a collection. Hold Alt to add it and keep its other collections. Drop it on "No collection" to release it |
| Move by keyboard | Press M (or the menu key) on a part row, or its menu button, and pick Move to, Also add to or Remove from |
| Delete | The collection menu. One with parts is deleted and the parts are released |

A part joins at most four collections, and a scene holds at most 32. Collections do not nest and do not carry a lock. A part locked against agents still moves.

## Camera and lights in the Scene list

The scene camera, the sun and every point, spot and area light are listed above the nodes in the Scene list. A mark for each light and the sun is drawn in the viewport. Click a row or a mark to select it. The camera opens the Camera tab, and the sun and the lights open the World tab.

- With the Move tool a light drags in the plane facing the view. It is one undo step.
- Delete removes a selected light. The camera and the sun cannot be deleted.
- A light added from the Add menu is selected, and its panel opens.
- A light a motion track moves cannot be dragged.
- The camera is drawn only while the viewport looks away from it.
- In code, `listSceneObjects()`, `selectSceneObject(key)`, `moveSceneObject(key, position)` and `deleteSceneObject(key)` on the controller do the same. The keys are `camera`, `sun`, `point:0`, `spot:0` and `area:0`.

### The sun

The sun's mark stands out from the middle of the scene toward the sun. A short ray points back at the scene. When selected, the sun draws a ring around the scene on the ground and a direction arrow.

- Drag the mark (with the Move tool) or the arrow to turn the sun. The azimuth and elevation (between 4 and 88 degrees) follow the pointer. The whole drag is one undo step.
- A sun that a motion track or driver turns refuses the drag and says why.
- Orbiting, panning and zooming leave the sun where it is, so it can sit out of view. Then a small copy of the mark with a chevron stands on the viewport's edge. A click on it selects the sun and turns the view to look at its mark.

### Light footprints

A selected point, spot or area light draws a filled ground footprint of how far and how wide it reaches. An area light also shows its rectangle and facing arrow. Unselected lights keep a faint outline on the ground.

Drag a handle on the footprint (or an area light's sides) to aim, change range, change a spot cone or resize an area light. You do not need the Move tool. The whole drag is one undo step. An animated property refuses the drag and says why.

## Material tab

The Material tab starts with one row of colour swatches that scrolls sideways, with the add button fixed beside it.

- A click on a swatch opens a colour picker. Changes show live and the whole edit is one undo step. Escape puts the colour back.
- The add button opens the same picker and creates a material only when you confirm.
- A swatch does not assign. Assign a material through the Material dropdown, the Face material select or a slot chip.
- A scene with no materials shows "No materials yet" with a **New material** button.

A small picture of the selected material on a sphere sits at the top, so you see what an edit does. It uses the scene's own environment and effects.

The tab holds colour, roughness, metallic, clearcoat, clearcoat roughness, opacity, emission, glow colour and a Double sided switch. It also has collapsible sections for:

- procedural presets
- physical PBR lobes: transmission, IOR, thickness, dispersion, subsurface, sheen, anisotropy, specular, iridescence, alpha mode and normal scale
- `Stylized & water`: `toon`, `toonEdge`, `toonRim`, `toonBase`, `retro`, `surfaceCover`, `water` presets, `turbidity`, `caustics` and `waterGlint`
- 8 texture map slots with UV transform, procedural patterns, wear, and 1 to 4 height-blended layers

### Add a texture set

**Add texture set** ends the Texture maps list. Pick the image files of a downloaded texture set, or drop them on that row. Each file lands on the matching map slot of the selected object's material. The match uses the words in the file name, in any case, split by `_`, `-`, `.`, space or camelCase.

| Map | Words in the file name |
| --- | --- |
| Base colour | `basecolor`, `albedo`, `diffuse`, `diff`, `col`, `color` |
| Normal | `normal`, `nor`, `nrm`, `norm` |
| Roughness | `roughness`, `rough`, `rgh` |
| Metallic | `metallic`, `metalness`, `metal`, `mtl` |
| Occlusion | `ao`, `ambientocclusion`, `occlusion` |
| Height | `height`, `displacement`, `disp` |

- The whole set is one undo step named Add texture set.
- When a set holds both an OpenGL and a DirectX normal map, the OpenGL one is used.
- The status line lists each skipped file and why.
- Skipped: a name with no map word, a second file for one map, or a non-image file.
- Not supported yet: emission, opacity and packed occlusion-roughness-metallic images.
- The row needs a host that keeps imported files (as Import does) and an object whose material takes images.

## World, fog, film, effects and shadows

![The Looks tab: a gallery of the scene under ACES, AgX, Neutral, Standard, Filmic, Warm, Cool, Contrast and Faded](https://crucible.codepawl.com/docs-media/studio-look.webp)

The Look workspace opens on the **Looks** tab, a gallery of small pictures of the open scene under each look. The built-in looks are ACES, AgX, Neutral, Standard and Filmic, then Warm, Cool, Contrast and Faded on the ACES transform, the six AgX contrast looks (`AgX Very Low Contrast` through `AgX Very High Contrast`) on AgX, the six Filmic contrast looks (`Filmic Very Low Contrast` through `Filmic Very High Contrast`) on Filmic, plus **Clay**, which overrides opaque surfaces with warm matte sculptor's clay (`environment.clay: true`) under AgX with soft ambient occlusion while keeping shadows, lighting and exports intact (GLB and mesh exports still keep the scene's authored materials).

- Click a picture to apply that look as one undo step. The look in use has a ring.
- A **Cube LUT** select loads a `.cube` look.

The World, Effects and Render tabs list every scene-level look setting in groups with a title row you click to fold:

| Tab | Groups |
| --- | --- |
| **World** | World, Fog, plus `Skybox` (6 catalog image faces) and `Local volumes` drawers |
| **Effects** | Film, Effects |
| **Render** | Output, Quality, Shadows |

| Group | Holds |
| --- | --- |
| **World** | The HDRI choice (None, `sky-clouds`, `studio-softbox`, or a catalog file the scene names), Show sky, Ground, HDRI strength and rotation, the sky top and bottom colors, Daylight, Fill and Ambient strength |
| **Fog** | Fog density and color, and the volume fog fields: density (0 is off), color, anisotropy, steps, noise amount and scale, and distance. The panel has 26 volume fog parameters in all |
| **Film** | Exposure, Contrast, Saturation, Temperature, Vignette and Grain, with the **Color look** (view transform) and **Look preset** selects as its first rows |
| **Effects** | Ambient occlusion and its radius, bloom strength, threshold and radius, depth of field blur and focus, motion blur shutter and object blur |
| **Output** | A **Size** choice (1080p, 4K, 720p, and 9:16, 1:1 and 4:5 at 1080 wide, or Custom), then Width and Height in pixels and Frame rate. Export image saves at it and a render job starts from it |
| **Shadows** | The shadow box: target, extent, distance, clip start and end |
| **Quality** | Object reflections, floor sky trace, resolve coplanar, shadow cascades, sun bounce, specular AA |

The Look panels also expose Physical Sky, Sky Clouds, Wetness, IES profiles, light linking, `.cube` LUTs, Line Art, `dither` and all 11 post-processing stages.

- Only the first group of a tab starts open. Studio keeps which groups you fold in the browser.
- World, Fog, Quality and Shadows describe the whole scene. They leave the tab while a light is selected.
- Each edit is one undo step. A field a motion track animates is dimmed, locked and marked.
- A shadow box the renderer cannot use (near past far) is refused.
- In code, `controller.updateSceneShadow(patch)` joins `updateLook`, and `describeSceneObject('world' | 'quality' | 'effects' | 'shadow')` gives the record a panel reads.

Not shown yet: `volumeFog` bounds, ambient, drift, height falloff and shadow ambient. Also `localVolumes` values, `liquid`, `wind`, `sky`, `lines`, `keyAffects` and the `look` cube file.

### Post passes

The viewport draws a recipe's `postPasses` and `postPassesAntialias`, and stills taken from it include them. Render-only steps such as path tracing are not drawn in the viewport. They show in renders.

A pass the viewport cannot run is named in a notice at the bottom of the viewport (`Post pass "foam" is not drawn here: <reason>`). The picture keeps drawing without that pass. The recipe is never touched.

### Plan backdrop

To trace a floor plan, open Look > World and the Plan backdrop section. Choose a PNG, JPEG or WebP picture, up to 16 MB and 8192 px a side.

- The picture lies flat on the ground, a little above the floor and under the grid lines. A 10 m wide picture spans 10 grid metres.
- Set its real width in metres (the height follows its shape) and its opacity. You can turn it 90 degrees, hide it or remove it.
- The backdrop is view state of this window only. Studio does not save it with the scene, list it in the Scene list or let you pick it.
- Exports, renders, bakes, thumbnails and the recipe leave it out.
- Loading a scene clears it. That includes templates and Apply in the JSON editor. An agent edit to the open scene keeps it.
- Studio reads the file in the page and never uploads it.

## Light, sun and camera properties

Select a light in the Scene list, and the World tab lists what the agent can set on it:

| Group | Holds |
| --- | --- |
| **Light** | Color, intensity, and for point and spot lights radius and range |
| **Shape** | Width and height of an area light, angle and penumbra of a spot light |
| **Shadows** | Shadow, soft falloff, portal |
| **Transform** | Position, and direction for spot and area lights |

With no light selected, the tab shows the sun: its direction pad with the azimuth and elevation in degrees beside it, strength, color and size.

The Camera tab has the view buttons on one row (Front, Right, Top, Iso and the projection switch). Under them a **Lens** group opens with the lens chips (24, 35, 50 and 85 mm). The group also holds:

- focal length in millimetres and sensor width. A camera shows the same millimetres in every workspace and window size. The lens and field of view are for the output frame (Render, Output). With the output frame guide off, the viewport can show a wider or narrower view than the number says.
- field of view
- orthographic size and an Ortho switch
- clip start and end
- shift
- depth of field (f-stop and focus distance). An empty f-stop (the field shows "Off") turns it off.
- the eye and target as numbers

Each edit is one undo step.

A field that a motion track or driver animates is locked and marked with a keyframe diamond named "Animated by a track". Edit its keyframes instead. The Position, Rotation and Scale headings each have a key diamond, filled when the object has a key at the playhead. A click puts one there or removes it. With Auto-key on, an edit of a keyed object writes the key at the playhead. With it off, those fields are locked.

When an agent changes the scene file, Studio reloads it and the controls show the new values. Not shown yet: a light's `ies` profile, `affects` links and `lines`. In code, `controller.updateSceneLight(key, patch, { recordUndo })`, `controller.updateSceneCamera(patch)` and `controller.describeSceneObject(key)` do the same.

## Clip region

**Clip region** (`Alt+B`, View menu) shows only what lies inside a box you drag. Turn it on, then drag a rectangle in the viewport. The view keeps what is inside it, through the whole depth of the scene, and cuts the rest away. The bar at the top says "Clip region on" with a **Clear clip region** button. `Alt+B`, or `Esc` while waiting for the drag, clears it too.

- It is view state only. The scene, the history, saved files, renders and exports keep every part.
- It works with Local view, and ends when another scene loads.
- Clicks, snapping, box select and Select all skip what the region hides. The Scene list can still select it.

## Local view

**Local view** (`/`, in the View menu) shows only the selected parts and what is under them, and frames them. A bar at the top says "Local view: 2 parts" with an **Exit local view** button. Press `/` again, or the button, to leave. Every part is shown as before, and the camera is back where it was.

- Clicks, box select and Select all only reach the parts in the view.
- A part you add while it is on joins it. Select a hidden part in the Scene list and it joins too.
- A part hidden by the view draws nothing in any shading mode, and snapping skips it.
- Loading another scene leaves local view.
- It is not in the scene. It adds no history step, and Save and Export write the whole scene.

## Selecting several objects

Click an object to select it. Shift+click (or Ctrl or Command+click) adds an object to the selection, or takes it out if it is already in. The one you added last is the **active** object. A click on empty space clears the selection. **A** selects every visible object, **Alt+A** clears the selection and **Ctrl+I** inverts it.

- The active object has a 2 px outline in the accent colour. The others have a 1 px outline in a deeper shade.
- Hovering over an unselected object draws a lighter 1 px outline around it.
- In the Scene list every selected row is tinted, and the active one more strongly. Shift or Ctrl or Command+click adds a row or takes it out.
- Delete removes every selected object (with what hangs below it). Duplicate, Copy and Paste copy every selected object. Each is one undo step. The copies are selected.
- Move, rotate, scale, hide, resets, materials and the Object and Material panels act on all selected objects. It is one undo step.
- Shape settings need one shared shape type. Differing values show as **Mixed**.
- Shape settings need one shared shape type. Differing values show as **Mixed**.
- The Properties head says how many are selected. The readout and keyframes follow the active object, and Tab edits the mesh of the active object.

## Rename in place

A name you own is renamed where it is shown. Enter keeps the new name and Esc cancels. Clicking or tabbing away keeps a valid name and drops an invalid one. While the field is open no Studio key acts.

| Name | How | What changes |
| --- | --- | --- |
| The scene file, in the top bar | One click on the name | Only the name part is the field. The type stays beside it and is kept on save: `.cru` (the default), `.scene.json`, `.json` or `.glb`, or the extension of the open file |
| An object, in the Scene list | Double click, or F2 on the active object (also **Edit > Rename** and the right click menu) | The label changes, the id stays, so two objects may share a label. One undo step |
| A shot, in the Camera tab | Double click | The shot keeps its place and camera. A name another shot has is refused. One undo step |

The camera, the sun, the lights, the materials and the names Studio gives (tools, sections, templates) are not renamed.

A bad name stays in the field with a reason under it:

- Any name: empty or only spaces, or text that cannot be seen (zero width characters and bidirectional controls).
- A file name: any of `\ / : * ? " < > |`, a control character or a trailing dot.
- A file name: a Windows device name (CON, PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9) or more than 120 characters.
- A shot: more than 24 characters, or anything but letters, digits, - and _.
- An object: more than 256 characters.

The scene name is not part of the recipe, so a rename does not mark the scene as changed. A web page cannot rename a file on disk. There Studio says "Renamed. Saved under this name next time." and the old file stays as it is.

A host that passes `desktop.renameScene({ filePath, fileName })` is asked to rename the open file instead. It must not overwrite. It answers `{ filePath, fileName }` on success, or `{ exists: true }` when the name is taken. A host without that method sends the next Save through Save as with the new name suggested.

## Movable bars

The shading switcher, the tool strip and the transform bar can be moved. Each has a grip of three dots at its edge. Drag it to put the bar anywhere inside the viewport. Press the arrow keys on it to nudge it (8 px, 32 px with Shift). Double-click it to put the bar back. Studio keeps its place in the browser.

- **Tool strip.** Its **Customize tools** button (at the foot) lists every tool. A click on a row shows or hides the tool. **Show all** brings them back. **Alt+T** shows or hides the whole strip. Reordering is not offered yet.
- **Transform bar.** It sits at the top left of the viewport. It starts with the **Orientation** button. The magnet turns snapping on, and the figure beside it is the move step in the scene's unit. Its chevron opens a panel with **Snap to** (Increment, Vertex, Face) and **Steps**: a **Move step** and a **Rotate step** field.
  - Type a value (the move step also takes a unit such as `2 cm`), drag sideways, or click an end arrow.
  - **Settings > Editing** shows the same two fields.
  - Scale snapping has a fixed step of 0.1 and no setting.
  - The proportional toggle and its falloff and size button work in edit mode, where **O** also toggles it.

## Keys

**Help > Keyboard shortcuts** (or **?**) lists every key.

| Key | Action |
| --- | --- |
| Q | Select |
| Shift+P | Pen: draw a curve point by point |
| Shift+Tab | Snapping on or off. Ctrl held during a drag flips it for that drag |
| G, R, S | Pick the selected object up to move, rotate or scale it |
| X, Y, Z | While holding an object: keep it to that axis; the same key again frees it |
| Shift+X, Shift+Y, Shift+Z | While holding an object: keep it to the plane across that axis |
| Click or Enter, Esc or right click | While holding an object: place it, put it back |
| Shift+A | Add an object or a light |
| Ctrl+C, Ctrl+V | Copy the selected object or selection, paste a copy of it (one undo step, still works after the original is deleted) |
| Shift+D or Ctrl+D | Duplicate |
| Ctrl+J | Join the selected objects into the one picked last |
| Ctrl+P, Alt+P | Parent the selected objects to the last one picked, clear parent |
| F2 | Rename the active object, in its Scene row |
| X, Delete or Backspace | Delete |
| Esc | Deselect |
| A, Alt+A, Ctrl+I | Select all, select none, invert the selection |
| Tab | Edit the mesh of the selected object; Tab again leaves |
| B | Sculpt the mesh of the selected object; B again or Esc leaves |
| 1, 2, 3 | In edit mode: select vertices, edges or faces |
| X or Delete, M | In edit mode: the Delete menu (dissolve), the Merge menu |
| Alt+A, Ctrl+I, C, B | In edit mode: select none, invert the selection, circle select (Esc or right click ends it), box select |
| P | In edit mode: separate the picked faces into their own object |
| F, J, V | In edit mode: make a face or edge, connect vertices across a face, rip selected vertices or edges |
| L, Ctrl+L | In edit mode: select what is linked under the pointer, or linked to the selection |
| ], Ctrl+Numpad + | In edit mode: grow the selection by one step |
| [, Ctrl+Numpad - | In edit mode: shrink the selection by one step |
| O | In edit mode: proportional editing on or off (see Proportional editing) |
| E, I | In edit mode: extrude or inset the picked faces, held at the pointer (click or Enter confirms, Esc or right click cancels) |
| Ctrl+B, Ctrl+R | In edit mode: bevel the picked edges or faces, or loop cut across quads (wheel or + / - sets segments or cuts, click or Enter confirms, Esc or right click cancels) |
| Shift+V, K | In edit mode: slide selected vertices or edges (or press G twice while moving), or draw a knife cut (Z flips cut-through, click or Enter confirms, Esc cancels) |
| Shift+E, Shift+N | In edit mode: toggle full crease on selected edges, or recalculate normals outside |
| Alt+Z | See through the surface |
| / | Local view of the selection on or off (see Local view) |
| Alt+B | Clip region on or off (see Clip region) |
| Z, Shift+Z | **Z** opens the shading pie at the pointer: press 1 to 4 or click a mode, Esc or a press elsewhere closes it. **Shift+Z** turns Wireframe on, and again goes back to the mode before it |
| Shift+Alt+Z, Alt+T | Show or hide the grid, show or hide the tool strip |
| H, Alt+H | Hide the selection, show everything that is hidden |
| Alt+G, Alt+R, Alt+S | Reset the position, rotation or scale of the selection |
| Ctrl+A | Open the Apply menu: fold the selection's location, rotation or scale into its geometry |
| Right click | Menu of the object under the pointer: Frame, Rename, Duplicate, Add Modifier…, Hide, Parent, resets, Apply…, Set origin…, Delete, each with its key. Over an object outside the selection it selects that object first; over empty space with nothing selected it opens the scene menu (Add object…, Paste, Show all). Arrow keys, Home and End move between rows, Enter runs one, Esc closes. The Menu key or Shift+F10 opens it at the pointer, which also works when the right button is set to select |
| F or . | Fly to the selection, or to the whole scene when nothing is selected |
| 1, 3, 7 | Front, right and top view |
| Shift+1, Shift+3 | Back and left view (Ctrl+Numpad 1 and 3 with the number pad on; Ctrl+1 and Ctrl+3 switch browser tabs) |
| Alt+drag | In an axis view, orbit out of it (a plain drag pans, see [Axis views](#axis-views)) |
| 5 | Perspective or orthographic |
| N | Show or hide Properties |
| Alt+M | Show or hide Agent, when the host offers a chat |
| I or K | Insert a keyframe |
| Space | Play |
| ArrowLeft or ArrowRight | Back or forward one frame, in Animate when no text field has focus |
| Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y | Undo, redo |
| Ctrl+O, Ctrl+S, Ctrl+Shift+S | Open, save, save as |
| Ctrl+, | Settings |
| ? | List the keys |

Keys do nothing while you type in a field or while a dialog is open.

### Fly and view keys

**F** keeps the direction you look from and stands back just far enough for the object to fill the view. The camera flies there in a third of a second. Any other camera input takes over at once. With reduced motion the view jumps. It is not an undo step.

The view keys, chips, menu rows and view widget ends turn the camera the same way in a fifth of a second. Top and bottom look straight down and up.

When a motion track moves the camera, the first orbit, zoom, pan, **F** or view preset starts a free view. The recipe, the animated camera and a still stay as they were. **View > Animated camera** takes you back.

### Hold an object with G, R and S

With an object selected and the pointer over the viewport, **G**, **R** or **S** picks the object up. It follows the pointer. A pill at the bottom of the viewport shows how far it has gone and the keys that act on it. With nothing selected, or the pointer over a panel, the key only switches the tool.

- **X**, **Y**, **Z** keeps the move to that axis of the object.
- **Shift+X**, **Shift+Y**, **Shift+Z** keeps a move or a scale on the plane across that axis. Shift+Y is the ground. A turn goes around one axis, so there Shift+Y turns about Y.
- Click or **Enter** places it. A placed move is one undo step.
- **Esc** or a right click puts it back.
- Digits, a point and a minus sign type the amount exactly. **Backspace** takes the last one back.

Examples: **G**, **X**, **2**, **Enter** moves 2 m along X. **R**, **Y**, **9**, **0** turns 90 degrees about Y. **S**, **2** doubles the size. On a plane the number applies to both axes. A typed amount is exact. Snapping never rounds it.

### The object menu

A right click on an object, in the viewport or in the Scene list, selects it and opens its menu at the pointer. Over empty space with nothing selected it opens the scene menu (Add object…, Paste, Show all).

- Rows: Frame, Rename, Duplicate, **Add Modifier…**, Hide, Parent, the three resets, **Apply…**, **Set origin…**, Delete. Each shows its key.
- A row whose opposite fits better is swapped in. A hidden object offers **Show**. An object with a parent offers **Clear parent**.
- **Add Modifier…** lists the same modifiers as the Modifiers tab, one submenu per group.
- When the desktop app's agent is there, an **Agent** row comes first with **Ask…** and **Add to chat**.
- Arrow keys, Home and End move between rows. Enter runs one. Esc closes the menu. The Menu key or **Shift+F10** opens it at the pointer.
- **Alt** takes back what the plain key does. G, R and S change a transform, and Alt+G, Alt+R and Alt+S reset it. H hides the selection, and Alt+H shows everything again.

## Help

The last menu of the top bar, **Help**, has four rows.

- **Keyboard shortcuts** (or **?**) opens a sheet listing every action that has a key in your keymap, in groups. Each row shows its key as a key cap.
  - The sections on the left jump to their groups.
  - The search field (or **/** and **Ctrl+F** in the sheet) keeps rows whose name or key matches.
  - **Esc** or the close button closes it.
- **Documentation** opens this guide on GitHub in a new tab. A host page that passes `openExternal(url)` to `createStudio` gets the address instead.
- **Set up Studio** reopens the setup.
- **Save diagnostics report** downloads the report described under [Diagnostics](studio-embed.md#diagnostics).

## Keymaps

**Settings > Keyboard** (or the **Keys** step of the setup) switches to another keymap preset: the Blender preset (the table above, the default), the Maya preset or the Cinema 4D preset. The change is live. Only the keys those presets list are set. Every other action keeps its key from the Blender preset. The key lists come from Autodesk, [the Maya keys](https://help.autodesk.com/cloudhelp/2025/ENU/Maya-KeyboardShortcuts/files/GUID-30CACC9D-8FBE-4B85-8A8F-C5ADF32DDD4E.htm), and Maxon, [Keyboard Shortcuts](https://help.maxon.net/c4d/en-us/Content/html/Shortcuts.html).

| Action | Blender | Maya | Cinema 4D |
| --- | --- | --- | --- |
| Select | Q | Q | 9 |
| Move | G | W | E |
| Rotate | R | E | R |
| Scale | S | R | T |
| Snapping on or off | Shift+Tab | J | Shift+S |
| Duplicate | Shift+D, Ctrl+D | Ctrl+D | Shift+D, Ctrl+D |
| Delete | X, Delete, Backspace | Delete, Backspace | Backspace, Delete |
| Undo | Ctrl+Z | Ctrl+Z | Ctrl+Z |
| Redo | Ctrl+Shift+Z, Ctrl+Y | Ctrl+Y, Ctrl+Shift+Z | Ctrl+Shift+Z, Ctrl+Y |
| Hide the selection | H | Ctrl+H | H |
| Show all | Alt+H | Ctrl+Shift+H | Alt+H |
| Deselect | Esc | Esc | Ctrl+Shift+A, Esc |
| Select all | A | A | A |
| Select none | Alt+A | Alt+A | Alt+A |
| Invert the selection | Ctrl+I | Ctrl+I | Ctrl+I |
| Frame the selection | F, . | F | O, S |
| Show or hide Properties | N | Ctrl+A | Shift+F5 |
| Apply transforms | Ctrl+A | Ctrl+Alt+A | Ctrl+A |
| See through the surface | Alt+Z | Alt+Z | Alt+Z |
| Local view of the selection | / | / | / |
| Shading pie, Wireframe on or off | Z, Shift+Z | Z, Shift+Z | Z, Shift+Z |
| Back view, Left view | Shift+1, Shift+3 | Shift+1, Shift+3 | Shift+1, Shift+3 |
| Show or hide the grid, the tool strip | Shift+Alt+Z, Alt+T | Shift+Alt+Z, Alt+T | Shift+Alt+Z, Alt+T |
| Box select (edit mode) | B | B | B |
| Extrude, Inset (edit mode) | E, I | E, I | E, I |
| Bevel, Loop cut (edit mode) | Ctrl+B, Ctrl+R | Ctrl+B, Ctrl+R | Ctrl+B, Ctrl+R |
| Insert a keyframe | I, K | S | F9 |
| Play | Space | Alt+V | F8 |

In the Maya preset and the Cinema 4D preset a tool key only selects the tool and its handles appear. It does not pick the object up as G, R and S do in the Blender preset. So the shortcuts dialog has no "while holding" rows there. The keys of the holding context (X, Y and Z for an axis, Enter, Esc) do not change.

### Mouse by preset

The preset picks the mouse as well as the keys.

- **Crucible** (the default) keeps left for selecting and right for the object menu. So the view lives on the middle button.
- The **Blender preset** follows the default keymap of that program's 3D viewport.
- The **Maya preset** and the **Cinema 4D preset** keep the left-drag orbit.

In an axis view a plain orbit drag (a middle drag in the Crucible and Blender presets) pans in 2D, and Alt orbits out. A trackpad pinch (a wheel with Ctrl and a fractional amount) always zooms.

| Press | Crucible preset | Blender preset | Maya preset, Cinema 4D preset |
| --- | --- | --- | --- |
| Left click | Select | Select | Select |
| Left drag | Box select, or drag a handle | Box select, or drag a handle | Orbit |
| Shift + left drag | Add to the selection | Add to the selection | Pan |
| Alt + left drag | Orbit | none | Orbit |
| Ctrl + drag on a handle | Flip snapping | Flip snapping | Flip snapping |
| Shift held during a drag or a G, R or S move | A tenth of the speed | A tenth of the speed | A tenth of the speed |
| Alt + drag on a handle | Drag a copy | Drag a copy | Orbit (Alt + left drag is the camera there) |
| Right click | Object menu | Object menu | Object menu |
| Right drag | none | none | Pan |
| Shift + right drag | none | none | Pan |
| Ctrl + right drag | none | none | none |
| Middle drag | Orbit | Orbit | Pan |
| Shift + middle drag | Pan | Pan | Pan |
| Ctrl + middle drag | Zoom | Zoom | none |
| Middle click, Alt + middle click | Centre the view on the point | Alt + middle click centres the view | Middle click, Alt + right click |
| Wheel | Zoom toward the pointer | Zoom toward the pointer | Zoom |
| Shift + wheel | Pan sideways | Pan up and down | none |
| Ctrl + wheel | Pan up and down | Pan sideways | none |
| Alt + wheel | Step the timeline one frame | Step the timeline one frame | none |


The Back and Forward buttons (undo and redo) are Studio's own in every preset.

The Maya preset and the Cinema 4D preset also take **Alt** with a mouse button on the viewport. Alt and the left button orbit, Alt and the middle button pan, and Alt and the right button zoom. It never selects or drags a handle.

### Mouse

This table shows what a press does in the viewport. **Settings > Keyboard** changes each of these presses. A press that moves more than 4 pixels is a drag. One that stays put is a click.

| Press | What it does |
| --- | --- |
| Left drag | Orbit |
| Shift + left drag | Pan |
| Right drag | Pan |
| Middle drag | Pan |
| Space + left drag | Pan. A Space tap with no drag still does what Space is bound to (play, or place a held object), once the key comes up; holding the key until it repeats, or pressing it away from the viewport, acts at once. In a text field Space types a space |
| Middle click | Set the orbit point: the view moves so the point under the pointer is what it orbits, and the angle and distance stay. It does not select. Over empty space it does nothing and says so. It works in edit mode too |
| Alt + right click | The same as a middle click, and it does not open the object menu. In a keymap preset where Alt + right drag zooms, the drag still zooms and an unmoved press sets the orbit point |
| Back button click | Undo, as the Undo button does. The browser does not go back while Studio is the page. A text field that has focus, an open dialog and a held object leave undo alone |
| Forward button click | Redo, in the same way |
| Wheel | Zoom (see **Zoom direction** in Settings) |

Left click selects. Shift or Ctrl + click adds to or takes from the selection. A right click without a drag opens the menu of the object under the pointer, or the scene menu over empty space.

### Change a shortcut

**Settings > Keyboard** lists every shortcut of the chosen preset in the Help sheet's groups. Each action has one row with its key as a button.

1. Click the key, or press Enter on it.
2. Press the new combination. A modifier alone waits for its key.
3. **Esc** cancels. **Backspace** or **Delete** clears the binding.

An action with several keys (Delete has X, Delete and Backspace) takes the new key in place of all of them.

The mouse rows sit under **Mouse view** and **Mouse buttons**. Click the press, then press the mouse button you want, with Shift, Alt, Ctrl or Space held if you like. A plain left click and a plain right click cannot be given to a click row. The Back and Forward buttons only click.

- **A clash.** The row shows "Used by <action>" with **Swap** and **Cancel**. Nothing is saved until you choose.
- **Keys the browser keeps.** The row refuses these with a note:
  - Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+Tab, Ctrl+1 to 9, Ctrl+Shift+Q, F11 and Alt+F4.
- **Reset.** A changed row has a dot before its name and a reset button. **Reset shortcuts** returns every key of the preset after a confirm. The **Reset settings** button in the footer returns every setting.
- **Find a shortcut.** The field above the list keeps the actions whose name contains what you type.

Studio keeps the changes in the browser with the other Settings, per preset.

## Settings

**Edit > Settings** (Ctrl+,) opens Settings. A list of sections stands on the left and the rows of the chosen section are beside it.

| Section | Rows |
| --- | --- |
| Interface | Theme (System, Light or Dark), Interface size (80, 90, 100, 110 or 125%, in the desktop app), Open in (the workspace Studio opens in), Floating panels, Motion, Chat text (Small, Medium, Large or Larger) |
| Viewport | Performance tier, Grid, Camera and size readout, Axis widget, Agent cursor, Agent thoughts (Partial, Verbose or Off), Handle size, Zoom direction |
| Editing | Move snap step, Rotate snap angle and Units (metres, centimetres, millimetres, feet or inches) |
| Keyboard | The key preset, Number pad switch, a field to find an action, and every shortcut of the preset ([Change a shortcut](#change-a-shortcut)) |
| Account | Only when the host page offers an account, see below |

Studio keeps the settings in the browser, not in the scene recipe. **Reset** brings back the defaults of every row. **Run setup again** opens the first-run setup. An app can pass `preferences` to `createStudio` to start from other values, and `preferenceStorage: null` to keep nothing. It can also call `studio.setPreference(name, value)`.

| Setting | Key | Values and effect |
| --- | --- | --- |
| **Interface size** | `interfaceScale` | The size of the whole interface in percent (80, 90, 100, 110 or 125). A host offers it with `crucibleShell.setInterfaceZoom(factor)`. A page without that function shows no row |
| **Chat text** | `chatTextSize` | The Agent chat text: 12, 13.5 (the default), 15 or 17 pixels |
| **Motion** | `motion` | `'system'` (the default) follows the system's reduced-motion setting. `'reduced'` turns off Studio's own motion. Showing full motion over a system that asks for less is not offered |
| **Zoom direction** | `zoomDirection` | `'normal'` (the default) moves the camera away when the wheel scrolls down. `'inverted'` brings it closer |
| **Units** | `lengthUnit` | `'m'` (the default), `'cm'`, `'mm'`, `'ft'` or `'in'`. The recipe stays in metres. Any length field also accepts a suffix such as `150 cm`, `50 mm`, `2 ft`, `12 in` or `1.5 m` |
| **Number pad** | `numberPad` | `false` by default. While off, the view keys sit on the number row (`1` Front, `3` Right, `7` Top, `5` Perspective or orthographic). Turning it on moves them to `Numpad 1`, `Numpad 3`, `Numpad 7` and `Numpad 5` and adds `Numpad .` as a second Frame key in the Blender preset. The first time a number pad key is pressed while it is off, one notice offers to switch |
| **Theme** | | Forces the Studio light or dark. System follows the system. An app that themes its own frame passes `onThemeChange(theme)` to `createStudio`, called with `'light'` or `'dark'` at the start and on each change |
| **Performance** | | The tier sets what the viewport draws with (see below) |

| Performance tier | Pixel ratio | Anti-aliasing |
| --- | --- | --- |
| Light | 0.75 of the screen's ratio, never above 1 | 2x |
| Balanced | The screen's ratio, up to 1.5 | 2x |
| Sharp | The screen's ratio, up to 2 | 4x |
| Automatic | Picks a tier from the graphics card and the cores | |

Automatic sends software renderers and small integrated chips to Light, other integrated chips to Balanced, and dedicated cards and Apple M-series to Sharp. The tier changes only the viewport. Renders and exports look the same on every machine.

## Pointing the agent at the selection

When the host page provides `globalThis.crucibleShell.agentContext`, Studio tells it what is selected and lets you ask the agent about it from the object menu. Each function is optional. The menu rows show only for the ones the host offers. When `agentChat` is active without a separate `agentContext`, Studio adapts `agentChat` into the context host automatically so **Agent -> Ask… / Add to chat**, **AI Quick Actions**, the **Note** tool, panel AI Assist, and `aiAutoAttachSelection` work out of the box with a removable selection chip in the chat bar. In standalone mode with neither host, **Face rule -> Copy selection** provides a copyable selection summary with no broken agent actions.

```js
globalThis.crucibleShell = {
  agentContext: {
    selectionChanged(items) {},   // Called whenever the selection changes.
    addToChat(items) {},          // The object menu's Add to chat.
    ask({ prompt, items }) {},    // The object menu's Ask the agent…
  },
};
```

An item is `{ kind, id, label }`. `kind` is `node`, `camera`, `sun` or `light`. `id` is the node id or the scene object key (`point:0`). A selection holds at most 50 items. **Ask the agent…** opens a box at the pointer that names the selection. Enter sends, and Escape closes it.

When the host offers `ask`, the rail also has the **Note** tool, after Scale. With it on:

- A click on an object pins a point on it, and a drag circles a region.
- A small box opens at the pointer for a note. Send hands the note to the agent with the objects that were marked.
- A pinned object is labelled with its point (`Hull, marked at 1.2, 0.4, -3`). A circled one gets its share of the circle (`Hull, 62% of the circled area`), largest first. Parts under 5 percent are left out.
- A press on empty sky marks nothing and says so.
- The pin or outline never enters the scene.
- Choosing Select, Move, Rotate or Scale turns Note off.

## Spacing

Studio spaces everything on one scale: 0, 4, 8, 12, 16 and 24 px, as `--studio-space-4` to `--studio-space-24`. Inside a group the gap is small. Between groups it is larger. A card has the same inset on all four sides.

`node scripts/studio-layout-audit.mjs [--json] [--only setup|settings|keyboard|studio|popover|newscene|dialog|notice|notices|helpmenu]` checks this on the real DOM in headless Chrome, in the dark and light theme at 1280 by 720 (`--width 720` checks a narrow window). It names the selector, the numbers and the token to use. It also checks that every control shows its focus ring from the keyboard.

## Selecting text

Nothing in Studio is selectable by click or drag. Text fields and copy blocks are the exception, such as the `<pre>` of a JSON or a prompt (class `crucible-studio-selectable`). Select all is blocked only when the key event comes from Studio, so a page that embeds Studio keeps it for its own text.

## Opening Studio

When loading finishes, the panels arrive one by one: the top bar, the left panel, the tool strip, the viewport, then the properties panel. The whole sequence takes about 0.6 seconds and plays once per page load. With reduced motion everything appears at once. A host app can add its own panel to it ([embedding guide](studio-embed.md#panels-arrive-one-by-one-after-loading)).

## New scene and recent scenes

**File > New scene…** opens a dialog with one card for each starting scene: **Blank** first, then Blockout, Gyro showcase, Product studio, Block courtyard and Single cube (one cube resting on the ground under the same key light as Blank). One click, or Enter on the focused card, starts the scene. Arrow keys, Home and End move between cards. Esc cancels.

**Blank** is one ground plane and one key light. New scene has no key of its own, because browsers keep Ctrl+N for a new window. A host that owns its keys calls `studio.openNewScene()`.

### Unsaved changes

Studio marks the scene as changed after an edit, an undo, a redo or an applied recipe. It marks it saved after Save, Save as, an open or a new scene. A camera move saved with the scene (a bookmark, a shot, the scene camera) counts as a change. Orbiting does not.

Choosing a new scene, opening a file or choosing a recent scene while the scene is changed asks first. The choices are **Discard**, **Cancel** and **Save**. Esc is Cancel. Save goes on only when the scene was saved.

- Undoing every edit back to the saved scene still counts as changed.
- **Recipe JSON > Apply** replaces the scene without the question. It is one undo step.
- A host or an agent that loads a scene through `studio.loadExternalTextFile`, `studio.openRecipe` or `studio.loadRecipe` gets no question. A reload over unsaved edits says so in the status line, and Undo brings them back. A load with `recordUndo: false` keeps nothing, so a host that passes it asks first (`studio.dirty` says whether to).

### Open recent

**Open recent** lists up to 8 scenes you opened or saved, newest first, one entry per file. It is disabled while the list is empty, and the list ends with **Clear recent**.

| Where | What is kept |
| --- | --- |
| A browser with the File System Access API (Chrome, Edge) | The file handle of a scene opened with **Open…**. Choosing the entry asks the browser for permission again when needed |
| Any other browser, and every scene saved by a download | A copy of the recipe JSON as it was opened or saved |
| A host that supplies its own list | Nothing here. The host keeps it |

- Everything stays in this browser's storage on this device and is never sent anywhere. **Clear recent** removes it all.
- The copies of all entries together stay under 1,000,000 characters. The oldest copies are dropped, and a larger scene is opened but not listed.
- An entry whose file is gone says so and is removed from the list.
- A host supplies the list with `desktop.recentScenes`, an option of `createStudio`: `{ list(): Promise<[{ id, name }]>, open(id): Promise<{ text, fileName, filePath? }>, remember?({ name, filePath }), remove?(id), clear?() }`.

## Set up Studio

The setup has two steps: **1. Welcome** and **2. AI Agents**.

- **Welcome to Crucible.** It offers Crucible Account sign-in when the host provides `window.crucibleShell.account` or `builtInAgent`. Then come **Theme** cards, **Keys** preset cards and the **Number pad view keys** toggle.
- **AI Agents.** It shows Crucible Account sign-in and a **Copy MCP setup** action. That action reads `window.crucibleShell.agentHarnesses.getSetupPrompt()` or falls back to Studio's setup prompt. The preferences `aiAutoAttachSelection`, `agentCursorVisible` and `aiPanelCollapsedOnStart` sit beside it. Right-clicking a viewport object opens **AI Quick Actions** in the context menu.

Finishing, skipping or pressing Esc marks it done. The choices are the Settings preferences.

Studio never opens the setup by itself. A host calls `studio.openSetup()`, usually when `studio.setupDone` is false. **Help > Set up Studio…** opens it again. The development page opens it on a first visit, and `?setup=off` turns that off.

## Display, Selectable and Show in renders

Select one or more parts and open `Render & Display` in the Object tab. It also holds `display`, `selectable`, `render`, `holdout`, `shadowCatcher`, `shadowOnly`, `decal`, `depthLayer`, `billboard` and a `Relations` section. Pick how the part draws in the viewport:

- **Textured**, **Wire** (its polygon edges) or **Bounds** (the twelve edges of its box).
- Turn **Selectable** off, and a click or box select in the viewport passes the part by. The Scene list still selects it.
- Turn **Show in renders** off, and the Studio shot leaves the part out while the viewport still draws it. The headless `scene_render` tool does not read it yet.

Each change is one undo step. A mixed selection shows Mixed until you pick a value. It takes up to 64 parts at once.

## Weight paint

In Weight Paint, painting a group named after a bone of the mesh's armature changes how the mesh follows that bone (see [rigging](agent-motion.md)). The Z shading chooser includes the collapsible `Render pass (AOV)` drawer.

## Axis views

Front, Back, Right, Left and Top look straight along an axis. You reach them from the view chips, the axis widget, **1**, **3**, **7**, **Shift+1** and **Shift+3**. The viewport draws them in orthographic projection. The chip and the corner readout name the view, for example `Front, Orthographic`.

- A plain drag (the one that orbits elsewhere) pans in the view plane. The wheel zooms the orthographic width.
- **Alt+drag** orbits out of the view and returns to the perspective it came from.
- The orthographic projection is a viewport state only. The saved scene camera, the recipe and undo do not change.
- **5** (or the projection chip) in an axis view leaves it for the saved perspective. The next press makes the saved camera orthographic.