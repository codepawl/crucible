import { maskIou } from './fit-numbers.mjs';
import { describeBuffer, isMaskBuffer } from './typed-arrays.mjs';

export const DEFAULT_HOLD_OUT_THRESHOLD = 0.92;

/**
 * Decides "done" from a photo the fit never saw: fits on every view but one, then scores the left-out view.
 *
 * Only valid with cameras that are not themselves fitted. When the fit also moves the cameras, a camera can bend to explain the
 * left-out photo and the score stops predicting how the model looks from a new view. Solve or measure the cameras first and keep them fixed.
 *
 * @param {object} options
 * @param {(trainingViews: object[]) => ({renderMask: (view: object) => Uint8Array}|Promise<{renderMask: Function}>)} options.fit
 *   fits the model on the views it is given and returns an object whose renderMask(view) draws the fitted model's silhouette for any view
 * @param {{targetMask: Uint8Array}[]} options.views every photo; each holds its reference silhouette as targetMask plus whatever fit and renderMask need (camera, size)
 * @param {number} options.heldOutView index in `views` of the photo to leave out
 * @param {number} [options.threshold] lowest IoU that counts as done (default 0.92)
 * @returns {Promise<{heldOutIou: number, passed: boolean, threshold: number, fittedViewCount: number}>}
 */
export async function holdOutCheck(options) {
  const { fit, views, heldOutView, threshold = DEFAULT_HOLD_OUT_THRESHOLD } = validateOptions(options);
  // Read before the await: fit may reorder or replace entries of views while it runs.
  const left = views[heldOutView];
  const trainingViews = views.filter((_, index) => index !== heldOutView);
  const fitted = await fit(trainingViews);
  if (typeof fitted?.renderMask !== 'function') {
    throw new Error('fit must return an object with a renderMask(view) function that draws the fitted model for a view; got ' + typeof fitted?.renderMask + '.');
  }
  const heldOutMask = fitted.renderMask(left);
  if (!isMaskBuffer(heldOutMask) || heldOutMask.length !== left.targetMask.length) {
    throw new Error(`renderMask(view) must return a typed array (Uint8Array) of ${left.targetMask.length} pixels, the size of the view's targetMask, synchronously; got ${describeBuffer(heldOutMask)}${isMaskBuffer(heldOutMask) ? ' of ' + heldOutMask.length : ''}.`);
  }
  const heldOutIou = maskIou(left.targetMask, heldOutMask);
  return { heldOutIou, passed: heldOutIou >= threshold, threshold, fittedViewCount: trainingViews.length };
}

function validateOptions(options) {
  if (!options || typeof options !== 'object') {
    throw new Error('holdOutCheck takes one object { fit, views, heldOutView, threshold? }.');
  }
  const { fit, views, heldOutView, threshold } = options;
  if (typeof fit !== 'function') {
    throw new Error('fit must be a function (trainingViews) => ({ renderMask(view) }) that fits the model on the views it is given.');
  }
  if (!Array.isArray(views) || views.length < 2) {
    throw new Error('views must be an array of at least 2 photos: one to fit on and one to leave out.');
  }
  // By index, not forEach, so an empty slot of a sparse array is rejected before the fit runs.
  for (let index = 0; index < views.length; index++) {
    if (!isMaskBuffer(views[index]?.targetMask)) {
      throw new Error(`views[${index}].targetMask must be the reference silhouette (Uint8Array, 1 = object) of that photo.`);
    }
  }
  if (!Number.isInteger(heldOutView) || heldOutView < 0 || heldOutView >= views.length) {
    throw new Error(`heldOutView must be an index from 0 to ${views.length - 1} into views; got ${heldOutView}.`);
  }
  if (threshold !== undefined && !(typeof threshold === 'number' && threshold > 0 && threshold <= 1)) {
    throw new Error(`threshold must be a number above 0 and at most 1; got ${threshold}.`);
  }
  return { fit, views, heldOutView, threshold };
}
