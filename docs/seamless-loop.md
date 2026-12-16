# Looping clips

A looping clip is a clip whose last frame flows into its first. A player can repeat it for as long as you want and show no jump.
Use it for an animated post, a live wallpaper or the hero of a web page.

Set `loop` on each frame and every supported effect repeats with that period:

```js
const loop = { seconds: 6 };
const framesPerSecond = 24;
const frameCount = loop.seconds * framesPerSecond;

for (let index = 0; index < frameCount; index++) {
  renderer.render({ eye, target, environment, wind: 0.55, time: index / framesPerSecond, loop });
}
```

The clip has `seconds × framesPerSecond` frames. The frame at `seconds` is the frame at 0, so the clip does not contain it.
A player that repeats the clip then shows no doubled frame.

A frame with no `loop` draws the same pixels as before.

Over MCP, a video render job takes the same option as `settings.loop`. The job sets it on every frame and leaves the last frame out.
Its result reports the step across the seam next to the ordinary frame steps ([Render jobs](agent-render-jobs.md#looping-video-since-0280)).

## The choices a person makes

- The period. `seconds` goes from 0.5 to 600. Pick a length that gives a whole number of frames.
- The effects that loop. `loop: { seconds: 6, effects: ['wind', 'water'] }` loops only the named ones from `wind`, `water`, `fog`, `rain` and `sky`. Without `effects`, all five loop.
- The effects in the scene. An effect outside the table below still jumps at the seam, so leave it out or hold it still.

Show the person the snapped rain values before a long render. A 6 second loop changes the default fall speed from 16 to 15 m/s and removes the default sideways drift.

## How each effect loops

| Effect | Name in `effects` | Method | What changes |
| --- | --- | --- | --- |
| Grass and foliage wind | `wind` | Rounded | The shader moves each sway rate to whole turns per loop. |
| Water swell and ripples | `water` | Rounded | The same, for both swell waves and each of the eight ripple waves. |
| Water mirror | `water` | Rounded | The same, for the four rates that shake the mirror picture. |
| Rain streaks | `rain` | Rounded | `speed` and `wind` snap so each drop makes whole trips through the rain volume in one loop. |
| Rain splashes | `rain` | Rounded | The splash rhythm snaps from 2.6 cycles per second to a whole number of cycles per loop, and the cycle counter wraps. |
| Sky clouds | `sky` | Rounded | The same as the wind, for the four waves of the cloud cover. A loop under about 100 seconds holds the clouds still. |
| Fog field flow | `fog` | Rounded | `flowPeriod` snaps so whole flow periods fill the loop. |
| Fog drift | `fog` | Blended | The shader mixes the density noise at two moments one period apart. |

A rounded effect keeps its full amplitude through the whole loop. Each wave makes a whole number of turns in one period, so frame T is frame 0.
The rate of a wave moves by up to half a turn per loop. A 6 second loop changes the grass gust from 1.7 to 2.09 radians per second.
A short loop changes the rates more than a long one. A 2 second loop almost doubles that gust rate.

A fast wave keeps at least one turn per loop. A slow drift can round to no turns, and then it stands still for that loop.
A loop under about 14 seconds holds the wandering gust pattern over a grass field still.

A loop under about 100 seconds holds the clouds still.
A longer loop moves only the cloud waves that fit one turn: one of the four up to about 250 seconds, and never all four.
The clouds then change shape in place. They do not drift across the sky as one sheet.

The fog drift slides noise that never repeats, so it has no rate to round. It shows `mix(f(u + T), f(u), w)`.
`u` is the time inside the loop and `w` is a smoothstep of `u / T`. Both ends of the loop show the moment `T`.
The weight starts and ends flat, so the value and the speed match across the seam.

Two unrelated moments share the screen in the middle of that loop, which flattens the fog there. The shader raises the contrast by the share that the mix loses.
The fog keeps 0.88 of its contrast at mid-loop. A plain mix kept 0.64. The cost is a second noise lookup for each fog sample.

## What does not loop yet

- Ocean waves, Spume playback, particles, and local smoke and fire volumes.
- Water caustics, the water contact rim drift, the click ripple and glitter.
- A light that flickers, `rain.intensityCurve` and any keyframed animation. Close those yourself, or keep them constant.
- A moving camera. Use a still camera, or a camera path whose last pose and tangents match the first.
- The WebGPU backend and the path tracers.

Film grain and the output dither change with every frame by design. They are noise, so they do not show a seam.

## Check a loop

```sh
node --test tests/seamless-loop.test.js tests/seamless-loop-pixels.test.js
```

The first file checks the state of each effect at 0 and at T in Node. It also checks the errors for a wrong `loop`.
The second file draws grass, trees, water, a mirrored pond, fog drift, fog field flow, rain and sky clouds in headless Chrome.
For each one it compares the step across the seam with three ordinary frame steps inside the loop.
It also compares the contrast of the looped frame at mid-loop with the same frame with no loop.
A loop that flattens an effect fails that check.

Each test also runs the effect with no loop and requires a visible difference, so a still scene cannot pass.
