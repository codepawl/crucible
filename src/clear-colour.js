export const DEFAULT_BACKGROUND = Object.freeze([0.145, 0.162, 0.177, 1]);

// Accepts [red, green, blue] or [red, green, blue, alpha], each from 0 to 1, and returns a new four-number array.
export function resolveBackground(background) {
  const valid = Array.isArray(background)
    && (background.length === 3 || background.length === 4)
    && background.every(channel => typeof channel === 'number' && Number.isFinite(channel) && channel >= 0 && channel <= 1);
  if (!valid) throw new Error('background must be [red, green, blue] or [red, green, blue, alpha], each a number from 0 to 1.');
  return [background[0], background[1], background[2], background[3] ?? 1];
}

// The tone map of the HDR post pass (src/post.js) and the gamma after it, for one channel of linear radiance.
function displayedChannel(linear) {
  const mapped = (linear * (2.51 * linear + 0.03)) / (linear * (2.43 * linear + 0.59) + 0.14);
  return Math.pow(Math.min(Math.max(mapped, 0), 1), 1 / 2.2);
}

/**
 * The clear colour that shows `encoded` ([red, green, blue], each 0 to 1) on screen. An HDR frame tone maps every pixel, the
 * clear colour included, so the clear is the linear radiance the tone map turns into `encoded`; an 8-bit frame shows it as is.
 */
export function displayExactClear(encoded, hdr) {
  if (!hdr) return [encoded[0], encoded[1], encoded[2], 1];
  const radiance = channel => {
    if (channel >= 1) return 64;
    let low = 0;
    let high = 64;
    for (let step = 0; step < 40; step++) {
      const middle = (low + high) / 2;
      if (displayedChannel(middle) < channel) low = middle;
      else high = middle;
    }
    return (low + high) / 2;
  };
  return [radiance(encoded[0]), radiance(encoded[1]), radiance(encoded[2]), 1];
}

// A transparent canvas is premultiplied, so the colour is scaled by its alpha. Without an explicit background it clears to nothing.
export function clearColourFor(background, transparent) {
  if (!transparent) return background ?? DEFAULT_BACKGROUND;
  if (!background) return [0, 0, 0, 0];
  const [red, green, blue, alpha] = background;
  return [red * alpha, green * alpha, blue * alpha, alpha];
}
