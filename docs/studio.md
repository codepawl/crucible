# Studio

Crucible Studio lets designers and AI agents work on the same `crucible.scene` recipe. It is an addon (`crucible/addons/studio`) that an app embeds. It is not a page of the public site, and it adds zero bytes to the core library entry (`crucible`).

![Studio on a scene of three shapes: menus and workspace tabs on top, tool rail on the left, Scene and Properties cards on the right, editor drawer tabs at the bottom](/docs-media/studio-overview.webp)

| Area | What you do there |
| --- | --- |
| Top left menus | Open, save and export scenes, undo, change the view, ask an agent, read the shortcuts |
| Top centre tabs | Switch workspace: Layout, Modeling, Shading, Animation, Rendering |
| Left rail | Pick a tool: select, move, rotate, scale, measure, pen, add |
| Transform bar | Pick the handle orientation, the pivot and snapping |
| Shading buttons | Show the viewport as wireframe, solid, material or rendered |
| Scene card | Select, hide and lock objects, and group them in collections |
| Properties card | Change the selected object, the materials, the look and the camera |
| Bottom tabs | Open the editor drawer: UV Editor, Paint, Nodes and more |
| Timeline | Key and play motion in the Animation workspace |

## Open Studio

An app mounts Studio with `createStudio(container, options)` (see [Mount the Studio in an app](#mount-the-studio-in-an-app)). To try it from a checkout:

1. Run `npm run dev`.
2. Open `/bench/studio/index.html`.
3. Drop a `.cru` or `scene.json` file on the window, or choose **File > Open**.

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

Click an end of the view widget to look from the right, left, top, bottom, front or back. The turn takes a fifth of a second.

### Menus

![The View menu open over the viewport, with view, panel and mesh overlay rows](/docs-media/studio-view-menu.webp)

Each row shows its key.

| Menu | Rows |
| --- | --- |
| **File** | New scene, Open, Open recent, Save, Save as, **Export…** (opens the Export workspace), Import and the recipe JSON |
| **Edit** | Undo, redo, History, copy, paste, duplicate, delete, deselect and Settings |
| **View** | Front, right and top view, perspective or orthographic, frame the selection, the grid, the panels, History, the mesh overlays, Local view, Clip region and Motion trail. **Agent** shows when the host offers a chat |
| **Agent** | Copy a prompt for an AI agent, and reload when it edits the file |
| **Help** | The keyboard shortcuts, Documentation, Set up Studio and Save diagnostics report |

A menu opens with a short fade of about a tenth of a second. Sliding from one top bar menu to the next switches at once. With reduced motion only the fade remains.

### Left rail

The tools that change the scene come first: select, move, rotate, scale, then add an object or a light, undo and redo. Under one line sit the switches that only change what you see:

- Show or hide the grid.
- Show or hide the output frame.
- See through the surface (**Alt+Z**).
- Show or hide the panels.

Snapping lives on the transform bar at the top of the viewport, not on the rail. Each workspace shows only the tools its step uses.

Hover an icon button, or focus it with the keyboard, to see what it is. On the rail the tooltip opens to the right with the tool name, its key and one line on what it does. It waits 300 ms on the first hover, then shows at once for the next button. Other icon buttons show their name below the button.

### Scene card

The card sits at the top of the right column.

- The list shows whole rows only. It scrolls a row at a time.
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

The arrow at the foot of the tab column opens **Visible Tabs**. Untick a tab to hide it from the column. The last tab still shown cannot be hidden. Hiding the open tab opens the first one left. Studio keeps the choice between visits (`hiddenTabs`).

Rows and controls follow these rules:

- On and off settings are switches. With several objects picked and differing values, the switch reads Mixed.
- A bounded number is a slider drawn as a field. A click or a drag sets the value, and the arrow keys step it.
- Press and drag sideways on any number field to slide the value. Hold Shift for steps ten times finer. Click an arrow at either end to step once, or click once to type.
- A drag is one undo step.
- Units sit beside the number: millimetres for focal length and sensor width, metres for lengths and degrees for angles. Typing degrees writes radians in the recipe.
- A number shows three decimals at most. The stored value changes only when you edit it.

The Properties card scrolls down only. Its rows fit the panel width, and a row of chips wraps to a second line before it would cut a name.

#### Paint tab

The Paint tab holds Texture Paint and Vertex colors. The **Paint onto** row at the top switches between them.

With the Base Color channel and the Brush tool, a drag across the selected object paints a stroke into its material:

1. Select an object that has UVs.
2. Drag across it in the viewport. A click paints one dab.
3. Press Esc during a drag to cancel it.

A stroke is one undo step named Paint stroke. A reload keeps it, and a GLB export holds the painted texture. The panel says why it cannot paint when the object is skinned, has shape keys, draws as several parts or material slots, or has a material a stroke cannot go into (an image, text or layered pattern, or a tint over a pattern colour).

A stroke stores the brush shown under the tools: radius, strength, hardness from the falloff, and colour. One object holds up to 64 strokes of up to 32 points each. After that the panel says so and adds nothing. An object that shares its material with another gets its own copy on the first stroke.

With **Vertex colors**, the same drag colours the vertices under the brush. No UVs are needed.

- Each vertex within the radius takes the brush colour in proportion to the strength. It is full up to the hardness and fades to nothing at the radius.
- Every other vertex keeps its colour.
- A mesh with no vertex colors gets them on the first stroke, white where nothing was painted.
- A basic shape becomes a mesh of its own first. A mesh other objects use is copied.
- A stroke is one undo step named Paint stroke, saved as a `vertex_color` edit with a `brush`. One mesh holds up to 256 edits and a stroke holds up to 32 points.
- Vertex colors multiply the material colour. A tinted material shows one line that says so, with a **Set tint to white** button.
- The panel refuses with a message when the object is skinned, has shape keys, draws as several parts, has modifiers (apply them first) or is not a mesh or basic shape.

Undoing or redoing a stroke clears its Painted stroke message.

#### Modifiers tab

The tab shows one collapsible block per modifier, then the **Add Modifier** button. The button opens a menu of every modifier the engine runs, in four groups:

| Group | Modifiers |
| --- | --- |
| **Generate** | subdivision, mirror, array, bevel, solidify, screw, wireframe, skin, decimate, remesh, weld, triangulate, build, bounding box, convex hull |
| **Deform** | twist, bend, taper, stretch, cast, displace with a noise pattern, smooth, Laplacian smooth, wave, hook, warp, ocean |
| **Normals** | smooth by angle, weighted normal, edge split |
| **UV** | UV project, UV unwrap |

- A Search row tops the menu. Type to replace the groups with one list of matches. Enter adds the first match and Esc clears the search.
- Each modifier starts with values that change the mesh. Some change only data a plain cube does not show, such as normals, UVs and merged points. A deformer needs a mesh with points to move, such as one under a subdivision.
- A block shows only the settings that apply. Build shows its seed only for a random order.
- Lattice, curve, join, set position and UV pack point at another object or need data a person does not pick from a menu. Agents add them through the recipe, and the tab shows them as a block with no settings.
- A block has a show-in-viewport switch, move up and down (or drag the grip), Apply and Delete.
- A shape from the Add menu becomes a mesh with its first modifier.
- Apply bakes that one modifier into the mesh as if it were first. The others stay in the stack.
- Each change is one undo step.
- Edit mode on a mesh with modifiers edits its base cage. The stack stays live on preview and commit.

With nothing selected, the tab shows a dashed slot that asks you to select a shape or a mesh.

### Editor drawer

Wide 2D, graph and timeline editors sit in the collapsible, resizable drawer along the bottom of the viewport: **Assets**, **UV Editor**, **Map Viewer**, **Paint**, **Nodes**, **Anim Pro**, **Grease Pencil** and **Sequencer**. `Ctrl+Space` maximizes the drawer while it is open.

The **Map Viewer** lays out the selected part's base colour, roughness, metallic, normal, height, emission and paint mask maps in UV space.

- Pick a map, use the wheel to zoom and drag to pan. When the image has focus, `+`, `-`, `0` and the arrow keys work too.
- Switch the UV wire on to see seams and stretched islands. A dense part shows island borders until you zoom in.
- The readout gives the texel, the UV and the value under the pointer. Colours are the stored sRGB bytes as hex. Roughness, metallic, height and the mask run 0 to 1. A normal shows x y z from -1 to 1.
- A part with no UVs or no map says what to add.

### Agent card

The card sits at the foot of the right column. It shows only when the host page offers a chat (see [Agent chat](#agent-chat)). Without a chat there is no card, no **View > Agent** row and no key.

- The title row has the chat icon and a minimize button. There is no close button. **View > Agent** and **Alt+M** show and hide the card.
- The card holds the conversation, then a message field with Send. Send becomes Stop while a run goes on.
- The conversation shows your messages, the reply as it streams, and quiet one-line rows for each step and outcome.
- Drag the top edge to resize it. Studio remembers the height, the minimized state and whether it shows.

The column holds Scene (at least 192 px), Properties (at least 240 px) and the card (at least 252 px, or 320 px while a notice shows). The card stacks under them only in a window at least 856 px tall. In a shorter window the card and Properties take turns: pressing the folded one opens it and folds the other. In a window under the compact width, the card lies over the scene.

## Workspace tabs

Below the compact width (820 px), the active tab keeps its icon and label while the others show only icons.

A fresh Studio has **Layout**, **Modeling**, **Shading**, **Animation** and **Rendering**. Each is built on one of four kinds: Build, Look, Animate and Export. Each tab shows only the panels and rail tools its step needs. Opening a panel from anywhere, entering mesh edit mode or adding a keyframe brings its workspace forward.

A workspace is not saved in the recipe, and undo does not touch it. Studio remembers the active tab per scene, and in unsaved drafts, in the browser's storage. Reopening a scene returns you to where you left off. A scene opened for the first time uses **Settings > Interface > Open in**.

### Edit the workspaces

A workspace is a name, a base kind and what it remembers: the viewport shading, the inspector tab you last picked in it and whether mesh edit mode opens with it. The defaults:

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

The set is kept in the browser's storage across launches, never in the scene recipe. A tab saved as build, look, animate or export opens Layout, Shading, Animation or Rendering.

### Dock cards and the left column

A second dock column sits against the left edge. It holds no card until a host adds one, so it takes no width. `studio.addDockCard({ id, title, icon, element, side: 'left' })` puts the DOM node `element` in a card that looks like the Scene and Properties cards. It returns `{ element, remove() }`. With `side: 'right'` the card joins the right column.

Docked, the column resizes by its inner edge. The arrow keys step it, a double click resets it, and Studio remembers its width. Floating, the cards lie over the viewport beside the tool strip.

### What each kind shows

| Workspace kind | Icon | Panels | Left rail tools and docks |
| --- | --- | --- | --- |
| **Build** | Cube (`node`) | **Object**, **Modifiers** | Select, Move, Rotate, Scale, Snap + target, Mesh edit mode (**Tab**, with Vertex/Edge/Face, Proportional editing and Mesh tools), Add, Undo, Redo, Grid, See-through (**Alt+Z**), Panels. The Scene card shows |
| **Look** | Droplet (`material`) | **Looks**, stack (wrench), **Look** | Select, Move, Snap + target, Add, Undo, Redo, Grid, Panels. The Scene card shows |
| **Animate** | Play (`play`) | **Camera**, **Object** | Select, Move, Rotate, Scale, Snap + target, Add, Undo, Redo, Grid, Panels. The Scene card and the bottom timeline show |
| **Export** | Export tray (`export`) | **Export** | Undo, Redo, Grid (locked), Panels. The Scene card and timeline hide, and the viewport locks to the saved shot |

- **No empty panels.** With nothing or an incompatible item selected, **Object** asks you to select an object. The Modifiers tab shows a dashed slot. **Render**, **Looks**, **World**, **Effects**, **Camera** and **Export** always hold scene-level controls.
- **Mesh editing lives in Build.** **Tab** on a shape or mesh brings **Build** forward. Switching away from **Build** leaves mesh edit mode.

### Viewport shading

Four round buttons at the top right of the viewport pick what the viewport draws:

| Mode | What it draws |
| --- | --- |
| Wireframe | The Solid backdrop and grid with no surface. Polygon edges show as thin dark lines, the back ones too. The selected object's edges are orange |
| Solid | One matte grey clay for every object under the studio light. No cast shadows, fog, effects or post passes |
| Material | The scene's own materials under the same studio light. No shadows, fog, effects or post passes |
| Rendered | The scene's full look |

- Each workspace opens in the mode it remembers: Layout and Modeling in Solid, Shading in Material, Animation in Rendered. Export draws the saved shot, stays Rendered and hides the buttons.
- **Z** opens the same four modes as a pie at the pointer. **Shift+Z** flips Wireframe.
- Studio keeps the choice for that workspace across launches. It is a display choice only. It changes nothing in the recipe, is not undoable, and a saved still always draws the scene's own look.
- Wireframe loads its drawing code the first time you pick it, and shows no edges until then.
- In a straight side view the standing grid is drawn over the whole screen, the floor included.

### Output frame

The viewport draws the scene's output size (Render > Output) as a frame of that shape, centred with room around it. The world outside the frame is dimmed. The view widens so the whole frame fits, at any viewport size and for any lens or projection.

What sits inside the frame is what Save PNG and a render write, edge to edge. The frame button on the rail, or **Output frame** in Settings > Viewport, shows or hides it outside Export. Studio keeps the choice (`frameGuideVisible`, off by default). The frame is a view setting. The recipe and its field of view do not change, and framing the selection fits it inside the frame.

### Motion trail

**View > Motion trail** (off until you turn it on, and remembered) draws the path the selected part travels in the Animation workspace. You see a thin line, a small dot on every translation key and a larger dot where the part is at the playhead.

The path comes from the same motion that plays. A parent, easing and a muted channel count as they do in playback. A part with fewer than two live translation keys shows nothing. The trail is a viewport aid. It is not saved in the scene, is not an undo step and does not appear in a render or an export.

## The grid, the floor and the panels

The ground carries a grid that covers the floor far out, with the X axis in red and the Z axis in blue.

- Up close it has one line per metre. Zooming out grows the step tenfold (10 m, 100 m). Zooming in shrinks it (10 cm). The readout at the bottom left names the step.
- Every tenth line is stronger. Lines thin and fade with distance.
- The grid is a working aid. It is not part of the recipe and stays out of PNG, GLB and pack exports. `studio.setGridVisible(false)` hides it from code.
- Front, Back, Right and Left first centre the selection (or the whole scene), then look straight along the axis. They keep the distance unless the object would not fit.
- Looking along X or Z, the grid stands up behind what you look at, facing you. Red X shows in Front and Back, and blue Z in Right and Left.
- Every line is centred on the edge it marks, so the edges of a block sit exactly on the grid.

The floor reaches the horizon however far you zoom out (up to 400 m from the target). The viewport draws the scene beyond the `far` of the scene camera. A PNG export still uses the scene camera as saved. The viewport leaves its own floor out when the recipe sets `environment.ground` to false or one of its parts already forms the floor.

### Selection outline

The selected object gets an outline that follows its shape. It goes between the points of a star and around each letter of text. An object with more than 8,000 triangles (a scan) gets the same outline from a mask the graphics card draws. Without WebGL2 it gets an outline around its hull.

### Panel layout

- **Width.** Docked, drag the inner edge of the right column to make it 240 to 520 px wide. Drag the gap between the two cards to give the Scene card more or less of the column.
- **Rail strip.** Push the edge 80 px past the narrowest width and the column folds to a 40 px strip of small icons. Minimizing Scene and Properties (and History, when it shows) folds it the same way. A press on any icon opens the column again, as does pulling the edge out by 80 px or a double click on the strip. The column opens at the width it had. Studio keeps a fold made with the edge (`panelRailed`).
- **Left column.** It folds the same way to one icon per card (`leftPanelRailed`).
- **Floating.** Each card is its own window. Drag its left edge to change only its width, and its bottom edge to change only its height. Hold Ctrl (Meta on a Mac) to resize both cards together. The grips show under the pointer or the keyboard, take the arrow keys, and a double click resets that card to its automatic size.
- **Card fold.** The arrow in the head of each card folds it to its head.
- **Saved sizes.** Studio keeps `sceneWidth`, `propertiesWidth`, `sceneHeight` and `propertiesHeight` for floating cards, and `panelWidth` and `sceneShare` for the docked column. A size of 0 means automatic.
- **Default layout.** The bar, the rail and the column sit on the edges of the window, so nothing covers the scene. Turn on **Floating panels** in Settings to let the scene fill the window with the panels over it.
- **Narrow windows.** Below 820 px the two cards start closed. The right panel button on the rail opens them. The rail has a left and a right panel button, and a button with nothing to open is not shown.

### Lost graphics context

When the browser drops the WebGL context, Studio pauses the picture and shows a notice over the viewport. It draws again by itself when the context returns, with the scene, selection and camera untouched. The notice offers **Reload** if the context has not returned after a few seconds. A frame that throws is handled the same way: the notice names the error, and the next change to the view tries again.

## Timeline

![The Animation workspace with the camera tab on the right and the timeline docked under the viewport](/docs-media/studio-timeline.webp)

In the Animation workspace the timeline is a dock along the bottom of the window, 260 px tall by default. The viewport shrinks to make room, so the scene is never covered.

- Drag the top edge (or press Up and Down on it) to resize the dock between 160 px and 60 percent of the window. Studio remembers the height.
- The header holds the transport: jump to start, previous key, play or pause, next key, jump to end and loop.
- The playhead reads as `Frame 12` and `0.50 s of 4.00 s`.
- The header also holds **Add key**, Auto-key, Duration, FPS, Interp, the Selected or All animated filter, Key channel and Motion & Constraints.
- A ruler with second and frame ticks scrubs time. Press or drag anywhere on it. The drag keeps working when the pointer leaves the ruler.
- The playhead is one line through the ruler and every lane, with a handle in the ruler that drags too.
- Each keyed property of the object has a lane on the ruler's time scale. A key at 1.0 s sits under the 1.0 s tick.
- With nothing keyed, the lanes show one line that says what to do.

### Edit keys

- Click a diamond to select a key. Drag it along its lane to retime it.
- Press Left and Right (Shift for finer) or Delete on a selected key. The editor under the header changes its time, value (rotation in degrees) and easing.
- Drag across empty lane space to draw a selection rectangle over the keys of any rows. Click selects one key and Shift-click adds one.
- Dragging a selected key moves all selected keys by the same whole frames. Hold Alt for free time in thousandths of a second. A readout beside the dragged key shows the change, such as `+12 f`.
- Esc puts everything back. One undo step puts back the whole move.
- Keys never go below 0 s or past the end. A key stops one frame short of an unselected key of its own channel. So keys of one channel never swap order or share a frame.
- Delete removes every selected key in one step.

### Zoom and pan

- Ctrl or Cmd with the wheel zooms the time scale around the pointer. It is never wider than the duration and never under a quarter second.
- Shift with the wheel, or the scroll bar, pans.
- **Fit** shows it all again.

### Hide, lock and mute rows

Each row ends with a fixed column of toggles.

- The **eye** on a part row hides or shows the part. It is the same flag as the Scene list eye.
- The **lock** on a part or channel row keeps a person from writing its keys. No key of a locked part or channel is added, moved, deleted, retimed or reshaped from the timeline, the scrub bar, Add key, Anim Pro Key selected, the property panel key buttons or the curve and sheet editors.
- Each refusal leaves the scene and the undo stack as they were. The status line says why.
- With Auto-key on, moving a locked part still moves it and writes no key. The status line says so once per drag.
- Agent edits, undo and redo are not held by the lock. Undo and redo of an earlier key edit work while the row is locked.
- A lock follows the part. Deleting the part drops its lock. A lock is a view setting. It stays through selection changes and workspace switches, is not saved in the scene and is not an undo step.
- The **mute** button between the eye and the lock turns a channel off without losing its keys. A muted channel is not sampled. Its part holds its base value in playback, previews, renders and the GLB export, which lists the track as left out. The keys and the clip length stay, and the row shows its keys faded.
- On a part row, mute mutes every channel of the part. It reads Mixed when only some are muted.
- Muting is saved in the scene as `muted: true` on the motion track. It is one undo step, and a locked row refuses it.
- Every edit of a muted track keeps it muted: moving, adding or deleting a key, changing interpolation, curve edits and duplicating the part.
- A bake refuses a part with a muted track and names it. Unmute first.
- A part row shows the merged keys of its channels. It moves them live while any of those keys is dragged.

### Add in-between

The **Add in-between** button in the timeline settings has an **In-between %** field (0 to 100, default 50). It writes a key at the playhead on every position, rotation, scale and opacity channel of the selected part that has a key before and after it. The value lies that percent of the way from the previous key to the next, whatever easing the segment has.

- A key already at the playhead is replaced.
- A channel without a key on both sides is left alone.
- A part with no such channel is refused with a message that says to key it on both sides first.
- Each edit is one undo step and is written to the recipe's motion tracks.

The timeline footer also holds FPS snapping, duration and loop controls, `LINEAR`, `STEP`, `SMOOTH` and `CUBICSPLINE` interpolation, the `All animated` multi-object dope sheet toggle, channel keying (`visible`, `light`, `camera`, `material`, `morph`) and the collapsible `Motion and Constraints` drawer. That drawer holds NLA clip layers, 23 node constraints and 6 F-curve modifiers.

## Physics & Rig tab

The `Physics & Rig` (`sim-rig`) tab discloses its parts step by step with `Add component +`. It covers rigid bodies, 6 joints, force fields, cloth, soft body, particles, gas, smoke and fire, ocean, settle and fracture actions, armatures, 4 IK solvers, spring bones, up to 16 shape keys, and ARKit expressions and visemes.

## Export

![The Rendering workspace: the saved shot inside the output frame, and the Export card with Image, Model and Web pack groups](/docs-media/studio-export.webp)

The Rendering workspace is the Export workspace. The Properties card is titled Export and the Scene card hides. The card holds one group for each export, in the order Image, Model and Web pack.

Each group has an icon at its title, the facts about what will be written, and one button:

| Group | Facts shown | Button |
| --- | --- | --- |
| Image | The shape and pixel size of the picture. It is the scene's output size from Render > Output, not the viewport's | Save PNG |
| Model | The parts and triangles of the model | Save GLB |
| Web pack | What a still pack leaves out | Save pack |

- The facts stay in view. Studio works out the pack facts only while Export is open.
- Under the button, one line says what was written: a check, the file name and size. A warning mark and the reason show when the save failed. The row is reserved, so nothing moves when it appears.
- A save in Export draws no toast, because that line is the report. A screen reader still hears it.
- The line clears when the scene changes, when you start another save of that group and when you leave the workspace.
- A scene with no parts disables Save GLB and Save pack and says why at the group. A pack whose facts cannot be worked out shows the reason there too.
- The PNG is drawn at the output size. Studio has no transparency setting yet.
- The Image group also offers Raster or Path Traced mode (`cpu`, `gpu` and `webgpu` backends, samples, and OIDN or wavelet denoise), `PNG 8-bit`, `PNG 16-bit`, `Multi-layer EXR` (with selectable `normal`, `depth`, `albedo`, `objectId`, `cryptomatte` and `aov` passes), `MP4 Video` and `Turntable`. The Model group offers `GLB`, `OBJ + MTL`, `STL` and `PLY`.

The viewport draws the saved shot while Export is open: the scene camera, with no grid, object marks or handles, inside the output frame in the accent colour. The frame shows here even when it is off elsewhere. Below the compact width the card is a column beside the picture, and the picture takes the free space.

Export is a read-only look at the shot. Editing shortcuts, the tool buttons, edit mode, picking, dragging, the context menu and the Add menu do nothing. The grid and output frame toggles, and the menu rows that edit or change the view, look disabled. The viewport does not orbit, pan or zoom, so a free view of an animated camera is kept as it was. It comes back with the grid, the tool and the selection when you leave. Undo, redo, Open, Save and Settings still work.

### Model formats

Choose **OBJ + MTL**, **STL** or **PLY** under Model. A unit and an up axis appear (a GLB has neither). The unit starts as the scene unit. An OBJ saves its material file next to it. An STL in millimetres with Z up opens in a slicer at the right size and the right way up. It reads back into Studio with the same choices to the same size.

## UV Editor

![The UV Editor drawer maximized over a sphere: the 2D UV map, island stats, unwrap tools, island tools and pins](/docs-media/studio-uv.webp)

Open the **UV Editor** tab of the editor drawer. It shows the 2D UV map of the selected part, with the **Checker**, **Seams**, **Overlaps** and **Reset** buttons, and the stats: Islands, Coverage, Stretch and **px/unit**. Under the map sit these groups:

| Group | Buttons |
| --- | --- |
| Unwrap & Projection | Smart Box, Angle Unwrap, Planar, Cylindrical, Spherical |
| Island Tools | Pack Islands, Normalize Density, Flip U, Flip V, Rotate 90 |
| Pins | Pin, Unpin |

The `uv_unwrap` modifier also has a `semantic` method (WASM). The `uv_project`, `uv_pack` and `uv_warp` modifiers work with a scene target picker.

**px/unit** is the texels per model unit (the mesh's own units, before node scale) of the selected islands, or of all islands when none is selected. It is the square root of UV area times texture pixels squared over surface area, for a 1024 px texture.

Pick an island and press **Pin** to freeze it. **Unpin** frees it again.

- A pinned island is drawn with a dashed outline.
- **Pack Islands**, **Normalize Density** and every unwrap or projection refuse while any island is pinned, because they move every island.
- Flip and rotate also refuse on a selection of more than 2048 faces. They leave pinned islands out of the selection.
- Pins are saved in the scene as the node's custom property `uvPinnedFaces` (the lowest face of each pinned island). They survive save and load. A scene without pins carries no extra field and keeps its geometry bytes.

## Move, rotate and scale

Each tool has its own handle shape, so the shape says what a drag will do: arrows move, rings turn and squares scale.

- A handle does not have to be hit exactly. A press within about 11 pixels of an axis or ring, or 16 pixels of its tip, takes it.
- The handles follow the object, not the camera. The three axes are the object's own X, Y and Z.
- The handles have no border at rest. The one under the pointer grows thicker and brighter and gets a pale border.
- An axis that points almost at the camera is drawn longer. So it never shrinks to a stub you cannot catch.

| Tool | What a drag does |
| --- | --- |
| **Move** | Moves the object exactly as far as the pointer travels along the axis. Snapping moves in steps (0.25 m unless you change it in Settings). A dashed outline stays where the object was, and a dashed line runs from there to where it is now. A new object lands on the ground beside the ones already there |
| **Rotate** | Turns the object by the angle the pointer sweeps on the ring. Snapping turns in steps (15 degrees unless you change it in Settings). The other two rings leave, a dashed spoke stays where the drag began, a solid spoke follows the object and a faint wedge fills the angle turned. A turn can go past half a circle and keeps counting |
| **Scale** | An axis handle scales by how far you pull it: twice the distance doubles that axis. The centre handle scales all three. Snapping moves the factor in steps of 0.1 |

The dashed lines are pale with a dark border, so they show over a pale object and over the dark ground.

### Orientation

**Orientation** picks the axes the Move and Rotate handles follow. The button at the start of the transform bar shows the current one by icon (a globe for Global, a box for Local) and name. Studio keeps the choice (`transformOrientation`).

| Choice | Handles follow |
| --- | --- |
| **Local** (default) | The selected object's own axes, so a turned crate moves along its own length |
| **Global** | The world's axes. X is always the same direction on screen, and a turn goes about the world axis even under a turned parent |

Scale keeps to the object's own axes in both, since a size is stored along them.

### Pivot

**Pivot** picks the point that Rotate and Scale turn or grow a selection of two or more parts around. The parts move as well as turn. The button after Orientation shows the choice. Studio keeps it (`transformPivot`).

| Choice | Point |
| --- | --- |
| **Active part** (default) | The last part you picked |
| **Selection centre** | The middle of the box around everything selected |
| **Average of origins** | The mean of the parts' origins |
| **Each part's origin** | Every part turns in place |

The handles stand on the pivot for the whole drag, and one drag is one undo step. The result is saved as the parts' ordinary translation, rotation and scale. A part under an unselected parent is carried about the pivot in world space. Edit mode keeps the selection centre of the vertices, edges or faces.

### Snapping

Snapping is a state, not a tool. The **magnet** on the transform bar turns it on and off. It is filled and tinted while snapping is on. The chevron beside it opens a panel under the bar with the targets: **Increment**, **Vertex**, **Edge**, **Edge centre**, **Face** and **Face centre**. One target is active at a time. Picking a target also turns snapping on.

- **Shift+Tab** does the same as the magnet while the page has the keyboard, or while the canvas has it and the pointer is over the viewport. With the canvas focused and the pointer elsewhere, or with any other control focused, Shift+Tab stays the browser's way back.
- Hold **Ctrl** during a drag, or a G, R or S move, to flip snapping for that move, live, in both directions.
- Studio keeps the switch and the target between visits. **Settings > Reset** puts them back to off and Increment.
- Move, rotate and scale obey the one state, by handle and by key.

| Target | Behaviour |
| --- | --- |
| **Increment** | A move steps by the Settings value (0.25 m by default). A move along an axis steps the distance travelled. A move in a plane, or the free move of the centre handle, puts the position on the grid. A turn lands on the Settings angle (15 degrees by default). A scale lands on steps of 0.1 times the starting size. Rotate and scale use these steps whatever the target is |
| **Vertex** | Lands the moved object on a vertex of another object. Move the pointer within 12 pixels of one and a ring marks it. The vertex of the moved object nearest to it lands there. It works on the free move (the centre handle, or G with no axis key) |
| **Edge**, **Edge centre**, **Face centre** | Work like Vertex but land on an edge, the middle of an edge or the middle of a whole flat face. A box side is one face, and the diagonal that splits it into triangles is skipped |
| **Face** | Drops the moved object on the surface under the pointer, resting on it along the surface normal. It works on the free move too |

The search lives in `src/snap-targets.js`. It also holds the pivot helpers that rotate or scale several parts about one point. Studio has no 3D cursor, so the cursor pivot is not offered.

The cost of Vertex snapping is capped. In a scene with more than 512 parts, 512 parts picked evenly are ranked by how near their centre is to the pointer. The 48 nearest are searched, and 20,000 vertices in all are projected. The moved object tries at most 512 of its vertices. A heavy scene stays responsive. On a very dense mesh a vertex between the sampled ones is not found.

When nothing is in reach, the move stays free. With several objects selected they move, rotate and scale together around the chosen pivot as one undo step. The active object is the one that snaps. Selected roots whose parent is not selected keep their offsets, or orbit or scale around that pivot. A non-uniform scale of a part turned off the handle axis is approximated per axis, with no shear.

In edit mode a move of vertices, edges or faces obeys the same toggle and targets. Increment steps the move. Vertex lands a picked vertex on another vertex of the mesh or of another object. Face places the selection on a surface under the pointer.

The controller exports `snapSelectedToAt(pixelX, pixelY)`, a one-shot placement of the selection that is one undo step. Studio's own interface does not call it.

One drag is one undo step, and undo leaves the viewport camera where you put it. Undo and redo of an edit, of adding or duplicating an object, and of deleting one change the scene already built instead of building it again. A large scene stays responsive.

## Variants

When an agent tries several versions of your scene, Studio shows them as a row of small labelled pictures at the bottom of the viewport. The row is centred in the free strip between the tool rail and the edge, 12 px clear of each. With more variants than the strip holds, the row scrolls sideways and fades at an edge that has more cards. With no variants the row is not there.

- **Look.** Click a picture (or press Enter on it) to look at that variant. Its picture is drawn over the viewport canvas and under the toolbars, shading buttons, view gizmo, readout and tool rail, which stay usable. A line by the row names the variant and says how to leave. Your scene, its history and the undo stack stay as they are.
- **Leave.** Click the picture again, or press Escape with focus anywhere in Studio. Focus stays on the picture you used. While a variant shows, the viewport is locked like the Export workspace. The same selection and tool are back when you leave.
- **Keep.** Takes the variant as your scene in one undo step. Undo brings the old scene back. Keeping one drops the others.
- **Discard.** Hides a variant on this page only. The agent still holds it, so it comes back if the agent changes it.
- **Keep is off** with the reason "made from an older version of the scene" when the variant's base scene is not the scene this page holds. Studio compares the variant's `baseKey` with the same text of its own scene (`JSON.stringify(controller.exportRecipe())`). An edit in Studio, another kept variant or an agent edit turns Keep off at once. If a variant's recipe cannot be loaded, Keep shows a message and changes nothing.

The agent lists variants through a `<scene file>.branches.json` file that `crucible agent` writes next to the scene. It holds at most 8 variants and is removed when none are left. `crucible agent` writes it again after every fork, keep, dispose and every edit that changes the scene, so `stale` and `baseKey` stay current.

A host that shows the scene reads the file with the scene. `createStudioAgentBridge` hands `branches`, each with its `baseKey`, to `onSceneUpdated`. The host passes the list to the page by dispatching `crucible-studio-variants` on the Studio root with `detail.variants` (`{ name, recipe, stale, baseKey }` each). That host wiring lives outside this repository. Crucible ships the file, the bridge and the page side. A page without such a host never shows the tray.

## Measure

The ruler button on the left rail turns on Measure. Pick what to measure from the box at the foot of the viewport, then click in the viewport. The line and its value stay over the scene and follow the camera. Nothing you measure is saved, undone, rendered or exported.

| Kind | How | Result |
| --- | --- | --- |
| **Distance** | Click two points on surfaces. A click within about 12 pixels of a corner snaps to it. Shift+click an object to measure to the whole object | The distance. For an object, the gap between the surfaces and the distance between the centres, the same numbers as `scene_inspect` with `measure` |
| **Angle** | Click the end of the first arm, the corner, then the end of the second arm | The degrees at the corner |
| **Thickness** | Click a surface. A ray goes into the object, against the surface normal, to the next surface of the same part | That distance. A single sheet with nothing behind the click reads "No opposite wall" |

Lengths use the scene's working unit (`output.units`, metres when none is set). Escape (with focus in Studio) clears the measurement. Escape again, or choosing another tool, turns Measure off. A left drag with Measure on does not orbit. Use the middle button or the wheel.

## Pen

The pen button on the left rail (or **Shift+P**) draws a curve point by point.

- Click to place a corner point.
- Press, drag and release to place a smooth point. Its two handles mirror the drag, in a plane at the height of the point.
- A point lands on the surface under the pointer when there is one. Otherwise it lands on the ground at the height of the first point.
- With snapping on (the magnet, or Ctrl held to flip it), points land on the snap step.

While you draw, the curve so far is a solid line and a dashed line runs from the last point to the pointer. The hint at the foot of the viewport names the next action.

| Key or click | Action |
| --- | --- |
| **Enter**, a **double click**, a click on the last point, **Finish** | Ends an open curve |
| A click on the first point | Closes the curve (three points or more) |
| **Backspace** | Removes the last point |
| **Esc**, **Cancel** | Drops the whole curve |

Fewer than two points adds nothing. Finishing adds one `curve` part to the recipe as one undo step named "Draw a curve". It selects the part and switches to Move. The part stands at the first point, so the move handle sits on the curve. Undo removes it, and redo brings back the same recipe. A left drag with the Pen on does not orbit. Use the middle button or the wheel.

### Edit a curve

Select a curve part, turn the Pen on and press **Edit curve**. The Pen bar shows the button while nothing is being drawn. The curve's points show as filled dots, and their two handles as open dots on a line. Each action is one undo step, saved in the form the Pen writes, so a saved scene reopens with the same curve.

- **Drag a point** and its handles move with it.
- **Drag a handle** and the opposite handle turns to stay on the same line and keeps its length. So the point stays smooth. Hold **Alt** to leave the other handle alone (a corner).
- Hold **Alt** while dragging a corner point to pull out its two handles.
- **Click the curve** between two points to add a point there. The new point sits on the curve and its neighbours get shorter handles, so the shape does not change. The point is selected, so you can drag it at once.
- **Click a point** to select it, then press **Delete** or **Backspace** (or **Delete point**) to remove it. A curve keeps at least two points (three when closed). The status line says why a delete did nothing.
- **Closed** toggles the curve open or closed (three points or more to close).
- **Esc** during a drag drops it and changes nothing. The next **Esc**, or **Done**, leaves the editor, keeps every edit and stays in the Pen. One more **Esc** turns the Pen off.
- A click on empty space only clears the selected point. The part stays selected and the editor stays open.

A drag keeps the spot you grabbed under the pointer. The part follows while you drag. A curve too heavy to rebuild every frame shows the old shape faint beside the new one. A drag that ends within a few pixels of where it began stores nothing.

A drag shows its result as lines and dots while you move, and changes the part when you let go. Points move on the horizontal plane through the point you grabbed, so a point never leaves its height. To change a height, move the part or draw again. Snapping follows the same rule as the Pen. A part inside a parent says to clear the parent first. A curve built from splines is not edited. A curve shared by several parts gets its own copy for the edited part.

## Print check

The Print check tab says whether the selected mesh can be printed as it stands. Press **Check**. The tab lists each failing check with its count and measured value, or shows Ready to print when all pass.

It uses the same check as `mesh_inspect` with `print` ([docs/mesh.md](mesh.md#check-a-model-before-you-print-it)):

- The surface is closed (with the number of open edges).
- Walls are at least the minimum wall thick.
- No face overhangs more than 45 degrees.
- The model fits the bed, when you give one.

Minimum wall (0.8 mm by default, the same in every unit) and the bed width, depth and height are typed in the scene unit. Leave the bed empty to skip it. The mesh is judged as posed.

- Choosing a failing row selects the part and flies the viewport to the first triangle the check names. Studio has no highlight for a triangle list outside Edit mode, so the triangle itself is not marked.
- The tab is in Build only. Export locks the outliner and shows the saved shot.
- The Check button names the object it will measure ("Check Part"). A group is measured through its mesh children together. With several objects selected, the tab checks the active one.
- Changing the selection or editing the mesh clears the list.
- The check runs on the main thread after the busy state paints. A mesh of a few hundred thousand triangles holds the page for about two seconds.

## Face rule

Pick faces in Edit mode, and the Face rule tab turns them into a rule the agent can reuse. Press **Describe for the agent**. The tab shows a plain sentence such as "the 12 faces facing up" or "the 8 faces inside the box x 0 to 2, y 0 to 0, z 0 to 4", the rule itself, and whether it is exact. A face number changes when the mesh is rebuilt. A rule such as "faces facing up" still finds the same region, so a request like "paint this part red" keeps its meaning.

The tab tries the simplest rule first: all faces, a tag, a material slot, a face set, a direction (snapped to an axis when close), a box in object space, the connected part that holds the pick, then any two of those joined with `and`. It keeps the first one that selects exactly the picked faces.

When none does, it shows the closest rule with two numbers: how many of the picked faces it finds (recall) and how much of what it selects is picked (precision). It keeps the explicit face numbers as a fragile fallback. It never passes off an approximation as exact.

The status line says "Exact, and holds when the mesh is rebuilt" only when the rule also selects the same region (same area and centre) on a copy of the mesh subdivided once. Studio checks that for meshes up to 20,000 faces. Otherwise it says "Exact on this mesh, may drift after a rebuild". Box numbers are in the part's own space. **Show rule** opens the rule JSON.

**Attach to next message** puts the rule on the next message to the agent. The Studio agent chat sends your words followed by a text block with the part, the sentence, the rule for a `select` field and how far to trust it. It shows that text in the conversation and clears the chip when it sends. A chip with a remove button shows what is attached. A host that shows its own chat gets the same item (`{ kind: 'faces', id, label, rule, exact, robust }`) through `addToChat`.

**Copy rule** copies the sentence and the rule. Describing and attaching change nothing in the recipe and add no undo step. The same logic is the library function `describeFaceSelection(mesh, faceIndices)` in `src/mesh-describe-selection.js`. The tab is in Build only.

## Mesh problems

The Mesh problems tab shows where the selected mesh is broken. It lists one row per kind of problem the mesh check finds, each with its count: edges shared by three or more faces, open edges, flipped faces, faces with no area and loose vertices. A mesh with none shows one line that says so.

- Click a row to enter Edit mode on the mesh and select the faces of that problem (the vertices, for loose vertices). It is the same selection as the `{ "problem": code }` rule in [Select by problem](mesh.md#select-by-problem).
- A problem that only reports a sample, such as thin walls, shows its count as plain text, because a selection would miss some of it.
- The check runs while the tab is open, a moment after the mesh stops changing. An edit or an undo refreshes the list, and a large mesh never holds up a selection change.
- The tab is in Build only.

## Check a mesh in the viewport

Four View menu toggles draw what you need to see before export on the selected mesh. All are off by default, and Studio keeps them in the browser.

| Toggle | What it draws |
| --- | --- |
| **Face orientation** | Tints a face green when its front is outside and red when its front is inside, so a flipped face or an inside-out part shows at once. A face is inside when its part has negative volume or its winding disagrees with its neighbours |
| **Normals** | A line from the centre of each face along its normal. **Normal length** in the View menu cycles short, medium and long: 4, 8 and 16 percent of the mesh's bounding diagonal, never shorter than 10 pixels |
| **Mesh statistics** | Vertices, edges and faces (triangles, quads, other) for the object and, in Edit mode, for the selection. Then the problem counts of the mesh check with a check or warning icon |
| **Seams and sharp edges** | Marked edges in two colours, with a legend line in the readout. Sharp includes the edges where shading is split, which is how a flat shaded mesh reads. When every edge is sharp, the overlay draws none and the readout says "Sharp: all edges (flat shaded)" |

The overlays are drawn over the picture and do not hide behind other parts. They draw only faces whose outer side faces the camera. They draw an edge only when one of its faces does, or when it lies on the border of the mesh.

The overlays draw at most 2,500 faces, 2,500 normals and 6,000 marked edges per kind. Past that they draw a sample (inward faces first), and the readout says how many of how many. The polygon mesh, face orientation and the problem check wait for the mesh to rest for 150 ms and run outside the frame. A drag in Edit mode hides the geometry overlays until it stops.

## Scene unit

The Scene unit row in the Render tab sets `output.units` (metres, centimetres, millimetres, feet or inches) as one undo step. Size readouts, drag labels, number fields, Measure and the Print check then use it. **Auto** (the first choice) removes the scene's unit, so it follows the unit in Settings. The row names it, for example Auto (cm).

## Type a size

Select one object, and the Object tab shows **Size** under Scale: Width, Height and Depth, in the unit set under Settings. Type a length such as `120` and press Enter, or leave the field. The object is sized to it as one undo step called Resize.

- The numbers are the size the object measures along its own axes in the scene. A turned part under a stretched parent still comes out the size you typed. Hover **Size** to read that the three numbers run along the object's own X, Y and Z.
- A plain number uses the shown unit. A suffix such as `0.05 m` or `2 in` wins. A single comma works as the decimal mark (`12,5 mm`).
- Escape puts the shown number back and makes no step.
- A size that would round to 0 shows its first digits instead. A size outside 1 micrometre to 1000 km is refused with the range in your unit.
- The link button beside **Size** keeps proportions. With it on, the other two axes grow or shrink by the same factor as the one you typed. Pressing the lock with a number half typed switches the lock first. And the number then applies with the new setting.
- A flat part with no extent along an axis, an object with relations (connect, attach and the rest) and an object a motion track moves are refused. A message under the row says why and what to do. The field is marked invalid until your next edit, and the scene stays as it was.
- The rows are hidden for a group and while several objects or none are selected.

In code, `controller.applyImportOperations([{ type: "set-dimensions", node, width, keepProportions }])` does the same sizing as the agent operation, in metres.

## Apply transforms and set the origin

Stretch a cube to a plank and its **Scale** reads 2, 0.5, 3. **Ctrl+A** (or **Apply…** in the right-click menu) opens the Apply menu: **Location**, **Rotation**, **Scale** or **All transforms**. The object looks the same, and the chosen rows read 0, no turn and 1. A mirror, bevel or array added later then works on the real size.

**Set origin…** in the same menu moves the point the object turns and scales about:

- **Origin to geometry** puts it in the middle of the bounds.
- **Origin to bottom centre** puts it under the object. The bottom is the lowest point of the bounds in the object's own space, not in the world.
- **Origin to selection** (in edit mode with something picked) puts it at the middle of the picked vertices.

After the move, a turn swings the object about the new point and nothing moves on screen. Objects parented to it stay where they are. Each choice is one undo step.

Apply turns a basic shape (box, sphere, cylinder and the rest) into a mesh, so its shape settings are gone until you undo. Studio says so. A geometry that other objects use is copied for the selected object only.

Studio refuses, and says what to do, for:

- an object that has children (apply them first)
- a mesh with modifiers (apply or remove them)
- text, an imported file or an object a motion track moves
- a mesh whose edit log is full
- Rotation alone on an object stretched unevenly, because it would shear (apply Scale as well)

In code, `controller.applyImportOperations([{ type: 'apply-transform', node, parts }])` and `{ type: 'set-origin', node, to }` do the same.

## Edit a mesh

The form of each Studio feature (tool, toggle, mode, operator, modifier, setting or panel) and the reason for it are listed in [Studio interaction forms](https://github.com/codepawl/crucible/blob/main/docs/studio-interaction-forms.md).

Select an object and press **Tab**. A shape from the Add menu's Mesh group (plane, box, circle, sphere, icosphere, cylinder, cone, torus) turns into a mesh on the spot, and edit mode starts. A mesh just enters.

- The cage appears over the picture: the polygon edges in pale lines, quieter on the far side, with the vertices as dots in vertex mode.
- Three buttons join the rail in the accent colour: vertex, edge and face, on **1**, **2** and **3**. A button below them leaves edit mode.
- The readout at the bottom names the mode. What you picked is drawn in the accent colour over the handles.
- Click picks the nearest vertex or edge, or the face under the pointer. **Shift+click** adds or removes one. A click on nothing clears the selection.
- The move handles stand at the centre of the selection and work as they do for an object.
- **Esc** during a drag puts it back. With nothing selected, **Esc** or **Tab** leaves edit mode.

The handles leave the pick in view. The centre dot gives way to a thin ring around the pick. Drag the ring to move on the screen plane. A click inside it still picks. Each arrow moves out whole, keeping its length, by the pick's reach on screen plus 12 pixels. Each plane square slides outward with its arrows. The ring and arrows stop moving out at 100 pixels, so on a larger face they overlap it. A plane square seen almost edge on, thinner than 4 pixels, is not drawn or grabbed. The arrow tips win over a square that lies over them.

### Edit mode keys

| Key | Action |
| --- | --- |
| **X**, **Delete**, **Backspace** | The Delete menu: Dissolve Vertices, Dissolve Edges, Dissolve Faces. Each acts on what you picked in any mode. Dissolve Edges also removes the vertices it leaves with two edges, so dissolving a loop leaves clean quads |
| **M** | The Merge menu: At Center, At First, At Last, Collapse. At First and At Last keep the vertex you picked first or last, so they work in vertex mode only. Collapse joins each connected group of picked vertices at its own centre. There is no At Cursor, because Studio has no 3D cursor |
| **F** | Makes a face from three or more picked vertices (or the vertices of picked edges, closing an open boundary loop with outward winding). It also splits a shared face with an edge between two non-adjacent vertices |
| **Ctrl+B** | Bevels the picked edges or faces. Pointer sets the width with a live preview. Wheel or **+** / **-** sets the segments (1 to 16). Click or **Enter** confirms one `bevel` entry. **Esc** or a right click cancels. Boundary edges, non-manifold edges or an empty pick are refused |
| **Ctrl+R** | Interactive loop cut across quad rings. Hover picks the edge ring and previews the cut lines. Wheel or **+** / **-** sets the cut count (1 to 16). A click locks the ring and the pointer slides a single cut along it (0.01 to 0.99). A second click or **Enter** confirms one `loop_cut` entry. **Esc** or a right click cancels |
| **E**, **I** | Extrude or inset the picked faces as one region (see below) |
| **Alt+A**, **Ctrl+I** | Select none, invert the selection, in the mode you are in. The object stays selected. Inverting nothing selects everything of that mode. Neither is an undo step |
| **Alt+click** | Selects a loop. In edge or vertex mode, the loop of edges through the edge nearest the pointer. In face mode, the band of faces that crosses the face edge nearest the pointer |
| **Ctrl+Alt+click** | Selects the ring of edges, or in face mode the band across the next edge round the face. **Shift** with either adds to the selection |
| **L**, **Ctrl+L** | Select everything joined to the element under the pointer, or to the selection. Parts that share a vertex count as joined |
| **]**, **[** | Grow or shrink the selection by one step. **Ctrl+Numpad +** and **Ctrl+Numpad -** do the same. Vertices step along edges. Edges and faces step to the ones that share a vertex |
| **C** | Circle select (see below) |
| **B** | Box select: drag one rectangle with the left button and everything of the mode wholly inside it is selected. **Shift** adds. The key is spent after one rectangle. **Esc** drops it |
| **O** | Proportional editing on or off (see below) |
| **P** | Separate the picked faces (see below) |
| **Alt+Z** | See-through (see below) |

The brackets come first for grow and shrink, because Ctrl with plus or minus zooms the page and a laptop has no numpad.

A loop goes straight on through a vertex with four edges and four quads around it. It stops at a corner where 3 or 5 or more edges meet, at the border of the mesh and at a triangle or a larger polygon. A ring crosses quads only. In keymap presets that orbit the view with Alt and the left button, Alt+click and Ctrl+Alt+click orbit instead, so loop and ring selection is not reachable by click there.

### Mesh tools menu

Right-click in the viewport, or click the **Mesh tools** button at the foot of the edit mode group.

| Row | What it does |
| --- | --- |
| **Bevel** (`Ctrl+B`) | See above |
| **Loop cut** (`Ctrl+R`) | See above |
| **Make face / edge** (`F`) | See above |
| **Fill** | Closes the selected loop, or all open boundaries when nothing is picked |
| **Grid fill** | Fills an even-sided boundary loop with a quad grid |
| **Bridge edge loops** | Joins two selected open loops with quads |
| **Subdivide** | Splits the selected edges and quads |
| **Symmetrize…** | Cuts along an axis plane and mirrors the kept side |
| **Select by…** | Opens one row per selection rule (see below) |

Each choice is one edit-log entry and one undo step. The pick is cleared afterwards, because the vertex numbers change.

**Select by…** lists the rules of the library in the order you would look for them:

- problems: non-manifold and open edges, flipped and empty faces, loose vertices, folded edges, bent and skewed quads
- direction: facing up, down, +X, -X, +Z, -Z, and edges along X, Y or Z
- shape: sharp edges and the boundary of the selection
- similar: by normal, area, sides, length, bend or valence
- loops and rings of the selected edges, linked, grow and shrink
- pattern: every 2nd, half at random, mirror across an axis

A row runs in the current vertex, edge or face mode and replaces the selection. Hold **Shift** to add to it. A row that does not fit the mode, or that starts from a selection you have not made, is dimmed, and its tooltip says why. The status line reports the result, for example "12 edges selected". The rules use the library tolerances (10 degrees for a direction, 30 degrees for a sharp edge). There is no panel yet that reopens the options of the last action. Selecting is not an edit, so it adds nothing to the undo history.

### Circle select, extrude, inset and proportional editing

- **Circle select (C).** A circle follows the pointer.
  - Drag with the left button to select what it passes over.
  - Drag with the middle button, or hold **Shift**, to deselect.
  - Turn the wheel to resize the circle (4 to 400 pixels, 25 to start, one step per 100 pixels of wheel travel).
  - Press **Esc** or right-click to stop. Switching to another window or tab stops it too.
  - Vertex mode takes the vertices inside the circle, edge mode the edges it touches, and face mode the faces it overlaps. Only what faces the camera is taken.
- **Extrude (E) and inset (I).** Each is held like a move. The faces follow the pointer while the key is down, and nothing is written yet.
  - For an extrude, the pointer sets the distance along the faces' average normal. Drag along the normal's line on screen, or drag up for outward when the normal points at you.
  - For an inset, the pointer sets the rim thickness, growing with its distance from where you pressed the key. An inset past what the faces hold is written at the largest thickness that works.
  - A click or **Enter** confirms one `extrude_face_region` or `inset_region` entry. One undo takes it back. **Esc** or a right click puts the faces back and writes nothing.
  - While the tool is held, the faces show the cap, the inner faces of an inset or the moved faces of an extrude. The new side faces appear when you confirm.
  - The pick must be whole faces (in vertex or edge mode, vertices that make up whole faces, and nothing else). Anything else shows a notice that says to press 3 and click the faces.
  - Faces that form a connected band whose normals cancel out, such as the ring of side faces of a cylinder, cannot extrude as one region and say so. Pick faces that face one way.
  - After the edit the pick is cleared.
- **Proportional editing (O).** The button at the foot of the edit mode group lights while it is on.
  - A move also takes the vertices around the picked ones along, by a curve that fades to nothing at a radius. A circle around the pick shows the radius.
  - Turn the wheel while you hold a move to widen or narrow it (a factor of 1.15 a notch, from 0.01 to 100 in the mesh's own units, 0.5 to start).
  - The button beside it opens a popover with the curve (smooth, round, root, sharp, linear or flat) and a size slider.
  - The move is written as one `translate` with a `falloff` of `{ radius, curve }`, the falloff a recipe or an agent writes. Undo, save and replay give the same hill.
  - A pick that is not whole faces is named by its vertices (`verts: { "vertices": [..] }`, up to 4096).
  - In a keymap preset where O frames the object, O is proportional editing inside edit mode and S still frames.

### See-through

**Alt+Z**, or the button in the rail's lower group (filled while on), turns see-through on or off. It works in the modeling views and follows the shading.

- In Solid it draws every surface at half strength. A click picks the nearest surface, and a click again on the same spot picks the next one behind it.
- Wireframe is always see-through.
- Material and Rendered show the surfaces as they will look. There the button looks unavailable and does nothing, and the setting comes back when you return to Solid.
- In edit mode, the surface of the object you edit is drawn faint and the far side of the cage is drawn as strongly as the near side. A click, the circle and a box reach the far side too. From the front, a box over a cube takes all 8 vertices instead of the 4 facing you.
- In face mode a click takes the face whose centre is nearest the pointer among those drawn under it.
- It is a view setting, kept while Studio is open. It changes nothing in the recipe and adds no undo step. `studio.setSeeThrough(true)` sets it from code.

### How edits are stored

A mesh is the edit log in the recipe (`type: "mesh"`, a `base` shape and `edits`). What you do is written there, so undo, redo, save and agents all see it.

- One drag is one entry. It is a `translate` of faces when what you moved is exactly some faces. Otherwise it is a `set_position` of the picked vertices.
- Moves are in the object's own space, so a turned or stretched object moves the way its mesh does.
- While you drag, the surface follows the pointer for a mesh that Studio can rewrite in place (no skin, shape keys or level-of-detail set). The edit is written when you let go.

The conversion keeps the object where it is, with its size, material, name, parent, children and animation. A box and a cylinder lose their small bevel on the way, so their edges turn sharp.

| Shape | Faces after conversion |
| --- | --- |
| Box | 6 (1,482 with the bevel) |
| Cylinder | 96 (672 with the bevel) |
| Plane | 64 |
| Circle | 37 |
| Sphere | 864 |
| Icosphere | 320 |
| Cone | 72 |
| Torus | 1,344 (the Add menu's torus, 56 by 24 segments). A torus in a recipe with no segments given has 48 by 48, 2,304 faces |

The conversion is one undo step that gives the shape back and leaves edit mode. Redo makes the mesh again. If another object uses the same geometry, entering edit mode gives this object a geometry of its own, so the other one keeps its shape.

### Limits

Studio says so on screen when you reach one.

- Text, a light, a group or an imported file has no mesh to edit. The message says what it is and what to do instead.
- A mesh holds at most 64 edits. And a move, a dissolve, a merge, an extrude or an inset needs one. At the limit Studio refuses it before it starts.
- A move of more than 19 vertices that are not whole faces cannot be written yet. Pick whole faces, or fewer vertices.
- A mesh with a modifier stack enters edit mode on its base cage, the mesh before the stack runs. Selection, moves, extrude, inset, dissolve, merge and the other cage edits append to the pre-modifier edit log while the stack updates live.
- A mesh of more than 8,000 cage triangles draws only the picked elements, with a notice.

### Separate, join, parent and face material

- **P** in edit mode opens a small menu at the middle of the viewport with **Selection**. The picked faces (in vertex or edge mode, the faces whose vertices are all picked) become a new object named `<name>-part`, with the same position, size, parent and material, so nothing moves. The object keeps its other faces and stays in edit mode. With nothing picked, or every face picked, it says what to do and changes nothing. It is one undo step.
- **Ctrl+J** (or **Edit > Join**) joins the selected objects into the one picked last. Each mesh is added to it where it stood in the scene, and the other objects go. Select two or more first (Shift or Ctrl with a click, or the Scene list). Shapes join as meshes. Objects with different materials or material slots combine into one slotted mesh that keeps each face's material (up to 16 slots). A joined object that has children, motion or a physics body is refused with the reason. It is one undo step.
- In edit mode, select faces and choose a material from **Face material** in the Material tab (or click a slot chip) to assign that material to the selected faces as one undo step.
- **Ctrl+P** (or **Edit > Parent**) makes every selected object a child of the last one picked. **Alt+P** (or **Edit > Clear parent**) moves selected children back to the scene root. Each is one undo step.
- Dragging a row onto another row in the Scene list sets its parent. Dragging it onto empty space clears its parent. Setting or clearing a parent through any of these, or the **Parent** dropdown, keeps each object where it already stands in world space.

The Add menu also adds categorized procedural generators (`Curve`, `Terrain`, `Tree`, `SDF`, `Floor Plan`, `Instances`, `Nature`, `FX & Cloud`, including `Grass field`, `Water surface`, `Cloud` and `Explosion`). Edit mode also offers interactive **Rotate** (`R`) and **Scale** (`S`) with `X`, `Y` and `Z` axis locks, individual extrude and inset, bevel profile, vertex and clamp options, Delete Faces and Loose, Merge by Distance and Flip Normals. The Modifiers tab also offers `boolean`, `shrinkwrap`, `multires`, `corrective_smooth`, `recalc_normals`, `normal_edit` and `data_transfer`.

## Sculpt

![Sculpt mode with the brush bar at the bottom of the viewport and the sculpt sections in the Object tab](/docs-media/studio-sculpt.webp)

Select an object and press **B**. **B** again or **Esc** leaves. Sculpt mode keeps one row at the bottom of the viewport, about 46 px tall (6 percent of a 768 px window). The model stays reachable under it. The row sits 12 px above the drawer tabs and never wraps.

The row holds:

- the brush button
- **Size**
- **Strength**
- **Falloff** (all 5 falloffs)
- the **Sym** mirror toggles X, Y and Z
- **Done**

When the window is too narrow for all of it, **Falloff** and **Sym** move to a **Brush** section of the panel and the row keeps the rest.

The brush button opens a picker in five groups: Form, Surface, Deform, Mask & Refine and Paint. Arrow keys, Home and End move through the brushes. Enter picks one. Esc closes the picker and puts focus back on the button.

Everything else sits in collapsible sections at the top of the Object tab:

| Section | Holds |
| --- | --- |
| **Topology** | Voxel size and remesh, multires level and apply, Dyntopo and its **Detail size**, Refine with its edge length and Collapse short edges |
| **Mask** | The mask tools |
| **Face sets** | The face set tools |
| **Stroke** | Radial symmetry, surface brush options, and the stroke options and presets |
| **Gesture** | Box, lasso and line region moves |
| **Assist** | Sculpt helpers |

A section you fold stays folded. Leaving Sculpt mode brings back the tab you were on. **Surface** is the brush group, and **Detail size** is the Dyntopo field, so no two controls share a name.

### Refine

In sculpt mode the **Refine** row of the Topology section makes the mesh finer where you point. Click, or drag along the model, and long edges under the brush circle split in two.

- **Edge length** is the size to aim for. **Collapse short edges** also merges edges much shorter than that.
- One click or one drag is one undo step. The recipe holds the same `detail` entries an agent writes (see the [sculpt guide](https://crucible.codepawl.com/sculpt.md)).
- Picking a brush turns the tool off.
- Mirror symmetry (X, Y, Z) applies and mirrors each spot. Radial symmetry does not apply, and the status line says so.
- With faces hidden (Hide Masked), Refine does nothing and asks you to show all faces first.
- A locked part is still refined by a person, since locks only stop the agent.
- Esc during a drag leaves Sculpt mode and drops the drag without writing an edit.

### Gesture

The **Gesture** section turns a drag into a region move. Drag a box, draw a lasso or draw a line, and let go. Every face under the shape is masked, unmasked or put in a face set in one step. Masked faces show darker on the model.

| Setting | Choices |
| --- | --- |
| **Gesture** | The shape: Off (keeps the brush), Box, Lasso, Line |
| **Action** | Mask, Clear mask, Face set |
| **Front faces only** | On by default. Skips faces that point away from the camera |

- **Box** takes the faces whose centre falls inside the rectangle.
- **Lasso** takes the faces inside the outline. The outline closes itself on release. It keeps at most 256 points and thins them on a long drag, so the whole shape stays.
- **Line** takes the faces on the left of the drag direction. A light accent tint (12%) inside the viewport shows which side that is.
- Every shape has a 2 px accent stroke over a dark under-stroke. So it reads on a light or a dark surface.
- A face counts by the middle of its corners as the camera sees them. A face behind another face is taken too when it is inside the shape, because hidden surfaces are not tested. Turn Front faces only on to leave out the far side of a closed shape.
- Esc during a drag drops it. A click, a box thinner than two pixels or a lasso with no area changes nothing.
- Mask adds to the mask the faces already have. Clear mask removes it from the faces under the shape. Face set uses the active face set number. Faces hidden with Hide Masked are skipped.
- Each of the three is one undo step and one `sculpt` edit with a face `select` rule. So the recipe, an agent and a reload show the same result.
- The edit lists the chosen face numbers, about 6 bytes a face (176 KB for 30,000 faces). The numbers mean the faces as they were when the gesture ran. A brush stroke stores a position and a radius. So it survives a change of topology earlier in the edit log. A gesture does not. Change earlier topology and the stored faces may point at other faces.
- There is no Hide or Show gesture. The viewport cannot hide faces without changing the real render path.

The darker faces are an editor-only picture drawn over the viewport from the stored mask. A face shows when all its corners are masked (front faces only, one flat tint with no lines between faces). It follows a gesture, a mask brush stroke, undo, redo and reload. A render or an export is the same with and without a mask. It hides while the camera moves and comes back about 0.12 s after it stops. Past 30,000 masked faces it shows the first 30,000, and the status line says so. Face sets are not coloured yet.

Measured on a 60,000 face sphere (120,000 triangles): picking the faces takes about 10 ms and the edit about 85 ms.

### Stroke options

The **Stroke** section's **Options** button opens a popover for how a brush stroke lays down its dabs.

| Option | What it does |
| --- | --- |
| **Spacing** | The distance between dabs as a percent of the brush radius (5 to 100, 18 by default) |
| **Stabilise** | The brush trails the pointer on a rope of up to three brush radii, so a shaky hand draws a smoother line. The brush stops short on release. Drag brushes such as Grab keep their own path, so Stabilise does not apply to them |
| **Stay on connected part** | Limits a stroke to the part under its first dab |
| **Stay in face set** | Limits a stroke to the face set under its first dab. It does nothing on a mesh with no face sets |
| **Presets** | Four built-in brushes and up to 24 of your own. **Edit** opens a menu to save the current brush (brush, size, strength, spacing, stabilise and the toggles) under a name of up to 32 characters, rename it or delete it |

Your presets stay in the browser, or in the session when the browser keeps nothing.

The stored `sculpt` edit is unchanged, and each stroke is still one undo step. Dabs fall at an even distance along the path, up to 24 per pointer event. A fast drag gets more dabs, and the strength does not depend on pointer speed. A drag longer than 32 dabs (the most one sculpt edit holds) is committed in segments and carries on at once. So undo steps back one segment at a time. The drag stops, with a message, only when the mesh holds its most edits.

## Add an object or a light

The add button on the rail and the one in the Scene head (or **Shift+A**) open the same menu. A Search row tops it, and typing anywhere in the menu searches every group. Mesh and Light open their list beside the row while the pointer rests on it. A click or the Right arrow opens it too, and Left or Esc goes back. Text is a group of one, so it is its own row. A menu that opens low on the screen grows upward.

| Group | Entries |
| --- | --- |
| Mesh | plane, box, circle, sphere, icosphere, cylinder, cone, torus |
| Text | 3D text |
| Light | point, spot and area |

Each shape is an ordinary recipe geometry, so an agent can keep editing it. A circle is a `circle` geometry, and the rest are `plane`, `box`, `sphere`, `icoSphere`, `cylinder`, `cone`, `torus` and `text`. A new shape is about a metre wide and rests on the ground. An agent can write any other geometry (`extrude`, `lathe`, `tube`, `terrain` and the rest) into the recipe. A scene that holds one opens, shows in the Scene list, selects and moves like any other object.

### Shape settings

Select a plane, box, circle, sphere, icosphere, cylinder, cone or torus, and the Object tab shows a Shape section with the fields of its geometry:

- segments, rings, bevel, bevel segments and subdivisions
- the radii of a cone
- the inner radius of a circle
- the tube radius and sides of a torus

A shape's size is its scale, which stays in the Transform rows. Type a number and press Enter. The shape is rebuilt as one undo step. A shape that another object uses is copied for the selected one. A number outside the range, or text that is not a number, is refused with a message that names the range, and the field goes back to the recipe.

An edit in edit mode turns the shape into a mesh, which has no such fields. The section says so, and undoing the edit brings the fields back. A geometry that is not one of these shapes (text, lathe, extrude, terrain and the rest) shows no Shape section.

## Find a part in the Assets tab

The Assets tab in the bottom drawer lists everything the scene can place: the shapes of the Add menu, the generators (curve, terrain, tree, grass, water and the rest) and the parts already in the open scene. Each row shows a name and plain tags.

- Type in the search box to narrow the list. Every word must match the name, a tag or the category. The best name matches come first. When nothing matches, the list says so.
- Click a row, or use the arrow keys (Up, Down, Home, End), then press Enter or the Add button. Down from the search box lands on the active row. Typing a letter while a row has focus goes to the search box.
- The item lands at the origin and becomes the selection. One undo removes it.
- Drag a row into the viewport. A dashed label follows the pointer on the surface under it, or on the ground when it points at empty space. Drop to place it there. Escape, or a drop outside the viewport, places nothing. A pointer aimed above the horizon has no ground to land on. So the label hides and a drop does nothing.
- A part of the scene is placed as a renamed copy with its children, through the same `insert-part` operator an agent uses. Shapes and generators use the same recipe forms as the Add menu.
- The list shows 100 rows and a button for the rest.

The catalog files an agent places by id are not listed yet, because Studio cannot ask the host app for the catalog's names. The starter base meshes are also left out, because the recipe has no form for them.

## The Edit menu and History

The **Edit** menu sits next to File. Its first rows are Undo, Redo, History and, further down, Settings, each with an icon. Undo and Redo show the keys of the active keymap and are dimmed while there is nothing to step to.

**History** is a card in the right column under Properties. **View > History** shows and hides it, and Studio keeps the choice. There is no close button. **Edit > History** shows it and puts the keyboard focus on the row of the edit the scene shows. A chevron in its header folds it to its title row, and Studio remembers that too.

- Properties has priority in the column. History takes at most a third of it and shows at most six rows, whole rows only. Properties keeps at least 240 px while History shows. At 1280 by 720 that is three rows.
- A body that scrolls (Scene, Properties, History) always shows a thin scrollbar and fades the edge that hides content.
- In a window under the compact width, the card starts closed, shows at most four rows and takes turns with Properties.

The rows are the edits in the order they were made, oldest at the top. **Start** is the first row: the scene as it was opened. It is left out once the oldest steps have fallen off the 32-step stack. Each row has an icon for the kind of edit, its name (Move, Rotate, Scale, Add box, Hide, Change material, Edit animation and so on) and, in muted text, the object it acted on, such as "Move Cube". A name too long for the panel ends in an ellipsis, and its full text is in the row's title. Every edit adds its row at once, and the newest row scrolls into view.

A filled mark and strong text sit on the edit the scene shows now. The rows after it, the edits that were undone and can still be redone, are dimmed and stay clickable. Click a row, or press Enter or Space on it, to go there. The scene steps through undo and redo until it matches that edit. Tab reaches the current row, Up and Down move between rows, and Home and End go to the first and last. An edit made while some rows are dimmed removes them.

In code, `controller.history` gives `{ labels, details, position, reachesStart }`: the names oldest first, what each acted on, how many edits are applied, and whether the list starts at the opened scene. `controller.goToHistoryPosition(position)` steps to a position from 0 to `labels.length`. The name of an edit comes from the operations it applied. So a handle, a field and an agent that make the same edit read the same.

## Lock a part against agent changes

Every row of the Scene list has a lock button next to the eye. It shows when the pointer is over the row or the row has focus, and it stays on while the part is locked. Press it, and no agent call can change the part or anything below it until a person unlocks it.

- The button is named "Lock <name> against agent changes" or "Unlock <name>" and reports its state with `aria-pressed`.
- A part under a locked part shows a dimmed lock that cannot be pressed. Its tooltip names the part that locks it.
- A lock is `properties.locked: true` on the node, so an agent can read it ([Lock parts](agent-scene.md#lock-parts)). Unlocking removes the key. Locking and unlocking are ordinary edits you can undo.
- Your own edits (gizmo, inspector, menus, undo and redo) work on a locked part as always.
- An agent's edit reaches Studio as a loaded scene file (`loadExternalTextFile` with `agent` set, or a reload of the watched file). Studio holds that load to the locks. If it would move, change or remove a locked part, change a locked axis, or drop a lock, nothing loads. The status line says which part is locked and that you can unlock it in the Scene list. The host gets the same message as a rejection.
- An agent's change to an unlocked part loads as before, and a locked part keeps exactly the bytes on screen.
- A host that loads an agent's recipe must use the watched-file load with `agent: true`. `studio.loadRecipe` and `studio.openRecipe` are person loads, and locks do not hold them.
- The chat card only shows what the host reports and writes nothing to the scene.

## Collections as a tree

The Collections panel under the Scene list shows the scene's collections with the parts in each. You see the grouping, fold it, hide a whole group and move parts between groups without typing. A collection row has a fold button, its name, how many parts it holds, an eye and a menu button. Parts in no collection sit under "No collection". A part that joins two collections shows under both, and selecting either row selects the same part.

- Fold or open a collection with its arrow button, or Left and Right on the row. Folds last for the session and are never written into the scene.
- The eye hides or shows every part of the collection through the collection's own `visible` flag. It is one undo step named "Hide collection Props".
- **New collection** adds "Collection" (then "Collection 2" and so on) and opens its name for typing. Double click a name, or press F2 on the row, to rename it in place. Enter commits and Escape cancels. A name another collection uses is refused.
- Drag a part onto a collection to move it there. Hold Alt to add it and keep its other collections. Drop it on "No collection" to release it.
- From the keyboard, press M (or the menu key) on a part row, or press its menu button, and pick Move to, Also add to or Remove from.
- The menu of a collection renames it or deletes it. An empty collection goes at once. One with parts is deleted with its parts released. Each is one undo step named after what it did.
- A part joins at most four collections, and a scene holds at most 32. A refused edit shows its message where Studio shows other edit errors.

The recipe's collections are flat (`{ id, label?, visible? }`), so collections do not nest and do not carry a lock. Part rows keep the eye and the lock of the Scene list. Every edit is an ordinary scene operation with no agent actor, so a part locked against agents still moves.

## Camera and lights in the Scene list

The scene camera, the sun and every point, spot and area light are listed above the nodes in the Scene list, each with its own icon. A mark for each light and the sun is drawn in the viewport. Click a row or a mark to select it. The camera opens the Camera tab, and the sun and the lights open the World tab.

- With the Move tool a light drags in the plane through it that faces the view, as one undo step.
- Delete removes a selected light. After an object is deleted nothing is selected, so a second Delete removes nothing. Undo and redo bring back the selection of the step they restore.
- A light added from the Add menu is selected, and its panel opens.
- The camera is drawn only while the viewport looks away from it, after you orbit a scene whose camera a track moves.
- These are not recipe nodes. They edit `camera` and `environment`. A light a motion track moves cannot be dragged, and the camera and the sun cannot be deleted.
- In code, `listSceneObjects()`, `selectSceneObject(key)`, `moveSceneObject(key, position)` and `deleteSceneObject(key)` on the controller do the same. The keys are `camera`, `sun`, `point:0`, `spot:0` and `area:0`.
- The marks and the direction line of a light sit over the viewport, which is dark in both themes, so they use the trace colours.

### The sun

The sun has no place of its own. Its mark stands at a fixed world point: from the middle of the whole scene, out toward the sun by 1.3 times the scene's radius (a set distance for an empty scene). A short ray points back at the scene. When selected, the sun draws a ring around the scene on the ground and a single direction arrow from its mark toward the scene.

- Drag the mark (with the Move tool) or the direction arrow to turn the sun. The mark slides over a sphere around the scene. The pointer's point on that sphere sets the sun's azimuth and elevation (kept between 4 and 88 degrees like the sun pad). The whole drag is one undo step.
- A sun that a motion track or driver turns refuses the drag and says why.
- Orbiting, panning and zooming leave the sun where it is, so it can sit out of view.
- While it is out of view, a small copy of the mark with a chevron on its rim stands on the viewport's edge and points toward it, also when the sun is behind the camera. It slides along the edge to keep clear of the axis widget, the readout and the panels. Its tooltip is "Sun (out of view)". A click on it selects the sun and slides the view over to look at its mark, keeping the angle and distance.

### Light footprints

A selected point, spot or area light draws a filled ground footprint of how far and how wide it reaches. A line links it to the ground, and an area light also shows its rectangle and facing arrow. Unselected lights keep a faint outline on the ground.

Drag a handle on the footprint (or on an area light's sides) to aim, change range, widen or narrow a spot cone, or resize an area light. You do not need the Move tool. The whole drag is one undo step. An animated property refuses the drag and says why.

## Material tab

The Material tab starts with one row of colour swatches that scrolls sideways, with the add button fixed beside it.

- A swatch shows the colour of one material and edits it. A click opens a colour picker (a saturation and brightness area, a hue strip, a hex field and quick picks). Every change shows live and the whole edit is one undo step. Escape puts the colour back.
- The add button opens the same picker and creates a material only when you confirm.
- A swatch does not assign. Assign a material through the Material dropdown, the Face material select or a slot chip.
- A scene with no materials shows "No materials yet" with a **New material** button where the dropdown would be. The Face material box says the same.

The controls open with a small picture of the selected material on a sphere. So you see what an edit does without finding the part in the viewport.

- The picture is 96 px square and loads with the first selected material.
- It uses the scene's own environment and effects, and follows every change in one redraw per burst of edits.
- It is made only while the Material tab is open and the page is visible. With no material selected there is no picture.

The tab holds colour, roughness, metallic, clearcoat, clearcoat roughness, opacity, emission, glow colour and a Double sided switch. It also has collapsible sections for:

- procedural presets
- physical PBR lobes: transmission, IOR, thickness, dispersion, subsurface, sheen, anisotropy, specular, iridescence, alpha mode and normal scale
- `Stylized & water`: `toon`, `toonEdge`, `toonRim`, `toonBase`, `retro`, `surfaceCover`, `water` presets, `turbidity`, `caustics` and `waterGlint`
- 8 texture map slots with UV transform, procedural patterns, wear, and 1 to 4 height-blended layers

### Add a texture set

**Add texture set** ends the Texture maps list. Pick the image files of a downloaded texture set, or drop them on that row. Each file lands on its map slot of the selected object's material by file name, in any case and with `_`, `-`, `.`, space or camelCase between the words.

| Map | Words in the file name |
| --- | --- |
| Base colour | `basecolor`, `albedo`, `diffuse`, `diff`, `col`, `color` |
| Normal | `normal`, `nor`, `nrm`, `norm` |
| Roughness | `roughness`, `rough`, `rgh` |
| Metallic | `metallic`, `metalness`, `metal`, `mtl` |
| Occlusion | `ao`, `ambientocclusion`, `occlusion` |
| Height | `height`, `displacement`, `disp` |

- It takes the same path as Import. The factors a single map resets (colour to white, roughness and metallic to 1) and a DirectX normal map's convention are the same.
- The whole set is one undo step named Add texture set.
- When a set holds both an OpenGL and a DirectX normal map, the OpenGL one is used. A second file for one map keeps the first in sorted order.
- The status line says which maps were set and lists every skipped file with why: a name with no map word, an emission, opacity or packed occlusion-roughness-metallic image (a material has no slot for those yet), an extra file for a map already filled, or a file that is not a PNG, JPEG or WebP image. Nothing is guessed into a slot.
- The row needs a host that keeps imported files (the same as Import) and a selected object whose material takes images.

## World, fog, film, effects and shadows

![The Looks tab: a gallery of the scene under ACES, AgX, Neutral, Standard, Filmic, Warm, Cool, Contrast and Faded](/docs-media/studio-look.webp)

The Look workspace opens on the **Looks** tab, a gallery of small pictures of the open scene under each look. The built-in looks are ACES, AgX, Neutral and Standard, then Filmic, Warm, Cool, Contrast and Faded on the ACES transform.

- Click a picture to apply that look as one undo step. It is the same change as the Color look select plus the built-in look. The picture of the look in use has a ring.
- A second small renderer draws the pictures one at a time a moment after the scene settles. They are kept until the scene changes and wait until the tab is in view. A scene that renderer cannot draw leaves the slots empty, and the controls below still work.
- A **Cube LUT** select loads a `.cube` look.

The World, Effects and Render tabs list every scene-level look setting an agent can write, in groups with a title row you click to fold:

| Tab | Groups |
| --- | --- |
| **World** | World, Fog, plus `Skybox` (6 catalog image faces) and `Local volumes` drawers |
| **Effects** | Film, Effects |
| **Render** | Output, Quality, Shadows |

| Group | Holds |
| --- | --- |
| **World** | The HDRI choice (None, `sky-clouds`, `studio-softbox`, or a catalog file the scene names), Show sky, Ground, HDRI strength and rotation, the sky top and bottom colors, Daylight, Fill and Ambient strength |
| **Fog** | Fog density and color, and the main volume fog fields: density (0 is off), color, anisotropy, steps, noise amount and scale, and distance. The panel exposes 26 volume fog parameters in all |
| **Film** | Exposure, Contrast, Saturation, Temperature, Vignette and Grain, with the **Color look** select as its first row |
| **Effects** | Ambient occlusion and its radius, bloom strength, threshold and radius, depth of field blur and focus, motion blur shutter and object blur |
| **Output** | A **Size** choice (1080p, 4K, 720p, and 9:16, 1:1 and 4:5 at 1080 wide, or Custom), then Width and Height in pixels and Frame rate in frames per second. It is kept in the recipe as `output`. Export image saves at it and a render job starts from it |
| **Shadows** | The shadow box: target, extent, distance, clip start and end |
| **Quality** | The render switches: object reflections, floor sky trace, resolve coplanar, shadow cascades, sun bounce, specular AA |

The Look panels also expose Physical Sky, Sky Clouds, Wetness, IES profiles, light linking, `.cube` LUTs, Line Art, `dither` and all 11 post-processing stages.

- Only the first group of a tab starts open. Studio keeps which groups you open or fold in the browser with the other Settings, not in the recipe.
- A group's title row stays at the top of the panel while its rows scroll under it and fade out below the title. The same fade closes the bottom edge while more of the panel lies below.
- Numbers end at one edge with or without a unit, and the unit sits in a slot after them. A label always gets its full name with a gap before its control.
- Choices read as names (ACES, AgX, Neutral, Standard) while the recipe keeps its own values.
- A catalog HDRI shows its name, or Custom and the first eight characters of its ID.
- World, Fog, Quality and Shadows describe the whole scene, so they leave the tab while a light is selected and return with the sun.
- Each edit is one undo step. A field a motion track animates (sky, fog, volume density, exposure, focus distance) is dimmed, locked and marked. A change an agent makes shows in the controls.
- A shadow box the renderer cannot use (near past far) is refused, and the controls return to the recipe.
- In code, `controller.updateSceneShadow(patch)` joins `updateLook`, and `describeSceneObject('world' | 'quality' | 'effects' | 'shadow')` gives the record a panel reads.

Not shown yet: `volumeFog` bounds, ambient, drift, height falloff, shadow ambient, profile, detail and flow fields, `localVolumes` values, `liquid`, `wind`, `sky` (the physical sky), `lines`, `keyAffects` and the `look` cube file.

### Post passes

The viewport draws a recipe's `postPasses` and `postPassesAntialias` as the MCP preview does, and stills taken from it include them. A scene with passes gets a renderer with a depth target, since passes may read `sceneDepth`. Render-only steps such as path tracing are not drawn in the viewport. They show in renders.

A pass the viewport cannot run is named in a notice at the bottom of the viewport, one line per pass (`Post pass "foam" is not drawn here: <reason>`). The reason is a compile failure (the first line of the compiler message), a renderer that cannot take passes, or a supplied renderer without depth when a pass reads it. The picture keeps drawing without that pass. The notice goes when the pass draws or leaves the recipe. A refused pass is tried again only when its fragment text changes. The recipe is never touched.

## Light, sun and camera properties

Select a light in the Scene list, and the World tab lists what the agent can set on it, in four groups:

| Group | Holds |
| --- | --- |
| **Light** | Color, intensity, and for point and spot lights radius and range |
| **Shape** | Width and height of an area light, angle and penumbra of a spot light |
| **Shadows** | Shadow, soft falloff, portal |
| **Transform** | Position, and direction for spot and area lights |

With no light selected, the tab shows the sun: its direction pad with the azimuth and elevation in degrees beside it, strength, color and size.

The Camera tab has the view buttons on one row (Front, Right, Top, Iso and the projection switch). Under them a **Lens** group opens with the lens chips (24, 35, 50 and 85 mm). A chip lights when the focal length is within half a millimetre of it. The group also holds:

- focal length in millimetres and sensor width
- field of view
- orthographic size and an Ortho switch
- clip start and end
- shift
- depth of field (f-stop and focus distance). An empty f-stop (the field shows "Off") turns depth of field off.
- the eye and target as numbers

Each edit is one undo step, a slider, colour or scrub drag included.

A field that a motion track or driver animates is locked, shown in the muted color and marked with a keyframe diamond named "Animated by a track". Edit its keyframes instead. The Position, Rotation and Scale headings each have a key diamond, filled when the object has a key on that property at the playhead. A click puts one there from the pose shown, or removes it. A keyed object's Position, Rotation and Scale are editable with Auto-key on, where an edit writes the key at the playhead, and locked with it off.

When an agent changes the scene file, Studio reloads it and the controls show the new values. Not shown yet: a light's `ies` profile, `affects` links and `lines`. In code, `controller.updateSceneLight(key, patch, { recordUndo })`, `controller.updateSceneCamera(patch)` and `controller.describeSceneObject(key)` do the same. The rows come from the table in `src/studio-properties.js`, so a later area adds rows and no panel code.

## Clip region

**Clip region** (`Alt+B`, View menu) shows only what lies inside a box you drag. Turn it on, then drag a rectangle in the viewport. The view keeps what is inside it, through the whole depth of the scene along the way you looked, and cuts the rest away. The bar at the top says "Clip region on" with a **Clear clip region** button. `Alt+B`, or `Esc` while waiting for the drag, clears it too.

- It is view state only. The scene, the history, saved files, renders and exports keep every part.
- It works with Local view, survives selection changes, undo and a switch of workspace, and ends when another scene loads.
- A part cut away entirely shows no selection outline or gizmo. Clicks, snapping, box select and Select all skip what the region hides. The Scene list can still select it.
- A part partly inside keeps its whole outline.

## Local view

Work inside a crowded scene by looking at only what you picked. **Local view** (`/`, in the View menu) shows the selected parts and everything under them, frames them and puts a bar at the top of the viewport: "Local view: 2 parts" with an **Exit local view** button. Press `/` again, or the button, to leave. Every part is shown as before, and the camera is back where it was.

- Clicks, box select and Select all only reach the parts in the view.
- A part you add while it is on joins it. A part you had hidden stays hidden afterwards.
- A part hidden by the view draws nothing in any shading mode (Wireframe edges included) and is skipped by snapping.
- Select a hidden part in the Scene list, and it joins the view.
- Loading another scene leaves local view.
- It is not in the scene. It adds no history step and does not mark the scene as changed. Save and Export write the whole scene. It resets when you reload the page.

## Selecting several objects

Click an object to select it. Shift+click (or Ctrl or Command+click) adds an object to the selection, or takes it out if it is already in. The one you added last is the **active** object. A click on empty space clears the selection, and Shift+click on empty space leaves it alone. **A** selects every visible object, **Alt+A** clears the selection and **Ctrl+I** inverts it.

- The active object has a 2 px outline in the accent colour. The others have a 1 px outline in a deeper shade (`--studio-selection-others`).
- Hovering over an unselected object in Object mode draws a lighter 1 px silhouette around it until the pointer leaves or presses down.
- In the Scene list every selected row is tinted, and the active one more strongly (it also carries `aria-current`). A click on a row selects only that node. Shift or Ctrl or Command+click adds it or takes it out.
- Where the shape outline cannot draw (no WebGL2, or part of the selection is behind the camera), Studio outlines the active node and at most 11 of the others by their convex hull.
- A selection too dense for the shape outline (past 8,000 triangles) is drawn by the mask at 1 px. The active object is drawn over it at 2 px, from its own shape when it alone fits the 8,000 triangles, else from a second mask of its own. Only when that second mask cannot draw (no WebGL2) is the active object marked by its hull. One dense object selected alone is the mask at 2 px.
- Delete removes every selected object (with what hangs below it). Duplicate, Copy and Paste copy every selected object. Each is one undo step. The copies are selected, and the copy of the active object is active. The copy of an object whose parent is copied too hangs from the parent's copy in the same place.
- Move, rotate, scale, hide, reset transforms, shape settings (when every selected object shares the same basic shape type), material assignment and the Object and Material panels act on all selected objects as one undo step. Differing values show as **Mixed**, and shared values show directly. Editing a field writes it across the selection and keeps untouched axes on each object intact.
- The Properties head says how many are selected. The readout and keyframes follow the active object, and Tab edits the mesh of the active object.

## Rename in place

A name you own is renamed where it is shown. The field replaces the name. Enter keeps the new one and Esc cancels. Clicking or tabbing away keeps a valid name and drops an invalid one. While the field is open no Studio key acts, so G, R, S, Delete and Ctrl+A type or edit text.

| Name | How | What changes |
| --- | --- | --- |
| The scene file, in the top bar | One click on the name | Only the name part is the field. The type stays beside it as plain text and is kept on save: `.cru` (the default), `.scene.json`, `.json` or `.glb`, or the extension of the open file. Any other dot belongs to the name ("Scene 1.5" stays "Scene 1.5"). A type typed at the end is dropped. A long name ends in an ellipsis and its type stays visible |
| An object, in the Scene list | Double click, or F2 on the active object (also **Edit > Rename** and the right click menu) | The label changes, the id stays, so two objects may share a label. One undo step. With several selected, F2 renames the active one |
| A shot, in the Camera tab | Double click | The shot keeps its place and camera. A name another shot has is refused. One undo step |

The camera, the sun, the lights, the materials (shown by id) and the names Studio gives (tools, sections, templates) are not renamed.

A bad name stays in the field with a mark and a reason under it:

- Any name: empty or only spaces, or text that cannot be seen or flips the reading order (zero width characters and bidirectional controls).
- A file name: any of `\ / : * ? " < > |` or a control character, a trailing dot, a Windows device name (CON, PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9, with or without an extension), and more than 120 characters.
- A shot: more than 24 characters, or anything but letters, digits, - and _.
- An object: more than 256 characters.

Leading and trailing spaces are trimmed, and a new line becomes a space. The reason sits beside the name when the gap between the workspace tabs and the name holds it, and under the name otherwise.

The scene name is not part of the recipe, so a rename does not mark the scene as changed. The next save, the document title and the draft use the new name. A web page cannot rename a file on disk. There Studio says once that the new name applies from the next save, and the old file stays as it is. The web page says "Renamed. Saved under this name next time."

A host that passes `desktop.renameScene({ filePath, fileName })` is asked to rename the open file instead. It must not overwrite. It answers `{ filePath, fileName }` on success, or `{ exists: true }` when the name is taken, and Studio then shows "A file with this name already exists" in the field. A rejection that is not an error object counts as a failure too. While the host works, the field is read-only with a neutral ring, dimmed text and a turning mark (no turning with reduced motion). Esc and clicking away leave it open, and no second rename starts. A host that renamed the real file says only "Renamed". A host without that method sends the next Save through Save as with the new name suggested.

While an input method composes text (Japanese, Chinese, Korean), Enter picks the candidate and does not keep the name, and clicking away does not commit.

## Movable bars

The shading switcher, the tool strip and the transform bar can be moved. Each has a grip of three dots at its edge. Drag it to put the bar anywhere inside the viewport. Press the arrow keys on it to nudge it (8 px, 32 px with Shift). Double-click it to put the bar back. A bar stays inside the viewport when the window changes size. Studio keeps its place in the browser (`crucible.studio.bar.<name>` in local storage).

- **Tool strip.** The left rail is a floating panel in every layout. And nothing is reserved for it at the window edge. Its **Customize tools** button (at the foot) lists every tool, each row with the tool's icon and a dot at its end while it is shown. A click on a row shows or hides the tool. **Show all** brings them back. **Alt+T** shows or hides the whole strip. Studio keeps the choice (`crucible.studio.bar-items.tools`). Reordering is not offered yet.
- **Transform bar.** It sits at the top left of the viewport. It starts with the **Orientation** button. The magnet turns snapping on (filled icon), and the figure beside it is the move step in the scene's unit. Its chevron opens a panel under the bar, with **Snap to** (Increment, Vertex, Face) and **Steps**: a **Move step** and a **Rotate step** field.
  - Each is the same field as every other number field. Type a value (the move step also takes a unit such as `2 cm`, and any step from 0.0001 m and from 0.1 degrees is kept), drag sideways, or click the arrow at either end.
  - **Settings > Editing** shows the same two fields, so a change in one shows in the other at once.
  - Scale snapping has a fixed step of 0.1 and no setting.
  - The proportional toggle and its falloff and size button work in edit mode, where **O** also toggles it. They are dimmed outside it.
  - The panel opens below the bar, or above it when the bar is in the lower half, and ends at the chevron near the right edge.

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

**F** keeps the direction you look from and stands back just far enough for the object to fill the view. The camera flies there in a third of a second, so you can follow where the view went. Any other camera input takes over at once. With reduced motion the view jumps. Like an orbit, it is not an undo step.

The view keys, the view chips, the View menu and the ends of the view widget turn the camera the same way in a fifth of a second, swinging round the point it looks at. The view they land on is one undo step. Top and bottom look straight down and up with the floor square to the screen, as front and right show their planes.

When a motion track moves the camera, the track decides what the scene camera sees. So the first orbit, zoom, pan, **F** or view preset there starts a free view. The viewport looks around on its own, and the recipe, the animated camera and a still stay as they were. **View > Animated camera** takes you back to the animated camera. A saved view keeps what the viewport shows.

### Hold an object with G, R and S

With an object selected and the pointer over the viewport, **G**, **R** or **S** picks the object up. It follows the pointer with no handle to aim at. A pill at the bottom of the viewport shows how far it has gone and the keys that act on it. With nothing selected, or the pointer over a panel, the key only switches the tool, and the handles work as before.

- **X**, **Y**, **Z** keeps the move to that axis of the object.
- **Shift+X**, **Shift+Y**, **Shift+Z** keeps a move or a scale on the plane across that axis. Shift+Y is the ground, Shift+X the Y and Z plane and Shift+Z the X and Y plane. A turn goes around one axis, so there Shift+Y turns about Y.
- Click or **Enter** places it. A placed move is one undo step.
- **Esc** or a right click puts it back as if nothing happened.
- Digits, a point and a minus sign type the amount exactly. **Backspace** takes the last one back, and the pointer stops steering until it is cleared.

Examples: **G**, **X**, **2**, **Enter** moves 2 m along X. **R**, **Y**, **9**, **0** turns 90 degrees about Y. **S**, **2** doubles the size. The number shows in the pill. On a plane the number applies to both of its axes. With no axis a move goes to the right of the view. The same drag carries a handle drag and a drag in edit mode, so one typed amount path serves all of them. A typed amount is exact. Snapping never rounds it.

### The object menu

A right click on an object, in the viewport or in the Scene list, selects it and opens its menu at the pointer. Over an object outside the selection it selects that object first. Over empty space with nothing selected it opens the scene menu (Add object…, Paste, Show all).

- The rows are Frame, Rename, Duplicate, **Add Modifier…**, Hide, Parent, the three resets, **Apply…**, **Set origin…** and Delete, each with its key. They are the same rows as in **Edit**.
- A row whose opposite fits the selection better is swapped for it. A hidden object offers **Show** where **Hide** was. One object with a parent offers **Clear parent** where **Parent** was.
- **Add Modifier…** lists the same modifiers as the Modifiers tab, one submenu per group, and adds one as one undo step.
- When the desktop app's agent is there, one **Agent** row comes first. Resting the pointer on it (or a click, or the Right arrow) opens **Ask…** and **Add to chat**.
- A row starts with its icon when one fits, and with an empty square when none does, so the labels line up.
- Arrow keys, Home and End move between rows. Enter runs one. Esc closes the menu. The Menu key or **Shift+F10** opens it at the pointer, which also works when the right button is set to select.
- Dragging with the right button still pans.
- **Alt** takes back what the plain key does. G, R and S change a transform, and Alt+G, Alt+R and Alt+S reset it. H hides the selection, and Alt+H shows everything again. Each is one undo step.

## Help

The last menu of the top bar, **Help**, has four rows, each with an icon.

- **Keyboard shortcuts** (or **?**) opens a sheet in the middle of the window.
  - It lists every action that has a key in the keymap you chose, in groups by what you are doing: File, History, Selection, Clipboard and objects, Transform and tools, View, Animation, Mesh editing, Holding an object, Mouse, and Help and settings.
  - Each row has its key on the right, drawn as a key cap. A keymap preset or a rebound key shows its new label the next time the sheet is filled.
  - The groups sit in one list that scrolls inside the sheet. The sections on the left (Basics, Mouse, Objects, Transform, View, Mesh, Animation) jump to their groups and mark the one you are reading.
  - The search field at the top (or **/** and **Ctrl+F** inside the sheet) keeps only the rows whose name or key holds what you type.
  - **Esc** or the close button closes it. The focus goes back to the **Help** button when it was opened from there.
- **Documentation** opens this guide on GitHub in a new tab that cannot reach back into Studio. A host page that passes `openExternal(url)` to `createStudio` gets the address instead and opens it its own way.
- **Set up Studio** reopens the setup.
- **Save diagnostics report** downloads the report described under [Diagnostics](#diagnostics).

## Keymaps

**Settings > Keyboard** (or the **Keys** step of the setup) switches the keys to another keymap preset: the Blender preset (the table above, the default), the Maya preset or the Cinema 4D preset. The change is live. Key presses, the keys beside menu rows, tooltips, the pill at the bottom of the viewport and the shortcuts dialog all follow it at once, with no reload. Only the keys the vendors list are set. Every other action keeps its key from the Blender preset. The sources are the lists of default keys of Autodesk, [the Maya keys](https://help.autodesk.com/cloudhelp/2025/ENU/Maya-KeyboardShortcuts/files/GUID-30CACC9D-8FBE-4B85-8A8F-C5ADF32DDD4E.htm), and Maxon, [Keyboard Shortcuts](https://help.maxon.net/c4d/en-us/Content/html/Shortcuts.html).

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

In Maya and Cinema 4D a tool key only selects the tool and its handles appear. It does not pick the object up under the pointer the way G, R and S do in Blender, so the shortcuts dialog has no "while holding" rows there. Studio's **Show all** shows everything that is hidden. Maya's own Ctrl+Shift+H is "Show Last Hidden", the nearest key it lists. The keys of the Holding-an-object context (X, Y and Z for an axis, Enter, Esc) do not change. The keys that switch between Move, Rotate and Scale while holding follow the preset.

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

Studio leaves out these Blender keymap bindings because it has no matching action:

- Shift + Ctrl + middle drag (Dolly View, since Studio's zoom already moves the eye)
- Alt + middle drag toward a direction (snap to an axis view, which the view menu does)
- Shift + right click (3D cursor)
- Ctrl + Alt + wheel (orbit in steps)

The Back and Forward buttons (undo and redo) are Studio's own in every preset.

Maya and Cinema 4D also take **Alt** with a mouse button on the viewport. Alt and the left button orbit, Alt and the middle button pan, and Alt and the right button zoom (drag right or up to come closer). It works over the objects and the handles, and it never selects or drags a handle. Plain left drag orbits, and Shift, middle or right drag pan. The wheel keeps working in every preset.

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

**Settings > Keyboard** lists every shortcut of the chosen preset in the same groups as the Help sheet, one row per action with its key as a button.

1. Click the key (or press Enter on it). The button reads **Press keys** with a dot, and an **Esc** key cap with "cancels" sits beside it.
2. Press the new combination. A modifier alone waits for the key that goes with it.
3. **Esc** cancels. **Backspace** or **Delete** clears the binding and leaves the action without a key until you set one.

An action with several keys (Delete has X, Delete and Backspace) takes the new key in place of all of them. Reset it to get them back.

The mouse rows sit beside them, under **Mouse view** and **Mouse buttons**. Click the press, then press the mouse button you want, with Shift, Alt, Ctrl or Space held if you like. Its gesture (click or drag) stays. **Esc** cancels. A plain left click (it selects) and a plain right click (it opens the object menu) cannot be given to a click row. The Back and Forward buttons only click. The reset beside a changed row and **Reset shortcuts** cover the mouse rows too. The Help sheet and the viewport follow a change at once.

- **A clash.** If another action of the same context already has the combination, the row shows a warning, "Used by <action>", with **Swap** and **Cancel**. Nothing is saved until you choose. Swap gives the other action the key this one had, and keeps the other keys that action had.
- **Keys the browser keeps.** Combinations a page never receives (Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+Tab, Ctrl+1 to 9, Ctrl+Shift+Q, F11, Alt+F4) are refused with a note on the row. Recording goes on so you can press another.
- **Reset.** A row that differs from its preset has a dot before its name and a reset button that returns just that action. **Reset shortcuts** returns every key of the preset after a confirm. **Keep** has the focus and Esc picks it, and **Reset 3 shortcuts** is the warning button. The **Reset settings** button in the footer returns every setting, key changes of all presets included.
- **Find a shortcut.** The field above the list keeps the actions whose name contains what you type.

Studio keeps the changes in the browser with the other Settings as `keyOverrides`, per preset: `{ "crucible": { "tool.select": { "key": "v", "shift": false }, "tool.rotate": null } }`. A value is a binding, a list of bindings, or `null` for no key. When the settings load, Studio drops an unknown preset or action, a malformed or browser-reserved binding, and a set that gives one key to two actions. The preset's own keys stay. Key presses, menu labels, tooltips, the pill at the bottom of the viewport and the Help sheet all read the one keymap, so they follow a change at once.

## Settings

**Edit > Settings** (Ctrl+,) opens Settings. A short list of sections stands on the left, each with an icon, and the rows of the chosen section are beside it. The dialog keeps the height of the tallest section, so it does not jump when you switch. On a narrow window the list shows only the icons.

| Section | Rows |
| --- | --- |
| Interface | Theme (System, Light or Dark), Interface size (80, 90, 100, 110 or 125%, in the desktop app), Open in (the workspace Studio opens in), Floating panels, Motion, Chat text (Small, Medium, Large or Larger) |
| Viewport | Performance tier, Grid, Camera and size readout, Axis widget, Agent cursor, Handle size, Zoom direction |
| Editing | Move snap step, Rotate snap angle and Units (metres, centimetres, millimetres, feet or inches) |
| Keyboard | The key preset, Number pad switch, a field to find an action, and every shortcut of the preset as a button that records a new key ([Change a shortcut](#change-a-shortcut)) |
| Account | Only when the host page offers an account, see below |

Studio keeps the settings in the browser (`localStorage`, key `crucible-studio-preferences`), not in the scene recipe. A scene looks the same for everyone, and each person keeps their own setup. **Reset** brings back the defaults of every row. **Run setup again** opens the first-run setup. An app can pass `preferences` to `createStudio` to start from other values, and `preferenceStorage: null` to keep nothing. It can also call `studio.setPreference(name, value)`.

| Setting | Key | Values and effect |
| --- | --- | --- |
| **Interface size** | `interfaceScale` | The size of the whole interface in percent (80, 90, 100, 110 or 125). The desktop app zooms its page by 0.9 times that share, so 100% (the default) draws Studio a little smaller than the page at its own size. A host offers it with `crucibleShell.setInterfaceZoom(factor)`. A page without that function shows no row |
| **Chat text** | `chatTextSize` | The size of the Agent chat text: 12, 13.5 (the default), 15 or 17 pixels. Studio sets it as `--studio-chat-font-size` on its root, and the host that draws the chat reads it. The chips and notes of the chat scale with it |
| **Motion** | `motion` | `'system'` (the default) follows the system's reduced-motion setting. `'reduced'` turns off Studio's own motion whatever the system says: menus, hover fades and the agent pointer's glide take no time, the bake pulse stops, and F frames the selection with a jump. Showing full motion over a system that asks for less is not offered, because the motion rules are `prefers-reduced-motion` media queries |
| **Zoom direction** | `zoomDirection` | `'normal'` (the default) moves the camera away when the wheel scrolls down. `'inverted'` brings it closer. A trackpad pinch arrives as a wheel with Ctrl held and follows the same choice |
| **Units** | `lengthUnit` | `'m'` (the default), `'cm'`, `'mm'`, `'ft'` or `'in'`. The size readout, move drag labels, Position fields and metre-based property fields show and accept the chosen unit. The recipe stays in metres. Any length field also accepts a number with a suffix such as `150 cm`, `50 mm`, `2 ft`, `12 in` or `1.5 m` |
| **Number pad** | `numberPad` | `false` by default, because a browser cannot tell whether a keyboard has a number pad until one of its keys is pressed. While off, the view keys sit on the number row (`1` Front, `3` Right, `7` Top, `5` Perspective or orthographic). Turning it on (in Setup or in **Settings > Keyboard**) moves them to `Numpad 1`, `Numpad 3`, `Numpad 7` and `Numpad 5`, and adds `Numpad .` as a second key for Frame in the Blender preset. Menus, tooltips and the Help sheet update at once. The first time a number pad key is pressed while the setting is off, one notice offers to switch (once per browser, `numberPadNoticeShown`) |
| **Theme** | | Forces the Studio light or dark whatever the system says. System follows the system. Dialogs and menus follow it too. An app that wants to theme its own frame passes `onThemeChange(theme)` to `createStudio`. It is called with `'light'` or `'dark'` at the start and on each change |
| **Performance** | | The tier sets what the viewport draws with (see below) |

**Performance** tiers:

| Tier | Pixel ratio | Anti-aliasing |
| --- | --- | --- |
| Light | 0.75 of the screen's ratio, never above 1 | 2x |
| Balanced | The screen's ratio, up to 1.5 | 2x |
| Sharp | The screen's ratio, up to 2 (what Studio always drew) | 4x |
| Automatic | Picks a tier from the graphics card the browser reports and the cores | |

Automatic sends software renderers and small integrated chips to Light, other integrated chips to Balanced, and dedicated cards and Apple M-series to Sharp. A card the browser hides gets Balanced. A new pixel ratio is set on the live renderer. A new anti-aliasing count makes Studio build a new renderer. The tier changes only the viewport. It is never written into the scene recipe, so renders and exports look the same on every machine. A `pixelRatio` or `samples` passed in `rendererOptions` stays as given.

### Account

When the host page provides `globalThis.crucibleShell.account`, Settings gets an **Account** section. Studio holds no token and makes no network call. It shows what the object reports and calls the functions it offers.

```js
globalThis.crucibleShell = {
  account: {
    // Who is signed in. A promise of a boolean, or a plain boolean from an older host. A rejection counts as signed out.
    async isSignedIn() { return true; },
    // Optional. The person and the credit, read only while isSignedIn() says true; every field may be missing, text is shown as plain text.
    async get() {
      return { name: 'Sample Person', email: 'sample.person@example.com', remainingText: '1,240 credits left', planText: 'Studio plan' };
    },
    async signIn() {},        // resolves when the sign-in is done; rejecting shows its message under the status
    async signOut() {},       // resolves when done; Sign out is shown only when this exists
    buyCredits() {},          // optional: "Buy more" is shown only when this exists
    // Resolves with { opened: boolean, reason?: string }; "Manage billing" is shown only when this exists.
    async manageBilling() { return { opened: true }; },
  },
};
// When the account changes, tell Studio and it reads get() again:
document.dispatchEvent(new Event('crucible-shell:account-changed'));
```

Studio always reads `await Promise.resolve(account.isSignedIn())`. It shows no account rows (no Sign in, Sign out or Manage billing) until that settles, so a slow host never flashes the wrong buttons.

- An answer that arrives after a newer one, or after Settings was closed, is dropped. Opening Settings reads again.
- After `signOut()` resolves, Studio reads `isSignedIn()` again and redraws.
- **Sign in** shows when signed out and `signIn` exists. **Sign out**, **Buy more** and **Manage billing** show when signed in and the host has each function.
- `manageBilling()` resolving with `opened: false` shows its `reason` in the error row of the section. The reason is plain text, up to 200 characters, or "Billing could not be opened." when there is none. A rejection shows its message the same way. A result with no `opened` field shows nothing.
- The older form still works. An account with `get()` that returns `signedIn` along with the fields (and no `isSignedIn`) is read as before. When both exist, `isSignedIn()` decides the state and `get()` only adds the fields.

Signed out, the section shows a lock mark, "Signed out" and one **Sign in** button. While `signIn()` runs the button reads "Waiting" and is disabled. Signed in, it shows a check mark and the person in a round avatar with an initial (no remote images). It then shows `remainingText` as "Left to use" and `planText` as "Plan" when given, and the buttons. A host that has only the older `crucibleShell.builtInAgent` (`isSignedIn()`, `signIn()`) gets the section with the state and Sign in. With neither, there is no Account section.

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

When the host page provides `globalThis.crucibleShell.agentChat`, Studio shows an **Agent** card in the right column and fills it from that object. Studio holds no key, ships no model client and makes no network call. It sends what you type to the host and shows what the host reports. Without the object there is no card, no View > Agent row and no key row on the shortcut sheet.

```js
globalThis.crucibleShell = {
  agentChat: {
    // Required. Resolves when the run ends; rejecting shows the message in the list as a failed outcome.
    async send(text) {},
    stop() {},                  // Required. Called by the Stop button; end the run with a 'stopped' event.
    // Required. Call listener(event) for each event; return the function that stops it. Studio passes a second argument,
    // { events: ['status', 'usage'], noticeKinds: ['quota-warning'] }: the newer event types and notice kinds it can show. A host
    // that sends those only to a Studio that asks for them reads it; a host that ignores it still works.
    subscribe(listener, options) {
      return () => {};
    },
    retry() {},                 // Optional. Called by the free "Try again" button; same promise rules as send. Without it the button sends the last text again.
    selectModel(modelId) {},    // Optional. Called when the person picks a model from the status row picker (paired with status.models).
  },
};
```

The listener takes plain JSON events, checked at this boundary. A bad one shows as an error notice that says what was wrong, and the rest carry on. An event type or a notice kind this Studio does not know is skipped without a notice. So a newer host can send more than an older Studio shows.

| Event | Shows |
| --- | --- |
| `{ type: 'text', text }` | A piece of the reply, appended to the reply being written (up to 20,000 characters per reply, 20,000 per piece). |
| `{ type: 'step', label, nodeId? }` | A one-line row such as "Moved the lamp" (up to 120 characters). With `nodeId` the agent pointer walks to that object, and clicking or activating the step row walks it back there. |
| `{ type: 'done', retryFree?: boolean }`, `{ type: 'stopped' }` | An outcome row with its own mark: a check for done, a square for stopped. The run ends. When `retryFree` is exactly `true` on a `done` the row also has the **Try again** button described under `error`; a `stopped` never has one. |
| `{ type: 'error', message, retryFree?: boolean }` | An outcome row with the error mark. The run ends. When `retryFree` is exactly `true` the row also has a **Try again** button with the quiet word "Free" beside it. Pressing it calls `agentChat.retry()` when the host has it, otherwise `agentChat.send(<the last text the person sent>)`, and the button goes away; it also goes away when a new run starts. Without `retryFree` the row is as before. |
| `{ type: 'notice', kind, message, actionLabel?, action? }` | `kind` is `signedOut`, `quota-warning` (the credit is running low, with the warning triangle), `quota` (the credit is gone, with an empty ring) or `error`; any other kind shows as an error notice that says it was not known. The notice sits in its own area of the card under the list, never as a row of the conversation, with a mark per kind. With `actionLabel` and an `action` function it carries that button; pressing it clears the notice and calls `action()`. A notice of the same kind replaces the one before, and sending a new message clears them all. |
| `{ type: 'status', model?, provider?, modelId?, models?, effort?, mode? }` | The quiet row under the field and optional host model picker (see below). |
| `{ type: 'usage', used, limit, unit?, resetsAt? }` | The ring beside the field (see below). |

### Status and usage

`status` and `usage` events feed the quiet row under the field and the ring beside it.

- `model`, `provider`, `effort` and `mode` are short strings (trimmed, up to 40 characters). A missing or invalid one is left out and never made up. The event is not an error.
- Optional `modelId` (up to 120 characters) and `models` (up to 16 entries of `{ id, label?, provider?, free? }`, skipping malformed or duplicate IDs) turn the model slot into a button when `agentChat.selectModel(modelId)` is also offered. The button opens a listbox popover above or below the row. Arrow keys, Home and End, Escape and outside clicks work. The picker disables itself while a run is active. Without `models` or `selectModel`, the model item stays plain text.
- The newest `status` replaces the one before as a whole, so a host sends every value it still wants shown. An empty `{ type: 'status' }` clears the row.
- `usage` is valid only when `used` and `limit` are finite numbers and `limit` is above zero. `used` is held between 0 and `limit`, and the credits left are `limit - used`. `unit` is up to 20 characters (`credits` when missing). `resetsAt` is an ISO date string or a time in milliseconds, ignored when it does not parse.
- The newest valid `usage` replaces the one before. An invalid one is ignored and the ring stays as it was.
- Neither event clears on its own. A run ending or a new message leaves them as they were.

The input bar is the field, a ring and Send or Stop in one line, with one quiet row under it. The row lists only what the host reported, in the order model, provider, effort, mode, each led by a small icon and with no labels.

The ring sits between the field and Send and shows what is left as the filled part of a circle. It has four levels by the share used:

| Level | Used | Look |
| --- | --- | --- |
| Plenty | Under 50% | Filled arc |
| Half | 50% up to under 80% | Accent colour |
| Low | 80% up to under 100% | Warning colour with a short arc |
| Empty | 100% | Empty track with a dot in the middle |

Colour never carries the level alone. The ring is a button. Hovering or focusing it shows a small popover such as "12 of 50 credits left", with "Resets 1 Dec" under it when `resetsAt` is given. Esc closes it, and the button's accessible name says the same words. The popover, the percentage, the action button of a quota notice and the "Left to use" row of Settings > Account carry a small coin (`creditToken`, also the file `src/credit-token.svg` for other projects). The words stay beside it. The ring takes its size and stroke from `--studio-agent-ring-size` and `--studio-agent-ring-stroke` on the card. Without `status` and `usage` events there is no row and no ring. Signing out is not part of the chat. Settings > Account shows **Sign out** when the host's `crucibleShell.account` offers `signOut`.

### Replies

- A second outcome event with no other message between it and the first replaces that row. So a host that reports twice still shows one.
- Text is shown as text, never as markup.
- The list keeps the 200 newest messages, and a message is at most 4,000 characters.
- The list sticks to the bottom while a reply streams, unless you scrolled up.
- Enter sends and Shift+Enter makes a new line.
- A host whose `agentChat` lacks one of the three required functions gets no card, and the console says which.

## Pointing the agent at the selection

When the host page provides `globalThis.crucibleShell.agentContext`, Studio tells it what is selected and lets you ask the agent about it from the object menu. Each function is optional. The menu rows show only for the ones the host offers.

```js
globalThis.crucibleShell = {
  agentContext: {
    selectionChanged(items) {},   // Called whenever the selection changes; the desktop app shows it as chips in the chat input.
    addToChat(items) {},          // The object menu's Add to chat: keep these objects on the next message.
    ask({ prompt, items }) {},    // The object menu's Ask the agent…: the request typed in the box that opens at the pointer.
  },
};
```

An item is `{ kind, id, label }`. `kind` is `node`, `camera`, `sun` or `light`. `id` is the node id or the scene object key (`point:0`). `label` is the node's label, or its id when it has none. A selection holds at most 50 items. **Ask the agent…** opens a small box at the pointer that names the selection (the first label, and how many more). Enter sends. Escape or a click outside closes it.

When the host offers `ask`, the rail also has the **Note** tool, after Scale. With it on:

- A click on an object pins a point on it, and a drag circles a region.
- A small box opens at the pointer for a note. Send hands the note to the agent with the objects that were marked.
- A pinned object is labelled with the point it was marked at (`Hull, marked at 1.2, 0.4, -3`). A circled one is labelled with how much of the circled area it fills (`Hull, 62% of the circled area`), largest first, leaving out parts under 5 percent.
- A press on empty sky marks nothing and says so.
- The pin or outline stays on the viewport while the box is open and goes with it. It never enters the scene.
- Choosing Select, Move, Rotate or Scale turns Note off. A note press never selects or moves the camera.

### Connecting a Node host to `crucible agent --events`

Node and desktop hosts can attach `bin/crucible-studio-bridge.mjs` (`createStudioAgentBridge`). It wires `globalThis.crucibleShell.agentChat` directly to `crucible agent --events` and reloads scene edits onto the open Studio instance:

```js
const bridgeUrl = new URL('./bin/crucible-studio-bridge.mjs', import.meta.resolve('@codepawlhq/crucible/package.json'));
const { createStudioAgentBridge } = await import(bridgeUrl.href);

globalThis.crucibleShell = {
  agentChat: createStudioAgentBridge({
    scenePath: '/path/to/scene.json',
    onSceneUpdated: ({ outPath, text }) => studio.loadExternalTextFile(text, { filePath: outPath, agent: true }),
  }),
};
```

The bridge parses streamed NDJSON events with `parseAgentChatEvent`. It reloads changed recipes through `onSceneUpdated` before it delivers each `step` or `done`, so `showAgentEdit` lands on newly added nodes. It supports `selectModel`, `retry` and a graceful `stop()`.

## Spacing

Studio spaces everything on one scale: 0, 4, 8, 12, 16 and 24 px, as `--studio-space-4` to `--studio-space-24` on the Studio root. A 2 px step is allowed only between touching controls of one group, such as the buttons of a tool row. Inside a group the gap is small (4 or 8). Between groups it is larger (16 in a card), and never smaller than the gap inside one. A card has the same inset on all four sides, measured from its real children.

`node scripts/studio-layout-audit.mjs [--json] [--only setup|settings|keyboard|studio|popover|newscene|dialog|notice|notices|helpmenu]` checks this on the real DOM in headless Chrome.

- It measures the Studio page, each menu, the dialogs, the notices, the five steps of the setup dialog and the New scene chooser, in the dark and the light theme at 1280 by 720 (`--width 720` checks a narrow window).
- It fails with the selector, the measured numbers and the token to use when a container with a visible edge shows unequal insets (more than 2 px apart), when a gap or padding is off the scale, or when the gap between groups is smaller than the gap inside them.
- The few insets that are meant to differ (the tool rail, the end of an outliner row, a menu row) are declared with a reason in `ALLOWLIST` of `scripts/studio-layout-audit.mjs`. Fix a real finding in the CSS instead of listing it.
- The rules are plain functions in `scripts/studio-layout-rules.mjs`, tested without a browser in `tests/studio-layout-rules.test.js`.

The audit also focuses every visible control from the keyboard, with an object selected (`scripts/studio-focus-rings.mjs`). It fails on a ring cut off by the edge of a scrolling or clipping box, a ring round one control that fills most of a rounded row with other controls beside it, and a control with no ring at all. A control may show focus with a bar of its own drawn by `::after`, as the panel grips do.

## Selecting text

Nothing in Studio is selectable by click, drag, double click or Ctrl+A (Cmd+A), except text fields and a block that a person copies from. A block opts in with the class `crucible-studio-selectable`, such as the `<pre>` of a JSON or a prompt. An error's own message is selectable where it shows: the status toast (its text only) and the reason in the paused notice. Labels, headings, buttons and ordinary notices are not.

Select all outside a field is blocked in every mode, but only when the key event comes from Studio. A page that embeds Studio keeps select all for its own text and fields. The rule is one named list at the top of `src/studio-styles.js`. `tests/studio-text-selection.test.js` fails on any other `user-select: text` rule, and the layout audit checks every screen it opens.

## New scene and recent scenes

**File > New scene…** opens a centred dialog with one card for each starting scene: **Blank** first. Then Blockout, Gyro showcase, Product studio and Block courtyard. A card is a picture of that scene, rendered by Studio, over its name. One click, or Enter on the focused card, starts the scene and closes the dialog. The arrow keys, Home and End move between the cards. Esc or the close button cancels.

**Blank** is the template `empty`: one ground plane and one key light, with no object on it. The pictures are `assets/studio-templates/<name>.webp` (320 by 200). They load only when the dialog opens. `node scripts/render-template-thumbnails.mjs` writes them again after a template changes. New scene has no key of its own, because browsers keep Ctrl+N for a new window. A host that owns its keys calls `studio.openNewScene()`.

### Unsaved changes

Studio marks the scene as changed after an edit, an undo, a redo or an applied recipe. It marks it saved after Save, Save as, an open or a new scene. A camera move saved with the scene (a bookmark, a shot, the scene camera) counts as a change. Orbiting the view does not.

Choosing a new scene, opening a file (Open…, or dropping one on the viewport) or choosing a recent scene while the scene is changed asks first. The choices are **Discard** (at the left, the lesser choice), **Cancel** and **Save**, the one filled button. Esc is Cancel. Save writes the scene and goes on only when it was saved, so a save the host cancels keeps the scene where it is. Discard goes on, and the replacement is one undo step.

Limits by design:

- Undoing every edit back to the saved scene still counts as changed. The undo history is capped and merges gestures into one step. So its depth is not a reliable mark of the saved state.
- **Recipe JSON > Apply** replaces the scene without the question, because it is one undo step. It marks the scene as changed.
- A host or an agent that loads a scene through `studio.loadExternalTextFile`, `studio.openRecipe` or `studio.loadRecipe` gets no question. An agent editing the file is the normal flow there. The replaced scene stays one undo step away. A reload over unsaved edits says so in the status line ("Replaced unsaved changes. Undo brings them back."). A load with `recordUndo: false` keeps nothing, so a host that passes it asks you first (`studio.dirty` says whether to).

### Open recent

**Open recent** lists up to 8 scenes you opened or saved, newest first, one entry per file. It is a row that opens its list in place. It is disabled while the list is empty, and the list ends with **Clear recent**. A browser page cannot reopen a path, so each entry is kept the way the browser allows:

| Where | What is kept | Where it is stored |
| --- | --- | --- |
| A browser with the File System Access API (Chrome, Edge) | The file handle of a scene opened with **Open…**. Choosing the entry asks the browser for permission again when needed and reads the file as it is now | IndexedDB, database `crucible-studio` |
| Any other browser, and every scene saved by a download | A copy of the recipe JSON as it was opened or saved | The page's storage, under `crucible.studio.recent` (the list) and `crucible.studio.recent.copy.<id>` (a copy) |
| A host that supplies its own list | Nothing here | The host |

- What is kept is the file name and, where handles are not available, the recipe text. It stays in this browser's storage on this device and is never sent anywhere.
- **Clear recent** removes every name, copy and handle. Clearing the site's data does too.
- A handle entry and a copy entry of one name are one entry, the newer winning.
- The copies of all entries together stay under 1,000,000 characters of recipe text. The oldest copies are dropped to fit, and a scene over the cap is opened but not listed.
- An entry whose file is gone says so in the status line and is removed from the list. A refused or dismissed permission prompt only says that permission is needed and leaves the entry where it is.
- A host supplies the list with `desktop.recentScenes`, an option of `createStudio`: `{ list(): Promise<[{ id, name }]>, open(id): Promise<{ text, fileName, filePath? }>, remember?({ name, filePath }), remove?(id), clear?() }`.

## Set up Studio

The setup has two steps, named in a row at the top: **1. Welcome** and **2. AI Agents**.

- **Welcome to Crucible.** It offers Crucible Account sign-in when the host provides `window.crucibleShell.account` or `builtInAgent` (with a green check when signed in). Then come compact **Theme** cards with live miniatures, **Keys** preset cards and the **Number pad view keys** toggle.
- **AI Agents.** It shows Crucible Account sign-in and a **Copy MCP setup** action. That action reads `window.crucibleShell.agentHarnesses.getSetupPrompt()` or falls back to Studio's setup prompt. The AI workflow preferences reused in **Settings > AI Agents** sit beside it: `aiAutoAttachSelection`, `agentCursorVisible` and `aiPanelCollapsedOnStart`. Right-clicking a viewport object opens **AI Quick Actions** in the context menu.

Finishing, skipping or pressing Esc marks it done. The choices are the Settings preferences, so nothing is stored twice.

Studio never opens the setup by itself, so tests, capture scripts and embedders get no modal. A host calls `studio.openSetup()`, usually when `studio.setupDone` is false. **Help > Set up Studio…** opens it again. The development page opens it on a first visit, and `?setup=off` turns that off.

The development page paints its theme background and a loading state from the first frame. A saved Light or Dark theme is applied before that paint. The loading state shows the Crucible pot pouring a stream of molten metal into a progress bar. The fill follows real progress and is full only when Studio is ready. With reduced motion the pot and stream stand still. The setup opens only after Studio is ready and its first frame has painted. When the page fails to start, the loading state turns into the error message with an icon.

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

## Open scenes that use catalog scans and HDRIs

A scene an agent builds through MCP often places scanned models and lights them with an HDRI. The recipe names those files by id (`node.asset.id`, `environment.hdri`, a `.cube` look in `environment.look`), and the MCP server reads them from its asset catalog. Studio runs in the browser, so your app hands it the files through the `catalog` option:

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

- Each function takes the id the recipe names and returns the file: a GLB and a Radiance `.hdr` as an `ArrayBuffer` or a `Uint8Array`, a `.cube` look as text. Pass only the ones your scenes use. An asset id is the SHA-256 of the file, which is how the MCP catalog names it.
- Studio asks for a file once and keeps the decoded result until `studio.dispose()`. A reload of the watched file, undo and redo do not fetch again.
- A reload whose file differs from the open scene only by what scene operations can set (a node turned or moved, a light or the sun changed) is applied to the scene on screen, so the other parts and their textures stay.
- `createStudio` returns at once. When the recipe needs catalog files, Studio opens on the starting scene and swaps the recipe in when they have loaded. `studio.ready` settles then. Opening the scene is not an edit: nothing to undo, no unsaved mark.
- The unsaved mark follows every edit of the scene, camera rows, lens chips and view chips included. Orbiting, zooming and panning do not set it.
- Picking a mesh while the Sun, a light or the camera is selected leaves the Look or Camera tab for the mesh's own tab (Material, or Object from the camera).
- Studio keeps the scene you are editing as a draft in the browser's `localStorage`, a moment after the edits pause. It skips the draft when the recipe is above about 2 MB, which also drops the older draft. Save, New and Open clear it. When Studio starts and a draft differs from the scene that opened, a notice offers **Restore** (the draft comes back as one undo step) or **Discard**. The first edit made while the notice is on offer counts as carrying on with the current scene. So the notice closes. A host with no storage gets no draft.
- `studio.loadExternalTextFile(text)`, the Open dialog and the recipe JSON dialog load catalog files the same way. `studio.openRecipe(recipe)` does it for a recipe object. `studio.loadRecipe(recipe)` stays synchronous and expects the files to be loaded already.
- A recipe with a light `bake` bakes at most once per load, and not at all when nothing the bake reads changed (see "What is reused" in `light-bake.md`). Moving a node or changing a material colour still traces again.
- Without the function a scene needs, the scene on screen stays as it was. The status line says which file is missing and which function to pass.
- A recipe with a boolean mesh edit (`"op": "boolean"`) loads the Manifold library first, in every one of those paths, and only when a recipe needs it. Studio finds it with `import('manifold-3d')`, so install the optional peer `manifold-3d`. A host that serves it from elsewhere calls `setManifoldModuleLoader(() => import('/vendor/manifold.js'))` from `crucible/addons/agent-scene` before opening the scene. When the library cannot load, the scene on screen stays as it was and the status line names the install command.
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
| **OBJ, STL or PLY** with faces | Becomes a mesh node after one small step: pick the unit the file was written in (millimetres, centimetres, metres or inches, metres to start) and its up axis (Y or Z). Studio shows the size the mesh gets in the scene unit, so a millimetre file read as metres is plainly wrong before it lands. The same reader as the MCP tools does the conversion. A malformed or too large file shows the reader's error in the status line, and Cancel leaves the scene as it was |
| **PLY** without faces | A Gaussian splat. It goes the splat way |
| Radiance **.hdr** | Becomes the sky (`environment.hdri`). The World group shows it by the file name, or `Custom` and the first characters of the id when no name is known |
| **PNG, JPEG or WebP** | Becomes the base colour image (`colorMap`) of the selected object's material. That material's colour goes to white so the old tint does not stain the picture. A material shared with other objects changes for all of them |

Multi-file import also accepts `.bvh` (converted to animated GLB), `.cube`, `.spz` and PBR texture sets.

A picture needs UV coordinates. Sphere, box (bevelled or not), cylinder, cone, torus, plane, grid and unwrapped meshes have them (a box, cylinder or cone gets them when the picture goes on). An icosphere or an unedited mesh has none, and the renderer would pause the viewport on it. So the import is refused when any object wearing the selected material lacks UVs, and the refusal names those objects. Give them their own material, or pick a geometry with UVs.

Studio names the file by the SHA-256 of its bytes (the id), decodes it, calls `store`, then changes the scene in one undo step. Everything that can be refused is refused before `store` runs. A refusal leaves the scene, the undo history and the decoded files as they were. A `store` that rejects shows its message as written, so a host can say "Save the scene first". The recipe holds only the id. `name` is how a host gets the file name back when the scene reopens, since Studio only remembers names for the session.

Refused, each with a sentence that says what to do:

- a GLB over 64 MiB, a `.hdr` over 8 MiB, an image over 2048 pixels on a side or 64 MiB
- a GLB that needs Draco or KTX2 (re-export without it, or add it through the MCP asset catalog, which converts it)
- a GLB or glTF JSON that points at separate `.bin` or image files (export one self-contained `.glb`)
- an image with nothing selected, or whose material takes a pattern or a map sequence
- any other file type (a scene.json still opens with Open or a drop)

Without `store`, or without `crypto.subtle`, the Import row is hidden and a dropped binary file gets one sentence that says so.

A web pack of a scene that places an imported GLB carries the decoded geometry and its colour. One with an imported image on a material carries the decoded pixels. Only `crucible pack` on the command line refuses a material that holds a catalog image, because it cannot read the catalog. Its message says to export the web pack from Studio.

The viewport draws a scene's volume fog and its post passes (see [Post passes](#post-passes)).

## Scenes with a large scan

An edit of a baked scene shows before its light bake is done (issue #3052, [light bake](https://crucible.codepawl.com/light-bake.md#an-edit-that-shows-before-its-bake-issue-3052)). `createStudioController` takes `bakeWhileSettling`:

| Value | Effect |
| --- | --- |
| `'previous'` (default) | Draws the last light on the parts the edit left alone |
| `'none'` | Draws no light until the bake lands |
| `'wait'` | Keeps the edit waiting for its bake |

`controller.bakePending` tells the page a bake is out of date. `controller.settleBake()` finishes it before a still or an export. While a bake is pending, Studio shows a small sun icon with the words Baking light under the status pill, announced once to screen readers. The pulse is off under `prefers-reduced-motion`. It goes when the bake lands. The Bake indicator also opens a popover for Lightmap and Mesh AO, Curvature and Normal bakes. A mesh bake saves its map as a PNG named `<object>-<kind>.png`.

A normal bake takes its detail from a second mesh. Select the detailed mesh, add the low-poly mesh to the selection so it is the active one, and bake. With one mesh selected, or with the two meshes apart, it says what to do instead of saving a flat map. Above the `Bake Normal` button, two fields apply to the normal bake only:

- `Ray distance (m)`: how far below the low surface a ray may reach (0.000000001 to 1,000,000,000 metres). A far surface behind the low mesh then stops showing up in the map.
- `Edge padding (px)`: 0 to 64 texels. It extends the map's colour past each island edge. So filtering at an island border does not pull in flat background.

Leave a field empty to use the default (the cage for ray distance, 0 for edge padding). A value outside the range is set to the nearest limit.

Opening or editing a scene with 100,000 or more triangles to rank returns at once. It ranks the near-coplanar faces right after, in slices of about 8 ms (see [the agent scene](agent-scene.md)). Stills and web pack exports settle or rank synchronously first. The controller watches `scene.flushPending` and `scene.bakePending` with one 32 ms timer while a search or bake waits. It calls `onChange` once with `{ kind: 'flush' }` when it ends, and Studio answers with one redraw. Nothing is scheduled while nothing waits, and `dispose()` and a change of scene stop the timer.

Parts that arrive after the renderer was built can need a shader feature its main program left out. The first duplicate of an object makes two parts share one batch, which needs the instanced code, and the driver takes about 190 ms to link it. A scheduled frame does not wait. The viewport keeps its last picture, asks the driver every 8 ms whether the program is linked (`KHR_parallel_shader_compile`), and draws the waiting scene when it is. `renderNow()` and a still wait for the driver instead.

## See the agent at work

When an agent edits the scene, Studio shows a pointer with the agent's name, the way a collaborator's cursor shows in a shared document. The pointer travels to each object the agent changed, a dashed outline marks that object, and the status line says what changed ("Claude edited hero, orb").

- A reload of the watched file counts as an agent edit. `createStudio(container, { agentName: 'Claude' })` sets the name on the pointer. Without it the name is "Agent".
- `studio.loadExternalTextFile(text, { agent })` takes `agent: { name }` to name the agent for one edit, `agent: true` to mark any load as an agent edit, and `agent: false` to load without the pointer.
- `studio.showAgentEdit({ name, nodeIds })` points at objects directly, for a host that hears about each agent step as it happens.

Each agent gets its own colour, picked from its name out of five brand colours. The pointer, the name tag and the outline share it. The pointer glides between objects in about a third of a second and sits exactly on its object while you orbit. A new target mid-glide turns from where the pointer stands. It visits at most eight objects for one edit. With reduced motion it steps from object to object without gliding.

## Chat with an agent through the host

One window can hold both the chat and the scene. The app that embeds Studio (the host) owns the chat and the agent, and Studio shows the result. Studio ships no model client, no chat panel of its own for this path and no key handling. Keeping your own agent app beside Studio works as before.

| Part | Rule |
| --- | --- |
| The chat panel | The host draws it outside the Studio container and styles it with the brand tokens |
| The agent | The host starts and stops it. An agent command-line tool with the Crucible MCP server is one way. A model API called from the host is another |
| Keys and tokens | They stay in the host's secure storage or in the agent tool's own sign-in. Never in the page, in browser storage or in the scene recipe |
| The scene file | The host reads and writes it. The page never gets a file path it can open by itself |

The panel talks to the host over whatever channel the host has (an IPC bridge in a desktop app). Three messages are enough:

| Message | Direction | Fields |
| --- | --- | --- |
| `send` | panel to host | `prompt`, a string. The host answers `{ started: true }`, or `{ started: false, reason }` when a run is in progress or no scene file is open. One run at a time |
| `stop` | panel to host | None. The host ends the run and every process it started for it. Edits already made stay in the scene |
| `event` | host to panel | `{ kind: 'text', text }` for each piece of the reply, `{ kind: 'step', toolName }` when the agent calls a tool, `{ kind: 'scene-written', toolName }` after an edit is in the scene file, `{ kind: 'done', failed, seconds }` and `{ kind: 'error', text }` |

The host accepts `send` and `stop` only from its own page, and passes the prompt to the agent as one argument, never through a shell.

### One run, step by step

1. **Wait for the scene.** `studio.ready` covers the recipe passed to `createStudio`. A page that opens the scene file afterwards must wait for that load too. Start a run only when the file name shows in the top bar, or `studio.exportRecipe()` lists the scene's nodes.
2. **Put your edits in the file.** The agent opens the scene from the file. So unsaved edits in Studio are not in it. Before a run, the host writes `studio.exportRecipe()` to the file, or refuses to start while the scene is dirty (`onDirtyChange` reports it). A load of the agent's edit replaces what is on screen without asking. An edit made during a run never reaches the agent's session. So the host locks editing while a run is in progress, or tells you that your edits will be replaced.
3. **Open the file in the agent's session before the agent's first tool call**. So the agent edits the open scene and does not build a new one. With the MCP server this is one `scene_create` call with the file's recipe. A request the host adds to the agent's session carries the same `_meta` envelope as the agent client's own requests, or the server refuses it.
4. **Write the exported form once.** The recipe the session exports spells out defaults a hand-written file leaves out. So the first export differs from the file in every node. Write it to the file once at open and load it with `agent: false`. After that, each step differs by what the agent changed.
5. **After each tool call that changes the scene, export and write the file before the agent sees the tool's answer.** The MCP server keeps the scene in memory and writes no file. `scene_export_recipe` returns the recipe. The tools that change the scene return a new revision: `scene_create`, `scene_create_asset`, `scene_apply`, `scene_restore`, `mesh_edit` and `mesh_stack`. Write the file in one move (a temporary file, then a rename).
6. **Show the step.** Call `studio.loadExternalTextFile(text, { agent: true, filePath, fileName })` with the text just written. Studio finds what changed, moves the pointer there and announces it ("Agent edited cushion"). Pass the same `filePath` and `fileName` on every load. A load without `filePath` clears the watched file, the green dot and the Save target. Pass `agent: { name }` to name the agent.
7. **One load at a time, in the order written.** Await each load before the next. Two edits can be written closer together than one load takes.
8. **Respect a paused reload.** While `studio.shouldAutoReloadExternal()` is false, keep the newest text and ask again on a timer. Studio sends no event when you turn reload back on.
9. **Report a load that fails.** `loadExternalTextFile` rejects when the recipe cannot be loaded. And the scene on screen stays what it was. Send the message to the panel as an `error` event.

`studio.showAgentEdit({ name, nodeIds })` points at objects without a load, for a host that already applied the change another way.

### Keep the agent to the scene

An agent command-line tool started by the host should see only the scene tools:

- Start it in an empty folder, with only the Crucible MCP server configured and its built-in file and shell tools off.
- Do not load your own instructions or settings for that tool into the run. They change how the agent talks and what it may do.
- Tell it in the first line of the prompt that the scene is already open and that it should not create a new one.
- Small edits, one visible change each, give you a pointer per step.

## Diagnostics

Studio keeps a short list of what went wrong or ran slow, so a bug report can come with facts. The list lives in memory (the last 200 entries) and goes nowhere on its own. Studio makes no network call and does no work for it while the scene is idle.

| Entry | Recorded when |
| --- | --- |
| `error`, `rejection` | An uncaught error or an unhandled promise rejection on the page, with its name, message and stack |
| `contextLost`, `contextRestored` | The graphics context goes away and comes back |
| `longTask` | A stretch of 50 ms or more blocked the page, where the browser reports it |
| `slowOperation` | An add, duplicate, paste, delete, undo, redo, recipe load or change took 100 ms or longer, with its name, duration and the scene's size |

Never recorded: the recipe, node, material or file names, paths and keys. A scene is described by numbers only (`nodes`, `triangles`). Messages are cut to 300 characters and stacks to 2,000. A URL or path in either keeps only its last segment. An error message from validation can still name an id, so read a report before you share it.

To save the report, open **Help** and choose **Save diagnostics report**. It downloads `crucible-studio-diagnostics.json`: the Crucible version, the browser, the graphics vendor and renderer when the browser exposes them, the viewport size and pixel ratio, the scene size, a count per kind and the entries, oldest first.

```js
const studio = createStudio(container, {
  diagnostics: { limit: 200, slowOperationMilliseconds: 100 }, // both optional
  onDiagnostic: entry => hostLog.write(entry), // each entry as it is recorded; a throwing hook is ignored
});

studio.diagnostics.report(); // the same object the menu saves
studio.diagnostics.entries(); // a copy of the entries
```

Entries are recorded only while the Studio exists. `dispose()` removes every listener.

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
| `controller.selectionRoots()` | The selected nodes that have no selected ancestor. A move or a delete acts on these, so a child is not handled twice |
| `controller.pickAt(x, y, { mode })` | Takes the same modes |

Without `active`, the last node that joined becomes active. When none joined, the current active node stays active if it is still selected. Otherwise the last node left in the set is. The options argument may be left out or `null`. Any other value that is not an object throws a `TypeError`. A light or the camera is never selected together with nodes. A node that is deleted, or that an undo removes, leaves the set. An undo step restores the set and the active node. `onChange` details carry `selectedNodeIds` beside `selectedNodeId`.

The object `createStudio` returns has the same calls for a host page: `studio.selectNodes(ids, { mode, active })`, `studio.selectAll()` and `studio.invertSelection()` return the selected ids. `studio.selectedNodeIds` is a copy of the selected ids in the order they joined.

| Call | Result |
| --- | --- |
| `controller.gizmoHandles()` | The pivot, the object's world axes (`basis`) and the screen points of each handle |
| `controller.selectionSilhouette()` | The selected object's triangles on screen as a flat list of x, y pairs (six numbers a triangle), which the viewport fills and outlines. `null` above 8,000 triangles |
| `controller.selectionMaskSource()` | The parts of such a dense selection with the matrix that projects each one, for the mask canvas |
| `controller.selectionOutline()` | The hull polygon around the selection |
| `controller.frameSelectionPose()` | The camera that frames the selection, without moving anything |
| `controller.moveViewportCamera(patch)` | Moves the camera without an undo step |

The silhouette and the hull return `null` when nothing is selected or part of the object is behind the camera.

## What Studio edits in the recipe

1. Viewport clicks and gizmo drags emit deterministic `set-node` updates on `translation`, `rotation` and `scale`, measured along the object's own axes.
2. The Face snap target raycasts against other scene parts and offsets the node along the surface normal. `setInteractionSettings({ snapEnabled, snapTarget })` turns snapping on and picks the target. `updateGizmoDrag(x, y, { ctrlKey })` flips it for one move.
3. Material and look controls update the active material, `environment` and `effects` sections directly.
4. Saved camera bookmarks read and write named shots in `recipe.timeline.shots`.
5. Every change exports cleanly with `exportRecipe()`, so AI agents can continue from the same scene revision.

### Display, Selectable and Show in renders

Select one or more parts, open `Render & Display` in the Object tab (it also holds `display`, `selectable`, `render`, `holdout`, `shadowCatcher`, `shadowOnly`, `decal`, `depthLayer`, `billboard` and a `Relations` section), and pick how the part draws in the viewport:

- **Textured**, **Wire** (its polygon edges) or **Bounds** (the twelve edges of its box).
- Turn **Selectable** off, and a click or box select in the viewport passes the part by and lands on what is behind it. The Scene list still selects it.
- Turn **Show in renders** off, and the Studio shot leaves the part out while the viewport still draws it. The headless `scene_render` tool does not read Show in renders yet.

Each change is one undo step and goes through the `set-display` operator an agent uses. A selection of mixed parts shows Mixed until you pick a value for all of them. The operator takes up to 64 parts at once.

### Weight paint

In Weight Paint, painting a group named after a bone of the mesh's armature changes how the mesh follows that bone (see [rigging](agent-motion.md)). The Z shading chooser includes the collapsible `Render pass (AOV)` drawer.

## Axis views

Front, Back, Right, Left and Top look straight along an axis. You reach them from the view chips, the axis widget, **1**, **3**, **7**, **Shift+1** and **Shift+3**. The viewport draws them in orthographic projection. The chip and the corner readout name the view, for example `Front, Orthographic`.

- A plain drag (the one that orbits elsewhere) pans in the view plane and keeps the view straight. The wheel zooms the orthographic width.
- **Alt+drag** orbits out of the view. In keymap presets that orbit with Alt and a button, that chord does it. Leaving the view by orbit puts the viewport back in the perspective it came from.
- The orthographic projection is a state of the viewport only. The saved scene camera keeps its own projection, the recipe does not change and nothing is added to undo.
- **5** (or the projection chip) in an axis view leaves it for the saved perspective. The next press makes the saved camera orthographic.
- The standing grid and its readout follow the orthographic view. If the scene camera is already orthographic, nothing is overridden.
