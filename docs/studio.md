# Studio

Crucible Studio lets designers and AI agents work on the same `crucible.scene` recipe. It is an addon (`crucible/addons/studio`) that an app embeds; it is not a page of the public site. It adds zero bytes to the core library entry (`crucible`).

## Open Studio

An app mounts it with `createStudio(container, options)` (see below). To try it from a checkout, run `npm run dev` and open `/bench/studio/index.html`. Drop a `.cru` or `scene.json` file on the window, or open the **File** menu and choose **Open**.

## The screen

The scene fills the window and the controls float on top of it.

| Where | What it does |
| --- | --- |
| Top left | The menus. **File**: New scene, Open, Open recent, Save, Save as, **Export…** (opens the Export workspace) and the recipe JSON (see [New scene and recent scenes](#new-scene-and-recent-scenes)). **Edit**: undo, redo, the history of edits, copy, paste, duplicate, delete, deselect and Settings. **View**: front, right and top view, perspective or orthographic, frame the selection, the grid and the panels, History among them (and Agent, when the host offers a chat). **Agent**: copy a prompt for an AI agent and reload when it edits the file. **Help**: the keyboard shortcuts. Each row shows its key. |
| Top centre | The workspace tabs, which you edit (see [Edit the workspaces](#edit-the-workspaces)). A fresh Studio has **Layout**, **Modeling**, **Shading**, **Animation** and **Rendering**, built on the four kinds Build, Look, Animate and Export. Each tab shows only the panels and left-rail tools its step needs (see [Workspace tabs](#workspace-tabs)). Opening a panel from anywhere, entering mesh edit mode or adding a keyframe brings its workspace forward. A workspace is not saved in the recipe and undo does not touch it; Studio remembers the active workspace tab per scene (and in unsaved drafts) in the browser's storage so reopening a scene returns to where you left off. |
| Top right | The file name (click it to rename the scene). A green dot beside the name means Studio reloads the file when an agent edits it. |
| Left rail | The tools that change the scene come first: select, move, rotate, scale, then add an object or a light, undo and redo. Snapping lives on the transform bar at the top of the viewport, not on the rail. Under one line sit the switches that only change what you see: show or hide the grid, show or hide the output frame, see through the surface (**Alt+Z**), show or hide the panels. Each workspace shows only the tools its step uses. |
| Scene card | At the top of the right column, across from the rail. The list shows whole rows only: it scrolls a row at a time and the rows stretch by a pixel or two so a whole number of them fills it. Its head has a search button, which opens a box that filters the list as you type (Esc closes it and clears the filter), and an add button with the same menu as the rail. Every object in the scene, drawn as the shape of its geometry (cube, sphere, cylinder, cone, torus, plane, or a stack for a group) in the colour of its material, an eye to hide each one, and the scene materials as swatches. |
| Properties | Under the Scene card, in the same column. A column of tab icons runs down its left edge, the same in Build, Look and Animate: the scene tabs **Render** (output, quality and shadows), **Looks** (the gallery), **World** (lighting setup, the sun or the selected light, the world and fog) and **Effects** (film, colour look, effects), then after a gap the tabs of the selected object, **Object**, **Modifiers**, **Physics & Rig**, **Camera** and **Material**. Wide 2D, graph and timeline editors (**Nodes**, **UV Editor**, **Map Viewer** (the selected part's base colour, roughness, metallic, normal, height, emission and paint mask maps laid out in UV space: pick a map, wheel to zoom, drag to pan, `+` `-` `0` and the arrow keys when the image has focus, switch the UV wire on to see seams and stretched islands, and read the texel, UV and value under the pointer (colours are the stored sRGB bytes as hex; roughness, metallic, height and the mask run 0 to 1; a normal shows x y z from -1 to 1; a dense part shows island borders until you zoom in); a part with no UVs or no map says what to add), **Paint**, **Anim Pro**, **Grease Pencil**, **Sequencer**) sit in the collapsible, resizable **Editor drawer** along the bottom of the viewport (`Ctrl+Space` maximizes while open), leaving the Properties column clean. Each workspace opens on its own tab (Object in Build, Looks in Look, Camera in Animate), and switching tabs never switches the workspace. The down arrow at the foot of the tab column opens **Visible Tabs**, a list of the open workspace's tabs with a tick each: untick a tab to hide it from the column, tick it to bring it back. The last tab still shown cannot be hidden, hiding the open tab opens the first one left, and the choice is kept between visits (`hiddenTabs`). The **Object** tab (cube icon) holds the name row, the shape settings, the parent, the position, rotation and scale, then the Cast shadow and Receive shadow switches. The **Material** tab holds the swatch row, the material list, the face materials in edit mode, and colour, roughness, metallic, clearcoat, opacity, emission and the Double sided switch. These on and off settings are switches like the ones in the scene tabs; with several objects picked and the values differing, the knob sits in the middle and the switch reads Mixed. In the **Paint** tab, Texture Paint with the Base Color channel and the Brush tool chosen paints on the object itself: drag across the selected object in the viewport and the stroke is saved into its material, so it is one undo step named Paint stroke, a reload keeps it and a GLB export holds the painted texture. A click paints one dab, and Esc during a drag cancels it and adds nothing. The object needs UVs; without them the panel says to add them first, and it also says why when the object is skinned or has shape keys, draws as several parts or material slots, or has a material a stroke cannot go into (an image, text or layered pattern, or a tint over a pattern colour). The **Paint onto** row at the top of Texture Paint switches a stroke between Texture and Vertex colors. With Vertex colors the same drag colours the vertices under the brush instead: each vertex within the radius takes the brush colour in proportion to the strength, full strength up to the hardness and fading to nothing at the radius, and every other vertex keeps its colour. No UVs are needed. A mesh with no vertex colors gets them on the first stroke, white where nothing was painted, a basic shape becomes a mesh of its own first, and a mesh other objects use is copied so only the painted one changes. Each drag is one undo step named Paint stroke and is saved in the scene as a `vertex_color` edit with a `brush`; one mesh holds up to 256 edits and a stroke holds up to 32 points. Vertex colors multiply the material colour, so a tinted material shows one line saying so with a Set tint to white button (one undo step). The panel refuses with a message when the object is skinned or has shape keys, draws as several parts, has modifiers (apply them first) or is not a mesh or basic shape. Undoing or redoing a stroke clears its Painted stroke message. A stroke stores the brush shown under the tools (radius, strength, hardness from the falloff, and colour), and one object holds up to 64 strokes of up to 32 points each, after which the panel says so and adds nothing. Unpainted areas keep their colour, and an object that shares its material with another gets its own copy on the first stroke. The **Modifiers** tab (wrench icon) is the stack of the selected mesh: one collapsible block per modifier, then the Add Modifier button, which opens a small menu of every modifier the engine runs in four groups, each group a row that opens its list beside it: **Generate** (subdivision, mirror, array, bevel, solidify, screw, wireframe, skin, decimate, remesh, weld, triangulate, build, bounding box, convex hull), **Deform** (twist, bend, taper, stretch, cast, displace with a noise pattern, smooth, Laplacian smooth, wave, hook, warp, ocean), **Normals** (smooth by angle, weighted normal, edge split) and **UV** (UV project, UV unwrap). A Search row tops the menu: type anywhere in it and the matches replace the groups as one list, Enter adds the first and Esc clears the search. Each modifier starts with values that change the mesh. Some change only data a plain cube does not show (normals, UVs, merged points), and a deformer needs a mesh with points to move, such as one under a subdivision. A block shows only the settings that apply (Build shows its seed only for a random order). Lattice, curve, join, set position and UV pack point at another object or need data a person does not pick from a menu, so agents add them through the recipe and the tab shows them as a block with no settings. A modifier block has a show-in-viewport switch, move up and down (or drag the grip), Apply and Delete. A shape of the Add menu becomes a mesh with its first modifier. Apply bakes that one modifier into the mesh as if it were first, and the others stay in the stack. Each change is one undo step. Entering edit mode on a mesh with modifiers shows and edits its base cage while the modifier stack stays live on preview and commit. In Export the panel is titled Export, the Scene card is hidden and it holds one group for each export, in the order Image, Model, Web pack. Each group has an icon at its title, the facts about what will be written (the shape and pixel size of the picture, which is the scene's output size from Render ▸ Output, not the viewport's, the parts and triangles of the model, what a still pack leaves out) and one button: Save PNG, Save GLB or Save pack. The facts stay in view. Under the button a line with a check and the file name and size says what was written, or a warning mark and the reason when it failed; its row is reserved, so nothing moves when it appears, and a save in Export draws no toast because that line is the report (a screen reader still hears it); a line clears when the scene changes, when you start another save of that group and when you leave the workspace. A scene with no parts disables Save GLB and Save pack and says why at the group; a pack whose facts cannot be worked out shows the reason there too. The facts of the pack are worked out only while Export is open. The viewport draws the saved shot while Export is open: the scene camera, with no grid, object marks or handles, inside the output frame in the accent colour; what is inside the frame is the picture written, and the output frame shows here even when it is switched off elsewhere. Below the compact width the panel is a column beside the picture, not a card over it, and the picture takes the free space. Export is a read-only look at the shot: editing shortcuts, the tool buttons, edit mode, picking, dragging, the context menu and the Add menu do nothing, and the grid and output frame toggles and the menu rows that edit or change the view look disabled, and the viewport does not orbit, pan or zoom, so a free view of an animated camera is kept as it was and comes back with the grid, the tool and the selection when you leave. Undo, redo, Open, Save and Settings still work. The PNG is drawn at the output size; Studio has no transparency setting yet. |
| Agent card | At the foot of the right column, under Scene, Properties and History, and only when the host page offers a chat (see [Agent chat](#agent-chat)); without one there is no card, no View row and no key. Its title row has the chat icon and a minimize button, with no close button: **View > Agent** and **Alt+M** show and hide it. It holds the conversation (your messages, the reply as it streams, and quiet one-line rows for each step and each outcome), then a message field with Send, which becomes Stop while a run goes on. Drag its top edge to resize it; the height, the minimized state and whether it is shown are remembered. The column holds Scene (at least 192 px), Properties (at least 240 px) and the card (at least 252 px, 320 px while a notice shows), so the card stacks under them only in a window at least 856 px tall. In a shorter window the card and Properties take turns: both keep their title row in the column, and pressing the one that is folded opens it and folds the other (this turn is not remembered; only a fold you made in a tall window is). In a window under the compact width the card lies over the scene and takes turns by being put away. Stacked, it ends inside the column with the same gap as the other cards. |
| Bottom, in Animate | The timeline is a dock along the bottom of the window, 260 px tall by default. Drag its top edge (or press Up and Down on it) to resize it between 160 px and 60 percent of the window; the height is remembered. The viewport shrinks to make room, so the scene is never covered. The header holds the transport (jump to start, previous key, play or pause, next key, jump to end, loop), the playhead as `Frame 12` and `0.50 s of 4.00 s`, an **Add key** button and Auto-key, then Duration, FPS, Interp, the Selected or All animated filter, Key channel and Motion & Constraints. Below it a ruler with second and frame ticks scrubs time: press or drag anywhere on it, and the drag keeps working when the pointer leaves it. The playhead is one line through the ruler and every lane, with a handle in the ruler that drags too. Each keyed property of the object has a lane that shares the ruler's time scale, so a key at 1.0 s sits under the 1.0 s tick; click a diamond to select it, drag it along its lane to retime it, press Left and Right (Shift for finer) or Delete on it, and the editor under the header changes its time, value (rotation in degrees) and easing. Ctrl or Cmd with the wheel zooms the time scale around the pointer (never wider than the duration, never fewer than a quarter second), Shift with the wheel or the scroll bar pans, and **Fit** shows it all again. With nothing keyed the lanes show one line that says what to do. Drag across empty lane space to draw a selection rectangle over the keys of any rows; click selects one key and Shift-click adds one. Dragging any selected key moves all selected keys by the same whole frames (hold Alt for free time in thousandths of a second), a readout beside the dragged key shows the delta such as `+12 f`, Esc puts everything back, and one undo step puts back the whole move. Keys never go below 0 s or past the end, and a key stops one frame short of an unselected key of its own channel, so keys of one channel never swap order or land on the same frame. Delete removes every selected key in one step. Each row ends with a fixed column of toggles: the eye on a part row hides or shows the part (the same flag as the Scene list eye) and the lock on a part or channel row keeps its keys from being written by a person: no key of a locked part, or of a locked channel, is added, moved, deleted, retimed or reshaped from the timeline, the scrub bar, Add key, Anim Pro Key selected, the property panel key buttons or the curve and sheet editors. Each refusal leaves the scene and the undo stack as they were and says why in the status line. With Auto-key on, moving a locked part still moves it, writes no key, and the status line says so once per drag. Agent edits, undo and redo are not held by the lock, and undo and redo of an earlier key edit still work while the row is locked. A lock follows the part: deleting the part drops its lock, so a new part with the same name starts unlocked. The lock is a view setting that stays through selection changes and workspace switches, is not saved in the scene and is not an undo step. A part row shows the merged keys of its channels and moves them live while any of those keys is dragged. The mute button between the eye and the lock turns a channel off without losing its keys: a muted channel is not sampled, so its part holds its base value in playback, previews, renders and the GLB export (which lists the track as left out), while the keys and the clip length stay and the row shows its keys faded and its name in the quiet colour. On a part row it mutes every channel of the part and reads Mixed when only some are muted. Muting is saved in the scene as `muted: true` on the motion track, is one undo step and is refused on a locked row with the lock sentence. Every edit of a muted track (moving, adding or deleting a key, changing interpolation, curve edits, duplicating the part) keeps it muted. A bake refuses a part with a muted track and names it: unmute first. Each edit is one undo step and is written to the recipe's motion tracks. |
| Bottom left | The camera (perspective and lens, or orthographic), the grid step, and the size of the selected object in metres. |
| Top right, beside the right column | The view widget: the X, Y and Z axes as the camera sees them. Click an end to turn the view to look from the right, left, top, bottom, front or back; the turn takes a fifth of a second. |

### Tooltips

Hover an icon button, or focus it with the keyboard, to see what it is. On the left rail the tooltip opens to the right of the rail with the tool name, its key as key caps (from the keymap in force, so a changed shortcut shows at once) and one line on what it does. It waits 300 ms on the first hover, shows at once when you move to the next button or focus one with the keyboard, and hides on press, Escape, scroll and when the pointer leaves. Other icon buttons show their name, below the button. Under reduced motion it fades without moving. The button keeps its accessible name and points at the open tooltip with `aria-describedby`.

## Workspace tabs

Below the compact width (820 px), the active tab keeps its icon and label while the others show their icons so they all fit.

### Edit the workspaces

A workspace is a name, a base kind (Build, Look, Animate or Export, which decides the panels and tools) and what it remembers: the viewport shading, the inspector tab you last picked in it and whether mesh edit mode opens with it. The defaults: **Layout** (Build, Solid), **Modeling** (Build, Solid, mesh edit mode entered on open when something is selected), **Shading** (Look, Material), **Animation** (Animate, Rendered) and **Rendering** (Export, locked to Rendered). **+** at the end of the tabs adds a default workspace or a copy of the open one. Double-click a tab (or press **F2**) to rename it in place (**Enter** keeps, **Esc** drops), drag a tab (or press **Alt+Arrow**) to reorder, and right-click (or the Menu key) for Rename, Duplicate, Delete (never the last one) and Reset to defaults. **Ctrl+PageUp** and **Ctrl+PageDown** cycle the workspaces. The set is kept in the browser's storage across launches, never in the scene recipe; a tab saved as build, look, animate or export opens Layout, Shading, Animation or Rendering.

### Dock cards and the left column

A second dock column sits against the left edge and holds no card until a host adds one, so it takes no width. `studio.addDockCard({ id, title, icon, element, side: 'left' })` puts the DOM node `element` in a card that looks like the Scene and Properties cards (icon and title, a minimize button) and returns `{ element, remove() }`; `side: 'right'` joins the right column. Docked, the column resizes by its inner edge (arrow keys step it, a double click resets it) and its width is remembered. Floating, the cards lie over the viewport beside the tool strip.

| Workspace | Icon | Panels | Left-rail tools and docks |
| --- | --- | --- | --- |
| **Build** | Cube (`node`) | **Object**, **Modifiers** | Select, Move, Rotate, Scale, Snap + target, Mesh edit mode (**Tab**, with Vertex/Edge/Face, Proportional editing and Mesh tools), Add, Undo, Redo, Grid, See-through (**Alt+Z**), Panels; Scene card shown |
| **Look** | Droplet (`material`) | **Looks**, stack (wrench), **Look** | Select, Move, Snap + target, Add, Undo, Redo, Grid, Panels; Scene card shown |
| **Animate** | Play (`play`) | **Camera**, **Object** | Select, Move, Rotate, Scale, Snap + target, Add, Undo, Redo, Grid, Panels; Scene card and bottom Timeline shown |
| **Export** | Export tray (`export`) | **Export** | Undo, Redo, Grid (locked), Panels; Scene card and Timeline hidden, viewport locked to the saved shot |

- **The viewport shading follows the tab, and you can change it.** Four round buttons at the top right of the viewport, left of the axis widget, pick what the viewport draws: Wireframe (the Solid backdrop and grid with no surface drawn, only the polygon edges as thin dark lines, the back ones too, and the selected object's edges in orange), Solid (one matte grey clay for every object under the studio light: no cast shadows, fog, effects or post passes), Material (the scene's own materials under the same studio light, without shadows, fog, effects and post passes) and Rendered (the scene's full look). Each workspace opens in the mode it remembers: Layout and Modeling in Solid, Shading in Material, Animation in Rendered. Export draws the saved shot, stays Rendered and hides the buttons. A pick shows in the buttons and is read out to a screen reader, with no pop-up notice. **Z** opens the same four modes as a pie at the pointer and **Shift+Z** flips Wireframe (see Keys). A choice is kept for that workspace across launches. It is a display choice only: it changes nothing in the recipe, is not undoable, and a saved still always draws the scene's own look. Wireframe loads its drawing code the first time it is picked and shows no edges until then. In a straight side view (the front, back, left or right view) the standing grid is drawn over the whole screen, the floor included. A scene with no saved tab opens in Build.
- **The output frame shows what the picture holds.** The viewport draws the scene's output size (Render ▸ Output) as a frame of that shape, centred with room around it, and dims the world outside it: the view widens so the whole frame fits, at any viewport size, for a field of view, a focal length, an orthographic camera and a lens shift alike. What sits inside the frame is what Save PNG and a render write, edge to edge, since a still is drawn at the output size without the frame. The frame button in the rail's lower group (and **Output frame** in Settings ▸ Viewport) shows or hides it outside Export, and the choice is kept (`frameGuideVisible`, off by default); hidden, the view fills the viewport at its own shape as before. It is a view setting only: the recipe and its field of view do not change, and framing the selection fits it inside the frame.
- **Motion trail.** View ▸ Motion trail (off until you turn it on, and remembered) draws, in the Animation workspace, the path the selected part travels in the scene: a thin line, a small dot on every translation key and a larger dot where the part is at the playhead, so arcs and spacing show without scrubbing. The path is read from the same motion that plays, so a parent, easing and a muted channel count as they do in playback; a part with fewer than two live translation keys shows nothing. It is a viewport aid: it is not saved in the scene, is not an undo step and does not appear in a render or an export.
- **Mesh editing lives in Build.** Pressing **Tab** on a shape or mesh brings **Build** forward if you were in **Look** or **Animate**, and switching away from **Build** leaves mesh edit mode.
- **No empty panels.** When nothing (or an incompatible item) is selected, **Object** asks you to select an object in the viewport or Scene list, the Modifiers tab shows a dashed slot that asks you to select a shape or a mesh (the Add Modifier menu appears once an object is selected). **Render**, **Looks**, **World**, **Effects**, **Camera** and **Export** always hold scene-level controls.
- **Restored with the scene.** Switching workspace or inspector tabs saves that choice per scene (and inside unsaved drafts) in `localStorage` without modifying the scene recipe or undo stack, and reopening the scene or restoring a draft brings that tab back. A scene opened for the first time uses **Settings ▸ Interface ▸ Open in**.

The ground carries a grid that covers the floor far out, with the X axis in red and the Z axis in blue. Up close it has one line per metre; as you zoom out the step grows tenfold (10 m, 100 m) and as you zoom in it shrinks (10 cm), and the readout at the bottom left names the step. Every tenth line is stronger, and the lines thin and fade with distance instead of crowding the far floor. The grid is a working aid: it is not part of the recipe and stays out of PNG, GLB and pack exports. `studio.setGridVisible(false)` hides it from code. Front, Back, Right and Left first centre the selection (or the whole scene), then turn to look straight along the axis, keeping the distance unless the object would not fit. Looking straight along X or Z, the grid stands up behind what you look at, facing you, with the floor axis across it at ground level: red X in Front and Back, blue Z in Right and Left. Every line is centred on the edge it marks, so the edges of a block sit exactly on the grid.

The floor of the viewport reaches the horizon however far you zoom out (up to 400 m from the target), and the viewport keeps drawing the scene beyond the `far` of the scene camera. A PNG export still uses the scene camera as it is saved. The viewport leaves its own floor out when the recipe sets `environment.ground` to false or one of its parts already forms the floor, as the MCP preview does.

The selected object gets an outline that follows its shape: it goes in between the points of a star and around each letter of a text. An object with more than 8,000 triangles (a scan) is outlined the same way from a mask the graphics card draws, so a ship's masts show and no polygon cuts across it, even when part of it is behind the camera; without WebGL2 it gets the outline around its hull. Docked, drag the inner edge of the right column to make it wider or narrower (240 to 520 px), and drag the gap between the two cards to give the Scene card more or less of the column. Push the edge 80 px past the narrowest width and the column folds to a 40 px strip of small icons with no box round them: the Scene icon over the Properties tab icons. Minimizing both Scene and Properties (and History, when it shows) folds the column the same way, since it would hold only their title rows. A press on any icon opens the column again (the Scene icon on the Scene card, a tab icon on that tab), as does pulling the strip's edge out by 80 px or a double click on it; the column opens at the width it had, with the cards that folded it open again, and a fold made with the edge is kept between visits (`panelRailed`). There is no fold button: the edge and the cards do it. The left column folds the same way to one icon per card, from its edge or once every card in it is minimized (`leftPanelRailed`); both strips draw their icons at the same size and colour. Floating and compact layouts have no fold. Floating, each card is its own window: drag its left edge to change only its width, and its bottom edge to change only its height, and the other card keeps its size (the Properties card just moves when the Scene card above it grows). Hold Ctrl (Meta on a Mac) while dragging a width edge to resize both cards together, or while dragging the Scene card's bottom edge to take height from the Properties card as the docked split does; docking the panels again also gives one shared column. The grips show only under the pointer or the keyboard, take the arrow keys (Ctrl for both cards), and a double click puts that card back to its automatic size (with Ctrl, both cards in that direction). The view widget stands at the top right of the viewport, left of the column and level with the Scene card, so it moves with the card as it is resized. The arrow in the head of each card folds that card down to its head. Studio keeps these sizes and folded cards in the browser (`sceneWidth`, `propertiesWidth`, `sceneHeight` and `propertiesHeight` for floating cards, `panelWidth` and `sceneShare` for the docked column; a size of 0 means automatic). The bar, the rail and the column sit on the edges of the window by default, so nothing covers the scene: the viewport is the room they leave and the scene is drawn at that size, with its proportions true. Turn on **Floating panels** in Settings to let the scene fill the window with the panels over it. Below 820 px wide the two cards start closed so the scene keeps the screen; the right panel button on the rail opens them. Below the grid and see-through buttons, the rail has a left panel button and a right panel button: each shows or hides its own side, and a button with nothing to open is not shown. The agent card of a host that adds one opens from its own card head and the View menu, not the rail. The Properties card is titled after the tab it shows (Render, Looks, World, Effects, Object, Modifiers, Camera, Material, or Export while exporting), and scrolls down only: its rows fit the panel width, and a row of chips wraps to a second line before it would cut a name.

When the browser drops the WebGL context, Studio pauses the picture, shows a notice over the viewport and draws again by itself when the context returns, with the scene, selection and camera untouched; the notice offers **Reload** if the context has not returned after a few seconds. A frame that throws is handled the same way: the notice names the error and the next change to the view tries again.

## Move, rotate and scale

Each tool has its own handle shape, so the shape says what a drag will do: arrows move, rings turn, squares scale. A handle does not have to be hit exactly: a press within about 11 pixels of an axis or ring, or 16 pixels of its tip, takes it. The handles follow the object, not the camera: the three axes are the object's own X, Y and Z, so a turned object moves along the way it faces. The handles have no border at rest; the one under the pointer grows thicker and brighter and gets a pale border, so you see what a press will grab. An axis that points almost at the camera is drawn longer, so it never shrinks to a stub you cannot catch.

- **Move** drags the object exactly as far as the pointer travels along the axis. Turn snapping on to move in steps (0.25 m unless you change it in Settings). While you drag, a dashed outline stays where the object was and a dashed line runs from there to where it is now; scale and rotate drags keep the outline too. The dashed lines are pale with a dark border, so they show over a pale object and over the dark ground. A new object lands on the ground beside the ones already there, not inside them.
- **Rotate** turns the object by the angle the pointer sweeps on the ring. With snapping on it turns in steps (15 degrees unless you change it in Settings). While you drag, the other two rings leave, a dashed spoke stays where the drag began, a solid spoke follows the object, and a faint wedge between them fills the angle turned so far. A turn can go past half a circle and keeps counting.
- **Scale** on an axis handle scales by how far you pull it: twice the distance doubles that axis. The centre handle scales all three. With snapping on the factor moves in steps of 0.1.

**Orientation** picks the axes the Move and Rotate handles follow. **Local**, the default, puts them on the selected object's own axes, so a turned crate moves along its own length. **Global** puts them on the world's axes, so X is always the same direction on screen, and a turn goes about the world axis even under a turned parent. Scale keeps to the object's own axes in both, since a size is stored along them. The button at the start of the transform bar shows the current one by icon (a globe for Global, a box for Local) and name, and opens the two choices under the bar. The choice is kept between visits like the other preferences (`transformOrientation`).

**Pivot** picks the point that Rotate and Scale turn or grow a selection of two or more parts around, so the parts move as well as turn. **Active part**, the default, is the point the handles have always stood at: the last part you picked. **Selection centre** is the middle of the box around everything selected, **Average of origins** is the mean of the parts' origins and **Each part's origin** turns every part in place. The handles stand on the pivot and stay there for the whole drag, and one drag is one undo step. The result is saved as the parts' ordinary translation, rotation and scale, so nothing new is stored in the scene. A part under an unselected parent is carried about the pivot in world space. The button after Orientation shows the choice and opens the list; it is kept between visits (`transformPivot`). Edit mode keeps the selection centre of the vertices, edges or faces.

### Snapping

Snapping is a state, not a tool. The **magnet** on the transform bar turns it on and off; it is filled and tinted while snapping is on. The chevron beside it points down and opens a panel under the bar with the targets: **Increment**, **Vertex**, **Edge**, **Edge centre**, **Face** and **Face centre**. One target is active at a time. Picking a target also turns snapping on. Shift+Tab does the same as the magnet while the page has the keyboard, and while the canvas has it and the pointer is over the viewport (keys go to the area under the pointer); with the canvas focused and the pointer elsewhere, and with any other control focused, Shift+Tab stays the browser's way back, and holding **Ctrl** during a drag or a G, R or S move flips snapping for that move, live, in both directions: snapping on and Ctrl held moves freely, snapping off and Ctrl held snaps. The switch and the target are kept between visits like the other preferences, and **Settings ▸ Reset** puts them back to off and Increment. Move, rotate and scale obey the one state, by handle and by key.

- **Increment** puts a move on the step of Settings (0.25 m by default). A move along an axis steps the distance travelled from where it began; a move in a plane or the free move of the centre handle puts the position itself on the grid. A turn lands on the angle of Settings (15 degrees by default) and a scale on steps of 0.1 times the size it began at. Rotate and scale use these steps whatever the target is.
- **Vertex** lands the moved object on a vertex of another object. Move the pointer within 12 pixels of one and a ring marks it; the vertex of the moved object nearest to it lands there. It works on the free move (the centre handle, or G with no axis key). The cost is capped hard: of a scene with more than 512 parts, 512 picked evenly are ranked by how near their centre (guessed from 8 of their vertices) is to the pointer; the 48 nearest are searched, and 20,000 vertices in all are projected, shared evenly between those parts and taken evenly within each. The moved object tries at most 512 of its vertices in all, shared evenly between its parts. A heavy scene stays responsive, and on a very dense mesh a vertex between the sampled ones is not found.
- **Edge centre** and **Face centre** work like Vertex but land on the middle of an edge or the middle of a whole flat face (a box side is one face, and the diagonal that splits it into triangles is skipped). A ring marks the point within 12 pixels of the pointer. The search lives in `src/snap-targets.js`, which also answers for a point or a pointer ray over a spatial grid and holds the pivot helpers (median, bounds centre, active, individual, cursor) that rotate or scale several parts about one point. Studio's Pivot button (see Orientation above) uses the median, bounds centre, active and individual pivots; the cursor pivot is not offered because Studio has no 3D cursor.
- **Face** drops the moved object on the surface under the pointer, resting on it along the surface normal. It works on the free move too. The old Snap tool is gone from Studio, and this target is where its behaviour lives: a drag with the Face target on drops the object on the surface the way that tool's click did. The controller still exports `snapSelectedToAt(pixelX, pixelY)` as API, a one-shot placement of the selection that is one undo step; Studio's own interface no longer calls it.

When nothing is in reach (no vertex within 12 pixels, no surface under the pointer) the move stays free. With several objects selected they move, rotate and scale together around the chosen pivot (the active object's, unless the Pivot button says otherwise) as one undo step: the active object is the one that snaps, and selected roots whose parent is not selected keep their offsets, orbit or scale around that pivot. A non-uniform scale of a part turned off the handle axis is approximated per axis, with no shear. In edit mode a move of vertices, edges or faces obeys the same toggle and targets: Increment steps the move, Vertex lands a picked vertex on another vertex of the mesh or of another object, and Face places the selection on a surface under the pointer (another object or an unmoved face of the mesh).

Shift no longer does anything during a drag: it used to snap to a step, which is now what the magnet does.

One drag is one undo step, and undo leaves the viewport camera where you put it. Undo and redo of an edit, of adding or duplicating an object, and of deleting one change the scene already built instead of building it again, so a large scene stays responsive. That holds for putting a deleted object back into the middle of the list and for undoing a lens change too.

## Variants

When an agent tries several versions of your scene, Studio shows them as a row of small labelled pictures at the bottom of the viewport, centred in the free strip between the tool rail and the edge, 12 px clear of each and above the readout or the editor drawer where it reaches over them. With more variants than the strip holds, the row scrolls sideways and fades at an edge that has more cards past it. With no variants the row is not there.

- Click a picture (or press Enter on it) to look at that variant: its picture is drawn over the viewport canvas and under the toolbars, shading buttons, view gizmo, readout and tool rail, which stay usable. A line by the row names the variant shown and says how to leave. Your scene, its history and the undo stack stay as they are. Click it again or press Escape, with focus anywhere in Studio, to go back. Focus stays on the picture you used. While a variant is shown the viewport is locked like the Export workspace (no selection outline or handles, no picks, drags, edit keys or orbit), and the same selection and tool are back when you leave.
- Keep takes the variant as your scene in one undo step, and Undo brings the old scene back. Keeping one drops the others.
- Discard hides a variant on this page only. The agent still holds it, so it comes back if the agent changes it.
- Keep is off, with the reason "made from an older version of the scene", for a variant whose base scene is not the scene this page holds. Studio compares the variant's `baseKey` (the agent's text of the scene the variant was forked from) with the same text of its own scene (`JSON.stringify(controller.exportRecipe())`), so an edit in Studio, another kept variant or an agent edit turns Keep off at once. If a variant's recipe cannot be loaded, Keep shows a message and changes nothing.

The agent lists variants through a `<scene file>.branches.json` file that `crucible agent` writes next to the scene (at most 8, removed when none are left). `crucible agent` writes it again after every fork, keep, dispose and every edit that changes the scene, so `stale` and `baseKey` stay current. A host that shows the scene reads it with the scene (`createStudioAgentBridge` hands `branches`, each with its `baseKey`, to `onSceneUpdated`) and passes the list to the page by dispatching `crucible-studio-variants` on the Studio root with `detail.variants` (`{ name, recipe, stale, baseKey }` each). That host wiring lives outside this repository; Crucible ships the file, the bridge and the page side. A page without such a host never receives variants, so it never shows the tray.

## Measure

The ruler button on the left rail turns on Measure. Pick what to measure from the box at the foot of the viewport, then click in the viewport; the line and its value stay over the scene, follow the camera and never become part of it. Nothing you measure is saved, undone, rendered or exported.

- **Distance**: click two points on surfaces. A click within about 12 pixels of a corner snaps to it. Shift+click an object instead of a point to measure to the whole object: the label then gives the gap between the surfaces and the distance between the centres, the same numbers as `scene_inspect` with `measure`.
- **Angle**: click the end of the first arm, the corner, then the end of the second arm. The label shows degrees at the corner.
- **Thickness**: click a surface. A ray goes into the object, against the surface normal, to the next surface of the same part and the label shows that distance. A single sheet with nothing behind the click reads "No opposite wall".

Lengths use the scene's working unit (`output.units`, metres when none is set). Escape (with focus in Studio) clears the measurement; Escape again, or choosing another tool, turns Measure off. A left drag with Measure on does not orbit; use the middle button or the wheel.

## Pen

The pen button on the left rail (or **Shift+P**) draws a curve point by point. Click to place a corner point. Press, drag and release to place a smooth point: its two handles mirror the drag, in a plane at the height of the point. A point lands on the surface under the pointer when there is one, otherwise on the ground at the height of the first point. With snapping on (the magnet, or Ctrl held to flip it), points land on the snap step.

While you draw, the curve so far is a solid line and a dashed line runs from the last point to the pointer. The hint at the foot of the viewport names the next action.

- **Enter**, a **double click**, a click on the last point or the **Finish** button ends an open curve.
- A click on the first point closes the curve (three points or more).
- **Backspace** removes the last point. **Esc** or **Cancel** drops the whole curve.
- Fewer than two points adds nothing.

Finishing adds one `curve` part to the recipe, one undo step named "Draw a curve", selects it, and switches to Move so you can place it. The part stands at the first point, so the move handle sits on the curve. Undo removes it, and redo brings back the same recipe. A left drag with the Pen on does not orbit; use the middle button or the wheel.

### Edit a curve

Select a curve part, turn the Pen on and press **Edit curve** (the Pen bar shows it while nothing is being drawn). The curve's points and their two handles show over the part: points are filled dots, handles are open dots on a line. Everything you do is one undo step, saved in the same form the Pen writes, so a saved scene reopens with the same curve.

- **Drag a point** and its handles move with it. **Drag a handle** and the opposite handle turns to stay on the same line and keeps its length, so the point stays smooth. Hold **Alt** while dragging a handle to leave the other one alone (a corner). Hold **Alt** while dragging a corner point to pull out its two handles.
- **Click the curve** between two points to add a point there. The new point sits on the curve and its neighbours get shorter handles, so the shape does not change. It is selected, so you can drag it at once.
- **Click a point** to select it, then press **Delete** or **Backspace** (or **Delete point**) to remove it. A curve keeps at least two points (three when closed); the status line says why a delete did nothing.
- **Closed** toggles the curve open or closed (three points or more to close).
- **Esc** during a drag drops it and changes nothing. The next **Esc**, or **Done**, leaves the editor, keeps every edit and stays in the Pen; one more **Esc** turns the Pen off. A click on empty space only clears the selected point: the part stays selected and the editor stays open.
- A drag keeps the spot you grabbed under the pointer, the part follows it while you drag (a curve too heavy to rebuild every frame shows the old shape faint beside the new one instead), and a drag that ends within a few pixels of where it began stores nothing.

A drag shows its result as lines and dots while you move and changes the part when you let go. Points move on the horizontal plane through the point you grabbed, the plane the Pen draws on, so a point never leaves its height; to change a height, move the part or draw again. Snapping follows the same rule as the Pen (the magnet, or Ctrl to flip it). A part inside a parent says to clear the parent first, a curve built from splines is not edited, and a curve shared by several parts gets its own copy for the edited part.

## Print check

The Print check tab says whether the selected mesh can be printed as it stands. Press Check: the tab lists each failing check with its count and measured value, or shows Ready to print when all pass. It uses the same check as `mesh_inspect` with `print` ([docs/mesh.md](mesh.md#check-a-model-before-you-print-it)): the surface is closed (with the number of open edges), walls are at least the minimum wall thick, no face overhangs more than 45 degrees, and the model fits the bed when you give one. Minimum wall (0.8 mm by default, the same in every unit) and the bed width, depth and height are typed in the scene unit; leave the bed empty to skip it. The mesh is judged as posed. Choosing a failing row selects the part and flies the viewport to the first triangle the check names; Studio has no highlight for a triangle list outside Edit mode, so the triangle itself is not marked. The tab is in Build only: Export locks the outliner and shows the saved shot, so choosing a row would show nothing there. The Check button names the object it will measure ("Check Part"); a group is measured through its mesh children together, and with several objects selected the tab says it checks the active one. Changing the selection or editing the mesh clears the list. The check runs on the main thread after the busy state paints, so a mesh of a few hundred thousand triangles holds the page for about two seconds.

## Face rule

Pick faces in Edit mode and the Face rule tab turns them into a rule the agent can reuse. Press **Describe for the agent** and the tab shows a plain sentence such as "the 12 faces facing up" or "the 8 faces inside the box x 0 to 2, y 0 to 0, z 0 to 4", the rule itself, and whether it is exact. A face number changes the moment the mesh is rebuilt, but a rule such as "faces facing up" still finds the same region, so a request like "paint this part red" or "bevel these faces" keeps its meaning.

The tab tries the simplest rule first: all faces, a tag, a material slot, a face set, a direction (snapped to an axis when close), a box in object space, the connected part that holds the pick, then any two of those joined with `and`. It keeps the first one that selects exactly the picked faces. When none does, it shows the closest rule with how many of the picked faces it finds (recall) and how much of what it selects is picked (precision), and keeps the explicit face numbers as a fragile fallback. It never passes off an approximation as exact.

The status line says "Exact, and holds when the mesh is rebuilt" only when the rule also selects the same region (same area and centre) on a copy of the mesh subdivided once, which is checked for meshes up to 20,000 faces. Otherwise it says "Exact on this mesh; may drift after a rebuild". Box numbers are in the part's own space. **Show rule** opens the rule JSON.

**Attach to next message** puts the rule on the next message to the agent: the Studio agent chat sends the person's words followed by a text block with the part, the sentence, the rule for a `select` field and how far to trust it, shows that text in the conversation, and clears the chip when it sends. A chip with a remove button shows what is attached. A host that shows its own chat gets the same item (`{ kind: 'faces', id, label, rule, exact, robust }`) through `addToChat`. **Copy rule** copies the sentence and the rule. Describing and attaching change nothing in the recipe and add no undo step. The same logic is the library function `describeFaceSelection(mesh, faceIndices)` in `src/mesh-describe-selection.js`. The tab is in Build only.

## Mesh problems

The Mesh problems tab shows where the selected mesh is broken. It lists one row per kind of problem the mesh check finds, such as edges shared by three or more faces, open edges, flipped faces, faces with no area and loose vertices, each with its count. A mesh with none shows one line saying so. Click a row to enter Edit mode on the mesh and select the faces of that problem (the vertices, for loose vertices), so the highlight shows where it is; it is the same selection as the `{ "problem": code }` rule in [Select by problem](mesh.md#select-by-problem). A problem that only reports a sample, such as thin walls, shows its count as plain text because a selection would miss some of it. The check runs while the tab is open, a moment after the mesh stops changing, so an edit or an undo refreshes the list and a large mesh never holds up a selection change. The tab is in Build only.

## Check a mesh in the viewport

Four View menu toggles draw what a person needs to see before export on the selected mesh. All are off by default and kept in the browser.

- **Face orientation** tints a face green when its front is outside and red when its front is inside, so a flipped face or an inside-out part shows at once, also from outside. A face is inside when its part has negative volume or its winding disagrees with its neighbours.
- **Normals** draws a line from the centre of each face along its normal. **Normal length** in the View menu cycles short, medium and long: 4, 8 and 16 percent of the mesh's bounding diagonal, never shorter than 10 pixels on screen.
- **Mesh statistics** shows vertices, edges and faces (triangles, quads, other) for the object and, in Edit mode, for the selection, then the problem counts of the mesh check with a check or warning icon.
- **Seams and sharp edges** draws marked edges in two colours, with a legend line in the readout. Sharp includes the edges where shading is split, which is how a flat shaded mesh reads. When every edge is sharp the overlay draws none of them and the readout says "Sharp: all edges (flat shaded)".

The overlays are drawn over the picture and do not hide behind other parts. They draw only faces whose outer side faces the camera, and an edge only when one of its faces does or it lies on the border of the mesh.

The overlays draw at most 2,500 faces, 2,500 normals and 6,000 marked edges per kind. Past that they draw a sample (inward faces first) and the readout says how many of how many. The polygon mesh, face orientation and the problem check wait for the mesh to rest for 150 ms and run outside the frame, so a drag in Edit mode hides the geometry overlays until it stops.

## Scene unit

The Scene unit row in the Render tab sets `output.units` (metres, centimetres, millimetres, feet or inches) as one undo step. Size readouts, drag labels, number fields, Measure and the Print check then use it. Auto (the first choice) removes the scene's unit, so it follows the unit in Settings; the row names it, for example Auto (cm).

## Type a size

Select one object and the node panel shows **Size** under Scale: Width, Height and Depth, in the unit set under Settings (millimetres, centimetres, metres, feet or inches). Type a length such as `120` and press Enter, or leave the field, and the object is sized to it; the change is one undo step called Resize. The numbers are the size the object measures along its own axes in the scene, so a turned part under a stretched parent still reads and comes out the size you typed. A plain number uses the shown unit and a suffix such as `0.05 m` or `2 in` wins; a single comma works as the decimal mark (`12,5 mm`). Hover **Size** to read that the three numbers run along the object's own X, Y and Z. Escape puts the shown number back and makes no step. A size that would round to 0 shows its first digits instead, and a size outside 1 micrometre to 1000 km is refused with the range in your unit.

The link button beside **Size** keeps proportions: with it on, the other two axes grow or shrink by the same factor as the one you typed. A flat part with no extent along an axis, an object with relations (connect, attach and the rest) and an object a motion track moves are refused with a message under the row that says why and what to do (the field is marked invalid until your next edit), and the scene stays as it was. Pressing the lock with a number half typed switches the lock first, and the number then applies with the new setting. The rows are hidden for a group and while several objects or none are selected. In code, `controller.applyImportOperations([{ type: "set-dimensions", node, width, keepProportions }])` does the same sizing as the agent operation, in metres.

## Apply transforms and set the origin

Stretch a cube to a plank and its **Scale** reads 2, 0.5, 3. Ctrl+A (or **Apply…** in the right-click menu) opens the Apply menu: **Location**, **Rotation**, **Scale** or **All transforms**. The object looks the same and the chosen rows read 0, no turn and 1, so a mirror, bevel or array added later works on the real size. **Set origin…** in the same menu moves the point the object turns and scales about: **Origin to geometry** puts it in the middle of the bounds, **Origin to bottom centre** under the object, and, in edit mode with something picked, **Origin to selection** at the middle of the picked vertices. After the move, a turn swings the object about the new point and nothing moves on screen; objects parented to it stay where they are. Each choice is one undo step.

Apply turns a basic shape (box, sphere, cylinder and the rest) into a mesh, so its shape settings are gone until you undo, and Studio says so. A geometry that other objects use is copied for the selected object only, so the others keep theirs. Studio refuses, and says what to do, for an object that has children (apply them first), a mesh with modifiers (apply or remove them), text, an imported file, an object a motion track moves, and a mesh whose edit log is full. Rotation alone is refused on an object stretched unevenly, because it would shear: apply Scale as well. The bottom is the lowest point of the bounds in the object's own space, not in the world. In code, `controller.applyImportOperations([{ type: 'apply-transform', node, parts }])` and `{ type: 'set-origin', node, to }` do the same.

## Edit a mesh

The form of each Studio feature (tool, toggle, mode, operator, modifier, setting or panel) and the reason for it are listed in [Studio interaction forms](https://github.com/codepawl/crucible/blob/main/docs/studio-interaction-forms.md).

Select an object and press **Tab**. A shape from the Add menu's Mesh group (plane, box, circle, sphere, icosphere, cylinder, cone, torus) turns into a mesh on the spot and edit mode starts, with no question asked; an object that is a mesh already just enters. Its cage appears over the picture: the polygon edges in pale lines, quieter on the far side of the mesh, with the vertices as dots in vertex mode. A group of three buttons joins the rail in the accent colour while you edit: vertex, edge or face, on **1**, **2** and **3**, with a button below them that leaves edit mode. The readout line at the bottom names the mode, and what you picked is drawn in the accent colour over the handles. Click picks the nearest vertex or edge or the face under the pointer; **Shift + click** adds or removes one; a click on nothing clears the selection. The move handles stand at the centre of the selection and work as they do for an object: drag an arrow or a square to move what you picked. They leave the pick in view: the centre dot gives way to a thin ring around the pick (drag it to move on the screen plane, as the dot did; a click inside it still picks), each arrow moves out whole, keeping its length, by the pick's reach on screen plus 12 pixels, and each plane square slides outward with its arrows. The ring and the arrows stop moving out at 100 pixels, so on a face larger than that they overlap the face. A plane square seen almost edge on, thinner than 4 pixels, is not drawn or grabbed. The arrow tips win over a square that lies over them. **Esc** during a drag puts it back; with nothing selected, **Esc** or **Tab** leaves edit mode.

In edit mode **X**, **Delete** or **Backspace** opens the Delete menu, with Dissolve Vertices, Dissolve Edges and Dissolve Faces. Each acts on what you picked in any mode: edges between picked vertices, the edges around a picked face, the faces whose every corner is picked. Dissolve Edges also removes the vertices it leaves with two edges, so dissolving a loop leaves clean quads. **M** opens the Merge menu: At Center, At First, At Last and Collapse. At First and At Last keep the vertex you picked first or last, so they work in vertex mode only; Collapse joins each connected group of picked vertices at its own centre. There is no At Cursor, because Studio has no 3D cursor. **F** makes a face from three or more picked vertices (or the vertices of picked edges, closing an open boundary loop with outward winding), or splits a shared face with an edge between two non-adjacent vertices. Right click in the viewport or click the **Mesh tools** button at the foot of the edit mode group to open the Mesh tools menu with **Bevel** (`Ctrl+B`), **Loop cut** (`Ctrl+R`), **Make face / edge** (`F`), **Fill** (closes the selected loop, or all open boundaries when nothing is picked), **Grid fill** (fills an even-sided boundary loop with a quad grid), **Bridge edge loops** (joins two selected open loops with quads), **Subdivide** (splits the selected edges and quads) and **Symmetrize…** (cuts along an axis plane and mirrors the kept side). Each choice is one edit-log entry and one undo step, and the pick is cleared afterwards because the vertex numbers change. **Select by…** at the foot of the Mesh tools menu opens one row per selection rule of the library, in the order you would look for them: problems (non-manifold and open edges, flipped and empty faces, loose vertices, folded edges, bent and skewed quads), direction (facing up, down, +X, -X, +Z, -Z; edges along X, Y or Z), shape (sharp edges, the boundary of the selection), similar (by normal, area, sides, length, bend or valence), loops and rings of the selected edges, linked, grow and shrink, and pattern (every 2nd, half at random, mirror across an axis). A row runs in the current vertex, edge or face mode and replaces the selection; hold **Shift** to add to it. A row that does not fit the mode, or that starts from a selection you have not made, is dimmed and its tooltip says why. The status line reports the result, for example "12 edges selected". The rules use the library tolerances (10 degrees for a direction, 30 degrees for a sharp edge); there is no panel yet that reopens the options of the last action. Selecting is not an edit, so it adds nothing to the undo history, like every other pick.

A mesh is the shape of the edit log in the recipe (`type: "mesh"`, a `base` shape and `edits`), so what you do is written there, and undo, redo, save and agents all see it. One drag is one entry of the log: a `translate` of faces when what you moved is exactly some faces, else a `set_position` of the picked vertices. With proportional editing on, the same drag is a `translate` with a `falloff` (below). Moves are in the object's own space, so a turned or stretched object moves the way its mesh does. While you drag, the surface follows the pointer for a mesh that Studio can rewrite in place (no skin, shape keys or level-of-detail set); the edit is written when you let go.

The conversion keeps the object where it is, its size, material, name, parent, children and animation. A box and a cylinder lose their small bevel on the way, so their edges turn sharp and the cage is the plain shape: a box is 6 faces (1,482 with the bevel), a cylinder 96 (672). The other shapes keep every segment they had: plane 64 faces, circle 37, sphere 864, icosphere 320, cone 72, torus 1,344 (the Add menu's torus, 56 by 24 segments; a torus in a recipe with no segments given has 48 by 48, 2,304 faces). The conversion is one undo step that gives the shape back and leaves edit mode; redo makes the mesh again.

Not there yet, and said so on screen when you reach it:

- Text, a light, a group or an imported file has no mesh to edit, and the message says what it is and what to do instead.
- A mesh holds at most 64 edits, and a move, a dissolve or a merge needs one. At the limit Studio refuses it before it starts.
- A move of more than 19 vertices that are not whole faces cannot be written yet; pick whole faces, or fewer vertices.
- A mesh with a modifier stack enters edit mode on its base cage (the mesh before the stack runs): selection, moves, extrude, inset, dissolve, merge and the other cage edits append to the pre-modifier edit log while the modifier stack updates live on preview and commit.
- A mesh of more than 8,000 cage triangles draws only the picked elements, with a notice.
- **Alt+A** selects none and **Ctrl+I** inverts the selection, in the mode you are in (vertices, edges or faces); the object stays selected. Inverting nothing selects everything of that mode. Like a pick, neither is an undo step.
- **Alt+click** selects a loop: in edge mode (or vertex mode) the loop of edges through the edge nearest the pointer, in face mode the band of faces that crosses the face edge nearest the pointer. **Ctrl+Alt+click** selects the ring of edges, or in face mode the band across the next edge round the face. **Shift** with either adds to the selection. A loop goes straight on through a vertex with four edges and four quads around it, and stops at a corner where 3 or 5 or more edges meet, at the border of the mesh and at a triangle or a larger polygon. A ring crosses quads only. In keymap presets that orbit the view with Alt and the left button, Alt+click and Ctrl+Alt+click orbit instead, so loop and ring selection is not reachable by click there.
- **L** selects everything joined to the element under the pointer, and **Ctrl+L** everything joined to the selection; parts that share a vertex count as joined.
- **]** grows the selection by one step and **[** shrinks it by one, in the mode you are in: vertices step along edges, edges and faces step to the ones that share a vertex. **Ctrl+Numpad +** and **Ctrl+Numpad -** do the same. The brackets come first because Ctrl with plus or minus zooms the page and a laptop has no numpad.
- **C** starts circle select. A circle follows the pointer: drag with the left button to select what it passes over, drag with the middle button (or hold **Shift**) to deselect, turn the wheel to make the circle bigger or smaller (4 to 400 pixels, 25 to start; one step per 100 pixels of wheel travel, so a trackpad swipe and a mouse wheel resize alike), and press **Esc** or right click to stop. Switching to another window or tab stops it too. In vertex mode it takes the vertices inside the circle, in edge mode the edges it touches, in face mode the faces it overlaps. Only what faces the camera is taken. The circle keeps its size until you change it.
- **B** starts box select: drag one rectangle with the left button and everything of the mode that lies wholly inside it is selected (**Shift** adds to the selection instead of replacing it). The key is spent after one rectangle, and **Esc** drops it.
- **Alt+Z** turns **see-through** on or off, and so does the button in the rail's lower group (filled while it is on). It works in the modeling views and follows the shading: in Solid it draws every surface at half strength, so objects behind show through, and a click picks the nearest surface and a click again on the same spot picks the next one behind it. Wireframe is always see-through. Material and Rendered show the surfaces as they will look, so there the button looks unavailable and does nothing, and the setting comes back when you return to Solid. In edit mode, while it is on, the surface of the object you edit is drawn faint, the far side of the cage is drawn as strongly as the near side, and a click, the circle and a box reach the far side too: from the front, a box over a cube takes all 8 vertices instead of the 4 facing you. It is a view setting, kept while Studio is open and for the next edit session: it changes nothing in the recipe, adds no undo step, and `studio.setSeeThrough(true)` sets it from code. In face mode a click takes the face whose centre is nearest the pointer among those drawn under it.
- **O** turns proportional editing on or off, from the button at the foot of the edit mode group (it lights while on). While it is on, a move also takes the vertices around the picked ones along, by a curve that fades to nothing at a radius, and a circle around the pick shows that radius. Turn the wheel while you hold a move to widen or narrow it (a factor of 1.15 a notch, from 0.01 to 100 in the mesh's own units, 0.5 to start). The button beside it opens a popover with the curve (smooth, round, root, sharp, linear or flat, each drawn) and a size slider. The move is written as one `translate` with a `falloff` of `{ radius, curve }`, the falloff a recipe or an agent writes, so an undo, a save and a replay give the same hill. A pick that is not whole faces is named by its vertices (`verts: { "vertices": [..] }`, up to 4096) because it has no face to select. In a keymap preset where O frames the object, O is proportional editing inside edit mode and S still frames.
- **E** extrudes the picked faces as one region and **I** insets them. Each is held, like a move: the faces follow the pointer while the key is down, and nothing is written yet. For an extrude the pointer sets the distance along the faces' average normal (drag along the normal's line on screen; when the normal points straight at you, drag up for outward); for an inset it sets the thickness of the rim, growing with the pointer's distance from where you pressed the key. A click or **Enter** confirms it as one `extrude_face_region` or `inset_region` entry of the mesh edit log, so one undo takes it back and a redo gives the same positions; **Esc** or a right click puts the faces back and writes nothing. An inset past what the faces hold is written at the largest thickness that works. While the tool is held the faces show the cap, the inner faces of an inset or the moved faces of an extrude; the new side faces appear when you confirm. The pick must be whole faces (in vertex or edge mode, vertices that make up whole faces, and nothing else): anything else shows a notice that says to press 3 and click the faces. Faces that form a connected band whose normals cancel out, such as the ring of side faces of a cylinder, cannot extrude as one region and say so; pick faces that face one way. A mesh holds at most 64 edits, and a tool needs one. After the edit the pick is cleared, because the numbers of the old mesh mean nothing in the new one.
- **Ctrl+B** bevels the picked edges or faces (or edges between picked vertices): moving the pointer sets the bevel width with a live mesh and cage preview, the scroll wheel or **+** / **-** adjusts the segments (`1` to `16`), a click or **Enter** confirms one `bevel` edit-log entry and one undo step, and **Esc** or a right click puts the mesh back. Boundary edges, non-manifold edges or an empty pick are refused with what to pick instead.
- **Ctrl+R** starts an interactive loop cut across quad rings: hovering picks the edge ring under the pointer and previews the cut lines, the scroll wheel or **+** / **-** adjusts the cut count (`1` to `16`), clicking locks the ring so moving the pointer slides a single cut along the ring (within `0.01` to `0.99`), a second click or **Enter** confirms one `loop_cut` edit-log entry and one undo step, and **Esc** or a right click cancels without editing.
- Rotate, scale and the other tools come next.

**P** in edit mode opens a small menu at the middle of the viewport with **Selection**: the picked faces (in vertex or edge mode, the faces whose vertices are all picked) become a new object named `<name>-part`, with the same position, size, parent and material, so nothing moves. The object keeps its other faces and stays in edit mode; with nothing picked, or every face picked, it says what to do and changes nothing. It is one undo step.

**Ctrl+J** (or **Edit ▸ Join**) joins the selected objects into the one picked last: each mesh is added to it where it stood in the scene, and the other objects go. Select two or more first (Shift or Ctrl with a click, or the Scene list). Shapes join as meshes, and objects with different materials or material slots combine into one slotted mesh preserving each face's material (up to 16 slots); a joined object that has children, motion or a physics body is refused with the reason. It is one undo step.

In edit mode, select faces and choose a material from **Face material** in the Material tab (or click a slot chip) to assign that material to the selected faces as one undo step.

**Ctrl+P** (or **Edit ▸ Parent**) makes every selected object a child of the last one picked, and **Alt+P** (or **Edit ▸ Clear parent**) moves selected children back to the scene root, each as one undo step. Dragging a row onto another row in the Scene list sets its parent, and dragging it onto empty space in the Scene list clears its parent. Setting or clearing a parent through any of these or the **Parent** dropdown keeps each object where it already stands in world space.

If another object uses the same geometry, entering edit mode gives this object a geometry of its own (the same conversion step), so the other one keeps its shape and does not move with it.

## The sculpt bar and panel

Sculpt mode keeps one row at the bottom of the viewport, about 46 px tall (6 percent of a 768 px window): the brush button, **Size**, **Strength**, **Falloff**, the **Sym** mirror toggles X, Y and Z, and **Done**. The model stays reachable under it. The row sits 12 px above the drawer tabs and never wraps; when the window is too narrow for all of it, **Falloff** and **Sym** move to a **Brush** section of the panel and the row keeps the rest.

The brush button opens a picker in five groups: Form, Surface, Deform, Mask & Refine and Paint. Arrow keys, Home and End move through the brushes, Enter picks one and Esc closes the picker and puts focus back on the button.

Everything else sits in collapsible sections at the top of the Object tab, drawn like the other rows of that tab: **Topology** (voxel size and remesh, multires level and apply, Dyntopo and its detail size, Refine with its edge length and Collapse short edges), **Mask**, **Face sets**, **Stroke** (radial symmetry, surface brush options and the stroke options and presets), **Gesture** and **Assist**. A section you fold stays folded, and leaving Sculpt mode brings back the tab you were on. What used to be called Detail is now **Surface** (the brush group) and **Detail size** (the Dyntopo field), so no two controls share a name.

## Sculpt with the Refine tool

In sculpt mode the **Refine** row of the Topology section makes the mesh finer where you point: click, or drag along the model, and long edges under the brush circle split in two. **Edge length** is the size to aim for and **Collapse short edges** also merges edges that are much shorter than that. One click or one drag is one undo step, and the recipe holds the same `detail` entries an agent writes (see the [sculpt guide](https://crucible.codepawl.com/sculpt.md)). Picking a brush turns the tool off. Mirror symmetry (X, Y, Z) applies and mirrors each spot. Radial symmetry does not apply, and the status line says so. With faces hidden (Hide Masked) Refine does nothing and asks you to show all faces first, because it would change the hidden faces. A locked part is still refined by a person, since locks only stop the agent. Esc during a drag leaves Sculpt mode and drops the drag without writing an edit.

## Sculpt with a gesture

In sculpt mode the **Gesture** section of the Object tab turns a drag into a region move: drag a box, draw a lasso or draw a line, let go, and every face under the shape is masked, unmasked or put in a face set in one step, and the masked faces show darker on the model. **Gesture** picks the shape (Off keeps the brush), **Action** picks the move (Mask, Clear mask, Face set), and **Front faces only** (on by default) skips faces that point away from the camera.

The **Stroke** section's **Options** button opens a small popover for how a brush stroke lays down its dabs. **Spacing** sets the distance between dabs as a percent of the brush radius (5 to 100, 18 by default). **Stabilise** makes the brush trail the pointer on a rope of up to three brush radii, so a shaky hand draws a smoother line; the brush stops short on release instead of catching up. **Stay on connected part** and **Stay in face set** limit a stroke to the part or the face set under its first dab (the face set toggle does nothing on a mesh with no face sets). A **Presets** list holds four built-in brushes and up to 24 of your own: **Edit** opens a menu to save the current brush (brush, size, strength, spacing, stabilise and the toggles) under a name of up to 32 characters, rename it or delete it. Your presets stay in the browser (or in the session when the browser keeps nothing). Drag brushes such as Grab keep their own path, so Stabilise does not apply to them. The stored `sculpt` edit is unchanged, and each stroke is still one undo step. Dabs now fall at an even distance along the path, up to 24 per pointer event, instead of one dab per event once the pointer moved 18 percent of the radius, so a fast drag gets more dabs and the strength no longer depends on pointer speed. A drag longer than 32 dabs (the most one sculpt edit holds) is committed in segments and carries on at once, so undo steps back one segment at a time; the drag stops, with a message, only when the mesh holds its most edits.

- **Box** takes the faces whose centre falls inside the rectangle. **Lasso** takes the faces inside the outline, and the outline closes itself on release; it keeps at most 256 points and, on a long drag, thins them and widens the step so the whole shape stays. **Line** takes the faces on the left of the drag direction, and a light accent tint (12%) inside the viewport shows which side that is. Every shape has a 2 px accent stroke over a dark under-stroke, so it reads on a light or a dark surface.
- A face counts by the middle of its corners as the camera sees them. A face behind another face is taken too when it is inside the shape, because hidden surfaces are not tested; turn Front faces only on to leave out the far side of a closed shape.
- Esc during a drag drops it. A click, a box thinner than two pixels or a lasso with no area changes nothing.
- Mask adds to the mask the faces already have; Clear mask removes it from the faces under the shape. Mask, Clear mask and Face set are one undo step and one `sculpt` edit with a face `select` rule, so the recipe, an agent and a reload show the same result. The edit lists the chosen face numbers, about 6 bytes a face (176 KB for 30,000 faces; the rule takes no ranges). The numbers mean the faces as they were when the gesture ran: a brush stroke stores a position and a radius and so survives a change of topology earlier in the edit log, but a gesture does not, so change earlier topology and the stored faces may point at other faces. Face set uses the active face set number. Faces hidden with Hide Masked are skipped. There is no Hide or Show gesture: the viewport cannot hide faces without changing the real render path, so an action with no visible effect is not offered.
- The darker faces are an editor-only picture drawn over the viewport from the stored mask (a face shows when all its corners are masked, front faces only, one flat tint with no lines between faces). It follows a gesture, a mask brush stroke, undo, redo and reload, and a render or an export is the same with and without a mask. It is hidden while the camera moves and comes back about 0.12 s after it stops. Past 30,000 masked faces it shows the first 30,000 and the status line says so. Face sets are not coloured yet.
- Measured on a 60,000 face sphere (120,000 triangles): picking the faces takes about 10 ms and the edit about 85 ms.

## Add an object or a light

The add button on the rail and the one in the Scene head (or Shift+A) open the same menu, which holds the basic building blocks in three groups:

| Group | Entries |
| --- | --- |
| Mesh | plane, box, circle, sphere, icosphere, cylinder, cone, torus |
| Text | 3D text |
| Light | point, spot and area |

Each shape is an ordinary recipe geometry, so an agent can keep editing it: a circle is a `circle` geometry, and the rest are `plane`, `box`, `sphere`, `icoSphere`, `cylinder`, `cone`, `torus` and `text`. A new shape is about a metre wide and rests on the ground. A menu that opens low on the screen grows upward, so it stays inside the window. People build everything else from these, and an agent can still write any other geometry (`extrude`, `lathe`, `tube`, `terrain` and the rest) into the recipe: a scene that holds one opens, shows in the Scene list, selects and moves like any other object.

### Shape settings

Select a plane, box, circle, sphere, icosphere, cylinder, cone or torus and the node panel shows a Shape section with the fields of its geometry: segments, rings, bevel, bevel segments, subdivisions, the radii of a cone, the inner radius of a circle, and the tube radius and sides of a torus. A shape's size is its scale, which stays in the Transform rows. Type a number and press Enter: the shape is rebuilt and the change is one undo step. A shape that another object uses is copied for the selected one, so the others keep theirs. A number outside the range, or text that is not a number, is refused with a message that names the range, and the field goes back to the recipe.

An edit in edit mode turns the shape into a mesh, which has no such fields. The section then says so instead of showing them; undoing the edit brings them back. A geometry that is not one of these shapes (text, lathe, extrude, terrain and the rest) shows no Shape section.

## Find a part in the Assets tab

The Assets tab in the bottom drawer lists everything the scene can place in one place: the shapes of the Add menu, the generators (curve, terrain, tree, grass, water and the rest) and the parts already in the open scene. Each row shows a name and plain tags. Type in the search box to narrow the list: every word you type has to match the name, a tag or the category, and the best name matches come first. When nothing matches, the list says so in one sentence.

- Click a row, or use the arrow keys (Up and Down, Home and End), then press Enter or the Add button. Down from the search box lands on the active row. Typing a letter while a row has focus goes to the search box, so the search keeps what you type. The active row is tinted with the accent in both themes and a focused row has a ring inside it. The item lands at the origin and becomes the selection. One undo removes it.
- Drag a row into the viewport. A dashed label follows the pointer on the surface under it, or on the ground when it points at empty space. Drop to place it there. Escape, or a drop outside the viewport, places nothing. A pointer aimed above the horizon has no ground to land on, so the label hides and a drop does nothing.
- A part of the scene is placed as a renamed copy with its children, through the same `insert-part` operator an agent uses. Shapes and generators use the same recipe forms as the Add menu.
- The list shows 100 rows and a button for the rest, so a long list stays quick.

The catalog files an agent places by id are not listed yet: Studio has no way to ask the host app for the catalog's names. The starter base meshes are also left out, because the recipe has no form for them.

## The Edit menu and History

The **Edit** menu sits next to File in the top bar. Its first rows are Undo, Redo, History and, further down, Settings, each with an icon, and Undo and Redo show the keys of the active keymap. Undo and Redo are dimmed while there is nothing to step to.

**History** is a panel in the right column, a card under Properties. **View > History** shows and hides it, and the choice is kept with the other view preferences; there is no close button, since the toggle that opened it hides it. **Edit > History** shows it and puts the keyboard focus on the row of the edit the scene shows. Like Scene and Properties it has a chevron in its header that folds it to its title row, and that choice is remembered too; Properties gets the room back. Properties has priority in the column: History takes at most a third of it and shows at most six rows, whole rows only (the list scrolls a row at a time and keeps the current row and the undone rows after it in view), and Properties keeps at least 240 px while History is shown, its body scrolling inside its card. At 1280 by 720 that is three rows. A body that scrolls (Scene, Properties, History) always shows a thin scrollbar and fades the edge that hides content, so a cut row never looks like the end. In a window under the compact width the panel starts closed like the others, shows at most four rows, and takes turns with Properties: showing History puts Properties away, and the right panel button or View > Properties brings Properties back and puts History away.

The rows are the edits in the order they were made, oldest at the top and the newest at the bottom, so a recording reads downward. **Start** is the first row: the scene as it was opened (it is left out once the oldest steps have fallen off the 32-step stack). Each row has an icon for the kind of edit, its name (Move, Rotate, Scale, Add box, Hide, Change material, Edit animation and so on) and, in muted text, the object it acted on, such as "Move Cube". A name too long for the panel ends in an ellipsis and its full text is in the row's title. Every edit adds its row at once and the newest row scrolls into view.

A filled mark and strong text sit on the edit the scene shows now. The rows after it, the edits that were undone and can still be redone, are dimmed in the muted colour and stay clickable. Click a row, or press Enter or Space on it, to go there: the scene steps back or forward through undo and redo until it matches that edit. Tab reaches the current row, Up and Down move between rows, and Home and End go to the first and last. An edit made while some rows are dimmed removes them.

In code, `controller.history` gives `{ labels, details, position, reachesStart }` (the names oldest first, what each acted on, how many edits are applied, and whether the list starts at the opened scene), and `controller.goToHistoryPosition(position)` steps to a position from 0 to `labels.length`. The name of an edit comes from the operations it applied, so a handle, a field and an agent that make the same edit read the same.

## Lock a part against agent changes

Every row of the Scene list has a lock button next to the eye. It shows when the pointer is over the row or the row has focus, and it stays on while the part is locked. Press it to lock the part: no agent call can change it or anything below it until a person unlocks it again. The button is named "Lock <name> against agent changes" or "Unlock <name>" and reports its state with `aria-pressed`. A part under a locked part shows a dimmed lock that cannot be pressed; its tooltip names the part that locks it. A lock is `properties.locked: true` on the node, so an agent can read it ([Lock parts](agent-scene.md#lock-parts)), and unlocking removes the key. Locking and unlocking are ordinary edits you can undo. Your own edits (gizmo, inspector, menus, undo and redo) work on a locked part as always. An agent's edit reaches Studio as a loaded scene file (`loadExternalTextFile` with `agent` set, or a reload of the watched file), and Studio holds that load to the locks: if it would move, change or remove a locked part, change a locked axis, or drop a lock, nothing loads, the status line says which part is locked and that you can unlock it in the scene list, and the host gets the same message as a rejection. An agent's change to an unlocked part loads as before, and a locked part keeps exactly the bytes on screen. A host that loads an agent's recipe must use the watched-file load with `agent: true`. `studio.loadRecipe` and `studio.openRecipe` are person loads and locks do not hold them. The chat card only shows what the host reports and writes nothing to the scene.

## Collections as a tree

The Collections panel under the Scene list shows the scene's collections with the parts in each, so you can see the grouping, fold it, hide a whole group and move parts between groups without typing. Open it with its heading; a collection row has a fold button, its name, how many parts it holds, an eye and a menu button. Parts in no collection sit under "No collection". A part that joins two collections shows under both, and selecting either row selects the same part, in the viewport and in the Scene list too.

- Fold or open a collection with its arrow button, or Left and Right on the row. Folds last for the session and are never written into the scene.
- The eye hides or shows every part of the collection through the collection's own `visible` flag. It is one undo step named "Hide collection Props".
- New collection adds "Collection" (then "Collection 2" and so on) and opens its name for typing. Double click a name, or press F2 on the row, to rename it in place: Enter commits, Escape cancels, and a name another collection uses is refused.
- Drag a part onto a collection to move it there, hold Alt to add it and keep its other collections, or drop it on "No collection" to release it. From the keyboard, press M (or the menu key) on a part row, or press its menu button, and pick Move to, Also add to or Remove from. The menu of a collection renames it or deletes it: an empty collection goes at once, and one with parts is deleted with its parts released, each as one undo step named after what it did.
- A part joins at most four collections and a scene holds at most 32. A refused edit shows its message where Studio shows other edit errors.

The recipe's collections are flat (`{ id, label?, visible? }`), so collections do not nest and do not carry a lock, and there is no cycle to refuse. Part rows keep the eye and the lock of the Scene list. Every edit is an ordinary scene operation with no agent actor, so a part locked against agents still moves.

## Camera and lights in the Scene list

The scene camera, the sun and every point, spot and area light are listed above the nodes in the Scene list, each with its own icon, and a mark for each light and the sun is drawn in the viewport. Click a row or a mark to select it: the camera opens the Camera tab, the sun and the lights open the World tab. With the Move tool a light drags in the plane through it that faces the view, as one undo step. The sun has no place of its own, so its mark stands at a fixed world point: from the middle of the whole scene, out toward the sun by 1.3 times the scene's radius (a set distance for an empty scene), with a short ray pointing back at the scene. When selected, the sun draws a ring around the scene on the ground and a single direction arrow from its mark toward the scene; drag either the mark (with the Move tool) or the direction arrow to turn the sun. Orbiting, panning and zooming leave it where it is, so it can sit out of view until you turn the view toward it. While it is out of view, a small copy of the mark with a chevron on its rim stands on the viewport's edge and points toward it, also when the sun is behind the camera; it slides along the edge to keep clear of the axis widget, the readout and the panels, shows "Sun (out of view)" as its tooltip, and a click on it selects the sun and slides the view over to look at its mark, keeping the angle and distance. With the Move tool, drag the mark to turn the sun: it slides over a sphere around the scene, the pointer's point on that sphere sets the sun's azimuth and elevation (kept between 4 and 88 degrees like the sun pad), and the whole drag is one undo step. A sun that a motion track or driver turns refuses the drag and says why. Delete removes a selected light. A light added from the Add menu is selected and its panel opens. The Add menu is small and grouped: a Search row, then **Mesh**, **Text** and **Light**, where Mesh and Light open their list beside the row while the pointer rests on it (a click or the Right arrow opens it too, Left or Esc goes back) and Text, a group of one, is its own row. Typing anywhere in the menu searches every group. After an object is deleted nothing is selected, so a second Delete removes nothing; undo and redo bring back the selection of the step they restore. The camera is drawn only while the viewport looks away from it, after you orbit a scene whose camera a track moves. These are not recipe nodes: they edit `camera` and `environment`, so a light a motion track moves cannot be dragged, and the camera and the sun cannot be deleted. In code, `listSceneObjects()`, `selectSceneObject(key)`, `moveSceneObject(key, position)` and `deleteSceneObject(key)` on the controller do the same, with keys `camera`, `sun`, `point:0`, `spot:0` and `area:0`. The marks and the direction line of a light sit over the viewport, which is dark in both themes, so they use the trace colours, not the theme text; a selected row is tinted in the accent with its icon in the accent (3:1 on the tinted row), with no border.

A selected point, spot or area light draws a filled ground footprint of how far and how wide it reaches (with a line linking it to the ground, and the rectangle and facing arrow of an area light), while unselected lights keep a faint outline on the ground. Drag a handle on the footprint (or on an area light's sides) to aim, change range, widen or narrow a spot cone, or resize an area light without switching to the Move tool; the whole drag is one undo step, and an animated property refuses the drag and says why.

## World, fog, film, effects and shadow properties

The Material tab starts with one row of colour swatches that scrolls sideways, with the add button fixed beside it. A swatch shows the colour of one material and edits it: a click opens a colour picker (a saturation and brightness area, a hue strip, a hex field and quick picks), every change shows live and the whole edit is one undo step, and Escape puts the colour back. The add button opens the same picker and creates a material only when you confirm. A swatch does not assign: assign a material through the Material dropdown, the Face material select or a slot chip. A scene with no materials shows "No materials yet" with a New material button where the dropdown would be, and the Face material box says the same.

The Material controls open with a small picture of the selected material on a sphere, so you see what an edit does without finding the part in the viewport. It uses the scene's own environment and effects, follows every change to the material in one redraw per burst of edits, and is made only while the Material tab is open and the page is visible. With no material selected there is no picture. The picture is 96 px square and loads with the first selected material.

The Look workspace opens on the **Looks** tab, a gallery of small pictures of the open scene under each look: ACES, AgX, Neutral and Standard, then Warm, Cool, Contrast and Faded on the ACES transform. Click a picture to apply that look (one undo step, the same change as the Color look select plus the built-in look); the picture of the look in use has a ring. The pictures are drawn one at a time on a second small renderer a moment after the scene settles, are kept until the scene changes, and wait until the tab is in view; a scene that renderer cannot draw leaves the slots empty and the controls below still work. The World, Effects and Render tabs list every scene-level look setting an agent can write, in groups with a title row you click to fold; World holds World and Fog, Effects holds Film and Effects, Render holds Output, Quality and Shadows. **World** holds the HDRI choice (None, `sky-clouds`, `studio-softbox`; a catalog file the scene names shows as the current value), Show sky, Ground, HDRI strength and rotation, the sky top and bottom colors, Daylight, Fill and Ambient strength. **Fog** holds the fog density and color and the main volume fog fields: density (0 is off), color, anisotropy, steps, noise amount and scale, and distance. **Film** has Exposure, Contrast, Saturation, Temperature, Vignette and Grain, and the **Color look** select as its first row. **Effects** has ambient occlusion and its radius, bloom strength, threshold and radius, depth of field blur and focus, and motion blur shutter and object blur. **Output** sets the size and frame rate of the pictures the scene renders to, kept in the recipe as `output`: a **Size** choice (1080p, 4K, 720p, and 9:16, 1:1 and 4:5 at 1080 wide, or Custom for any other size) above Width and Height in pixels and Frame rate in frames per second, which the Export image saves at and a render job starts from. **Shadows** edits the shadow box (target, extent, distance, clip start and end) and **Quality** the render switches (object reflections, floor sky trace, resolve coplanar, shadow cascades, sun bounce, specular AA). Closed groups stack close together like a list, and an open group keeps a clear gap before the next title. Only the first group of a tab starts open; which groups you open or fold is kept in the browser with the other Settings, not in the recipe. A group's title row stays at the very top of the panel, on the panel color, while its rows scroll under it and dissolve over a short fade below the title; the same fade closes the bottom edge while more of the panel lies below. Numbers end at one edge with or without a unit, and the unit sits in a slot after them. The slider readout, a choice's text and a color swatch end at that same edge, and a label always gets its full name with a gap before its control. Choices read as names (ACES, AgX, Neutral, Standard) while the recipe keeps its own values, and a color is a field like the number fields.

Every property is one line: the label on the left, the control in a value column on the right. A bounded number is a slider drawn as a field like the number fields: it fills from the left up to its value, with a line the full height of the field as the handle at the edge of the fill and the value and unit written inside where a number field has them; click or drag anywhere on it to set the value, or focus it and use the arrow keys. An unbounded number is a number field. Every other slider in Studio (the material sliders and the proportional size) is a slim rounded track filled up to a ring handle, in the theme colours. Every number field, and every length with its unit, works the same way anywhere in Studio: press and drag sideways to slide the value (hold Shift for steps ten times finer), click the arrow at either end to step once (while the pointer rests on the field both arrows show, and the one under the pointer is a button with a pad and the hand cursor; the browser's own up and down spinner never shows), or click once without dragging to type, after which the arrow keys step it too. A drag is one undo step. A field you are typing in shows a thin ring on its own edge. A switch is a track that is filled with the knob at the right when on (Settings draws every on and off setting this way, and other check boxes are rounded boxes with a tick in the theme colours), a choice opens its list as a card in the theme with a check beside the current entry, and a vector keeps its X, Y and Z fields under the label. Units sit quietly beside the number, not in the label: millimetres for focal length and sensor width, metres for lengths, and degrees for every angle, including the HDRI rotation and the sun size, which the recipe keeps in radians. Typing a value in degrees writes the recipe in radians. A number shows three decimals at most with trailing zeros trimmed; the stored value changes only when you edit it. A catalog HDRI shows its name, or Custom and the first eight characters of its ID.

World, Fog, Quality and Shadows describe the whole scene, so they leave the tab while a light is selected and return with the sun. Each edit is one undo step, a field a motion track animates (sky, fog, volume density, exposure, focus distance) is dimmed, locked and marked, and a change an agent makes shows in the controls. A shadow box the renderer cannot use (near past far) is refused and the controls return to the recipe. In code, `controller.updateSceneShadow(patch)` joins `updateLook`, and `describeSceneObject('world' | 'quality' | 'effects' | 'shadow')` gives the record a panel reads.

Not shown yet: `volumeFog` bounds, ambient, drift, height falloff, shadow ambient, profile, detail and flow fields, `localVolumes`, `liquid`, `wind`, `sky` (the physical sky), `lines`, `keyAffects` and the `look` cube file.

## Post passes

The viewport draws a recipe's `postPasses` and `postPassesAntialias` as the MCP preview does, and stills taken from it include them. A scene with passes gets a renderer with a depth target, since passes may read `sceneDepth`. A pass the viewport cannot run is named in a notice at the bottom of the viewport, one line per pass (`Post pass "foam" is not drawn here: <reason>`): a pass that fails to compile (the first line of the compiler message is the reason), a renderer that cannot take passes, or a supplied renderer without depth when a pass reads it. The picture keeps drawing without that pass, the notice goes when the pass draws or leaves the recipe, and a refused pass is tried again only when its fragment text changes. The recipe is never touched: refused passes stay in it and save unchanged.

## Light, sun and camera properties

Select a light in the Scene list and the World tab lists what the agent can set on it, in four groups: **Light** (color, intensity, and for point and spot lights radius and range), **Shape** (width and height of an area light, angle and penumbra of a spot light), **Shadows** (shadow, soft falloff, portal) and **Transform** (position, and direction for spot and area lights). With no light selected the tab shows the sun: its direction pad with the azimuth and elevation in degrees beside it, strength, color and size. The Camera tab adds, under the view buttons (Front, Right, Top, Iso and the projection switch on one row), a **Lens** group that opens with the lens chips (24, 35, 50 and 85 mm) and holds focal length in millimetres, sensor width, field of view, orthographic size, an Ortho switch, clip start and end, shift, depth of field (f-stop and focus distance) and the eye and target as numbers. Each edit is one undo step, a slider, colour or scrub drag included. An empty f-stop (the field shows "Off") turns depth of field off. A lens chip lights when the focal length is within half a millimetre of it.

A field that a motion track or driver animates is locked, shown in the muted color and marked with a keyframe diamond named "Animated by a track": edit its keyframes instead. Each of the three rows has a key diamond in its heading, filled when the object has a key on that property at the playhead: a click puts one there from the pose shown, or removes it. A keyed object's Position, Rotation and Scale are editable with Auto-key on, where an edit writes the key at the playhead, and locked with it off. When an agent changes the scene file, Studio reloads it and the controls show the new values. Not shown yet: a light's `ies` profile, `affects` links and `lines`. In code, `controller.updateSceneLight(key, patch, { recordUndo })`, `controller.updateSceneCamera(patch)` and `controller.describeSceneObject(key)` do the same, and the rows come from the table in `src/studio-properties.js`, so a later area adds rows and no panel code.

## Clip region

**Clip region** (`Alt+B`, View menu) shows only what lies inside a box you drag. Turn it on, then drag a rectangle in the viewport: the view keeps what is inside it, through the whole depth of the scene along the way you looked when you dragged, and cuts the rest away. The bar at the top says "Clip region on" with a **Clear clip region** button; `Alt+B` or `Esc` (while waiting for the drag) clears it too. It is view state only: the scene, the history, saved files, renders and exports keep every part. It works with Local view, survives selection changes, undo and a switch of workspace, and ends when another scene loads. A part that is cut away entirely shows no selection outline or gizmo, and clicks, snapping, box select and Select all skip what the region hides; the Scene list can still select it. A part that is partly inside keeps its whole outline.

## Local view

Work inside a crowded scene by looking at only what you picked. It is in the View menu and only changes what the viewport shows.

**Local view** (`/`) shows the selected parts and everything under them, frames them and puts a bar at the top of the viewport: "Local view: 2 parts" with an **Exit local view** button. Press `/` again, or the button, to leave: every part is shown as before and the camera is back where it was. Clicks, box select and Select all only reach the parts in the view. A part you add while it is on joins it. A part you had hidden stays hidden afterwards. A part hidden by the view draws nothing in any shading mode (Wireframe edges included) and is skipped by snapping. Select a hidden part in the Scene list and it joins the view. Loading another scene leaves local view.

It is not in the scene: it adds no history step, does not mark the scene as changed, and Save and Export write the whole scene. It resets when you reload the page.

## Selecting several objects
Click an object to select it. Shift+click (or Ctrl or Command+click) adds an object to the selection, or takes it out if it is already in; the one you added last is the **active** object. A click on empty space clears the selection, and Shift+click on empty space leaves it alone. Select all (A) takes every visible object, Select none (Alt+A) clears the selection and Invert (Ctrl+I) swaps selected and not selected.

Every selected object has a thin outline with nothing round it: the active object 2 px in the accent colour, the others 1 px in a deeper shade of it (`--studio-selection-others`), so the two read apart by colour. Hovering over an unselected object in Object mode draws a lighter 1 px hover silhouette around it until the pointer leaves or presses down. In the Scene list every selected row is tinted, the active one more strongly (it also carries `aria-current`); a click on a row selects only that node, and Shift or Ctrl or Command+click on a row adds it or takes it out, as in the viewport. Where the shape outline cannot draw (no WebGL2, or part of the selection is behind the camera) Studio outlines the active node and at most 11 of the others by their convex hull, because each hull costs a pass over its vertices. A selection too dense for the shape outline (past 8,000 triangles) is drawn by the mask at the 1 px of the others, and the active object is drawn over it at 2 px: from its own shape when it alone fits the 8,000 triangles, else from a second mask of its own, so a dense imported model gets its true silhouette and not a hull across its holes. Only when that second mask cannot draw (no WebGL2) is the active object marked by its hull. One dense object selected alone is the mask at 2 px. Delete removes every selected object (with what hangs below it) and Duplicate, Copy and Paste copy every selected object, each as one undo step: the copies are selected and the copy of the active object is active, and the copy of an object whose parent is copied too hangs from the parent's copy in the same place relative to it. Move, rotate, scale, hide, reset transforms, shape settings (when every selected object shares the same basic shape type), material assignment and the Object and Material panels act on all selected objects as one undo step, with differing values marked as **Mixed** and shared values shown directly; editing a field writes it across the selection while keeping untouched axes on each object intact. The Properties head says how many are selected; the viewport readout and keyframes still follow the active object, and Tab edits the mesh of the active object.

## Rename in place

A name you own is renamed where it is shown: the field replaces the name, Enter keeps the new one and Esc cancels. Clicking or tabbing away keeps a valid name and drops an invalid one, so a half-typed name is never applied. While the field is open no Studio key acts, so G, R, S, Delete and Ctrl+A type or edit text.

| Name | How | What changes |
| --- | --- | --- |
| The scene file, in the top bar | One click on the name | Only the name part is the field. The type stays beside it as plain text and is kept on save: `.cru` (the default), `.scene.json`, `.json` or `.glb`, or the extension of the open file. Any other dot belongs to the name ("Scene 1.5" stays "Scene 1.5"), and a type typed at the end is dropped. The name stays on the top bar at every width: a long one ends in an ellipsis and its type stays visible. While you edit, the ring surrounds only the name and the type sits after it, outside the ring. |
| An object, in the Scene list | Double click, or F2 on the active object (also **Edit ▸ Rename** and the right click menu) | The label changes, the id stays, so two objects may share a label. One undo step. With several selected, F2 renames the active one. |
| A shot, in the Camera tab | Double click | The shot keeps its place and camera. A name another shot has is refused. One undo step. |

The camera, the sun, the lights, the materials (shown by id) and the names Studio gives (tools, sections, templates) are not renamed. A material is its id, which nodes refer to.

A bad name stays in the field with a mark and a reason under it: empty or only spaces; for a file name any of `\ / : * ? " < > |` or a control character, a trailing dot, a Windows device name (CON, PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9, with or without an extension) and more than 120 characters; for a shot more than 24 characters or anything but letters, digits, - and _; for an object more than 256 characters. Text that cannot be seen or that flips the reading order (zero width characters and bidirectional controls) is refused too. Leading and trailing spaces are trimmed and a new line becomes a space. The reason sits beside the name when the gap between the workspace tabs and the name holds it, and under the name otherwise, moved left so it never covers the Scene panel.

The scene name is not part of the recipe, so a rename does not mark the scene as changed. The next save, the document title and the draft use the new name. A web page cannot rename a file on disk, so there Studio says once that the new name applies from the next save and the old file stays as it is. A host that passes `desktop.renameScene({ filePath, fileName })` is asked to rename the open file instead. It must not overwrite: it answers `{ filePath, fileName }` on success, or `{ exists: true }` when the name is taken, and Studio then shows "A file with this name already exists" in the field. A rejection that is not an error object (a string, or nothing) counts as a failure too. While the host works the field is read-only, with a neutral ring, dimmed text and a turning mark (no turning with reduced motion), Esc and clicking away leave it open, and no second rename starts; when the host answers, the name is applied or the reason shows. The web page says "Renamed. Saved under this name next time."; a host that renamed the real file says only "Renamed". A host without that method sends the next Save through Save as with the new name suggested.

While an input method composes text (Japanese, Chinese, Korean), Enter picks the candidate and does not keep the name, and clicking away does not commit.

## Movable bars

The bars over the viewport can be moved. Each has a grip of three dots at its edge: drag it to put the bar anywhere inside the viewport, press the arrow keys on it to nudge it (8 px, 32 px with Shift), double-click it to put the bar back. A bar stays inside the viewport when the window changes size, and its place is kept in the browser (`crucible.studio.bar.<name>` in local storage). The bars are the shading switcher, the tool strip and the transform bar.

- **Tool strip.** The left rail is a floating panel in every layout, docked or floating, and nothing is reserved for it at the window edge. Its **Customize tools** button (at the foot) lists every tool in a small list drawn like the Add menu, each row with the tool's icon and a dot at its end while it is shown; a click on a row shows or hides the tool; **Show all** brings them back. The default shows all of today's tools. **Alt+T** shows or hides the whole strip. The choice is kept in the browser (`crucible.studio.bar-items.tools`). Reordering is not offered yet.
- **Transform bar.** Top left of the viewport. It starts with the **Orientation** button (Global or Local, see above). The magnet turns snapping on (filled icon) and the figure beside it is the move step in the scene's unit. Its chevron points down and opens a panel under the bar, starting at the chevron (or ending at it near the right edge, and above the bar when the bar has been moved into the lower half): **Snap to** (Increment, Vertex, Face, the chosen one highlighted) and **Steps**: a **Move step** and a **Rotate step** field. Each is the same field as every other number field: type a value (the move step also takes a unit such as `2 cm`; any step from 0.0001 m and from 0.1 degrees is kept), drag sideways, or click the arrow at either end. **Settings ▸ Editing** shows the same two fields, so a change in one shows in the other at once. Scale snapping has a fixed step of 0.1 and no setting. The proportional toggle and its falloff and size button (a circle with its radius drawn) work in edit mode, where **O** also toggles it, and are dimmed outside it. Each group of the bar is one entry in a list, so more groups can be added without changing the bar.

## Keys

**Help ▸ Keyboard shortcuts** (or **?**) lists every key.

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

F keeps the direction you look from and stands back just far enough for the object to fill the view. The camera flies there in a third of a second, so you can follow where the view went; any other camera input takes over at once, and with reduced motion the view jumps. Like an orbit, it is not an undo step. The view keys, the view chips, the View menu and the ends of the view widget turn the camera the same way in a fifth of a second, swinging round the point it looks at; the view they land on is one undo step. Top and bottom look straight down and up with the floor square to the screen, as front and right show their planes.

When a motion track moves the camera, the track decides what the scene camera sees. So the first orbit, zoom, pan, F or view preset there starts a free view: the viewport looks around on its own, and the recipe, the animated camera and a still stay as they were. **View → Animated camera** takes you back to the animated camera, and a saved view keeps what the viewport shows.

Keys do nothing while you type in a field or while a dialog is open.

G, R and S pick an object up. With an object selected and the pointer over the viewport, the key picks the object up: it follows the pointer with no handle to aim at, and a pill at the bottom of the viewport shows how far it has gone and the keys that act on it. X, Y or Z keeps the move to that axis of the object, a click or Enter places it, and Esc or a right click puts it back as if nothing happened. A placed move is one undo step. With nothing selected, or the pointer over a panel, the key only switches the tool, and the handles work as before. Shift with X, Y or Z keeps a move or a scale on the plane across that axis instead: Shift+Y is the ground, Shift+X the Y and Z plane and Shift+Z the X and Y plane (a turn goes around one axis, so there Shift+Y turns about Y). Typing the amount sets it exactly: G, X, 2, Enter moves 2 m along X, R, Y, 9, 0 turns 90 degrees about Y and S, 2 doubles the size. Digits, a point and a minus sign build the number, which shows in the pill, Backspace takes the last one back and the pointer stops steering until it is cleared. On a plane the number applies to both of its axes; with no axis a move goes to the right of the view. The same drag carries a handle drag and a drag in edit mode, so one typed amount path serves all of them. A typed amount is exact: snapping never rounds it.

A right click on an object, in the viewport or in the Scene list, selects it and opens its menu at the pointer: Frame, Rename, Duplicate, Hide, Parent, the three resets and Delete. They are the same rows as in **Edit**, with the same keys. A row whose opposite fits the selection better is swapped for it: a hidden object offers **Show** where **Hide** was, and one object with a parent offers **Clear parent** where **Parent** was. When the desktop app's agent is there, one **Agent** row comes first; resting the pointer on it (or a click, or the Right arrow) opens a short list beside it with **Ask…** and **Add to chat**. A menu row starts with its icon when one fits and with an empty square when none does, so the labels line up. Dragging with the right button still pans. Alt takes back what the plain key does: G, R and S change a transform and Alt+G, Alt+R and Alt+S reset it, H hides the selection and Alt+H shows everything again, as one undo step.

## Help

The last menu of the top bar, **Help**, has four rows, each with an icon.

- **Keyboard shortcuts** (or **?**) opens a sheet in the middle of the window. It lists every action that has a key in the keymap you chose, in groups by what you are doing (File, History, Selection, Clipboard and objects, Transform and tools, View, Animation, Mesh editing, Holding an object, Mouse, Help and settings), one row per action with its key on the right. A keymap preset or a rebound key shows its new label the next time the sheet is filled. The groups sit in one list that scrolls inside the sheet; the sections on the left (Basics, Mouse, Objects, Transform, View, Mesh, Animation) jump to their groups and mark the one you are reading, and the search field at the top (or **/** and **Ctrl+F** inside the sheet) keeps only the rows whose name or key holds what you type. Each key is drawn as a key cap. **Esc** or the close button in the title row closes it, and the focus goes back to the **Help** button when it was opened from there.
- **Documentation** opens this guide on GitHub in a new tab that cannot reach back into Studio. A host page that passes `openExternal(url)` to `createStudio` gets the address instead and opens it its own way.
- **Set up Studio** reopens the setup. **Save diagnostics report** downloads the report described under Diagnostics.

## Keymaps

**Settings ▸ Keyboard** (or the **Keys** step of the setup) switches the keys to another keymap preset: the Blender preset (the table above, the default), the Maya preset or the Cinema 4D preset. The change is live: key presses, the keys beside menu rows, tooltips, the pill at the bottom of the viewport and the shortcuts dialog all follow it at once, with no reload. Only the keys the vendors list are set; every other action keeps its key from the Blender preset. The sources are the lists of default keys of Autodesk, [the Maya keys](https://help.autodesk.com/cloudhelp/2025/ENU/Maya-KeyboardShortcuts/files/GUID-30CACC9D-8FBE-4B85-8A8F-C5ADF32DDD4E.htm), and Maxon, [Keyboard Shortcuts](https://help.maxon.net/c4d/en-us/Content/html/Shortcuts.html).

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

In Maya and Cinema 4D a tool key only selects the tool and its handles appear; it does not pick the object up under the pointer the way G, R and S do in Blender, so the shortcuts dialog has no "while holding" rows there. Studio's **Show all** shows everything that is hidden; Maya's own Ctrl+Shift+H is "Show Last Hidden", the nearest key it lists. The keys of the Holding-an-object context (X, Y and Z for an axis, Enter, Esc) do not change, and the keys that switch between Move, Rotate and Scale while holding follow the preset.

### Mouse by preset

The preset picks the mouse as well as the keys. **Crucible** (the default) keeps left for selecting and right for the object menu, so the view lives on the middle button; the **Blender preset** follows the default keymap of that program's 3D viewport, and the **Maya preset** and the **Cinema 4D preset** keep the left-drag orbit. In an axis view a plain orbit drag (a middle drag in the Crucible and Blender presets) pans in 2D and Alt orbits out. A trackpad pinch (a wheel with Ctrl and a fractional amount) always zooms.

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

Blender keymap bindings left out because Studio has no matching action: Shift + Ctrl + middle drag (Dolly View, Studio's zoom already moves the eye), Alt + middle drag toward a direction (snap to an axis view, the view menu does it), Shift + right click (3D cursor), Ctrl + Alt + wheel (orbit in steps). The Back and Forward buttons (undo and redo) are Studio's own in every preset.

Maya and Cinema 4D also take **Alt** with a mouse button on the viewport: Alt and the left button orbit, Alt and the middle button pan, Alt and the right button zoom (drag right or up to come closer). It works over the objects and the handles, and it never selects or drags a handle. Plain left drag orbits, Shift, middle or right drag pan and the wheel keep working in every preset.

### Mouse

What a press does in the viewport; **Settings ▸ Keyboard** changes each of these presses. A press that moves more than 4 pixels is a drag; one that stays put is a click.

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

Left click selects, Shift or Ctrl + click adds to or takes from the selection, and a right click without a drag opens the menu of the object under the pointer (or the scene menu over empty space). **Add Modifier…** in that menu lists the same modifiers as the Add Modifier menu of the Modifiers tab, one submenu per group, and adds one as one undo step.

### Change a shortcut

**Settings ▸ Keyboard** lists every shortcut of the chosen preset in the same groups as the Help sheet, one row per action with its key as a button. Click the key (or press Enter on it): the button reads **Press keys** with a dot, an **Esc** key cap with "cancels" sits beside it, and the next combination becomes the binding. A modifier alone waits for the key that goes with it. **Esc** cancels, and **Backspace** or **Delete** clears the binding, leaving the action without a key until you set one. An action with several keys (Delete has X, Delete and Backspace) takes the new key in place of all of them; reset it to get them back. The mouse rows sit beside them, under **Mouse view** and **Mouse buttons**: click the press, then press the mouse button you want, with Shift, Alt, Ctrl or Space held if you like. Its gesture (click or drag) stays; **Esc** cancels. A press another row uses asks first, with **Swap** and **Cancel**. A plain left click (it selects) and a plain right click (it opens the object menu) cannot be given to a click row, and the Back and Forward buttons only click. The reset beside a changed row and **Reset shortcuts** cover the mouse rows too, and the Help sheet and the viewport follow a change at once.

- **A clash.** If another action of the same context already has the combination, the row shows a warning, "Used by <action>", with **Swap** and **Cancel**. Nothing is saved until you choose: Swap gives the other action the key this one had, and keeps the other keys that action had.
- **Keys the browser keeps.** Combinations a page never receives (Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+Tab, Ctrl+1 to 9, Ctrl+Shift+Q, F11, Alt+F4) are refused with a note on the row, and recording goes on so you can press another.
- **Reset.** A row that differs from its preset has a dot before its name and a reset button that returns just that action. **Reset shortcuts** returns every key of the preset after a confirm: **Keep** has the focus and Esc picks it, and **Reset 3 shortcuts** is the warning button; the **Reset settings** button in the footer returns every setting, key changes of all presets included.
- **Find a shortcut.** The field above the list keeps the actions whose name contains what you type.

Changes are kept in the browser with the other Settings as `keyOverrides`, per preset: `{ "crucible": { "tool.select": { "key": "v", "shift": false }, "tool.rotate": null } }`. A value is a binding, a list of bindings, or `null` for no key. When the settings load, an unknown preset or action, a malformed or browser-reserved binding, or a set that gives one key to two actions is dropped and the preset's own keys stay. Key presses, menu labels, tooltips, the pill at the bottom of the viewport and the Help sheet all read the one keymap, so they follow a change at once.

## Settings

**Edit ▸ Settings** (Ctrl+,) opens Settings. A short list of sections stands on the left, each with an icon, and the rows of the chosen section are beside it; the dialog keeps the height of the tallest section, so it does not jump when you switch. On a narrow window the list shows only the icons.

| Section | Rows |
| --- | --- |
| Interface | Theme (System, Light or Dark), Interface size (80, 90, 100, 110 or 125%, in the desktop app), Open in (the workspace Studio opens in), Floating panels, Motion, Chat text (Small, Medium, Large or Larger) |
| Viewport | Performance tier, Grid, Camera and size readout, Axis widget, Agent cursor, Handle size, Zoom direction |
| Editing | Move snap step, Rotate snap angle and Units (metres, centimetres, millimetres, feet or inches) |
| Keyboard | The key preset, Number pad switch, a field to find an action, and every shortcut of the preset as a button that records a new key ([Change a shortcut](#change-a-shortcut)) |
| Account | Only when the host page offers an account, see below |

They are kept in the browser (`localStorage`, key `crucible-studio-preferences`), not in the scene recipe, so a scene looks the same for everyone and each person keeps their own setup. **Reset** brings back the defaults of every row. **Run setup again** opens the first-run setup. An app can pass `preferences` to `createStudio` to start from other values, `preferenceStorage: null` to keep nothing, and call `studio.setPreference(name, value)`.

**Interface size** is `interfaceScale`: the size of the whole interface in percent. The desktop app zooms its page by 0.9 times that share, so 100% (the default) draws Studio a little smaller than the page at its own size; a host offers it with `crucibleShell.setInterfaceZoom(factor)`, and a page without that function shows no row.

**Chat text** is `chatTextSize`: the size of the Agent chat text, 12, 13.5 (the default), 15 or 17 pixels. Studio sets it as `--studio-chat-font-size` on its root and the host that draws the chat reads it; the chips and notes of the chat scale with it.

**Motion** is `motion`: `'system'` (the default) follows the system's reduced-motion setting, and `'reduced'` turns off Studio's own motion whatever the system says: menus, hover fades and the agent pointer's glide take no time, the bake pulse stops, and F frames the selection with a jump instead of a flight. Both ways go through one switch, so the system setting and the preference never disagree. Showing full motion over a system that asks for less is not offered: the motion rules are written as `prefers-reduced-motion` media queries, which a preference cannot turn back on.

**Zoom direction** is `zoomDirection`: `'normal'` (the default) moves the camera away when the wheel scrolls down, `'inverted'` brings it closer. A trackpad pinch arrives as a wheel with Ctrl held and follows the same choice.

**Units** is `lengthUnit`: `'m'` (the default), `'cm'`, `'mm'`, `'ft'` or `'in'`. The viewport size readout, move drag labels, Position vector fields and metre-based property fields show and accept the chosen unit while keeping the scene recipe in metres. Any length field also accepts a number followed by a unit suffix such as `150 cm`, `50 mm`, `2 ft`, `12 in` or `1.5 m` and converts it to metres.

**Number pad** is `numberPad`: `false` by default, because browsers cannot tell whether a keyboard has a number pad until one of its keys is pressed. While it is off, the view keys sit on the number row (`1` Front, `3` Right, `7` Top, `5` Perspective or orthographic). Turning it on (in Setup or in **Settings ▸ Keyboard**) moves those four view actions to `Numpad 1`, `Numpad 3`, `Numpad 7`, `Numpad 5`, and adds `Numpad .` as a second key for Frame in the Blender preset without claiming keys a preset sets itself. Changing the setting updates menus, tooltips and the Help shortcut sheet at once. The first time a number pad key is pressed while the setting is off, one notice offers to switch the view keys to the number pad and shows once per browser (`numberPadNoticeShown`).

### Account

When the host page provides `globalThis.crucibleShell.account`, Settings gets an **Account** section. Studio holds no token and makes no network call: it shows what the object reports and calls the functions it offers.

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

Studio always reads `await Promise.resolve(account.isSignedIn())` and shows no account rows (no Sign in, Sign out or Manage billing) until it settles, so a slow host never flashes the wrong buttons. An answer that arrives after a newer one, or after Settings was closed, is dropped; opening Settings reads again. After `signOut()` resolves Studio reads `isSignedIn()` again and redraws. **Sign in** shows when signed out and `signIn` exists; **Sign out**, **Buy more** and **Manage billing** show when signed in and the host has each function. `manageBilling()` resolving with `opened: false` shows its `reason` (plain text, up to 200 characters; "Billing could not be opened." when there is none) in the error row of the section; a rejection shows its message the same way. A result with no `opened` field, such as from a host that returns nothing, shows nothing. The older form still works: an account with `get()` that returns `signedIn` along with the fields (and no `isSignedIn`) is read as before, and when both exist `isSignedIn()` decides the state and `get()` only adds the fields.

Signed out, the section shows a lock mark, "Signed out" and one **Sign in** button; while `signIn()` runs the button reads "Waiting" and is disabled. Signed in, it shows a check mark, the person in a round avatar with an initial (no remote images), then `remainingText` as "Left to use" and `planText` as "Plan" when given, and the buttons. A host that has only the older `crucibleShell.builtInAgent` (`isSignedIn()`, `signIn()`) gets the section with the state and Sign in. With neither, there is no Account section.

**Theme** forces the Studio light or dark whatever the system says; System follows the system. The dialogs and menus follow it too. An app that wants to theme its own frame passes `onThemeChange(theme)` to `createStudio`; it is called with `'light'` or `'dark'` at the start and on each change.

**Performance** sets what the viewport draws with, by the tier. Light draws at 0.75 of the screen's pixel ratio (never above 1) with 2x anti-aliasing, Balanced at the screen's ratio up to 1.5 with 2x, and Sharp at the screen's ratio up to 2 with 4x, which is what Studio always drew. Automatic picks a tier from the graphics card the browser reports and the cores: software renderers and small integrated chips go Light, other integrated chips Balanced, dedicated cards and Apple M-series Sharp, and a card the browser hides Balanced. A new pixel ratio is set on the live renderer; a new anti-aliasing count makes Studio build a new renderer. The tier changes only the viewport; it is never written into the scene recipe, so renders and exports look the same on every machine. A `pixelRatio` or `samples` passed in `rendererOptions` stays as given.

## Trying a change

The controller can show a change without keeping it and keep one as a single named History step: `tryChange(change)` shows a change with no history step and `endTrial()` puts the scene back; `changeAsStep(label, change)` keeps one as one step named `label`, so Undo takes it back whole; `readSceneAfterChange(change, read)` reads what a change would make and leaves the scene as it was. An agent edit lands as one step named after the agent.

## Agent chat

When the host page provides `globalThis.crucibleShell.agentChat`, Studio shows an **Agent** card in the right column and fills it from that object. Studio holds no key, ships no model client and makes no network call: it sends what the person types to the host and shows what the host reports. Without the object the page has no card, no View > Agent row and no key row on the shortcut sheet.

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

The listener takes plain JSON events, checked at this boundary (a bad one shows as an error notice that says what was wrong, and the rest carry on). An event type or a notice kind this Studio does not know is skipped without a notice, so a newer host can send more than an older Studio shows:

| Event | Shows |
| --- | --- |
| `{ type: 'text', text }` | A piece of the reply, appended to the reply being written (up to 20,000 characters per reply, 20,000 per piece). |
| `{ type: 'step', label, nodeId? }` | A one-line row such as "Moved the lamp" (up to 120 characters). With `nodeId` the agent pointer walks to that object, and clicking or activating the step row walks it back there. |
| `{ type: 'done', retryFree?: boolean }`, `{ type: 'stopped' }` | An outcome row with its own mark: a check for done, a square for stopped. The run ends. When `retryFree` is exactly `true` on a `done` the row also has the **Try again** button described under `error`; a `stopped` never has one. |
| `{ type: 'error', message, retryFree?: boolean }` | An outcome row with the error mark. The run ends. When `retryFree` is exactly `true` the row also has a **Try again** button with the quiet word "Free" beside it. Pressing it calls `agentChat.retry()` when the host has it, otherwise `agentChat.send(<the last text the person sent>)`, and the button goes away; it also goes away when a new run starts. Without `retryFree` the row is as before. |
| `{ type: 'notice', kind, message, actionLabel?, action? }` | `kind` is `signedOut`, `quota-warning` (the credit is running low, with the warning triangle), `quota` (the credit is gone, with an empty ring) or `error`; any other kind shows as an error notice that says it was not known. The notice sits in its own area of the card under the list, never as a row of the conversation, with a mark per kind. With `actionLabel` and an `action` function it carries that button; pressing it clears the notice and calls `action()`. A notice of the same kind replaces the one before, and sending a new message clears them all. |
| `{ type: 'status', model?, provider?, modelId?, models?, effort?, mode? }` | The quiet row under the field and optional host model picker (see below). |
| `{ type: 'usage', used, limit, unit?, resetsAt? }` | The ring beside the field (see below). |

**Status and usage.** `model`, `provider`, `effort` and `mode` are short strings (trimmed, up to 40 characters); a missing or invalid one is left out and never made up, and the event is not an error. Optional `modelId` (up to 120 characters) and `models` (up to 16 entries of `{ id, label?, provider?, free? }`, skipping malformed or duplicate IDs) turn the model slot into a button when `agentChat.selectModel(modelId)` is also offered: pressing it opens a listbox popover anchored above or below the row (arrow keys, Home/End, Escape and outside clicks are handled, and the picker disables itself while a run is active). Without `models` or `selectModel`, the model item stays plain text as before. The newest `status` replaces the one before as a whole, so a host sends every value it still wants shown, and an empty `{ type: 'status' }` clears the row. `usage` is valid only when `used` and `limit` are finite numbers and `limit` is above zero; `used` is held between 0 and `limit`, the credits left are `limit - used`, `unit` is up to 20 characters (`credits` when missing) and `resetsAt` is an ISO date string or a time in milliseconds, ignored when it does not parse. The newest valid `usage` replaces the one before; an invalid one is ignored and the ring stays as it was. Neither event clears on its own: a run ending or a new message leaves them as they were.

The input bar is the field, a ring and Send or Stop in one line, with one quiet row under it. The row lists only what the host reported, in the order model, provider, effort, mode, each led by a small icon and with no labels. The ring sits between the field and Send and shows what is left as the filled part of a circle. It has four levels by the share used: plenty (under 50%), half (50% up to under 80%), low (80% up to under 100%) and empty (100%). Half is drawn in the accent colour, low in the warning colour with a short arc, and empty draws an empty track with a dot in the middle, so the level is never carried by colour alone. The ring is a button: hovering or focusing it shows a small popover such as "12 of 50 credits left" with "Resets 1 Dec" under it when `resetsAt` is given, Esc closes it, and the button's accessible name says the same words. The popover, the percentage, the action button of a quota notice and the "Left to use" row of Settings > Account carry a small coin (`creditToken`, also the file `src/credit-token.svg` for other projects); the words stay beside it. The ring takes its size and stroke from `--studio-agent-ring-size` and `--studio-agent-ring-stroke` on the card. Without `status` and `usage` events there is no row and no ring, and the card looks as before. Signing out is not part of the chat: Settings > Account already shows **Sign out** when the host's `crucibleShell.account` offers `signOut`.

A second outcome event with no other message between it and the first replaces that row, so a host that reports twice still shows one. Text is shown as text, never as markup. The list keeps the 200 newest messages and a message is at most 4,000 characters. The list sticks to the bottom while a reply streams, unless the person scrolled up. Enter sends and Shift+Enter makes a new line. A host whose `agentChat` lacks one of the three functions gets no card, and the console says which.

## Pointing the agent at the selection

When the host page provides `globalThis.crucibleShell.agentContext`, Studio tells it what is selected and lets the person ask the agent about it from the object menu. Each function is optional; the menu rows show only for the ones the host offers.

```js
globalThis.crucibleShell = {
  agentContext: {
    selectionChanged(items) {},   // Called whenever the selection changes; the desktop app shows it as chips in the chat input.
    addToChat(items) {},          // The object menu's Add to chat: keep these objects on the next message.
    ask({ prompt, items }) {},    // The object menu's Ask the agent…: the request typed in the box that opens at the pointer.
  },
};
```

An item is `{ kind, id, label }`: `kind` is `node`, `camera`, `sun` or `light`, `id` is the node id or the scene object key (`point:0`), and `label` is the node's label, or its id when it has none. A selection holds at most 50 items. **Ask the agent…** opens a small box at the pointer that names the selection (the first label, and how many more); Enter sends, Escape or a click outside closes it.

When the host offers `ask`, the rail also has the **Note** tool, after Scale. With it on, a click on an object pins a point on it and a drag circles a region; a small box opens at the pointer for a note, and Send hands the note to the agent with the objects that were marked. A pinned object is labelled with the point it was marked at (`Hull, marked at 1.2, 0.4, -3`), and a circled one with how much of the circled area it fills (`Hull, 62% of the circled area`), largest first, leaving out parts under 5 percent. A press on empty sky marks nothing and says so. The pin or outline stays on the viewport while the box is open and goes with it; it never enters the scene. Choosing Select, Move, Rotate or Scale turns Note off, and a note press never selects or moves the camera.
### Connecting a Node host to `crucible agent --events`

Node and desktop hosts can attach `bin/crucible-studio-bridge.mjs` (`createStudioAgentBridge`) to wire `globalThis.crucibleShell.agentChat` directly to `crucible agent --events` and reload scene edits onto the open Studio instance:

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

The bridge parses streamed NDJSON events with `parseAgentChatEvent`, reloads changed recipes via `onSceneUpdated` before delivering each `step` or `done` so `showAgentEdit` lands on newly added nodes, and supports `selectModel`, `retry`, and graceful `stop()`.

## Spacing

Studio spaces everything on one scale: 4, 8, 12, 16 and 24 px, as `--studio-space-4` to `--studio-space-24` on the Studio root, and 0. A 2 px step is allowed only between touching controls of one group (the buttons of a tool row); 6, 10, 14 and 18 px are not, because every use turned out to be a 4, 8, 12 or 16. Inside a group the gap is small (4 or 8), between groups it is larger (16 in a card), and the gap between groups is never smaller than the gap inside one. A card has the same inset on all four sides, measured from its real children.

`node scripts/studio-layout-audit.mjs [--json] [--only setup|settings|keyboard|studio|popover|newscene|dialog|notice|notices|helpmenu]` checks this on the real DOM in headless Chrome: the Studio page, each of its menus, the dialogs (Settings is measured section by section, with a sample signed-in host so Account is included, and its Keyboard section again in the states a person meets: waiting for a key, a clash and a refused combination), the notices (an error toast, a plain toast, the paused notice with and without Reload, the draft notice), the five steps of the setup dialog, the New scene chooser, its unsaved-changes question and the File menu with Open recent expanded, in the dark and the light theme at 1280 by 720 (`--width 720` checks a narrow window). It fails with the selector, the measured numbers and the token to use when a container with a visible edge shows unequal insets (more than 2 px apart), when a gap or padding is off the scale, or when the gap between groups is smaller than the gap inside them. A container with no gap is not held to the last rule, since it keeps its parts apart with padding or is one surface. The few insets that are meant to differ (the tool rail, the end of an outliner row, a menu row) are declared with a reason in `ALLOWLIST` of `scripts/studio-layout-audit.mjs`; fix a real finding in the CSS instead of listing it. The rules are plain functions in `scripts/studio-layout-rules.mjs`, tested without a browser in `tests/studio-layout-rules.test.js`; `tests/studio-layout-audit.test.js` runs the audit in Chrome with the unit tests and seeds a mistake it must catch.

The audit also focuses every visible control of the page from the keyboard, with an object selected, and fails on a focus ring that is drawn wrong (`scripts/studio-focus-rings.mjs` in the repository): a ring cut off by the edge of a scrolling or clipping box (pull it inside with a negative `outline-offset`), a ring round one control that fills most of a rounded row with other controls beside it (ring the row instead, with `row:has(> control:focus-visible)`, so the Scene list ring takes in the eye too), and a control with no ring at all. A control may show focus with a bar of its own drawn by `::after`, as the panel grips do.

## Selecting text

Nothing in Studio is selectable by click, drag, double click or Ctrl+A (Cmd+A), except text fields (`input`, `textarea`, number fields) and a block that a person copies from. A block opts in with one class, `crucible-studio-selectable`, such as the `<pre>` of a JSON or a prompt; it and what it holds then select as text. The rule is one named list at the top of `src/studio-styles.js`, and a dialog is named in it because the browser makes a modal dialog selectable. An error's own message is marked selectable where it shows: the status toast (its text only, not the box), and the reason in the paused notice; labels, headings, buttons and ordinary notices are not. Select all outside a field is blocked in every mode, over any dialog and menu, but only when the key event comes from Studio: its root is on the event path (so a shadow root is seen through), or focus fell to the body after the last click landed in Studio. A page that embeds Studio keeps select all for its own text and for its own fields. The layout audit reads every screen it opens (the page, menus, the Settings, shortcuts and Recipe JSON dialogs, the setup steps) and fails with the element path and text when chrome with text of its own computes to selectable, and then drags, double-clicks and presses Ctrl+A on the page, the Scene list and Settings and checks that the browser reports nothing selected. That behaviour probe runs on every call, whatever `--only` names. `tests/studio-text-selection.test.js` fails on any other `user-select: text` rule.


## New scene and recent scenes

**File ▸ New scene…** opens a centred dialog, **New scene**, with one card for each starting scene: **Blank** first, then Blockout, Gyro showcase, Product studio and Block courtyard. A card is a picture of that scene, rendered by Studio, over its name. One click, or Enter on the focused card, starts the scene and closes the dialog. The arrow keys, Home and End move between the cards, and Esc or the close button cancels. **Blank** is the template `empty`: one ground plane and one key light, with no object on it. The pictures are `assets/studio-templates/<name>.webp` (320 by 200); they load only when the dialog opens, and `node scripts/render-template-thumbnails.mjs` writes them again after a template changes.

New scene has no key of its own: browsers keep Ctrl+N for a new window, so a page never receives it. A host that owns its keys calls `studio.openNewScene()`.

**Unsaved changes.** Studio marks the scene as changed after an edit, an undo, a redo or an applied recipe, and marks it saved after Save, Save as, an open or a new scene. A camera move saved with the scene (a bookmark, a shot, the scene camera) counts as a change; orbiting the view does not. Choosing a new scene, opening a file (Open…, or dropping one on the viewport) or choosing a recent scene while the scene is changed asks first: **Discard** (at the left, the lesser choice), **Cancel** and **Save**, the one filled button (Esc is Cancel). Save writes the scene and goes on only when it was saved, so a save the host cancels keeps the scene where it is. Discard goes on, and the replacement is one undo step.

Limits by design:

- Undoing every edit back to the saved scene still counts as changed, so the question is asked for a scene that looks unchanged. The undo history is capped and merges gestures into one step, so its depth is not a reliable mark of the saved state.
- **Recipe JSON ▸ Apply** replaces the scene without the question, because it is one undo step; it marks the scene as changed.
- A host or an agent that loads a scene through `studio.loadExternalTextFile` (a watched file that was edited on disk), `studio.openRecipe` or `studio.loadRecipe` gets no question: an agent editing the file is the normal flow there, and a question would stop it. The scene that was replaced stays one undo step away, and a reload over unsaved edits says so in the status line ("Replaced unsaved changes. Undo brings them back."). A load with `recordUndo: false` keeps nothing, so a host that passes it asks the person first (`studio.dirty` says whether to).

**Open recent** lists up to 8 scenes you opened or saved, newest first, one entry per file. It is a row that opens its list in place and is disabled while the list is empty; the list ends with **Clear recent**. A browser page cannot reopen a path, so each entry is kept the way the browser allows:

| Where | What is kept | Where it is stored |
| --- | --- | --- |
| A browser with the File System Access API (Chrome, Edge) | The file handle of a scene opened with **Open…**. Choosing the entry asks the browser for permission again when needed and reads the file as it is now. | IndexedDB, database `crucible-studio` |
| Any other browser, and every scene saved by a download | A copy of the recipe JSON as it was opened or saved. | The page's storage, under `crucible.studio.recent` (the list) and `crucible.studio.recent.copy.<id>` (a copy) |
| A host that supplies its own list | Nothing here. | The host |

What is kept is the file name and, where handles are not available, the recipe text of the scene (its objects, materials, lights and camera). It stays in this browser's storage on this device and is never sent anywhere; **Clear recent** removes every name, copy and handle, and clearing the site's data does too. The list holds 8 entries at most, one for each file name (a handle entry and a copy entry of one name are one entry, the newer winning). The copies of all entries together stay under 1,000,000 characters of recipe text: the oldest copies are dropped to fit, and a scene over the cap is opened but not listed. An entry whose file is gone (moved, deleted, the copy lost) says so in the status line and is removed from the list. A refused or dismissed permission prompt only says that permission is needed and leaves the entry where it is. A host supplies the list with `desktop.recentScenes`, an option of `createStudio`: `{ list(): Promise<[{ id, name }]>, open(id): Promise<{ text, fileName, filePath? }>, remember?({ name, filePath }), remove?(id), clear?() }`.

## Set up Studio

The setup is two steps, named in a row at the top (**1. Welcome** and **2. AI Agents**).

- **Welcome to Crucible.** Offers Crucible Account sign-in when the host provides `window.crucibleShell.account` or `builtInAgent` (showing a green check when signed in), followed by compact **Theme** cards (with live miniatures), **Keys** preset cards, and the **Number pad view keys** toggle.
- **AI Agents.** Shows flat **Crucible Account** sign-in and a self-setup **Copy MCP setup** action (reading `window.crucibleShell.agentHarnesses.getSetupPrompt()` or falling back to Studio's setup prompt) alongside the AI workflow preferences reused in **Settings ▸ AI Agents** (`aiAutoAttachSelection`, `agentCursorVisible`, and `aiPanelCollapsedOnStart`). Right-clicking a viewport object opens **AI Quick Actions** in the context menu.

Finishing, skipping or pressing Esc marks it done. Choices are the Settings preferences, so nothing is stored twice.

Studio never opens the setup by itself, so tests, capture scripts and embedders get no modal. A host calls `studio.openSetup()`, usually when `studio.setupDone` is false. **Help ▸ Set up Studio…** opens it again. The development page opens it on a first visit, and `?setup=off` turns that off. The development page paints its theme background and a loading state (the Crucible pot tipping over and pouring a curved stream of molten metal into the left end of a progress bar, with a few sparks where it lands) from the first frame, before any script has loaded; a saved Light or Dark theme is applied before that paint. The bar stays empty until the stream has reached it, then the fill follows real progress: it creeps from first paint, and at each step the page script reports (its modules loaded, scene modules loaded, Studio created, the scene file loaded) it eases on toward a point short of the next step and then drifts slowly on, so it keeps moving while the load waits and is full only when Studio is ready. Then the loading state stops taking input at once, the bar fills while the stream still pours (0.09 s), the stream shortens into the pot's lip and the sparks stop (0.08 s), the pot rights itself (0.1 s) and the loading state fades out (0.1 s), 0.37 s in all. A load that is ready before the stream has reached the bar waits for it first. With reduced motion the pot and stream stand still and the bar and the fade take 0.3 s. The setup opens only after Studio is ready and its first frame has painted, so it appears over the drawn app. When the page fails to start, the loading state turns into the error message with an icon.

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

A scene an agent builds through MCP often places scanned models and lights them with an HDRI. The recipe names those files by id (`node.asset.id`, `environment.hdri`, a `.cube` look in `environment.look`) and the MCP server reads them from its asset catalog. Studio runs in the browser, so your app hands it the files through the `catalog` option:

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
- Studio asks for a file once and keeps the decoded result until `studio.dispose()`, so a reload of the watched file, undo and redo do not fetch again. A reload whose file differs from the open scene only by what scene operations can set (a node turned or moved, a light or the sun changed) is applied to the scene on screen, so the other parts and their textures stay. The z-fight search that ranks flush faces keeps its last result and searches only the triangles near a part that is new or moved, so adding a node to a scene of large scans takes milliseconds instead of seconds.
- `createStudio` still returns at once. When the recipe needs catalog files, Studio opens on the starting scene and swaps the recipe in when they have loaded; `studio.ready` settles then. Opening the scene is not an edit: nothing to undo, no unsaved mark.
- The unsaved mark follows every edit of the scene, camera rows, lens chips and view chips included. Orbiting, zooming and panning are navigation and do not set it. Picking a mesh while the Sun, a light or the camera is selected leaves the Look or Camera tab for the mesh's own tab (Material, or Object from the camera).
- Studio keeps the scene you are editing as a draft in the browser's `localStorage` (a moment after the edits pause; skipped when the recipe is above about 2 MB, which also drops the older draft). Save, New and Open clear it. When Studio starts and a draft differs from the scene that opened, a notice offers **Restore** (the draft comes back as one undo step) or **Discard**; the first edit made while it is on offer counts as carrying on with the current scene, so the notice closes and the draft follows the new work. A host with no storage gets no draft.
- `studio.loadExternalTextFile(text)`, the Open dialog and the recipe JSON dialog load catalog files the same way. `studio.openRecipe(recipe)` does it for a recipe object; `studio.loadRecipe(recipe)` stays synchronous and expects the files to be loaded already.
- A recipe with a light `bake` bakes at most once per load, and not at all when nothing the bake reads changed: the copy Studio builds on the side to learn the file's recipe skips the bake, and the bake it traced before is kept by content (see "What is reused" in `light-bake.md`). Moving a node or changing a material colour still traces again.
- Without the function a scene needs, the scene on screen stays as it was and the status line says which file is missing and which function to pass.
- A recipe with a boolean mesh edit (`"op": "boolean"`) loads the Manifold library first, in every one of those paths and for the recipe passed to `createStudio`, and only when a recipe needs it. Studio finds it with `import('manifold-3d')`, so install the optional peer `manifold-3d`. A host that serves it from elsewhere calls `setManifoldModuleLoader(() => import('/vendor/manifold.js'))` from `crucible/addons/agent-scene`, before opening the scene. When the library cannot load, the scene on screen stays as it was and the status line names the install command.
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

- a **GLB** is placed at the origin as a new node named after the file, and selected;
- an **OBJ, STL or PLY** with faces becomes a mesh node after one small step: pick the unit the file was written in (millimetres, centimetres, metres or inches; metres to start) and its up axis (Y or Z). Under the choices Studio shows the size the mesh gets in the scene unit, so a millimetre file read as metres is plainly wrong before it lands. The same reader as the MCP tools does the conversion. A PLY without faces is a Gaussian splat and goes the splat way. A malformed or too large file shows the reader's error in the status line, and Cancel leaves the scene as it was;
- a Radiance **.hdr** becomes the sky (`environment.hdri`); the World group shows it by the file name, or `Custom` and the first characters of the id when no name is known;
- a **PNG, JPEG or WebP** becomes the base colour image (`colorMap`) of the selected object's material, and that material's colour goes to white so the old tint does not stain the picture. A material shared with other objects changes for all of them, as it does in the Material tab. A picture needs UV coordinates, which sphere, box (bevelled or not), cylinder, cone, torus, plane, grid and unwrapped meshes have (a box, cylinder or cone gets them when the picture goes on); an icosphere or an unedited mesh has none, and the renderer would pause the viewport on it. So the import is refused when any object wearing the selected material lacks UVs, and the refusal names those objects. Give them their own material, or pick a geometry with UVs.

Studio names the file by the SHA-256 of its bytes (the id), decodes it, calls `store`, then changes the scene in one undo step. Everything that can be refused is refused before `store` runs, and a refusal leaves the scene, the undo history and the decoded files as they were. A `store` that rejects shows its message as written, so a host can say "Save the scene first". The recipe holds only the id; `name` is how a host gets the file name back when the scene reopens, since Studio only remembers names for the session.

Refused, each with a sentence that says what to do:

- a GLB over 64 MiB, a `.hdr` over 8 MiB, an image over 2048 pixels on a side or 64 MiB;
- a GLB that needs Draco or KTX2 (re-export without it, or add it through the MCP asset catalog, which converts it);
- a GLB or glTF JSON that points at separate `.bin` or image files (export one self-contained `.glb`);
- an image with nothing selected, or whose material takes a pattern or a map sequence;
- any other file type. A scene.json still opens with Open or a drop.

Export writes the same three formats. In the Export tab, choose **OBJ + MTL**, **STL** or **PLY** under Model, and a unit and an up axis appear (a GLB has neither). The unit starts as the scene unit; an OBJ saves its material file next to it. An STL in millimetres with Z up opens in a slicer at the right size and the right way up, and reads back into Studio with the same choices to the same size.

Without `store`, or without `crypto.subtle`, the Import row is hidden and a dropped binary file gets one sentence saying so. A web pack of a scene that places an imported GLB carries the decoded geometry and its colour, and one with an imported image on a material carries the decoded pixels. Only `crucible pack` on the command line refuses a material that holds a catalog image, because it cannot read the catalog; its message says to export the web pack from Studio.

The viewport draws a scene's volume fog and its post passes (see Post passes above). Render-only steps such as path tracing are not drawn in the viewport; they show in renders.

## Scenes with a large scan

An edit of a baked scene shows before its light bake is done (issue #3052; [light bake](https://crucible.codepawl.com/light-bake.md#an-edit-that-shows-before-its-bake-issue-3052)). `createStudioController` takes `bakeWhileSettling`: `'previous'` (the default) draws the last light on the parts the edit left alone, `'none'` draws no light until the bake lands, `'wait'` keeps the edit waiting for its bake. `controller.bakePending` tells the page a bake is out of date, and `controller.settleBake()` finishes it before a still or an export. The controller watches `scene.bakePending` with the same 32 ms timer as the flush search and calls `onChange` once with `{ kind: 'flush' }` when the bake lands. While a bake is pending Studio shows a small sun icon with the words Baking light under the status pill, announced once to screen readers, with its pulse off under `prefers-reduced-motion`; it goes when the bake lands.

Opening or editing a scene that holds 100,000 or more triangles to rank returns at once and ranks the near-coplanar faces right after, in slices of about 8 ms (see [the agent scene](agent-scene.md)); stills and web pack exports settle or rank synchronously first. The viewport draws on demand, so the controller watches `scene.flushPending` with one 32 ms timer while a search waits, and when it ends the controller calls `onChange` once with `{ kind: 'flush' }`. Studio answers with one redraw and no panel update. Nothing is scheduled while no search waits, and `dispose()` and a change of scene stop the timer.

Parts that arrive after the renderer was built can need a shader feature its main program left out: the first duplicate of an object makes two parts share one batch, which needs the instanced code. The driver takes about 190 ms to link that program. A scheduled frame does not wait for it: the viewport keeps its last picture, Studio asks the driver every 8 ms whether the program is linked (`KHR_parallel_shader_compile`), and draws the waiting scene when it is. `renderNow()` and a still wait for the driver instead, because their caller reads the canvas. Only the main program is deferred this way; a program that a pass builds on its first draw still links inside that frame.

## See the agent at work

When an agent edits the scene, Studio shows a pointer with the agent's name, the way a collaborator's cursor shows in a shared document. The pointer travels to each object the agent changed, a dashed outline marks that object, and the status line says what changed ("Claude edited hero, orb").

- A reload of the watched file counts as an agent edit. `createStudio(container, { agentName: 'Claude' })` sets the name on the pointer; without it the name is "Agent".
- `studio.loadExternalTextFile(text, { agent })` takes `agent: { name }` to name the agent for one edit, `agent: true` to mark any load as an agent edit, and `agent: false` to load without the pointer.
- `studio.showAgentEdit({ name, nodeIds })` points at objects directly, for a host that hears about each agent step as it happens.

Each agent gets its own colour, picked from its name out of five brand colours, so two agents are easy to tell apart; the pointer, the name tag and the outline share it. The pointer glides between objects in about a third of a second and sits exactly on its object while you orbit, so it never trails it; a new target mid-glide turns from where the pointer stands. It visits at most eight objects for one edit, and with reduced motion it steps from object to object without gliding.

## Chat with an agent through the host

Some people want one window: type to the agent inside the app that shows Studio and watch it edit the scene. Studio ships no model client, no chat panel and no key handling, so this adds zero bytes to it. The app that embeds Studio (the host) owns the chat and the agent, and Studio shows the result. Keeping your own agent app beside Studio works as before.

A trial host proved the path with what Studio has today: a message typed in the app reached an agent command-line tool the person was already signed in to, the agent edited the open scene through the Crucible MCP server, and Studio showed each edit with the agent pointer about a second after it was made. The contract below comes from that trial and needs nothing new from Studio. The trial ran steps 1 and 3 to 7 and the rules for the agent. `stop` and steps 2, 8 and 9 are read from Studio's code and no host has run them yet.

### What the host owns

| Part | Rule |
|---|---|
| The chat panel | The host draws it outside the Studio container and styles it with the brand tokens. Studio has no slot for it yet. |
| The agent | The host starts and stops it. An agent command-line tool with the Crucible MCP server is one way; a model API called from the host is another. |
| Keys and tokens | They stay in the host's secure storage or in the agent tool's own sign-in. Never in the page, in browser storage or in the scene recipe. |
| The scene file | The host reads and writes it. The page never gets a file path it can open by itself. |

### Messages between the panel and the host

The panel talks to the host over whatever channel the host has (an IPC bridge in a desktop app). Three messages are enough:

| Message | Direction | Fields |
|---|---|---|
| `send` | panel to host | `prompt`, a string. The host answers `{ started: true }`, or `{ started: false, reason }` when a run is in progress or no scene file is open. One run at a time. |
| `stop` | panel to host | None. The host ends the run and every process it started for it. Edits already made stay in the scene. |
| `event` | host to panel | `{ kind: 'text', text }` for each piece of the reply, `{ kind: 'step', toolName }` when the agent calls a tool, `{ kind: 'scene-written', toolName }` after an edit is in the scene file, `{ kind: 'done', failed, seconds }` and `{ kind: 'error', text }`. |

The host accepts `send` and `stop` only from its own page, and passes the prompt to the agent as one argument, never through a shell.

### One run, step by step

1. **Wait for the scene.** `studio.ready` covers the recipe passed to `createStudio`. A page that opens the scene file afterwards (from a URL or a dialog) must wait for that load too. Start a run only when the file name shows in the top bar, or `studio.exportRecipe()` lists the scene's nodes.
2. **Put the person's edits in the file.** The agent opens the scene from the file, so unsaved edits in Studio are not in it. Before a run the host writes `studio.exportRecipe()` to the file, or refuses to start while the scene is dirty (`onDirtyChange` reports it). A load of the agent's edit replaces what is on screen without asking, and an edit the person makes during a run never reaches the agent's session, so the host locks editing while a run is in progress or tells the person their edits will be replaced.
3. **Open the file in the agent's session before the agent's first tool call**, so the agent edits the open scene and does not build a new one. With the MCP server this is one `scene_create` call with the file's recipe. A request the host adds to the agent's session carries the same `_meta` envelope as the agent client's own requests, or the server refuses it.
4. **Write the exported form once.** The recipe the session exports spells out defaults a hand-written file leaves out, so the first export differs from the file in every node. Write it to the file once at open and load it with `agent: false`. After that, each step differs by what the agent changed.
5. **After each tool call that changes the scene, export and write the file before the agent sees the tool's answer.** The MCP server keeps the scene in memory and writes no file; `scene_export_recipe` returns the recipe. The tools that change the scene return a new revision: `scene_create`, `scene_create_asset`, `scene_apply`, `scene_restore`, `mesh_edit` and `mesh_stack`. Write the file in one move (a temporary file, then a rename).
6. **Show the step.** Call `studio.loadExternalTextFile(text, { agent: true, filePath, fileName })` with the text just written. Studio finds what changed, moves the pointer there and announces it ("Agent edited cushion"). Pass the same `filePath` and `fileName` on every load: a load without `filePath` clears the watched file, the green dot and the Save target. Pass `agent: { name }` to name the agent.
7. **One load at a time, in the order written.** Await each load before the next. Two edits can be written closer together than one load takes.
8. **Respect a paused reload.** While `studio.shouldAutoReloadExternal()` is false, keep the newest text and ask again on a timer: Studio sends no event when the person turns reload back on.
9. **Report a load that fails.** `loadExternalTextFile` rejects when the recipe cannot be loaded, and the scene on screen stays what it was. Send the message to the panel as an `error` event.

`studio.showAgentEdit({ name, nodeIds })` points at objects without a load, for a host that already applied the change another way.

### Keep the agent to the scene

An agent command-line tool started by the host should see only the scene tools:

- Start it in an empty folder, with only the Crucible MCP server configured and its built-in file and shell tools off.
- Do not load the person's own instructions or settings for that tool into the run. They change how the agent talks and what it may do.
- Tell it in the first line of the prompt that the scene is already open and that it should not create a new one.
- Small edits, one visible change each, give the person a pointer per step.

## Diagnostics

Studio keeps a short list of what went wrong or ran slow, so a bug report can come with facts. The list lives in memory (the last 200 entries) and goes nowhere on its own: Studio makes no network call and does no work for it while the scene is idle.

Recorded:

- `error` and `rejection`: an uncaught error or an unhandled promise rejection on the page, with its name, message and stack.
- `contextLost` and `contextRestored`: the graphics context going away and coming back.
- `longTask`: a stretch of 50 ms or more that blocked the page, where the browser reports it.
- `slowOperation`: an add, duplicate, paste, delete, undo, redo, recipe load or change that took 100 ms or longer, with its name, duration and the scene's size.

Never recorded: the recipe, node, material or file names, paths and keys. A scene is described by numbers only (`nodes`, `triangles`). Messages are cut to 300 characters, stacks to 2,000, and a URL or path in either keeps only its last segment. An error message from validation can still name an id, so read a report before you share it.

To save the report, open **Help** and choose **Save diagnostics report**. It downloads `crucible-studio-diagnostics.json`: the Crucible version, the browser, the graphics vendor and renderer when the browser exposes them, the viewport size and pixel ratio, the scene size, a count per kind and the entries, oldest first.

```js
const studio = createStudio(container, {
  diagnostics: { limit: 200, slowOperationMilliseconds: 100 }, // both optional
  onDiagnostic: entry => hostLog.write(entry), // each entry as it is recorded; a throwing hook is ignored
});

studio.diagnostics.report(); // the same object the menu saves
studio.diagnostics.entries(); // a copy of the entries
```

Entries are recorded only while the Studio exists: `dispose()` removes every listener.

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

The selection is an ordered set of node ids and one active id. `controller.selectedNodeId` is the active id (or `null`), `controller.selectedNodeIds` a copy of the set, and `controller.selectNode(id)` still replaces the selection with one node. `controller.selectNodes(ids, { mode, active })` changes the set: `mode` is `'replace'` (the default), `'add'`, `'toggle'` or `'remove'`, and `active` names the active node, which must be selected afterwards. Without `active`, the last node that joined becomes active; when none joined, the current active node stays active if it is still selected, and otherwise the last node left in the set is. The options argument may be left out or `null`; any other value that is not an object throws a `TypeError`. `controller.selectAll()` and `controller.invertSelection()` skip hidden nodes, and `controller.selectionRoots()` lists the selected nodes that have no selected ancestor, which is what a move or a delete has to act on so that a child is not handled twice. `controller.pickAt(x, y, { mode })` takes the same modes. A light or the camera is never selected together with nodes. A node that is deleted, or that an undo removes, leaves the set, and an undo step restores the set and the active node. `onChange` details carry `selectedNodeIds` beside `selectedNodeId`.

The object `createStudio` returns has the same calls for a host page: `studio.selectNodes(ids, { mode, active })` and `studio.selectAll()` and `studio.invertSelection()` work as on the controller and return the selected ids, and `studio.selectedNodeIds` is a copy of the selected ids in the order they joined.

`controller.gizmoHandles()` returns the pivot, the object's world axes (`basis`) and the screen points of each handle. `controller.selectionSilhouette()` returns the selected object's triangles on screen as a flat list of x, y pairs (six numbers a triangle), which the viewport fills and outlines, and `null` above 8,000 triangles; `controller.selectionMaskSource()` returns the parts of such a dense selection with the matrix that projects each one, for the mask canvas; `controller.selectionOutline()` returns the hull polygon around it. The silhouette and the hull return `null` when nothing is selected or part of the object is behind the camera. `controller.frameSelectionPose()` returns the camera that frames the selection without moving anything, and `controller.moveViewportCamera(patch)` moves the camera without an undo step.

## What Studio edits in the recipe

1. Viewport clicks and gizmo drags emit deterministic `set-node` updates on `translation`, `rotation` and `scale`, measured along the object's own axes.
2. The Face snap target raycasts against other scene parts and offsets the node along the surface normal; `setInteractionSettings({ snapEnabled, snapTarget })` turns snapping on and picks the target, and `updateGizmoDrag(x, y, { ctrlKey })` flips it for one move.
3. Material and look controls update the active material, `environment` and `effects` sections directly. The Material tab has colour, roughness, metallic, clearcoat, clearcoat roughness, opacity, emission, glow colour and a Double sided switch.
4. Saved camera bookmarks read and write named shots in `recipe.timeline.shots`.
5. Every change exports cleanly with `exportRecipe()` so AI agents can continue from the same scene revision.

A menu opens with a short fade and a small grow from the corner nearest its trigger, about a tenth of a second, and leaves with an 80 ms fade; sliding the pointer from one top bar menu to the next switches at once. Icons lead the places a person looks first and stay off everything else: each property section title (beside its chevron), the basic shapes and the lights of the Add menu (each shape drawn as its silhouette), the dialog titles, and the notice under the top bar, whose mark has its own shape per outcome (a tick for done, a triangle for a warning, a crossed circle for an error, an "i" for information) in the status colour. List rows, fields, sliders and buttons that already have an icon gain none. The icons are decorative: the visible text stays the name. The notice under the top bar drops in a few pixels and leaves a little faster than it came, and a second message while one shows only swaps the text. Dialogs and their backdrop, secondary viewport notices, the file drop overlay, expanded card bodies and primary/tool button presses follow the same tokens and curves while panel collapse snaps at once; all of it uses opacity, scale and translate so it stays on the compositor, and with reduced motion only the fade remains.

## Axis views

Front, Back, Right, Left and Top (the view chips, the axis widget, **1**, **3**, **7**, **Shift+1**, **Shift+3**) look straight along an axis, and the viewport draws them in orthographic projection. The chip and the corner readout name the view, for example `Front, Orthographic`.

- A plain drag (the one that orbits elsewhere) pans in the view plane and keeps the view straight; the wheel zooms the orthographic width.
- **Alt+drag** orbits out of the view. In keymap presets that orbit with Alt and a button, that chord does it. Leaving the view by orbit puts the viewport back in the perspective it came from.
- The orthographic projection is a state of the viewport only: the saved scene camera keeps its own projection, the recipe does not change and nothing is added to undo. **5** (or the projection chip) in an axis view leaves it for the saved perspective, and the next press makes the saved camera orthographic.
- The standing grid and its readout follow the orthographic view. If the scene camera is already orthographic, nothing is overridden.

## Expanded modeling, materials, export, bake, and simulation controls

- **Modeling, Sculpt, UV, and Generators**: The Add menu appends categorized procedural generators (`Curve`, `Terrain`, `Tree`, `SDF`, `Floor Plan`, `Instances`, `Nature`, `FX & Cloud`, including `Grass field`, `Water surface`, `Cloud`, and `Explosion`). Edit Mode supports interactive **Rotate** (`R`) and **Scale** (`S`) with `X`/`Y`/`Z` axis locks, individual extrude/inset, bevel profile/vertex/clamp options, Delete Faces/Loose, Merge by Distance, and Flip Normals. Sculpt mode exposes all 5 falloffs and quick Voxel Remesh, and the Modifiers tab unlocks `boolean`, `shrinkwrap`, `multires`, `corrective_smooth`, `recalc_normals`, `normal_edit`, `data_transfer`, `uv_unwrap` (`semantic` WASM), `uv_project`, `uv_pack`, and `uv_warp` with a scene target picker.
- **Scene Outliner, Object Flags, Relations, World & Stylized Materials**: The Scene outliner includes a collapsible `Collections` drawer to create, toggle visibility, assign/unassign selected objects, and remove collections. Object properties add collapsible `Render & Display` (`display`, `selectable`, `render`, `holdout`, `shadowCatcher`, `shadowOnly`, `decal`, `depthLayer`, `billboard`) and `Relations` sections. Look > World adds collapsible `Skybox` (6 catalog image faces) and `Local volumes` drawers.
- **Display, Selectable and Show in renders**: Select one or more parts, open `Render & Display` in the Object panel and pick how the part draws in the viewport: Textured, Wire (its polygon edges) or Bounds (the twelve edges of its box). Turn Selectable off and a click or box select in the viewport passes the part by and lands on what is behind it; the Scene list still selects it. Turn Show in renders off and the Studio shot leaves the part out while the viewport still draws it. Each change is one undo step and goes through the `set-display` operator an agent uses, so a selection of mixed parts shows Mixed until you pick a value for all of them. The operator takes up to 64 parts at once. The headless `scene_render` tool does not read Show in renders yet.
- **UV tab texel density and pins**: the UV tab's stats row shows **px/unit**, the texels per model unit (the mesh's own units, before node scale) of the selected islands (all islands when none is selected), worked out as the square root of UV area times texture pixels squared over surface area, for a 1024 px texture. Pick an island and press **Pin** to freeze it: a pinned island is drawn with a dashed outline, **Pack Islands**, **Normalize Density** and every unwrap or projection (Smart Box, Angle Unwrap, Planar, Cylindrical, Spherical) refuse while any island is pinned (they move every island), and so do flip and rotate on a selection of more than 2048 faces, and flip and rotate leave pinned islands out of the selection. **Unpin** frees it again. Pins are saved in the scene as the node's custom property `uvPinnedFaces` (the lowest face of each pinned island), so they survive save and load and a scene without pins carries no extra field and keeps its geometry bytes.
- **Materials PBR, World, Lights, Effects, and Post Stages**: The Material tab includes progressive collapsible sections for procedural presets, physical PBR lobes (transmission, IOR, thickness, dispersion, subsurface, sheen, anisotropy, specular, iridescence, alpha mode, normal scale), `Stylized & water` (`toon`, `toonEdge`, `toonRim`, `toonBase`, `retro`, `surfaceCover`, `water` presets, `turbidity`, `caustics`, `waterGlint`), 8 texture map slots with UV transform, procedural patterns, wear, and 1 to 4 height-blended layers. World, Effects, Looks, and Light panels expose Physical Sky, Sky Clouds, Wetness, 26 volume fog parameters, IES profiles, light linking, `.cube` LUTs, Line Art, `dither`, and all 11 post-processing stages.
- **Path-Traced Export, Multi-Format I/O, Bake Popover, and AOVs**: The Export workspace supports `Raster` vs `Path Traced` mode (`cpu`, `gpu`, `webgpu` backends + samples + OIDN/wavelet denoise), `PNG 8-bit`, `PNG 16-bit`, `Multi-layer EXR` (with selectable `normal`, `depth`, `albedo`, `objectId`, `cryptomatte`, and `aov` passes), `MP4 Video`, `Turntable`, `GLB`, `OBJ + MTL`, and `STL`. Multi-file import accepts `.glb`, `.obj`, `.stl`, `.bvh` (converted to animated GLB), `.hdr`, `.cube`, `.ply`, `.spz`, and PBR texture sets. The Bake indicator opens an interactive popover for Lightmap and Mesh AO/Curvature/Normal bakes. A mesh bake saves its map as a PNG named after the object (`<object>-<kind>.png`). A normal bake takes its detail from a second mesh: select the detailed mesh, add the low-poly mesh to the selection so it is the active one, and bake; with one mesh selected, or with the two meshes apart, it says what to do instead of saving a flat map. Directly above the `Bake Normal` button, `Ray distance (m)` and `Edge padding (px)` apply to the normal bake only: ray distance is how far below the low surface a ray may reach (0.000000001 to 1,000,000,000 metres), so a far surface behind the low mesh stops showing up in the map, and edge padding (0 to 64 texels) extends the map's colour that many texels past each island edge so filtering at an island border does not pull in flat background. Leave a field empty to use the default (the cage for ray distance, 0 for edge padding); a value outside the range is set to the nearest limit. In Weight Paint, painting a group named after a bone of the mesh's armature changes how the mesh follows that bone (see [rigging](agent-motion.md)), and the Z shading chooser includes the collapsible `Render pass (AOV)` drawer.
- **Timeline Completeness and Physics & Rig Tab**: The timeline footer adds FPS snapping, duration/loop controls, `LINEAR`/`STEP`/`SMOOTH`/`CUBICSPLINE` interpolation, an `All animated` multi-object dope sheet toggle, channel keying (`visible`, `light`, `camera`, `material`, `morph`), and a collapsible `Motion and Constraints` drawer (NLA clip layers, 23 node constraints, 6 F-curve modifiers). The `Physics & Rig` (`sim-rig`) tab uses progressive disclosure (`Add component +`) for Rigid Bodies, 6 joints, Force Fields, Cloth, Soft Body, Particles, Gas/Smoke/Fire, Ocean, Settle/Fracture actions, Armatures, 4 IK solvers, Spring Bones, up to 16 Shape Keys, and ARKit expressions/visemes.

