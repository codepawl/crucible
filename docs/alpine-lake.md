# Alpine lake film

Follow a wooden launch across a mountain lake, then watch its wake from above and in the sunset reflection. The 25-second example runs in a browser with WebGL 2.

From a source checkout with Node and the development dependencies installed, build the offline viewer.

```sh
node scripts/alpine-lake/render.mjs
```

Open `artifacts/alpine-lake/lake.html`. Pause and drag the time slider to compare the shots. To export a silent 1920 × 1080 MP4 at 60 frames per second, install Chrome and FFmpeg with libx264, then run the following command.

```sh
node scripts/alpine-lake/render.mjs --movie
```

The movie goes to `artifacts/alpine-lake/lake.mp4`. Export samples each frame at its own time, so a slow browser can still produce a smooth film.

## What to look for

- At 2 seconds, compare the dark reflections near the banks with the open water. Notice the smoother patches between ripples.
- At 6 seconds, the propeller leaves a broken band of foam between the two spreading crests.
- At 16 seconds, look across the boat toward the bank. The same terrain heights that place the rocks control where the lake bed shows through.
- At 21 seconds, watch the reflected sun break up as the camera rises.

The example uses Crucible terrain, geometry, camera projection, ocean waves and wake samples. A scene-specific WebGL pass mirrors the landscape and shades a flat water surface. It approximates foam and light patterns on the bed. The boat follows a fixed route and the film does not solve fluid flow around obstacles. These shaders run only in the example.

Two recordings informed the design. [Lake Bled](https://commons.wikimedia.org/wiki/File:Lake_bled_hd_slovenie.webm) shows broad patches of calm water. [The wake off Port Douglas](https://commons.wikimedia.org/wiki/File:Wake_behind_boat.gk.webm) shows turbulent foam between the crests. That boat is at sea, so the example uses the shape of its wake without copying its scale. No footage is embedded in the example.
