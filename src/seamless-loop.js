// Seamless loops: every time-driven effect repeats with one period, so a rendered clip plays end to end with no seam.
// Two ways to loop, picked per effect:
// - Rounded: every periodic term of the effect gets its rate moved to a whole number of turns per loop, so the frame at T is the
//   frame at 0 and the amplitude stays what it was all the way through. Parameters do it on the CPU (rain velocity, the fog flow
//   period); the shaders do it with loopClock and loopRate (grass and foliage wind, water swell and ripples, the water
//   mirror, sky clouds). The price is the rate itself, which moves by up to half a turn per loop.
// - Blended: the fog drift slides noise that never repeats, so no rate can be rounded. It shows mix(f(u + T), f(u), w) with
//   u = t mod T and w a smoothstep of u / T. Both ends equal f(T), so it also repeats. Two unrelated moments share the screen in
//   the middle of the loop, which keeps 0.71 of the spread there; the shader divides that back out (loopBlendGain).
// The renderer reads `frame.loop = { seconds, effects }`; `effects` names the effects that loop and leaves the rest as they
// were, and without it every effect loops.

const TWO_PI = Math.PI * 2;

export const LOOP_LIMITS = Object.freeze({ minSeconds: 0.5, maxSeconds: 600 });

/** The effects the renderer loops; `frame.loop.effects` picks among them. */
export const LOOP_EFFECTS = Object.freeze(['wind', 'water', 'fog', 'rain', 'sky']);

/** Sets the `time` and `loopSeconds` uniforms of a program from a frame, with the loop length of one effect. */
export function bindLoopClock(backend, uniforms, frame, effect) {
  backend.uniform1f(uniforms.time, frame.time ?? 0);
  backend.uniform1f(uniforms.loopSeconds, loopSecondsOf(frame, effect));
}

/** Sets the clock of the scene program: the time, the wind strength, the loop length of the wind and the loop length of the water. */
export function bindSceneLoopClock(backend, uniforms, frame, wind) {
  bindLoopClock(backend, uniforms, frame, 'wind');
  backend.uniform1f(uniforms.waterLoopSeconds, loopSecondsOf(frame, 'water'));
  backend.uniform1f(uniforms.wind, wind);
}

/** Sets the sway uniforms of the shadow pass from the wind state that the renderer stored for the frame. */
export function bindSwayClock(backend, uniforms, windState) {
  backend.uniform1f(uniforms.time, windState.time);
  backend.uniform1f(uniforms.wind, windState.strength);
  backend.uniform1f(uniforms.loopSeconds, windState.loopSeconds);
}

/**
 * Checks `frame.loop` and returns its period in seconds, or 0 when there is no loop. With `effect` (one of LOOP_EFFECTS) it
 * returns 0 when `frame.loop.effects` leaves that effect out.
 */
export function loopSecondsOf(frame, effect) {
  const loop = frame?.loop;
  if (loop === undefined || loop === null) return 0;
  if (typeof loop !== 'object') throw new TypeError(`frame.loop must be an object such as { seconds: 6 } or null, not ${typeof loop}.`);
  const seconds = requireLoopSeconds('frame.loop.seconds', loop.seconds);
  const effects = requireLoopEffects('frame.loop.effects', loop.effects);
  return effect === undefined || effects === undefined || effects.includes(effect) ? seconds : 0;
}

function requireLoopEffects(name, effects) {
  if (effects === undefined) return undefined;
  const unknown = Array.isArray(effects) ? effects.find(effect => !LOOP_EFFECTS.includes(effect)) : effects;
  if (!Array.isArray(effects) || unknown !== undefined) {
    throw new TypeError(`${name} must be a list of effects to loop from ${LOOP_EFFECTS.join(', ')}, got ${JSON.stringify(unknown)}. Leave it out to loop every effect.`);
  }
  return effects;
}

function requireLoopSeconds(name, seconds) {
  if (!Number.isFinite(seconds) || seconds < LOOP_LIMITS.minSeconds || seconds > LOOP_LIMITS.maxSeconds) {
    throw new RangeError(`${name} must be a number of seconds from ${LOOP_LIMITS.minSeconds} to ${LOOP_LIMITS.maxSeconds}, got ${seconds}.`);
  }
  return seconds;
}

