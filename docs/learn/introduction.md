# Introduction

Crucible is a 3D engine for the browser. It draws with WebGL2 and runs in every current desktop and phone browser. You describe a scene as a list of parts, and the renderer draws a frame from a camera.

The program below is a complete Crucible scene. It runs on this page. Drag the picture to turn the camera. Change a number in the code, and the picture changes.

```js live poster=introduction-cube
import { CrucibleRenderer, box } from 'crucible';

const canvas = document.querySelector('#scene');
canvas.style.touchAction = 'none';
const cube = {
  name: 'Cube',
  geometry: box(),
  matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 0, 1]),
  material: { color: [0.85, 0.45, 0.2], metallic: 0, roughness: 0.4 },
};
const renderer = new CrucibleRenderer(canvas, [cube]);
const orbit = { yaw: 0.6, pitch: 0.4, distance: 4.7 };

function draw() {
  const flat = Math.cos(orbit.pitch) * orbit.distance;
  const eye = [Math.sin(orbit.yaw) * flat, Math.sin(orbit.pitch) * orbit.distance + 0.5, Math.cos(orbit.yaw) * flat];
  renderer.render({ eye, target: [0, 0.5, 0] });
}

// Drag to orbit: each pointer move changes the angles and draws one frame.
canvas.addEventListener('pointerdown', event => canvas.setPointerCapture(event.pointerId));
canvas.addEventListener('pointermove', event => {
  if (!canvas.hasPointerCapture(event.pointerId)) return;
  orbit.yaw -= event.movementX * 0.01;
  orbit.pitch = Math.min(1.4, Math.max(0.05, orbit.pitch + event.movementY * 0.01));
  draw();
});
new ResizeObserver(() => {
  renderer.resize();
  draw();
}).observe(canvas);
```

## What you can build

Each picture is a scene that Crucible or Cook draws. Open one to see what the engine does, then read its topic in these docs.

```cards
Container port | /showcase.html?scene=port | Quay cranes, container ship and live water reflections. | /previews/showcase-port.webp
Path tracer | #cook-path-tracer | Physically based stills traced by Cook with real bounce light. | /previews/hero-teahouse.webp
Hydroelectric dam | /showcase.html?scene=hydro | Concrete spillways, river gorge and live water reflections. | /previews/showcase-hydro.webp
Airport ramp | /showcase.html?scene=airport | A widebody at the stand with ground service vehicles. | /previews/showcase-airport.webp
```

## How a scene works

A Crucible scene has three pieces. You make them in this order.

![Parts go into CrucibleRenderer one time, and each render call draws a picture from a camera](/docs-media/scene-flow.svg)

1. **Parts.** Each part has a name, a geometry, a position matrix and a material.
2. **Renderer.** `new CrucibleRenderer(canvas, parts)` uploads the parts to the graphics card one time.
3. **Frames.** `renderer.render({ eye, target })` draws one picture from a camera at `eye` that looks at `target`.

To move something, change the part and call `renderer.updateParts(parts)`. Then draw the next frame. The renderer keeps the uploaded geometry, so a frame costs little.

## Crucible and three.js

Crucible does not copy the three.js API. If you know three.js, [If you know three.js](#if-you-know-three-js) maps its common calls to Crucible. The optional `three-compat` addon builds Crucible parts from the common three.js names. It supports a subset, so code that uses other names needs changes.

You build scenes in code, or an AI agent builds them through the MCP server. Studio, an optional addon, edits the same scene recipe with a mouse. The [Studio guide](https://github.com/codepawl/crucible/blob/main/docs/studio.md) describes it.

## How these docs are organized

You need some JavaScript and a terminal. You do not need to know WebGL or 3D math.

| Section | What it holds |
| --- | --- |
| Start here | Three pages in order: this page, install and your first scene. |
| Build a scene, Worlds, Animate and interact | One subject each, with the options and limits. |
| Reference and workflows | Renderer options, exports, memory rules and work with AI agents. |

```cards
Install Crucible | #install | Make a project and add the package. Five minutes.
Your first scene | #first-scene | Draw, color, place and animate shapes step by step.
```