/** Time folded into one loop, 0 <= u < seconds. */
export function loopPhaseTime(time, seconds) {
  const folded = time % seconds;
  return folded < 0 ? folded + seconds : folded;
}

/** The weight of f(u) against f(u + T) in a blended loop: a smoothstep, so the seam is smooth in value and in speed. The shaders repeat it. */
export function loopBlendWeight(time, seconds) {
  const share = loopPhaseTime(time, seconds) / seconds;
  return share * share * (3 - 2 * share);
}

/** A blended loop of any function of time, the JS twin of the shader code. `mix` combines two values with a weight on the second. */
export function loopBlend(sample, time, seconds, mix = mixNumbers) {
  const folded = loopPhaseTime(time, seconds);
  const weight = loopBlendWeight(time, seconds);
  return mix(sample(folded + seconds), sample(folded), weight);
}

function mixNumbers(first, second, weight) {
  return first + (second - first) * weight;
}

/**
 * An angular frequency (radians per second) moved to the nearest whole number of turns per loop, keeping its sign. It never
 * drops below `minimumTurns`: 1 keeps the motion alive in a short loop, 0 lets a slow drift stand still.
 */
export function snapAngularFrequency(frequency, seconds, { minimumTurns = 1 } = {}) {
  if (frequency === 0) return 0;
  const step = TWO_PI / seconds;
  const turns = Math.max(minimumTurns, Math.round(Math.abs(frequency) / step));
  return Math.sign(frequency) * turns * step;
}

/**
 * The GLSL twins of loopPhaseTime and snapAngularFrequency, for a shader that declares its loop period as a uniform. A wave
 * sin(loopClock(time, period) * loopRate(rate, period, least)) repeats every period; with period 0 it is sin(time * rate) as before.
 */
export const LOOP_SHADER_FUNCTIONS = `float loopClock(float seconds, float period) {
  return period > 0.0 ? mod(seconds, period) : seconds;
}
float loopRate(float rate, float period, float least) {
  if (period <= 0.0 || rate == 0.0) return rate;
  float turn = 6.2831853 / period;
  return sign(rate) * max(least, floor(abs(rate) / turn + 0.5)) * turn;
}`;

/**
 * What a blended loop multiplies its spread by: two unrelated samples mixed with weights w and 1 - w keep sqrt(w² + (1 - w)²)
 * of their spread, 0.71 at the middle of the loop. The fog shader repeats this to keep its contrast.
 */
export function loopBlendGain(weight) {
  return 1 / Math.hypot(weight, 1 - weight);
}

/** A speed through a wrapping span (metres per second over metres) moved so one loop travels a whole number of spans. Zero stays zero. */
export function snapWrappingVelocity(velocity, span, seconds, { minimumTurns = 0 } = {}) {
  const turns = Math.max(minimumTurns, Math.round(Math.abs(velocity) * seconds / span));
  return Math.sign(velocity || 1) * turns * span / seconds;
}

/** A period moved so a whole number of them fill the loop. */
export function snapPeriod(period, seconds) {
  return seconds / Math.max(1, Math.round(seconds / period));
}

/**
 * The rain values a loop draws with: streak velocity snapped to whole trips through the rain volume and the splash rhythm snapped
 * to whole cycles (the splash shader wraps its cycle count). The defaults of 16 m/s fall and 1.2, 0.4 m/s wind become, for a
 * 6 s loop, 18 m/s and no sideways drift, so a caller shows these to the person before rendering.
 */
export function loopRainMotion(rain, seconds) {
  const [width, height, depth] = rain.volume;
  const windX = snapWrappingVelocity(rain.wind[0], width, seconds);
  const windZ = snapWrappingVelocity(rain.wind[1], depth, seconds);
  const speed = snapWrappingVelocity(rain.speed, height, seconds, { minimumTurns: 1 });
  const splashCycles = Math.max(1, Math.round(RAIN_SPLASH_RATE * seconds));
  return { speed, wind: [windX, windZ], splashRate: splashCycles / seconds, splashCycles };
}

/** Splash cycles per second in src/rain.js. */
export const RAIN_SPLASH_RATE = 2.6;
